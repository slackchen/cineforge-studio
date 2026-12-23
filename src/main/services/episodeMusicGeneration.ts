import type {
  DramaProject,
  MusicCueSegment,
  ScanMusicLibrariesResult,
} from '../../shared/types';
import { moodLabel, musicGenerationKey, resolveMusicPlan } from '../../shared/musicLibrary';
import { generateProjectMusicTrack } from './stableAudioGeneration';

export interface EpisodeMusicGenerationEmit {
  (message: string, progress?: number): void;
}

export interface GenerateEpisodeMusicOptions {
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
  /** 只生成指定氛围段；与 shotIdsFilter 同时存在时取交集。 */
  segmentIds?: string[];
  /** 通常来自勾选批量生成；只生成与这些镜头区间相交的氛围段。 */
  shotIdsFilter?: Set<string>;
  signal?: AbortSignal;
  emit?: EpisodeMusicGenerationEmit;
  /** 已固定选择曲目的氛围段默认跳过，避免批量视频后覆盖用户选曲。 */
  overwriteExisting?: boolean;
  saveProject: (project: DramaProject) => Promise<DramaProject>;
}

export interface EpisodeMusicGenerationResult {
  project: DramaProject;
  generated: number;
  failed: number;
  skipped: number;
  warnings: string[];
  generatedSegmentIds: string[];
  lastScan?: ScanMusicLibrariesResult;
}

function estimateDurationSec(project: DramaProject, segment: MusicCueSegment): number {
  const startIndex = Math.max(
    0,
    project.shots.findIndex((shot) => shot.id === segment.startShotId),
  );
  const endIndex = Math.max(
    startIndex,
    project.shots.findIndex((shot) => shot.id === segment.endShotId),
  );
  const span = project.shots
    .slice(startIndex, endIndex + 1)
    .reduce((sum, shot) => sum + Number(shot.durationSec || 0), 0);
  return Math.min(60, Math.max(20, Math.ceil(span + 8)));
}

function segmentIntersectsShots(
  project: DramaProject,
  segment: MusicCueSegment,
  shotIds: Set<string>,
): boolean {
  const startIndex = project.shots.findIndex((shot) => shot.id === segment.startShotId);
  const endIndex = project.shots.findIndex((shot) => shot.id === segment.endShotId);
  if (startIndex < 0 || endIndex < 0) return false;
  const [from, to] = startIndex <= endIndex ? [startIndex, endIndex] : [endIndex, startIndex];
  return project.shots.slice(from, to + 1).some((shot) => shotIds.has(shot.id));
}

function buildShotContext(project: DramaProject, segment: MusicCueSegment): string | undefined {
  const startIndex = project.shots.findIndex((shot) => shot.id === segment.startShotId);
  const endIndex = project.shots.findIndex((shot) => shot.id === segment.endShotId);
  if (startIndex < 0 || endIndex < 0) return undefined;
  const context = project.shots
    .slice(Math.min(startIndex, endIndex), Math.max(startIndex, endIndex) + 1)
    .map((shot) => `${shot.id} ${shot.title} ${shot.visualDescriptionZh}`.trim())
    .join('；');
  return context ? `对应分镜：${context.slice(0, 900)}` : undefined;
}

export async function generateEpisodeMusicPlan(
  options: GenerateEpisodeMusicOptions,
): Promise<EpisodeMusicGenerationResult> {
  const warnings: string[] = [];
  const generatedSegmentIds: string[] = [];
  let current = options.project;
  let lastScan: ScanMusicLibrariesResult | undefined;

  const plan = resolveMusicPlan(current.editConfig?.musicPlan);
  const allSegments = (plan.segments ?? []).filter((segment) => segment.enabled !== false);
  const explicitIds = options.segmentIds?.length ? new Set(options.segmentIds) : undefined;

  const segments = allSegments.filter((segment) => {
    if (explicitIds && !explicitIds.has(segment.id)) return false;
    if (options.shotIdsFilter && !segmentIntersectsShots(current, segment, options.shotIdsFilter)) {
      return false;
    }
    return true;
  });

  if (!plan.enabled) {
    return {
      project: current,
      generated: 0,
      failed: 0,
      skipped: allSegments.length,
      warnings: ['配乐计划未启用，已跳过 AI 配乐生成。'],
      generatedSegmentIds,
    };
  }

  if (segments.length === 0) {
    return {
      project: current,
      generated: 0,
      failed: 0,
      skipped: allSegments.length,
      warnings: ['没有匹配本次生成范围的启用氛围段。'],
      generatedSegmentIds,
    };
  }

  let failed = 0;
  let generatedCount = 0;
  let reusedOrSkipped = 0;
  for (let index = 0; index < segments.length; index += 1) {
    if (options.signal?.aborted) break;
    const segment = segments[index];
    const label = moodLabel(segment.moodId);
    const progress = Math.round((index / segments.length) * 100);

    if (
      !options.overwriteExisting &&
      segment.mode === 'fixed' &&
      segment.fixedTrackId
    ) {
      reusedOrSkipped += 1;
      options.emit?.(`跳过已配置曲目的氛围段 ${index + 1}/${segments.length}：${label}`, progress);
      continue;
    }
    options.emit?.(`生成氛围配乐 ${index + 1}/${segments.length}：${label}`, progress);

    try {
      const result = await generateProjectMusicTrack({
        repoRoot: options.repoRoot,
        project: current,
        projectDir: options.projectDir,
        libraryRoots: options.libraryRoots,
        baseUrl: options.baseUrl,
        checkpointName: options.checkpointName,
        textEncoderName: options.textEncoderName,
        steps: options.steps,
        cfg: options.cfg,
        maxDurationSec: options.maxDurationSec,
        request: {
          segmentId: segment.id,
          moodId: segment.moodId,
          durationSec: estimateDurationSec(current, segment),
          context: buildShotContext(current, segment),
          generationKey: musicGenerationKey(segment.moodId),
          ifMissing: !options.overwriteExisting,
        },
      });
      lastScan = result;

      const base = resolveMusicPlan(current.editConfig?.musicPlan);
      const nextSegments = (base.segments ?? []).map((item) =>
        item.id === segment.id
          ? {
              ...item,
              mode: 'fixed' as const,
              fixedTrackId: result.trackId,
              sourceInSec: 0,
            }
          : item,
      );
      current = await options.saveProject({
        ...current,
        editConfig: {
          ...current.editConfig,
          musicPlan: { ...base, segments: nextSegments },
        },
      });
      generatedSegmentIds.push(segment.id);
      if (result.reused) {
        reusedOrSkipped += 1;
        options.emit?.(`复用已有氛围配乐 ${index + 1}/${segments.length}：${result.title}`, progress);
      } else {
        generatedCount += 1;
        options.emit?.(`氛围配乐完成 ${index + 1}/${segments.length}：${result.title}`, progress);
      }
    } catch (error) {
      failed += 1;
      const message = error instanceof Error ? error.message : '未知错误';
      warnings.push(`氛围段“${label}”生成失败：${message}`);
      options.emit?.(`氛围配乐失败 ${index + 1}/${segments.length}：${label}`, progress);
    }
  }

  return {
    project: current,
    generated: generatedCount,
    failed,
    skipped: allSegments.length - segments.length + reusedOrSkipped,
    warnings,
    generatedSegmentIds,
    lastScan,
  };
}
