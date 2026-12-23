import type { EpisodeMusicPlan, MusicCueSegment, ShotItem } from './types';

export interface MusicTimelineSpan {
  shotId: string;
  startSec: number;
  durationSec: number;
}

export interface MusicBedTrack {
  trackId: string;
  file: string;
  absPath?: string;
  durationSec?: number;
}

export interface MusicBedCue {
  id: string;
  segmentId: string;
  trackId: string;
  file: string;
  absPath?: string;
  /** 成片时间线上的开始位置；相邻交叉淡化时会提前进入。 */
  startSec: number;
  endSec: number;
  /** 源曲入点。 */
  sourceInSec: number;
  volume: number;
  fadeInSec: number;
  fadeOutSec: number;
}

export interface BuildMusicBedResult {
  cues: MusicBedCue[];
  warnings: string[];
}

export type InferredShotMusicMode = 'external_bed' | 'native_music' | undefined;

const VIDEO_FILE_RE = /\.(mp4|webm|mov|mkv|avi)$/i;

/** 根据活动 Take 的 H3 音频开关判断是否为“无内置 BGM、可铺后期音乐床”的新母带。 */
export function inferShotMusicMode(shot: ShotItem | undefined): InferredShotMusicMode {
  if (!shot) return undefined;
  const take = shot.takes.find((item) => item.id === shot.activeTakeId);
  const musicFlag = take?.h3Generation?.audioFlags?.music;
  if (musicFlag === false) return 'external_bed';
  if (musicFlag === true) return 'native_music';
  if (!take) return 'external_bed';

  const isVideo =
    take.kind === 'video' || Boolean(take.mediaPath && VIDEO_FILE_RE.test(take.mediaPath));
  // 关键帧图、动态分镜卡以及无原生音轨的视频不可能包含 H3 内置 BGM，可直接铺后期氛围音乐床。
  if (!isVideo || take.nativeAudio !== true) return 'external_bed';
  return undefined;
}

/**
 * 从 H3/ComfyUI 写入视频元数据或生成快照的提示词中识别“无内置配乐”。
 * 只在出现明确否定标记时返回 false，避免把普通动作/环境声描述误判成含 BGM。
 */
export function inferMusicFlagFromGenerationPrompt(prompt: string | undefined): boolean | undefined {
  if (!prompt) return undefined;
  const normalized = prompt.replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  if (
    /non_diegetic_music\s*:\s*(?:n\/a|none|null|off|false|无)/i.test(normalized) ||
    /不生成(?:非剧情)?音乐|不要生成(?:非剧情)?音乐|无(?:内置)?bgm|无背景音乐|不含背景音乐/i.test(
      normalized,
    )
  ) {
    return false;
  }
  return undefined;
}

interface TimedGroup {
  segment: MusicCueSegment;
  startSec: number;
  endSec: number;
  /** 同一情绪段内前序可铺床区间已使用的源曲时长；被隔开时像暂停后续播。 */
  sourceOffsetSec: number;
  gapIn?: boolean;
  gapOut?: boolean;
}

const MIN_CUE_SEC = 0.4;
/** 被保留原生声镜头从同一情绪段中间隔开时，用短淡变避免长淡出造成“配乐中断”听感。 */
const INTERNAL_GAP_FADE_SEC = 0.8;

function clampFade(value: number | undefined, durationSec: number, fallback: number): number {
  const requested = Number.isFinite(value) ? Number(value) : fallback;
  return Math.max(0, Math.min(requested, Math.max(0.05, durationSec * 0.45)));
}

function segmentRange(
  segment: MusicCueSegment,
  shotEntry: Map<string, number>,
  shotExit: Map<string, number>,
  totalDurationSec: number,
): { startSec: number; endSec: number } {
  const startSec =
    segment.startSec ??
    (segment.startShotId ? shotEntry.get(segment.startShotId) : undefined) ??
    0;
  const endSec =
    segment.endSec ??
    (segment.endShotId ? shotExit.get(segment.endShotId) : undefined) ??
    totalDurationSec;
  return {
    startSec: Math.max(0, startSec),
    endSec: Math.max(startSec + MIN_CUE_SEC, Math.min(totalDurationSec, endSec)),
  };
}

/**
 * 按音乐计划和镜头例外生成可渲染的音乐床区间。
 *
 * 这里只负责时间线调度；FFmpeg 导出与站内预览必须共同调用本函数，
 * 避免预览和成片各自维护一套入点、淡入淡出或交叉淡化规则。
 */
export function buildMusicBedCues(
  plan: EpisodeMusicPlan | undefined,
  spans: MusicTimelineSpan[],
  resolveTrack: (segment: MusicCueSegment) => MusicBedTrack | undefined,
  totalDurationSec?: number,
  inferShotBed?: (shotId: string) => boolean | undefined,
): BuildMusicBedResult {
  const warnings: string[] = [];
  if (!plan?.enabled || spans.length === 0) return { cues: [], warnings };

  const sortedSpans = [...spans].sort((a, b) => a.startSec - b.startSec);
  const shotEntry = new Map<string, number>();
  const shotExit = new Map<string, number>();
  sortedSpans.forEach((span, index) => {
    const start = span.startSec;
    const end = start + Math.max(0.1, span.durationSec);

    const prev = sortedSpans[index - 1];
    const prevEnd = prev ? prev.startSec + Math.max(0.1, prev.durationSec) : start;
    const entry = prev && prevEnd > start + 0.001 ? (prevEnd + start) / 2 : start;

    const next = sortedSpans[index + 1];
    const exit = next && next.startSec < end - 0.001 ? (end + next.startSec) / 2 : end;

    shotEntry.set(span.shotId, entry);
    shotExit.set(span.shotId, exit);
  });
  const computedTotal =
    totalDurationSec ??
    sortedSpans.reduce((max, span) => Math.max(max, span.startSec + span.durationSec), 0);

  const allowsExternalBed = (shotId: string): boolean => {
    const policy = plan.shotPolicies?.[shotId];
    if (policy?.externalBed === true) return true;
    if (policy?.keepNativeMusic === true && policy.manual === true) return false;

    // 重新生成后的活动 Take 音频标记优先于旧母带遗留的自动策略，
    // 否则 s04/s07 从“含 BGM 旧版”切换到“无 BGM 新版”后不会自动接入音乐床。
    const inferred = inferShotBed?.(shotId);
    if (typeof inferred === 'boolean') return inferred;

    if (policy?.keepNativeMusic === true) return false;
    // 没有可靠音频标记时，只有显式允许覆盖旧母带音乐才铺外部床。
    return plan.allowOverNativeMusic === true;
  };

  const groups: TimedGroup[] = [];
  const segments = (plan.segments ?? []).filter((segment) => segment.enabled !== false);

  for (const segment of segments) {
    const range = segmentRange(segment, shotEntry, shotExit, computedTotal);
    const inRange = sortedSpans.filter((span) => {
      const start = shotEntry.get(span.shotId) ?? span.startSec;
      const end = shotExit.get(span.shotId) ?? span.startSec + Math.max(0.1, span.durationSec);
      return end > range.startSec && start < range.endSec;
    });
    const contained = inRange.filter((span) => allowsExternalBed(span.shotId));
    const blockedShotIds = inRange
      .filter((span) => !allowsExternalBed(span.shotId))
      .map((span) => span.shotId);
    if (blockedShotIds.length > 0) {
      warnings.push(
        `音乐段 ${segment.moodId} 中的镜头 ${blockedShotIds.join('、')} 保留原生声或缺少无内置配乐标记，外部音乐会在间隔处短淡变避让。`,
      );
    }

    let groupStart: number | undefined;
    let groupEnd: number | undefined;
    let groupGapIn = false;
    let previousSpanEnd = -Infinity;
    let usedSourceSec = 0;

    const flush = (gapOut = false) => {
      if (groupStart !== undefined && groupEnd !== undefined && groupEnd - groupStart >= MIN_CUE_SEC) {
        const durationSec = groupEnd - groupStart;
        groups.push({
          segment,
          startSec: groupStart,
          endSec: groupEnd,
          sourceOffsetSec: usedSourceSec,
          gapIn: groupGapIn,
          gapOut,
        });
        usedSourceSec += durationSec;
      }
      groupStart = undefined;
      groupEnd = undefined;
      groupGapIn = false;
    };

    for (const span of contained) {
      const entry = shotEntry.get(span.shotId) ?? span.startSec;
      const exit = shotExit.get(span.shotId) ?? span.startSec + Math.max(0.1, span.durationSec);
      const start = Math.max(range.startSec, entry);
      const end = Math.min(range.endSec, exit);
      if (end <= start) continue;

      // 被保留原生 BGM/待重生成镜头隔开时，不把音乐硬铺到间隔上。
      if (groupStart === undefined || start > previousSpanEnd + 0.08) {
        const interrupted = groupStart !== undefined && start > previousSpanEnd + 0.08;
        flush(interrupted);
        groupStart = start;
        groupGapIn = interrupted;
      }
      groupEnd = end;
      previousSpanEnd = end;
    }
    flush(false);
  }

  // 同一曲目且时间连续的区间合并，避免在剪辑点重启旋律。
  const merged: TimedGroup[] = [];
  for (const group of groups.sort((a, b) => a.startSec - b.startSec)) {
    const prev = merged[merged.length - 1];
    const prevTrack = prev ? resolveTrack(prev.segment)?.trackId : undefined;
    const nextTrack = resolveTrack(group.segment)?.trackId;
    if (
      prev &&
      prevTrack &&
      prevTrack === nextTrack &&
      Math.abs(prev.endSec - group.startSec) <= 0.08
    ) {
      prev.endSec = group.endSec;
    } else {
      merged.push({ ...group });
    }
  }

  const cues: MusicBedCue[] = [];
  for (let i = 0; i < merged.length; i += 1) {
    const group = merged[i];
    const track = resolveTrack(group.segment);
    if (!track?.absPath && !track?.file) {
      warnings.push(`音乐段 ${group.segment.id} 没有可用音频文件。`);
      continue;
    }

    let startSec = Number(group.startSec.toFixed(3));
    const endSec = Number(group.endSec.toFixed(3));
    let durationSec = Math.max(MIN_CUE_SEC, endSec - startSec);
    let fadeInSec = clampFade(group.segment.fadeInSec ?? plan.fadeInSec, durationSec, 2.0);
    let fadeOutSec = clampFade(group.segment.fadeOutSec ?? plan.fadeOutSec, durationSec, 2.5);

    const prev = merged[i - 1];
    const next = merged[i + 1];
    const crossfadeIn =
      prev && Math.abs(prev.endSec - startSec) <= 0.08
        ? Math.min(
            Number(group.segment.crossfadeSec ?? group.segment.fadeInSec ?? 2.5),
            Number(prev.segment.crossfadeSec ?? prev.segment.fadeOutSec ?? 2.5),
            3.5,
            durationSec * 0.45,
            Math.max(0.4, prev.endSec - prev.startSec) * 0.45,
          )
        : 0;
    if (crossfadeIn > 0.05) {
      startSec = Math.max(0, Number((startSec - crossfadeIn).toFixed(3)));
      durationSec = endSec - startSec;
      fadeInSec = crossfadeIn;
    }

    const crossfadeOut =
      next && Math.abs(next.startSec - endSec) <= 0.08
        ? Math.min(
            Number(group.segment.crossfadeSec ?? group.segment.fadeOutSec ?? 2.5),
            Number(next.segment.crossfadeSec ?? next.segment.fadeInSec ?? 2.5),
            3.5,
            durationSec * 0.45,
            Math.max(0.4, next.endSec - next.startSec) * 0.45,
          )
        : 0;
    if (crossfadeOut > 0.05) fadeOutSec = crossfadeOut;

    // 中间被保留原生声镜头断开时，不使用段落结尾的长淡出/淡入；
    // 否则只有数秒的间隔也会让听众感觉整段配乐提前消失。
    if (group.gapIn && crossfadeIn <= 0.05) {
      fadeInSec = Math.min(fadeInSec, INTERNAL_GAP_FADE_SEC);
    }
    if (group.gapOut && crossfadeOut <= 0.05) {
      fadeOutSec = Math.min(fadeOutSec, INTERNAL_GAP_FADE_SEC);
    }

    let sourceInSec =
      Math.max(0, Number(group.segment.sourceInSec) || 0) + group.sourceOffsetSec;
    if (track.durationSec && Number.isFinite(track.durationSec) && track.durationSec > 0.5) {
      sourceInSec %= track.durationSec;
    }

    cues.push({
      id: `music-cue-${i + 1}-${group.segment.id}`,
      segmentId: group.segment.id,
      trackId: track.trackId,
      file: track.file,
      absPath: track.absPath,
      startSec,
      endSec,
      sourceInSec: Number(sourceInSec.toFixed(3)),
      volume: Math.max(0.02, Math.min(1, group.segment.volume ?? plan.volume ?? 0.8)),
      fadeInSec: Number(fadeInSec.toFixed(3)),
      fadeOutSec: Number(fadeOutSec.toFixed(3)),
    });
  }

  return { cues, warnings };
}
