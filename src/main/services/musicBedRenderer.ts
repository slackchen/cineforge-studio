import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildMusicBedCues,
  inferMusicFlagFromGenerationPrompt,
  inferShotMusicMode,
  type MusicBedCue,
  type MusicTimelineSpan,
} from '../../shared/musicBed';
import { selectMusicTrack } from '../../shared/musicLibrary';
import type { DramaProject } from '../../shared/types';
import { probeMediaDuration, probeMediaFormatTags } from './mediaProbe';
import { scanMusicLibraries } from './musicLibraryScanner';

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 12000) stderr = stderr.slice(-12000);
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg music bed failed (${code}): ${stderr.slice(-1600)}`));
    });
  });
}

export function projectMusicLibraryRoots(project: DramaProject, projectDir: string): string[] {
  const mediaRoot = project.pipeline?.mediaRoot
    ? path.isAbsolute(project.pipeline.mediaRoot)
      ? project.pipeline.mediaRoot
      : path.resolve(project.pipeline.productionDir ?? projectDir, project.pipeline.mediaRoot)
    : undefined;
  return [
    path.join(projectDir, 'h3-media', 'music-library'),
    path.join(projectDir, 'music-library'),
    mediaRoot ? path.join(mediaRoot, 'music-library') : undefined,
    project.pipeline?.productionDir
      ? path.join(project.pipeline.productionDir, 'music-library')
      : undefined,
  ].filter((item): item is string => Boolean(item));
}

export interface RenderMusicBedOptions {
  project: DramaProject;
  projectDir: string;
  spans: MusicTimelineSpan[];
  totalDurationSec: number;
  outputPath: string;
}

export interface RenderMusicBedResult {
  outputPath: string;
  cues: MusicBedCue[];
  warnings: string[];
}

/**
 * 渲染整集外部音乐床 WAV。
 * 预览 IPC 与最终导出共用本函数，确保交叉淡化、入点和音量一致。
 */
export async function renderEpisodeMusicBed({
  project,
  projectDir,
  spans,
  totalDurationSec,
  outputPath,
}: RenderMusicBedOptions): Promise<RenderMusicBedResult | null> {
  const plan = project.editConfig?.musicPlan;
  if (!plan?.enabled) return null;

  const scan = await scanMusicLibraries(projectMusicLibraryRoots(project, projectDir));

  // 固定母带同步链路可能没有写入 h3Generation.audioFlags；从 H3 容器元数据补识别，
  // 让 s13 这类“提示词明确无 BGM、但缺少结构化标记”的镜头也能连续铺外部音乐床。
  const metadataExternalBed = new Map<string, boolean>();
  await Promise.all(
    project.shots.map(async (shot) => {
      if (inferShotMusicMode(shot)) return;
      const take = shot.takes.find((item) => item.id === shot.activeTakeId);
      if (!take?.mediaPath) return;

      let musicFlag = inferMusicFlagFromGenerationPrompt(take.promptSnapshot);
      if (musicFlag === undefined) {
        const absPath = path.isAbsolute(take.mediaPath)
          ? take.mediaPath
          : path.resolve(projectDir, take.mediaPath);
        const exists = await fs.access(absPath).then(
          () => true,
          () => false,
        );
        if (exists) {
          const tags = await probeMediaFormatTags(absPath);
          musicFlag = inferMusicFlagFromGenerationPrompt(tags.prompt);
        }
      }
      if (musicFlag === false) metadataExternalBed.set(shot.id, true);
      if (musicFlag === true) metadataExternalBed.set(shot.id, false);
    }),
  );

  const { cues, warnings } = buildMusicBedCues(
    plan,
    spans,
    (segment) => {
      const selected = selectMusicTrack(scan.libraries, {
        moodId: segment.moodId,
        mode: segment.mode,
        fixedTrackId: segment.fixedTrackId,
        seed: segment.seed ?? plan.seed ?? plan.moodId,
        segmentId: segment.id,
      });
      if (!selected?.absPath) return undefined;
      return {
        trackId: selected.globalId,
        file: selected.file,
        absPath: selected.absPath,
        durationSec: selected.durationSec,
      };
    },
    totalDurationSec,
    (shotId) => {
      const shot = project.shots.find((item) => item.id === shotId);
      const mode = inferShotMusicMode(shot);
      if (mode === 'external_bed') return true;
      if (mode === 'native_music') return false;
      return metadataExternalBed.get(shotId);
    },
  );

  if (cues.length === 0) {
    return { outputPath, cues: [], warnings: [...scan.warnings, ...warnings] };
  }

  const uniqueTrackPaths = Array.from(
    new Set(cues.map((cue) => cue.absPath).filter((p): p is string => Boolean(p))),
  );
  const trackDurations = new Map<string, number>();
  await Promise.all(
    uniqueTrackPaths.map(async (absPath) => {
      const dur = await probeMediaDuration(absPath).catch(() => 0);
      if (Number.isFinite(dur) && dur > 0) trackDurations.set(absPath, dur);
    }),
  );

  const inputs: string[] = [];
  const filters: string[] = [];
  const labels: string[] = [];

  cues.forEach((cue, index) => {
    const durationSec = Math.max(0.4, cue.endSec - cue.startSec);
    const trackDur = trackDurations.get(cue.absPath as string) ?? 0;
    const firstPlayable = Math.max(0, trackDur - cue.sourceInSec);
    const needsCrossfadeLoop = trackDur > 8 && durationSec > firstPlayable - 0.5;
    const inputIndex = index;
    const delayMs = Math.max(0, Math.round(cue.startSec * 1000));
    const fadeOutStart = Math.max(0.05, durationSec - cue.fadeOutSec);
    const label = `[mc${index}]`;

    if (needsCrossfadeLoop) {
      // 裁掉 AI 氛围曲末尾淡出静音段与循环段首静音头，改用 asplit + acrossfade 无缝接续。
      const tailTrim = trackDur >= 16 ? 2.8 : Math.min(1.5, trackDur * 0.12);
      const xfade = Math.min(3.0, Math.max(1.2, (trackDur - tailTrim) * 0.15));
      const firstChunkDur = Math.max(xfade + 1.0, trackDur - cue.sourceInSec - tailTrim);
      const loopChunkStart = Math.min(1.2, Math.max(0, trackDur * 0.03));
      const loopChunkDur = Math.max(xfade + 1.0, trackDur - loopChunkStart - tailTrim);
      const stride = Math.max(0.5, loopChunkDur - xfade);
      const repeats = Math.min(
        12,
        Math.max(1, Math.ceil((durationSec + 0.3 - firstChunkDur) / stride)),
      );
      inputs.push('-i', cue.absPath as string);

      const splitLabels = Array.from({ length: repeats + 1 }, (_, k) => `[ms${index}_${k}]`);
      filters.push(
        `[${inputIndex}:a]aformat=sample_rates=48000:channel_layouts=stereo,asplit=${repeats + 1}${splitLabels.join('')}`,
      );
      const chunkLabels: string[] = [];
      for (let k = 0; k <= repeats; k += 1) {
        const chunkStart = k === 0 ? cue.sourceInSec : loopChunkStart;
        const chunkDur = k === 0 ? firstChunkDur : loopChunkDur;
        const cLabel = `[mk${index}_${k}]`;
        filters.push(
          `${splitLabels[k]}atrim=${chunkStart.toFixed(3)}:${(chunkStart + chunkDur).toFixed(3)},asetpts=PTS-STARTPTS${cLabel}`,
        );
        chunkLabels.push(cLabel);
      }
      let prevLabel = chunkLabels[0];
      for (let k = 1; k < chunkLabels.length; k += 1) {
        const nextLabel = k === chunkLabels.length - 1 ? `[ml${index}]` : `[mx${index}_${k}]`;
        filters.push(
          `${prevLabel}${chunkLabels[k]}acrossfade=d=${xfade.toFixed(3)}:c1=tri:c2=tri${nextLabel}`,
        );
        prevLabel = nextLabel;
      }
      filters.push(
        `${prevLabel}atrim=0:${durationSec.toFixed(3)},asetpts=PTS-STARTPTS,` +
          `afade=t=in:st=0:d=${cue.fadeInSec.toFixed(3)},` +
          `afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${cue.fadeOutSec.toFixed(3)},` +
          `volume=${cue.volume.toFixed(3)},adelay=${delayMs}|${delayMs}${label}`,
      );
    } else {
      inputs.push(
        '-ss',
        cue.sourceInSec.toFixed(3),
        '-t',
        (durationSec + 0.25).toFixed(3),
        '-i',
        cue.absPath as string,
      );
      filters.push(
        `[${inputIndex}:a]aformat=sample_rates=48000:channel_layouts=stereo,` +
          `atrim=0:${durationSec.toFixed(3)},asetpts=PTS-STARTPTS,` +
          `afade=t=in:st=0:d=${cue.fadeInSec.toFixed(3)},` +
          `afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${cue.fadeOutSec.toFixed(3)},` +
          `volume=${cue.volume.toFixed(3)},adelay=${delayMs}|${delayMs}${label}`,
      );
    }
    labels.push(label);
  });

  filters.push(
    `${labels.join('')}amix=inputs=${labels.length}:duration=longest:dropout_transition=0:normalize=0,` +
      `apad=whole_dur=${totalDurationSec.toFixed(3)},` +
      `atrim=0:${totalDurationSec.toFixed(3)},asetpts=PTS-STARTPTS,` +
      `alimiter=limit=0.92:level=false,aformat=sample_rates=48000:channel_layouts=stereo[musicbed]`,
  );

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await runFfmpeg([
    '-y',
    ...inputs,
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[musicbed]',
    '-t',
    totalDurationSec.toFixed(3),
    '-c:a',
    'pcm_s16le',
    outputPath,
  ]);

  return { outputPath, cues, warnings: [...scan.warnings, ...warnings] };
}
