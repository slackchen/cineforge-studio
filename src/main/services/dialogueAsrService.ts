import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  alignTokenTimestampsToScript,
  clampAlignmentCues,
  correctAlignmentWithScript,
  parseSherpaOfflineOutput,
} from '../../shared/dialogueAlignment';
import { resolveRuntimeRoot } from './runtimeDiscovery';
import type {
  DialogueAlignmentCue,
  ShotDialogueAlignment,
  ShotDialogueLine,
} from '../../shared/types';

const execFileP = promisify(execFile);

export class MediaKitCliUnavailableError extends Error {
  readonly code = 'MEDIAKIT_CLI_UNAVAILABLE';

  constructor() {
    super('未找到本地语音对齐组件（runtime/sherpa SenseVoice/Paraformer 模型）；H3 母带已接入，可安装模型后在剪辑页一键对齐字幕。');
    this.name = 'MediaKitCliUnavailableError';
  }
}

let cachedCliPath: string | undefined;

function decodeChildOutput(value: Buffer | string | undefined): string {
  if (!value) return '';
  if (typeof value === 'string') return value.trim();

  const utf8 = value.toString('utf8');
  // Windows cmd 的中文系统错误通常是 GBK/OEM 代码页；UTF-8 解码会出现替换字符。
  if (!utf8.includes('\uFFFD')) return utf8.trim();

  try {
    return new TextDecoder('gbk').decode(value).trim();
  } catch {
    return utf8.trim();
  }
}

async function exists(filePath: string): Promise<boolean> {
  return fs
    .access(filePath)
    .then(() => true)
    .catch(() => false);
}

async function findWindowsMediaKitCli(): Promise<string | undefined> {
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const userData = path.join(localAppData, 'Doubao', 'User Data', 'Default');

  const directCandidates = [
    process.env.MEDIAKIT_CLI_PATH,
    process.env.MEDIAKIT_CLI,
    path.join(
      userData,
      'connector_runtime',
      'tool_prefix',
      'bin',
      'mediakit-cli.exe',
    ),
    path.join(userData, 'connector_runtime', 'shims', 'mediakit-cli.cmd'),
    path.join(userData, 'connector_runtime', 'shims', 'mediakit-cli.exe'),
  ].filter((item): item is string => Boolean(item));

  for (const candidate of directCandidates) {
    if (await exists(candidate)) return candidate;
  }

  const versionedRoots = [
    path.join(userData, 'sandbox_envs_dir', 'envs'),
    path.join(localAppData, 'Doubao', 'User Data', 'sandbox_runtime', 'bases'),
  ];
  const nestedRelativePaths = [
    path.join('override_dlcs', 'mediakit-cli.exe'),
    path.join('override', 'bin', 'mediakit-cli.exe'),
    path.join('override_dlcs', 'bin', 'mediakit-cli.exe'),
  ];

  const discovered: Array<{ filePath: string; mtimeMs: number }> = [];

  for (const root of versionedRoots) {
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      for (const relativePath of nestedRelativePaths) {
        const filePath = path.join(root, entry.name, relativePath);
        const stat = await fs.stat(filePath).catch(() => null);
        if (stat?.isFile()) {
          discovered.push({ filePath, mtimeMs: stat.mtimeMs });
        }
      }
    }
  }

  discovered.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return discovered[0]?.filePath;
}

async function resolveMediaKitCli(): Promise<{ command: string; useShell: boolean }> {
  if (cachedCliPath) return { command: cachedCliPath, useShell: false };

  if (process.platform === 'win32') {
    const resolved = await findWindowsMediaKitCli();
    if (resolved) {
      cachedCliPath = resolved;
      return { command: resolved, useShell: false };
    }
  }

  return { command: 'mediakit-cli', useShell: process.platform === 'win32' };
}

function isMissingCommandError(error: unknown, output: string): boolean {
  if (error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === 'ENOENT') {
    return true;
  }
  return /not recognized as an internal or external command|不是内部或外部命令|command not found|mediakit-cli: not found/i.test(
    output,
  );
}

function parseJsonLoose(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error(`ASR CLI 未返回 JSON：${text.slice(0, 300)}`);
  }
  return JSON.parse(text.slice(start, end + 1));
}

async function runJson(file: string, args: string[], timeoutMs = 10 * 60 * 1000) {
  const { command, useShell } = await resolveMediaKitCli();

  try {
    const { stdout, stderr } = await execFileP(command, args, {
      windowsHide: true,
      shell: useShell,
      encoding: 'buffer',
      maxBuffer: 20 * 1024 * 1024,
      timeout: timeoutMs,
    });

    const stdoutText = decodeChildOutput(stdout as Buffer);
    const stderrText = decodeChildOutput(stderr as Buffer);

    try {
      return parseJsonLoose(stdoutText) as Record<string, unknown>;
    } catch (error) {
      throw new Error(
        `${error instanceof Error ? error.message : 'ASR JSON 解析失败'}\n${stdoutText.slice(-800)}\n${stderrText.slice(-800)}`,
      );
    }
  } catch (error) {
    const execError = error as {
      stderr?: Buffer | string;
      stdout?: Buffer | string;
      message?: string;
      killed?: boolean;
      signal?: string;
    };
    const stderrText = decodeChildOutput(execError.stderr);
    const stdoutText = decodeChildOutput(execError.stdout);
    const combinedOutput = [stderrText, stdoutText].filter(Boolean).join('\n');

    if (isMissingCommandError(error, combinedOutput)) {
      throw new MediaKitCliUnavailableError();
    }

    if (execError.killed || execError.signal === 'SIGTERM') {
      throw new Error('MediaKit 字幕识别超时，请稍后在剪辑页手动重试对齐。');
    }

    const detail = combinedOutput || execError.message || '未知错误';
    throw new Error(`MediaKit 字幕识别失败：${detail.slice(-500)}`);
  }
}

function findSubtitles(value: unknown, depth = 0): Array<Record<string, unknown>> | null {
  if (depth > 8 || value == null) return null;
  if (Array.isArray(value)) {
    const valid = value.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) &&
        typeof item === 'object' &&
        (typeof (item as Record<string, unknown>).subtitle_text === 'string' ||
          typeof (item as Record<string, unknown>).text === 'string') &&
        (typeof (item as Record<string, unknown>).start_time === 'number' ||
          typeof (item as Record<string, unknown>).startSec === 'number'),
    );
    if (valid.length) return valid;
    for (const item of value) {
      const found = findSubtitles(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) {
      if (typeof child === 'string' && (child.trim().startsWith('{') || child.trim().startsWith('['))) {
        try {
          const found = findSubtitles(JSON.parse(child), depth + 1);
          if (found) return found;
        } catch {
          // 非 JSON 字符串无需处理。
        }
      }
      const found = findSubtitles(child, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function readTaskId(result: Record<string, unknown>): string | undefined {
  const nested = result.task as Record<string, unknown> | undefined;
  const id = result.task_id ?? result.taskId ?? nested?.id;
  return id == null ? undefined : String(id);
}

interface LocalSherpaAsrConfig {
  exePath: string;
  modelKind: 'sense_voice' | 'paraformer';
  modelPath: string;
  tokensPath: string;
}

async function findFileInTree(
  dir: string,
  targetNameLower: string,
  maxDepth = 4,
): Promise<string | undefined> {
  if (maxDepth < 0 || !(await exists(dir))) return undefined;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (!entry.isDirectory() && entry.name.toLowerCase() === targetNameLower) {
      return full;
    }
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = await findFileInTree(path.join(dir, entry.name), targetNameLower, maxDepth - 1);
    if (found) return found;
  }
  return undefined;
}

async function inspectSherpaModelDir(
  dir: string,
): Promise<Pick<LocalSherpaAsrConfig, 'modelKind' | 'modelPath' | 'tokensPath'> | null> {
  const tokensPath = path.join(dir, 'tokens.txt');
  if (!(await exists(tokensPath))) return null;
  const nameLower = path.basename(dir).toLowerCase();
  const int8Path = path.join(dir, 'model.int8.onnx');
  const fp32Path = path.join(dir, 'model.onnx');
  const modelPath = (await exists(int8Path))
    ? int8Path
    : (await exists(fp32Path))
      ? fp32Path
      : '';
  if (!modelPath) return null;

  if (nameLower.includes('sense-voice') || nameLower.includes('sensevoice')) {
    return { modelKind: 'sense_voice', modelPath, tokensPath };
  }
  if (nameLower.includes('paraformer')) {
    return { modelKind: 'paraformer', modelPath, tokensPath };
  }
  return null;
}

async function resolveLocalSherpaAsr(): Promise<LocalSherpaAsrConfig | null> {
  const runtimeRoot = await resolveRuntimeRoot();
  const sherpaRoot = runtimeRoot ? path.join(runtimeRoot, 'sherpa') : '';

  const envExe = process.env.SHERPA_ASR_EXE?.trim();
  const exePath =
    envExe && (await exists(envExe))
      ? envExe
      : sherpaRoot
        ? await findFileInTree(sherpaRoot, 'sherpa-onnx-offline.exe', 4)
        : undefined;
  if (!exePath) return null;

  const envModelDir = process.env.SHERPA_ASR_MODEL_DIR?.trim();
  if (envModelDir) {
    const fromEnv = await inspectSherpaModelDir(envModelDir);
    if (fromEnv) return { exePath, ...fromEnv };
  }

  if (!sherpaRoot || !(await exists(sherpaRoot))) return null;
  const entries = await fs.readdir(sherpaRoot, { withFileTypes: true }).catch(() => []);
  const senseCandidates: LocalSherpaAsrConfig[] = [];
  const paraCandidates: LocalSherpaAsrConfig[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const inspected = await inspectSherpaModelDir(path.join(sherpaRoot, entry.name));
    if (!inspected) continue;
    if (inspected.modelKind === 'sense_voice') senseCandidates.push({ exePath, ...inspected });
    else paraCandidates.push({ exePath, ...inspected });
  }
  return senseCandidates[0] ?? paraCandidates[0] ?? null;
}

function canUseMediaKitCloudFallback(): boolean {
  return Boolean(
    (process.env.DOUBAO_OFFICE_PLATFORM_APP_ID?.trim() &&
      process.env.DOUBAO_OFFICE_AGENT_NAME?.trim()) ||
      process.env.MEDIAKIT_CLI_PATH?.trim(),
  );
}

async function recognizeWithLocalSherpaAsr(
  config: LocalSherpaAsrConfig,
  params: {
    mediaAbsPath: string;
    scriptLines: ShotDialogueLine[];
    mediaDurationSec?: number;
  },
): Promise<ShotDialogueAlignment & { rawCueCount: number }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-asr-'));
  const wavPath = path.join(tmpDir, 'audio_16k.wav');
  try {
    await execFileP(
      'ffmpeg',
      ['-y', '-i', params.mediaAbsPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath],
      { windowsHide: true, timeout: 120_000 },
    );

    const args =
      config.modelKind === 'sense_voice'
        ? [
            `--sense-voice-model=${config.modelPath}`,
            `--tokens=${config.tokensPath}`,
            '--sense-voice-language=zh',
            '--sense-voice-use-itn=true',
            '--num-threads=4',
            wavPath,
          ]
        : [
            `--paraformer=${config.modelPath}`,
            `--tokens=${config.tokensPath}`,
            '--num-threads=4',
            wavPath,
          ];

    const { stdout, stderr } = await execFileP(config.exePath, args, {
      cwd: path.dirname(config.exePath),
      windowsHide: true,
      encoding: 'buffer',
      maxBuffer: 10 * 1024 * 1024,
      timeout: 120_000,
    });
    const combined = `${decodeChildOutput(stdout as Buffer)}\n${decodeChildOutput(stderr as Buffer)}`;
    const parsed = parseSherpaOfflineOutput(combined);
    if (!parsed) {
      throw new Error(`本地 Sherpa-ONNX 未返回有效识别结果：${combined.slice(-300)}`);
    }

    const cues = alignTokenTimestampsToScript({
      tokens: parsed.tokens,
      scriptLines: params.scriptLines,
      mediaDurationSec: params.mediaDurationSec ?? 0,
    });

    return {
      provider:
        config.modelKind === 'sense_voice'
          ? 'sherpa-sensevoice-local'
          : 'sherpa-paraformer-local',
      language: 'cmn-Hans-CN',
      alignedAt: new Date().toISOString(),
      cues,
      rawCueCount: parsed.tokens.length,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * 优先使用本地离线 Sherpa-ONNX（SenseVoice/Paraformer）获取逐字时间戳并强制对齐剧本；
 * 仅在本地模型未安装且具备 Doubao MediaKit 运行时标识时回退到 mediakit-cli。
 */
export async function recognizeDialogueAlignment(params: {
  mediaAbsPath: string;
  scriptLines: ShotDialogueLine[];
  mediaDurationSec?: number;
}): Promise<ShotDialogueAlignment & { rawCueCount: number; taskId?: string }> {
  const localConfig = await resolveLocalSherpaAsr();
  if (localConfig) {
    return recognizeWithLocalSherpaAsr(localConfig, params);
  }

  if (!canUseMediaKitCloudFallback()) {
    throw new MediaKitCliUnavailableError();
  }

  const submitted = await runJson('mediakit-cli', [
    'video',
    'asr-subtitles',
    '--video-url',
    params.mediaAbsPath,
    '--language',
    'cmn-Hans-CN',
    '--enable-confidence=true',
  ]);

  const taskId = readTaskId(submitted);
  let finalResult = submitted;
  if (taskId && !findSubtitles(finalResult)) {
    finalResult = await runJson(
      'mediakit-cli',
      ['shared', 'query-task', '--task-id', taskId, '--poll-complete'],
      15 * 60 * 1000,
    );
  }

  const rawItems = findSubtitles(finalResult) ?? [];
  const asrCues: DialogueAlignmentCue[] = rawItems.map((item) => ({
    startSec: Number(item.start_time ?? item.startSec ?? 0),
    endSec: Number(item.end_time ?? item.endSec ?? 0),
    text: String(item.subtitle_text ?? item.text ?? '').trim(),
    confidence: typeof item.confidence === 'number' ? item.confidence : undefined,
  }));

  const corrected = correctAlignmentWithScript(asrCues, params.scriptLines);
  const cues = clampAlignmentCues(corrected, params.mediaDurationSec ?? 0);

  return {
    provider: 'mediakit-asr',
    language: 'cmn-Hans-CN',
    alignedAt: new Date().toISOString(),
    cues,
    taskId,
    rawCueCount: asrCues.length,
  };
}
