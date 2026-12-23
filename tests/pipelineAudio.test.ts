import { describe, expect, it } from 'vitest';
import {
  buildPipelineAudioMap,
  shotIdFromAudioName,
  toShotAudioCue,
} from '../src/shared/pipelineAudio';
import type { PipelineAsset } from '../src/shared/types';

function asset(relPath: string, kind: PipelineAsset['kind'] = 'audio'): PipelineAsset {
  return {
    id: relPath,
    label: relPath.split('/').pop() ?? relPath,
    group: '声音文件',
    kind,
    absPath: `D:/media/${relPath}`,
    relPath,
    sizeBytes: 1,
    modifiedAt: '2026-12-16T00:00:00.000Z',
    url: `local://${relPath}`,
  };
}

describe('pipeline audio discovery', () => {
  it('extracts shot id from sfx filenames', () => {
    expect(shotIdFromAudioName('s01-thunder-bed.wav')).toBe('s01');
    expect(shotIdFromAudioName('s12_sword_resonance.mp3')).toBe('s12');
    expect(shotIdFromAudioName('bgm.wav')).toBeNull();
  });

  it('groups BGM and shot SFX from pipeline snapshot', () => {
    const map = buildPipelineAudioMap({
      声音文件: [
        asset('audio/bgm/procedural-xianxia-pad.wav'),
        asset('audio/sfx/s01-thunder-bed.wav'),
        asset('audio/sfx/s05-stomp-break.wav'),
        asset('audio/sfx/s05-sword-skid.wav'),
        asset('audio/tts/s01_0_narrator.wav'),
      ],
    });

    expect(map.bgm?.relPath).toMatch(/procedural-xianxia/);
    expect(map.sfxCount).toBe(3);
    expect(map.sfxByShot.s01).toHaveLength(1);
    expect(map.sfxByShot.s05).toHaveLength(2);
  });

  it('converts discovered asset to h3-media project cue', () => {
    const map = buildPipelineAudioMap({
      声音文件: [asset('audio/sfx/s09-shock-burst.wav')],
    });
    const cue = toShotAudioCue(map.sfxByShot.s09[0]);
    expect(cue.path).toBe('h3-media/audio/sfx/s09-shock-burst.wav');
    expect(cue.kind).toBe('sfx');
    expect(cue.offsetSec).toBe(0);
  });
});
