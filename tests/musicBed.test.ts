import { describe, expect, it } from 'vitest';
import {
  buildMusicBedCues,
  inferMusicFlagFromGenerationPrompt,
  inferShotMusicMode,
} from '../src/shared/musicBed';
import type { EpisodeMusicPlan, ShotItem } from '../src/shared/types';

const spans = [
  { shotId: 's04', startSec: 0, durationSec: 4 },
  { shotId: 's05', startSec: 3.82, durationSec: 5.167 },
  { shotId: 's06', startSec: 8.787, durationSec: 5.167 },
  { shotId: 's07', startSec: 13.754, durationSec: 4 },
];

const track = (id = 'track-a') => ({
  trackId: id,
  file: `${id}.mp3`,
  absPath: `D:/music/${id}.mp3`,
});

function plan(overrides: Partial<EpisodeMusicPlan> = {}): EpisodeMusicPlan {
  return {
    enabled: true,
    moodId: 'sect_oppression',
    mode: 'fixed',
    volume: 0.8,
    ducking: 'off',
    musicFreeH3Bed: true,
    allowOverNativeMusic: false,
    autoByBeat: false,
    segments: [
      {
        id: 'sect',
        moodId: 'sect_oppression',
        trackId: 'dark',
        startShotId: 's04',
        endShotId: 's06',
        sourceInSec: 24,
        volume: 0.8,
        fadeInSec: 2.5,
        fadeOutSec: 3,
        crossfadeSec: 2.5,
      },
    ],
    shotPolicies: {
      s04: { keepNativeMusic: true, externalBed: false },
      s05: { keepNativeMusic: false, externalBed: true },
      s06: { keepNativeMusic: false, externalBed: true },
      s07: { keepNativeMusic: false, externalBed: false },
    },
    ...overrides,
  } as unknown as EpisodeMusicPlan;
}

describe('buildMusicBedCues', () => {
  it('合并同一情绪段内连续的外部音乐镜头，并保留验证过的入点', () => {
    const result = buildMusicBedCues(plan(), spans, () => track(), 18);

    expect(result.cues).toHaveLength(1);
    expect(result.cues[0]).toMatchObject({
      startSec: expect.closeTo(3.91, 2),
      endSec: expect.closeTo(13.854, 2),
      sourceInSec: 24,
      volume: 0.8,
    });
  });

  it('被保留原生音乐或待确认镜头隔开时不硬铺音乐', () => {
    const separatedSpans = [
      spans[0],
      spans[1],
      { shotId: 's06', startSec: 20, durationSec: 5.167 },
    ];
    const result = buildMusicBedCues(plan(), separatedSpans, () => track(), 26);

    expect(result.cues).toHaveLength(2);
    expect(result.cues[0].endSec).toBeLessThan(10);
    expect(result.cues[1].startSec).toBeGreaterThan(19);
    expect(result.cues[0].fadeOutSec).toBeCloseTo(0.8, 2);
    expect(result.cues[1].fadeInSec).toBeCloseTo(0.8, 2);
    // 同一情绪段被原生声镜头拆开后，后一段从源曲对应时间继续，而不是重复前奏。
    expect(result.cues[1].sourceInSec).toBeGreaterThan(result.cues[0].sourceInSec);
    expect(result.warnings.join('\n')).toContain('s04');
  });

  it('源曲短于情绪段时间线时将源入点按曲目时长取模', () => {
    const result = buildMusicBedCues(
      plan({
        segments: [
          {
            id: 'loop',
            mode: 'fixed',
            moodId: 'awakening_awe',
            fixedTrackId: 'short-track',
            startShotId: 's04',
            endShotId: 's07',
            sourceInSec: 24,
            fadeInSec: 1,
            fadeOutSec: 1,
          },
        ],
        shotPolicies: {
          s04: { externalBed: true },
          s05: { externalBed: true },
          s06: { externalBed: true },
          s07: { externalBed: true },
        },
      }),
      spans,
      () => ({ ...track('short-track'), durationSec: 3 }),
      18,
    );

    expect(result.cues).toHaveLength(1);
    expect(result.cues[0].sourceInSec).toBeLessThan(3);
    expect(result.cues[0].endSec - result.cues[0].startSec).toBeGreaterThan(10);
  });

  it('相邻情绪段在同一剪辑边界生成重叠交叉淡化', () => {
    const crossPlan = plan({
      segments: [
        {
          id: 'a',
          mode: 'fixed',
          moodId: 'fate_mystery',
          fixedTrackId: 'foreboding',
          startShotId: 's04',
          endShotId: 's05',
          fadeInSec: 1,
          fadeOutSec: 2,
          crossfadeSec: 2,
        },
        {
          id: 'b',
          mode: 'fixed',
          moodId: 'sect_oppression',
          fixedTrackId: 'dark',
          startShotId: 's06',
          endShotId: 's06',
          sourceInSec: 24,
          fadeInSec: 2,
          fadeOutSec: 2,
          crossfadeSec: 2,
        },
      ],
      shotPolicies: {
        s04: { externalBed: true },
        s05: { externalBed: true },
        s06: { externalBed: true },
      },
    });

    const result = buildMusicBedCues(crossPlan, spans.slice(0, 3), (segment) =>
      track(segment.fixedTrackId ?? segment.moodId),
    );

    expect(result.cues).toHaveLength(2);
    const transitionMidpoint =
      (spans[1].startSec + spans[1].durationSec + spans[2].startSec) / 2;
    expect(result.cues[0].endSec).toBeCloseTo(transitionMidpoint, 2);
    expect(result.cues[1].endSec).toBeCloseTo(spans[2].startSec + spans[2].durationSec, 2);
    expect(result.cues[1].startSec).toBeLessThan(transitionMidpoint);
    expect(result.cues[1].fadeInSec).toBeGreaterThan(1);
  });

  it('pending 策略不阻止新 H3 Take 的无 BGM 音频标记自动接入音乐床', () => {
    const result = buildMusicBedCues(
      plan(),
      spans,
      () => track(),
      18,
      (shotId) => (shotId === 's04' ? true : undefined),
    );

    expect(result.cues).toHaveLength(1);
    expect(result.cues[0].startSec).toBeCloseTo(spans[0].startSec, 2);
    expect(result.cues[0].endSec).toBeCloseTo(13.854, 2);
  });

  it('手动保留原生音乐优先于新 Take 的自动音频标记', () => {
    const manualPlan = plan({
      shotPolicies: {
        s04: { keepNativeMusic: true, manual: true },
        s05: { externalBed: true, manual: true },
        s06: { externalBed: true, manual: true },
      },
    });
    const result = buildMusicBedCues(
      manualPlan,
      spans,
      () => track(),
      18,
      () => true,
    );

    expect(result.cues).toHaveLength(1);
    expect(result.cues[0].startSec).toBeGreaterThan(3.5);
  });

  it('关闭音乐计划时不生成任何 cue', () => {
    const result = buildMusicBedCues(plan({ enabled: false }), spans, () => track(), 18);
    expect(result.cues).toEqual([]);
  });

  it('从 H3 元数据提示词识别明确的无内置配乐标记', () => {
    expect(
      inferMusicFlagFromGenerationPrompt(
        'overall_soundscape: rain and sword impacts\nnon_diegetic_music: N/A\n不生成非剧情音乐。',
      ),
    ).toBe(false);
    expect(inferMusicFlagFromGenerationPrompt('雨声、动作声和环境声')).toBeUndefined();
  });

  it('关键帧、动态分镜、无原生音轨视频默认视为可铺外部音乐床', () => {
    const makeShot = (take?: Partial<ShotItem['takes'][number]>): ShotItem =>
      ({
        id: 'e2-s01',
        index: 1,
        title: 'test',
        durationSec: 5,
        activeTakeId: take ? 't1' : undefined,
        takes: take
          ? [
              {
                id: 't1',
                createdAt: '2026-12-19T00:00:00Z',
                kind: 'keyframe',
                mediaPath: 'shots/e2-s01.png',
                seed: 1,
                engineUsed: 'qwen',
                promptSnapshot: '',
                ...take,
              },
            ]
          : [],
      }) as ShotItem;

    expect(inferShotMusicMode(makeShot({ kind: 'keyframe', mediaPath: 'shots/e2-s01.png' }))).toBe(
      'external_bed',
    );
    expect(inferShotMusicMode(makeShot({ kind: 'animatic', mediaPath: 'shots/e2-s01.png' }))).toBe(
      'external_bed',
    );
    expect(inferShotMusicMode(makeShot())).toBe('external_bed');
    expect(
      inferShotMusicMode(makeShot({ kind: 'video', mediaPath: 'shots/e2-s01.mp4', nativeAudio: false })),
    ).toBe('external_bed');
    expect(
      inferShotMusicMode(
        makeShot({
          kind: 'video',
          mediaPath: 'shots/e2-s01.mp4',
          nativeAudio: true,
          h3Generation: { audioFlags: { music: false } } as never,
        }),
      ),
    ).toBe('external_bed');
    expect(
      inferShotMusicMode(
        makeShot({
          kind: 'video',
          mediaPath: 'shots/e2-s01.mp4',
          nativeAudio: true,
          h3Generation: { audioFlags: { music: true } } as never,
        }),
      ),
    ).toBe('native_music');
    // 旧 H3 原生母带（缺少 audioFlags.music）必须保留不确定态以防双层 BGM
    expect(
      inferShotMusicMode(makeShot({ kind: 'video', mediaPath: 'shots/s13.mp4', nativeAudio: true })),
    ).toBeUndefined();
  });

  it('第二集关键帧分镜（shotPolicies 为空）能生成全部 6 个氛围段且无阻断警告', () => {
    const ep2Shots: ShotItem[] = Array.from({ length: 20 }, (_, i) => {
      const id = `e2-s${String(i + 1).padStart(2, '0')}`;
      return {
        id,
        index: i + 1,
        title: id,
        durationSec: 5,
        activeTakeId: `t-${id}`,
        takes: [
          {
            id: `t-${id}`,
            createdAt: '2026-12-19T00:00:00Z',
            kind: 'keyframe',
            mediaPath: `shots/${id}.png`,
            seed: i,
            engineUsed: 'qwen',
            promptSnapshot: '',
          },
        ],
      } as ShotItem;
    });
    const ep2Spans = ep2Shots.map((shot, i) => ({
      shotId: shot.id,
      startSec: i * 5,
      durationSec: 5,
    }));
    const ep2Plan = plan({
      shotPolicies: {},
      allowOverNativeMusic: false,
      segments: [
        { id: 'ep02-gate-fate', moodId: 'fate_mystery', mode: 'fixed', fixedTrackId: 'foreboding-fate', startShotId: 'e2-s01', endShotId: 'e2-s01', fadeInSec: 2, fadeOutSec: 2.5, crossfadeSec: 2.5, enabled: true },
        { id: 'ep02-spirit-banter', moodId: 'daily_light', mode: 'fixed', fixedTrackId: 'ai-mood-daily_light', startShotId: 'e2-s02', endShotId: 'e2-s07', fadeInSec: 2.5, fadeOutSec: 3, crossfadeSec: 3, enabled: true },
        { id: 'ep02-sword-trial', moodId: 'battle_action', mode: 'fixed', fixedTrackId: 'ai-mood-battle_action', startShotId: 'e2-s08', endShotId: 'e2-s14', fadeInSec: 2, fadeOutSec: 3, crossfadeSec: 2.5, enabled: true },
        { id: 'ep02-heart-bond', moodId: 'calm_emotion', mode: 'random', startShotId: 'e2-s15', endShotId: 'e2-s17', fadeInSec: 3, fadeOutSec: 3.5, crossfadeSec: 3.5, enabled: true },
        { id: 'ep02-reforge-awakening', moodId: 'awakening_awe', mode: 'fixed', fixedTrackId: 'ai-mood-awakening_awe', startShotId: 'e2-s18', endShotId: 'e2-s19', fadeInSec: 3, fadeOutSec: 3.5, crossfadeSec: 3, enabled: true },
        { id: 'ep02-dark-pursuit', moodId: 'sect_oppression', mode: 'fixed', fixedTrackId: 'dark-times-sect', startShotId: 'e2-s20', endShotId: 'e2-s20', sourceInSec: 24, fadeInSec: 2, fadeOutSec: 4, crossfadeSec: 3, enabled: true },
      ],
    });
    const result = buildMusicBedCues(
      ep2Plan,
      ep2Spans,
      (segment) => track(segment.fixedTrackId ?? segment.moodId),
      100,
      (shotId) => {
        const mode = inferShotMusicMode(ep2Shots.find((s) => s.id === shotId));
        return mode === 'external_bed' ? true : mode === 'native_music' ? false : undefined;
      },
    );

    expect(result.cues.map((c) => c.segmentId)).toEqual([
      'ep02-gate-fate',
      'ep02-spirit-banter',
      'ep02-sword-trial',
      'ep02-heart-bond',
      'ep02-reforge-awakening',
      'ep02-dark-pursuit',
    ]);
    expect(result.cues.map((c) => c.trackId)).toEqual([
      'foreboding-fate',
      'ai-mood-daily_light',
      'ai-mood-battle_action',
      'calm_emotion',
      'ai-mood-awakening_awe',
      'dark-times-sect',
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('手动保留原生音乐策略仍然优先排除关键帧镜头', () => {
    const manualPlan = plan({
      segments: [
        {
          id: 'single',
          mode: 'fixed',
          moodId: 'fate_mystery',
          fixedTrackId: 't1',
          startShotId: 's04',
          endShotId: 's04',
          enabled: true,
        },
      ],
      shotPolicies: {
        s04: { keepNativeMusic: true, manual: true },
      },
    });
    const result = buildMusicBedCues(manualPlan, spans.slice(0, 1), () => track('t1'), 10, () => true);
    expect(result.cues).toEqual([]);
  });
});
