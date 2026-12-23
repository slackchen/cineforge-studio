import { describe, expect, it } from 'vitest';
import {
  normalizeBeat,
  normalizeCameraAngle,
  normalizeCameraMove,
  normalizeDurationSec,
  normalizeTransition,
} from './shotCompatibility';

describe('H3 shot vocabulary compatibility', () => {
  it('maps H3 camera movement aliases to supported director controls', () => {
    expect(normalizeCameraMove('slow_push_in')).toBe('push_in');
    expect(normalizeCameraMove('macro_orbit')).toBe('pan_right');
    expect(normalizeCameraMove('handheld_follow')).toBe('handheld');
    expect(normalizeCameraMove('unknown_future_move')).toBe('push_in');
  });

  it('maps H3 camera angles, transitions and beats without crashing', () => {
    expect(normalizeCameraAngle('extreme_low_angle')).toBe('low_angle');
    expect(normalizeCameraAngle('top_down')).toBe('high_angle');
    expect(normalizeCameraAngle(undefined)).toBeUndefined();
    expect(normalizeTransition('fade_white')).toBe('flash_white');
    expect(normalizeTransition('coherent')).toBe('coherent');
    expect(normalizeTransition('连贯')).toBe('coherent');
    expect(normalizeBeat('twist_setup')).toBe('setup');
  });

  it('clamps malformed durations', () => {
    expect(normalizeDurationSec(Number.NaN)).toBe(3);
    expect(normalizeDurationSec(-1)).toBe(3);
    expect(normalizeDurationSec(120)).toBe(60);
    expect(normalizeDurationSec(4.5)).toBe(4.5);
  });
});
