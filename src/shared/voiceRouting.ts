import { getShotDialogueLines, syncShotDialogueFields } from './dialogueSanitizer';
import { resolveProjectAudioMode, takeUsesNativeAudio } from './h3AudioPrompt';
import type {
  DramaProject,
  DialogueVoiceSource,
  ShotDialogueLine,
  ShotItem,
  ShotTake,
} from './types';

export interface VoiceRoutingContext {
  audioMode?: DramaProject['editConfig']['audioMode'];
  pipelineKind?: string;
  nativeTake?: ShotTake;
  /**
   * 导出/预览实际使用的是镜头原生整轨（含音频流探测、整轨替换等结果）。
   * 未传时回退到 Take 标记与工程音频模式判断。
   */
  nativeBedActive?: boolean;
}

export type ResolvedLineVoice = 'h3_native' | 'tts' | 'upload';

/**
 * 统一决定一句对白使用 H3 原声还是外部覆盖。
 *
 * 优先级：
 * 1. 行内显式来源（用户明确选择 H3/TTS/上传）；
 * 2. 后期混音工程中的旧 TTS audioPath；
 * 3. H3 原生 take 默认使用同次生成的人声。
 */
export function resolveLineVoiceSource(
  line: ShotDialogueLine,
  context: VoiceRoutingContext = {},
): ResolvedLineVoice {
  const nativeTake = context.nativeTake;
  const nativeRouting =
    context.nativeBedActive ??
    takeUsesNativeAudio(
      nativeTake,
      { audioMode: context.audioMode },
      context.pipelineKind,
    );

  if (line.voiceSource === 'tts' || line.voiceSource === 'upload') {
    return line.audioPath ? line.voiceSource : 'h3_native';
  }

  // 旧工程可能给 draft/关键帧镜头也写入 h3_native。当前活动素材没有可听原生声床时，
  // 只要存在已生成 TTS/上传音频，就必须回退到外部配音，避免导出片段无人声。
  if (!nativeRouting && line.audioPath) return 'tts';
  return 'h3_native';
}

export function lineUsesExternalAudio(
  line: ShotDialogueLine,
  context: VoiceRoutingContext = {},
): boolean {
  const source = resolveLineVoiceSource(line, context);
  return source !== 'h3_native' && Boolean(line.audioPath);
}

export function getShotAudioOverride(take?: ShotTake): string | undefined {
  const rel = take?.audioOverridePath?.trim();
  return rel || undefined;
}

export function shotHasExternalVoiceOverrides(
  shot: ShotItem,
  take: ShotTake | undefined,
  context: Omit<VoiceRoutingContext, 'nativeTake'> = {},
): boolean {
  if (getShotAudioOverride(take)) return false;
  return (shot.dialogueLines ?? []).some((line) =>
    lineUsesExternalAudio(line, { ...context, nativeTake: take }),
  );
}

export function voiceSourceLabel(source: ResolvedLineVoice): string {
  if (source === 'upload') return '上传配音';
  if (source === 'tts') return 'TTS 覆盖';
  return 'H3 原声';
}

export function withLineVoiceSource(
  line: ShotDialogueLine,
  source: DialogueVoiceSource,
): ShotDialogueLine {
  return {
    ...line,
    voiceSource: source,
    // 切回 H3 时保留旧音频文件，方便再次切回；导出层不会使用它。
    ...(source === 'h3_native' ? {} : { audioPath: line.audioPath }),
  };
}

/**
 * 仅在当前镜头已有可用 H3 原生声床（或整轨替换）时，将新合成的 TTS 标记为显式覆盖 `'tts'`；
 * 在前期草稿/关键帧阶段合成的预演 TTS 留空 `voiceSource`，待生成 H3 原生视频后自动让位给原声。
 */
export function resolveSynthesizedVoiceSource(
  hasActiveNativeBed: boolean,
): DialogueVoiceSource | undefined {
  return hasActiveNativeBed ? 'tts' : undefined;
}

/**
 * 新 H3 原生视频 take 生效时，把此前残留的 `voiceSource: 'tts'` 重置为 `'h3_native'`，
 * 保留音频文件以便需要时再次切换覆盖，且保留用户手工上传的 `'upload'` 人声。
 */
export function resetPreNativeTtsLines(shot: ShotItem): ShotItem {
  const lines = getShotDialogueLines(shot);
  if (lines.length === 0 || !lines.some((line) => line.voiceSource === 'tts')) {
    return shot;
  }
  const nextLines = lines.map((line) =>
    line.voiceSource === 'tts' ? { ...line, voiceSource: 'h3_native' as const } : line,
  );
  return syncShotDialogueFields(shot, nextLines);
}

export interface NativeBedVoiceOverrideItem {
  lineId: string;
  audioPath: string;
  voiceSource: 'tts' | 'upload';
  startSec: number;
  hasAlignmentCue: boolean;
}

/**
 * 计算 H3 原生声床上的单句外部配音覆盖计划（预览与导出共用同一套规则）：
 * 有 ASR 对齐 cue 时按 cue 起点定时；无 cue 时按 `leadInSec + lineGapSec` 顺序回退，
 * 避免预览静默跳过而导出却叠加旧 TTS 造成双配音错觉。
 */
export function planNativeBedVoiceOverrides(params: {
  lines: ShotDialogueLine[];
  routingContext: VoiceRoutingContext;
  cueByLineId?: ReadonlyMap<string, { startSec: number; endSec: number }>;
  leadInSec?: number;
  lineGapSec?: number;
}): NativeBedVoiceOverrideItem[] {
  const leadInSec = params.leadInSec ?? 0.14;
  const lineGapSec = params.lineGapSec ?? 0.28;
  let lineCursor = leadInSec;
  const items: NativeBedVoiceOverrideItem[] = [];

  for (const line of params.lines) {
    const dur =
      line.audioDurationSec && line.audioDurationSec > 0
        ? line.audioDurationSec
        : Math.max(1.8, line.text.trim().length / 4.2);
    const source = resolveLineVoiceSource(line, params.routingContext);
    const dubOffsetSec = Number.isFinite(line.dubOffsetSec) ? Number(line.dubOffsetSec) : 0;

    if (source !== 'h3_native' && line.audioPath) {
      const cue = params.cueByLineId?.get(line.id);
      items.push({
        lineId: line.id,
        audioPath: line.audioPath,
        voiceSource: source,
        startSec: Math.max(0, (cue ? cue.startSec : lineCursor) + dubOffsetSec),
        hasAlignmentCue: Boolean(cue),
      });
    }

    lineCursor += dur + lineGapSec;
  }

  return items;
}

export interface NativeEpisodeVoiceOverrideStats {
  shotCount: number;
  lineCount: number;
  ttsLineCount: number;
  uploadLineCount: number;
}

/**
 * 统计当前集 H3 原生声床镜头中仍启用了外部配音覆盖（TTS/上传）的镜头与句数。
 */
export function countNativeEpisodeVoiceOverrides(
  shots: ShotItem[],
  context: {
    audioMode?: DramaProject['editConfig']['audioMode'];
    pipelineKind?: string;
  } = {},
): NativeEpisodeVoiceOverrideStats {
  if (
    resolveProjectAudioMode({ audioMode: context.audioMode }, context.pipelineKind) !== 'h3_native'
  ) {
    return { shotCount: 0, lineCount: 0, ttsLineCount: 0, uploadLineCount: 0 };
  }

  let shotCount = 0;
  let lineCount = 0;
  let ttsLineCount = 0;
  let uploadLineCount = 0;

  for (const shot of shots) {
    const take = shot.takes.find((item) => item.id === shot.activeTakeId);
    if (
      !take ||
      getShotAudioOverride(take) ||
      !takeUsesNativeAudio(take, { audioMode: context.audioMode }, context.pipelineKind)
    ) {
      continue;
    }

    let shotHasOverride = false;
    for (const line of getShotDialogueLines(shot)) {
      if (!line.audioPath) continue;
      const source = resolveLineVoiceSource(line, {
        ...context,
        nativeTake: take,
        nativeBedActive: true,
      });
      if (source === 'h3_native') continue;
      shotHasOverride = true;
      lineCount += 1;
      if (source === 'tts') ttsLineCount += 1;
      else if (source === 'upload') uploadLineCount += 1;
    }

    if (shotHasOverride) shotCount += 1;
  }

  return { shotCount, lineCount, ttsLineCount, uploadLineCount };
}
