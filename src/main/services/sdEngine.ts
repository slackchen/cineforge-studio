import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DialogueEmotion, EngineSettings } from '../../shared/types';
import { probeMediaDuration } from './ffmpegRenderer';
import type { VramCoordinator } from './vramCoordinator';

export interface SdLocalImageParams {
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  seed: number;
  outputPngPath: string;
  refImageAbsPaths?: string[];
  steps?: number;
  cfgScale?: number;
}

export async function generateImageWithSdCli(
  settings: EngineSettings,
  vram: VramCoordinator,
  params: SdLocalImageParams,
  onProgress?: (pct: number, message: string) => void,
  abortSignal?: AbortSignal,
): Promise<string> {
  const { sdCliPath, diffusionModelPath, llmEncoderPath, vaePath, steps, cfgScale, useRefLock, offloadToCpu } =
    settings.sdLocal;

  if (!sdCliPath || !diffusionModelPath || !llmEncoderPath || !vaePath) {
    throw new Error('请先在「本地引擎」页完成 sd-cli.exe 与 FLUX.2-klein / Qwen3-4B / VAE 路径配置');
  }

  await Promise.all([
    fs.access(sdCliPath),
    fs.access(diffusionModelPath),
    fs.access(llmEncoderPath),
    fs.access(vaePath),
  ]).catch(() => {
    throw new Error('找不到内置生图引擎或模型文件，请检查 runtime/sd 与 runtime/models 目录');
  });

  await vram.acquireForVisual(settings);
  await fs.mkdir(path.dirname(params.outputPngPath), { recursive: true });

  // Align dimensions to multiples of 16 for FLUX.2 latent space
  const width = Math.max(256, Math.round(params.width / 16) * 16);
  const height = Math.max(256, Math.round(params.height / 16) * 16);
  const totalSteps = params.steps ?? steps ?? 4;
  const cfg = params.cfgScale ?? cfgScale ?? 1.0;

  const args: string[] = [
    '--diffusion-model',
    diffusionModelPath,
    '--llm',
    llmEncoderPath,
    '--vae',
    vaePath,
    '-p',
    params.prompt,
    '-W',
    String(width),
    '-H',
    String(height),
    '--steps',
    String(totalSteps),
    '--cfg-scale',
    String(cfg),
    '-s',
    String(Math.max(1, Math.floor(params.seed))),
    '--rng',
    'cpu',
    '--attn-type',
    'off,diffusion=flash',
    '-o',
    params.outputPngPath,
  ];

  if (offloadToCpu) {
    args.push('--offload-to-cpu', '--vae-tiling');
  }

  if (useRefLock && params.refImageAbsPaths?.length) {
    for (const refPath of params.refImageAbsPaths.slice(0, 4)) {
      try {
        await fs.access(refPath);
        args.push('-r', refPath);
      } catch {
        // Ignore missing reference image
      }
    }
  }

  onProgress?.(8, '正在加载 FLUX.2-klein 4B 模型...');

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(sdCliPath, args, {
      cwd: path.dirname(sdCliPath),
      windowsHide: true,
    });

    let stderrTail = '';
    let aborted = false;

    const handleAbort = () => {
      aborted = true;
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    };
    abortSignal?.addEventListener('abort', handleAbort, { once: true });

    const parseOutput = (chunk: Buffer) => {
      const text = chunk.toString();
      stderrTail += text;
      if (stderrTail.length > 5000) stderrTail = stderrTail.slice(-3000);

      // Parse step markers like "| 2/4" or "step 2/4"
      const match = text.match(/(\d+)\s*\/\s*(\d+)/);
      if (match) {
        const cur = Number.parseInt(match[1], 10);
        const max = Number.parseInt(match[2], 10);
        if (max > 0 && cur <= max) {
          const pct = Math.min(96, 15 + Math.round((cur / max) * 80));
          onProgress?.(pct, `FLUX.2 生图采样中 (${cur}/${max})`);
        }
      }
    };

    proc.stdout.on('data', parseOutput);
    proc.stderr.on('data', parseOutput);

    proc.on('error', (err) => {
      abortSignal?.removeEventListener('abort', handleAbort);
      reject(err);
    });

    proc.on('exit', (code) => {
      abortSignal?.removeEventListener('abort', handleAbort);
      if (aborted) {
        reject(new Error('已取消本地 AI 生图'));
        return;
      }
      if (code === 0) resolve();
      else reject(new Error(`sd-cli 生图失败 (code=${code}): ${stderrTail.slice(-350)}`));
    });
  });

  const stat = await fs.stat(params.outputPngPath).catch(() => null);
  if (!stat || stat.size < 1024) {
    throw new Error('sd-cli 执行完成但未产出有效 PNG 图像');
  }

  onProgress?.(100, 'AI 图像生成完成');
  return params.outputPngPath;
}

export interface SdLocalVideoParams {
  prompt: string;
  negativePrompt?: string;
  startImageAbsPath: string;
  width: number;
  height: number;
  seed: number;
  outputMp4Path: string;
  targetDurationSec?: number;
}

export function clampValidWanFrameCount(rawFrames: number): number {
  const bounded = Math.max(49, Math.min(81, Math.round(rawFrames)));
  // Wan 2.2 3D VAE requires 4n + 1 frame counts (49, 53, 57, 61, 65, 69, 73, 77, 81)
  const n = Math.round((bounded - 1) / 4);
  return Math.max(49, Math.min(81, n * 4 + 1));
}

function transcodeAviToMp4(
  inputAviPath: string,
  outputMp4Path: string,
  abortSignal?: AbortSignal,
  vf?: string,
  fps?: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputAviPath,
        ...(vf ? ['-vf', vf] : []),
        ...(fps ? ['-r', String(fps)] : []),
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '16',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-an',
        outputMp4Path,
      ],
      { windowsHide: true },
    );

    let stderr = '';
    let aborted = false;
    const handleAbort = () => {
      aborted = true;
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    };
    abortSignal?.addEventListener('abort', handleAbort, { once: true });

    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 3000) stderr = stderr.slice(-1500);
    });
    proc.on('error', (err) => {
      abortSignal?.removeEventListener('abort', handleAbort);
      reject(err);
    });
    proc.on('exit', (code) => {
      abortSignal?.removeEventListener('abort', handleAbort);
      if (aborted) {
        reject(new Error('已取消视频转码'));
        return;
      }
      if (code === 0) resolve();
      else reject(new Error(`AVI 转 MP4 失败 (code=${code}): ${stderr.slice(-260)}`));
    });
  });
}

async function hasCudaBackend(sdCliPath: string): Promise<boolean> {
  return fs
    .access(path.join(path.dirname(sdCliPath), 'ggml-cuda.dll'))
    .then(() => true)
    .catch(() => false);
}

export async function generateVideoWithSdCli(
  settings: EngineSettings,
  vram: VramCoordinator,
  params: SdLocalVideoParams,
  onProgress?: (pct: number, message: string) => void,
  abortSignal?: AbortSignal,
): Promise<{ mp4Path: string; durationSec: number }> {
  const {
    sdCliPath,
    diffusionModelPath,
    highNoiseModelPath,
    loraDir,
    highNoiseLoraName,
    lowNoiseLoraName,
    t5EncoderPath,
    vaePath,
    preset,
    steps,
    highNoiseSteps,
    cfgScale,
    fps,
    defaultFrames,
    offloadToCpu,
  } = settings.videoLocal;

  if (!sdCliPath || !diffusionModelPath || !t5EncoderPath || !vaePath) {
    throw new Error('请先在「本地引擎」页完成 Wan2.2 视频模型、UMT5 与 VAE 路径配置');
  }

  const isDualMoE =
    preset === 'wan22_i2v_a14b_4step' && Boolean(highNoiseModelPath);

  const checkPaths = [sdCliPath, diffusionModelPath, t5EncoderPath, vaePath, params.startImageAbsPath];
  if (isDualMoE && highNoiseModelPath) {
    checkPaths.push(highNoiseModelPath);
  }

  await Promise.all(checkPaths.map((p) => fs.access(p))).catch(() => {
    throw new Error('找不到内置 AI 视频模型或首帧图片，请检查 runtime/models 目录');
  });

  await vram.acquireForVisual(settings);
  await fs.mkdir(path.dirname(params.outputMp4Path), { recursive: true });
  const isCuda = await hasCudaBackend(sdCliPath);

  const width = Math.max(256, Math.round(params.width / 16) * 16);
  const height = Math.max(256, Math.round(params.height / 16) * 16);
  // sd::wan_audio::build_audio_buckets (wan::s2v_audio_window) hardcodes fps=16.
  const safeFps = 16;
  const desiredFrames = params.targetDurationSec
    ? Math.round(params.targetDurationSec * safeFps)
    : defaultFrames || 65;
  const videoFrames = clampValidWanFrameCount(desiredFrames);
  const rawAviPath = params.outputMp4Path.replace(/\.mp4$/i, '') + `_raw_${Date.now().toString(36)}.avi`;

  const isFastWan5B = !isDualMoE && (preset === 'fastwan_3step' || /fastwan/i.test(diffusionModelPath));
  let finalPrompt = params.prompt;
  if (isDualMoE && loraDir && highNoiseLoraName && lowNoiseLoraName) {
    const loraOk = await fs.access(loraDir).then(() => true).catch(() => false);
    if (loraOk) {
      finalPrompt = `${params.prompt} <lora:${lowNoiseLoraName}:1><lora:|high_noise|${highNoiseLoraName}:1>`;
    }
  }

  const args: string[] = [
    '-M',
    'vid_gen',
    '--diffusion-model',
    diffusionModelPath,
    ...(isDualMoE && highNoiseModelPath ? ['--high-noise-diffusion-model', highNoiseModelPath] : []),
    '--vae',
    vaePath,
    '--t5xxl',
    t5EncoderPath,
    ...(isDualMoE && loraDir ? ['--lora-model-dir', loraDir] : []),
    '-i',
    params.startImageAbsPath,
    '-p',
    finalPrompt,
    '-W',
    String(width),
    '-H',
    String(height),
    '--video-frames',
    String(videoFrames),
    '--fps',
    String(safeFps),
    '--vae-tiling',
    '--vae-tile-size',
    '256x256',
    '--temporal-tiling',
    '--attn-type',
    isCuda ? 'off,diffusion=sage' : 'off,diffusion=flash',
    '--rng',
    'cpu',
    '-s',
    String(Math.max(1, Math.floor(params.seed))),
    '-o',
    rawAviPath,
  ];

  if (isDualMoE) {
    const total = Math.max(4, steps || 4);
    const high = Math.max(1, Math.min(total - 1, highNoiseSteps || 2));
    const low = Math.max(1, total - high);
    args.push(
      '--sampling-method',
      'euler',
      '--scheduler',
      'simple',
      '--steps',
      String(low),
      '--high-noise-steps',
      String(high),
      '--cfg-scale',
      String(cfgScale || 1.0),
      '--flow-shift',
      '5.0',
      '-n',
      '变形, 鬼畜, 换脸, 发色变化, 模糊, 静止不动, distorted face, morphing, sudden jump cut, blurry, watermark',
    );
  } else if (isFastWan5B) {
    args.push('--sampling-method', 'lcm', '--steps', '3', '--cfg-scale', '1', '--sigmas', '1,0.757,0.522,0');
  } else {
    args.push(
      '--sampling-method',
      'euler',
      '--steps',
      String(Math.max(8, steps || 20)),
      '--cfg-scale',
      String(Math.max(1.0, cfgScale || 5.0)),
      '--flow-shift',
      '5.0',
    );
    if (params.negativePrompt) {
      args.push('-n', params.negativePrompt);
    }
  }

  onProgress?.(6, isDualMoE ? '正在加载 Wan2.2-I2V-A14B 电影级动画引擎...' : '正在加载 Wan2.2 5B 视频引擎...');

  const runOnce = (forceOffload: boolean, vaeOnCpu: boolean) => {
    const runArgs = [...args];
    if (forceOffload) {
      runArgs.push('--offload-to-cpu');
    }
    const backendParts: string[] = [];
    if (isDualMoE) {
      backendParts.push('te=cpu');
    }
    if (vaeOnCpu) {
      backendParts.push('vae=cpu');
    }
    if (backendParts.length > 0) {
      runArgs.push('--backend', backendParts.join(','));
    }

    return new Promise<void>((resolve, reject) => {
      const proc = spawn(sdCliPath, runArgs, {
        cwd: path.dirname(sdCliPath),
        windowsHide: true,
      });

      let stderrTail = '';
      let aborted = false;

      const handleAbort = () => {
        aborted = true;
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
      };
      abortSignal?.addEventListener('abort', handleAbort, { once: true });

      const parseOutput = (chunk: Buffer) => {
        const text = chunk.toString();
        stderrTail += text;
        if (stderrTail.length > 6000) stderrTail = stderrTail.slice(-3000);

        const match = text.match(/(\d+)\s*\/\s*(\d+)/);
        if (match) {
          const cur = Number.parseInt(match[1], 10);
          const max = Number.parseInt(match[2], 10);
          if (max > 0 && cur <= max) {
            const pct = Math.min(90, 14 + Math.round((cur / max) * 76));
            onProgress?.(pct, `AI 视频动态生成中 (${cur}/${max})`);
          }
        }
      };

      proc.stdout.on('data', parseOutput);
      proc.stderr.on('data', parseOutput);

      proc.on('error', (err) => {
        abortSignal?.removeEventListener('abort', handleAbort);
        reject(err);
      });

      proc.on('exit', (code) => {
        abortSignal?.removeEventListener('abort', handleAbort);
        if (aborted) {
          reject(new Error('已取消本地 AI 视频生成'));
          return;
        }
        if (code === 0) resolve();
        else reject(new Error(`sd-cli 视频生成失败 (code=${code}): ${stderrTail.slice(-380)}`));
      });
    });
  };

  try {
    try {
      await runOnce(offloadToCpu, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const isOom =
        /workspace allocation|weight preparation|device memory precheck|out of memory|OUT_OF_DEVICE_MEMORY|failed to allocate/i.test(
          msg,
        );
      if (isOom && !abortSignal?.aborted) {
        onProgress?.(10, '显存波动，正在释放并切换低显存 VAE CPU 兜底重试...');
        await fs.rm(rawAviPath, { force: true }).catch(() => {});
        await new Promise((r) => setTimeout(r, 2500));
        await runOnce(true, true);
      } else {
        throw err;
      }
    }

    onProgress?.(93, '正在封装 H.264 视频片段...');
    await transcodeAviToMp4(rawAviPath, params.outputMp4Path, abortSignal);

    const stat = await fs.stat(params.outputMp4Path).catch(() => null);
    if (!stat || stat.size < 10240) {
      throw new Error('本地 AI 视频生成未产出有效 MP4 文件');
    }

    const durationSec = (await probeMediaDuration(params.outputMp4Path)) || videoFrames / safeFps;
    onProgress?.(100, 'AI 剧集动画片段完成');
    return { mp4Path: params.outputMp4Path, durationSec };
  } finally {
    await fs.rm(rawAviPath, { force: true }).catch(() => {});
  }
}

function runFfmpegArgs(args: string[], abortSignal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { windowsHide: true });
    let stderr = '';
    let aborted = false;
    const handleAbort = () => {
      aborted = true;
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    };
    abortSignal?.addEventListener('abort', handleAbort, { once: true });
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 3000) stderr = stderr.slice(-1500);
    });
    proc.on('error', (err) => {
      abortSignal?.removeEventListener('abort', handleAbort);
      reject(err);
    });
    proc.on('exit', (code) => {
      abortSignal?.removeEventListener('abort', handleAbort);
      if (aborted) reject(new Error('已取消音视频处理'));
      else if (code === 0) resolve();
      else reject(new Error(`FFmpeg 执行失败 (code=${code}): ${stderr.slice(-260)}`));
    });
  });
}

export interface S2vDialogueAudioItem {
  speakerId: string;
  absWavPath: string;
  durationSec: number;
  emotion?: DialogueEmotion;
}

export interface S2vPlannedTurn {
  speakerId: string;
  emotion?: DialogueEmotion;
  outputStartFrame: number;
  /** Exact frames emitted into the stitched video (undefined on final turn to keep natural silent tail). */
  exactOutputFrames?: number;
  wavWindowStartSec: number;
  /** 0 for first turn; 1 for carry-frame turns (drops duplicate init frame while preserving zero audio-visual drift). */
  trimLeadingFrames: number;
  items: Array<{
    absWavPath: string;
    startInWavSec: number;
    trimAudioStartSec?: number;
    durationSec: number;
  }>;
  wavContentEndSec: number;
}

/**
 * Splits a multi-line dialogue track into per-speaker Wan2.2-S2V turns so that
 * during each turn ONLY that speaker's audio drives the isolated prompt and facial animation.
 */
export function planS2vSpeakerTurns(
  items: S2vDialogueAudioItem[],
  opts?: {
    fps?: number;
    leadInSec?: number;
    gapSec?: number;
    tailSec?: number;
    maxChunkSec?: number;
  },
): S2vPlannedTurn[] {
  if (items.length === 0) return [];
  const fps = opts?.fps ?? 16;
  const leadInSec = opts?.leadInSec ?? 0.14;
  const gapSec = opts?.gapSec ?? 0.28;
  const tailSec = opts?.tailSec ?? 0.20;
  const maxChunkSec = opts?.maxChunkSec ?? 4.8;

  let cursor = leadInSec;
  const placed = items.map((it, idx) => {
    const dur = Math.max(0.4, it.durationSec);
    const startSec = cursor;
    const endSec = startSec + dur;
    cursor += dur + (idx < items.length - 1 ? gapSec : 0);
    return {
      speakerId: (it.speakerId || 'narrator').trim() || 'narrator',
      absWavPath: it.absWavPath,
      emotion: it.emotion,
      startSec,
      endSec,
      dur,
    };
  });
  const totalEndSec = cursor + tailSec;

  interface SpeakerGroup {
    speakerId: string;
    emotion?: DialogueEmotion;
    items: typeof placed;
  }
  const groups: SpeakerGroup[] = [];
  for (const p of placed) {
    const last = groups[groups.length - 1];
    if (last && last.speakerId === p.speakerId) {
      last.items.push(p);
    } else {
      groups.push({ speakerId: p.speakerId, emotion: p.emotion, items: [p] });
    }
  }

  if (groups.length === 1 && totalEndSec <= 5.05) {
    return [
      {
        speakerId: groups[0].speakerId,
        emotion: groups[0].emotion,
        outputStartFrame: 0,
        exactOutputFrames: undefined,
        wavWindowStartSec: 0,
        trimLeadingFrames: 0,
        items: groups[0].items.map((it) => ({
          absWavPath: it.absWavPath,
          startInWavSec: Number(it.startSec.toFixed(4)),
          durationSec: Number(it.dur.toFixed(4)),
        })),
        wavContentEndSec: Number(totalEndSec.toFixed(4)),
      },
    ];
  }

  const groupWindows: Array<{ group: SpeakerGroup; startFrame: number; endFrame: number }> = [];
  let gStartFrame = 0;
  for (let g = 0; g < groups.length; g++) {
    let gEndFrame: number;
    if (g < groups.length - 1) {
      const prevEnd = groups[g].items[groups[g].items.length - 1].endSec;
      const nextStart = groups[g + 1].items[0].startSec;
      const midpoint = (prevEnd + nextStart) / 2;
      gEndFrame = Math.max(gStartFrame + 1, Math.round(midpoint * fps));
    } else {
      gEndFrame = Math.max(gStartFrame + 1, Math.ceil(totalEndSec * fps));
    }
    groupWindows.push({ group: groups[g], startFrame: gStartFrame, endFrame: gEndFrame });
    gStartFrame = gEndFrame;
  }

  const maxSpanFrames = Math.max(16, Math.min(76, Math.floor(maxChunkSec * fps)));
  interface SliceSpec {
    group: SpeakerGroup;
    startFrame: number;
    endFrame: number;
  }
  const slices: SliceSpec[] = [];
  for (const gw of groupWindows) {
    const span = gw.endFrame - gw.startFrame;
    if (span <= maxSpanFrames) {
      slices.push(gw);
    } else {
      const subCount = Math.ceil(span / maxSpanFrames);
      const baseLen = Math.floor(span / subCount);
      const rem = span % subCount;
      let cur = gw.startFrame;
      for (let s = 0; s < subCount; s++) {
        const len = baseLen + (s < rem ? 1 : 0);
        slices.push({ group: gw.group, startFrame: cur, endFrame: cur + len });
        cur += len;
      }
    }
  }

  return slices.map((sl, turnIdx) => {
    const trimLeadingFrames = turnIdx === 0 ? 0 : 1;
    const wavWindowStartSec = Math.max(0, (sl.startFrame - trimLeadingFrames) / fps);
    const isLast = turnIdx === slices.length - 1;
    const windowEndSec = isLast ? totalEndSec : sl.endFrame / fps;
    const exactOutputFrames = isLast ? undefined : sl.endFrame - sl.startFrame;
    const wavContentEndSec = Number(Math.max(0.2, windowEndSec - wavWindowStartSec).toFixed(4));

    const sliceItems: S2vPlannedTurn['items'] = [];
    for (const it of sl.group.items) {
      const ovStart = Math.max(it.startSec, wavWindowStartSec);
      const ovEnd = Math.min(it.endSec, windowEndSec);
      if (ovEnd > ovStart + 0.02) {
        const trimOffset = ovStart > it.startSec + 0.001 ? Number((ovStart - it.startSec).toFixed(4)) : undefined;
        sliceItems.push({
          absWavPath: it.absWavPath,
          startInWavSec: Number(Math.max(0, ovStart - wavWindowStartSec).toFixed(4)),
          ...(trimOffset ? { trimAudioStartSec: trimOffset } : {}),
          durationSec: Number((ovEnd - ovStart).toFixed(4)),
        });
      }
    }

    return {
      speakerId: sl.group.speakerId,
      emotion: sl.group.emotion,
      outputStartFrame: sl.startFrame,
      exactOutputFrames,
      wavWindowStartSec: Number(wavWindowStartSec.toFixed(4)),
      trimLeadingFrames,
      items: sliceItems,
      wavContentEndSec,
    };
  });
}

export async function buildTimedDrivingWav(
  items: Array<{
    absWavPath: string;
    startInWavSec: number;
    trimAudioStartSec?: number;
    durationSec?: number;
  }>,
  outputWavPath: string,
  totalDurationSec: number,
  abortSignal?: AbortSignal,
): Promise<{ wavPath: string; durationSec: number }> {
  await fs.mkdir(path.dirname(outputWavPath), { recursive: true });
  const safeTotal = Math.max(0.5, totalDurationSec);

  if (items.length === 0) {
    await runFfmpegArgs(
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `anullsrc=r=16000:cl=mono:d=${safeTotal.toFixed(3)}`,
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'pcm_s16le',
        outputWavPath,
      ],
      abortSignal,
    );
    const actualDur = (await probeMediaDuration(outputWavPath)) || safeTotal;
    return { wavPath: outputWavPath, durationSec: actualDur };
  }

  const args: string[] = [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `anullsrc=r=16000:cl=mono:d=${safeTotal.toFixed(3)}`,
  ];
  const filterParts: string[] = [];
  const mixInputs: string[] = ['[0:a]'];

  items.forEach((p, idx) => {
    const inIdx = idx + 1;
    if (p.trimAudioStartSec && p.trimAudioStartSec > 0.005) {
      args.push('-ss', p.trimAudioStartSec.toFixed(3));
    }
    args.push('-i', p.absWavPath);
    const lbl = `[d${inIdx}]`;
    const delayMs = Math.max(0, Math.round(p.startInWavSec * 1000));
    filterParts.push(
      `[${inIdx}:a]aformat=sample_rates=16000:channel_layouts=mono,adelay=${delayMs}${lbl}`,
    );
    mixInputs.push(lbl);
  });

  filterParts.push(
    `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0[out]`,
  );

  args.push(
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[out]',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-c:a',
    'pcm_s16le',
    outputWavPath,
  );
  await runFfmpegArgs(args, abortSignal);

  const actualDur = (await probeMediaDuration(outputWavPath)) || safeTotal;
  return { wavPath: outputWavPath, durationSec: actualDur };
}

/**
 * Builds one continuous driving WAV matching `ffmpegRenderer` timing exactly:
 * `leadInSec` (0.14s) + line1 + `gapSec` (0.28s) + line2 + ... + `tailSec` (0.20s).
 */
export async function buildShotDrivingAudioTrack(
  items: Array<{ absWavPath: string; durationSec: number }>,
  outputWavPath: string,
  opts?: { leadInSec?: number; gapSec?: number; tailSec?: number },
): Promise<{ wavPath: string; durationSec: number }> {
  if (items.length === 0) {
    throw new Error('没有可用的对白 WAV 文件，无法合成对口型驱动音轨');
  }

  const leadInSec = opts?.leadInSec ?? 0.14;
  const gapSec = opts?.gapSec ?? 0.28;
  const tailSec = opts?.tailSec ?? 0.20;

  let cursorSec = leadInSec;
  const timedItems: Array<{ absWavPath: string; startInWavSec: number; durationSec: number }> = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const probed = it.durationSec > 0 ? it.durationSec : await probeMediaDuration(it.absWavPath);
    const dur = Math.max(0.4, probed);
    timedItems.push({ absWavPath: it.absWavPath, startInWavSec: cursorSec, durationSec: dur });
    cursorSec += dur + (i < items.length - 1 ? gapSec : 0);
  }
  const totalDurationSec = Number((cursorSec + tailSec).toFixed(3));
  return buildTimedDrivingWav(timedItems, outputWavPath, totalDurationSec);
}

export interface SdLocalS2VTurnSpec {
  prompt: string;
  negativePrompt?: string;
  drivingAudioAbsPath: string;
  drivingAudioDurationSec: number;
  trimLeadingFrames?: number;
  exactOutputFrames?: number;
  label?: string;
}

export interface SdLocalS2VVideoParams {
  prompt: string;
  negativePrompt?: string;
  startImageAbsPath: string;
  drivingAudioAbsPath: string;
  drivingAudioDurationSec: number;
  width: number;
  height: number;
  seed: number;
  outputMp4Path: string;
  turns?: SdLocalS2VTurnSpec[];
}

export async function generateAudioDrivenVideoWithSdCli(
  settings: EngineSettings,
  vram: VramCoordinator,
  params: SdLocalS2VVideoParams,
  onProgress?: (pct: number, message: string) => void,
  abortSignal?: AbortSignal,
): Promise<{ mp4Path: string; durationSec: number }> {
  const {
    sdCliPath,
    s2vModelPath,
    audioEncoderPath,
    s2vLoraName,
    s2vSteps,
    s2vCfgScale,
    loraDir,
    t5EncoderPath,
    vaePath,
    offloadToCpu,
  } = settings.videoLocal;

  if (!sdCliPath || !s2vModelPath || !audioEncoderPath || !t5EncoderPath || !vaePath) {
    throw new Error('请先在「本地引擎」页完成 Wan2.2-S2V 模型与 wav2vec2 音频编码器路径配置');
  }

  const audioCheckPaths = params.turns?.length
    ? params.turns.map((t) => t.drivingAudioAbsPath)
    : [params.drivingAudioAbsPath];
  await Promise.all([
    fs.access(sdCliPath),
    fs.access(s2vModelPath),
    fs.access(audioEncoderPath),
    fs.access(t5EncoderPath),
    fs.access(vaePath),
    fs.access(params.startImageAbsPath),
    ...audioCheckPaths.map((p) => fs.access(p)),
  ]).catch(() => {
    throw new Error('找不到内置 Wan2.2-S2V 音画同步模型、wav2vec2 编码器或驱动音频');
  });

  await vram.acquireForVisual(settings);
  await fs.mkdir(path.dirname(params.outputMp4Path), { recursive: true });
  const isCuda = await hasCudaBackend(sdCliPath);

  const width = Math.max(256, Math.round(params.width / 16) * 16);
  const height = Math.max(256, Math.round(params.height / 16) * 16);
  // sd::wan_audio::build_audio_buckets (wan::s2v_audio_window) hardcodes fps=16.
  const safeFps = 16;

  let loraTag = '';
  if (loraDir && s2vLoraName) {
    const loraOk = await fs.access(path.join(loraDir, `${s2vLoraName}.safetensors`)).then(() => true).catch(() => false);
    if (loraOk) {
      loraTag = ` <lora:${s2vLoraName}:1>`;
    }
  }
  const applyLoraTag = (p: string) => (loraTag ? `${p}${loraTag}` : p);

  const totalDur = Math.max(1.8, params.drivingAudioDurationSec);
  const maxChunkSec = 4.8;
  const hasExplicitTurns = Boolean(params.turns && params.turns.length > 0);
  const chunkCount = hasExplicitTurns
    ? params.turns!.length
    : totalDur > 5.05
      ? Math.min(3, Math.ceil(totalDur / maxChunkSec))
      : 1;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-s2v-'));
  const chunkMp4s: string[] = [];

  try {
    let currentStartPng = params.startImageAbsPath;
    let cursorAudioSec = 0;
    for (let c = 0; c < chunkCount; c++) {
      if (abortSignal?.aborted) throw new Error('已取消音画同步视频生成');
      const turnSpec = hasExplicitTurns ? params.turns![c] : undefined;
      const trimLead = Math.max(0, turnSpec?.trimLeadingFrames ?? 0);

      let chunkAudioDur: number;
      let chunkFrames: number;
      let chunkWav: string;
      if (turnSpec) {
        chunkAudioDur = Math.max(1.6, turnSpec.drivingAudioDurationSec);
        const desiredFrames = turnSpec.exactOutputFrames
          ? trimLead + turnSpec.exactOutputFrames
          : Math.ceil(chunkAudioDur * safeFps);
        chunkFrames = clampValidWanFrameCount(desiredFrames);
        chunkWav = turnSpec.drivingAudioAbsPath;
      } else {
        const startSec = cursorAudioSec;
        chunkAudioDur =
          c === chunkCount - 1
            ? Math.max(1.6, totalDur - startSec)
            : Math.min(maxChunkSec, totalDur - startSec);
        chunkFrames = clampValidWanFrameCount(Math.ceil(chunkAudioDur * safeFps));
        chunkWav =
          chunkCount === 1
            ? params.drivingAudioAbsPath
            : path.join(tmpDir, `chunk_${c}.wav`);
        if (chunkCount > 1) {
          await runFfmpegArgs(
            [
              '-y',
              '-i',
              params.drivingAudioAbsPath,
              '-ss',
              startSec.toFixed(3),
              '-t',
              chunkAudioDur.toFixed(3),
              '-c:a',
              'pcm_s16le',
              chunkWav,
            ],
            abortSignal,
          );
        }
      }

      const rawAvi = path.join(tmpDir, `chunk_${c}.avi`);
      const chunkMp4 = path.join(tmpDir, `chunk_${c}.mp4`);
      const steps = Math.max(4, s2vSteps ?? 6);
      const cfg = s2vCfgScale ?? 1.0;
      const chunkPrompt = applyLoraTag(turnSpec?.prompt || params.prompt);
      const chunkNeg =
        turnSpec?.negativePrompt ||
        params.negativePrompt ||
        '色调艳丽, 过曝, 静态, 模糊, 闭嘴不动, 变形, distorted face, stiff mouth, blurry, watermark';

      const baseArgs = [
        '-M',
        'vid_gen',
        '--diffusion-model',
        s2vModelPath,
        '--audio-encoder',
        audioEncoderPath,
        '--audio',
        chunkWav,
        '--vae',
        vaePath,
        '--t5xxl',
        t5EncoderPath,
        ...(loraDir ? ['--lora-model-dir', loraDir] : []),
        '-i',
        currentStartPng,
        '-p',
        chunkPrompt,
        '-n',
        chunkNeg,
        '-W',
        String(width),
        '-H',
        String(height),
        '--video-frames',
        String(chunkFrames),
        '--fps',
        String(safeFps),
        '--sampling-method',
        'euler',
        '--scheduler',
        'simple',
        '--steps',
        String(steps),
        '--cfg-scale',
        String(cfg),
        '--flow-shift',
        cfg <= 1.5 ? '5.0' : '3.0',
        '--vae-tiling',
        '--vae-tile-size',
        '256x256',
        '--temporal-tiling',
        '--attn-type',
        'off,diffusion=flash',
        '--rng',
        'cpu',
        '-s',
        String(Math.max(1, Math.floor(params.seed) + c * 31)),
        '-o',
        rawAvi,
      ];

      const turnTag = turnSpec?.label ? ` · ${turnSpec.label}` : '';
      onProgress?.(
        Math.round(8 + (c / chunkCount) * 80),
        chunkCount > 1
          ? `Wan2.2-S2V 分角色音画对口型 (${c + 1}/${chunkCount}${turnTag})...`
          : '正在运行 Wan2.2-S2V 音画对口型与表演生成...',
      );

      const runS2vOnce = (forceOffload: boolean, vaeOnCpu: boolean) => {
        const runArgs = [...baseArgs];
        if (forceOffload) runArgs.push('--offload-to-cpu');
        const backendParts = ['te=cpu'];
        if (vaeOnCpu) backendParts.push('vae=cpu');
        runArgs.push('--backend', backendParts.join(','));

        return new Promise<void>((resolve, reject) => {
          const proc = spawn(sdCliPath, runArgs, {
            cwd: path.dirname(sdCliPath),
            windowsHide: true,
          });
          let stderrTail = '';
          let aborted = false;
          const handleAbort = () => {
            aborted = true;
            try {
              proc.kill('SIGTERM');
            } catch {
              // ignore
            }
          };
          abortSignal?.addEventListener('abort', handleAbort, { once: true });

          const parse = (chunk: Buffer) => {
            const txt = chunk.toString();
            stderrTail += txt;
            if (stderrTail.length > 6000) stderrTail = stderrTail.slice(-3000);
            const m = txt.match(/(\d+)\s*\/\s*(\d+)/);
            if (m) {
              const cur = Number.parseInt(m[1], 10);
              const max = Number.parseInt(m[2], 10);
              if (max > 0 && cur <= max) {
                const segBase = 10 + (c / chunkCount) * 80;
                const segSpan = 80 / chunkCount;
                onProgress?.(
                  Math.min(92, Math.round(segBase + (cur / max) * segSpan)),
                  `音画同步渲染 (${c + 1}/${chunkCount}${turnTag} · ${cur}/${max})`,
                );
              }
            }
          };
          proc.stdout.on('data', parse);
          proc.stderr.on('data', parse);
          proc.on('error', (err) => {
            abortSignal?.removeEventListener('abort', handleAbort);
            reject(err);
          });
          proc.on('exit', (code) => {
            abortSignal?.removeEventListener('abort', handleAbort);
            if (aborted) reject(new Error('已取消音画同步视频生成'));
            else if (code === 0) resolve();
            else reject(new Error(`sd-cli S2V 失败 (code=${code}): ${stderrTail.slice(-380)}`));
          });
        });
      };

      try {
        await runS2vOnce(offloadToCpu, false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        const isOom =
          /workspace allocation|weight preparation|device memory precheck|out of memory|OUT_OF_DEVICE_MEMORY|failed to allocate/i.test(
            msg,
          );
        if (isOom && !abortSignal?.aborted) {
          onProgress?.(12, '显存波动，正在切换低显存 VAE CPU 兜底重试 S2V...');
          await fs.rm(rawAvi, { force: true }).catch(() => {});
          await new Promise((r) => setTimeout(r, 2000));
          await runS2vOnce(true, true);
        } else {
          throw err;
        }
      }

      let trimVf: string | undefined;
      if (turnSpec && (trimLead > 0 || typeof turnSpec.exactOutputFrames === 'number')) {
        const endExpr =
          typeof turnSpec.exactOutputFrames === 'number'
            ? `:end_frame=${trimLead + turnSpec.exactOutputFrames}`
            : '';
        trimVf = `trim=start_frame=${trimLead}${endExpr},setpts=PTS-STARTPTS`;
      }
      await transcodeAviToMp4(rawAvi, chunkMp4, abortSignal, trimVf, trimVf ? safeFps : undefined);
      chunkMp4s.push(chunkMp4);

      if (c + 1 < chunkCount) {
        const nextPng = path.join(tmpDir, `carry_${c + 1}.png`);
        if (turnSpec) {
          const keptFrames =
            typeof turnSpec.exactOutputFrames === 'number'
              ? Math.max(1, Math.min(turnSpec.exactOutputFrames, chunkFrames - trimLead))
              : Math.max(1, chunkFrames - trimLead);
          await runFfmpegArgs(
            ['-y', '-i', chunkMp4, '-vf', `select=eq(n\\,${keptFrames - 1})`, '-vsync', 'vfr', '-frames:v', '1', nextPng],
            abortSignal,
          ).catch(() => {});
          const existsNext = await fs.access(nextPng).then(() => true).catch(() => false);
          if (!existsNext) {
            await runFfmpegArgs(
              ['-y', '-sseof', '-0.06', '-i', chunkMp4, '-frames:v', '1', nextPng],
              abortSignal,
            );
          }
        } else {
          await runFfmpegArgs(
            ['-y', '-sseof', '-0.06', '-i', chunkMp4, '-frames:v', '1', nextPng],
            abortSignal,
          );
        }
        currentStartPng = nextPng;
      }
      cursorAudioSec += chunkFrames / safeFps;
    }

    onProgress?.(94, '正在封装音画同步 H.264 视频...');
    if (chunkMp4s.length === 1) {
      await fs.copyFile(chunkMp4s[0], params.outputMp4Path);
    } else {
      const inputs: string[] = [];
      const concatLabels: string[] = [];
      chunkMp4s.forEach((p, idx) => {
        inputs.push('-i', p);
        concatLabels.push(`[${idx}:v]`);
      });
      await runFfmpegArgs(
        [
          '-y',
          ...inputs,
          '-filter_complex',
          `${concatLabels.join('')}concat=n=${chunkMp4s.length}:v=1:a=0,format=yuv420p[v]`,
          '-map',
          '[v]',
          '-an',
          '-c:v',
          'libx264',
          '-preset',
          'fast',
          '-crf',
          '16',
          params.outputMp4Path,
        ],
        abortSignal,
      );
    }

    const durationSec = (await probeMediaDuration(params.outputMp4Path)) || totalDur;
    onProgress?.(100, '音画对口型动画完成');
    return { mp4Path: params.outputMp4Path, durationSec };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
