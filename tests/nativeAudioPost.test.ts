import { describe, expect, it } from 'vitest';
import {
  buildH3NativeAudioFilter,
  nativeBedNeedsCleanup,
} from '../src/shared/nativeAudioPost';
import type { ShotTake } from '../src/shared/types';

function take(partial: Partial<ShotTake> = {}): ShotTake {
  return {
    id: 'take',
    createdAt: new Date().toISOString(),
    kind: 'video',
    mediaPath: 's05.mp4',
    seed: 1,
    engineUsed: 'test',
    promptSnapshot: '',
    nativeAudio: true,
    h3Generation: {
      audioFlags: { music: false },
    },
    ...partial,
  };
}

describe('nativeBedNeedsCleanup', () => {
  it('is disabled unless CPU cleanup is explicitly enabled', () => {
    expect(nativeBedNeedsCleanup(take(), { audioAutoConform: true })).toBe(false);
    expect(
      nativeBedNeedsCleanup(take(), {
        audioAutoConform: true,
        nativeAudioCleanup: true,
      }),
    ).toBe(true);
    expect(
      nativeBedNeedsCleanup(take({ h3Generation: { audioFlags: { music: true } } }), {
        audioAutoConform: true,
        nativeAudioCleanup: true,
      }),
    ).toBe(false);
    expect(
      nativeBedNeedsCleanup(take(), {
        audioAutoConform: false,
        nativeAudioCleanup: true,
      }),
    ).toBe(false);
    expect(
      nativeBedNeedsCleanup(take(), {
        audioAutoConform: true,
        h3NativeMusic: true,
        nativeAudioCleanup: true,
      }),
    ).toBe(false);
    expect(
      nativeBedNeedsCleanup(take({ nativeAudio: false }), {
        audioAutoConform: true,
        nativeAudioCleanup: true,
      }),
    ).toBe(false);
  });
});

describe('buildH3NativeAudioFilter', () => {
  it('builds conservative high-pass, denoise, limiter and loudness chain', () => {
    const filter = buildH3NativeAudioFilter({ cleanup: true, normalize: true });
    expect(filter).toContain('highpass=f=65');
    expect(filter).toContain('afftdn=nr=10:nf=-38');
    expect(filter).toContain('alimiter=limit=0.92');
    expect(filter).toContain('loudnorm=I=-16:TP=-1.8');
    expect(filter.endsWith(',')).toBe(true);
  });

  it('can omit cleanup while retaining normalization', () => {
    const filter = buildH3NativeAudioFilter({ cleanup: false, normalize: true });
    expect(filter).not.toContain('afftdn');
    expect(filter).toContain('loudnorm');
  });
});
