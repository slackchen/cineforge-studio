import { isH3ContinuousHardCut } from './h3AudioPrompt';
import type {
  DialogueAlignmentCue,
  EditConfig,
  H3ContinuityMode,
  ShotItem,
} from './types';

export const SPEECH_EDGE_GUARD_SEC = 0.24;
export const CLEAN_BED_FADE_SEC = 0.12;
export const SPEECH_SAFE_FADE_SEC = 0.012;
export const VISUAL_XFADE_AUDIO_MAX_SEC = 0.35;

export type BoundaryAudioStrategy =
  | 'episode_master'
  | 'visual_transition_overlap'
  | 'speech_safe_cut'
  | 'soft_cut'
  | 'scene_change_cut'
  | 'first_clip';

export interface BoundaryAudioPlan {
  strategy: BoundaryAudioStrategy;
  /** 视频转场已经产生的重叠量；硬切保持 0，避免改变 H3 音画同步。 */
  overlapSec: number;
  previousFadeOutSec: number;
  currentFadeInSec: number;
  continuousScene: boolean;
  speechNearCut: boolean;
  reasons: string[];
  warnings: string[];
}

export interface PlanBoundaryAudioInput {
  index: number;
  shots: ShotItem[];
  /** 当前镜在时间轴上的有效时长。 */
  currentDurationSec: number;
  previousDurationSec?: number;
  /** 视频 xfade/闪白等转场产生的时间轴重叠；硬切为 0。 */
  visualOverlapSec?: number;
  previousCues?: DialogueAlignmentCue[];
  currentCues?: DialogueAlignmentCue[];
  masterActive?: boolean;
  generationMode?: H3ContinuityMode;
}

function hasSpeechNearTail(cues: DialogueAlignmentCue[] | undefined, durationSec?: number) {
  if (!cues?.length || !durationSec || durationSec <= 0) return false;
  const guardStart = durationSec - SPEECH_EDGE_GUARD_SEC;
  return cues.some((cue) => cue.endSec >= guardStart && cue.startSec <= durationSec + 0.05);
}

function hasSpeechNearHead(cues: DialogueAlignmentCue[] | undefined) {
  if (!cues?.length) return false;
  return cues.some((cue) => cue.startSec <= SPEECH_EDGE_GUARD_SEC && cue.endSec >= 0.05);
}

/**
 * 规划相邻 H3 声床在剪辑点的淡化量。
 *
 * 注意：H3 原生片是音画联合生成的完整 AV 素材。硬切时不能为了“音乐叠化”把下一镜
 * 声音提前而不移动画面，否则会造成口型/动作声画偏移。因此这里只做防爆音的短淡化；
 * 真正的旋律/节拍连续由 R2V 音频参考或整集 DAW 母带负责。
 */
export function planBoundaryAudio(input: PlanBoundaryAudioInput): BoundaryAudioPlan {
  const {
    index,
    shots,
    currentDurationSec,
    previousDurationSec,
    visualOverlapSec = 0,
    previousCues,
    currentCues,
    masterActive = false,
    generationMode,
  } = input;

  const current = shots[index];
  const previous = index > 0 ? shots[index - 1] : undefined;
  const continuousScene = Boolean(current && isH3ContinuousHardCut(previous, current));
  const speechNearCut =
    hasSpeechNearTail(previousCues, previousDurationSec) || hasSpeechNearHead(currentCues);

  if (masterActive) {
    return {
      strategy: 'episode_master',
      overlapSec: 0,
      previousFadeOutSec: 0,
      currentFadeInSec: 0,
      continuousScene,
      speechNearCut,
      reasons: ['整集母带统一混音，分镜声床不再单独淡化。'],
      warnings: [],
    };
  }

  if (index === 0) {
    return {
      strategy: 'first_clip',
      overlapSec: 0,
      previousFadeOutSec: 0,
      currentFadeInSec: SPEECH_SAFE_FADE_SEC,
      continuousScene: false,
      speechNearCut: false,
      reasons: ['首镜仅做极短淡入，避免启动爆音。'],
      warnings: [],
    };
  }

  if (visualOverlapSec > 0.01) {
    const fade = Math.min(VISUAL_XFADE_AUDIO_MAX_SEC, visualOverlapSec);
    return {
      strategy: 'visual_transition_overlap',
      overlapSec: visualOverlapSec,
      previousFadeOutSec: fade,
      currentFadeInSec: fade,
      continuousScene,
      speechNearCut,
      reasons: ['画面转场存在重叠，音频按同一转场窗口做平滑过渡。'],
      warnings: [],
    };
  }

  if (!continuousScene) {
    return {
      strategy: 'scene_change_cut',
      overlapSec: 0,
      previousFadeOutSec: 0.03,
      currentFadeInSec: 0.03,
      continuousScene: false,
      speechNearCut,
      reasons: ['场景或时间发生变化，保留明确剪辑点，仅消除采样爆音。'],
      warnings: [],
    };
  }

  if (speechNearCut) {
    return {
      strategy: 'speech_safe_cut',
      overlapSec: 0,
      previousFadeOutSec: SPEECH_SAFE_FADE_SEC,
      currentFadeInSec: SPEECH_SAFE_FADE_SEC,
      continuousScene: true,
      speechNearCut: true,
      reasons: ['剪辑点附近有对白，使用极短淡化避免吞字或口型偏移。'],
      warnings: [],
    };
  }

  const warnings: string[] = [];
  if (
    generationMode &&
    generationMode !== 'audio_reference' &&
    generationMode !== 'context_window' &&
    generationMode !== 'coherent_transition' &&
    generationMode !== 'seamless_bridge'
  ) {
    warnings.push('相邻镜头为独立 H3 生成；切点淡化只能消除爆音，不能保证旋律、节拍完全连续。需要强连续时使用 R2V 声音参考或导入整集母带。');
  }

  return {
    strategy: 'soft_cut',
    overlapSec: 0,
    previousFadeOutSec: CLEAN_BED_FADE_SEC,
    currentFadeInSec: CLEAN_BED_FADE_SEC,
    continuousScene: true,
    speechNearCut: false,
    reasons: ['同场景且切点附近无对白，使用短淡化衔接环境声与音乐尾音。'],
    warnings,
  };
}

export function resolveEpisodeMasterPath(
  editConfig?: Pick<EditConfig, 'masterAudioPath' | 'masterAudioEnabled'>,
): string | undefined {
  const rel = editConfig?.masterAudioPath?.trim();
  if (!rel || editConfig?.masterAudioEnabled === false) return undefined;
  return rel;
}

export function continuityModeLabel(mode?: H3ContinuityMode): string {
  switch (mode) {
    case 'coherent_transition':
      return 'H3 连贯转场';
    case 'audio_reference':
      return 'H3 声音参考';
    case 'context_window':
      return '长镜头上下文';
    case 'prompt':
      return '提示词承接';
    case 'independent':
      return '独立生成';
    default:
      return '自动';
  }
}
