import type { CharacterAsset, ShotDialogueLine, ShotItem, ShotSubShot, ShotTake } from './types';

/**
 * 选出可用于驱动视频生成/连贯转场的非视频 take 候选顺序：
 * 1) 当前激活的非视频 take
 * 2) 未归档的关键帧（从新到旧）
 * 3) 未归档的其他非视频 take（例如动态故事板，从新到旧）
 * 4) 已归档的非视频 take（从新到旧）
 */
export function orderKeyframeTakeCandidates(
  shot: Pick<ShotItem, 'activeTakeId' | 'takes'>,
): ShotTake[] {
  const candidates: ShotTake[] = [];
  const seen = new Set<string>();
  const push = (take: ShotTake | undefined) => {
    if (!take || take.kind === 'video' || !take.mediaPath || seen.has(take.id)) return;
    seen.add(take.id);
    candidates.push(take);
  };

  const activeTake = shot.takes.find((take) => take.id === shot.activeTakeId);
  push(activeTake);

  const newestFirst = [...shot.takes].reverse();
  for (const take of newestFirst) {
    if (!take.archived && take.kind === 'keyframe') push(take);
  }
  for (const take of newestFirst) {
    if (!take.archived && take.kind !== 'video') push(take);
  }
  for (const take of newestFirst) {
    if (take.archived && take.kind !== 'video') push(take);
  }

  return candidates;
}

/**
 * 单镜 AI 视频就是可用于剪辑的正式镜头生成结果；
 * usage 仅保留快速/高质量/外部导入等来源信息，不向用户贴“草稿片”标签。
 */
export function inferShotTakeUsage(take: ShotTake): NonNullable<ShotTake['usage']> {
  if (take.usage) return take.usage;
  if (take.kind !== 'video') return 'draft';

  const haystack = `${take.id}\n${take.mediaPath}\n${take.engineUsed}`.toLowerCase();
  const isHighQualityCandidate =
    /(^|[-_/\\])final([-_.\\/]|$)/.test(haystack) ||
    /768\s*[x×]\s*1344/.test(haystack) ||
    /(?:^|[-_])20steps?(?:[-_.]|$)/.test(haystack) ||
    /final_candidate/.test(haystack);

  return isHighQualityCandidate ? 'candidate' : 'draft';
}

export function shotTakeBadge(take: ShotTake): { label: string; title: string } {
  if (take.kind === 'keyframe') {
    return {
      label: '关键帧',
      title: '用于驱动视频生成的单镜关键帧。',
    };
  }
  if (take.kind === 'animatic') {
    return {
      label: '动态故事板',
      title: '用于预览节奏的动态故事板。',
    };
  }

  if (take.nativeAudio === true) {
    return {
      label: 'H3 原生声画',
      title: 'H3 同次生成对白、音乐、环境声和音效的镜头母带。',
    };
  }

  if (inferShotTakeUsage(take) === 'imported') {
    return {
      label: '导入视频',
      title: '手动导入的视频镜头，可进入剪辑与声音合成。',
    };
  }

  return {
    label: 'AI视频',
    title: '本镜 AI 生成视频，可逐版选择、重生成并进入声画剪辑。',
  };
}

export function shotTakeVersionLabel(take: ShotTake, index: number): string {
  const version = `v${index + 1}`;
  if (take.kind === 'video') {
    if (take.nativeAudio === true) {
      return take.generationProfile === 'final'
        ? `${version} · H3高质量`
        : `${version} · H3原生`;
    }
    return inferShotTakeUsage(take) === 'imported'
      ? `${version} · 导入`
      : `${version} · AI视频`;
  }
  if (take.kind === 'keyframe') return `${version} · 关键帧`;
  return `${version} · 故事板`;
}

export interface ShotKeyframeGalleryItem {
  key: string;
  role: 'primary' | 'subshot' | 'end_frame' | 'history_keyframe';
  label: string;
  mediaPath: string;
  takeId?: string;
  subShotIndex?: number;
  startSec?: number;
}

/**
 * 汇总单个镜头的所有可查看关键帧（即使当前 activeTake 是视频也能完整查看）：
 * 1) 当前生效的首帧关键帧（[Shot 1]）
 * 2) 各子机位切入帧（[Shot 2..N]）
 * 3) 尾帧锚点（endFramePath）
 * 4) 历史首帧关键帧版本
 */
export function collectShotKeyframeGallery(shot: ShotItem): ShotKeyframeGalleryItem[] {
  const items: ShotKeyframeGalleryItem[] = [];
  const candidates = orderKeyframeTakeCandidates(shot);
  const subShots = shot.subShots ?? [];
  const primaryCandidate = candidates[0];

  if (primaryCandidate?.mediaPath) {
    items.push({
      key: `primary:${primaryCandidate.id}`,
      role: 'primary',
      label: subShots.length >= 2 ? '首帧 · [Shot 1]' : '首帧关键帧',
      mediaPath: primaryCandidate.mediaPath,
      takeId: primaryCandidate.id,
      subShotIndex: 0,
      startSec: subShots[0]?.startSec ?? 0,
    });
  }

  for (let i = 1; i < subShots.length; i++) {
    const sub = subShots[i];
    if (!sub?.keyframePath) continue;
    items.push({
      key: `subshot:${i}:${sub.keyframePath}`,
      role: 'subshot',
      label: `[Shot ${i + 1}] @${sub.startSec.toFixed(1)}s`,
      mediaPath: sub.keyframePath,
      subShotIndex: i,
      startSec: sub.startSec,
    });
  }

  if (shot.endFramePath) {
    items.push({
      key: `end_frame:${shot.endFramePath}`,
      role: 'end_frame',
      label: '尾帧锚点',
      mediaPath: shot.endFramePath,
    });
  }

  for (const candidate of candidates.slice(1)) {
    if (candidate.kind !== 'keyframe' || !candidate.mediaPath) continue;
    const origIdx = shot.takes.findIndex((t) => t.id === candidate.id);
    items.push({
      key: `history:${candidate.id}`,
      role: 'history_keyframe',
      label: `历史首帧 v${origIdx >= 0 ? origIdx + 1 : 0}`,
      mediaPath: candidate.mediaPath,
      takeId: candidate.id,
    });
  }

  return items;
}

/**
 * 将指定历史 keyframe take 提升为默认首帧（下次生视频优先采用），
 * 且不改变 `shot.activeTakeId`（已有视频保持激活不受影响）。
 */
export function promoteKeyframeTake(shot: ShotItem, takeId: string): ShotItem {
  const target = shot.takes.find((take) => take.id === takeId && take.kind === 'keyframe');
  if (!target) return shot;
  const rest = shot.takes.filter((take) => take.id !== takeId);
  const promoted: ShotTake = target.archived ? { ...target, archived: false } : target;
  return {
    ...shot,
    takes: [...rest, promoted],
  };
}

export interface SubShotKeyframeReferencePlan {
  isDetailInsert: boolean;
  characterIds: string[];
  includeCostumeSheets: boolean;
  includeLocationPlate: boolean;
  includeSpatialAxisNote: boolean;
}

const FACE_OR_PORTRAIT_RE =
  /\b(face|eyes|expression|tears|smile|sneer|portrait|headshot)\b|脸|面容|眼神|表情|神情|眉眼/i;
const MULTI_CHAR_FRAME_RE =
  /\b(two-shot|both|together|crowd|group|confrontation)\b|两人|双人|同框|二人|三人|对峙/i;

function promptMentionsCharacter(prompt: string, ch: Pick<CharacterAsset, 'id' | 'name'>): boolean {
  if (!prompt) return false;
  if (ch.name && prompt.includes(ch.name)) return true;
  if (ch.id) {
    const escaped = ch.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(prompt)) return true;
  }
  return false;
}

/**
 * 为子机位关键帧（[Shot 2..N]）规划最小、干净的参考图集合：
 * - ECU 无说话人且非人脸的局部微距/物件插入镜：绝不喂人脸肖像、全身服化表或广角场景图；
 * - 单人反打/近景：仅锁定显式角色，不把同镜其他无关角色混入参考；
 * - CU/ECU 特写不喂多格全身服化表，避免肢体嫁接错位。
 */
export function planSubShotKeyframeReferences(params: {
  shot: Pick<ShotItem, 'characterIds'>;
  subShot: Pick<ShotSubShot, 'shotSize' | 'visualPromptEn' | 'speakerIds' | 'dialogueLineIds'>;
  characters: Array<Pick<CharacterAsset, 'id' | 'name'>>;
  shotLines: ShotDialogueLine[];
}): SubShotKeyframeReferencePlan {
  const { shot, subShot, characters, shotLines } = params;
  const prompt = subShot.visualPromptEn || '';

  const speakerIds = (subShot.speakerIds ?? []).filter((id) => Boolean(id && id !== 'narrator'));
  const lineSpeakerIds = (subShot.dialogueLineIds ?? [])
    .map((lid) => shotLines.find((line) => line.id === lid)?.speakerId)
    .filter((id): id is string => Boolean(id && id !== 'narrator'));
  const mentionedCharIds = characters
    .filter((ch) => promptMentionsCharacter(prompt, ch))
    .map((ch) => ch.id);

  const explicitCharIds = Array.from(
    new Set([...speakerIds, ...lineSpeakerIds, ...mentionedCharIds]),
  );

  const isDetailInsert =
    subShot.shotSize === 'ECU' &&
    explicitCharIds.length === 0 &&
    !FACE_OR_PORTRAIT_RE.test(prompt);

  if (isDetailInsert) {
    return {
      isDetailInsert: true,
      characterIds: [],
      includeCostumeSheets: false,
      includeLocationPlate: false,
      includeSpatialAxisNote: false,
    };
  }

  const isMultiFrame = MULTI_CHAR_FRAME_RE.test(prompt);
  const characterIds =
    explicitCharIds.length > 0 && !isMultiFrame
      ? explicitCharIds
      : Array.from(new Set([...explicitCharIds, ...shot.characterIds]));

  const isCloseShot = subShot.shotSize === 'CU' || subShot.shotSize === 'ECU';
  return {
    isDetailInsert: false,
    characterIds,
    includeCostumeSheets: characterIds.length <= 2 && !isCloseShot,
    includeLocationPlate: subShot.shotSize !== 'ECU',
    includeSpatialAxisNote: subShot.shotSize !== 'ECU',
  };
}
