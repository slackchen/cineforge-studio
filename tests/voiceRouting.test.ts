import { describe, expect, it } from 'vitest';
import {
  countNativeEpisodeVoiceOverrides,
  getShotAudioOverride,
  lineUsesExternalAudio,
  planNativeBedVoiceOverrides,
  resetPreNativeTtsLines,
  resolveLineVoiceSource,
  resolveSynthesizedVoiceSource,
} from '../src/shared/voiceRouting';
import type { ShotDialogueLine, ShotItem, ShotTake } from '../src/shared/types';

const line: ShotDialogueLine = {
  id: 'line_1',
  speakerId: 'luli',
  speakerName: '陆离',
  text: '剑令，交出来。',
  emotion: 'angry',
  audioPath: 'audio/legacy-tts.wav',
};

const nativeTake = {
  id: 'take_1',
  kind: 'video',
  mediaPath: 'shots/s04.mp4',
  nativeAudio: true,
} as ShotTake;

describe('H3 voice override routing', () => {
  it('does not play legacy TTS over an H3 native take unless explicitly overridden', () => {
    const source = resolveLineVoiceSource(line, {
      audioMode: 'h3_native',
      nativeTake,
    });

    expect(source).toBe('h3_native');
    expect(lineUsesExternalAudio(line, { audioMode: 'h3_native', nativeTake })).toBe(false);
  });

  it('uses explicit TTS or uploaded audio overrides on native takes', () => {
    const ttsLine = { ...line, voiceSource: 'tts' as const };
    const uploadLine = {
      ...line,
      voiceSource: 'upload' as const,
      audioPath: 'audio/user-dub.m4a',
    };

    expect(resolveLineVoiceSource(ttsLine, { audioMode: 'h3_native', nativeTake })).toBe('tts');
    expect(lineUsesExternalAudio(ttsLine, { audioMode: 'h3_native', nativeTake })).toBe(true);
    expect(resolveLineVoiceSource(uploadLine, { audioMode: 'h3_native', nativeTake })).toBe('upload');
  });

  it('falls back to legacy external TTS in post_mix projects', () => {
    expect(resolveLineVoiceSource(line, { audioMode: 'post_mix' })).toBe('tts');
  });

  it('falls back to TTS when an explicit H3 choice has no active native bed', () => {
    const nativeLine = { ...line, voiceSource: 'h3_native' as const };
    expect(resolveLineVoiceSource(nativeLine, { audioMode: 'post_mix' })).toBe('tts');
    expect(
      resolveLineVoiceSource(nativeLine, {
        audioMode: 'h3_native',
        nativeTake,
        nativeBedActive: false,
      }),
    ).toBe('tts');
  });

  it('keeps an explicit H3 choice when the active take has a native bed', () => {
    const nativeLine = { ...line, voiceSource: 'h3_native' as const };
    expect(
      resolveLineVoiceSource(nativeLine, {
        audioMode: 'post_mix',
        nativeTake,
        nativeBedActive: true,
      }),
    ).toBe('h3_native');
  });

  it('uses existing TTS for draft or keyframe shots marked as H3 native', () => {
    const staleNativeLine = { ...line, voiceSource: 'h3_native' as const };
    const draftTake = {
      id: 'draft',
      kind: 'video',
      mediaPath: 'renders/s14-draft.mp4',
      engineUsed: 'minimax_h3_fl2va',
    } as ShotTake;
    const keyframeTake = {
      id: 'keyframe',
      kind: 'keyframe',
      mediaPath: 'keyframes/s15.png',
    } as ShotTake;

    expect(
      resolveLineVoiceSource(staleNativeLine, {
        audioMode: 'h3_native',
        nativeTake: draftTake,
      }),
    ).toBe('tts');
    expect(
      resolveLineVoiceSource(staleNativeLine, {
        audioMode: 'h3_native',
        nativeTake: keyframeTake,
        nativeBedActive: false,
      }),
    ).toBe('tts');
  });

  it('reads a full imported shot audio bed from the active take', () => {
    expect(getShotAudioOverride(nativeTake)).toBeUndefined();
    expect(
      getShotAudioOverride({
        ...nativeTake,
        audioOverridePath: 'audio/final-shot-bed.wav',
      }),
    ).toBe('audio/final-shot-bed.wav');
  });

  it('leaves voiceSource undefined for pre-native TTS and sets tts on active native beds', () => {
    expect(resolveSynthesizedVoiceSource(false)).toBeUndefined();
    expect(resolveSynthesizedVoiceSource(true)).toBe('tts');

    const preNativeLine: ShotDialogueLine = {
      ...line,
      voiceSource: resolveSynthesizedVoiceSource(false),
    };
    expect(resolveLineVoiceSource(preNativeLine, { audioMode: 'h3_native', nativeTake })).toBe(
      'h3_native',
    );
    expect(resolveLineVoiceSource(preNativeLine, { audioMode: 'post_mix' })).toBe('tts');
  });

  it('resets stale tts markers to h3_native while preserving audioPath and upload overrides', () => {
    const shot = {
      id: 's04',
      dialogueLines: [
        { ...line, id: 'l1', voiceSource: 'tts' as const, audioPath: 'audio/old-tts.wav' },
        { ...line, id: 'l2', voiceSource: 'upload' as const, audioPath: 'audio/manual-dub.wav' },
      ],
    } as unknown as ShotItem;

    const reset = resetPreNativeTtsLines(shot);
    expect(reset.dialogueLines?.[0].voiceSource).toBe('h3_native');
    expect(reset.dialogueLines?.[0].audioPath).toBe('audio/old-tts.wav');
    expect(reset.dialogueLines?.[1].voiceSource).toBe('upload');
    expect(reset.dialogueLines?.[1].audioPath).toBe('audio/manual-dub.wav');
  });

  it('plans native bed overrides with ASR cues when present and sequential fallback without cues', () => {
    const lines: ShotDialogueLine[] = [
      { ...line, id: 'l1', voiceSource: 'h3_native', audioDurationSec: 1.5 },
      {
        ...line,
        id: 'l2',
        voiceSource: 'tts',
        audioPath: 'audio/override-2.wav',
        audioDurationSec: 1.2,
        dubOffsetSec: 0.1,
      },
      {
        ...line,
        id: 'l3',
        voiceSource: 'upload',
        audioPath: 'audio/override-3.wav',
        audioDurationSec: 1.0,
      },
    ];
    const routingContext = {
      audioMode: 'h3_native' as const,
      nativeTake,
      nativeBedActive: true,
    };

    const withCue = planNativeBedVoiceOverrides({
      lines,
      routingContext,
      cueByLineId: new Map([['l2', { startSec: 2.0, endSec: 3.2 }]]),
      leadInSec: 0.14,
      lineGapSec: 0.28,
    });
    expect(withCue).toHaveLength(2);
    expect(withCue[0]).toMatchObject({
      lineId: 'l2',
      voiceSource: 'tts',
      startSec: 2.1,
      hasAlignmentCue: true,
    });
    expect(withCue[1].lineId).toBe('l3');
    expect(withCue[1].hasAlignmentCue).toBe(false);
    expect(withCue[1].startSec).toBeCloseTo(0.14 + 1.5 + 0.28 + 1.2 + 0.28, 3);

    const noOverrides = planNativeBedVoiceOverrides({
      lines: lines.map((item) => ({ ...item, voiceSource: 'h3_native' })),
      routingContext,
      leadInSec: 0.14,
      lineGapSec: 0.28,
    });
    expect(noOverrides).toEqual([]);
  });

  it('counts external voice overrides only on active H3 native shots without full-bed overrides', () => {
    const shots = [
      {
        id: 's1',
        activeTakeId: nativeTake.id,
        takes: [nativeTake],
        dialogueLines: [
          { ...line, id: 'l1', voiceSource: 'tts', audioPath: 'audio/a.wav' },
          { ...line, id: 'l2', voiceSource: 'upload', audioPath: 'audio/b.wav' },
          { ...line, id: 'l3', voiceSource: 'h3_native', audioPath: 'audio/c.wav' },
        ],
      },
      {
        id: 's2',
        activeTakeId: 't2',
        takes: [{ ...nativeTake, id: 't2', audioOverridePath: 'audio/full-bed.wav' }],
        dialogueLines: [{ ...line, id: 'l4', voiceSource: 'tts', audioPath: 'audio/d.wav' }],
      },
      {
        id: 's3',
        activeTakeId: 't3',
        takes: [{ id: 't3', kind: 'keyframe', mediaPath: 'kf/s3.png' }],
        dialogueLines: [{ ...line, id: 'l5', voiceSource: 'tts', audioPath: 'audio/e.wav' }],
      },
    ] as unknown as ShotItem[];

    expect(countNativeEpisodeVoiceOverrides(shots, { audioMode: 'h3_native' })).toEqual({
      shotCount: 1,
      lineCount: 2,
      ttsLineCount: 1,
      uploadLineCount: 1,
    });
    expect(countNativeEpisodeVoiceOverrides(shots, { audioMode: 'post_mix' })).toEqual({
      shotCount: 0,
      lineCount: 0,
      ttsLineCount: 0,
      uploadLineCount: 0,
    });
  });
});
