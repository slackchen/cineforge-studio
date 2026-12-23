import type { EditConfig, ShotTake } from './types';

/**
 * 无 BGM 的 H3 同期声床会把环境底噪、动作音效峰值和削波暴露得更明显。
 * 只对明确标记为“同次未生成音乐”的新母带做轻度修复，避免损伤旧版配乐。
 */
export function nativeBedNeedsCleanup(
  take: Pick<ShotTake, 'nativeAudio' | 'h3Generation'> | undefined,
  editConfig?: Pick<EditConfig, 'audioAutoConform' | 'h3NativeMusic' | 'nativeAudioCleanup'>,
): boolean {
  // CPU 降噪/限幅属于可选实验功能；用户明确要求先保留 H3 原始声床，因此默认关闭。
  if (editConfig?.nativeAudioCleanup !== true) return false;
  if (take?.nativeAudio !== true) return false;
  if (editConfig?.audioAutoConform === false) return false;
  if (editConfig?.h3NativeMusic === true) return false;
  return take.h3Generation?.audioFlags?.music === false;
}

export interface NativeAudioFilterOptions {
  cleanup?: boolean;
  normalize?: boolean;
  targetLoudnessI?: number;
  truePeak?: number;
}

/**
 * 返回接在 `aformat=...` 之后、`atrim/adelay` 之前的 FFmpeg 滤镜前缀。
 * 降噪强度保持保守：优先保留对白气声和动作瞬态，不做激进 AI 分离。
 */
export function buildH3NativeAudioFilter(options: NativeAudioFilterOptions = {}): string {
  const parts: string[] = [];

  if (options.cleanup) {
    parts.push('highpass=f=65');
    parts.push('afftdn=nr=10:nf=-38:tn=1');
    parts.push('alimiter=limit=0.92:attack=5:release=80');
  }

  if (options.normalize !== false) {
    const loudnessI = options.targetLoudnessI ?? -16;
    const truePeak = options.truePeak ?? -1.8;
    parts.push(`loudnorm=I=${loudnessI}:TP=${truePeak}:LRA=11`);
  }

  return parts.length ? `${parts.join(',')},` : '';
}
