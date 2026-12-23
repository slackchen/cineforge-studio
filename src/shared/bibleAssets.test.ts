import { describe, expect, it } from 'vitest';
import {
  applyBiblePlanToProject,
  isBibleCharacterMatch,
  isBibleLocationMatch,
  isBiblePropMatch,
} from './bibleAssets';
import type { BiblePlanItem, DramaProject } from './types';

function item(partial: Partial<BiblePlanItem> & Pick<BiblePlanItem, 'id' | 'ownerId' | 'ownerName'>): BiblePlanItem {
  return {
    category: 'characters',
    kind: 'other',
    label: partial.id,
    prompt: '',
    width: 100,
    height: 100,
    exists: true,
    absPath: `D:/media/${partial.id}.png`,
    relPath: `${partial.id}.png`,
    sizeBytes: 50_000,
    ...partial,
  };
}

describe('applyBiblePlanToProject', () => {
  it('maps character sheets, scene states and separated props into standard project fields', () => {
    const project = {
      id: 'p1',
      title: '测试',
      characters: [{ id: 'yunjue', name: '云绝' }],
      locations: [{ id: 'wensword_cliff', name: '问剑崖' }],
      props: [],
    } as unknown as DramaProject;

    const next = applyBiblePlanToProject(project, [
      item({
        id: 'yunjue-portrait',
        ownerId: 'yunjue',
        ownerName: '云绝',
        category: 'characters',
        kind: 'portrait',
        relPath: 'bible-local/characters/yunjue-portrait.png',
      }),
      item({
        id: 'yunjue-turnaround',
        ownerId: 'yunjue',
        ownerName: '云绝',
        category: 'characters',
        kind: 'turnaround',
        relPath: 'bible-local/characters/yunjue-turnaround.png',
      }),
      item({
        id: 'wensword-cliff-empty',
        ownerId: 'wensword-cliff-empty',
        ownerName: '问剑崖空镜',
        category: 'scenes',
        kind: 'scene_state',
        relPath: 'bible-local/scenes/wensword-cliff-empty.png',
      }),
      item({
        id: 'sword-token',
        ownerId: 'sword-token',
        ownerName: '宗门剑令',
        category: 'props',
        kind: 'prop_view',
        relPath: 'bible-local/props/sword-token.png',
      }),
      item({
        id: 'missing',
        ownerId: 'yunjue',
        ownerName: '云绝',
        exists: false,
        sizeBytes: 0,
      }),
    ]);

    expect(next.characters[0].referenceImagePath).toBe(
      'h3-media/bible-local/characters/yunjue-portrait.png',
    );
    expect(next.characters[0].bibleAssets?.map((a) => a.id)).toEqual([
      'yunjue-portrait',
      'yunjue-turnaround',
    ]);
    expect(next.locations[0].referenceImagePath).toBe(
      'h3-media/bible-local/scenes/wensword-cliff-empty.png',
    );
    expect(next.props).toHaveLength(1);
    expect(next.props?.[0]).toMatchObject({
      id: 'sword-token',
      name: '宗门剑令',
      referenceImagePath: 'h3-media/bible-local/props/sword-token.png',
    });
  });

  it('matches H3 manifest owners to legacy char_* ids and Chinese title variants', () => {
    expect(
      isBibleCharacterMatch(
        { ownerId: 'yunjue', ownerName: '云绝' },
        { id: 'char_yunjue', name: '云绝' },
      ),
    ).toBe(true);
    expect(
      isBibleCharacterMatch(
        { ownerId: 'taixu', ownerName: '太虚' },
        { id: 'char_elder_dao', name: '太虚长老' },
      ),
    ).toBe(true);
    expect(
      isBibleCharacterMatch(
        { ownerId: 'luli', ownerName: '陆离' },
        { id: 'char_luli', name: '陆离' },
      ),
    ).toBe(true);
    expect(
      isBibleCharacterMatch(
        { ownerId: 'yunjue', ownerName: '云绝' },
        { id: 'char_luli', name: '陆离' },
      ),
    ).toBe(false);
    expect(
      isBibleLocationMatch(
        { ownerId: 'wensword-cliff-empty', ownerName: '问剑崖空镜' },
        { id: 'loc_wensword', name: '问剑崖试剑台' },
      ),
    ).toBe(false);
    expect(
      isBibleLocationMatch(
        { ownerId: 'golden-gate', ownerName: '云海天门' },
        { id: 'golden_gate', name: '云海天门' },
      ),
    ).toBe(true);
    expect(
      isBiblePropMatch(
        { ownerId: 'sword-token', ownerName: '宗门剑令' },
        { id: 'prop_token', name: '宗门剑令' },
      ),
    ).toBe(true);
  });

  it('maps Qwen props into an existing prop library by name without duplicates', () => {
    const project = {
      id: 'legacy',
      title: '老工程',
      characters: [],
      locations: [],
      props: [{ id: 'prop_token', name: '宗门剑令', description: '旧描述' }],
    } as unknown as DramaProject;

    const next = applyBiblePlanToProject(project, [
      item({
        id: 'sword-token-view',
        ownerId: 'sword-token',
        ownerName: '宗门剑令',
        category: 'props',
        kind: 'prop_view',
        relPath: 'bible-local/props/sword-token.png',
      }),
    ]);

    expect(next.props).toHaveLength(1);
    expect(next.props?.[0]).toMatchObject({
      id: 'prop_token',
      name: '宗门剑令',
      description: '旧描述',
    });
    expect(next.props?.[0].bibleAssets?.map((asset) => asset.id)).toEqual([
      'sword-token-view',
    ]);
  });

  it('maps Qwen slots into legacy character ids by display name', () => {
    const project = {
      id: 'legacy',
      title: '老工程',
      characters: [
        { id: 'char_yunjue', name: '云绝' },
        { id: 'char_elder_dao', name: '太虚长老' },
      ],
      locations: [],
      props: [],
    } as unknown as DramaProject;

    const next = applyBiblePlanToProject(project, [
      item({
        id: 'yunjue-portrait',
        ownerId: 'yunjue',
        ownerName: '云绝',
        kind: 'portrait',
        relPath: 'bible-local/characters/yunjue-portrait.png',
      }),
      item({
        id: 'taixu-turnaround',
        ownerId: 'taixu',
        ownerName: '太虚长老',
        kind: 'turnaround',
        relPath: 'bible-local/characters/taixu-turnaround.png',
      }),
    ]);

    expect(next.characters[0].referenceImagePath).toContain('yunjue-portrait.png');
    expect(next.characters[0].bibleAssets?.map((asset) => asset.id)).toEqual([
      'yunjue-portrait',
    ]);
    expect(next.characters[1].bibleAssets?.map((asset) => asset.id)).toEqual([
      'taixu-turnaround',
    ]);
  });
});
