import type { BatchVideoScope, NativeVideoCandidate, ShotTake } from './types';

/**
 * 批量视频任务的跳过规则。
 * 文件不存在时即使数据库里有 take 也不跳过，避免媒体被移动/删除后任务空跑完成。
 */
/** 从 s04 目录名、s04-文件名或 s4_文件名中解析镜头序号。多集目录可能包含季编号，因此取最后一个镜号标记。 */
export function matchShotIndexFromMediaPath(filePath: string): number | undefined {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const matches = [
    ...normalized.matchAll(/(?:^|\/|[-_])s0*(\d{1,2})(?=\/|[-_.]|$)/g),
  ];
  const match = matches.at(-1);
  if (!match) return undefined;
  const index = Number(match[1]);
  return Number.isFinite(index) && index > 0 ? index : undefined;
}

export function batchVideoSkipReason(
  scope: BatchVideoScope,
  activeTake: ShotTake | undefined,
  fileExists: boolean,
): string | undefined {
  if (scope === 'all' || !fileExists) return undefined;
  if (activeTake?.kind !== 'video' || !activeTake.mediaPath) return undefined;

  if (scope === 'missing_video') {
    return '已有视频 take';
  }

  if (scope === 'missing_h3_native' && activeTake.nativeAudio === true) {
    return '已有 H3 原生声画 take';
  }

  return undefined;
}

export const H3_NATIVE_RENDER_DIR = 'renders-h3-native-audio';
export const H3_MANAGED_MASTER_DIR = 'native-masters';
export const H3_MASTER_SCORE_THRESHOLD = 25;

export function h3ShotFolderName(shotIndex: number): string {
  return `s${String(shotIndex).padStart(2, '0')}`;
}

export interface H3EpisodeScope {
  seasonNumber?: number;
  episodeNumber?: number;
  episodeId?: string;
}

/**
 * 多集共用同一个媒体根目录时，第 1 集保留历史扁平目录；其余集使用独立作用域，
 * 避免不同集的 s01 母带按镜号互相串用。
 */
export function h3EpisodeScopeKey(scope?: H3EpisodeScope | null): string {
  if (!scope) return '';
  const seasonNumber = scope.seasonNumber ?? 1;
  const episodeNumber = scope.episodeNumber ?? 1;
  if (seasonNumber === 1 && episodeNumber === 1) return '';

  const safeId = scope.episodeId?.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '');
  return safeId ? `ep_${safeId}` : `s${seasonNumber}e${episodeNumber}`;
}

export function h3ScopedMediaPath(baseDir: string, scopeKey: string, ...segments: string[]): string {
  return [baseDir, ...(scopeKey ? [scopeKey] : []), ...segments]
    .map((part) => part.replace(/^[/\\]+|[/\\]+$/g, ''))
    .filter(Boolean)
    .join('/');
}

/**
 * 字幕 sidecar 标准名为 `h3-native-v1.alignment.json`（替换视频扩展名）。
 * 同时兼容早期误写成 `h3-native-v1.mp4.alignment.json` 的文件。
 */
export function alignmentSidecarPaths(mediaPath: string): string[] {
  const primary = mediaPath.replace(/\.[^./\\]+$/, '.alignment.json');
  const appended = `${mediaPath}.alignment.json`;
  return [...new Set([primary, appended])];
}

export interface ScannedNativeVideoFile {
  absPath: string;
  sizeBytes: number;
  mtimeMs: number;
}

export function extractNativeVideoVersion(filePath: string): number {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const baseName = normalized.split('/').pop() ?? normalized;
  const match = baseName.match(/(?:^|[-_.])v(\d+)(?=[-_. ]|$)/i);
  return match ? Number(match[1]) : 0;
}

export function scoreNativeVideoPath(filePath: string, sizeBytes: number): number {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const baseName = normalized.split('/').pop() ?? normalized;
  let score = sizeBytes > 0 && sizeBytes < 16 * 1024 ? -40 : 0;

  if (baseName === 'h3-native.mp4') score += 120;
  if (/^h3-native-final(?:[-_v.]|$)/.test(baseName)) score += 110;
  if (/^h3-native-preview(?:[-_v.]|$)/.test(baseName)) score += 62;
  if (/continuity[-_v]|continuous|连续性/.test(normalized)) score += 58;
  if (/native-normal|(^|[-_])normal([-_v.]|$)|正常配乐/.test(normalized)) score += 48;
  if (/final|master|成片|母带/.test(normalized)) score += 42;
  if (/h3-native|native-audio|原生/.test(normalized)) score += 18;
  if (/v\d+/.test(baseName)) score += 6;

  if (/(^|[-_/])ab[-_]|compare|对比|smoke|low[-_]?res|低清测试|384x672|742,?669/.test(normalized)) {
    score -= 100;
  }
  if (/(^|[-_/])test[-_]|[-_]test(?:[-_.]|$)|测试片|样片/.test(normalized)) {
    score -= 70;
  }
  if (/alignment|subtitle|字幕|concat|粗剪/.test(normalized)) score -= 25;
  if (/\.tmp$|_work\//.test(normalized)) score -= 100;

  return score;
}

export function isEligibleH3MasterCandidate(candidate: NativeVideoCandidate): boolean {
  return candidate.score >= H3_MASTER_SCORE_THRESHOLD;
}

export interface H3ActivationDecisionInput {
  candidateLabel: string;
  candidateSizeBytes?: number;
  candidateMtimeMs?: number;
  candidateHasAlignment?: boolean;
  currentLabel?: string;
  currentSizeBytes?: number;
  currentMtimeMs?: number;
  currentHasAlignment?: boolean;
  currentFileExists?: boolean;
}

/**
 * 固定目录扫描会发现同一镜头的历史版本。自动同步只在“明确更好或确实是新渲染”时
 * 切换活动 take；不能因为扫描顺序或旧版本命名而把已对齐的连续性母带降级。
 */
export function shouldActivateDiscoveredH3Take(input: H3ActivationDecisionInput): boolean {
  if (!input.currentLabel || input.currentFileExists === false) return true;

  const alignmentBonus = 12;
  const candidateScore =
    scoreNativeVideoPath(input.candidateLabel, input.candidateSizeBytes ?? 0) +
    (input.candidateHasAlignment ? alignmentBonus : 0);
  const currentScore =
    scoreNativeVideoPath(input.currentLabel, input.currentSizeBytes ?? 0) +
    (input.currentHasAlignment ? alignmentBonus : 0);

  const mtimeGapMs =
    typeof input.candidateMtimeMs === 'number' && typeof input.currentMtimeMs === 'number'
      ? input.candidateMtimeMs - input.currentMtimeMs
      : 0;

  // 明显更高规格：final、连续性版、带有效字幕对齐等。
  if (candidateScore >= currentScore + 20) return true;

  // 新生成的预览/正式片允许替换旧母带；分数接近即可，避免文件体积差异误判。
  if (mtimeGapMs > 60_000 && candidateScore >= currentScore - 25) return true;

  // 同代文件中，有可用对齐字幕的版本优先。
  if (
    Math.abs(mtimeGapMs) <= 60_000 &&
    input.candidateHasAlignment &&
    !input.currentHasAlignment
  ) {
    return true;
  }

  // 同档位新版本号（例如 v2 紧跟 v1 渲染完成）也应自动激活。
  const candidateVer = extractNativeVideoVersion(input.candidateLabel);
  const currentVer = extractNativeVideoVersion(input.currentLabel);
  if (
    candidateScore >= currentScore &&
    candidateVer > currentVer &&
    mtimeGapMs >= -5_000
  ) {
    return true;
  }

  return false;
}

function isBetterNativeVideoCandidate(
  candidate: NativeVideoCandidate,
  current: NativeVideoCandidate,
): boolean {
  if (candidate.score !== current.score) {
    return candidate.score > current.score;
  }
  if (Math.abs(candidate.mtimeMs - current.mtimeMs) > 5_000) {
    return candidate.mtimeMs > current.mtimeMs;
  }
  const candidateVer = extractNativeVideoVersion(candidate.absPath);
  const currentVer = extractNativeVideoVersion(current.absPath);
  if (candidateVer !== currentVer) {
    return candidateVer > currentVer;
  }
  if (candidate.mtimeMs !== current.mtimeMs) {
    return candidate.mtimeMs > current.mtimeMs;
  }
  return candidate.sizeBytes > current.sizeBytes;
}

/** 每个镜头只保留评分最高的一条；同档位再按修改时间、版本号和文件大小决胜。 */
export function chooseNativeVideoCandidates(files: ScannedNativeVideoFile[]): {
  candidates: NativeVideoCandidate[];
  unmatchedFiles: string[];
} {
  const bestByShot = new Map<number, NativeVideoCandidate>();
  const unmatchedFiles: string[] = [];

  for (const file of files) {
    const shotIndex = matchShotIndexFromMediaPath(file.absPath);
    if (!shotIndex) {
      unmatchedFiles.push(file.absPath);
      continue;
    }

    const candidate: NativeVideoCandidate = {
      shotIndex,
      absPath: file.absPath,
      label: file.absPath,
      sizeBytes: file.sizeBytes,
      mtimeMs: file.mtimeMs,
      score: scoreNativeVideoPath(file.absPath, file.sizeBytes),
    };
    const current = bestByShot.get(shotIndex);
    if (!current || isBetterNativeVideoCandidate(candidate, current)) {
      bestByShot.set(shotIndex, candidate);
    }
  }

  return {
    candidates: [...bestByShot.values()].sort((a, b) => a.shotIndex - b.shotIndex),
    unmatchedFiles,
  };
}
