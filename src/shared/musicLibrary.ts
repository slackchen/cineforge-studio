import type {
  CanonicalMusicMood,
  EpisodeMusicPlan,
  MusicLibrary,
  MusicMoodGroup,
  MusicSelectionMode,
  MusicSelectionRule,
  MusicLibraryTrack,
  ResolvedMusicCue,
  ScanMusicLibrariesResult,
} from './types';

export const MUSIC_MOOD_LABELS: Record<CanonicalMusicMood, string> = {
  fate_mystery: '宿命悬念',
  sect_oppression: '压迫审判',
  sorrow_defiance: '悲凉倔强',
  awakening_awe: '觉醒宏大',
  battle_action: '战斗冲突',
  calm_emotion: '抒情文戏',
  daily_light: '轻快日常',
  custom: '自定义氛围',
};

export const MUSIC_SELECTION_LABELS: Record<MusicSelectionMode, string> = {
  random: '随机选曲',
  fixed: '固定曲目',
  sequence: '顺序轮播',
};

const MOOD_ALIASES: Array<{ id: CanonicalMusicMood; words: string[] }> = [
  {
    id: 'fate_mystery',
    words: ['fate', 'mystery', 'mysterious', 'ominous', 'suspense', '悬念', '宿命', '神秘', '不安'],
  },
  {
    id: 'sect_oppression',
    words: ['oppression', 'oppressive', 'judgment', 'dark', 'somber', 'cold', '压迫', '审判', '暗黑', '冷峻', '危机'],
  },
  {
    id: 'sorrow_defiance',
    words: ['sad', 'sorrow', 'grief', 'loss', 'defiance', '悲凉', '悲伤', '失落', '倔强', '不服', '孤独'],
  },
  {
    id: 'awakening_awe',
    words: ['awakening', 'awe', 'grand', 'epic', 'choir', 'ethereal', 'xianxia', '觉醒', '宏大', '仙门', '天门', '庄严'],
  },
  {
    id: 'battle_action',
    words: ['battle', 'action', 'intense', 'fight', 'combat', '战斗', '动作', '激昂', '冲突'],
  },
  {
    id: 'calm_emotion',
    words: ['calm', 'emotional', 'healing', 'gentle', '抒情', '安静', '治愈', '文戏'],
  },
  {
    id: 'daily_light',
    words: ['daily', 'light', 'playful', 'comic', '轻快', '日常', '诙谐'],
  },
];

export function canonicalizeMood(raw: string | undefined | null): CanonicalMusicMood | undefined {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return undefined;
  if ((Object.keys(MUSIC_MOOD_LABELS) as string[]).includes(value)) {
    return value as CanonicalMusicMood;
  }
  for (const group of MOOD_ALIASES) {
    if (group.words.some((word) => value.includes(word.toLowerCase()))) return group.id;
  }
  return undefined;
}

export function moodLabel(id: string): string {
  return MUSIC_MOOD_LABELS[id as CanonicalMusicMood] ?? id;
}

/** AI 生成曲目的稳定去重键：默认一种氛围只维护一首可重生成曲目。 */
export function musicGenerationKey(moodId: string | undefined | null): string {
  const canonical = canonicalizeMood(moodId);
  const raw = String(moodId ?? 'custom').trim() || 'custom';
  return `mood:${canonical ?? raw}`;
}

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalizeMusicLibrary(
  root: string,
  manifest: Record<string, unknown>,
  manifestPath: string,
): MusicLibrary {
  const rawTracks = Array.isArray(manifest.tracks) ? manifest.tracks : [];
  const tracks: MusicLibraryTrack[] = [];
  for (const item of rawTracks) {
    const t = (item ?? {}) as Record<string, unknown>;
    const file = String(t.file ?? t.relativePath ?? '').trim();
    const id = String(t.id ?? file.replace(/\.[^.]+$/, '')).trim();
    if (!file || !id) continue;

    const moods = Array.isArray(t.moods) ? t.moods.map(String) : [];
    const explicitGroups = Array.isArray(t.moodGroups) ? t.moodGroups.map(String) : [];
    const inferred = moods.map(canonicalizeMood).filter(Boolean) as string[];
    const moodGroups = Array.from(new Set([...explicitGroups, ...inferred]));
    tracks.push({
      id,
      file,
      relativePath: file,
      title: String(t.title ?? t.displayName ?? id),
      displayName: t.displayName ? String(t.displayName) : undefined,
      artist: t.artist ? String(t.artist) : undefined,
      sourceUrl: t.sourceUrl ? String(t.sourceUrl) : undefined,
      license: t.license ? String(t.license) : undefined,
      licenseUrl: t.licenseUrl ? String(t.licenseUrl) : undefined,
      attribution: t.attribution ? String(t.attribution) : undefined,
      durationSec: Number.isFinite(Number(t.durationSec)) ? Number(t.durationSec) : undefined,
      bpm: t.bpm === null || t.bpm === undefined ? null : Number(t.bpm),
      moods,
      moodGroups,
      useFor: t.useFor ? String(t.useFor) : undefined,
      generation:
        t.generation && typeof t.generation === 'object'
          ? (t.generation as MusicLibraryTrack['generation'])
          : undefined,
    });
  }

  const groupMap = new Map<string, MusicMoodGroup>();
  for (const track of tracks) {
    const groups = track.moodGroups?.length ? track.moodGroups : ['custom'];
    for (const moodId of groups) {
      const group = groupMap.get(moodId) ?? {
        id: moodId,
        label: moodLabel(moodId),
        canonical: canonicalizeMood(moodId),
        trackIds: [],
      };
      if (!group.trackIds.includes(track.id)) group.trackIds.push(track.id);
      groupMap.set(moodId, group);
    }
  }

  return {
    schemaVersion: Number(manifest.schemaVersion ?? 1),
    id: String(manifest.id ?? root),
    name: String(manifest.name ?? root.split(/[\\/]/).pop() ?? '音乐库'),
    root,
    manifestPath,
    tracks,
    groups: Array.from(groupMap.values()).sort((a, b) => {
      if (a.canonical && b.canonical) return a.label.localeCompare(b.label, 'zh-CN');
      if (a.canonical) return -1;
      if (b.canonical) return 1;
      return a.label.localeCompare(b.label, 'zh-CN');
    }),
  };
}

export function mergeMusicLibraries(libraries: MusicLibrary[]): ScanMusicLibrariesResult {
  const warnings: string[] = [];
  const groupMap = new Map<string, MusicMoodGroup>();
  for (const library of libraries) {
    for (const group of library.groups) {
      const merged = groupMap.get(group.id) ?? { ...group, trackIds: [] };
      for (const trackId of group.trackIds) {
        const globalId = `${library.id}:${trackId}`;
        if (!merged.trackIds.includes(globalId)) merged.trackIds.push(globalId);
      }
      groupMap.set(group.id, merged);
    }
  }
  return { libraries, groups: Array.from(groupMap.values()), warnings };
}

export function createDefaultMusicPlan(): EpisodeMusicPlan {
  return {
    enabled: false,
    moodId: 'fate_mystery',
    mode: 'random',
    autoByBeat: true,
    musicFreeH3Bed: true,
    allowOverNativeMusic: false,
    volume: 0.8,
    fadeInSec: 2.5,
    fadeOutSec: 3,
    ducking: 'off',
    cursor: 0,
    segments: [],
  };
}

export function resolveMusicPlan(plan?: Partial<EpisodeMusicPlan> | null): EpisodeMusicPlan {
  return { ...createDefaultMusicPlan(), ...(plan ?? {}) };
}

export interface MusicTimelineShot {
  id: string;
  index?: number;
  durationSec: number;
  beat?: string;
  dialogueLineCount?: number;
  cueCount?: number;
  hasDialogue?: boolean;
}

export function inferShotMusicMood(shot: MusicTimelineShot): CanonicalMusicMood {
  switch (shot.beat) {
    case 'hook':
      return 'fate_mystery';
    case 'setup':
      return 'calm_emotion';
    case 'escalation':
      return 'sect_oppression';
    case 'twist':
      return 'awakening_awe';
    case 'climax':
      return 'awakening_awe';
    case 'cliffhanger':
      return 'fate_mystery';
    default:
      return 'fate_mystery';
  }
}

function dialogueDensity(shot: MusicTimelineShot): number {
  const lines = shot.cueCount ?? shot.dialogueLineCount ?? (shot.hasDialogue ? 1 : 0);
  return shot.durationSec > 0 ? lines / (shot.durationSec / 60) : 0;
}

export interface MusicMixParameters {
  volume: number;
  fadeInSec: number;
  fadeOutSec: number;
  crossfadeSec: number;
  ducking: MusicSelectionRule['ducking'];
  dialogueDensityPerMin: number;
}

export function inferMixParameters(
  durationSec: number,
  shots: MusicTimelineShot[],
  rule?: Pick<MusicSelectionRule, 'volume' | 'fadeInSec' | 'fadeOutSec' | 'ducking'>,
): MusicMixParameters {
  const density =
    shots.reduce((sum, shot) => sum + dialogueDensity(shot), 0) / Math.max(1, shots.length);
  const hasDenseDialogue = density >= 8 || shots.some((s) => dialogueDensity(s) >= 10);
  const fadeCap = Math.max(0.4, Math.min(3.5, durationSec * 0.22));
  return {
    volume: rule?.volume ?? (hasDenseDialogue ? 0.17 : density > 0 ? 0.21 : 0.27),
    fadeInSec: Math.min(rule?.fadeInSec ?? 2.5, fadeCap),
    fadeOutSec: Math.min(rule?.fadeOutSec ?? 3, fadeCap),
    crossfadeSec: Math.min(3, fadeCap),
    ducking: rule?.ducking ?? (density > 0 ? 'gentle' : 'off'),
    dialogueDensityPerMin: Number(density.toFixed(2)),
  };
}

function flattenTracks(libraries: MusicLibrary[]): Array<MusicLibraryTrack & { globalId: string; libraryId: string }> {
  return libraries.flatMap((library) =>
    library.tracks.map((track) => ({
      ...track,
      libraryId: library.id,
      globalId: `${library.id}:${track.id}`,
    })),
  );
}

export interface SelectMusicOptions {
  moodId: string;
  mode: MusicSelectionMode;
  fixedTrackId?: string;
  seed?: number | string;
  cursor?: number;
  segmentId?: string;
  occurrence?: number;
}

export function selectMusicTrack(
  libraries: MusicLibrary[],
  options: SelectMusicOptions,
): (MusicLibraryTrack & { globalId: string; libraryId: string }) | undefined {
  const all = flattenTracks(libraries);
  const inMood = all.filter(
    (track) =>
      track.moodGroups?.includes(options.moodId) ||
      track.moods.some((mood) => canonicalizeMood(mood) === options.moodId) ||
      track.id === options.moodId,
  );
  const pool = inMood.length > 0 ? inMood : all;
  if (pool.length === 0) return undefined;

  if (options.mode === 'fixed') {
    return (
      pool.find((t) => t.globalId === options.fixedTrackId || t.id === options.fixedTrackId) ??
      all.find((t) => t.globalId === options.fixedTrackId || t.id === options.fixedTrackId) ??
      pool[0]
    );
  }

  if (options.mode === 'sequence') {
    const cursor = Math.max(0, options.cursor ?? 0);
    return pool[cursor % pool.length];
  }

  const seedBase =
    typeof options.seed === 'number'
      ? options.seed
      : hashString(`${options.seed ?? 'cineforge'}:${options.segmentId ?? options.moodId}:${options.occurrence ?? 0}`);
  const random = mulberry32(seedBase);
  return pool[Math.floor(random() * pool.length)];
}

interface TimelineRange {
  key: string;
  moodId: string;
  startSec: number;
  endSec: number;
  shots: MusicTimelineShot[];
  rule?: NonNullable<EpisodeMusicPlan['segments']>[number];
}

function buildAutoRanges(shots: MusicTimelineShot[]): TimelineRange[] {
  const ranges: TimelineRange[] = [];
  let cursor = 0;
  for (const shot of shots) {
    const startSec = cursor;
    const endSec = cursor + Math.max(0.1, shot.durationSec);
    const moodId = inferShotMusicMood(shot);
    const last = ranges[ranges.length - 1];
    if (last && last.moodId === moodId && Math.abs(last.endSec - startSec) < 0.05) {
      last.endSec = endSec;
      last.shots.push(shot);
    } else {
      ranges.push({
        key: `auto-${moodId}-${startSec.toFixed(2)}`,
        moodId,
        startSec,
        endSec,
        shots: [shot],
      });
    }
    cursor = endSec;
  }
  return ranges;
}

function buildExplicitRanges(
  shots: MusicTimelineShot[],
  segments: NonNullable<EpisodeMusicPlan['segments']>,
): TimelineRange[] {
  const shotStart = new Map<string, number>();
  const shotEnd = new Map<string, number>();
  let cursor = 0;
  for (const shot of shots) {
    shotStart.set(shot.id, cursor);
    cursor += Math.max(0.1, shot.durationSec);
    shotEnd.set(shot.id, cursor);
  }
  const total = cursor;
  return segments
    .filter((segment) => segment.enabled !== false)
    .map((segment) => {
      const startSec =
        segment.startSec ??
        (segment.startShotId ? shotStart.get(segment.startShotId) : undefined) ??
        0;
      const endSec =
        segment.endSec ??
        (segment.endShotId ? shotEnd.get(segment.endShotId) : undefined) ??
        total;
      const containedShots = shots.filter((shot) => {
        const s = shotStart.get(shot.id) ?? 0;
        const e = shotEnd.get(shot.id) ?? s;
        return e > startSec && s < endSec;
      });
      return {
        key: segment.id,
        moodId: segment.moodId,
        startSec: Math.max(0, startSec),
        endSec: Math.max(startSec + 0.5, Math.min(total, endSec)),
        shots: containedShots,
        rule: segment,
      } satisfies TimelineRange;
    })
    .sort((a, b) => a.startSec - b.startSec);
}

export interface PlanEpisodeMusicResult {
  cues: ResolvedMusicCue[];
  warnings: string[];
  advancedCursor: number;
}

export function planEpisodeMusic(
  planInput: EpisodeMusicPlan | undefined,
  shots: MusicTimelineShot[],
  libraries: MusicLibrary[],
): PlanEpisodeMusicResult {
  const plan = resolveMusicPlan(planInput);
  const warnings: string[] = [];
  if (!plan.enabled || shots.length === 0) return { cues: [], warnings, advancedCursor: plan.cursor ?? 0 };
  if (flattenTracks(libraries).length === 0) {
    warnings.push('音乐库为空：请把按情绪编组的音乐包放入 music-library 目录。');
    return { cues: [], warnings, advancedCursor: plan.cursor ?? 0 };
  }

  const explicit = plan.segments?.length ? buildExplicitRanges(shots, plan.segments) : [];
  const auto = plan.autoByBeat ? buildAutoRanges(shots) : [];
  const defaultRange: TimelineRange = {
    key: 'episode-default',
    moodId: plan.moodId,
    startSec: 0,
    endSec: shots.reduce((sum, s) => sum + Math.max(0.1, s.durationSec), 0),
    shots,
  };
  const ranges = explicit.length > 0 ? explicit : auto.length > 0 ? auto : [defaultRange];

  const cues: ResolvedMusicCue[] = [];
  let sequenceCursor = plan.cursor ?? 0;
  ranges.forEach((range, index) => {
    const rule = range.rule ?? plan;
    const durationSec = range.endSec - range.startSec;
    const selected = selectMusicTrack(libraries, {
      moodId: rule.moodId || range.moodId,
      mode: rule.mode,
      fixedTrackId: rule.fixedTrackId,
      seed: plan.seed ?? plan.moodId,
      cursor: sequenceCursor,
      segmentId: range.key,
      occurrence: index,
    });
    if (!selected) {
      warnings.push(`情绪组“${moodLabel(range.moodId)}”没有可用曲目。`);
      return;
    }
    if (rule.mode === 'sequence') sequenceCursor += 1;
    const mix = inferMixParameters(durationSec, range.shots, rule);
    cues.push({
      segmentId: range.key,
      moodId: rule.moodId || range.moodId,
      trackId: selected.globalId,
      trackFile: selected.file,
      startSec: Number(range.startSec.toFixed(3)),
      endSec: Number(range.endSec.toFixed(3)),
      sourceInSec: Math.max(0, Number(range.rule?.sourceInSec) || 0),
      fadeInSec: mix.fadeInSec,
      fadeOutSec: mix.fadeOutSec,
      volume: mix.volume,
      transition: range.rule?.transition ?? 'crossfade',
      crossfadeSec: range.rule?.crossfadeSec ?? mix.crossfadeSec,
      selectionMode: rule.mode,
    });
  });

  // 相邻区间若选中同一文件，合并为一条连续音乐，避免在切点重启旋律。
  const merged: ResolvedMusicCue[] = [];
  for (const cue of cues) {
    const prev = merged[merged.length - 1];
    if (prev && prev.trackId === cue.trackId && Math.abs(prev.endSec - cue.startSec) < 0.08) {
      prev.endSec = cue.endSec;
      prev.fadeOutSec = cue.fadeOutSec;
      prev.crossfadeSec = 0;
    } else {
      merged.push(cue);
    }
  }

  return { cues: merged, warnings, advancedCursor: sequenceCursor };
}
