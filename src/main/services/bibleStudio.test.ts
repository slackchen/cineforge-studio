import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureCharacterBibleManifest, loadBiblePlan } from './bibleStudio';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('loadBiblePlan', () => {
  it('flattens character sheets, props and scenes and detects generated files', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cineforge-bible-plan-'));
    const media = await fs.mkdtemp(path.join(os.tmpdir(), 'cineforge-bible-media-'));
    tempDirs.push(root, media);

    await fs.writeFile(
      path.join(root, 'production.json'),
      JSON.stringify({ project: { title: '测试', mediaRoot: media } }),
    );
    await fs.writeFile(
      path.join(root, 'bible-manifest.json'),
      JSON.stringify({
        defaults: { steps: 30 },
        characters: [
          {
            id: 'yunjue',
            name: '云绝',
            items: [
              { id: 'yunjue-portrait', kind: 'portrait', width: 896, height: 1152, prompt: '肖像' },
              { id: 'yunjue-turnaround', kind: 'turnaround', width: 1600, height: 928, prompt: '三视图' },
            ],
          },
        ],
        props: [{ id: 'token', name: '剑令', width: 1280, height: 960, prompt: '道具' }],
        scenes: [{ id: 'gate', name: '天门', width: 896, height: 1536, prompt: '场景' }],
      }),
    );

    const portraitDir = path.join(media, 'bible-local', 'characters');
    await fs.mkdir(portraitDir, { recursive: true });
    await fs.writeFile(path.join(portraitDir, 'yunjue-portrait.png'), Buffer.alloc(30_001, 1));

    const plan = await loadBiblePlan(root, path.join(root, 'gen.mjs'));

    expect(plan.available).toBe(true);
    expect(plan.defaults?.steps).toBe(30);
    expect(plan.counts).toMatchObject({ total: 4, ready: 1, missing: 3, characters: 2, props: 1, scenes: 1 });
    expect(plan.items.find((i) => i.id === 'yunjue-portrait')).toMatchObject({
      category: 'characters',
      kind: 'portrait',
      exists: true,
      relPath: 'bible-local/characters/yunjue-portrait.png',
    });
    expect(plan.items.find((i) => i.id === 'token')?.kind).toBe('prop_view');
    expect(plan.items.find((i) => i.id === 'gate')?.kind).toBe('scene_state');
  });
});

describe('ensureCharacterBibleManifest', () => {
  it('creates a style-aware full character sheet group for a new project character', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cineforge-bible-ensure-'));
    tempDirs.push(root);
    await fs.writeFile(
      path.join(root, 'production.json'),
      JSON.stringify({ project: { title: '九霄问仙', style: 'photoreal_xianxia_cinematic' } }),
    );

    const project = {
      id: 'p1',
      title: '九霄问仙',
      genre: 'xianxia',
      visualStyle: 'cinematic_realism',
      logline: '少年剑修在宗门压迫下觉醒。',
      characters: [
        {
          id: 'char_new_swordsman',
          name: '测试剑修',
          role: 'supporting',
          gender: 'male',
          ageGroup: 'young',
          bio: '隐忍的宗门少年剑修',
          visualAnchors: {
            ageAndBuild: '20 year old Chinese man',
            faceAndHair: 'sharp brows, black half-tied hair',
            outfit: 'worn grey sect robe',
            signatureItem: 'jade pendant',
            compiledPromptEn: '',
          },
          voice: { speakerId: 'x', rate: 1, defaultEmotion: 'neutral' },
          seed: 1,
          locked: true,
        },
      ],
      locations: [],
    } as any;

    const ownerId = await ensureCharacterBibleManifest(root, project, 'char_new_swordsman');
    const manifest = JSON.parse(await fs.readFile(path.join(root, 'bible-manifest.json'), 'utf8'));
    const group = manifest.characters.find((entry: any) => entry.id === ownerId);

    expect(ownerId).toBe('char_new_swordsman');
    expect(group.name).toBe('测试剑修');
    expect(group.items.map((item: any) => item.kind)).toEqual([
      'portrait',
      'turnaround',
      'expression_sheet',
      'costume_detail',
    ]);
    expect(group.items[0].prompt).toContain('仙侠');
    expect(group.items[0].prompt).toContain('九霄问仙');
  });

  it('maps a legacy char_* project id to an existing H3 manifest owner', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cineforge-bible-match-'));
    tempDirs.push(root);
    await fs.writeFile(path.join(root, 'production.json'), JSON.stringify({ project: {} }));
    await fs.writeFile(
      path.join(root, 'bible-manifest.json'),
      JSON.stringify({
        characters: [{ id: 'yunjue', name: '云绝', identity: 'old', items: [] }],
      }),
    );

    const project = {
      id: 'p1',
      title: '断剑重铸',
      genre: 'xianxia',
      visualStyle: 'cinematic_realism',
      characters: [
        {
          id: 'char_yunjue',
          name: '云绝',
          role: 'protagonist',
          gender: 'male',
          ageGroup: 'young',
          bio: '',
          visualAnchors: {},
          voice: {},
          seed: 1,
          locked: true,
        },
      ],
      locations: [],
    } as any;

    const ownerId = await ensureCharacterBibleManifest(root, project, 'char_yunjue');
    const manifest = JSON.parse(await fs.readFile(path.join(root, 'bible-manifest.json'), 'utf8'));

    expect(ownerId).toBe('yunjue');
    expect(manifest.characters).toHaveLength(1);
    expect(manifest.characters[0].items).toHaveLength(4);
  });
});
