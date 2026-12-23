import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { EngineSettings, GpuStatus } from '../../shared/types';

export class VramCoordinator {
  private llamaProcess: ChildProcess | null = null;
  private llamaPort = 18080;
  private llamaModelName = '';
  private llamaStderrTail: string[] = [];

  private qwenTtsProcess: ChildProcess | null = null;
  private qwenTtsPort = 18090;
  private qwenTtsStderrTail: string[] = [];

  async getGpuStatus(): Promise<GpuStatus> {
    const base: GpuStatus = {
      available: false,
      name: '未检测到 NVIDIA GPU',
      vramUsedMB: 0,
      vramTotalMB: 0,
      utilizationPct: 0,
      llamaManagedRunning: Boolean(this.llamaProcess && !this.llamaProcess.killed),
      llamaManagedModel: this.llamaModelName || undefined,
      qwenTtsRunning: Boolean(this.qwenTtsProcess && !this.qwenTtsProcess.killed),
    };

    try {
      const output = await new Promise<string>((resolve, reject) => {
        const proc = spawn(
          'nvidia-smi',
          [
            '--query-gpu=name,memory.used,memory.total,utilization.gpu',
            '--format=csv,noheader,nounits',
          ],
          { windowsHide: true },
        );
        let out = '';
        proc.stdout.on('data', (d) => {
          out += d.toString();
        });
        proc.on('error', reject);
        proc.on('exit', (code) => {
          if (code === 0) resolve(out.trim());
          else reject(new Error(`nvidia-smi exit ${code}`));
        });
      });

      const firstLine = output.split(/\r?\n/)[0]?.trim();
      if (!firstLine) return base;
      const parts = firstLine.split(',').map((s) => s.trim());
      if (parts.length < 4) return base;

      return {
        ...base,
        available: true,
        name: parts[0],
        vramUsedMB: Number(parts[1]) || 0,
        vramTotalMB: Number(parts[2]) || 0,
        utilizationPct: Number(parts[3]) || 0,
      };
    } catch {
      return base;
    }
  }

  isLlamaRunning(): boolean {
    return Boolean(this.llamaProcess && !this.llamaProcess.killed);
  }

  getManagedLlamaBaseUrl(): string {
    return `http://127.0.0.1:${this.llamaPort}/v1`;
  }

  async startLlamaServer(settings: EngineSettings): Promise<{ ok: boolean; message: string }> {
    const { llamaServerPath, modelPath, port, gpuLayers, ctxSize } = settings.llm;
    if (!llamaServerPath || !modelPath) {
      return {
        ok: false,
        message: '请先选择 llama-server.exe 与 .gguf 模型文件路径',
      };
    }

    try {
      await fs.access(llamaServerPath);
      await fs.access(modelPath);
    } catch {
      return {
        ok: false,
        message: '找不到指定的 llama-server.exe 或 .gguf 模型文件',
      };
    }

    if (this.isLlamaRunning() && this.llamaPort === port) {
      const healthy = await this.checkLlamaHealth(port);
      if (healthy) {
        return { ok: true, message: `llama-server 已在端口 ${port} 运行` };
      }
      await this.stopLlamaServer();
    } else if (this.isLlamaRunning()) {
      await this.stopLlamaServer();
    }

    this.llamaPort = port || 18080;
    this.llamaModelName = path.basename(modelPath);
    this.llamaStderrTail = [];

    const args = [
      '-m',
      modelPath,
      '--host',
      '127.0.0.1',
      '--port',
      String(this.llamaPort),
      '-ngl',
      String(gpuLayers ?? 99),
      '-c',
      String(ctxSize ?? 16384),
      '--flash-attn',
      'on',
      '--reasoning-budget',
      '0',
    ];

    this.llamaProcess = spawn(llamaServerPath, args, {
      cwd: path.dirname(llamaServerPath),
      windowsHide: true,
    });

    this.llamaProcess.stderr?.on('data', (chunk) => {
      const lines = chunk.toString().split(/\r?\n/).filter(Boolean);
      this.llamaStderrTail.push(...lines);
      if (this.llamaStderrTail.length > 30) {
        this.llamaStderrTail = this.llamaStderrTail.slice(-30);
      }
    });

    this.llamaProcess.on('exit', () => {
      this.llamaProcess = null;
    });

    // Wait up to 45s for GPU model load
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      if (!this.llamaProcess) {
        const tail = this.llamaStderrTail.slice(-4).join(' | ');
        return {
          ok: false,
          message: `llama-server 启动后意外退出${tail ? `: ${tail}` : ''}`,
        };
      }
      if (await this.checkLlamaHealth(this.llamaPort)) {
        return {
          ok: true,
          message: `llama-server 已就绪 (${this.llamaModelName} · 端口 ${this.llamaPort})`,
        };
      }
      await new Promise((r) => setTimeout(r, 400));
    }

    return {
      ok: false,
      message: 'llama-server 加载超时（45秒），请检查模型体积与参数',
    };
  }

  private killProcessTree(proc: ChildProcess): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      proc.once('exit', done);

      if (process.platform === 'win32' && proc.pid) {
        const killer = spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'], {
          windowsHide: true,
        });
        killer.on('exit', () => setTimeout(done, 150));
        killer.on('error', () => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          done();
        });
      } else {
        try {
          proc.kill('SIGTERM');
        } catch {
          done();
        }
      }

      setTimeout(() => {
        try {
          if (!proc.killed) proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        done();
      }, 3000);
    });
  }

  async stopLlamaServer(): Promise<void> {
    const proc = this.llamaProcess;
    if (!proc) return;
    this.llamaProcess = null;
    this.llamaModelName = '';
    await this.killProcessTree(proc);
  }

  private async checkLlamaHealth(port: number): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) return false;
      const body = (await res.json().catch(() => ({}))) as { status?: string };
      return body.status === 'ok' || res.status === 200;
    } catch {
      return false;
    }
  }

  isQwenTtsRunning(): boolean {
    return Boolean(this.qwenTtsProcess && !this.qwenTtsProcess.killed);
  }

  getQwenTtsBaseUrl(settings: EngineSettings): string {
    const port = settings.tts.qwenPort || this.qwenTtsPort || 18090;
    return `http://127.0.0.1:${port}`;
  }

  async ensureQwenTtsRunning(settings: EngineSettings): Promise<string> {
    const { qwenPythonPath, qwenServerScriptPath, qwenModelDir, qwenPort } = settings.tts;
    const port = qwenPort || 18090;
    const baseUrl = `http://127.0.0.1:${port}`;

    // Check if already reachable (either managed or user-launched)
    try {
      const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1200) });
      if (r.ok) return baseUrl;
    } catch {
      // not running yet
    }

    if (!qwenPythonPath || !qwenServerScriptPath || !qwenModelDir) {
      throw new Error('请先配置 Qwen3-TTS 运行时与模型目录');
    }
    await Promise.all([
      fs.access(qwenPythonPath),
      fs.access(qwenServerScriptPath),
      fs.access(qwenModelDir),
    ]).catch(() => {
      throw new Error('找不到 Qwen3-TTS 运行时环境或模型文件');
    });

    if (this.isQwenTtsRunning()) {
      await this.stopQwenTtsServer();
    }

    // Free ComfyUI / LLM if handoff enabled so Qwen3-TTS loads smoothly
    if (settings.autoVramHandoff && this.isLlamaRunning()) {
      await this.stopLlamaServer();
    }

    const voicesDir = path.resolve(path.dirname(qwenServerScriptPath), '..', 'voices');
    this.qwenTtsPort = port;
    this.qwenTtsStderrTail = [];
    this.qwenTtsProcess = spawn(
      qwenPythonPath,
      [
        qwenServerScriptPath,
        '--model-dir',
        qwenModelDir,
        '--voices-dir',
        voicesDir,
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
      ],
      {
        cwd: path.dirname(qwenServerScriptPath),
        windowsHide: true,
        env: { ...process.env, HF_HUB_OFFLINE: '1' },
      },
    );

    this.qwenTtsProcess.stderr?.on('data', (chunk) => {
      const lines = chunk.toString().split(/\r?\n/).filter(Boolean);
      this.qwenTtsStderrTail.push(...lines);
      if (this.qwenTtsStderrTail.length > 30) {
        this.qwenTtsStderrTail = this.qwenTtsStderrTail.slice(-30);
      }
    });
    this.qwenTtsProcess.on('exit', () => {
      this.qwenTtsProcess = null;
    });

    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      if (!this.qwenTtsProcess) {
        const tail = this.qwenTtsStderrTail.slice(-4).join(' | ');
        throw new Error(`Qwen3-TTS 服务启动失败${tail ? `: ${tail}` : ''}`);
      }
      try {
        const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1200) });
        if (r.ok) return baseUrl;
      } catch {
        // wait
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error('Qwen3-TTS 服务启动超时');
  }

  async unloadQwenTtsVram(settings: EngineSettings): Promise<void> {
    if (!this.isQwenTtsRunning()) return;
    try {
      await fetch(`${this.getQwenTtsBaseUrl(settings)}/unload`, {
        method: 'POST',
        headers: { Connection: 'close' },
        signal: AbortSignal.timeout(2500),
      });
    } catch {
      // ignore
    }
  }

  async stopQwenTtsServer(): Promise<void> {
    const proc = this.qwenTtsProcess;
    if (!proc) return;
    this.qwenTtsProcess = null;
    await this.killProcessTree(proc);
  }

  /**
   * 16GB VRAM Handoff: free ComfyUI & Qwen3-TTS VRAM before launching/calling local LLM
   */
  async acquireForLlm(settings: EngineSettings): Promise<void> {
    if (settings.autoVramHandoff) {
      await this.unloadQwenTtsVram(settings);
      if (settings.comfy.enabled && settings.comfy.baseUrl) {
        try {
          await fetch(`${settings.comfy.baseUrl.replace(/\/$/, '')}/free`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ unload_models: true, free_memory: true }),
            signal: AbortSignal.timeout(2500),
          });
        } catch {
          // ComfyUI might not be running
        }
      }
    }

    if (settings.llm.mode === 'managed_llama_cpp' && !this.isLlamaRunning()) {
      const res = await this.startLlamaServer(settings);
      if (!res.ok) {
        throw new Error(res.message);
      }
    }
  }

  /**
   * 16GB VRAM Handoff: release LLM & Qwen3-TTS VRAM so visual engine gets full 16GB VRAM
   */
  async acquireForVisual(settings: EngineSettings): Promise<void> {
    if (settings.autoVramHandoff) {
      await this.unloadQwenTtsVram(settings);
      if (this.isLlamaRunning()) {
        await this.stopLlamaServer();
        await new Promise((r) => setTimeout(r, 350));
      }
    }
  }

  async acquireForComfy(settings: EngineSettings): Promise<void> {
    return this.acquireForVisual(settings);
  }
}
