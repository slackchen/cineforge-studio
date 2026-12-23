import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectStore } from '../src/main/services/projectStore';
import {
  addSceneToActiveEpisode,
  removeGlobalLocation,
  toggleEpisodeLocation,
} from '../src/shared/projectHierarchy';

const tmpDirs: string[] = [];

async function makeTempStore(): Promise<ProjectStore> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-store-test-'));
  tmpDirs.push(dir);
  return new ProjectStore(dir);
}

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('ProjectStore', () => {
  it('creates, lists, duplicates, switches takes, and deletes projects atomically', async () => {
    const store = await makeTempStore();
    const created = await store.createProject({
      title: '测试竖屏短剧',
      genre: 'revenge',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
      idea: '当众退婚后亮出身份',
    });

    expect(created.title).toBe('测试竖屏短剧');
    expect(created.shots.length).toBeGreaterThanOrEqual(5);
    expect(created.characters.length).toBeGreaterThanOrEqual(2);

    const list = await store.listProjects();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(created.id);

    const firstShot = created.shots[0];
    let updated = store.addShotTake(created, firstShot.id, {
      id: 'take_1',
      createdAt: new Date().toISOString(),
      kind: 'animatic',
      mediaPath: 'shots/s1_v1.png',
      seed: 123,
      engineUsed: 'animatic',
      promptSnapshot: 'v1',
    });
    updated = store.addShotTake(updated, firstShot.id, {
      id: 'take_2',
      createdAt: new Date().toISOString(),
      kind: 'keyframe',
      mediaPath: 'shots/s1_v2.png',
      seed: 456,
      engineUsed: 'comfy',
      promptSnapshot: 'v2',
    });
    expect(updated.shots[0].activeTakeId).toBe('take_2');

    updated = store.setActiveTake(updated, firstShot.id, 'take_1');
    expect(updated.shots[0].activeTakeId).toBe('take_1');

    const saved = await store.saveProject(updated);
    const reloaded = await store.getProject(saved.id);
    expect(reloaded.shots[0].takes).toHaveLength(2);
    expect(reloaded.shots[0].activeTakeId).toBe('take_1');

    const dup = await store.duplicateProject(saved.id);
    expect(dup.id).not.toBe(saved.id);
    expect((await store.listProjects()).length).toBe(2);

    await store.deleteProject(dup.id);
    expect((await store.listProjects()).length).toBe(1);
  });

  it('rejects path traversal on asset resolution', async () => {
    const store = await makeTempStore();
    const created = await store.createProject({
      genre: 'suspense',
      aspectRatio: '9:16',
      visualStyle: 'cyber_noir',
    });
    expect(() => store.resolveProjectAsset(created.id, '../../secret.txt')).toThrow();
    expect(() => store.getProjectDir('../bad')).toThrow();
  });

  it('persists Season/Episode/Scene hierarchy, per-episode locationIds, global deletion cleanup, and legacy series merge', async () => {
    const store = await makeTempStore();
    const base = await store.createProject({
      title: '《星辰商战》',
      genre: 'revenge',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
    });

    // Global assets shared across S1E1 and S1E2, while each episode owns its scenes, shots, and locationIds
    const locId0 = base.locations[0].id;
    let p = toggleEpisodeLocation(base, locId0, true);
    const addedScene = addSceneToActiveEpisode(p, { title: '地下车库对峙', locationId: locId0 });
    p = await store.saveProject(addedScene.project);
    expect(p.scenes?.some((sc) => sc.title === '地下车库对峙')).toBe(true);
    expect(p.seasons?.[0].episodes[0].locationIds).toContain(locId0);

    // Upsert S1E2 inside same project & customize
    p = await store.upsertEpisodeInProject(p.id, {
      seasonNumber: 1,
      episodeNumber: 2,
      episodeTitle: '天台反转',
    });
    expect(p.id).toBe(base.id);
    expect(p.series?.episodeNumber).toBe(2);

    // Deleting a global location cleans it across ALL episodes' locationIds, scenes, and shots
    p = await store.saveProject(removeGlobalLocation(p, locId0));
    for (const s of p.seasons!) {
      for (const ep of s.episodes) {
        expect(ep.locationIds).not.toContain(locId0);
        expect(ep.scenes.some((sc) => sc.locationId === locId0)).toBe(false);
        expect(ep.shots.some((sh) => sh.locationId === locId0)).toBe(false);
      }
    }

    // Duplicating a project assigns a fresh seriesId so clones don't collide with legacy siblings
    const dup = await store.duplicateProject(p.id);
    expect(dup.series?.seriesId).not.toBe(p.series?.seriesId);
    await store.deleteProject(dup.id);

    // Legacy migration + merge test: craft two legacy single-episode folders sharing one seriesId
    const sib1Id = 'drama_legacy_ep1';
    const sib2Id = 'drama_legacy_ep2';
    const legacySeriesId = 'series_legacy_test';
    await store.ensureProjectDirs(sib1Id);
    await store.ensureProjectDirs(sib2Id);

    const shot1Img = 'shots/s1_kf.png';
    const shot2Img = 'shots/s2_kf.png';
    const shot2Wav = 'audio/s2_line.wav';
    await fs.writeFile(store.resolveProjectAsset(sib1Id, shot1Img), Buffer.from('png1'));
    await fs.writeFile(store.resolveProjectAsset(sib2Id, shot2Img), Buffer.from('png2'));
    await fs.writeFile(store.resolveProjectAsset(sib2Id, shot2Wav), Buffer.from('wav2'));

    const legacyBase1 = {
      ...base,
      id: sib1Id,
      title: '《旧版剧集》',
      seasons: undefined,
      activeSeasonId: undefined,
      activeEpisodeId: undefined,
      scenes: undefined,
      shots: [
        {
          ...base.shots[0],
          sceneId: undefined,
          takes: [
            {
              id: 't1',
              createdAt: new Date().toISOString(),
              kind: 'keyframe',
              mediaPath: shot1Img,
              seed: 1,
              engineUsed: 'flux2',
              promptSnapshot: 'p1',
            },
          ],
          activeTakeId: 't1',
        },
      ],
      series: {
        seriesId: legacySeriesId,
        seriesTitle: '《旧版剧集》',
        seasonNumber: 1,
        episodeNumber: 1,
        totalEpisodes: 2,
        episodePlans: [
          { episodeNumber: 1, title: '第一集', hookSummary: 'h1', cliffhanger: 'c1', status: 'produced', projectId: sib1Id },
          { episodeNumber: 2, title: '第二集', hookSummary: 'h2', cliffhanger: 'c2', status: 'produced', projectId: sib2Id },
        ],
      },
    };
    const legacyBase2 = {
      ...legacyBase1,
      id: sib2Id,
      title: '《旧版剧集》 · S1E2 第二集',
      shots: [
        {
          ...base.shots[0],
          id: 'shot_ep2_1',
          sceneId: undefined,
          dialogueLines: [
            {
              id: 'dl2',
              speakerId: base.characters[0].id,
              speakerName: base.characters[0].name,
              text: '第二集对白',
              emotion: 'neutral',
              audioPath: shot2Wav,
              audioDurationSec: 1.5,
            },
          ],
          takes: [
            {
              id: 't2',
              createdAt: new Date().toISOString(),
              kind: 'keyframe',
              mediaPath: shot2Img,
              seed: 2,
              engineUsed: 'flux2',
              promptSnapshot: 'p2',
            },
          ],
          activeTakeId: 't2',
        },
      ],
      series: {
        ...legacyBase1.series,
        episodeNumber: 2,
      },
    };

    await fs.writeFile(path.join(store.getProjectDir(sib1Id), 'project.json'), JSON.stringify(legacyBase1), 'utf-8');
    await fs.writeFile(path.join(store.getProjectDir(sib2Id), 'project.json'), JSON.stringify(legacyBase2), 'utf-8');

    const loadedLegacy1 = await store.getProject(sib1Id);
    expect(loadedLegacy1.seasons).toHaveLength(1);
    expect(loadedLegacy1.scenes?.length).toBeGreaterThanOrEqual(1);

    const merged = await store.mergeLegacySeriesProjects(sib1Id);
    expect(merged.mergedCount).toBe(1);
    expect(merged.project.id).toBe(sib1Id);
    expect(merged.project.seasons?.[0].episodes).toHaveLength(2);

    const ep2Merged = merged.project.seasons![0].episodes.find((e) => e.episodeNumber === 2)!;
    expect(ep2Merged.shots).toHaveLength(1);
    await expect(fs.stat(store.resolveProjectAsset(sib1Id, ep2Merged.shots[0].takes[0].mediaPath))).resolves.toBeTruthy();
    await expect(fs.stat(store.resolveProjectAsset(sib1Id, ep2Merged.shots[0].dialogueLines![0].audioPath!))).resolves.toBeTruthy();
    await expect(fs.stat(store.getProjectDir(sib2Id))).rejects.toThrow();
  });

  it('resets pre-native tts voiceSource when adding an H3 native video take in h3_native mode only', async () => {
    const store = await makeTempStore();
    const created = await store.createProject({
      title: '原生音轨重置测试',
      genre: 'xianxia',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
    });
    const targetShot = created.shots[0];
    const baseLines = [
      {
        id: 'line_tts',
        speakerId: created.characters[0].id,
        speakerName: created.characters[0].name,
        text: '旧 TTS 台词',
        emotion: 'neutral' as const,
        voiceSource: 'tts' as const,
        audioPath: 'audio/old-tts.wav',
        audioDurationSec: 1.5,
      },
      {
        id: 'line_upload',
        speakerId: created.characters[0].id,
        speakerName: created.characters[0].name,
        text: '手工上传台词',
        emotion: 'neutral' as const,
        voiceSource: 'upload' as const,
        audioPath: 'audio/manual-upload.wav',
        audioDurationSec: 1.8,
      },
    ];
    const seeded = {
      ...created,
      editConfig: { ...created.editConfig, audioMode: 'h3_native' as const },
      shots: created.shots.map((shot) =>
        shot.id === targetShot.id ? { ...shot, dialogueLines: baseLines } : shot,
      ),
    };

    const afterNative = store.addShotTake(seeded, targetShot.id, {
      id: 'take_h3',
      createdAt: new Date().toISOString(),
      kind: 'video',
      mediaPath: 'shots/s1_h3.mp4',
      seed: 1,
      engineUsed: 'minimax_h3_fl2va',
      promptSnapshot: 'native take',
      nativeAudio: true,
    });
    const updatedShot = afterNative.shots.find((shot) => shot.id === targetShot.id)!;
    expect(updatedShot.dialogueLines?.[0].voiceSource).toBe('h3_native');
    expect(updatedShot.dialogueLines?.[0].audioPath).toBe('audio/old-tts.wav');
    expect(updatedShot.dialogueLines?.[1].voiceSource).toBe('upload');
    expect(updatedShot.dialogueLines?.[1].audioPath).toBe('audio/manual-upload.wav');

    const postMixSeeded = {
      ...seeded,
      editConfig: { ...seeded.editConfig, audioMode: 'post_mix' as const },
    };
    const afterPostMix = store.addShotTake(postMixSeeded, targetShot.id, {
      id: 'take_h3_post_mix',
      createdAt: new Date().toISOString(),
      kind: 'video',
      mediaPath: 'shots/s1_h3_post_mix.mp4',
      seed: 2,
      engineUsed: 'minimax_h3_fl2va',
      promptSnapshot: 'native take in post_mix',
      nativeAudio: true,
    });
    const postMixShot = afterPostMix.shots.find((shot) => shot.id === targetShot.id)!;
    expect(postMixShot.dialogueLines?.[0].voiceSource).toBe('tts');
  });
});
