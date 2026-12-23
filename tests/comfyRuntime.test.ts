import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  describeComfyConnectionError,
  isLoopbackComfyUrl,
  resolveComfyRuntimePaths,
} from '../src/main/services/comfyRuntime';

describe('comfy runtime discovery', () => {
  it('recognizes only local ComfyUI endpoints as auto-startable', () => {
    expect(isLoopbackComfyUrl('http://127.0.0.1:8188')).toBe(true);
    expect(isLoopbackComfyUrl('http://localhost:8188')).toBe(true);
    expect(isLoopbackComfyUrl('http://[::1]:8188')).toBe(true);
    expect(isLoopbackComfyUrl('http://192.168.1.20:8188')).toBe(false);
    expect(isLoopbackComfyUrl('not-a-url')).toBe(false);
  });

  it('uses configured runtime root and bundled python layout', () => {
    const paths = resolveComfyRuntimePaths('E:/repo', {
      comfy: {
        rootPath: 'E:/runtime/comfyui',
        pythonPath: 'E:/runtime/comfyui/python/python.exe',
      },
    } as never);

    expect(paths.rootPath).toBe(path.join('E:/runtime/comfyui'));
    expect(paths.pythonPath).toBe(path.join('E:/runtime/comfyui/python/python.exe'));
    expect(paths.modelsDir).toBe(path.join('E:/runtime/comfyui/models'));
    expect(paths.sitePackagesDir).toBe(
      path.join('E:/runtime/comfyui/venv/Lib/site-packages'),
    );
  });

  it('translates raw local fetch failures into actionable Chinese status', () => {
    const message = describeComfyConnectionError(
      new TypeError('fetch failed'),
      'http://127.0.0.1:8188',
    );
    expect(message).toContain('本地 ComfyUI 尚未启动');
    expect(message).toContain('启动/检测');

    const timeout = describeComfyConnectionError(
      new Error('The operation was aborted due to timeout'),
      'http://127.0.0.1:8188',
    );
    expect(timeout).toContain('超时');

    const remote = describeComfyConnectionError(
      new TypeError('fetch failed'),
      'http://192.168.1.20:8188',
    );
    expect(remote).toContain('远程 ComfyUI');
  });
});
