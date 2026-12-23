import type { ShotItem, ShotTake } from './types';

/** 解析按工程持久化的镜头多选 ID；损坏的本地数据不会导致页面崩溃。 */
export function parseShotIdSelection(
  raw: string | null | undefined,
  validIds?: ReadonlySet<string>,
): Set<string> {
  if (!raw) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const ids = parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
    return pruneShotIdSelection(new Set(ids), validIds);
  } catch {
    return new Set();
  }
}

/** 删除已经不存在的镜头 ID；没有变化时返回原集合，避免无谓渲染。 */
export function pruneShotIdSelection(
  selectedIds: ReadonlySet<string>,
  validIds?: ReadonlySet<string>,
): Set<string> {
  if (!validIds) return new Set(selectedIds);
  const next = new Set<string>();
  let changed = false;
  for (const id of selectedIds) {
    if (validIds.has(id)) {
      next.add(id);
    } else {
      changed = true;
    }
  }
  return changed ? next : (selectedIds as Set<string>);
}

/** 判断 take 是否为已生成的 MiniMax H3 视频。 */
export function isGeneratedH3VideoTake(take: ShotTake | undefined): boolean {
  if (take?.kind !== 'video' || !take.mediaPath) return false;
  return (
    take.nativeAudio === true ||
    Boolean(take.h3Generation) ||
    /^minimax_h3/i.test(take.engineUsed ?? '')
  );
}

/** 判断镜头当前激活 take 是否已是 H3 生成的视频。 */
export function shotHasGeneratedH3Video(
  shot: Pick<ShotItem, 'activeTakeId' | 'takes'>,
): boolean {
  const activeTake = shot.takes.find((take) => take.id === shot.activeTakeId);
  return isGeneratedH3VideoTake(activeTake);
}

/** 按镜头原有顺序拆分勾选列表中的“已有 H3 视频”与“未生成”镜头。 */
export function partitionCheckedH3VideoShots<
  T extends Pick<ShotItem, 'id' | 'index' | 'title' | 'activeTakeId' | 'takes'>,
>(
  shots: readonly T[],
  checkedIds: ReadonlySet<string>,
): { checkedShots: T[]; existingH3Shots: T[]; pendingShots: T[] } {
  const checkedShots: T[] = [];
  const existingH3Shots: T[] = [];
  const pendingShots: T[] = [];
  for (const shot of shots) {
    if (!checkedIds.has(shot.id)) continue;
    checkedShots.push(shot);
    if (shotHasGeneratedH3Video(shot)) {
      existingH3Shots.push(shot);
    } else {
      pendingShots.push(shot);
    }
  }
  return { checkedShots, existingH3Shots, pendingShots };
}
