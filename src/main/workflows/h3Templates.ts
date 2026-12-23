import type {
  ComfyCapabilities,
  EngineSettings,
  H3AudioReferenceRelation,
} from '../../shared/types';
import {
  computeH3ContextWindows,
  type H3ContextWindowPlan,
} from '../../shared/h3Continuity';

export const H3_FPS = 24;
export const H3_COHERENT_TRANSITION_LEAD_SEC = 2;

export interface H3GuideFrame {
  /** 上传到 ComfyUI input 目录的关键帧文件名。 */
  imageName: string;
  /** 目标 24fps 视频时间轴上的像素帧号（例如 +2s 对应 48）。 */
  frameIdx: number;
}

export interface H3VideoWorkflowParams {
  prompt: string;
  startImageName: string;
  endImageName?: string;
  width?: number;
  height?: number;
  seed: number;
  frameCount?: number;
  durationSec?: number;
  filenamePrefix: string;
  comfySettings: EngineSettings['comfy'];
  capabilities?: ComfyCapabilities | null;
  /** 已按 H3 官方结构组装的完整提示词；不传时退回纯画面/旧后期对白策略。 */
  audioPrompt?: string;
  /** 解码 H3 联合 AV latent 中的音频并封装进 MP4。 */
  nativeAudio?: boolean;
  /** 强制使用 R2V；存在独立音频参考且模型可用时也会自动选择。 */
  engineMode?: 'i2v' | 'r2v';
  /** 上传到 Comfy input 目录的参考音频文件名。 */
  referenceAudioNames?: string[];
  /** 上传到 Comfy input 目录的参考视频文件名（用于尾段视频桥接）。 */
  referenceVideoNames?: string[];
  audioRelation?: H3AudioReferenceRelation;
  /** 长镜头重叠窗口参数；由连续性规划器给出。 */
  contextWindows?: H3ContextWindowPlan;
  /** R2V 下把首帧通过 AddGuide 锚定在 0 帧，减少参考模式构图漂移。 */
  anchorFirstFrameGuide?: boolean;
  /** 额外锚定的关键帧列表（通过 MiniMaxH3AddGuide 串联注入，用于多帧参考连贯转场）。 */
  guideFrames?: H3GuideFrame[];
  /** 上传到 Comfy input 目录的 5/22 帧尾段参考视频文件名（用于 fl2va AddGuide frame_idx=0 真实 AV 续接）。 */
  guideClipVideoName?: string;
  /** Ref2VA 额外参考圣经图文件名（与 startImageName 共同组成 ref_image_0..8）。 */
  referenceImageNames?: string[];
  /** 多上下文窗口的分段提示词；length > 1 且非 R2V 时自动用 ConditioningCombine + split_conds_to_windows。 */
  windowPrompts?: string[];
  /** 可选覆盖 ComfyUI BlockSparseAttention 参数；未传时在检测到节点后自动启用 spark-attn 25%。 */
  sparseAttention?:
    | false
    | {
        method?: 'spark-attn' | 'sol-attn';
        keepPercent?: number;
        tau?: number;
        denseBlocks?: string;
        minTokens?: number;
        extraTokens?: number;
        sinkConditioning?: 'exact_kv' | 'exact_kv_and_rows' | 'text_and_audio' | 'off';
      };
}

/**
 * H3 的合法帧网格为 17k+5，24fps 下约 5.17s 对应 124 帧。
 * 短剧镜头统一生成至少一个训练舒适窗口，再由剪辑按台词时长裁切。
 */
export function h3FrameLength(durationSec = 5): number {
  const requested = Math.max(5, Math.round(durationSec * 24));
  const delta = ((5 - (requested % 17)) % 17 + 17) % 17;
  return Math.max(124, requested + delta);
}

export function h3DraftDimensions(
  profile: EngineSettings['comfy']['h3']['profile'],
): { width: number; height: number } {
  // 16GB 显存草稿档；定稿仍建议先在 768x1344 做单镜验收，不宣称原生 2K。
  return profile === 'final'
    ? { width: 768, height: 1344 }
    : { width: 480, height: 864 };
}

export function buildH3I2VWorkflow(params: H3VideoWorkflowParams): Record<string, unknown> {
  const { comfySettings, capabilities } = params;
  const h3 = comfySettings.h3;
  const profile = h3.profile === 'final' ? 'final' : 'draft';
  const fallbackDimensions = h3DraftDimensions(profile);
  const width = params.width && params.width % 32 === 0 ? params.width : fallbackDimensions.width;
  const height =
    params.height && params.height % 32 === 0 ? params.height : fallbackDimensions.height;
  const length = params.frameCount ?? h3FrameLength(params.durationSec ?? 5);

  const referenceAudioNames = (params.referenceAudioNames ?? []).filter(Boolean).slice(0, 3);
  const referenceVideoNames = (params.referenceVideoNames ?? []).filter(Boolean).slice(0, 3);
  const hasAudioReference = referenceAudioNames.length > 0;
  const hasVideoReference = referenceVideoNames.length > 0;
  const refModelName =
    h3.refModel ||
    capabilities?.h3Models?.ref2va ||
    'minimax_h3_ref2va_pruned_int8_convrot.safetensors';
  const useR2V =
    params.engineMode === 'r2v' ||
    ((hasAudioReference || hasVideoReference) &&
      Boolean(h3.refModel || capabilities?.h3Models?.ref2va));

  const diffusionModel = useR2V
    ? refModelName
    : h3.diffusionModel ||
      capabilities?.h3Models?.fl2va ||
      'minimax_h3_fl2va_pruned_w6a8.safetensors';
  const textEncoder =
    h3.textEncoder ||
    capabilities?.h3Models?.textEncoder ||
    'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors';
  const videoVae =
    h3.videoVae || capabilities?.h3Models?.videoVae || 'minimax_h3_video_vae_int8_convrot.safetensors';
  const flTurboLora =
    h3.turboLora ||
    capabilities?.h3Models?.turboLora ||
    'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors';
  const refTurboLora =
    h3.refTurboLora ||
    capabilities?.h3Models?.refTurboLora ||
    (useR2V ? 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors' : undefined);
  const turboLora = useR2V ? refTurboLora : flTurboLora;
  const audioVae = h3.audioVae || 'minimax_h3_audio_vae_fp32.safetensors';
  const nativeAudio = params.nativeAudio !== false;
  const hasGuideClip = !useR2V && Boolean(params.guideClipVideoName);
  const needsAudioVae = nativeAudio || hasAudioReference || hasVideoReference || hasGuideClip;
  const allRefImageNames = useR2V
    ? Array.from(
        new Set(
          [params.startImageName, ...(params.referenceImageNames ?? [])].filter(Boolean),
        ),
      ).slice(0, 9)
    : [];
  const contextPlan = params.contextWindows;
  const cleanedWindowPrompts = (params.windowPrompts ?? [])
    .map((p) => p.trim())
    .filter(Boolean);
  const useSplitWindowConds =
    !useR2V && Boolean(contextPlan) && cleanedWindowPrompts.length > 1;
  const windowSlices =
    useSplitWindowConds && contextPlan
      ? computeH3ContextWindows(length, contextPlan)
      : [];

  // R2V 的 4-step LoRA 参考约束较弱；没有确认存在的 ref turbo 时，不盲目套用 FL LoRA。
  const turboEnabled =
    profile === 'draft' &&
    Boolean(turboLora) &&
    (!useR2V ||
      Boolean(h3.refTurboLora || capabilities?.h3Models?.refTurboLora));
  const steps =
    profile === 'final'
      ? useR2V
        ? 25
        : 20
      : turboEnabled
        ? useR2V
          ? 4
          : 8
        : 20;

  // 新默认：H3 在同一次前向中生成对白、环境声、音效和配乐。
  // 只有工程/引擎显式选择后期配音混音时，才退回“干净声轨”提示词。
  const prompt = useSplitWindowConds
    ? cleanedWindowPrompts[0]
    : params.audioPrompt ??
      (h3.audioMode === 'post_dub' || (h3.audioMode === undefined && h3.externalDialogue)
        ? `${params.prompt}\n本镜头不生成需要辨识的人物对白、旁白、歌词或突出配乐；人物嘴部动作克制，声音由后期工作流统一制作。`
        : params.prompt);

  const h3NodeInputs: Record<string, unknown> = {
    clip: ['2', 0],
    prompt,
    width,
    height,
    length,
  };

  if (useR2V) {
    h3NodeInputs.vae = ['3', 0];
    h3NodeInputs.ref_image_size = h3.refImageSize === 'max' ? 'max' : 'match';
    allRefImageNames.forEach((_name, index) => {
      h3NodeInputs[`ref_image_${index}`] = index === 0 ? ['10', 0] : [String(150 + index - 1), 0];
    });
    if (needsAudioVae) h3NodeInputs.audio_vae = ['4', 0];
    referenceVideoNames.forEach((_name, index) => {
      h3NodeInputs[`ref_video_${index}`] = [`8${index}`, 0];
      h3NodeInputs[`ref_video_audio_${index}`] = [`8${index}`, 1];
    });
    referenceAudioNames.forEach((_name, index) => {
      h3NodeInputs[`ref_audio_${index}`] = [`5${index}`, 0];
    });
  } else {
    h3NodeInputs.vae = ['3', 0];
    if (!hasGuideClip) {
      h3NodeInputs.first_frame = ['10', 0];
    }
    if (params.endImageName && !useSplitWindowConds) {
      h3NodeInputs.last_frame = ['13', 0];
    }
  }

  const guideFrames = (params.guideFrames ?? []).filter((g) => Boolean(g.imageName));
  const clampedGuides = guideFrames.map((guide, index) => ({
    loadNodeId: String(60 + index),
    imageName: guide.imageName,
    frameIdx: Math.max(0, Math.min(length - 1, Math.round(guide.frameIdx))),
  }));
  const guidesForWindow = (windowIdx: number) => {
    if (!useSplitWindowConds) return clampedGuides;
    const slice = windowSlices[windowIdx];
    if (!slice) return windowIdx === 0 ? clampedGuides : [];
    return clampedGuides.filter(
      (g) => g.frameIdx >= slice.startFrame && g.frameIdx <= slice.endFrame,
    );
  };

  let positiveRef: [string, number] = ['20', 0];
  if ((useR2V && params.anchorFirstFrameGuide !== false) || hasGuideClip) {
    positiveRef = ['21', 0];
  }
  const guidePositiveRefAfterR2V = positiveRef;
  const window0Guides = guidesForWindow(0);
  if (window0Guides.length > 0) {
    positiveRef = [String(22 + window0Guides.length - 1), 0];
  }
  const needsNode10 = !hasGuideClip;

  const sparseEnabled =
    params.sparseAttention !== false &&
    (Boolean(params.sparseAttention) ||
      capabilities?.h3Features?.blockSparseAttention === true);
  const sparseConfig =
    params.sparseAttention && typeof params.sparseAttention === 'object'
      ? params.sparseAttention
      : undefined;
  let activeModelRef: [string, number] = turboEnabled && turboLora ? ['11', 0] : ['1', 0];
  const preContextModelRef: [string, number] = sparseEnabled ? ['14', 0] : activeModelRef;
  const finalModelRef: [string, number] = contextPlan ? ['12', 0] : preContextModelRef;

  const graph: Record<string, unknown> = {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: diffusionModel, weight_dtype: 'default' },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: textEncoder, type: 'minimax' },
    },
    '3': {
      class_type: 'VAELoader',
      inputs: { vae_name: videoVae },
    },
    ...(needsAudioVae
      ? {
          '4': {
            class_type: 'VAELoader',
            inputs: { vae_name: audioVae },
          },
        }
      : {}),
    ...(needsNode10
      ? {
          '10': {
            class_type: 'LoadImage',
            inputs: { image: params.startImageName },
          },
        }
      : {}),
    ...(useR2V
      ? Object.fromEntries(
          allRefImageNames.slice(1).map((name, idx) => [
            String(150 + idx),
            { class_type: 'LoadImage', inputs: { image: name } },
          ]),
        )
      : {}),
    ...(hasGuideClip && params.guideClipVideoName
      ? {
          '75': {
            class_type: 'LoadVideo',
            inputs: { file: params.guideClipVideoName },
          },
          '85': {
            class_type: 'GetVideoComponents',
            inputs: { video: ['75', 0] },
          },
        }
      : {}),
    ...(!useR2V && params.endImageName
      ? {
          '13': {
            class_type: 'LoadImage',
            inputs: { image: params.endImageName },
          },
        }
      : {}),
    ...(useR2V
      ? Object.fromEntries(
          referenceAudioNames.map((name, index) => [
            `5${index}`,
            { class_type: 'LoadAudio', inputs: { audio: name } },
          ]),
        )
      : {}),
    ...(useR2V
      ? Object.fromEntries(
          referenceVideoNames.flatMap((name, index) => [
            [
              `7${index}`,
              { class_type: 'LoadVideo', inputs: { file: name } },
            ],
            [
              `8${index}`,
              {
                class_type: 'GetVideoComponents',
                inputs: { video: [`7${index}`, 0] },
              },
            ],
          ]),
        )
      : {}),
    '20': {
      class_type: useR2V ? 'MiniMaxH3ReferenceToVideo' : 'MiniMaxH3ImageToVideo',
      inputs: h3NodeInputs,
    },
    '30': {
      class_type: 'RandomNoise',
      inputs: { noise_seed: params.seed },
    },
    '31': {
      class_type: 'KSamplerSelect',
      inputs: { sampler_name: 'res_multistep' },
    },
    '32': {
      class_type: 'BasicScheduler',
      inputs: {
        model: finalModelRef,
        scheduler: 'simple',
        steps,
        denoise: 1,
      },
    },
    '33': {
      class_type: 'BasicGuider',
      inputs: {
        model: finalModelRef,
        conditioning: positiveRef,
      },
    },
    '34': {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['30', 0],
        guider: ['33', 0],
        sampler: ['31', 0],
        sigmas: ['32', 0],
        latent_image: ['20', 1],
      },
    },
    '40': {
      class_type: 'VAEDecode',
      inputs: { samples: ['34', 0], vae: ['3', 0] },
    },
    ...(nativeAudio
      ? {
          '43': {
            class_type: 'VAEDecodeAudio',
            inputs: { samples: ['34', 0], vae: ['4', 0] },
          },
        }
      : {}),
    '41': {
      class_type: 'CreateVideo',
      inputs: {
        images: ['40', 0],
        fps: 24,
        ...(nativeAudio ? { audio: ['43', 0] } : {}),
      },
    },
    '42': {
      class_type: 'SaveVideo',
      inputs: {
        video: ['41', 0],
        filename_prefix: params.filenamePrefix,
        format: 'auto',
        codec: 'auto',
      },
    },
  };

  if (turboEnabled && turboLora) {
    graph['11'] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: {
        model: ['1', 0],
        lora_name: turboLora,
        strength_model: 1,
      },
    };
  }

  if (sparseEnabled) {
    const method = sparseConfig?.method === 'sol-attn' ? 'sol-attn' : 'spark-attn';
    const keepPercent = sparseConfig?.keepPercent ?? 25.0;
    const tau = sparseConfig?.tau ?? 1.3;
    const denseBlocks = sparseConfig?.denseBlocks ?? '0, 49';
    const minTokens = sparseConfig?.minTokens ?? 12288;
    const extraTokens = sparseConfig?.extraTokens ?? (method === 'sol-attn' ? 256 : 0);
    const sinkConditioning =
      sparseConfig?.sinkConditioning ?? (useR2V ? 'text_and_audio' : 'exact_kv_and_rows');
    graph['14'] = {
      class_type: 'BlockSparseAttention',
      inputs: {
        model: activeModelRef,
        selection: method,
        ...(method === 'sol-attn'
          ? { 'selection.tau': tau }
          : { 'selection.keep_percent': keepPercent }),
        start_percent: 0.0,
        end_percent: 1.0,
        dense_blocks: denseBlocks,
        min_tokens: minTokens,
        extra_tokens: extraTokens,
        sink_conditioning: sinkConditioning,
        verbose: true,
      },
    };
    activeModelRef = ['14', 0];
  }

  if (contextPlan) {
    const sequentialAllowed = capabilities?.h3Features?.contextWindowsSequential !== false;
    const rawSeqSteps = !sequentialAllowed
      ? 0
      : useSplitWindowConds
        ? steps
        : typeof contextPlan.sequentialSteps === 'number'
          ? Math.round(contextPlan.sequentialSteps)
          : typeof contextPlan.sequentialRatio === 'number' && contextPlan.sequentialRatio > 0
            ? Math.max(1, Math.round(steps * contextPlan.sequentialRatio))
            : 0;
    const effectiveSequentialSteps = useSplitWindowConds
      ? Math.min(Math.max(0, rawSeqSteps), steps)
      : Math.min(Math.max(0, rawSeqSteps), Math.max(0, steps - 1));
    const effectiveCarryFrames = useSplitWindowConds
      ? Math.max(contextPlan.carryFrames ?? 22, contextPlan.contextOverlap)
      : (contextPlan.carryFrames ?? 22);
    graph['12'] = {
      class_type: 'MiniMaxH3ContextWindows',
      inputs: {
        model: activeModelRef,
        context_length: contextPlan.contextLength,
        context_overlap: contextPlan.contextOverlap,
        fuse_method: contextPlan.fuseMethod,
        freenoise: effectiveSequentialSteps > 0 ? false : contextPlan.freeNoise,
        split_conds_to_windows: useSplitWindowConds
          ? true
          : contextPlan.splitConditionsToWindows,
        ...(effectiveSequentialSteps > 0
          ? {
              sequential_steps: effectiveSequentialSteps,
              carry_frames: effectiveCarryFrames,
            }
          : {}),
      },
    };
  }

  if (useR2V && params.anchorFirstFrameGuide !== false) {
    graph['21'] = {
      class_type: 'MiniMaxH3AddGuide',
      inputs: {
        positive: ['20', 0],
        latent: ['20', 1],
        frame_idx: 0,
        vae: ['3', 0],
        image: ['10', 0],
      },
    };
  } else if (hasGuideClip) {
    graph['21'] = {
      class_type: 'MiniMaxH3AddGuide',
      inputs: {
        positive: ['20', 0],
        latent: ['20', 1],
        frame_idx: 0,
        vae: ['3', 0],
        ...(nativeAudio ? { audio_vae: ['4', 0], audio: ['85', 1] } : {}),
        image: ['85', 0],
      },
    };
  }

  clampedGuides.forEach((guide) => {
    graph[guide.loadNodeId] = {
      class_type: 'LoadImage',
      inputs: { image: guide.imageName },
    };
  });

  let chainPositive: [string, number] = guidePositiveRefAfterR2V;
  window0Guides.forEach((guide, index) => {
    const guideNodeId = String(22 + index);
    graph[guideNodeId] = {
      class_type: 'MiniMaxH3AddGuide',
      inputs: {
        positive: chainPositive,
        latent: ['20', 1],
        frame_idx: guide.frameIdx,
        vae: ['3', 0],
        image: [guide.loadNodeId, 0],
      },
    };
    chainPositive = [guideNodeId, 0];
  });

  if (useSplitWindowConds) {
    // 连贯转场时 node '10' 是上一镜末帧，本镜圣经关键帧在首个 guideFrame（如 '60'）；
    // 常规多窗镜头时 node '10' 本身就是本镜圣经关键帧。
    // 将其作为续接窗口的 first_frame 传入 Qwen3-VL，ComfyUI 的 _window_payload 会保留
    // <Picture 1> 视觉嵌入锁定角色/场景，同时自动过滤不在后半窗内的第 0 帧像素锚点（不会跳回首帧）。
    const continuationVisualRef: [string, number] =
      clampedGuides.length > 0 ? [clampedGuides[0].loadNodeId, 0] : ['10', 0];
    const windowPositiveRefs: Array<[string, number]> = [chainPositive];
    for (let k = 1; k < cleanedWindowPrompts.length; k++) {
      const condNodeId = String(200 + k);
      graph[condNodeId] = {
        class_type: 'MiniMaxH3ImageToVideo',
        inputs: {
          clip: ['2', 0],
          vae: ['3', 0],
          prompt: cleanedWindowPrompts[k],
          width,
          height,
          length,
          first_frame: continuationVisualRef,
          ...(k === cleanedWindowPrompts.length - 1 && params.endImageName
            ? { last_frame: ['13', 0] }
            : {}),
        },
      };

      let winPositive: [string, number] = [condNodeId, 0];
      const winGuides = guidesForWindow(k);
      winGuides.forEach((guide, gIdx) => {
        const guideNodeId = String(240 + k * 10 + gIdx);
        graph[guideNodeId] = {
          class_type: 'MiniMaxH3AddGuide',
          inputs: {
            positive: winPositive,
            latent: ['20', 1],
            frame_idx: guide.frameIdx,
            vae: ['3', 0],
            image: [guide.loadNodeId, 0],
          },
        };
        winPositive = [guideNodeId, 0];
      });
      windowPositiveRefs.push(winPositive);
    }

    let combinedPositiveRef = windowPositiveRefs[0];
    for (let k = 1; k < windowPositiveRefs.length; k++) {
      const combineId = String(220 + k);
      graph[combineId] = {
        class_type: 'ConditioningCombine',
        inputs: {
          conditioning_1: combinedPositiveRef,
          conditioning_2: windowPositiveRefs[k],
        },
      };
      combinedPositiveRef = [combineId, 0];
    }
    (graph['33'] as { inputs: Record<string, unknown> }).inputs.conditioning =
      combinedPositiveRef;
  }

  return graph;
}
