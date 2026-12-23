import type {
  BeatTag,
  CameraAngle,
  CameraMove,
  ShotSize,
  TransitionType,
} from './types';

const CAMERA_MOVES = new Set<CameraMove>([
  'static',
  'push_in',
  'pull_out',
  'pan_left',
  'pan_right',
  'whip_zoom',
  'handheld',
]);

const CAMERA_ANGLES = new Set<CameraAngle>([
  'auto',
  'three_quarter',
  'over_shoulder',
  'side_profile',
  'low_angle',
  'high_angle',
  'back_view',
  'two_shot',
  'group_ensemble',
  'dutch_angle',
  'front_eye_contact',
]);

const SHOT_SIZES = new Set<ShotSize>(['ECU', 'CU', 'MCU', 'MS', 'WS', 'EWS']);
const TRANSITIONS = new Set<TransitionType>([
  'cut',
  'coherent',
  'dissolve',
  'fade_black',
  'flash_white',
]);
const BEATS = new Set<BeatTag>([
  'hook',
  'setup',
  'escalation',
  'twist',
  'climax',
  'cliffhanger',
]);

const CAMERA_MOVE_ALIASES: Record<string, CameraMove> = {
  slow_push_in: 'push_in',
  macro_push: 'push_in',
  snap_push: 'whip_zoom',
  fast_push: 'whip_zoom',
  snap_zoom: 'whip_zoom',
  slow_pull_out: 'pull_out',
  shockwave_pull: 'pull_out',
  crane_up: 'pull_out',
  hero_rise: 'pull_out',
  tilt_up_then_follow: 'pull_out',
  macro_orbit: 'pan_right',
  slow_orbit: 'pan_right',
  orbit: 'pan_right',
  handheld_follow: 'handheld',
  handheld_back: 'handheld',
  fast_follow_slash: 'handheld',
  tracking: 'handheld',
  follow: 'handheld',
};

const CAMERA_ANGLE_ALIASES: Record<string, Exclude<CameraAngle, 'auto'>> = {
  extreme_low_angle: 'low_angle',
  slight_low_angle: 'low_angle',
  side_low: 'low_angle',
  low_to_high: 'low_angle',
  worm_eye: 'low_angle',
  eye_level: 'three_quarter',
  eye_level_side: 'side_profile',
  slight_high_angle: 'high_angle',
  top_down: 'high_angle',
  overhead: 'high_angle',
  birds_eye: 'high_angle',
};

const TRANSITION_ALIASES: Record<string, TransitionType> = {
  coherent: 'coherent',
  '连贯': 'coherent',
  h3_coherent: 'coherent',
  continuous: 'coherent',
  bridge: 'coherent',
  fade_white: 'flash_white',
  white_flash: 'flash_white',
  fade: 'dissolve',
  crossfade: 'dissolve',
  fade_black: 'fade_black',
  black_flash: 'fade_black',
};

const BEAT_ALIASES: Record<string, BeatTag> = {
  twist_setup: 'setup',
  cold_open: 'hook',
  opening_hook: 'hook',
  rising_action: 'escalation',
  confrontation: 'escalation',
  reversal: 'twist',
  payoff: 'climax',
  ending_hook: 'cliffhanger',
};

function normalizeEnum<T extends string>(
  value: unknown,
  valid: Set<T>,
  aliases: Record<string, T>,
  fallback: T,
): T {
  if (typeof value !== 'string') return fallback;
  const key = value.trim();
  if (!key) return fallback;
  if (valid.has(key as T)) return key as T;
  return aliases[key.toLowerCase()] ?? fallback;
}

export function normalizeCameraMove(value: unknown): CameraMove {
  return normalizeEnum(value, CAMERA_MOVES, CAMERA_MOVE_ALIASES, 'push_in');
}

export function normalizeCameraAngle(value: unknown): CameraAngle | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return normalizeEnum(
    value,
    CAMERA_ANGLES,
    CAMERA_ANGLE_ALIASES,
    'auto',
  );
}

export function normalizeShotSize(value: unknown): ShotSize {
  return normalizeEnum(value, SHOT_SIZES, {}, 'MS');
}

export function normalizeTransition(value: unknown): TransitionType {
  return normalizeEnum(value, TRANSITIONS, TRANSITION_ALIASES, 'cut');
}

export function normalizeBeat(value: unknown): BeatTag {
  return normalizeEnum(value, BEATS, BEAT_ALIASES, 'setup');
}

export function normalizeDurationSec(value: unknown, fallback = 3): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(60, Math.max(0.4, n));
}

export function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}
