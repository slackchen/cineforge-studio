import { describe, expect, it } from 'vitest';
import {
  computeNativeVideoWatchdogAction,
  computePreviewInitialSafetyMs,
} from '../src/shared/previewPlayback';

describe('previewPlayback', () => {
  it('gives coherent H3 native videos enough initial timeout before metadata loads', () => {
    const ms = computePreviewInitialSafetyMs({
      hasVideo: true,
      useNativeBed: true,
      nominalDurationSec: 8.2,
      coherentLeadSec: 2,
      mediaDurationSec: undefined,
    });
    expect(ms).toBeGreaterThanOrEqual(14200);
  });

  it('uses probed span or media duration when longer than nominal + lead', () => {
    expect(
      computePreviewInitialSafetyMs({
        hasVideo: true,
        useNativeBed: true,
        nominalDurationSec: 8.2,
        coherentLeadSec: 2,
        spanDurationSec: 10.833,
      }),
    ).toBeGreaterThanOrEqual(14833);

    expect(
      computePreviewInitialSafetyMs({
        hasVideo: true,
        useNativeBed: true,
        nominalDurationSec: 8.2,
        mediaDurationSec: 10.833,
      }),
    ).toBeGreaterThanOrEqual(14833);
  });

  it('keeps tight nominal timeout for non-native or still-image shots', () => {
    expect(
      computePreviewInitialSafetyMs({
        hasVideo: false,
        useNativeBed: true,
        nominalDurationSec: 5.5,
      }),
    ).toBe(5750);

    expect(
      computePreviewInitialSafetyMs({
        hasVideo: true,
        useNativeBed: false,
        nominalDurationSec: 5.5,
      }),
    ).toBe(5750);
  });

  it('reschedules watchdog while native video is actively progressing instead of cutting early', () => {
    const decision = computeNativeVideoWatchdogAction({
      currentTime: 9.4,
      duration: 10.833,
      paused: false,
      ended: false,
      readyState: 4,
      lastObservedTime: 0,
      stallCount: 0,
    });
    expect(decision.action).toBe('reschedule');
    if (decision.action === 'reschedule') {
      expect(decision.delayMs).toBeGreaterThanOrEqual(3000);
      expect(decision.nextStallCount).toBe(0);
    }
  });

  it('advances when video ends, stalls after readyState >= 3, or exceeds buffering retries', () => {
    expect(
      computeNativeVideoWatchdogAction({
        currentTime: 10.81,
        duration: 10.833,
        paused: false,
        ended: false,
        readyState: 4,
        lastObservedTime: 9.4,
        stallCount: 0,
      }),
    ).toEqual({ action: 'advance' });

    expect(
      computeNativeVideoWatchdogAction({
        currentTime: 4.0,
        duration: 10.833,
        paused: false,
        ended: true,
        readyState: 4,
        lastObservedTime: 3.0,
        stallCount: 0,
      }),
    ).toEqual({ action: 'advance' });

    expect(
      computeNativeVideoWatchdogAction({
        currentTime: 4.0,
        duration: 10.833,
        paused: false,
        ended: false,
        readyState: 4,
        lastObservedTime: 4.0,
        stallCount: 0,
      }),
    ).toEqual({ action: 'advance' });

    expect(
      computeNativeVideoWatchdogAction({
        currentTime: 0,
        duration: 10.833,
        paused: false,
        ended: false,
        readyState: 1,
        lastObservedTime: 0,
        stallCount: 0,
      }),
    ).toEqual({ action: 'reschedule', delayMs: 2500, nextStallCount: 1 });

    expect(
      computeNativeVideoWatchdogAction({
        currentTime: 0,
        duration: 10.833,
        paused: false,
        ended: false,
        readyState: 1,
        lastObservedTime: 0,
        stallCount: 2,
      }),
    ).toEqual({ action: 'advance' });
  });
});
