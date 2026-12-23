import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DramaProject,
  GeneratedMusicTrackResult,
  ScanMusicLibrariesResult,
} from '../../shared/types';
import { moodLabel, musicGenerationKey } from '../../shared/musicLibrary';
import {
  buildAtmosphereMusicPrompt,
  buildStableAudioWorkflow,
  clampMusicDurationSec,
} from '../../shared/stableAudio';
import { executeComfyWorkflow } from './comfyEngine';
import { ensureComfyRuntime } from './comfyRuntime';
import {
  addGeneratedMusicTrack,
  aiGeneratedMusicLibraryDir,
  findGeneratedMusicTrack,
  scanMusicLibraries,
} from './musicLibraryScanner';

export interface GenerateProjectMusicOptions {
  repoRoot: string;
  project: DramaProject;
  projectDir: string;
  libraryRoots: Array<string | undefined | null>;
  baseUrl: string;
  checkpointName?: string;
  textEncoderName?: string;
  steps?: number;
  cfg?: number;
  maxDurationSec?: number;
  request: {
    segmentId?: string;
    moodId?: string;
    prompt?: string;
    context?: string;
    durationSec?: number;
    seed?: number;
    generationKey?: string;
    replaceTrackId?: string;
    ifMissing?: boolean;
    preserveExisting?: boolean;
  };
}

function safeFileToken(value: string): string {
  return value
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'music';
}

export async function generateProjectMusicTrack(
  options: GenerateProjectMusicOptions,
): Promise<GeneratedMusicTrackResult> {
  const { project, request } = options;
  const moodId = request.moodId || 'custom';
  const generationKey = request.generationKey || musicGenerationKey(moodId);
  const libraryDir = aiGeneratedMusicLibraryDir(options.projectDir);

  if (request.ifMissing) {
    const earlyScan = await scanMusicLibraries(options.libraryRoots);
    const earlyLibrary = earlyScan.libraries.find(
      (item) => item.root === libraryDir || item.id === 'ai-generated-atmosphere',
    );
    const existing = earlyLibrary
      ? findGeneratedMusicTrack(earlyLibrary.tracks, {
          generationKey,
          moodId,
          replaceTrackId: request.replaceTrackId,
        })
      : undefined;
    if (existing?.absPath) {
      return {
        ...earlyScan,
        libraryId: earlyLibrary?.id ?? 'ai-generated-atmosphere',
        trackId: existing.id,
        globalTrackId: `${earlyLibrary?.id ?? 'ai-generated-atmosphere'}:${existing.id}`,
        title: existing.title,
        absPath: existing.absPath,
        durationSec: existing.durationSec,
        prompt: existing.generation?.prompt ?? '',
        seed: existing.generation?.seed ?? 0,
        reused: true,
      };
    }
  }

  const runtime = await ensureComfyRuntime(options.repoRoot, {
    comfy: { baseUrl: options.baseUrl, stableAudio: { checkpointName: options.checkpointName, textEncoderName: options.textEncoderName } },
  } as any);

  if (!runtime.reachable) {
    throw new Error(runtime.error || 'ComfyUI 未启动，无法生成 Stable Audio 配乐');
  }
  if (!runtime.nodeReady) {
    throw new Error(runtime.error || '当前 ComfyUI 不支持 Stable Audio 3 音频节点');
  }
  if (runtime.missingModels.length > 0) {
    throw new Error(
      `Stable Audio 模型未就绪：${runtime.missingModels.join('、')}。请运行 scripts/runtime/download-stable-audio.ps1`,
    );
  }

  const durationSec = clampMusicDurationSec(request.durationSec, options.maxDurationSec ?? 60);
  const seed = Number.isInteger(request.seed) ? (request.seed as number) >>> 0 : Math.floor(Math.random() * 2 ** 31);
  const prompt = buildAtmosphereMusicPrompt({
    moodId,
    userPrompt: request.prompt,
    context: request.context,
  });
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const token = safeFileToken(generationKey);
  const filenameBase = `sa3-${token}-${stamp}-${seed}`;
  const tempDir = path.join(options.projectDir, 'h3-media', 'music-library', '.generated-tmp');
  const workflow = buildStableAudioWorkflow({
    prompt,
    durationSec,
    seed,
    checkpointName: runtime.checkpointName,
    textEncoderName: runtime.textEncoderName,
    steps: options.steps,
    cfg: options.cfg,
    filenamePrefix: `cineforge/${filenameBase}`,
  });

  const generated = await executeComfyWorkflow(
    options.baseUrl,
    workflow,
    tempDir,
    filenameBase,
    undefined,
    undefined,
    30 * 60 * 1000,
  );
  if (!generated.absPath) throw new Error('Stable Audio 未返回音频文件');

  const title = `AI氛围·${moodLabel(moodId)}`;
  const track = await addGeneratedMusicTrack(libraryDir, {
    sourcePath: generated.absPath,
    title,
    moodIds: [moodId],
    prompt,
    seed,
    durationSec,
    model: runtime.checkpointName,
    generationKey,
    segmentId: request.segmentId,
    replaceTrackId: request.replaceTrackId,
    createVersion: request.preserveExisting,
  });
  await fs.rm(generated.absPath, { force: true }).catch(() => undefined);

  const scan: ScanMusicLibrariesResult = await scanMusicLibraries(options.libraryRoots);
  const library = scan.libraries.find((item) => item.root === libraryDir || item.id === 'ai-generated-atmosphere');
  const libraryId = library?.id ?? 'ai-generated-atmosphere';
  const scannedTrack = library?.tracks.find((item) => item.id === track.id) ?? track;

  return {
    ...scan,
    libraryId,
    trackId: scannedTrack.id,
    globalTrackId: `${libraryId}:${scannedTrack.id}`,
    title: scannedTrack.title,
    absPath: scannedTrack.absPath ?? track.absPath!,
    durationSec,
    prompt,
    seed,
  };
}
