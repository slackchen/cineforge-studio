import { describe, expect, it } from 'vitest';
import {
  collectShotKeyframeGallery,
  orderKeyframeTakeCandidates,
  planSubShotKeyframeReferences,
  promoteKeyframeTake,
} from '../src/shared/shotTakes';
import type { ShotItem } from '../src/shared/types';

function makeShotWithVideo(): ShotItem {
  return {
    id: 's05',
    index: 5,
    beat: 'escalation',
    title: '对峙',
    durationSec: 10.5,
    shotSize: 'MS',
    cameraMove: 'push_in',
    transitionIn: 'cut',
    characterIds: ['yunjue', 'yunli'],
    visualDescriptionZh: '云绝与云璃对峙',
    visualPromptEn: 'two characters facing each other',
    negativePromptEn: 'blurry',
    endFramePath: 'shots/s05-end.png',
    subShots: [
      { id: 'sub1', startSec: 0, shotSize: 'WS', visualPromptEn: 'wide establishing' },
      {
        id: 'sub2',
        startSec: 3.2,
        shotSize: 'MCU',
        visualPromptEn: 'close up yunli',
        keyframePath: 'shots/s05-sub2.png',
      },
      {
        id: 'sub3',
        startSec: 6.5,
        shotSize: 'CU',
        visualPromptEn: 'close up yunjue',
        keyframePath: 'shots/s05-sub3.png',
      },
    ],
    takes: [
      {
        id: 'kf_old',
        createdAt: '2026-12-20T00:00:00Z',
        kind: 'keyframe',
        mediaPath: 'shots/s05_kf_old.png',
        seed: 1,
        engineUsed: 'qwen21',
        promptSnapshot: 'old kf',
        archived: true,
      },
      {
        id: 'kf_new',
        createdAt: '2026-12-21T00:00:00Z',
        kind: 'keyframe',
        mediaPath: 'shots/s05_kf_new.png',
        seed: 2,
        engineUsed: 'qwen21',
        promptSnapshot: 'new kf',
      },
      {
        id: 'vid_active',
        createdAt: '2026-12-21T01:00:00Z',
        kind: 'video',
        mediaPath: 'shots/s05_h3.mp4',
        seed: 3,
        engineUsed: 'minimax_h3_fl2va',
        promptSnapshot: 'video',
        nativeAudio: true,
      },
    ],
    activeTakeId: 'vid_active',
    status: 'ready',
  };
}

describe('collectShotKeyframeGallery', () => {
  it('returns primary, sub-shot, end-frame, and history keyframes even when activeTake is video', () => {
    const shot = makeShotWithVideo();
    const gallery = collectShotKeyframeGallery(shot);

    expect(gallery.map((item) => ({ role: item.role, mediaPath: item.mediaPath }))).toEqual([
      { role: 'primary', mediaPath: 'shots/s05_kf_new.png' },
      { role: 'subshot', mediaPath: 'shots/s05-sub2.png' },
      { role: 'subshot', mediaPath: 'shots/s05-sub3.png' },
      { role: 'end_frame', mediaPath: 'shots/s05-end.png' },
      { role: 'history_keyframe', mediaPath: 'shots/s05_kf_old.png' },
    ]);
    expect(gallery[0].label).toBe('首帧 · [Shot 1]');
    expect(gallery[1].label).toBe('[Shot 2] @3.2s');
    expect(gallery[2].label).toBe('[Shot 3] @6.5s');
    expect(gallery[3].label).toBe('尾帧锚点');
    expect(gallery[4].label).toBe('历史首帧 v1');
  });
});

describe('promoteKeyframeTake', () => {
  it('promotes a historical keyframe to default start frame without changing activeTakeId', () => {
    const shot = makeShotWithVideo();
    const promoted = promoteKeyframeTake(shot, 'kf_old');

    expect(promoted.activeTakeId).toBe('vid_active');
    expect(orderKeyframeTakeCandidates(promoted)[0].id).toBe('kf_old');
    expect(promoted.takes.find((t) => t.id === 'kf_old')?.archived).toBe(false);
  });

  it('ignores non-keyframe or missing take IDs', () => {
    const shot = makeShotWithVideo();
    expect(promoteKeyframeTake(shot, 'vid_active')).toBe(shot);
    expect(promoteKeyframeTake(shot, 'missing')).toBe(shot);
  });
});

describe('planSubShotKeyframeReferences', () => {
  const characters = [
    { id: 'yunjue', name: '云绝' },
    { id: 'luli', name: '陆离' },
  ];
  const shotLines = [
    { id: 's03-l1', speakerId: 'luli', speakerName: '陆离', text: '死人的东西', emotion: 'neutral' as const },
    { id: 's03-l2', speakerId: 'luli', speakerName: '陆离', text: '不配握在手里', emotion: 'neutral' as const },
  ];

  it('isolates ECU macro detail inserts from character portraits, costume sheets, and wide plates', () => {
    const plan = planSubShotKeyframeReferences({
      shot: { characterIds: ['yunjue', 'luli'] },
      subShot: {
        shotSize: 'ECU',
        speakerIds: [],
        dialogueLineIds: [],
        visualPromptEn:
          'Extreme close-up macro on wet bluestone slab: one dark leather boot presses on one bruised hand in grey linen sleeve beside a broken iron sword.',
      },
      characters,
      shotLines,
    });

    expect(plan).toEqual({
      isDetailInsert: true,
      characterIds: [],
      includeCostumeSheets: false,
      includeLocationPlate: false,
      includeSpatialAxisNote: false,
    });
  });

  it('keeps only the active speaker for single-character MCU/CU reverse shots', () => {
    const mcuPlan = planSubShotKeyframeReferences({
      shot: { characterIds: ['yunjue', 'luli'] },
      subShot: {
        shotSize: 'MCU',
        speakerIds: ['luli'],
        dialogueLineIds: ['s03-l2'],
        visualPromptEn: 'Low-angle medium close-up looking up at the rival dangling the token.',
      },
      characters,
      shotLines,
    });
    expect(mcuPlan.isDetailInsert).toBe(false);
    expect(mcuPlan.characterIds).toEqual(['luli']);
    expect(mcuPlan.includeCostumeSheets).toBe(true);
    expect(mcuPlan.includeLocationPlate).toBe(true);

    const cuPlan = planSubShotKeyframeReferences({
      shot: { characterIds: ['yunjue', 'luli'] },
      subShot: {
        shotSize: 'CU',
        speakerIds: ['luli'],
        dialogueLineIds: ['s03-l2'],
        visualPromptEn: 'Close-up on the rival face with cold eyes.',
      },
      characters,
      shotLines,
    });
    expect(cuPlan.characterIds).toEqual(['luli']);
    expect(cuPlan.includeCostumeSheets).toBe(false);
  });

  it('keeps both characters and costume sheets for explicit two-shot MS frames', () => {
    const plan = planSubShotKeyframeReferences({
      shot: { characterIds: ['yunjue', 'luli'] },
      subShot: {
        shotSize: 'MS',
        speakerIds: ['luli'],
        dialogueLineIds: ['s03-l1'],
        visualPromptEn: 'Slightly handheld low-angle two-shot in heavy rain.',
      },
      characters,
      shotLines,
    });

    expect(plan.isDetailInsert).toBe(false);
    expect(plan.characterIds).toEqual(['luli', 'yunjue']);
    expect(plan.includeCostumeSheets).toBe(true);
    expect(plan.includeLocationPlate).toBe(true);
    expect(plan.includeSpatialAxisNote).toBe(true);
  });
});
