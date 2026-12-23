export interface PreviewInitialSafetyInput {
  hasVideo: boolean;
  useNativeBed: boolean;
  nominalDurationSec: number;
  mediaDurationSec?: number;
  spanDurationSec?: number;
  coherentLeadSec?: number;
}

export type NativeVideoWatchdogDecision =
  | { action: 'advance' }
  | { action: 'reschedule'; delayMs: number; nextStallCount: number };

export interface NativeVideoWatchdogInput {
  currentTime: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  readyState: number;
  lastObservedTime: number;
  stallCount: number;
}

/** 计算分镜预览的初始兜底超时；原生 H3 视频需计入连贯转场 +2s 与已探测时长，避免元数据加载前误切。 */
export function computePreviewInitialSafetyMs(input: PreviewInitialSafetyInput): number {
  const nominal = Math.max(0.1, Number.isFinite(input.nominalDurationSec) ? input.nominalDurationSec : 0.1);
  if (!input.hasVideo || !input.useNativeBed) {
    return Math.round(nominal * 1000 + 250);
  }

  const leadSec = Math.max(0, Number.isFinite(input.coherentLeadSec) ? Number(input.coherentLeadSec) : 0);
  const mediaSec =
    typeof input.mediaDurationSec === 'number' && Number.isFinite(input.mediaDurationSec) && input.mediaDurationSec > 0
      ? input.mediaDurationSec
      : 0;
  const spanSec =
    typeof input.spanDurationSec === 'number' && Number.isFinite(input.spanDurationSec) && input.spanDurationSec > 0
      ? input.spanDurationSec
      : 0;

  const expectedSec = Math.max(nominal + leadSec, mediaSec, spanSec, 8);
  return Math.round(expectedSec * 1000 + 4000);
}

/** 兜底定时器触发时检查原生视频是否仍在正常播放推进，防止提前截断尚未播完的镜头。 */
export function computeNativeVideoWatchdogAction(
  input: NativeVideoWatchdogInput,
): NativeVideoWatchdogDecision {
  const hasDuration = Number.isFinite(input.duration) && input.duration > 0;
  if (input.ended || (hasDuration && input.currentTime >= input.duration - 1 / 30)) {
    return { action: 'advance' };
  }

  if (hasDuration && !input.paused) {
    if (input.currentTime > input.lastObservedTime + 0.05) {
      return {
        action: 'reschedule',
        delayMs: Math.max(600, Math.round((input.duration - input.currentTime) * 1000 + 2000)),
        nextStallCount: 0,
      };
    }
    if (input.readyState < 3 && input.stallCount < 2) {
      return {
        action: 'reschedule',
        delayMs: 2500,
        nextStallCount: input.stallCount + 1,
      };
    }
  }

  return { action: 'advance' };
}
