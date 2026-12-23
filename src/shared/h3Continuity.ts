import { isH3ContinuousHardCut } from './h3AudioPrompt';
import type {
  ComfyCapabilities,
  DramaProject,
  H3AudioReferenceRelation,
  H3ContinuityMode,
  H3ContinuityPreference,
  H3TakeGenerationMeta,
  ShotTake,
} from './types';

export interface H3ContextWindowPlan {
  contextLength: number;
  contextOverlap: number;
  fuseMethod: 'pyramid' | 'relative' | 'flat' | 'overlap-linear';
  freeNoise: boolean;
  splitConditionsToWindows: boolean;
  /** 前半程逐窗顺序采样步数（固定步数），延续上一窗音视频重叠避免对白重复。 */
  sequentialSteps?: number;
  /** 前半程逐窗顺序采样步数比例（例如 0.5），由实际总步数动态换算。 */
  sequentialRatio?: number;
  /** 顺序采样阶段从上一窗末尾固定的视频帧数（17k+5）。 */
  carryFrames?: number;
}

export interface H3ContinuityPlan {
  mode: H3ContinuityMode;
  useR2V: boolean;
  useContextWindows: boolean;
  relation: H3AudioReferenceRelation;
  tailSec: number;
  bridgeTailSec?: number;
  coherentTransitionLeadSec?: number;
  coherentGuideFrameIdx?: number;
  guideClipFrames?: 5 | 22;
  guideClipKeyframeIdx?: number;
  previousMediaRelPath?: string;
  previousVideoRelPath?: string;
  previousKeyframeRelPath?: string;
  bridgeKeyframeRelPath?: string;
  contextWindows?: H3ContextWindowPlan;
  warnings: string[];
  reasons: string[];
  meta: H3TakeGenerationMeta;
}

export interface PlanH3ContinuityInput {
  project: DramaProject;
  shotIndex: number;
  generationAudioMode: 'native' | 'post_dub';
  preference?: H3ContinuityPreference;
  engineContinuityMode?: H3ContinuityPreference;
  audioTailSec?: number;
  enableContextWindows?: boolean;
  capabilities?: ComfyCapabilities | null;
  previousTake?: ShotTake;
  previousMediaAvailable?: boolean;
  previousVideoAvailable?: boolean;
  previousVisualAvailable?: boolean;
  previousKeyframeRelPath?: string;
  durationSec?: number;
  frameCount?: number;
}

export const H3_AUDIO_TAIL_DEFAULT_SEC = 4.5;
export const H3_AUDIO_TAIL_MIN_SEC = 2;
export const H3_AUDIO_TAIL_MAX_SEC = 8;
export const H3_BRIDGE_TAIL_DEFAULT_SEC = 2;
export const H3_BRIDGE_TAIL_MIN_SEC = 1;
export const H3_BRIDGE_TAIL_MAX_SEC = 5;
export const H3_COHERENT_TRANSITION_LEAD_SEC = 2;
export const H3_COHERENT_GUIDE_FRAME_IDX = 48;
export const H3_CLIP_GUIDE_DEFAULT_FRAMES = 22;

export function isValidH3ClipGuideFrames(value: unknown): value is 5 | 22 {
  return value === 5 || value === 22;
}
export const H3_CONTEXT_TRIGGER_FRAMES = 362;
export const H3_LOW_VRAM_THRESHOLD_MB = 20_480;
export const H3_SPARSE_VRAM_THRESHOLD_MB = 14_336;
export const H3_LOW_VRAM_CONTEXT_TRIGGER_FRAMES = 158;
export const H3_CONTEXT_WINDOW_LENGTH_DEFAULT = 158;
export const H3_CONTEXT_WINDOW_OVERLAP_DEFAULT = 39;
export const H3_CONTEXT_CARRY_FRAMES_DEFAULT = 22;

export interface H3ContextWindowSlice {
  index: number;
  startLatent: number;
  endLatent: number;
  startFrame: number;
  endFrame: number;
  startSec: number;
  endSec: number;
  /** Disjoint audio span owned by this window during sequential sampling. */
  ownedStartSec: number;
  ownedEndSec: number;
  centerRatio: number;
  regionIndex: number;
}

const H3_FRAME_PER_TOKEN = [1, 4, 4, 4, 4] as const;
const H3_LATENT_FPS = 24;

export function alignH3FrameLength(durationSec = 5): number {
  const requested = Math.max(5, Math.round(durationSec * 24));
  const delta = ((5 - (requested % 17)) % 17 + 17) % 17;
  return Math.max(124, requested + delta);
}

/** 与 ComfyUI nodes_minimax_h3.video_latent_t 保持一致。 */
export function h3VideoLatentT(frameCount: number): number {
  return frameCount <= 5 ? 2 : Math.floor((frameCount - 5) / 17) * 5 + 2;
}

/** 与 ComfyUI MiniMaxH3._latent_pixel_starts 保持一致。 */
export function h3LatentPixelStarts(latentT: number): number[] {
  const starts: number[] = [0];
  for (let k = 0; k < latentT; k++) {
    starts.push(starts[starts.length - 1] + H3_FRAME_PER_TOKEN[k % 5]);
  }
  return starts;
}

export function resolveH3ContextTriggerFrames(
  capabilities?: ComfyCapabilities | null,
): number {
  const vramMB = capabilities?.vramTotalMB;
  if (typeof vramMB === 'number' && Number.isFinite(vramMB)) {
    if (vramMB > H3_LOW_VRAM_THRESHOLD_MB) {
      return H3_CONTEXT_TRIGGER_FRAMES;
    }
    // 16GB 级显卡（>=14GB）配合 ComfyUI BlockSparseAttention 分块 QKV + DynamicVRAM，
    // 可单次跑完 H3 原生训练区间（<=362 帧），避免多窗口切分造成对白重叠混沌与后半窗丢失关键帧锁定。
    if (
      vramMB >= H3_SPARSE_VRAM_THRESHOLD_MB &&
      capabilities?.h3Features?.blockSparseAttention === true
    ) {
      return H3_CONTEXT_TRIGGER_FRAMES;
    }
  }
  return H3_LOW_VRAM_CONTEXT_TRIGGER_FRAMES;
}

export function buildH3ContextWindowPlan(
  capabilities?: ComfyCapabilities | null,
): H3ContextWindowPlan {
  if (capabilities?.h3Features?.contextWindowsSequential === false) {
    return {
      contextLength: H3_CONTEXT_WINDOW_LENGTH_DEFAULT,
      contextOverlap: H3_CONTEXT_WINDOW_OVERLAP_DEFAULT,
      fuseMethod: 'pyramid',
      freeNoise: true,
      splitConditionsToWindows: false,
    };
  }
  return {
    contextLength: H3_CONTEXT_WINDOW_LENGTH_DEFAULT,
    contextOverlap: H3_CONTEXT_WINDOW_OVERLAP_DEFAULT,
    fuseMethod: 'pyramid',
    freeNoise: false,
    splitConditionsToWindows: false,
    sequentialRatio: 0.5,
    carryFrames: H3_CONTEXT_CARRY_FRAMES_DEFAULT,
  };
}

/** 按 ComfyUI create_windows_static_standard 与 get_region_index 精确计算各上下文窗口时间范围。 */
export function computeH3ContextWindows(
  frameCount: number,
  contextWindows?: H3ContextWindowPlan,
): H3ContextWindowSlice[] {
  const total = h3VideoLatentT(Math.max(5, Math.round(frameCount)));
  const starts = h3LatentPixelStarts(total);
  const fullEndFrame = Math.max(0, starts[total] - 1);
  const fullEndSec = starts[total] / H3_LATENT_FPS;

  if (!contextWindows) {
    return [
      {
        index: 0,
        startLatent: 0,
        endLatent: total - 1,
        startFrame: 0,
        endFrame: fullEndFrame,
        startSec: 0,
        endSec: fullEndSec,
        ownedStartSec: 0,
        ownedEndSec: fullEndSec,
        centerRatio: (total - 1) / (2 * total),
        regionIndex: 0,
      },
    ];
  }

  const winLen = h3VideoLatentT(contextWindows.contextLength);
  if (total <= winLen) {
    return [
      {
        index: 0,
        startLatent: 0,
        endLatent: total - 1,
        startFrame: 0,
        endFrame: fullEndFrame,
        startSec: 0,
        endSec: fullEndSec,
        ownedStartSec: 0,
        ownedEndSec: fullEndSec,
        centerRatio: (total - 1) / (2 * total),
        regionIndex: 0,
      },
    ];
  }

  const overlap = Math.min(
    h3VideoLatentT(contextWindows.contextOverlap),
    Math.max(0, winLen - 5),
  );
  const delta = Math.max(1, winLen - overlap);
  const latentRanges: Array<[number, number]> = [];
  for (let startIdx = 0; startIdx < total; startIdx += delta) {
    const ending = startIdx + winLen;
    if (ending >= total) {
      const finalStart = Math.max(0, startIdx - (ending - total));
      latentRanges.push([finalStart, Math.min(total - 1, finalStart + winLen - 1)]);
      break;
    }
    latentRanges.push([startIdx, startIdx + winLen - 1]);
  }

  const windowCount = latentRanges.length;
  return latentRanges.map(([startLatent, endLatent], index) => {
    const startFrame = starts[startLatent];
    const endFrame = Math.max(startFrame, starts[endLatent + 1] - 1);
    const startSec = startFrame / H3_LATENT_FPS;
    const endSec = starts[endLatent + 1] / H3_LATENT_FPS;
    const ownedStartSec =
      index === 0 ? 0 : starts[latentRanges[index - 1][1] + 1] / H3_LATENT_FPS;
    const centerRatio = (startLatent + endLatent) / (2 * total);
    const regionIndex = Math.min(
      Math.max(Math.floor(centerRatio * windowCount), 0),
      windowCount - 1,
    );
    return {
      index,
      startLatent,
      endLatent,
      startFrame,
      endFrame,
      startSec,
      endSec,
      ownedStartSec,
      ownedEndSec: endSec,
      centerRatio,
      regionIndex,
    };
  });
}

/** 若默认 overlap 导致两个窗口映射到同一个 ComfyUI regionIndex，自动下调 overlap（保持 17k+5）直至严格双射。 */
export function resolveH3ContextWindowPlanForFrames(
  plan: H3ContextWindowPlan,
  frameCount: number,
): H3ContextWindowPlan {
  const initialSlices = computeH3ContextWindows(frameCount, plan);
  if (initialSlices.every((w, i) => w.regionIndex === i)) {
    return plan;
  }

  const maxCandidate = Math.min(plan.contextOverlap - 17, plan.contextLength - 17);
  for (let overlap = maxCandidate; overlap >= 5; overlap -= 17) {
    const aligned = overlap % 17 === 5 ? overlap : Math.max(5, overlap - ((overlap - 5) % 17));
    if (aligned >= plan.contextOverlap || aligned >= plan.contextLength - 17) continue;
    const candidate: H3ContextWindowPlan = { ...plan, contextOverlap: aligned };
    const slices = computeH3ContextWindows(frameCount, candidate);
    if (slices.every((w, i) => w.regionIndex === i)) {
      return candidate;
    }
  }

  return plan;
}

export function estimateH3ContextWindowCount(
  frameCount: number,
  contextWindows?: H3ContextWindowPlan,
): number {
  return computeH3ContextWindows(frameCount, contextWindows).length;
}

function clampTailSec(value: number | undefined): number {
  if (!Number.isFinite(value)) return H3_AUDIO_TAIL_DEFAULT_SEC;
  return Math.min(
    H3_AUDIO_TAIL_MAX_SEC,
    Math.max(H3_AUDIO_TAIL_MIN_SEC, Number(value)),
  );
}

function clampBridgeTailSec(value: number | undefined): number {
  if (!Number.isFinite(value)) return H3_BRIDGE_TAIL_DEFAULT_SEC;
  return Math.min(
    H3_BRIDGE_TAIL_MAX_SEC,
    Math.max(H3_BRIDGE_TAIL_MIN_SEC, Number(value)),
  );
}

function resolvePreviousAudioMedia(take: ShotTake | undefined): string | undefined {
  if (!take) return undefined;
  // 整轨覆盖是用户确认过的最终声床，优先作为连续性参考；否则使用 H3 原生母带。
  if (take.audioOverridePath) return take.audioOverridePath;
  if (take.nativeAudio) return take.mediaPath;
  return undefined;
}

export function h3R2VAvailable(caps?: ComfyCapabilities | null): boolean {
  if (!caps?.reachable) return false;
  if (caps.h3Models?.r2vReady === true) return true;
  return Boolean(
    caps.h3Features?.r2v &&
      caps.h3Features?.audioDecode &&
      caps.h3Models?.ref2va &&
      caps.h3Models?.textEncoder &&
      caps.h3Models?.videoVae &&
      caps.h3Models?.audioVae,
  );
}

/**
 * 决定单个 H3 镜头使用哪种连续性机制。
 *
 * 设计原则：上层只表达“自动承接/优先参考/独立生成”，底层根据模型、上一镜媒体、
 * 时长和剪辑关系选择 R2V 音频参考、ContextWindows 或安全的提示词降级方案。
 */
export function planH3Continuity(input: PlanH3ContinuityInput): H3ContinuityPlan {
  const {
    project,
    shotIndex,
    generationAudioMode,
    capabilities,
    previousTake,
    previousMediaAvailable = false,
    previousVideoAvailable,
  } = input;

  const preference =
    input.preference ?? input.engineContinuityMode ?? 'auto';
  const tailSec = clampTailSec(input.audioTailSec);
  const warnings: string[] = [];
  const reasons: string[] = [];
  const shot = project.shots[shotIndex];
  const bridgeTailSec = clampBridgeTailSec(shot?.bridgeTailSec);
  const videoAvailable = previousVideoAvailable ?? previousMediaAvailable;
  const previousShot = shotIndex > 0 ? project.shots[shotIndex - 1] : undefined;
  const continuousHardCut = Boolean(
    shot && isH3ContinuousHardCut(previousShot, shot),
  );
  const sameScene = Boolean(
    shot &&
      previousShot &&
      String(shot.locationId || shot.sceneId || '') ===
        String(previousShot.locationId || previousShot.sceneId || '') &&
      String(shot.locationId || shot.sceneId || '').length > 0,
  );
  const bridgeRequested =
    preference === 'bridge' || shot?.bridgeWithPrevious === true;
  const bridgeEligible =
    bridgeRequested &&
    Boolean(shot && previousShot && sameScene && shot.transitionIn === 'cut');
  const previousVideoRelPath = previousTake?.mediaPath;
  const bridgeKeyframeRelPath = shot?.bridgeKeyframePath;
  const previousMediaRelPath = resolvePreviousAudioMedia(previousTake);
  const hasUsablePreviousAudio =
    Boolean(previousMediaRelPath) && previousMediaAvailable;
  const hasUsablePreviousVideo =
    Boolean(previousVideoRelPath) && videoAvailable;

  const baseMeta: H3TakeGenerationMeta = {
    audioRelation: 'reference',
  };

  const independent = (reason: string): H3ContinuityPlan => ({
    mode: 'independent',
    useR2V: false,
    useContextWindows: false,
    relation: 'reference',
    tailSec,
    warnings,
    reasons: [reason],
    meta: { ...baseMeta, engineMode: 'i2v', continuity: 'independent' },
  });

  if (!shot) return independent('找不到当前镜头，按独立 I2V 生成。');

  const frameCount =
    input.frameCount ?? alignH3FrameLength(input.durationSec ?? shot.durationSec);
  const contextTriggerFrames = resolveH3ContextTriggerFrames(capabilities);
  const canUseContextWindows =
    input.enableContextWindows !== false &&
    capabilities?.h3Features?.contextWindows === true;
  const maybeAttachContextWindows = (
    plan: H3ContinuityPlan,
    targetFrames: number,
  ): H3ContinuityPlan => {
    if (
      plan.useContextWindows ||
      !canUseContextWindows ||
      targetFrames <= contextTriggerFrames
    ) {
      return plan;
    }
    const contextWindows = buildH3ContextWindowPlan(capabilities);
    return {
      ...plan,
      useContextWindows: true,
      contextWindows,
      reasons: [
        ...plan.reasons,
        `镜头共 ${targetFrames} 帧，超过当前显存安全单次阈值（${contextTriggerFrames} 帧），自动启用重叠上下文窗口（${contextWindows.contextLength}/${contextWindows.contextOverlap} 帧）。`,
      ],
      meta: {
        ...plan.meta,
        contextWindows: true,
      },
    };
  };

  // 显式选择「连贯」转场时，优先于后期混音/独立模式，使用 H3 多帧锚定：
  // 第 0 帧为上一镜末帧（无视频时暂用上一镜关键帧），+2s（第 48 帧）锚定本镜关键帧。
  if (shot.transitionIn === 'coherent') {
    const hasUsablePreviousKeyframe =
      Boolean(input.previousKeyframeRelPath) && (input.previousVisualAvailable ?? false);
    if (!previousShot) {
      warnings.push('首镜没有上一镜，连贯转场自动退回常规单关键帧生成。');
    } else if (capabilities?.h3Features?.addGuide === false) {
      warnings.push('当前 ComfyUI 缺少 MiniMaxH3AddGuide 节点，连贯转场已降级为常规生成。');
    } else if (!hasUsablePreviousVideo && !hasUsablePreviousKeyframe) {
      warnings.push('上一镜暂无可用视频或关键帧素材，连贯转场已降级为常规单关键帧生成。');
    } else {
      const leadSec = H3_COHERENT_TRANSITION_LEAD_SEC;
      const guideFrameIdx = H3_COHERENT_GUIDE_FRAME_IDX;
      if (!hasUsablePreviousVideo) {
        warnings.push(
          '上一镜尚未生成视频，连贯转场暂以上一镜关键帧作为第 0 帧参考；按镜头顺序生成视频后会自动使用上一镜真实末帧。',
        );
      }
      const effectiveDurationSec = (input.durationSec ?? shot.durationSec) + leadSec;
      const effectiveFrames = input.frameCount ?? alignH3FrameLength(effectiveDurationSec);
      const useContextWindows =
        canUseContextWindows && effectiveFrames > contextTriggerFrames;
      const contextWindows: H3ContextWindowPlan | undefined = useContextWindows
        ? buildH3ContextWindowPlan(capabilities)
        : undefined;
      reasons.push(
        `启用 H3 多帧参考连贯转场：第 0 帧使用上一镜${hasUsablePreviousVideo ? '末帧' : '关键帧'}，+${leadSec}s（第 ${guideFrameIdx} 帧）锚定本镜关键帧，共 2 个关键帧。`,
      );
      if (useContextWindows && contextWindows) {
        reasons.push(
          `镜头共 ${effectiveFrames} 帧，超过当前显存安全单次阈值（${contextTriggerFrames} 帧），自动启用重叠上下文窗口（${contextWindows.contextLength}/${contextWindows.contextOverlap} 帧）。`,
        );
      }
      return {
        mode: 'coherent_transition',
        useR2V: false,
        useContextWindows,
        relation: 'reference',
        tailSec,
        coherentTransitionLeadSec: leadSec,
        coherentGuideFrameIdx: guideFrameIdx,
        previousMediaRelPath,
        previousVideoRelPath: hasUsablePreviousVideo ? previousVideoRelPath : undefined,
        previousKeyframeRelPath: input.previousKeyframeRelPath,
        contextWindows,
        warnings,
        reasons,
        meta: {
          ...baseMeta,
          engineMode: useContextWindows ? 'context' : 'i2v',
          continuity: 'coherent_transition',
          guideCount: 2,
          coherentTransitionLeadSec: leadSec,
          coherentGuideFrameIdx: guideFrameIdx,
          contextWindows: useContextWindows || undefined,
        },
      };
    }
  }

  // 跨镜 AddGuide 真实视频尾段 + 同期声轨锚定（5 或 22 帧），fl2va 原生支持且无需 Ref2VA 模型。
  if (isValidH3ClipGuideFrames(shot.guideClipFrames)) {
    if (!previousShot) {
      warnings.push('首镜没有上一镜，clip_guide 已自动退回常规单关键帧生成。');
    } else if (capabilities?.h3Features?.addGuide === false) {
      warnings.push('当前 ComfyUI 缺少 MiniMaxH3AddGuide 节点，clip_guide 已降级为常规生成。');
    } else if (!hasUsablePreviousVideo) {
      warnings.push('上一镜尚未生成视频，clip_guide 已暂降级为常规首帧生成。');
    } else {
      const leadFrames = shot.guideClipFrames;
      const offsetFrames = Math.max(0, Math.round(shot.guideClipKeyframeOffsetFrames ?? 0));
      const guideClipKeyframeIdx = leadFrames + offsetFrames;
      const effectiveDurationSec = (input.durationSec ?? shot.durationSec) + leadFrames / H3_LATENT_FPS;
      const effectiveFrames = input.frameCount ?? alignH3FrameLength(effectiveDurationSec);
      reasons.push(
        `启用 H3 AddGuide ${leadFrames} 帧真实 AV 尾段续接：frame 0..${leadFrames - 1} 锁定上一镜尾段视频${generationAudioMode === 'native' ? '与同期声轨' : ''}，frame ${guideClipKeyframeIdx} 锚定本镜关键帧（生成后自动精裁前 ${leadFrames} 帧）。`,
      );
      return maybeAttachContextWindows(
        {
          mode: 'clip_guide',
          useR2V: false,
          useContextWindows: false,
          relation: 'reference',
          tailSec,
          guideClipFrames: leadFrames,
          guideClipKeyframeIdx,
          previousMediaRelPath,
          previousVideoRelPath,
          warnings,
          reasons,
          meta: {
            ...baseMeta,
            engineMode: 'i2v',
            continuity: 'clip_guide',
            guideClipFrames: leadFrames,
            guideCount: 2,
          },
        },
        effectiveFrames,
      );
    }
  }

  if (generationAudioMode === 'post_dub') {
    return maybeAttachContextWindows(
      independent('当前为后期混音模式，H3 不生成连续原生音乐床。'),
      frameCount,
    );
  }
  if (preference === 'independent') {
    return maybeAttachContextWindows(
      independent('用户选择逐镜独立生成。'),
      frameCount,
    );
  }

  const longContinuousTake =
    canUseContextWindows &&
    !continuousHardCut &&
    frameCount > contextTriggerFrames;

  if (bridgeRequested && shot?.bridgeWithPrevious === true && !bridgeEligible) {
    warnings.push('当前切点不满足同场景硬切桥接条件，已改用常规连续性策略。');
  }

  if (bridgeEligible && hasUsablePreviousVideo && h3R2VAvailable(capabilities)) {
    reasons.push(
      `使用上一镜结尾约 ${bridgeTailSec.toFixed(1)} 秒视频与本镜关键帧作为 H3 视觉桥接参考，保持动作、机位和空间方向连续。`,
    );
    return maybeAttachContextWindows(
      {
        mode: 'seamless_bridge',
        useR2V: true,
        useContextWindows: false,
        relation: 'reference',
        tailSec,
        bridgeTailSec,
        previousMediaRelPath: previousVideoRelPath,
        previousVideoRelPath,
        bridgeKeyframeRelPath,
        warnings,
        reasons,
        meta: {
          ...baseMeta,
          engineMode: 'r2v',
          continuity: 'seamless_bridge',
          audioRelation: 'reference',
          bridgeTailSec,
        },
      },
      frameCount,
    );
  }

  if (bridgeEligible) {
    if (!hasUsablePreviousVideo) {
      warnings.push('连贯镜头桥接需要上一镜视频母带；当前文件不可用，已降级为声音/提示词承接。');
    } else if (!h3R2VAvailable(capabilities)) {
      warnings.push('连贯镜头桥接需要 Ref2VA 视频参考能力或对应模型；当前环境未就绪，已降级为常规连续性。');
    }
  }

  if (longContinuousTake) {
    const contextWindows = buildH3ContextWindowPlan(capabilities);
    reasons.push('镜头超过 H3 单次舒适时长且不是多硬切段落，使用重叠上下文窗口保持声画同步。');
    return {
      mode: 'context_window',
      useR2V: false,
      useContextWindows: true,
      relation: 'reference',
      tailSec,
      contextWindows,
      warnings,
      reasons,
      meta: {
        ...baseMeta,
        engineMode: 'context',
        continuity: 'context_window',
        contextWindows: true,
      },
    };
  }

  if (continuousHardCut) {
    if (!previousMediaRelPath) {
      reasons.push('同场景硬切，但上一镜没有 H3 原生声轨或整轨音频；使用提示词连续性。');
    } else if (!previousMediaAvailable) {
      warnings.push('上一镜音频文件当前不可访问，已降级为提示词连续性。');
    } else if (h3R2VAvailable(capabilities)) {
      reasons.push('同场景硬切且存在上一镜声床，使用 R2V 音频参考承接音乐、环境声和空间混响。');
      return maybeAttachContextWindows(
        {
          mode: 'audio_reference',
          useR2V: true,
          useContextWindows: false,
          relation: 'reference',
          tailSec,
          previousMediaRelPath,
          warnings,
          reasons,
          meta: {
            ...baseMeta,
            engineMode: 'r2v',
            continuity: 'audio_reference',
            audioRelation: 'reference',
          },
        },
        frameCount,
      );
    } else {
      const missing: string[] = [];
      if (!capabilities?.h3Features?.r2v) missing.push('R2V 节点');
      if (!capabilities?.h3Models?.ref2va) missing.push('Ref2VA 模型');
      if (!capabilities?.h3Models?.audioVae) missing.push('Audio VAE');
      const detail = missing.length ? `缺少 ${missing.join('、')}` : 'R2V 音频参考未就绪';
      if (preference === 'reference') {
        warnings.push(`已要求声音参考，但${detail}；本镜降级为提示词描述，精确音乐连续需安装 R2V 能力或使用统一后期母带。`);
      } else {
        reasons.push(`${detail}，自动使用提示词连续性；不阻塞快速预览。`);
      }
    }

    reasons.push('同场景硬切：在提示词中要求音乐、环境底噪和空间声自然承接。');
    return maybeAttachContextWindows(
      {
        mode: 'prompt',
        useR2V: false,
        useContextWindows: false,
        relation: 'reference',
        tailSec,
        previousMediaRelPath,
        warnings,
        reasons,
        meta: {
          ...baseMeta,
          engineMode: 'i2v',
          continuity: 'prompt',
        },
      },
      frameCount,
    );
  }

  return maybeAttachContextWindows(
    independent('镜头之间存在场景、时间或转场变化，不强制延续上一镜音乐。'),
    frameCount,
  );
}
