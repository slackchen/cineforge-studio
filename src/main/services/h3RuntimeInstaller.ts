import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  COMFYUI_CN_GIT_MIRROR_URL,
  COMFYUI_GIT_URL,
  COMFYUI_ZIP_URL,
  H3_MODEL_SPECS,
  PYPI_CN_MIRROR_INDEX_URL,
  PYPI_OFFICIAL_INDEX_URL,
  PYTORCH_CU128_INDEX_URL,
  SHERPA_SENSEVOICE_MODEL_DIR,
  SHERPA_SENSEVOICE_MODEL_URL,
  SHERPA_WIN_RELEASE_DIR,
  SHERPA_WIN_RELEASE_URL,
  UV_WIN_X64_ZIP_URL,
  formatBytesGiB,
  isModelFileComplete,
  resolveGithubArchiveUrls,
  resolveModelDownloadUrls,
  type H3RuntimeComponentGroup,
  type H3RuntimeMirror,
  type H3RuntimeModelSpec,
} from '../../shared/h3RuntimeCatalog';
import type {
  EngineSettings,
  H3RuntimeInstallOptions,
  H3RuntimeInstallResult,
  H3RuntimeInstallStatus,
  H3RuntimeModelStatus,
} from '../../shared/types';
import { resolveComfyRuntimePaths } from './comfyRuntime';

const CURL_BIN = process.platform === 'win32' ? 'curl.exe' : 'curl';
const TAR_BIN = process.platform === 'win32' ? 'tar.exe' : 'tar';

export interface InstallH3RuntimeParams {
  repoRoot: string;
  settings: EngineSettings;
  options: H3RuntimeInstallOptions;
  onProgress?: (progress: number, message: string) => void;
  signal?: AbortSignal;
}

async function fileSize(target: string): Promise<number> {
  try {
    const st = await fs.stat(target);
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('已取消部署任务（已下载的分片保留，下次可断点续传）');
  }
}

function runCommand(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    onOutputLine?: (line: string) => void;
  } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    throwIfAborted(options.signal);
    const child: ChildProcess = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    const onAbort = () => {
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        // ignore kill error
      }
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });

    const emitChunk = (chunk: Buffer, isErr: boolean) => {
      const text = chunk.toString('utf8');
      if (isErr) stderr += text;
      else stdout += text;
      if (options.onOutputLine) {
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (line) options.onOutputLine(line);
        }
      }
    };

    child.stdout?.on('data', (c: Buffer) => emitChunk(c, false));
    child.stderr?.on('data', (c: Buffer) => emitChunk(c, true));

    child.once('error', (err) => {
      options.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.once('exit', (code) => {
      options.signal?.removeEventListener('abort', onAbort);
      if (options.signal?.aborted) {
        reject(new Error('已取消部署任务（已下载的分片保留，下次可断点续传）'));
      } else {
        resolve({ code: code ?? -1, stdout, stderr });
      }
    });
  });
}

async function findExecutableInTree(
  dir: string,
  fileNameLower: string,
  maxDepth = 4,
): Promise<string> {
  if (maxDepth < 0 || !(await exists(dir))) return '';
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() && entry.name.toLowerCase() === fileNameLower) {
      return path.join(dir, entry.name);
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const nested = await findExecutableInTree(path.join(dir, entry.name), fileNameLower, maxDepth - 1);
      if (nested) return nested;
    }
  }
  return '';
}

async function findSenseVoiceModelDir(sherpaRoot: string): Promise<string> {
  if (!(await exists(sherpaRoot))) return '';
  const entries = await fs.readdir(sherpaRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const lower = entry.name.toLowerCase();
    if (!lower.includes('sense-voice') && !lower.includes('sensevoice')) continue;
    const full = path.join(sherpaRoot, entry.name);
    if (
      (await exists(path.join(full, 'model.int8.onnx'))) &&
      (await exists(path.join(full, 'tokens.txt')))
    ) {
      return full;
    }
  }
  return '';
}

async function checkPythonTorchReady(pythonPath: string): Promise<{ ok: boolean; detail?: string }> {
  if (!(await exists(pythonPath))) return { ok: false };
  try {
    const res = await runCommand(
      pythonPath,
      ['-c', 'import torch, torchvision, torchaudio; print(torch.__version__, torch.cuda.is_available())'],
    );
    if (res.code === 0) {
      return { ok: true, detail: res.stdout.trim() };
    }
    return { ok: false, detail: res.stderr.trim() };
  } catch {
    return { ok: false };
  }
}

export async function getH3RuntimeInstallStatus(
  repoRoot: string,
  settings: EngineSettings,
): Promise<H3RuntimeInstallStatus> {
  const paths = resolveComfyRuntimePaths(repoRoot, settings);
  const sherpaRoot = path.join(repoRoot, 'runtime', 'sherpa');
  const comfyMainPy = path.join(paths.rootPath, 'main.py');
  const comfyFrameworkReady = await exists(comfyMainPy);
  const pythonExists = await exists(paths.pythonPath);
  const torchReady = pythonExists ? (await checkPythonTorchReady(paths.pythonPath)).ok : false;

  const models: H3RuntimeModelStatus[] = await Promise.all(
    H3_MODEL_SPECS.map(async (spec) => {
      const destPath = path.join(paths.modelsDir, ...spec.relPath.split('/'));
      const currentBytes = await fileSize(destPath);
      const complete = isModelFileComplete(currentBytes, spec);
      const state: H3RuntimeModelStatus['state'] = complete
        ? 'complete'
        : currentBytes > 0
          ? 'partial'
          : 'missing';
      return {
        id: spec.id,
        group: spec.group,
        label: spec.label,
        relPath: spec.relPath,
        destPath,
        expectedBytes: spec.expectedBytes,
        currentBytes,
        complete,
        state,
        defaultSelected: spec.defaultSelected,
      };
    }),
  );

  const sherpaExe = await findExecutableInTree(sherpaRoot, 'sherpa-onnx-offline.exe', 4);
  const senseVoiceDir = await findSenseVoiceModelDir(sherpaRoot);
  const sherpaReady = Boolean(sherpaExe && senseVoiceDir);

  const isGroupReady = (group: H3RuntimeComponentGroup) =>
    models.filter((m) => m.group === group).every((m) => m.complete);

  const h3CoreReady = isGroupReady('h3_core');
  const qwenImageReady = isGroupReady('qwen_image_21');
  const stableAudioReady = isGroupReady('stable_audio_3');
  const h3Ref2vaReady = isGroupReady('h3_ref2va');

  return {
    comfyRootPath: paths.rootPath,
    modelsDir: paths.modelsDir,
    pythonPath: paths.pythonPath,
    sherpaRootPath: sherpaRoot,
    comfyFrameworkReady,
    pythonExists,
    torchReady,
    h3CoreReady,
    qwenImageReady,
    stableAudioReady,
    h3Ref2vaReady,
    sherpaReady,
    allRequiredReady: comfyFrameworkReady && torchReady && h3CoreReady && qwenImageReady,
    models,
  };
}

async function downloadWithResume(params: {
  urls: string[];
  destPath: string;
  label: string;
  expectedBytes?: number;
  isComplete: (bytes: number) => boolean;
  onProgress?: (currentBytes: number, speedBps: number, url: string) => void;
  signal?: AbortSignal;
}): Promise<{ skipped: boolean; bytes: number }> {
  const { urls, destPath, label, expectedBytes, isComplete, onProgress, signal } = params;
  await fs.mkdir(path.dirname(destPath), { recursive: true });

  let existing = await fileSize(destPath);
  if (isComplete(existing)) {
    return { skipped: true, bytes: existing };
  }
  if (expectedBytes && existing > expectedBytes * 1.05) {
    await fs.rm(destPath, { force: true }).catch(() => {});
    existing = 0;
  }

  let lastError = '';
  const maxAttempts = Math.max(urls.length * 2, 4);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    throwIfAborted(signal);
    const url = urls[attempt % urls.length];
    let lastSampleBytes = await fileSize(destPath);
    let lastSampleTime = Date.now();

    const timer = setInterval(async () => {
      const cur = await fileSize(destPath);
      const now = Date.now();
      const dt = Math.max(0.1, (now - lastSampleTime) / 1000);
      const speedBps = Math.max(0, (cur - lastSampleBytes) / dt);
      lastSampleBytes = cur;
      lastSampleTime = now;
      onProgress?.(cur, speedBps, url);
    }, 1200);

    try {
      const res = await runCommand(
        CURL_BIN,
        [
          '-L',
          '--fail',
          '--silent',
          '--show-error',
          '--connect-timeout',
          '30',
          '--retry',
          '3',
          '--retry-delay',
          '5',
          '--retry-all-errors',
          '-C',
          '-',
          '-o',
          destPath,
          url,
        ],
        { signal },
      );

      clearInterval(timer);
      const finalBytes = await fileSize(destPath);
      if (expectedBytes && finalBytes > expectedBytes * 1.05) {
        await fs.rm(destPath, { force: true }).catch(() => {});
        lastError = `文件大小异常（${formatBytesGiB(finalBytes)} > 预期 ${formatBytesGiB(expectedBytes)}），已清理重试`;
        continue;
      }
      if (res.code === 0 && isComplete(finalBytes)) {
        onProgress?.(finalBytes, 0, url);
        return { skipped: false, bytes: finalBytes };
      }
      lastError = res.stderr.trim().split(/\r?\n/).slice(-2).join(' ') || `curl 退出码 ${res.code}`;
    } catch (err) {
      clearInterval(timer);
      if (signal?.aborted) throw err;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  throw new Error(`下载失败：${label}（${lastError || '网络错误'}）`);
}

async function ensureUvBinary(
  runtimeRoot: string,
  mirror: H3RuntimeMirror,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  // 1) PATH 中已安装的 uv
  const probe = await runCommand(process.platform === 'win32' ? 'where.exe' : 'which', ['uv'], {
    signal,
  }).catch(() => ({ code: -1, stdout: '', stderr: '' }));
  if (probe.code === 0) {
    const first = probe.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && (await exists(first))) return first;
  }

  // 2) 本地 runtime/bin/uv.exe
  const binDir = path.join(runtimeRoot, 'bin');
  const uvExe = path.join(binDir, process.platform === 'win32' ? 'uv.exe' : 'uv');
  if (await exists(uvExe)) return uvExe;

  // 3) 自动下载便携 uv.exe 到 runtime/bin/
  await fs.mkdir(binDir, { recursive: true });
  const zipPath = path.join(binDir, 'uv.zip');
  onProgress?.('正在下载 Python 环境管理器 uv...');
  await downloadWithResume({
    urls: resolveGithubArchiveUrls(UV_WIN_X64_ZIP_URL, mirror),
    destPath: zipPath,
    label: 'uv.zip',
    isComplete: (b) => b > 1_000_000,
    signal,
  });

  if (process.platform === 'win32') {
    const res = await runCommand(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${binDir.replace(/'/g, "''")}' -Force`,
      ],
      { signal },
    );
    if (res.code !== 0) {
      throw new Error(`解压 uv.zip 失败：${res.stderr.trim()}`);
    }
  } else {
    throw new Error('非 Windows 环境请先安装 uv：https://docs.astral.sh/uv/');
  }
  await fs.rm(zipPath, { force: true }).catch(() => {});

  const found = await findExecutableInTree(binDir, process.platform === 'win32' ? 'uv.exe' : 'uv', 2);
  if (!found) throw new Error('解压后未找到 uv.exe');
  return found;
}

async function ensureComfyFramework(params: {
  runtimeRoot: string;
  comfyRootPath: string;
  pythonPath: string;
  virtualEnvDir: string;
  mirror: H3RuntimeMirror;
  onStatus: (msg: string) => void;
  signal?: AbortSignal;
}): Promise<{ completed: string[]; skipped: string[]; warnings: string[] }> {
  const { runtimeRoot, comfyRootPath, pythonPath, virtualEnvDir, mirror, onStatus, signal } = params;
  const completed: string[] = [];
  const skipped: string[] = [];
  const warnings: string[] = [];

  await fs.mkdir(path.dirname(comfyRootPath), { recursive: true });
  const mainPy = path.join(comfyRootPath, 'main.py');

  if (!(await exists(mainPy))) {
    onStatus('正在获取 ComfyUI 框架源码...');
    let cloned = false;
    const gitCandidates =
      mirror === 'cn_mirror'
        ? [COMFYUI_CN_GIT_MIRROR_URL, COMFYUI_GIT_URL]
        : [COMFYUI_GIT_URL, COMFYUI_CN_GIT_MIRROR_URL];

    const hasGit = await runCommand('git', ['--version'], { signal }).then(
      (r) => r.code === 0,
      () => false,
    );

    if (hasGit) {
      for (const gitUrl of gitCandidates) {
        throwIfAborted(signal);
        const cloneDir = path.join(path.dirname(comfyRootPath), `comfyui_clone_${Date.now()}`);
        const res = await runCommand('git', ['clone', '--depth', '1', gitUrl, cloneDir], {
          signal,
          onOutputLine: (line) => onStatus(`克隆 ComfyUI：${line.slice(0, 80)}`),
        }).catch(() => ({ code: -1, stdout: '', stderr: '' }));
        if (res.code === 0 && (await exists(path.join(cloneDir, 'main.py')))) {
          await fs.mkdir(comfyRootPath, { recursive: true });
          await fs.cp(cloneDir, comfyRootPath, { recursive: true, force: true });
          await fs.rm(cloneDir, { recursive: true, force: true }).catch(() => {});
          cloned = true;
          break;
        }
        await fs.rm(cloneDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    if (!cloned) {
      onStatus('Git 不可用或克隆失败，改用 ZIP 下载 ComfyUI 源码...');
      const zipPath = path.join(runtimeRoot, 'tmp', 'ComfyUI-master.zip');
      const extractDir = path.join(runtimeRoot, 'tmp', `comfyui_extract_${Date.now()}`);
      await downloadWithResume({
        urls: resolveGithubArchiveUrls(COMFYUI_ZIP_URL, mirror),
        destPath: zipPath,
        label: 'ComfyUI-master.zip',
        isComplete: (b) => b > 1_000_000,
        signal,
      });
      await fs.mkdir(extractDir, { recursive: true });
      const unzipRes = await runCommand(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
        ],
        { signal },
      );
      if (unzipRes.code !== 0) {
        throw new Error(`解压 ComfyUI ZIP 失败：${unzipRes.stderr.trim()}`);
      }
      const inner = path.join(extractDir, 'ComfyUI-master');
      if (!(await exists(path.join(inner, 'main.py')))) {
        throw new Error('ComfyUI ZIP 解压目录异常，未找到 main.py');
      }
      await fs.mkdir(comfyRootPath, { recursive: true });
      await fs.cp(inner, comfyRootPath, { recursive: true, force: true });
      await fs.rm(zipPath, { force: true }).catch(() => {});
      await fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
    }
    completed.push('ComfyUI 框架源码');
  } else {
    skipped.push('ComfyUI 框架源码');
  }

  // 检查 Python & PyTorch 环境
  const torchCheck = await checkPythonTorchReady(pythonPath);
  if (!torchCheck.ok) {
    const uvExe = await ensureUvBinary(runtimeRoot, mirror, onStatus, signal);
    const uvEnv: NodeJS.ProcessEnv = {
      ...process.env,
      UV_PYTHON_INSTALL_DIR: path.join(runtimeRoot, 'uv-python'),
      UV_CACHE_DIR: path.join(runtimeRoot, 'uv-cache'),
      UV_SYSTEM_CERTS: '1',
    };
    delete uvEnv.UV_DEFAULT_INDEX;
    delete uvEnv.PIP_INDEX_URL;
    delete uvEnv.PIP_CONFIG_FILE;

    if (!(await exists(pythonPath))) {
      onStatus('正在安装隔离 Python 3.12 环境...');
      const pyRes = await runCommand(uvExe, ['python', 'install', '3.12'], {
        env: uvEnv,
        signal,
        onOutputLine: (line) => onStatus(`Python 3.12：${line.slice(0, 80)}`),
      });
      if (pyRes.code !== 0) {
        throw new Error(`uv 安装 Python 3.12 失败：${pyRes.stderr.trim().slice(-300)}`);
      }
      const venvRes = await runCommand(uvExe, ['venv', '--python', '3.12', virtualEnvDir], {
        env: uvEnv,
        signal,
      });
      if (venvRes.code !== 0) {
        throw new Error(`创建 ComfyUI 虚拟环境失败：${venvRes.stderr.trim().slice(-300)}`);
      }
    }

    const effectivePy = (await exists(pythonPath))
      ? pythonPath
      : path.join(virtualEnvDir, 'Scripts', 'python.exe');

    onStatus('正在安装 PyTorch CUDA 12.8（RTX 50 系 Blackwell 兼容，体积约 3GB）...');
    const torchRes = await runCommand(
      uvExe,
      [
        'pip',
        'install',
        '--system-certs',
        '--python',
        effectivePy,
        '--index-url',
        PYTORCH_CU128_INDEX_URL,
        'torch==2.9.1',
        'torchvision==0.24.1',
        'torchaudio==2.9.1',
      ],
      {
        env: uvEnv,
        signal,
        onOutputLine: (line) => onStatus(`PyTorch：${line.slice(0, 80)}`),
      },
    );
    if (torchRes.code !== 0) {
      throw new Error(`安装 PyTorch cu128 失败：${torchRes.stderr.trim().slice(-400)}`);
    }

    const reqFile = path.join(comfyRootPath, 'requirements.txt');
    if (await exists(reqFile)) {
      const pipIndices =
        mirror === 'cn_mirror'
          ? [PYPI_CN_MIRROR_INDEX_URL, PYPI_OFFICIAL_INDEX_URL]
          : [PYPI_OFFICIAL_INDEX_URL, PYPI_CN_MIRROR_INDEX_URL];
      let reqOk = false;
      let lastErr = '';
      for (const idxUrl of pipIndices) {
        onStatus(`正在安装 ComfyUI 依赖包（${idxUrl}）...`);
        const reqRes = await runCommand(
          uvExe,
          ['pip', 'install', '--system-certs', '--python', effectivePy, '--index-url', idxUrl, '-r', reqFile],
          {
            env: uvEnv,
            signal,
            onOutputLine: (line) => onStatus(`依赖：${line.slice(0, 80)}`),
          },
        );
        if (reqRes.code === 0) {
          reqOk = true;
          break;
        }
        lastErr = reqRes.stderr.trim().slice(-300);
      }
      if (!reqOk) {
        warnings.push(`部分 ComfyUI 依赖安装失败，请检查日志：${lastErr}`);
      }
    }
    completed.push('Python 3.12 + PyTorch CUDA 运行环境');
  } else {
    skipped.push('Python 3.12 + PyTorch CUDA 运行环境');
  }

  // 写入本地 runtime-manifest.json
  const manifestPath = path.join(comfyRootPath, 'runtime-manifest.json');
  await fs.mkdir(comfyRootPath, { recursive: true });
  await fs.writeFile(
    manifestPath,
    JSON.stringify(
      {
        schemaVersion: 1,
        managedBy: 'cineforge-h3-installer',
        updatedAt: new Date().toISOString(),
        comfyRootPath,
        pythonPath,
        modelsDir: path.join(comfyRootPath, 'models'),
      },
      null,
      2,
    ),
    'utf8',
  );

  return { completed, skipped, warnings };
}

async function ensureSherpaAsr(params: {
  runtimeRoot: string;
  mirror: H3RuntimeMirror;
  onStatus: (msg: string) => void;
  signal?: AbortSignal;
}): Promise<{ completed: string[]; skipped: string[] }> {
  const { runtimeRoot, mirror, onStatus, signal } = params;
  const completed: string[] = [];
  const skipped: string[] = [];
  const sherpaRoot = path.join(runtimeRoot, 'sherpa');
  await fs.mkdir(sherpaRoot, { recursive: true });

  const existingExe = await findExecutableInTree(sherpaRoot, 'sherpa-onnx-offline.exe', 4);
  if (!existingExe) {
    const archivePath = path.join(sherpaRoot, `${SHERPA_WIN_RELEASE_DIR}.tar.bz2`);
    onStatus('正在下载 Sherpa-ONNX 离线语音识别运行时...');
    await downloadWithResume({
      urls: resolveGithubArchiveUrls(SHERPA_WIN_RELEASE_URL, mirror),
      destPath: archivePath,
      label: 'Sherpa-ONNX 运行时',
      isComplete: (b) => b > 5_000_000,
      onProgress: (cur, speed) => {
        const mb = (cur / (1024 * 1024)).toFixed(1);
        const speedMb = (speed / (1024 * 1024)).toFixed(1);
        onStatus(`下载 Sherpa-ONNX 运行时：${mb} MB（${speedMb} MB/s）`);
      },
      signal,
    });
    onStatus('正在解压 Sherpa-ONNX 运行时...');
    const tarRes = await runCommand(TAR_BIN, ['-xjf', archivePath, '-C', sherpaRoot], { signal });
    if (tarRes.code !== 0) {
      throw new Error(`解压 Sherpa-ONNX 失败：${tarRes.stderr.trim()}`);
    }
    await fs.rm(archivePath, { force: true }).catch(() => {});
    completed.push('Sherpa-ONNX 离线 ASR 运行时');
  } else {
    skipped.push('Sherpa-ONNX 离线 ASR 运行时');
  }

  const existingModelDir = await findSenseVoiceModelDir(sherpaRoot);
  if (!existingModelDir) {
    const archivePath = path.join(sherpaRoot, `${SHERPA_SENSEVOICE_MODEL_DIR}.tar.bz2`);
    onStatus('正在下载 SenseVoice-Small int8 中文字幕对齐模型（约 155 MB）...');
    await downloadWithResume({
      urls: resolveGithubArchiveUrls(SHERPA_SENSEVOICE_MODEL_URL, mirror),
      destPath: archivePath,
      label: 'SenseVoice-Small int8 模型',
      isComplete: (b) => b > 100_000_000,
      onProgress: (cur, speed) => {
        const mb = (cur / (1024 * 1024)).toFixed(1);
        const speedMb = (speed / (1024 * 1024)).toFixed(1);
        onStatus(`下载 SenseVoice-Small int8：${mb} MB（${speedMb} MB/s）`);
      },
      signal,
    });
    onStatus('正在解压 SenseVoice-Small int8 模型...');
    const tarRes = await runCommand(TAR_BIN, ['-xjf', archivePath, '-C', sherpaRoot], { signal });
    if (tarRes.code !== 0) {
      throw new Error(`解压 SenseVoice 模型失败：${tarRes.stderr.trim()}`);
    }
    await fs.rm(archivePath, { force: true }).catch(() => {});
    completed.push('SenseVoice-Small int8 字幕对齐模型');
  } else {
    skipped.push('SenseVoice-Small int8 字幕对齐模型');
  }

  return { completed, skipped };
}

export async function installH3Runtime(
  params: InstallH3RuntimeParams,
): Promise<H3RuntimeInstallResult> {
  const { repoRoot, settings, options, onProgress, signal } = params;
  const mirror: H3RuntimeMirror = options.mirror || 'cn_mirror';
  const paths = resolveComfyRuntimePaths(repoRoot, settings);
  const runtimeRoot = path.join(repoRoot, 'runtime');
  const completed: string[] = [];
  const skipped: string[] = [];
  const warnings: string[] = [];

  const includeStableAudio = Boolean(options.includeStableAudio);
  const includeRef2va = Boolean(options.includeRef2va);
  const includeSherpaAsr = options.includeSherpaAsr !== false;

  const selectedModels: H3RuntimeModelSpec[] = H3_MODEL_SPECS.filter((spec) => {
    if (spec.group === 'h3_core' || spec.group === 'qwen_image_21') return true;
    if (spec.group === 'stable_audio_3') return includeStableAudio;
    if (spec.group === 'h3_ref2va') return includeRef2va;
    return false;
  });

  const totalModelBytes = selectedModels.reduce((sum, s) => sum + s.expectedBytes, 0);
  const hasFrameworkStep = 1;
  const frameworkWeight = 12; // 0-12%
  const modelsWeight = includeSherpaAsr ? 80 : 88; // 12-92% or 12-100%

  onProgress?.(2, '正在检查本地 H3 + Qwen-Image 2.1 运行环境...');

  // 1) ComfyUI 框架 + Python 3.12 + PyTorch cu128
  if (hasFrameworkStep) {
    const fw = await ensureComfyFramework({
      runtimeRoot,
      comfyRootPath: paths.rootPath,
      pythonPath: paths.pythonPath,
      virtualEnvDir: paths.virtualEnvDir,
      mirror,
      onStatus: (msg) => onProgress?.(6, msg),
      signal,
    });
    completed.push(...fw.completed);
    skipped.push(...fw.skipped);
    warnings.push(...fw.warnings);
  }

  // 2) 下载选定模型（支持断点续传与镜像轮换）
  await fs.mkdir(paths.modelsDir, { recursive: true });
  let completedBytes = 0;

  for (let i = 0; i < selectedModels.length; i++) {
    const spec = selectedModels[i];
    const destPath = path.join(paths.modelsDir, ...spec.relPath.split('/'));
    const urls = resolveModelDownloadUrls(spec, mirror);
    const label = `[${i + 1}/${selectedModels.length}] ${spec.label}`;

    const res = await downloadWithResume({
      urls,
      destPath,
      label: spec.label,
      expectedBytes: spec.expectedBytes,
      isComplete: (b) => isModelFileComplete(b, spec),
      onProgress: (curBytes, speedBps) => {
        const clampedCur = Math.min(curBytes, spec.expectedBytes);
        const overallRatio =
          totalModelBytes > 0 ? Math.min(1, (completedBytes + clampedCur) / totalModelBytes) : 1;
        const pct = Math.min(
          98,
          Math.round(frameworkWeight + overallRatio * modelsWeight),
        );
        const speedMb = (speedBps / (1024 * 1024)).toFixed(1);
        onProgress?.(
          pct,
          `下载 ${label}：${formatBytesGiB(clampedCur)} / ${formatBytesGiB(spec.expectedBytes)}（${speedMb} MB/s）`,
        );
      },
      signal,
    });

    completedBytes += spec.expectedBytes;
    const pctDone = Math.min(
      98,
      Math.round(frameworkWeight + (completedBytes / Math.max(1, totalModelBytes)) * modelsWeight),
    );
    if (res.skipped) {
      skipped.push(spec.label);
      onProgress?.(pctDone, `已就绪，跳过 ${label}`);
    } else {
      completed.push(spec.label);
      onProgress?.(pctDone, `完成 ${label}（${formatBytesGiB(res.bytes)}）`);
    }
  }

  // 3) 可选（默认开启）：Sherpa-ONNX + SenseVoice-Small int8 字幕对齐
  if (includeSherpaAsr) {
    const asr = await ensureSherpaAsr({
      runtimeRoot,
      mirror,
      onStatus: (msg) => onProgress?.(95, msg),
      signal,
    });
    completed.push(...asr.completed);
    skipped.push(...asr.skipped);
  }

  const status = await getH3RuntimeInstallStatus(repoRoot, settings);
  onProgress?.(
    100,
    status.allRequiredReady
      ? `H3 + Qwen-Image 2.1 部署完成（新装 ${completed.length} 项，跳过 ${skipped.length} 项）`
      : `部署已结束，但部分组件仍待补齐`,
  );

  return {
    status,
    completed,
    skipped,
    warnings,
  };
}
