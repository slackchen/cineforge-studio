import { describe, expect, it } from 'vitest';
import {
  isGeneratedH3VideoTake,
  parseShotIdSelection,
  partitionCheckedH3VideoShots,
  pruneShotIdSelection,
  shotHasGeneratedH3Video,
} from '../src/shared/batchSelection';
import type { ShotItem, ShotTake } from '../src/shared/types';

function makeTake(overrides: Partial<ShotTake>): ShotTake {
  return {
    id: 'take_1',
    createdAt: '',
    kind: 'video',
    mediaPath: 'shots/s01.mp4',
    seed: 1,
    engineUsed: 'minimax_h3_i2v',
    promptSnapshot: '',
    ...overrides,
  };
}

function makeShot(id: string, index: number, activeTake?: ShotTake): ShotItem {
  return {
    id,
    index,
    title: `镜${index}`,
    activeTakeId: activeTake?.id,
    takes: activeTake ? [activeTake] : [],
  } as unknown as ShotItem;
}

describe('batch selection helpers', () => {
  it('parses persisted IDs and drops unknown or malformed values', () => {
    const valid = new Set(['s01', 's02']);
    expect(parseShotIdSelection(JSON.stringify(['s01', 's02', 's99', 42, null]), valid)).toEqual(
      new Set(['s01', 's02']),
    );
    expect(parseShotIdSelection('not-json', valid)).toEqual(new Set());
    expect(parseShotIdSelection(null, valid)).toEqual(new Set());
  });

  it('prunes deleted shots while preserving the original set when unchanged', () => {
    const current = new Set(['s01']);
    expect(pruneShotIdSelection(current, new Set(['s01', 's02']))).toBe(current);
    expect(pruneShotIdSelection(new Set(['s01', 'gone']), new Set(['s01']))).toEqual(
      new Set(['s01']),
    );
  });

  it('detects generated H3 video takes accurately', () => {
    expect(isGeneratedH3VideoTake(undefined)).toBe(false);
    expect(isGeneratedH3VideoTake(makeTake({ mediaPath: '' }))).toBe(false);
    expect(isGeneratedH3VideoTake(makeTake({ kind: 'keyframe', nativeAudio: true }))).toBe(false);
    expect(isGeneratedH3VideoTake(makeTake({ engineUsed: 'wan22_i2v_a14b_4step' }))).toBe(false);
    expect(isGeneratedH3VideoTake(makeTake({ engineUsed: 'minimax_h3_coherent_transition' }))).toBe(
      true,
    );
    expect(isGeneratedH3VideoTake(makeTake({ engineUsed: 'custom', nativeAudio: true }))).toBe(true);
    expect(
      isGeneratedH3VideoTake(
        makeTake({
          engineUsed: 'custom',
          h3Generation: { continuity: 'independent' } as ShotTake['h3Generation'],
        }),
      ),
    ).toBe(true);
  });

  it('partitions checked shots into existing H3 and pending shots in original order', () => {
    const s1 = makeShot('s01', 1, makeTake({ id: 't1', nativeAudio: true }));
    const s2 = makeShot('s02', 2, makeTake({ id: 't2', kind: 'keyframe', engineUsed: 'qwen21' }));
    const s3 = makeShot('s03', 3, makeTake({ id: 't3', engineUsed: 'minimax_h3_i2v' }));
    const s4 = makeShot('s04', 4);
    const shots = [s1, s2, s3, s4];

    expect(shotHasGeneratedH3Video(s1)).toBe(true);
    expect(shotHasGeneratedH3Video(s2)).toBe(false);
    expect(shotHasGeneratedH3Video(s3)).toBe(true);
    expect(shotHasGeneratedH3Video(s4)).toBe(false);

    // Mixed selection
    const mixed = partitionCheckedH3VideoShots(shots, new Set(['s04', 's01', 's02']));
    expect(mixed.checkedShots.map((s) => s.id)).toEqual(['s01', 's02', 's04']);
    expect(mixed.existingH3Shots.map((s) => s.id)).toEqual(['s01']);
    expect(mixed.pendingShots.map((s) => s.id)).toEqual(['s02', 's04']);

    // All existing H3
    const allExisting = partitionCheckedH3VideoShots(shots, new Set(['s01', 's03']));
    expect(allExisting.existingH3Shots.map((s) => s.id)).toEqual(['s01', 's03']);
    expect(allExisting.pendingShots).toEqual([]);

    // All pending
    const allPending = partitionCheckedH3VideoShots(shots, new Set(['s02', 's04']));
    expect(allPending.existingH3Shots).toEqual([]);
    expect(allPending.pendingShots.map((s) => s.id)).toEqual(['s02', 's04']);
  });
});
