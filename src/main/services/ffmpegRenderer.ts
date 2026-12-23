import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getShotDialogueLines } from '../../shared/dialogueSanitizer';
import {
  buildLocalShotSubtitleCues,
  resolveNativeTimelineCues,
  type TimedSubtitleCue,
} from '../../shared/dialogueAlignment';
import { takeUsesNativeAudio } from '../../shared/h3AudioPrompt';
import {
  planBoundaryAudio,
  resolveEpisodeMasterPath,
} from '../../shared/h3AudioContinuity';
import { getShotAudioOverride, resolveLineVoiceSource } from '../../shared/voiceRouting';
import {
  buildH3NativeAudioFilter,
  nativeBedNeedsCleanup,
} from '../../shared/nativeAudioPost';
import { COLOR_GRADE_PRESETS, TRANSITION_PRESETS } from '../../shared/presets';
import type {
  CameraMove,
  DramaProject,
  EngineSettings,
  ExportQuality,
  FfmpegStatus,
} from '../../shared/types';
import { buildCharacterAnimaticInput, buildShotAnimaticInput, renderAnimaticCardPng } from './animaticRenderer';
import { buildFcpxml, type FcpxmlClipEntry } from './fcpxmlExporter';
import { probeMediaDuration, probeMediaHasAudio } from './mediaProbe';
import { buildAss, buildSrt, type SubtitleCue } from './subtitleBuilder';
import { renderEpisodeMusicBed } from './musicBedRenderer';
import type { MusicTimelineSpan } from '../../shared/musicBed';

const VIDEO_EXT_RE = /\.(mp4|webm|mov|mkv|avi)$/i;

export async function checkFfmpegCapabilities(): Promise<FfmpegStatus> {
  const status: FfmpegStatus = {
    available: false,
    version: '未找到 FFmpeg',
    nvencAvailable: false,
    assFilterAvailable: false,
  };

  try {
    const verOut = await runSimpleCommand('ffmpeg', ['-version']);
    status.available = true;
    status.version = verOut.split(/\r?\n/)[0]?.trim() || 'ffmpeg';

    const encOut = await runSimpleCommand('ffmpeg', ['-hide_banner', '-encoders']);
    status.nvencAvailable = /\bh264_nvenc\b/.test(encOut);

    const fltOut = await runSimpleCommand('ffmpeg', ['-hide_banner', '-filters']);
    status.assFilterAvailable = /\bass\b/.test(fltOut);
  } catch {
    // keep unavailable status
  }

  return status;
}

function runSimpleCommand(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { windowsHide: true });
    let out = '';
    proc.stdout.on('data', (d) => {
      out += d.toString();
    });
    proc.on('error', reject);
    proc.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exit ${code}`))));
  });
}

export { probeMediaDuration, probeMediaHasAudio };

function runFfmpeg(
  args: string[],
  options?: {
    cwd?: string;
    durationHintSec?: number;
    onProgress?: (pct: number) => void;
    abortSignal?: AbortSignal;
    onChild?: (child: ChildProcess | null) => void;
  },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const finalArgs = options?.onProgress ? ['-progress', 'pipe:1', '-nostats', ...args] : args;
    const proc = spawn('ffmpeg', finalArgs, {
      cwd: options?.cwd,
      windowsHide: true,
    });
    options?.onChild?.(proc);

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
    options?.abortSignal?.addEventListener('abort', handleAbort, { once: true });

    proc.stdout.on('data', (chunk) => {
      if (!options?.onProgress || !options.durationHintSec) return;
      const lines = chunk.toString().split(/\r?\n/);
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const us = Number.parseInt(line.split('=')[1] || '0', 10);
          if (us > 0) {
            const pct = Math.min(99, Math.round((us / 1_000_000 / options.durationHintSec) * 100));
            options.onProgress(pct);
          }
        }
      }
    });

    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 6000) stderr = stderr.slice(-4000);
    });

    proc.on('error', (err) => {
      options?.abortSignal?.removeEventListener('abort', handleAbort);
      options?.onChild?.(null);
      reject(err);
    });

    proc.on('exit', (code) => {
      options?.abortSignal?.removeEventListener('abort', handleAbort);
      options?.onChild?.(null);
      if (aborted) {
        reject(new Error('已取消成片渲染'));
        return;
      }
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg 执行失败 (code=${code}): ${stderr.slice(-400)}`));
    });
  });
}

function buildZoompanFilter(
  move: CameraMove,
  width: number,
  height: number,
  fps: number,
  durationSec: number,
): string {
  const frames = Math.max(2, Math.round(durationSec * fps));
  const upW = width * 2;
  const upH = height * 2;
  const maxSpan = Math.max(1, frames - 1);

  // Oversample to 2x before zoompan to completely prevent shimmer/jitter
  const preScale = `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},setsar=1`;

  let zp = `zoompan=z='1.0':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
  switch (move) {
    case 'push_in':
      zp = `zoompan=z='1.0+0.12*(on/${maxSpan})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
      break;
    case 'pull_out':
      zp = `zoompan=z='1.12-0.12*(on/${maxSpan})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
      break;
    case 'whip_zoom':
      zp = `zoompan=z='1.0+0.22*pow(on/${maxSpan},2)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
      break;
    case 'pan_left':
      zp = `zoompan=z='1.10':x='(iw-iw/zoom)*(1-on/${maxSpan})':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
      break;
    case 'pan_right':
      zp = `zoompan=z='1.10':x='(iw-iw/zoom)*(on/${maxSpan})':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
      break;
    case 'handheld':
      zp = `zoompan=z='1.07':x='iw/2-(iw/zoom/2)+18*sin(on*0.18)':y='ih/2-(ih/zoom/2)+12*cos(on*0.23)':d=${frames}:s=${width}x${height}:fps=${fps}`;
      break;
    case 'static':
    default:
      zp = `zoompan=z='1.02+0.02*(on/${maxSpan})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
      break;
  }

  return `${preScale},${zp}`;
}

export async function generateProceduralBgm(
  durationSec: number,
  genre: DramaProject['genre'],
  outputWavPath: string,
): Promise<string> {
  await fs.mkdir(path.dirname(outputWavPath), { recursive: true });
  const dur = Math.max(4, durationSec + 2);
  // Warm 4-bar chord progression tailored to genre mood (matches live preview Web Audio palette)
  const chordSet =
    genre === 'romance'
      ? [
          [174.61, 220.0, 261.63, 329.63],
          [196.0, 246.94, 293.66, 349.23],
          [164.81, 196.0, 246.94, 293.66],
          [220.0, 261.63, 329.63, 392.0],
        ]
      : genre === 'suspense' || genre === 'scifi'
        ? [
            [110.0, 155.56, 164.81, 233.08],
            [103.83, 146.83, 164.81, 220.0],
            [98.0, 146.83, 155.56, 207.65],
            [110.0, 164.81, 174.61, 233.08],
          ]
        : genre === 'xianxia'
          ? [
              [146.83, 196.0, 220.0, 293.66],
              [164.81, 220.0, 246.94, 329.63],
              [130.81, 174.61, 196.0, 261.63],
              [146.83, 220.0, 261.63, 329.63],
            ]
          : [
              [98.0, 146.83, 174.61, 220.0],
              [87.31, 130.81, 164.81, 207.65],
              [82.41, 123.47, 155.56, 196.0],
              [98.0, 146.83, 185.0, 233.08],
            ];

  const barFreq = (idx: number) =>
    `if(lt(mod(t,14.4),3.6),${chordSet[0][idx]},if(lt(mod(t,14.4),7.2),${chordSet[1][idx]},if(lt(mod(t,14.4),10.8),${chordSet[2][idx]},${chordSet[3][idx]})))`;
  const env = '(0.78+0.22*sin(2*PI*0.35*t))';
  const expr = `${env}*(0.24*sin(2*PI*${barFreq(0)}*t)+0.16*sin(2*PI*${barFreq(1)}*t)+0.11*sin(2*PI*${barFreq(2)}*t)+0.07*sin(2*PI*${barFreq(3)}*t))`;

  const fadeOutStart = Math.max(0.5, dur - 1.5);
  await runFfmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    `aevalsrc='${expr}':s=48000:d=${dur.toFixed(2)}`,
    '-af',
    `lowpass=f=1100,afade=t=in:st=0:d=1.0,afade=t=out:st=${fadeOutStart.toFixed(2)}:d=1.5`,
    '-ac',
    '2',
    '-c:a',
    'pcm_s16le',
    outputWavPath,
  ]);
  return outputWavPath;
}

function getEpisodeExportTag(project: DramaProject): string {
  return project.series ? `_S${project.series.seasonNumber}E${project.series.episodeNumber}` : '';
}

export interface RenderProjectResult {
  mp4Path: string;
  srtPath: string;
  assPath: string;
  fcpxmlPath: string;
  encoderUsed: string;
  durationSec: number;
  quality: ExportQuality;
  draftShotCount: number;
  warnings: string[];
}

interface ExportEncodeProfile {
  width: number;
  height: number;
  intermediateCrf: number;
  intermediatePreset: string;
  finalCrf: number;
  nvencCq: number;
  finalPreset: string;
  audioBitrate: string;
  filenameTag: string;
}

function getExportEncodeProfile(
  aspectRatio: DramaProject['aspectRatio'],
  quality: ExportQuality,
): ExportEncodeProfile {
  const vertical = aspectRatio === '9:16';
  if (quality === 'preview') {
    return {
      width: vertical ? 720 : 1280,
      height: vertical ? 1280 : 720,
      intermediateCrf: 23,
      intermediatePreset: 'veryfast',
      finalCrf: 24,
      nvencCq: 27,
      finalPreset: 'veryfast',
      audioBitrate: '128k',
      filenameTag: '_fastpreview',
    };
  }
  if (quality === 'standard') {
    return {
      width: vertical ? 1080 : 1920,
      height: vertical ? 1920 : 1080,
      intermediateCrf: 18,
      intermediatePreset: 'veryfast',
      finalCrf: 21,
      nvencCq: 22,
      finalPreset: 'medium',
      audioBitrate: '192k',
      filenameTag: '_std',
    };
  }
  return {
    width: vertical ? 1080 : 1920,
    height: vertical ? 1920 : 1080,
    intermediateCrf: 14,
    intermediatePreset: 'medium',
    finalCrf: 17,
    nvencCq: 16,
    finalPreset: 'medium',
    audioBitrate: '256k',
    filenameTag: '',
  };
}

export async function renderProjectVideo(
  project: DramaProject,
  projectDir: string,
  settings: EngineSettings,
  options?: {
    quality?: ExportQuality;
    onProgress?: (pct: number, message: string) => void;
    abortSignal?: AbortSignal;
    onProjectMutated?: (nextProject: DramaProject) => Promise<void>;
  },
): Promise<RenderProjectResult> {
  if (project.shots.length === 0) {
    throw new Error('工程中没有任何分镜，无法合成成片');
  }

  const quality: ExportQuality = options?.quality ?? 'high';
  const encodeProfile = getExportEncodeProfile(project.aspectRatio, quality);
  const { width, height } = encodeProfile;
  const isVertical = project.aspectRatio === '9:16';
  const fps = project.editConfig.fps || 24;

  const exportDir = path.join(projectDir, 'exports');
  const workDir = path.join(exportDir, '_work');
  await fs.mkdir(workDir, { recursive: true });

  const ffCaps = await checkFfmpegCapabilities();
  if (!ffCaps.available) {
    throw new Error('本机未检测到可用 FFmpeg');
  }

  let workingProject = project;
  const continuityWarnings: string[] = [];
  const episodeMasterRel = resolveEpisodeMasterPath(workingProject.editConfig);
  let episodeMasterAbs: string | undefined;
  let episodeMasterDurationSec = 0;
  if (episodeMasterRel) {
    const masterCandidate = path.join(projectDir, episodeMasterRel);
    try {
      await fs.access(masterCandidate);
      if (await probeMediaHasAudio(masterCandidate)) {
        episodeMasterAbs = masterCandidate;
        episodeMasterDurationSec = await probeMediaDuration(masterCandidate);
      } else {
        continuityWarnings.push('整集母带文件没有可识别音轨，已回退到分镜声轨。');
      }
    } catch {
      continuityWarnings.push('整集母带文件不可访问，已回退到分镜声轨。');
    }
  }

  const updatedShots = [...workingProject.shots];
  const segmentPaths: string[] = [];
  const effectiveDurations: number[] = [];
  const cues: SubtitleCue[] = [];
  const fcpxmlEntries: FcpxmlClipEntry[] = [];
  const voiceItems: Array<{
    absPath: string;
    startSec: number;
    durationSec: number;
    /** 若原始对白窗口更短，使用 atempo 轻微压缩覆盖配音，避免侵入下一句。 */
    fitDurationSec?: number;
  }> = [];
  const sfxItems: Array<{ absPath: string; startSec: number; volume: number }> = [];
  const nativeAudioItems: Array<{
    absPath: string;
    startSec: number;
    durationSec: number;
    fadeInSec: number;
    fadeOutSec: number;
    cleanup?: boolean;
  }> = [];
  const timelineSpans: MusicTimelineSpan[] = [];

  try {
    // 1. Pre-render every shot into standardized MP4 segments
    let cursorSec = 0;
    const xfadeDur = 0.45;

    for (let i = 0; i < updatedShots.length; i++) {
      if (options?.abortSignal?.aborted) throw new Error('已取消成片渲染');
      const shot = updatedShots[i];
      options?.onProgress?.(
        Math.round((i / updatedShots.length) * 45),
        `预处理分镜 ${i + 1}/${updatedShots.length}：${shot.title}`,
      );

      // Ensure visual media exists (auto-create animatic slate if draft)
      let activeTake = shot.takes.find((t) => t.id === shot.activeTakeId);
      if (!activeTake) {
        const relPng = `shots/${shot.id}_animatic_auto.png`;
        const absPng = path.join(projectDir, relPng);
        await renderAnimaticCardPng(buildShotAnimaticInput(workingProject, shot), absPng);
        activeTake = {
          id: `take_${Date.now().toString(36)}_${i}`,
          createdAt: new Date().toISOString(),
          kind: 'animatic',
          mediaPath: relPng,
          seed: 42 + i,
          engineUsed: 'animatic',
          promptSnapshot: shot.visualDescriptionZh,
        };
        updatedShots[i] = {
          ...shot,
          takes: [...shot.takes, activeTake],
          activeTakeId: activeTake.id,
          status: 'ready',
        };
      }

      const absMediaPath = path.join(projectDir, activeTake.mediaPath);
      const isVideo = activeTake.kind === 'video' || VIDEO_EXT_RE.test(absMediaPath);
      const sourceVideoDurationSec = isVideo ? await probeMediaDuration(absMediaPath) : 0;

      const isAudioSynced = Boolean(activeTake.audioSynced || activeTake.engineUsed === 'wan22_s2v_14b');
      const nativeAudioRequested = takeUsesNativeAudio(
        activeTake,
        workingProject.editConfig,
        workingProject.pipeline?.kind,
      );
      // 标记为 H3 原生声轨但文件实际没有音频流时，不能让整条 FFmpeg 混音图失败；
      // 退回外部 TTS/SFX 兼容路径，至少保证导出可完成。
      const sourceHasAudio = await probeMediaHasAudio(absMediaPath);
      const useNativeAudio =
        nativeAudioRequested && sourceVideoDurationSec > 0 && sourceHasAudio;

      let nativeBedPath = absMediaPath;
      const fullAudioOverrideRel = getShotAudioOverride(activeTake);
      if (fullAudioOverrideRel) {
        const overrideAbs = path.join(projectDir, fullAudioOverrideRel);
        try {
          await fs.access(overrideAbs);
          if (await probeMediaHasAudio(overrideAbs)) nativeBedPath = overrideAbs;
        } catch {
          // 外部整轨缺失时回退源片声音，不阻断导出。
        }
      }
      const usingFullAudioOverride = nativeBedPath !== absMediaPath;
      const cleanupNativeBed =
        !usingFullAudioOverride &&
        useNativeAudio &&
        nativeBedNeedsCleanup(activeTake, workingProject.editConfig);
      const useNativeBed = useNativeAudio || usingFullAudioOverride;

      // Resolve sequential multi-turn dialogue lines within this single shot.
      // H3 原生模式下，只有用户显式选择 TTS/上传覆盖的句子才读取外部音频。
      const rawLines = getShotDialogueLines(shot);
      const resolvedLines: Array<{
        id: string;
        text: string;
        speakerName: string;
        voiceSource: 'h3_native' | 'tts' | 'upload';
        absPath?: string;
        durationSec: number;
        dubOffsetSec: number;
      }> = [];

      for (const line of rawLines) {
        const voiceSource = resolveLineVoiceSource(line, {
          audioMode: workingProject.editConfig.audioMode,
          pipelineKind: workingProject.pipeline?.kind,
          nativeTake: activeTake,
          nativeBedActive: useNativeBed,
        });
        let absPath: string | undefined;
        let dur = line.audioDurationSec ?? 0;
        if (line.audioPath && voiceSource !== 'h3_native' && !usingFullAudioOverride) {
          const candidate = path.join(projectDir, line.audioPath);
          try {
            await fs.access(candidate);
            absPath = candidate;
            const probedDur = await probeMediaDuration(candidate);
            dur = probedDur > 0 ? probedDur : (line.audioDurationSec ?? 0);
          } catch {
            absPath = undefined;
          }
        }
        const fallbackEst = Math.max(1.8, line.text.trim().length / 4.2);
        resolvedLines.push({
          id: line.id,
          text: line.text,
          speakerName: line.speakerName,
          voiceSource,
          absPath,
          durationSec: dur > 0 ? dur : fallbackEst,
          dubOffsetSec: Number.isFinite(line.dubOffsetSec) ? Number(line.dubOffsetSec) : 0,
        });
      }
      const lineGapSec = 0.28;
      const leadInSec =
        isAudioSynced && typeof activeTake.audioLeadInSec === 'number'
          ? activeTake.audioLeadInSec
          : 0.14;
      const coherentLeadSec =
        useNativeBed && !isAudioSynced
          ? (activeTake.h3Generation?.coherentTransitionLeadSec ??
              (shot.transitionIn === 'coherent' ? 2 : 0))
          : 0;
      const subtitleLeadInSec = coherentLeadSec > 0 ? coherentLeadSec + 0.14 : leadInSec;
      const tailPadSec = 0.35;
      const speechSpanSec =
        resolvedLines.reduce((sum, l) => sum + l.durationSec, 0) +
        Math.max(0, resolvedLines.length - 1) * lineGapSec;
      const hasSpeechAudio = resolvedLines.some((l) => Boolean(l.absPath));
      const useExternalSpeechTiming =
        !useNativeBed && (hasSpeechAudio || resolvedLines.length > 1);

      const effDur = Number(
        Math.max(
          shot.durationSec,
          useExternalSpeechTiming ? leadInSec + speechSpanSec + tailPadSec : 0,
          // H3 音视频是联合 latent，快速档受 17k+5 帧网格约束；保留完整源片时长，
          // 避免为了凑旧分镜标称时长而加速画面、截断原生对白或造成口型漂移。
          useNativeBed ? sourceVideoDurationSec : 0,
          1.8,
        ).toFixed(2),
      );
      effectiveDurations.push(effDur);

      const transitionOffset =
        i > 0 && TRANSITION_PRESETS[shot.transitionIn].xfadeName
          ? Math.min(xfadeDur, Math.min(effectiveDurations[i - 1], effDur) * 0.4)
          : 0;
      const startSec = Math.max(0, cursorSec - transitionOffset);
      const nativeAlignmentCues = useNativeAudio
        ? (activeTake.dialogueAlignment?.cues ?? [])
        : [];
      const previousShotForBoundary = i > 0 ? updatedShots[i - 1] : undefined;
      const previousTakeForBoundary = previousShotForBoundary?.takes.find(
        (take) => take.id === previousShotForBoundary.activeTakeId,
      );
      const boundaryPlan = planBoundaryAudio({
        index: i,
        shots: updatedShots,
        currentDurationSec: sourceVideoDurationSec || effDur,
        previousDurationSec: effectiveDurations[i - 1],
        visualOverlapSec: transitionOffset,
        previousCues: previousTakeForBoundary?.dialogueAlignment?.cues ?? [],
        currentCues: nativeAlignmentCues,
        masterActive: Boolean(episodeMasterAbs),
        generationMode: activeTake.h3Generation?.continuity,
      });
      for (const warning of boundaryPlan.warnings) {
        if (!continuityWarnings.includes(warning)) continuityWarnings.push(warning);
      }
      if (nativeAudioItems.length > 0) {
        nativeAudioItems[nativeAudioItems.length - 1].fadeOutSec =
          boundaryPlan.previousFadeOutSec;
      }
      const useNativeAlignment = nativeAlignmentCues.length > 0;
      const alignedNativeCues: TimedSubtitleCue[] = useNativeAlignment
        ? resolveNativeTimelineCues({
            cues: nativeAlignmentCues,
            scriptLines: rawLines,
            sourceDurationSec: sourceVideoDurationSec,
            timelineStartSec: startSec,
            timelineDurationSec: effDur,
          })
        : [];
      const cueByLineId = new Map(
        alignedNativeCues
          .filter((cue) => cue.lineId)
          .map((cue) => [cue.lineId as string, cue]),
      );

      if (!episodeMasterAbs && (useNativeAudio || usingFullAudioOverride)) {
        nativeAudioItems.push({
          absPath: nativeBedPath,
          startSec,
          durationSec: effDur,
          fadeInSec: boundaryPlan.currentFadeInSec,
          fadeOutSec: 0.012,
          cleanup: cleanupNativeBed,
        });
      }

      if (!episodeMasterAbs && !useNativeBed && workingProject.editConfig.sfxEnabled !== false) {
        const cueSources: Array<{ absPath: string; offsetSec?: number; volume?: number }> = [];
        for (const cue of shot.audioCues ?? []) {
          if (!cue.path || cue.kind === 'ambience') continue;
          cueSources.push({
            absPath: path.join(projectDir, cue.path),
            offsetSec: cue.offsetSec,
            volume: cue.volume,
          });
        }

        if (cueSources.length === 0 && workingProject.pipeline?.mediaRoot) {
          const sfxDir = path.join(workingProject.pipeline.mediaRoot, 'audio', 'sfx');
          const prefix = `${shot.id}-`;
          const names = await fs.readdir(sfxDir).catch(() => []);
          for (const name of names) {
            if (name.startsWith(prefix) && /\.(wav|mp3|m4a|flac|aac)$/i.test(name)) {
              cueSources.push({ absPath: path.join(sfxDir, name), offsetSec: 0, volume: 0.82 });
            }
          }
        }

        for (const cue of cueSources) {
          try {
            await fs.access(cue.absPath);
            sfxItems.push({
              absPath: cue.absPath,
              startSec: Math.max(0, startSec + (cue.offsetSec ?? 0)),
              volume: Math.max(0.05, Math.min(1, cue.volume ?? 0.82)) *
                (workingProject.editConfig.sfxVolume ?? 0.72),
            });
          } catch {
            // 缺失音效不阻断整集渲染。
          }
        }
      }

      const overrideTimings: NonNullable<
        Parameters<typeof buildLocalShotSubtitleCues>[0]['overrides']
      > = {};
      let lineCursor = startSec + leadInSec;
      for (const rl of resolvedLines) {
        const nativeCue = cueByLineId.get(rl.id);
        const isOverridden = Boolean(
          !episodeMasterAbs &&
            rl.absPath &&
            !usingFullAudioOverride &&
            (!useNativeBed || rl.voiceSource === 'tts' || rl.voiceSource === 'upload'),
        );

        if (isOverridden && rl.absPath) {
          const cueWindowStart = nativeCue
            ? Math.max(startSec, nativeCue.startSec + rl.dubOffsetSec)
            : Math.max(startSec, lineCursor + rl.dubOffsetSec);
          const cueWindowEnd = nativeCue
            ? Math.min(startSec + effDur, nativeCue.endSec + rl.dubOffsetSec)
            : cueWindowStart + rl.durationSec;
          const windowDuration = Math.max(0.45, cueWindowEnd - cueWindowStart);
          // 只在覆盖音频明显超过原口型窗口时做温和压缩；过度变速会产生不自然音色。
          const needsFit =
            useNativeBed &&
            rl.durationSec > windowDuration + 0.18 &&
            rl.durationSec / windowDuration <= 2.2;
          voiceItems.push({
            absPath: rl.absPath,
            startSec: Number(cueWindowStart.toFixed(3)),
            durationSec: rl.durationSec,
            fitDurationSec: needsFit
              ? Number(Math.min(windowDuration + 0.12, rl.durationSec).toFixed(3))
              : undefined,
          });
          overrideTimings[rl.id] = {
            durationSec: needsFit ? windowDuration + 0.08 : rl.durationSec,
            dubOffsetSec: rl.dubOffsetSec,
          };
        }

        lineCursor += rl.durationSec + lineGapSec;
      }

      // 字幕区间与剪辑台预览共用同一构造器：ASR 优先，缺失时按 TTS/剧本时长估算，
      // 单句覆盖配音使用实际配音窗口，避免预览常显而导出另算一套时间。
      const localSubtitleCues = buildLocalShotSubtitleCues({
        lines: rawLines,
        alignment: useNativeAlignment ? activeTake.dialogueAlignment : undefined,
        leadInSec: subtitleLeadInSec,
        lineGapSec,
        overrides: Object.keys(overrideTimings).length > 0 ? overrideTimings : undefined,
      });
      for (const cue of localSubtitleCues) {
        if (!cue.text.trim()) continue;
        const startPadding = cue.timingSource === 'estimate' ? 0.05 : 0.03;
        const endTailPad =
          cue.timingSource === 'estimate' ? 0.08 : cue.timingSource === 'override' ? 0.05 : 0;
        const cueStart = Math.max(startSec + startPadding, startSec + cue.startSec);
        const cueEnd = Math.min(startSec + effDur - endTailPad, startSec + cue.endSec);
        if (cueEnd <= cueStart + 0.05) continue;
        cues.push({
          index: cues.length + 1,
          startSec: Number(cueStart.toFixed(3)),
          endSec: Number(cueEnd.toFixed(3)),
          speaker: cue.speakerName,
          text: cue.text,
        });
      }

      fcpxmlEntries.push({
        id: shot.id,
        name: shot.title,
        absMediaPath,
        startSec,
        durationSec: effDur,
        absAudioPath: resolvedLines.find((rl) => rl.absPath)?.absPath,
      });

      cursorSec = startSec + effDur;
      timelineSpans.push({ shotId: shot.id, startSec, durationSec: effDur });

      // Render standardized segment video (with motion, grade & optional 2.39:1 letterbox)
      const segPath = path.join(workDir, `seg_${String(i).padStart(3, '0')}.mp4`);
      const gradeFilter = COLOR_GRADE_PRESETS[workingProject.editConfig.colorGrade]?.ffmpegFilter;
      const barH = !isVertical && workingProject.editConfig.letterbox239 ? Math.round((height - width / 2.39) / 2) : 0;
      const letterboxFilter =
        barH > 0
          ? `drawbox=x=0:y=0:w=iw:h=${barH}:color=black:t=fill,drawbox=x=0:y=ih-${barH}:w=iw:h=${barH}:color=black:t=fill`
          : '';

      if (isVideo) {
        const srcDur = sourceVideoDurationSec;
        // Never time-stretch lip-sync locked clips. H3 native AV clips also stay 1.0x;
        // 时长不足时走末帧极缓慢 continuation，而不是变速导致原生音频与口型错位。
        const preservePlaybackRate = isAudioSynced || useNativeBed;
        const speedFactor = preservePlaybackRate
          ? 1
          : srcDur > 0.4
            ? Math.min(1.38, Math.max(0.75, effDur / srcDur))
            : 1;
        const scaledDur = srcDur > 0.4 ? srcDur * speedFactor : effDur;
        const deficitSec = effDur - scaledDur;

        if (deficitSec > 0.2) {
          // Living video continuation: extract last frame & apply gentle zoompan push-in instead of frozen clone
          const headPath = path.join(workDir, `head_${String(i).padStart(3, '0')}.mp4`);
          const tailFramePath = path.join(workDir, `tail_${String(i).padStart(3, '0')}.png`);
          const tailSegPath = path.join(workDir, `tailseg_${String(i).padStart(3, '0')}.mp4`);
          const headVf = [
            `scale=${width}:${height}:force_original_aspect_ratio=increase`,
            `crop=${width}:${height}`,
            'setsar=1',
            Math.abs(speedFactor - 1) > 0.03 ? `setpts=${speedFactor.toFixed(4)}*PTS` : '',
            `fps=${fps}`,
            gradeFilter,
            letterboxFilter,
            'format=yuv420p',
          ]
            .filter(Boolean)
            .join(',');

          await runFfmpeg(
            [
              '-y',
              '-i',
              absMediaPath,
              '-vf',
              headVf,
              '-an',
              '-c:v',
              'libx264',
              '-preset',
              encodeProfile.intermediatePreset,
              '-crf',
              String(encodeProfile.intermediateCrf),
              headPath,
            ],
            { abortSignal: options?.abortSignal },
          );

          await runFfmpeg(
            ['-y', '-sseof', '-0.1', '-i', absMediaPath, '-frames:v', '1', tailFramePath],
            { abortSignal: options?.abortSignal },
          );

          const tailDur = Number((deficitSec + 0.15).toFixed(2));
          const tailMove: CameraMove =
            shot.cameraMove === 'pull_out' || shot.cameraMove === 'pan_left' || shot.cameraMove === 'pan_right'
              ? shot.cameraMove
              : 'push_in';
          const tailZp = buildZoompanFilter(tailMove, width, height, fps, tailDur);
          const tailVf = [tailZp, gradeFilter, letterboxFilter, 'format=yuv420p']
            .filter(Boolean)
            .join(',');

          await runFfmpeg(
            [
              '-y',
              '-i',
              tailFramePath,
              '-vf',
              tailVf,
              '-t',
              tailDur.toFixed(2),
              '-an',
              '-c:v',
              'libx264',
              '-preset',
              encodeProfile.intermediatePreset,
              '-crf',
              String(encodeProfile.intermediateCrf),
              tailSegPath,
            ],
            { abortSignal: options?.abortSignal },
          );

          await runFfmpeg(
            [
              '-y',
              '-i',
              headPath,
              '-i',
              tailSegPath,
              '-filter_complex',
              '[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]',
              '-map',
              '[v]',
              '-t',
              effDur.toFixed(2),
              '-an',
              '-c:v',
              'libx264',
              '-preset',
              encodeProfile.intermediatePreset,
              '-crf',
              String(encodeProfile.intermediateCrf),
              segPath,
            ],
            { abortSignal: options?.abortSignal },
          );
        } else {
          const padSec = scaledDur < effDur - 0.04 ? effDur - scaledDur + 0.1 : 0;
          const baseVf = [
            `scale=${width}:${height}:force_original_aspect_ratio=increase`,
            `crop=${width}:${height}`,
            'setsar=1',
            Math.abs(speedFactor - 1) > 0.03 ? `setpts=${speedFactor.toFixed(4)}*PTS` : '',
            padSec > 0 ? `tpad=stop_mode=clone:stop_duration=${padSec.toFixed(2)}` : '',
            `fps=${fps}`,
            gradeFilter,
            letterboxFilter,
            'format=yuv420p',
          ]
            .filter(Boolean)
            .join(',');

          await runFfmpeg(
            [
              '-y',
              '-i',
              absMediaPath,
              '-t',
              effDur.toFixed(2),
              '-vf',
              baseVf,
              '-an',
              '-c:v',
              'libx264',
              '-preset',
              encodeProfile.intermediatePreset,
              '-crf',
              String(encodeProfile.intermediateCrf),
              segPath,
            ],
            { abortSignal: options?.abortSignal },
          );
        }
      } else {
        const zp = buildZoompanFilter(shot.cameraMove, width, height, fps, effDur);
        const vf = [zp, gradeFilter, letterboxFilter, 'format=yuv420p'].filter(Boolean).join(',');
        await runFfmpeg(
          [
            '-y',
            '-i',
            absMediaPath,
            '-vf',
            vf,
            '-t',
            effDur.toFixed(2),
            '-an',
            '-c:v',
            'libx264',
            '-preset',
            encodeProfile.intermediatePreset,
            '-crf',
            String(encodeProfile.intermediateCrf),
            segPath,
          ],
          { abortSignal: options?.abortSignal },
        );
      }
      segmentPaths.push(segPath);
    }

    if (options?.onProjectMutated) {
      workingProject = { ...workingProject, shots: updatedShots };
      await options.onProjectMutated(workingProject);
    }

    // 2. Stitch segments with hard-cut concat or xfade transitions
    options?.onProgress?.(55, '合成转场轨道...');
    const stitchedVideoPath = path.join(workDir, 'stitched.mp4');
    if (segmentPaths.length === 1) {
      await fs.copyFile(segmentPaths[0], stitchedVideoPath);
    } else {
      const segActualDurs = await Promise.all(
        segmentPaths.map(async (p, idx) => (await probeMediaDuration(p)) || effectiveDurations[idx]),
      );
      const inputs: string[] = [];
      const filterParts: string[] = [];
      for (let i = 0; i < segmentPaths.length; i++) {
        inputs.push('-i', segmentPaths[i]);
        filterParts.push(
          `[${i}:v]fps=${fps},setsar=1,format=yuv420p,settb=1/24000,setpts=PTS-STARTPTS[s${i}]`,
        );
      }
      let prevLabel = '[s0]';
      let timelinePos = segActualDurs[0];

      for (let i = 1; i < segmentPaths.length; i++) {
        const transType = updatedShots[i].transitionIn;
        const xfadeName = TRANSITION_PRESETS[transType].xfadeName;
        const outLabel = i === segmentPaths.length - 1 ? '[vout]' : `[v${i}]`;
        if (!xfadeName) {
          filterParts.push(`${prevLabel}[s${i}]concat=n=2:v=1:a=0,settb=1/24000${outLabel}`);
          timelinePos += segActualDurs[i];
        } else {
          const tDur = Math.max(
            0.25,
            Math.min(xfadeDur, Math.min(segActualDurs[i - 1], segActualDurs[i]) * 0.4),
          );
          const offset = Math.max(0.05, timelinePos - tDur - 0.02);
          filterParts.push(
            `${prevLabel}[s${i}]xfade=transition=${xfadeName}:duration=${tDur.toFixed(3)}:offset=${offset.toFixed(3)},settb=1/24000${outLabel}`,
          );
          timelinePos = offset + segActualDurs[i];
        }
        prevLabel = outLabel;
      }

      await runFfmpeg(
        [
          '-y',
          ...inputs,
          '-filter_complex',
          filterParts.join(';'),
          '-map',
          '[vout]',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '16',
          '-pix_fmt',
          'yuv420p',
          stitchedVideoPath,
        ],
        { abortSignal: options?.abortSignal },
      );
    }

    const totalDurationSec = Math.max(1, cursorSec);
    let episodeMusicBedPath: string | undefined;
    if (!episodeMasterAbs && workingProject.editConfig.musicPlan?.enabled) {
      try {
        const musicBedPath = path.join(workDir, 'episode-music-bed.wav');
        const bedResult = await renderEpisodeMusicBed({
          project: workingProject,
          projectDir,
          spans: timelineSpans,
          totalDurationSec,
          outputPath: musicBedPath,
        });
        if (bedResult && bedResult.cues.length > 0) {
          episodeMusicBedPath = musicBedPath;
        }
        for (const warning of bedResult?.warnings ?? []) {
          if (!continuityWarnings.includes(warning)) continuityWarnings.push(warning);
        }
      } catch (musicError) {
        const message = musicError instanceof Error ? musicError.message : '未知音乐床错误';
        continuityWarnings.push(`整集氛围音乐床生成失败，本次导出保留原片声轨：${message}`);
      }
    }

    // 3. Mix dialogue tracks + BGM (with sidechain ducking)
    options?.onProgress?.(70, '混音人声与背景音乐智能闪避...');
    const mixedAudioPath = path.join(workDir, 'mixed_audio.wav');
    let bgmAbsPath: string | undefined;
    const hasNativeAudio = nativeAudioItems.length > 0;
    // H3 原生镜头自带配乐/音效时，不再自动叠加管线 BGM，避免双轨和“贴片感”。
    // 用户显式切到后期混音后，takeUsesNativeAudio 会返回 false，走完整外部混音。
    const musicEnabled =
      !episodeMasterAbs &&
      !workingProject.editConfig.musicPlan?.enabled &&
      workingProject.editConfig.bgmEnabled !== false &&
      !hasNativeAudio;
    if (musicEnabled && workingProject.editConfig.bgmPath) {
      const candidate = path.join(projectDir, workingProject.editConfig.bgmPath);
      try {
        await fs.access(candidate);
        bgmAbsPath = candidate;
      } catch {
        bgmAbsPath = undefined;
      }
    }
    if (musicEnabled && !bgmAbsPath && workingProject.pipeline?.mediaRoot) {
      for (const bgmName of [
        'procedural-xianxia-pad.wav',
        'procedural-bgm.wav',
        'bgm.wav',
        'bgm.mp3',
      ]) {
        const candidate = path.join(workingProject.pipeline.mediaRoot, 'audio', 'bgm', bgmName);
        try {
          await fs.access(candidate);
          bgmAbsPath = candidate;
          break;
        } catch {
          // 尝试下一个常见命名。
        }
      }
    }
    if (musicEnabled && !bgmAbsPath && workingProject.editConfig.useProceduralBgm) {
      bgmAbsPath = await generateProceduralBgm(
        totalDurationSec,
        workingProject.genre,
        path.join(workDir, 'procedural_bgm.wav'),
      );
    }

    if (episodeMasterAbs) {
      if (episodeMasterDurationSec > 0 && episodeMasterDurationSec + 0.2 < totalDurationSec) {
        continuityWarnings.push(
          `整集母带时长 ${episodeMasterDurationSec.toFixed(2)}s 短于视频 ${totalDurationSec.toFixed(2)}s，尾部将补静音；请确认 DAW 导出范围。`,
        );
      }
      const masterFadeOutStart = Math.max(0, totalDurationSec - 0.35);
      const masterFilter =
        `aformat=sample_rates=48000:channel_layouts=stereo,` +
        `apad=whole_dur=${totalDurationSec.toFixed(3)},` +
        `atrim=0:${totalDurationSec.toFixed(3)},asetpts=PTS-STARTPTS,` +
        `afade=t=out:st=${masterFadeOutStart.toFixed(3)}:d=0.35,` +
        `loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000`;
      await runFfmpeg(
        [
          '-y',
          '-i',
          episodeMasterAbs,
          '-af',
          masterFilter,
          '-t',
          totalDurationSec.toFixed(3),
          '-c:a',
          'pcm_s16le',
          mixedAudioPath,
        ],
        { abortSignal: options?.abortSignal },
      );
    } else if (
      voiceItems.length === 0 &&
      sfxItems.length === 0 &&
      nativeAudioItems.length === 0 &&
      !bgmAbsPath
    ) {
      await runFfmpeg([
        '-y',
        '-f',
        'lavfi',
        '-i',
        `anullsrc=r=48000:cl=stereo:d=${totalDurationSec.toFixed(2)}`,
        '-c:a',
        'pcm_s16le',
        mixedAudioPath,
      ]);
    } else {
      const audioInputs: string[] = [];
      const audioFilters: string[] = [];

      // Base silent bed ensures exact timeline duration
      audioInputs.push(
        '-f',
        'lavfi',
        '-i',
        `anullsrc=r=48000:cl=stereo:d=${totalDurationSec.toFixed(2)}`,
      );

      let inputCursor = 1;
      const nativeLabels: string[] = [];
      const splitSilentBed = nativeAudioItems.length > 0 && voiceItems.length > 0;
      if (splitSilentBed) {
        audioFilters.push('[0:a]asplit=2[silent_for_native][silent_for_voice]');
      }
      const nativeSilentLabel = splitSilentBed ? '[silent_for_native]' : '[0:a]';
      const voiceSilentLabel = splitSilentBed ? '[silent_for_voice]' : '[0:a]';
      const autoConformNativeAudio =
        workingProject.editConfig.audioAutoConform !== false && !episodeMasterAbs;
      for (const native of nativeAudioItems) {
        const inputIndex = inputCursor;
        audioInputs.push('-i', native.absPath);
        const delayMs = Math.max(0, Math.round(native.startSec * 1000));
        const label = `[native${inputIndex}]`;
        const fadeIn =
          native.fadeInSec > 0.001
            ? `,afade=t=in:st=0:d=${native.fadeInSec.toFixed(3)}`
            : '';
        const fadeOutStart = Math.max(0, native.durationSec - native.fadeOutSec);
        const fadeOut =
          native.fadeOutSec > 0.001
            ? `,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${native.fadeOutSec.toFixed(3)}`
            : '';
        const nativeConformFilter = buildH3NativeAudioFilter({
          cleanup: native.cleanup,
          normalize: autoConformNativeAudio,
        });
        audioFilters.push(
          `[${inputIndex}:a]aformat=sample_rates=48000:channel_layouts=stereo,` +
            `${nativeConformFilter}` +
            `atrim=0:${native.durationSec.toFixed(3)},asetpts=PTS-STARTPTS${fadeIn}${fadeOut},` +
            `adelay=${delayMs}|${delayMs},volume=1${label}`,
        );
        nativeLabels.push(label);
        inputCursor++;
      }
      if (nativeLabels.length > 0) {
        // 混入全时间轴静音底，保证最后一个 H3 源声较短时输出音轨仍覆盖完整视频时长。
        const nativeMixLabels = [nativeSilentLabel, ...nativeLabels];
        audioFilters.push(
          `${nativeMixLabels.join('')}amix=inputs=${nativeMixLabels.length}:duration=longest:dropout_transition=0:normalize=0[native_bus]`,
        );
      }

      const voiceLabels: string[] = [voiceSilentLabel];
      for (const v of voiceItems) {
        audioInputs.push('-i', v.absPath);
        const delayMs = Math.max(0, Math.round(v.startSec * 1000));
        const lbl = `[vo${inputCursor}]`;
        const outputDuration = v.fitDurationSec ?? v.durationSec;
        const tempoRatio =
          v.fitDurationSec && v.durationSec > v.fitDurationSec * 1.02
            ? v.durationSec / v.fitDurationSec
            : 1;
        const tempoFilter =
          tempoRatio > 1.02 && tempoRatio <= 2
            ? `atempo=${tempoRatio.toFixed(4)},atrim=0:${outputDuration.toFixed(3)},asetpts=PTS-STARTPTS,`
            : '';
        const fadeOutFilter =
          outputDuration > 0.06
            ? `,afade=t=out:st=${Math.max(0.02, outputDuration - 0.015).toFixed(3)}:d=0.015`
            : '';
        audioFilters.push(
          `[${inputCursor}:a]aformat=sample_rates=48000:channel_layouts=stereo,${tempoFilter}afade=t=in:st=0:d=0.015${fadeOutFilter},adelay=${delayMs}|${delayMs}${lbl}`,
        );
        voiceLabels.push(lbl);
        inputCursor++;
      }

      const dialogueLabels: string[] = [];
      let dialogueBusLabel: string | undefined;
      if (nativeLabels.length > 0 && voiceItems.length > 0) {
        // 外部替换句出现时，用侧链把 H3 混合床（含原人声/音乐/音效）平滑压低；
        // H3 没有分轨，这是不做 AI 音源分离时最稳的兼容方案。
        audioFilters.push(
          `${voiceLabels.join('')}amix=inputs=${voiceLabels.length}:duration=first:dropout_transition=0:normalize=0[dub_mix]`,
        );
        // 同一条配音总线既要作为侧链控制信号，也要作为可听声轨进入最终混音；
        // FFmpeg filter output 不能在未 split 的情况下可靠地供给两个消费端。
        audioFilters.push('[dub_mix]asplit=2[dub_sc][dub_voice]');
        audioFilters.push(
          '[native_bus][dub_sc]sidechaincompress=threshold=0.018:ratio=9:attack=16:release=280:makeup=1[native_dubbed]',
        );
        audioFilters.push(
          '[native_dubbed][dub_voice]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[dialogue_bus]',
        );
        dialogueBusLabel = '[dialogue_bus]';
      } else {
        if (nativeLabels.length > 0) dialogueLabels.push('[native_bus]');
        if (voiceItems.length > 0) {
          audioFilters.push(
            `${voiceLabels.join('')}amix=inputs=${voiceLabels.length}:duration=first:dropout_transition=0:normalize=0[voice_bus]`,
          );
          dialogueLabels.push('[voice_bus]');
        }
      }

      const sfxLabels: string[] = [];
      for (const sfx of sfxItems) {
        audioInputs.push('-i', sfx.absPath);
        const delayMs = Math.max(0, Math.round(sfx.startSec * 1000));
        const lbl = `[sfx${inputCursor}]`;
        audioFilters.push(
          `[${inputCursor}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${delayMs}|${delayMs},volume=${sfx.volume.toFixed(3)}${lbl}`,
        );
        sfxLabels.push(lbl);
        inputCursor++;
      }
      if (sfxLabels.length > 0) {
        audioFilters.push(
          `${sfxLabels.join('')}amix=inputs=${sfxLabels.length}:duration=longest:dropout_transition=0:normalize=0[sfx_bus]`,
        );
        if (dialogueBusLabel) {
          audioFilters.push(
            `${dialogueBusLabel}[sfx_bus]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[dialogue_sfx_bus]`,
          );
          dialogueBusLabel = '[dialogue_sfx_bus]';
        } else {
          dialogueLabels.push('[sfx_bus]');
        }
      }

      if (!dialogueBusLabel && dialogueLabels.length > 1) {
        audioFilters.push(
          `${dialogueLabels.join('')}amix=inputs=${dialogueLabels.length}:duration=longest:dropout_transition=0:normalize=0[dialogue_bus]`,
        );
      }
      const hasDialogue = Boolean(dialogueBusLabel) || dialogueLabels.length > 0;
      const dialogueBus =
        dialogueBusLabel ??
        (dialogueLabels.length > 1 ? '[dialogue_bus]' : dialogueLabels[0]);

      // 镜头区间音乐床先用于站内连续段预览；整集多段音乐总线接入前，
      // 不把 s05-s06 这类局部预览配置误铺到完整导出时间线。
      const bgmIsShotRangePreview = Boolean(
        workingProject.editConfig.bgmStartShotId || workingProject.editConfig.bgmEndShotId,
      );

      if (episodeMusicBedPath) {
        const musicIdx = inputCursor;
        audioInputs.push('-i', episodeMusicBedPath);
        audioFilters.push(
          `[${musicIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo[episode_music_bus]`,
        );

        if (hasDialogue && dialogueBus && workingProject.editConfig.bgmAutoDucking === true) {
          audioFilters.push(`${dialogueBus}asplit=2[music_dialogue_sc][music_dialogue_mix]`);
          audioFilters.push(
            '[episode_music_bus][music_dialogue_sc]sidechaincompress=threshold=0.035:ratio=4.5:attack=18:release=360:makeup=1[episode_music_ducked]',
          );
          audioFilters.push(
            '[music_dialogue_mix][episode_music_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]',
          );
        } else if (hasDialogue && dialogueBus) {
          audioFilters.push(
            `${dialogueBus}[episode_music_bus]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`,
          );
        } else {
          audioFilters.push(
            '[episode_music_bus]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]',
          );
        }
      } else if (bgmAbsPath && !bgmIsShotRangePreview) {
        const bgmIdx = inputCursor;
        audioInputs.push('-stream_loop', '-1', '-i', bgmAbsPath);
        const bgmVol = Math.max(0.02, Math.min(1, workingProject.editConfig.bgmVolume ?? 0.24));
        audioFilters.push(
          `[${bgmIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${totalDurationSec.toFixed(2)},volume=${bgmVol.toFixed(2)}[bgm_bed]`,
        );

        if (hasDialogue && dialogueBus && workingProject.editConfig.bgmAutoDucking) {
          audioFilters.push(`${dialogueBus}asplit=2[dialogue_sc][dialogue_mix]`);
          audioFilters.push(
            '[bgm_bed][dialogue_sc]sidechaincompress=threshold=0.035:ratio=4.5:attack=18:release=360:makeup=1[bgm_ducked]',
          );
          audioFilters.push(
            '[dialogue_mix][bgm_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]',
          );
        } else if (hasDialogue && dialogueBus) {
          audioFilters.push(
            `${dialogueBus}[bgm_bed]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`,
          );
        } else {
          audioFilters.push('[bgm_bed]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]');
        }
      } else if (hasDialogue && dialogueBus) {
        audioFilters.push(
          `${dialogueBus}loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`,
        );
      } else {
        audioFilters.push(
          `[0:a]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`,
        );
      }

      await runFfmpeg(
        [
          '-y',
          ...audioInputs,
          '-filter_complex',
          audioFilters.join(';'),
          '-map',
          '[aout]',
          '-t',
          totalDurationSec.toFixed(2),
          '-c:a',
          'pcm_s16le',
          mixedAudioPath,
        ],
        { abortSignal: options?.abortSignal },
      );
    }

    // 4. Write SRT, ASS, FCPXML into exportDir
    const srtContent = buildSrt(cues, workingProject.aspectRatio);
    const assContent = buildAss(
      cues,
      workingProject.aspectRatio,
      workingProject.editConfig.subtitleStyle,
    );
    const fcpxmlContent = buildFcpxml(workingProject, fcpxmlEntries);

    const epTag = getEpisodeExportTag(workingProject);
    const srtFilename = `subtitles${epTag}.srt`;
    const assFilename = `subtitles${epTag}.ass`;
    const fcpxmlFilename = `timeline${epTag}.fcpxml`;
    const srtPath = path.join(exportDir, srtFilename);
    const assPath = path.join(exportDir, assFilename);
    const fcpxmlPath = path.join(exportDir, fcpxmlFilename);

    await Promise.all([
      fs.writeFile(srtPath, `\uFEFF${srtContent}`, 'utf-8'),
      fs.writeFile(assPath, `\uFEFF${assContent}`, 'utf-8'),
      fs.writeFile(fcpxmlPath, fcpxmlContent, 'utf-8'),
    ]);

    // 5. Final mux + ASS subtitle burn-in (executed in cwd=exportDir so libass path needs zero escaping!)
    const safeSlug =
      workingProject.title
        .replace(/[<>:"/\\|?*\s]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 32) || 'cineforge_export';
    const draftShotCount = workingProject.shots.filter((shot) => {
      const take = shot.takes.find((item) => item.id === shot.activeTakeId);
      return (
        take?.usage === 'draft' ||
        take?.generationProfile === 'draft' ||
        (take?.nativeAudio === true && take?.generationProfile !== 'final')
      );
    }).length;
    const warnings: string[] = [...continuityWarnings];
    if (quality === 'high' && draftShotCount > 0) {
      warnings.push(
        `${draftShotCount} 个当前镜头仍是快速生成源；高码率导出只能优化封装和字幕，不能恢复未生成的细节，确认后应对关键镜头做高质量重渲。`,
      );
    }

    const mp4Filename = `${safeSlug}${epTag}${encodeProfile.filenameTag}_${Date.now().toString(36)}.mp4`;
    const mp4Path = path.join(exportDir, mp4Filename);

    const burnSubtitles =
      workingProject.editConfig.subtitleStyle !== 'none' &&
      cues.length > 0 &&
      ffCaps.assFilterAvailable;

    const commonMuxArgs = [
      '-y',
      '-i',
      stitchedVideoPath,
      '-i',
      mixedAudioPath,
      ...(burnSubtitles ? ['-vf', `ass=${assFilename}`] : []),
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-b:a',
      encodeProfile.audioBitrate,
      '-movflags',
      '+faststart',
    ];

    const useNvenc = settings.preferNvenc && ffCaps.nvencAvailable;
    let encoderUsed = useNvenc ? 'h264_nvenc' : 'libx264';

    options?.onProgress?.(82, `正在封装成片 (${encoderUsed})...`);
    try {
      const encArgs = useNvenc
        ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', String(encodeProfile.nvencCq), '-pix_fmt', 'yuv420p']
        : ['-c:v', 'libx264', '-preset', encodeProfile.finalPreset, '-crf', String(encodeProfile.finalCrf), '-pix_fmt', 'yuv420p'];
      await runFfmpeg([...commonMuxArgs, ...encArgs, mp4Filename], {
        cwd: exportDir,
        durationHintSec: totalDurationSec,
        onProgress: (p) => options?.onProgress?.(82 + Math.round(p * 0.17), `编码输出 ${p}%`),
        abortSignal: options?.abortSignal,
      });
    } catch (err) {
      if (useNvenc && !options?.abortSignal?.aborted) {
        encoderUsed = 'libx264 (fallback)';
        options?.onProgress?.(85, 'NVENC 不可用，自动切换至 libx264 编码...');
        await runFfmpeg(
          [
            ...commonMuxArgs,
            '-c:v',
            'libx264',
            '-preset',
            encodeProfile.finalPreset,
            '-crf',
            String(encodeProfile.finalCrf),
            '-pix_fmt',
            'yuv420p',
            mp4Filename,
          ],
          {
            cwd: exportDir,
            durationHintSec: totalDurationSec,
            onProgress: (p) => options?.onProgress?.(85 + Math.round(p * 0.14), `编码输出 ${p}%`),
            abortSignal: options?.abortSignal,
          },
        );
      } else {
        throw err;
      }
    }

    const finalDur = (await probeMediaDuration(mp4Path)) || totalDurationSec;
    options?.onProgress?.(100, '商业成片导出完成！');

    return {
      mp4Path,
      srtPath,
      assPath,
      fcpxmlPath,
      encoderUsed,
      durationSec: Number(finalDur.toFixed(2)),
      quality,
      draftShotCount,
      warnings,
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function exportSubtitlesAndFcpxmlOnly(
  project: DramaProject,
  projectDir: string,
): Promise<{ srtPath: string; assPath: string; fcpxmlPath: string }> {
  const exportDir = path.join(projectDir, 'exports');
  await fs.mkdir(exportDir, { recursive: true });

  let cursor = 0;
  const cues: SubtitleCue[] = [];
  const entries: FcpxmlClipEntry[] = [];

  for (const shot of project.shots) {
    const activeTake = shot.takes.find((t) => t.id === shot.activeTakeId);
    let absMediaPath: string;
    if (activeTake) {
      absMediaPath = path.join(projectDir, activeTake.mediaPath);
    } else {
      const relPng = `shots/${shot.id}_slate.png`;
      absMediaPath = path.join(projectDir, relPng);
      await renderAnimaticCardPng(buildShotAnimaticInput(project, shot), absMediaPath);
    }
    const dur = Math.max(shot.durationSec, (shot.dialogue?.audioDurationSec ?? 0) + 0.35);
    if (shot.dialogue?.text?.trim()) {
      cues.push({
        index: cues.length + 1,
        startSec: cursor + 0.08,
        endSec: cursor + dur - 0.12,
        speaker: shot.dialogue.speakerName,
        text: shot.dialogue.text,
      });
    }
    entries.push({
      id: shot.id,
      name: shot.title,
      absMediaPath,
      startSec: cursor,
      durationSec: dur,
      absAudioPath: shot.dialogue?.audioPath
        ? path.join(projectDir, shot.dialogue.audioPath)
        : undefined,
    });
    cursor += dur;
  }

  const epTag = getEpisodeExportTag(project);
  const srtPath = path.join(exportDir, `subtitles${epTag}.srt`);
  const assPath = path.join(exportDir, `subtitles${epTag}.ass`);
  const fcpxmlPath = path.join(exportDir, `timeline${epTag}.fcpxml`);

  await Promise.all([
    fs.writeFile(srtPath, `\uFEFF${buildSrt(cues, project.aspectRatio)}`, 'utf-8'),
    fs.writeFile(
      assPath,
      `\uFEFF${buildAss(cues, project.aspectRatio, project.editConfig.subtitleStyle)}`,
      'utf-8',
    ),
    fs.writeFile(fcpxmlPath, buildFcpxml(project, entries), 'utf-8'),
  ]);

  return { srtPath, assPath, fcpxmlPath };
}
