import { describe, expect, it } from 'vitest';
import { buildFcpxml } from '../src/main/services/fcpxmlExporter';
import { buildAss, buildSrt, wrapSubtitleText } from '../src/main/services/subtitleBuilder';
import { GENRE_TEMPLATES } from '../src/shared/presets';
import type { DramaProject } from '../src/shared/types';

describe('SubtitleBuilder & FcpxmlExporter', () => {
  it('wraps Chinese lines cleanly and builds 9:16 safe-zone ASS + SRT', () => {
    const lines = wrapSubtitleText('从现在起，周氏集团的百亿项目全部撤资！', 12);
    expect(lines.length).toBeGreaterThanOrEqual(2);

    const cues = [
      {
        index: 1,
        startSec: 0.1,
        endSec: 2.8,
        speaker: '林默',
        text: '从现在起，周氏集团的百亿项目全部撤资！',
      },
    ];

    const srt = buildSrt(cues, '9:16');
    expect(srt).toContain('00:00:00,100 --> 00:00:02,800');

    const ass916 = buildAss(cues, '9:16', 'viral_bold');
    expect(ass916).toContain('PlayResX: 1080');
    expect(ass916).toContain('PlayResY: 1920');
    expect(ass916).toContain(',390,1'); // safe bottom margin for Douyin/Reels

    const ass169 = buildAss(cues, '16:9', 'cinema_clean');
    expect(ass169).toContain('PlayResX: 1920');
    expect(ass169).toContain(',85,1');
  });

  it('builds valid FCPXML v1.10 with rational frame durations and XML escaping', () => {
    const bp = GENRE_TEMPLATES[0].buildBlueprint('测试&剧<1>', '创意', 30);
    const project: DramaProject = {
      id: 'p1',
      title: '测试&剧<1>',
      logline: '',
      genre: 'revenge',
      aspectRatio: '16:9',
      visualStyle: 'cinematic_realism',
      targetDurationSec: 30,
      createdAt: '',
      updatedAt: '',
      scriptSummary: '',
      characters: bp.characters,
      locations: bp.locations,
      shots: bp.shots,
      editConfig: {
        colorGrade: 'obsidian_gold',
        subtitleStyle: 'cinema_clean',
        useProceduralBgm: false,
        bgmVolume: 0.25,
        bgmAutoDucking: true,
        fps: 24,
        letterbox239: true,
      },
    };

    const xml = buildFcpxml(project, [
      {
        id: 'shot_01',
        name: '开场 <Hook>',
        absMediaPath: 'E:\\tmp\\shot_01.png',
        startSec: 0,
        durationSec: 3,
        absAudioPath: 'E:\\tmp\\vo_01.wav',
      },
    ]);

    expect(xml).toContain('<fcpxml version="1.10">');
    expect(xml).toContain('width="1920" height="1080"');
    expect(xml).toContain('测试&amp;剧&lt;1&gt;');
    expect(xml).toContain('file:///E:/tmp/shot_01.png');
    expect(xml).toContain('72/24s');
  });
});
