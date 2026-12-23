import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  aiEditProjectScript,
  generateCharacterPreviewLine,
  generateCharacterProfile,
  planSeasonEpisodes,
} from '../src/main/services/llmDirector';
import { ProjectStore } from '../src/main/services/projectStore';
import { getDefaultSettings } from '../src/main/services/settingsStore';
import { VramCoordinator } from '../src/main/services/vramCoordinator';
import {
  CHARACTER_AGE_GROUPS,
  QWEN3_TTS_SPEAKERS,
  buildDefaultVoicePreviewLine,
  inferCharacterAgeGroup,
  inferCharacterGender,
  resolveCharacterLockedVoice,
} from '../src/shared/presets';
import type { CharacterAsset } from '../src/shared/types';

const tmpDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

function makeChar(overrides: Partial<CharacterAsset>): CharacterAsset {
  return {
    id: 'c_test',
    name: '陆离',
    role: 'protagonist',
    bio: '青年剑修',
    visualAnchors: {
      ageAndBuild: '20-year-old Chinese young man, athletic build',
      faceAndHair: 'black hair, dark eyes',
      outfit: 'black robes',
      signatureItem: 'bronze sword',
      compiledPromptEn: '20-year-old Chinese young man',
    },
    voice: {
      speakerId: 'cn_hero_young',
      rate: 1.0,
      defaultEmotion: 'neutral',
    },
    seed: 1001,
    locked: true,
    ...overrides,
  };
}

describe('Character Gender Voice Locking & Season/Episode Series Pipeline', () => {
  it('enforces gender-matched Mandarin & Kokoro voices even when speakerId is mismatched', () => {
    const maleWithFemaleId = makeChar({
      name: '林默',
      gender: 'male',
      voice: { speakerId: 'Vivian', rate: 1.0, defaultEmotion: 'neutral' },
    });
    const resolvedMale = resolveCharacterLockedVoice(maleWithFemaleId);
    expect(resolvedMale.gender).toBe('male');
    const maleMeta = QWEN3_TTS_SPEAKERS.find((s) => s.id === resolvedMale.speakerId);
    expect(maleMeta?.gender).toBe('male');
    expect(Number(resolvedMale.kokoroSid.replace(/\D/g, ''))).toBeGreaterThanOrEqual(58);

    const femaleWithMaleId = makeChar({
      name: '苏晴',
      gender: undefined,
      bio: '冷静女总裁',
      visualAnchors: {
        ageAndBuild: '26-year-old Chinese woman, slender posture',
        faceAndHair: 'long dark hair',
        outfit: 'silk suit',
        signatureItem: 'pearl earrings',
        compiledPromptEn: '26-year-old Chinese woman',
      },
      voice: { speakerId: 'Uncle_Fu', rate: 1.0, defaultEmotion: 'neutral' },
    });
    expect(inferCharacterGender(femaleWithMaleId)).toBe('female');
    const resolvedFemale = resolveCharacterLockedVoice(femaleWithMaleId);
    expect(resolvedFemale.gender).toBe('female');
    const femaleMeta = QWEN3_TTS_SPEAKERS.find((s) => s.id === resolvedFemale.speakerId);
    expect(femaleMeta?.gender).toBe('female');
    expect(Number(resolvedFemale.kokoroSid.replace(/\D/g, ''))).toBeLessThan(58);
  });

  it('manages multi-season & multi-episode production inside a single project with global characters & locations', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-series-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);

    let proj = await store.createProject({
      title: '《问仙传》',
      genre: 'xianxia',
      aspectRatio: '9:16',
      visualStyle: 'donghua_3d',
      idea: '废柴少年逆天改命',
    });

    const charRel = 'assets/characters/char_luli.png';
    const refAudioRel = 'audio/ref_char_luli.wav';
    await fs.writeFile(store.resolveProjectAsset(proj.id, charRel), Buffer.from('png-stub'));
    await fs.writeFile(store.resolveProjectAsset(proj.id, refAudioRel), Buffer.from('wav-stub'));

    proj = await store.saveProject({
      ...proj,
      characters: proj.characters.map((c, i) =>
        i === 0 ? { ...c, referenceImagePath: charRel, voice: { ...c.voice, refAudioPath: refAudioRel } } : c,
      ),
    });

    const ep2 = await store.upsertEpisodeInProject(proj.id, {
      seasonNumber: 2,
      episodeNumber: 2,
      totalEpisodes: 8,
      episodeTitle: '宗门暗涌',
      episodeIdea: '第二集承接悬念，潜入内门禁地',
    });

    // Single-project guarantee: ID unchanged and project list still has 1 entry
    expect(ep2.id).toBe(proj.id);
    expect(ep2.series?.seasonNumber).toBe(2);
    expect(ep2.series?.episodeNumber).toBe(2);
    expect(ep2.seasons?.some((s) => s.seasonNumber === 1)).toBe(true);
    expect(ep2.seasons?.some((s) => s.seasonNumber === 2)).toBe(true);
    expect(ep2.characters[0].gender).toBe('male');
    expect(ep2.characters[0].referenceImagePath).toBe(charRel);

    const list = await store.listProjects();
    expect(list).toHaveLength(1);
    expect(list[0].seasonCount).toBe(2);
    expect(list[0].episodeCount).toBe(2);

    // Switching back to S1·E1 restores original shots and keeps S2 separate
    const s1 = ep2.seasons!.find((s) => s.seasonNumber === 1)!;
    const backToS1E1 = await store.selectEpisode(proj.id, s1.id, s1.episodes[0].id);
    expect(backToS1E1.shots.length).toBeGreaterThanOrEqual(5);
    expect(backToS1E1.scenes?.length).toBeGreaterThanOrEqual(1);
  });

  it('plans N season episodes cleanly without leaking Season 1 status into Season 2 and preserves takes during AI script editing', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-ai-edit-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    let project = await store.createProject({
      title: '《都市潜龙》',
      genre: 'revenge',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
    });

    project = store.addShotTake(project, project.shots[0].id, {
      id: 'take_keep_vid',
      createdAt: new Date().toISOString(),
      kind: 'video',
      mediaPath: 'shots/shot_01_vid.mp4',
      seed: 123,
      engineUsed: 'wan22_i2v_a14b_4step',
      promptSnapshot: 'prompt',
    });
    project = await store.saveProject(project);

    const settings = getDefaultSettings(workspace);
    settings.llm.mode = 'offline_template';
    const vram = new VramCoordinator();

    const plan = await planSeasonEpisodes(
      settings,
      project,
      { seasonNumber: 2, totalEpisodes: 5, premise: '第二季海外复仇线' },
      vram,
    );
    expect(plan.episodePlans).toHaveLength(5);
    expect(plan.episodePlans[0].episodeNumber).toBe(1);
    expect(plan.episodePlans[0].status).toBe('planned');
    expect(plan.episodePlans[4].episodeNumber).toBe(5);

    const edited = await aiEditProjectScript(settings, project, '加强开场压迫感', vram);
    expect(edited.project.shots[0].takes).toHaveLength(1);
    expect(edited.project.shots[0].activeTakeId).toBe('take_keep_vid');
  });

  it('deletes episodes and seasons in-place without deleting the drama project or global assets', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-del-series-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);

    const proj = await store.createProject({
      title: '《九霄问剑》',
      genre: 'xianxia',
      aspectRatio: '9:16',
      visualStyle: 'donghua_3d',
    });

    await store.upsertEpisodeInProject(proj.id, {
      seasonNumber: 1,
      episodeNumber: 2,
      episodeTitle: '灵脉觉醒',
    });
    await store.upsertEpisodeInProject(proj.id, {
      seasonNumber: 1,
      episodeNumber: 3,
      episodeTitle: '宗门大比',
    });

    // Delete Ep 2 -> removes Ep 2 inside project while keeping single project + E1 & E3
    const delEp2 = await store.deleteEpisodeFromSeries(proj.id, 1, 2);
    expect(delEp2.project?.id).toBe(proj.id);
    expect(delEp2.project?.seasons?.find((s) => s.seasonNumber === 1)?.episodes.some((e) => e.episodeNumber === 2)).toBe(false);
    expect((await store.listProjects())).toHaveLength(1);

    // Clear empty planned episodes in Season 1 while keeping drafted E1
    const clearSeason = await store.deleteSeasonFromSeries(proj.id, 1, false);
    expect(clearSeason.project?.id).toBe(proj.id);
    expect(clearSeason.project?.characters.length).toBe(proj.characters.length);

    // Delete entire Season 2 when Season 1 also exists
    await store.upsertEpisodeInProject(proj.id, {
      seasonNumber: 2,
      episodeNumber: 1,
      episodeTitle: '新季序幕',
    });
    const delSeason2 = await store.deleteSeasonFromSeries(proj.id, 2, true);
    expect(delSeason2.deletedCount).toBeGreaterThanOrEqual(1);
    expect(delSeason2.project?.id).toBe(proj.id);
    expect(delSeason2.project?.seasons?.some((s) => s.seasonNumber === 2)).toBe(false);

    // Deleting the last remaining season keeps a clean S1·E1 & preserves global cast/locations
    const delLastSeason = await store.deleteSeasonFromSeries(proj.id, 1, true);
    expect(delLastSeason.project?.id).toBe(proj.id);
    expect(delLastSeason.project?.seasons).toHaveLength(1);
    expect(delLastSeason.project?.characters).toHaveLength(proj.characters.length);
  });

  it('covers all 5 age groups x both genders in QWEN3_TTS_SPEAKERS and generates multi-age AI characters + audition lines', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-multiage-char-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    const project = await store.createProject({
      title: '《青云宗秘史》',
      genre: 'xianxia',
      aspectRatio: '9:16',
      visualStyle: 'donghua_3d',
    });

    const ages = Object.keys(CHARACTER_AGE_GROUPS) as Array<keyof typeof CHARACTER_AGE_GROUPS>;
    for (const ag of ages) {
      expect(QWEN3_TTS_SPEAKERS.some((s) => s.ageGroup === ag && s.gender === 'male')).toBe(true);
      expect(QWEN3_TTS_SPEAKERS.some((s) => s.ageGroup === ag && s.gender === 'female')).toBe(true);
    }

    const settings = getDefaultSettings(workspace);
    settings.llm.mode = 'offline_template';
    const vram = new VramCoordinator();

    const childGen = await generateCharacterProfile(
      settings,
      project,
      { brief: '8岁古灵精怪小道童', gender: 'auto', ageGroup: 'auto', generatePortrait: false },
      vram,
    );
    expect(childGen.character.ageGroup).toBe('child');
    expect(childGen.character.gender).toBe('male');
    expect(childGen.character.voice.speakerId).toBe('cn_child_boy');
    expect(childGen.character.voice.previewText).toBeTruthy();

    const elderGen = await generateCharacterProfile(
      settings,
      childGen.project,
      { brief: '70岁白发仙宗老太后', gender: 'auto', ageGroup: 'auto', generatePortrait: false },
      vram,
    );
    expect(inferCharacterAgeGroup(elderGen.character)).toBe('elder');
    expect(elderGen.character.gender).toBe('female');
    expect(elderGen.character.voice.speakerId).toBe('cn_elder_female');
    expect(resolveCharacterLockedVoice(elderGen.character).speakerId).toBe('cn_elder_female');

    const lineRes = await generateCharacterPreviewLine(
      settings,
      elderGen.project,
      elderGen.character,
      vram,
      2,
    );
    expect(lineRes.previewText.length).toBeGreaterThan(8);
    expect(buildDefaultVoicePreviewLine(childGen.character, project, 1)).not.toBe(
      buildDefaultVoicePreviewLine(childGen.character, project, 0),
    );
  });
});
