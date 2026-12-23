import { describe, expect, it } from 'vitest';
import {
  alignTokenTimestampsToScript,
  buildLocalShotSubtitleCues,
  clampAlignmentCues,
  correctAlignmentWithScript,
  parseSherpaOfflineOutput,
  resolveNativeTimelineCues,
} from '../src/shared/dialogueAlignment';
import type { ShotDialogueLine } from '../src/shared/types';

const scriptLines: ShotDialogueLine[] = [
  {
    id: 'line_1',
    speakerId: 'luli',
    speakerName: '陆离',
    text: '剑令，交出来。',
    emotion: 'angry',
  },
];

describe('H3 native dialogue alignment', () => {
  it('corrects ASR punctuation and speaker from script while preserving timestamps', () => {
    const result = correctAlignmentWithScript(
      [{ startSec: 3.32, endSec: 5.31, text: '剑令交出来', confidence: 0.91 }],
      scriptLines,
    );

    expect(result).toEqual([
      {
        startSec: 3.32,
        endSec: 5.31,
        text: '剑令，交出来。',
        speakerName: '陆离',
        lineId: 'line_1',
        confidence: 0.91,
      },
    ]);
  });

  it('drops unmatched ASR hallucinations when another cue matches the script', () => {
    const result = correctAlignmentWithScript(
      [
        { startSec: 0.64, endSec: 1.62, text: '云阙', confidence: 0.65 },
        { startSec: 2.12, endSec: 4.9, text: '我不服', confidence: 0.97 },
      ],
      [
        {
          id: 'line_1',
          speakerId: 'yunjue',
          speakerName: '云绝',
          text: '我……不服。',
          emotion: 'angry',
        },
      ],
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      startSec: 2.12,
      text: '我……不服。',
      speakerName: '云绝',
      lineId: 'line_1',
    });
  });

  it('merges split ASR fragments from one script line across a long pause', () => {
    const result = correctAlignmentWithScript(
      [
        { startSec: 1.12, endSec: 1.94, text: '我', confidence: 0.91 },
        { startSec: 3.52, endSec: 4.7, text: '不服', confidence: 0.98 },
      ],
      [
        {
          id: 'line_1',
          speakerId: 'yunjue',
          speakerName: '云绝',
          text: '我……不服。',
          emotion: 'angry',
        },
      ],
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      startSec: 1.12,
      endSec: 4.7,
      text: '我……不服。',
      lineId: 'line_1',
    });
  });

  it('clamps cues to source duration and drops invalid fragments', () => {
    const result = clampAlignmentCues(
      [
        { startSec: -1, endSec: 2, text: '前导' },
        { startSec: 4.9, endSec: 9, text: '越界' },
        { startSec: 3, endSec: 3.02, text: '短' },
      ],
      5.17,
    );

    expect(result).toEqual([
      { startSec: 0, endSec: 2, text: '前导' },
      { startSec: 4.9, endSec: 5.17, text: '越界' },
    ]);
  });

  it('shifts local take timestamps onto transition-overlapped timeline', () => {
    const cues = resolveNativeTimelineCues({
      cues: [{ startSec: 3.32, endSec: 5.31, text: '剑令交出来' }],
      scriptLines,
      sourceDurationSec: 5.17,
      timelineStartSec: 12.4,
      timelineDurationSec: 5.17,
    });

    expect(cues).toHaveLength(1);
    expect(cues[0]).toMatchObject({
      startSec: 15.72,
      endSec: 17.57,
      speakerName: '陆离',
      text: '剑令，交出来。',
    });
  });

  it('does not invent script lines when ASR detects no speech', () => {
    const cues = resolveNativeTimelineCues({
      cues: [],
      scriptLines,
      timelineStartSec: 0,
      timelineDurationSec: 5,
    });
    expect(cues).toEqual([]);
  });

  it('merges an adjacent low-confidence stutter fragment into the matched line', () => {
    const result = correctAlignmentWithScript(
      [
        { startSec: 1.84, endSec: 3.9, text: '陆离这' },
        { startSec: 3.96, endSec: 5.26, text: '这是什么力量' },
      ],
      [
        {
          id: 's11-line-1',
          speakerId: 'luli',
          speakerName: '陆离',
          text: '这、这是什么力量？！',
          emotion: 'shocked',
        },
      ],
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      startSec: 1.84,
      endSec: 5.26,
      text: '这、这是什么力量？！',
      lineId: 's11-line-1',
    });
  });
});

describe('buildLocalShotSubtitleCues', () => {
  it('uses real ASR windows instead of duration estimates when cues exist', () => {
    const cues = buildLocalShotSubtitleCues({
      lines: scriptLines,
      alignment: {
        cues: [{ startSec: 3.2, endSec: 5.28, text: '剑令交出来', lineId: 'line_1' }],
      },
    });

    expect(cues).toEqual([
      expect.objectContaining({ startSec: 3.2, endSec: 5.28, lineId: 'line_1' }),
    ]);
  });

  it('estimates conservative local windows when ASR is unavailable', () => {
    const cues = buildLocalShotSubtitleCues({
      lines: [{ ...scriptLines[0], audioDurationSec: 2 }],
      leadInSec: 0.14,
    });

    expect(cues).toHaveLength(1);
    expect(cues[0].startSec).toBeCloseTo(0.1, 5);
    expect(cues[0].endSec).toBeCloseTo(2.26, 5);
  });

  it('uses override timing and does not duplicate the replaced native cue', () => {
    const cues = buildLocalShotSubtitleCues({
      lines: scriptLines,
      alignment: {
        cues: [{ startSec: 3.2, endSec: 5.28, text: '剑令交出来', lineId: 'line_1' }],
      },
      overrides: {
        line_1: { durationSec: 2, dubOffsetSec: 0.1 },
      },
    });

    expect(cues).toHaveLength(1);
    expect(cues[0].startSec).toBeCloseTo(3.26, 5);
    expect(cues[0].endSec).toBeCloseTo(5.42, 5);
  });
});

describe('local sherpa-onnx forced alignment', () => {
  it('parses sherpa-onnx-offline JSON output while ignoring log prefix lines', () => {
    const raw = [
      'D:\\a\\sherpa-onnx\\offline-recognizer.cc:123 loading model...',
      '{"lang":"<|zh|>","text":"<|zh|>这不是飞伤，是坠崖。","tokens":["这","不","是","飞","伤","，","是","坠","崖","。"],"timestamps":[3.24,3.54,3.66,3.84,4.02,4.32,5.34,5.82,6.00,6.54],"durations":[]}',
    ].join('\n');

    const parsed = parseSherpaOfflineOutput(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.text).toBe('这不是飞伤，是坠崖。');
    expect(parsed?.tokens).toHaveLength(10);
    expect(parsed?.tokens[0]).toEqual({ token: '这', startSec: 3.24, endSec: undefined });
    expect(parsed?.tokens[8]).toEqual({ token: '崖', startSec: 6.0, endSec: undefined });
  });

  it('aligns a delayed coherent-transition single line while tolerating homophone typo', () => {
    const cues = alignTokenTimestampsToScript({
      tokens: [
        { token: '这', startSec: 3.24 },
        { token: '不', startSec: 3.54 },
        { token: '是', startSec: 3.66 },
        { token: '飞', startSec: 3.84 },
        { token: '伤', startSec: 4.02 },
        { token: '，', startSec: 4.32 },
        { token: '是', startSec: 5.34 },
        { token: '坠', startSec: 5.82 },
        { token: '崖', startSec: 6.0 },
        { token: '。', startSec: 6.54 },
      ],
      scriptLines: [
        {
          id: 'e2-s02-line-1',
          speakerId: 'yunjue',
          speakerName: '云绝',
          text: '这不是飞升……是坠崖！',
          emotion: 'shocked',
        },
      ],
      mediaDurationSec: 7.5,
    });

    expect(cues).toHaveLength(1);
    expect(cues[0].lineId).toBe('e2-s02-line-1');
    expect(cues[0].text).toBe('这不是飞升……是坠崖！');
    expect(cues[0].speakerName).toBe('云绝');
    expect(cues[0].startSec).toBeCloseTo(3.2, 2);
    expect(cues[0].endSec).toBeGreaterThan(6.1);
    expect(cues[0].endSec).toBeLessThanOrEqual(7.5);
  });

  it('splits multi-turn dialogue accurately without overlap and ignores leading noise', () => {
    const tokens = [
      // Leading hallucination/noise before real speech
      { token: '啊', startSec: 0.2 },
      { token: '呼', startSec: 0.6 },
      // Line 1: 别拔了再拔你那半截剑也只剩半截柄
      ...Array.from('别拔了再拔你那半截剑也只剩半截柄').map((t, i) => ({
        token: t,
        startSec: 3.9 + i * 0.24,
      })),
      // Line 2: 你是谁为何会在我的剑里
      ...Array.from('你是谁为何会在我的剑里').map((t, i) => ({
        token: t,
        startSec: 8.46 + i * 0.22,
      })),
    ];

    const cues = alignTokenTimestampsToScript({
      tokens,
      scriptLines: [
        {
          id: 'e2-s04-line-1',
          speakerId: 'yunli',
          speakerName: '云璃',
          text: '别拔了，再拔，你那半截剑也只剩半截柄。',
          emotion: 'neutral',
        },
        {
          id: 'e2-s04-line-2',
          speakerId: 'yunjue',
          speakerName: '云绝',
          text: '你是谁？为何会在我的剑里？',
          emotion: 'shocked',
        },
      ],
      mediaDurationSec: 12.0,
    });

    expect(cues).toHaveLength(2);
    expect(cues[0].startSec).toBeGreaterThan(3.7);
    expect(cues[0].endSec).toBeLessThan(cues[1].startSec);
    expect(cues[1].startSec).toBeGreaterThan(8.3);
    expect(cues[1].endSec).toBeLessThanOrEqual(12.0);
  });

  it('interpolates a missed middle line inside a gap when SFX masks it', () => {
    const tokens = [
      ...Array.from('它们为什么在叫').map((t, i) => ({ token: t, startSec: 1.0 + i * 0.2 })),
      ...Array.from('那我偏要让它们认').map((t, i) => ({ token: t, startSec: 6.0 + i * 0.22 })),
    ];

    const cues = alignTokenTimestampsToScript({
      tokens,
      scriptLines: [
        { id: 'l1', speakerId: 'a', speakerName: '云绝', text: '它们为什么在叫？', emotion: 'neutral' },
        { id: 'l2', speakerId: 'b', speakerName: '云璃', text: '因为你弱。', emotion: 'neutral' },
        { id: 'l3', speakerId: 'a', speakerName: '云绝', text: '那我，偏要让它们认。', emotion: 'angry' },
      ],
      mediaDurationSec: 9.0,
    });

    expect(cues).toHaveLength(3);
    expect(cues[1].lineId).toBe('l2');
    expect(cues[1].startSec).toBeGreaterThanOrEqual(cues[0].endSec);
    expect(cues[1].endSec).toBeLessThanOrEqual(cues[2].startSec);
  });
});
