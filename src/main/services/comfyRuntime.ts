import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { EngineSettings, StableAudioRuntimeStatus } from '../../shared/types';
import {
  STABLE_AUDIO_MEDIUM_CHECKPOINT,
  STABLE_AUDIO_T5_ENCODER,
} from '../../shared/stableAudio';

let comfyChild: ChildProcess | null = null;
let startPromise: Promise<StableAudioRuntimeStatus> | null = null;

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/** 只有本机回环地址才适合由工作站自动拉起；远程 ComfyUI 不应尝试用本地 runtime 启动。 */
export function isLoopbackComfyUrl(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
  } catch {
    return false;
  }
}

export interface ComfyRuntimePaths {
  rootPath: string;
  pythonPath: string;
  modelsDir: string;
  virtualEnvDir: string;
  sitePackagesDir: string;
  bundledPython: boolean;
}

/** 把 Node/浏览器原生网络错误转成用户可执行的中文提示，避免界面直接显示 fetch failed。 */
export function describeComfyConnectionError(error: unknown, baseUrl: string): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  let host = baseUrl;
  let loopback = false;
  try {
    const url = new URL(baseUrl);
    host = url.host;
    loopback = isLoopbackComfyUrl(baseUrl);
  } catch {
    // 配置可能是非法 URL；保留原始配置文本用于排查。
  }

  if (/abort|timeout|timed out|超时/i.test(raw)) {
    return `连接 ComfyUI 超时（${host}）。如果是刚启动，请等待模型服务加载完成后重试；也可检查 runtime 日志和端口占用。`;
  }
  if (/ECONNREFUSED|fetch failed|Failed to fetch|NetworkError|load failed|connect ECONN|network error/i.test(raw)) {
    return loopback
      ? `本地 ComfyUI 尚未启动或端口不可用（${host}）。点击右侧“启动/检测”可自动拉起 runtime。`
      : `无法连接 ComfyUI 服务（${host}），请检查服务地址、网络或远程 ComfyUI 状态。`;
  }
  return raw ? `ComfyUI 连接异常：${raw}` : 'ComfyUI 未运行';
}

export function resolveComfyRuntimePaths(repoRoot: string, settings?: EngineSettings): ComfyRuntimePaths {
  const configuredRoot = settings?.comfy.rootPath?.trim();
  const rootPath = path.resolve(
    configuredRoot || path.join(repoRoot, 'runtime', 'comfyui'),
  );
  const configuredPython = settings?.comfy.pythonPath?.trim();
  const bundledPythonPath = path.join(rootPath, 'python', 'python.exe');
  const venvPythonPath = path.join(rootPath, 'venv', 'Scripts', 'python.exe');
  const isManagedVenvPython =
    !configuredPython || path.resolve(configuredPython) === path.resolve(venvPythonPath);
  const pythonPath = !isManagedVenvPython
    ? path.resolve(configuredPython as string)
    : existsSync(bundledPythonPath)
      ? bundledPythonPath
      : venvPythonPath;
  const virtualEnvDir = path.join(rootPath, 'venv');
  return {
    rootPath,
    pythonPath,
    modelsDir: path.join(rootPath, 'models'),
    virtualEnvDir,
    sitePackagesDir: path.join(virtualEnvDir, 'Lib', 'site-packages'),
    bundledPython: path.resolve(pythonPath) === path.resolve(bundledPythonPath),
  };
}

async function fetchJson(url: string, timeoutMs = 2500): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function getStableAudioRuntimeStatus(
  repoRoot: string,
  settings: EngineSettings,
): Promise<StableAudioRuntimeStatus> {
  const paths = resolveComfyRuntimePaths(repoRoot, settings);
  const checkpointName = settings.comfy.stableAudio?.checkpointName || STABLE_AUDIO_MEDIUM_CHECKPOINT;
  const textEncoderName = settings.comfy.stableAudio?.textEncoderName || STABLE_AUDIO_T5_ENCODER;
  const checkpointPath = path.join(paths.modelsDir, 'checkpoints', checkpointName);
  const textEncoderPath = path.join(paths.modelsDir, 'text_encoders', textEncoderName);
  const checkpointReady = await exists(checkpointPath);
  const textEncoderReady = await exists(textEncoderPath);
  const missingModels = [
    ...(checkpointReady ? [] : [`checkpoints/${checkpointName}`]),
    ...(textEncoderReady ? [] : [`text_encoders/${textEncoderName}`]),
  ];

  const base: StableAudioRuntimeStatus = {
    reachable: false,
    rootPath: paths.rootPath,
    pythonPath: paths.pythonPath,
    modelsDir: paths.modelsDir,
    checkpointName,
    textEncoderName,
    checkpointReady,
    textEncoderReady,
    missingModels,
    nodeReady: false,
  };

  try {
    const [stats, objectInfo] = await Promise.all([
      fetchJson(`${settings.comfy.baseUrl.replace(/\/$/, '')}/system_stats`),
      fetchJson(`${settings.comfy.baseUrl.replace(/\/$/, '')}/object_info`, 8000),
    ]);
    const requiredNodes = ['CheckpointLoaderSimple', 'CLIPLoader', 'EmptyLatentAudio', 'KSampler', 'VAEDecodeAudio', 'SaveAudioMP3'];
    base.reachable = true;
    base.version = stats?.system?.comfyui_version;
    base.nodeReady = requiredNodes.every((name) => Boolean(objectInfo?.[name]));
    if (!base.nodeReady) base.error = '当前 ComfyUI 缺少 Stable Audio 3 所需音频节点';
    else if (missingModels.length) base.error = `缺少模型：${missingModels.join('、')}`;
  } catch (error) {
    base.error = describeComfyConnectionError(error, settings.comfy.baseUrl);
  }
  return base;
}

async function waitUntilReady(baseUrl: string, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const stats = await fetchJson(`${baseUrl.replace(/\/$/, '')}/system_stats`, 3000);
      if (stats?.system) return;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error(
    `ComfyUI 启动超时：${describeComfyConnectionError(lastError, baseUrl)}`,
  );
}

export async function ensureComfyRuntime(
  repoRoot: string,
  settings: EngineSettings,
): Promise<StableAudioRuntimeStatus> {
  const current = await getStableAudioRuntimeStatus(repoRoot, settings);
  if (current.reachable) return current;
  if (startPromise) return startPromise;

  startPromise = (async () => {
    const paths = resolveComfyRuntimePaths(repoRoot, settings);
    if (!(await exists(path.join(paths.rootPath, 'main.py')))) {
      throw new Error(`runtime/comfyui 不完整，未找到 main.py：${paths.rootPath}`);
    }
    if (!(await exists(paths.pythonPath))) {
      throw new Error(`未找到 ComfyUI Python：${paths.pythonPath}`);
    }

    const port = (() => {
      try {
        return new URL(settings.comfy.baseUrl).port || '8188';
      } catch {
        return '8188';
      }
    })();

    const logDir = path.join(repoRoot, 'runtime', 'logs');
    await fs.mkdir(logDir, { recursive: true });
    const logHandle = await fs.open(path.join(logDir, 'comfyui-runtime.log'), 'a');
    const out = await fs.open(path.join(logDir, 'comfyui-runtime.out.log'), 'a');

    const child = spawn(
      paths.pythonPath,
      ['main.py', '--port', port, '--disable-auto-launch'],
      {
        cwd: paths.rootPath,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUNBUFFERED: '1',
          ...(paths.bundledPython
            ? {
                PYTHONPATH: [paths.sitePackagesDir, process.env.PYTHONPATH]
                  .filter(Boolean)
                  .join(path.delimiter),
                VIRTUAL_ENV: paths.virtualEnvDir,
                PATH: [
                  path.join(paths.virtualEnvDir, 'Scripts'),
                  path.dirname(paths.pythonPath),
                  process.env.PATH ?? '',
                ].join(path.delimiter),
              }
            : {}),
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    comfyChild = child;
    child.stdout?.on('data', (chunk) => out.appendFile(chunk).catch(() => {}));
    child.stderr?.on('data', (chunk) => logHandle.appendFile(chunk).catch(() => {}));
    child.once('exit', () => {
      if (comfyChild === child) comfyChild = null;
      logHandle.close().catch(() => {});
      out.close().catch(() => {});
    });
    child.unref();

    await waitUntilReady(settings.comfy.baseUrl);
    return getStableAudioRuntimeStatus(repoRoot, settings);
  })().finally(() => {
    startPromise = null;
  });

  return startPromise;
}
