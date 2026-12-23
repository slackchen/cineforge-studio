import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelComfyPrompt,
  executeComfyWorkflow,
  inspectComfyCapabilities,
  isComfyAlive,
} from '../src/main/services/comfyEngine';

class FakeWebSocket {
  addEventListener() {}
  close() {}
}

describe('comfyEngine liveness, cancellation, and poll resilience', () => {
  const originalFetch = globalThis.fetch;
  const originalWs = globalThis.WebSocket;

  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWs) {
      vi.stubGlobal('WebSocket', originalWs);
    } else {
      vi.unstubAllGlobals();
    }
    vi.restoreAllMocks();
  });

  it('detects contextWindowsSequential capability from /object_info', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith('/system_stats')) {
          return new Response(JSON.stringify({ devices: [{ vram_total: 16310 * 1024 * 1024 }] }), {
            status: 200,
          });
        }
        if (url.endsWith('/object_info')) {
          return new Response(
            JSON.stringify({
              MiniMaxH3ImageToVideo: { input: { optional: { last_frame: ['IMAGE'] } } },
              MiniMaxH3AddGuide: { input: {} },
              MiniMaxH3ContextWindows: {
                input: { optional: { sequential_steps: ['INT'], carry_frames: ['INT'] } },
              },
              VAEDecodeAudio: { input: {} },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }),
    );

    const caps = await inspectComfyCapabilities('http://127.0.0.1:8188');
    expect(caps.reachable).toBe(true);
    expect(caps.h3Features?.contextWindows).toBe(true);
    expect(caps.h3Features?.contextWindowsSequential).toBe(true);
  });

  it('reports liveness accurately in isComfyAlive', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ system: {} }), { status: 200 })),
    );
    expect(await isComfyAlive('http://127.0.0.1:8188')).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('down', { status: 500 })),
    );
    expect(await isComfyAlive('http://127.0.0.1:8188')).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    expect(await isComfyAlive('http://127.0.0.1:8188')).toBe(false);
  });

  it('deletes queued prompt and interrupts running prompt in cancelComfyPrompt', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, method: init?.method, body: init?.body ? String(init.body) : undefined });
        if (url.endsWith('/queue') && init?.method === 'POST') {
          return new Response('', { status: 200 });
        }
        if (url.endsWith('/interrupt')) {
          return new Response('', { status: 200 });
        }
        return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), {
          status: 200,
        });
      }),
    );

    await cancelComfyPrompt('http://127.0.0.1:8188', 'p-123', 100);
    expect(calls.some((c) => c.url.endsWith('/queue') && c.body === JSON.stringify({ delete: ['p-123'] }))).toBe(true);
    expect(calls.some((c) => c.url.endsWith('/interrupt') && c.body === JSON.stringify({ prompt_id: 'p-123' }))).toBe(true);
  });

  it('cancels prompt on timeout before rejecting executeComfyWorkflow', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, method: init?.method, body: init?.body ? String(init.body) : undefined });
        if (url.endsWith('/prompt')) {
          return new Response(JSON.stringify({ prompt_id: 'p-timeout' }), { status: 200 });
        }
        if (url.includes('/history/p-timeout')) {
          return new Response(JSON.stringify({}), { status: 200 });
        }
        if (url.endsWith('/queue') && (!init?.method || init.method === 'GET')) {
          return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), {
            status: 200,
          });
        }
        return new Response('', { status: 200 });
      }),
    );

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-comfy-timeout-'));
    try {
      await expect(
        executeComfyWorkflow('http://127.0.0.1:8188', {}, tmpDir, 'out', undefined, undefined, 80),
      ).rejects.toThrow('已通知 ComfyUI 中断当前任务');
      expect(calls.some((c) => c.url.endsWith('/queue') && c.method === 'POST' && c.body === JSON.stringify({ delete: ['p-timeout'] }))).toBe(true);
      expect(calls.some((c) => c.url.endsWith('/interrupt') && c.method === 'POST' && c.body === JSON.stringify({ prompt_id: 'p-timeout' }))).toBe(true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('tolerates transient /history errors and succeeds when outputs arrive', async () => {
    let histCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith('/prompt')) {
          return new Response(JSON.stringify({ prompt_id: 'p-ok' }), { status: 200 });
        }
        if (url.includes('/history/p-ok')) {
          histCount += 1;
          if (histCount <= 2) {
            return new Response('temporary glitch', { status: 502 });
          }
          return new Response(
            JSON.stringify({
              'p-ok': {
                outputs: {
                  '42': { videos: [{ filename: 'ok.mp4', type: 'output' }] },
                },
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes('/view?')) {
          return new Response(Buffer.from('fake-mp4'), { status: 200 });
        }
        return new Response('', { status: 200 });
      }),
    );

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-comfy-ok-'));
    try {
      const res = await executeComfyWorkflow('http://127.0.0.1:8188', {}, tmpDir, 'clip', undefined, undefined, 10_000);
      expect(res.isVideo).toBe(true);
      expect(path.basename(res.absPath)).toBe('clip.mp4');
      expect(histCount).toBe(3);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails fast after 3 consecutive connection failures while polling /history', async () => {
    let histCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith('/prompt')) {
          return new Response(JSON.stringify({ prompt_id: 'p-dead' }), { status: 200 });
        }
        if (url.includes('/history/p-dead')) {
          histCount += 1;
          throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
        }
        return new Response('', { status: 200 });
      }),
    );

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-comfy-dead-'));
    try {
      await expect(
        executeComfyWorkflow('http://127.0.0.1:8188', {}, tmpDir, 'clip', undefined, undefined, 30_000),
      ).rejects.toThrow('ComfyUI 连接已断开');
      expect(histCount).toBe(3);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
