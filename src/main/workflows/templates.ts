import type { ComfyCapabilities, EngineSettings, H3AudioReferenceRelation } from '../../shared/types';
import type { H3ContextWindowPlan } from '../../shared/h3Continuity';
import { buildH3I2VWorkflow, type H3GuideFrame } from './h3Templates';
import { buildQwenImageWorkflow } from './qwenImageTemplates';

export interface T2IWorkflowParams {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  seed: number;
  steps?: number;
  filenamePrefix: string;
  comfySettings: EngineSettings['comfy'];
  capabilities?: ComfyCapabilities | null;
  referenceImageName?: string;
}

export interface ConsistentKeyframeParams extends T2IWorkflowParams {
  refImageName?: string;
  referenceImageNames?: string[];
}

export interface VideoWorkflowParams {
  prompt: string;
  negativePrompt: string;
  startImageName: string;
  endImageName?: string;
  width: number;
  height: number;
  seed: number;
  frameCount?: number;
  durationSec?: number;
  filenamePrefix: string;
  comfySettings: EngineSettings['comfy'];
  capabilities?: ComfyCapabilities | null;
  audioPrompt?: string;
  nativeAudio?: boolean;
  engineMode?: 'i2v' | 'r2v';
  referenceAudioNames?: string[];
  referenceVideoNames?: string[];
  audioRelation?: H3AudioReferenceRelation;
  contextWindows?: H3ContextWindowPlan;
  guideFrames?: H3GuideFrame[];
  guideClipVideoName?: string;
  referenceImageNames?: string[];
  windowPrompts?: string[];
}

function pickImageProfile(
  settings: EngineSettings['comfy'],
  caps?: ComfyCapabilities | null,
): 'qwen_image21' | 'flux_fp8' | 'z_image_turbo' | 'sdxl' {
  if (settings.imageProfile !== 'auto' && settings.imageProfile !== 'custom') {
    return settings.imageProfile;
  }
  if (caps?.recommendedImageProfile) return caps.recommendedImageProfile;
  if (settings.unetName && /z[-_]?image/i.test(settings.unetName)) return 'z_image_turbo';
  if (settings.unetName && /flux/i.test(settings.unetName)) return 'flux_fp8';
  return 'sdxl';
}

function pickVideoProfile(
  settings: EngineSettings['comfy'],
  caps?: ComfyCapabilities | null,
): 'minimax_h3' | 'wan22_ti2v_5b' | 'wan22_i2v_fp8' | 'ltx2_i2v' {
  if (settings.videoProfile !== 'auto' && settings.videoProfile !== 'custom') {
    return settings.videoProfile;
  }
  if (caps?.recommendedVideoProfile) return caps.recommendedVideoProfile;
  // 新短剧工作流默认 H3；旧 Wan/LTX 仅在用户于引擎设置中显式选择时使用。
  if (settings.videoModelName && /ltx/i.test(settings.videoModelName)) return 'ltx2_i2v';
  if (settings.videoModelName && /14b/i.test(settings.videoModelName)) return 'wan22_i2v_fp8';
  return 'minimax_h3';
}

export function applyCustomWorkflowTemplate(
  rawJson: string,
  vars: Record<string, string | number>,
): Record<string, unknown> {
  let text = rawJson;
  for (const [key, val] of Object.entries(vars)) {
    const token = `{{${key}}}`;
    const safeVal = typeof val === 'string' ? JSON.stringify(val).slice(1, -1) : String(val);
    text = text.split(token).join(safeVal);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

export function buildT2IWorkflow(params: T2IWorkflowParams): Record<string, unknown> {
  const { comfySettings, capabilities } = params;
  if (comfySettings.imageProfile === 'custom' && comfySettings.customImageWorkflowJson.trim()) {
    return applyCustomWorkflowTemplate(comfySettings.customImageWorkflowJson, {
      PROMPT: params.prompt,
      NEGATIVE_PROMPT: params.negativePrompt,
      WIDTH: params.width,
      HEIGHT: params.height,
      SEED: params.seed,
      STEPS: params.steps ?? 20,
      REF_IMAGE: '',
    });
  }

  const profile = pickImageProfile(comfySettings, capabilities);
  if (profile === 'qwen_image21') {
    return buildQwenImageWorkflow({
      prompt: params.prompt,
      negativePrompt: params.negativePrompt,
      width: params.width,
      height: params.height,
      seed: params.seed,
      filenamePrefix: params.filenamePrefix,
      referenceImageName: params.referenceImageName,
      comfySettings,
      capabilities,
    });
  }

  const ckpt =
    comfySettings.checkpointName || capabilities?.checkpoints[0] || 'sd_xl_base_1.0.safetensors';
  const unet = comfySettings.unetName || capabilities?.unets[0] || 'flux1-schnell-fp8.safetensors';
  const clip1 = comfySettings.clipName1 || capabilities?.clips[0] || 't5xxl_fp8_e4m3fn.safetensors';
  const clip2 = comfySettings.clipName2 || capabilities?.clips[1] || 'clip_l.safetensors';
  const vae = comfySettings.vaeName || capabilities?.vaes[0] || 'ae.safetensors';

  if (profile === 'flux_fp8') {
    const isSchnell = /schnell/i.test(unet);
    return {
      '1': {
        class_type: 'UNETLoader',
        inputs: { unet_name: unet, weight_dtype: 'fp8_e4m3fn' },
      },
      '2': {
        class_type: 'DualCLIPLoader',
        inputs: { clip_name1: clip1, clip_name2: clip2, type: 'flux' },
      },
      '3': {
        class_type: 'VAELoader',
        inputs: { vae_name: vae },
      },
      '4': {
        class_type: 'CLIPTextEncode',
        inputs: { text: params.prompt, clip: ['2', 0] },
      },
      '5': {
        class_type: 'FluxGuidance',
        inputs: { guidance: isSchnell ? 1.0 : 3.5, conditioning: ['4', 0] },
      },
      '6': {
        class_type: 'CLIPTextEncode',
        inputs: { text: '', clip: ['2', 0] },
      },
      '7': {
        class_type: 'EmptySD3LatentImage',
        inputs: { width: params.width, height: params.height, batch_size: 1 },
      },
      '8': {
        class_type: 'KSampler',
        inputs: {
          seed: params.seed,
          steps: params.steps ?? (isSchnell ? 4 : 20),
          cfg: 1.0,
          sampler_name: 'euler',
          scheduler: 'simple',
          denoise: 1.0,
          model: ['1', 0],
          positive: ['5', 0],
          negative: ['6', 0],
          latent_image: ['7', 0],
        },
      },
      '9': {
        class_type: 'VAEDecode',
        inputs: { samples: ['8', 0], vae: ['3', 0] },
      },
      '10': {
        class_type: 'SaveImage',
        inputs: { filename_prefix: params.filenamePrefix, images: ['9', 0] },
      },
    };
  }

  if (profile === 'z_image_turbo') {
    return {
      '1': {
        class_type: 'UNETLoader',
        inputs: { unet_name: unet, weight_dtype: 'fp8_e4m3fn' },
      },
      '2': {
        class_type: 'CLIPLoader',
        inputs: { clip_name: clip1, type: 'lumina2' },
      },
      '3': {
        class_type: 'VAELoader',
        inputs: { vae_name: vae },
      },
      '4': {
        class_type: 'CLIPTextEncode',
        inputs: { text: params.prompt, clip: ['2', 0] },
      },
      '5': {
        class_type: 'CLIPTextEncode',
        inputs: { text: params.negativePrompt, clip: ['2', 0] },
      },
      '6': {
        class_type: 'EmptySD3LatentImage',
        inputs: { width: params.width, height: params.height, batch_size: 1 },
      },
      '7': {
        class_type: 'KSampler',
        inputs: {
          seed: params.seed,
          steps: params.steps ?? 8,
          cfg: 1.0,
          sampler_name: 'res_multistep',
          scheduler: 'simple',
          denoise: 1.0,
          model: ['1', 0],
          positive: ['4', 0],
          negative: ['5', 0],
          latent_image: ['6', 0],
        },
      },
      '8': {
        class_type: 'VAEDecode',
        inputs: { samples: ['7', 0], vae: ['3', 0] },
      },
      '9': {
        class_type: 'SaveImage',
        inputs: { filename_prefix: params.filenamePrefix, images: ['8', 0] },
      },
    };
  }

  // Default SDXL / general Checkpoint workflow (widely compatible)
  return {
    '1': {
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: ckpt },
    },
    '2': {
      class_type: 'CLIPTextEncode',
      inputs: { text: params.prompt, clip: ['1', 1] },
    },
    '3': {
      class_type: 'CLIPTextEncode',
      inputs: { text: params.negativePrompt, clip: ['1', 1] },
    },
    '4': {
      class_type: 'EmptyLatentImage',
      inputs: { width: params.width, height: params.height, batch_size: 1 },
    },
    '5': {
      class_type: 'KSampler',
      inputs: {
        seed: params.seed,
        steps: params.steps ?? 24,
        cfg: 6.5,
        sampler_name: 'dpmpp_2m',
        scheduler: 'karras',
        denoise: 1.0,
        model: ['1', 0],
        positive: ['2', 0],
        negative: ['3', 0],
        latent_image: ['4', 0],
      },
    },
    '6': {
      class_type: 'VAEDecode',
      inputs: { samples: ['5', 0], vae: ['1', 2] },
    },
    '7': {
      class_type: 'SaveImage',
      inputs: { filename_prefix: params.filenamePrefix, images: ['6', 0] },
    },
  };
}

export function buildConsistentKeyframeWorkflow(
  params: ConsistentKeyframeParams,
): Record<string, unknown> {
  const { comfySettings, capabilities, refImageName } = params;
  if (comfySettings.imageProfile === 'custom' && comfySettings.customImageWorkflowJson.trim()) {
    return applyCustomWorkflowTemplate(comfySettings.customImageWorkflowJson, {
      PROMPT: params.prompt,
      NEGATIVE_PROMPT: params.negativePrompt,
      WIDTH: params.width,
      HEIGHT: params.height,
      SEED: params.seed,
      STEPS: params.steps ?? 20,
      REF_IMAGE: refImageName ?? '',
    });
  }

  const profile = pickImageProfile(comfySettings, capabilities);
  if (profile === 'qwen_image21') {
    return buildQwenImageWorkflow({
      ...params,
      referenceImageName: params.refImageName ?? params.referenceImageName,
      referenceImageNames: params.referenceImageNames,
    });
  }

  const mode = comfySettings.faceLockMode;
  const usePulid =
    Boolean(refImageName) &&
    profile === 'flux_fp8' &&
    (mode === 'pulid' || (mode === 'auto' && capabilities?.hasPulid));
  const useKontext =
    Boolean(refImageName) &&
    profile === 'flux_fp8' &&
    (mode === 'kontext' || (mode === 'auto' && capabilities?.hasKontext));

  if (usePulid && refImageName) {
    const base = buildT2IWorkflow(params);
    base['20'] = {
      class_type: 'LoadImage',
      inputs: { image: refImageName },
    };
    base['21'] = {
      class_type: 'PulidFluxModelLoader',
      inputs: { pulid_file: 'pulid_flux_v0.9.1.safetensors' },
    };
    base['22'] = {
      class_type: 'PulidFluxInsightFaceLoader',
      inputs: { provider: 'CUDA' },
    };
    base['23'] = {
      class_type: 'PulidFluxEvaClipLoader',
      inputs: {},
    };
    base['24'] = {
      class_type: 'ApplyPulidFlux',
      inputs: {
        model: ['1', 0],
        pulid_flux: ['21', 0],
        eva_clip: ['23', 0],
        face_analysis: ['22', 0],
        image: ['20', 0],
        weight: 0.85,
        start_at: 0.0,
        end_at: 1.0,
      },
    };
    (base['8'] as { inputs: Record<string, unknown> }).inputs.model = ['24', 0];
    return base;
  }

  if (useKontext && refImageName) {
    const base = buildT2IWorkflow(params);
    base['20'] = {
      class_type: 'LoadImage',
      inputs: { image: refImageName },
    };
    base['21'] = {
      class_type: 'VAEEncode',
      inputs: { pixels: ['20', 0], vae: ['3', 0] },
    };
    base['22'] = {
      class_type: 'ReferenceLatent',
      inputs: { conditioning: ['5', 0], latent: ['21', 0] },
    };
    (base['8'] as { inputs: Record<string, unknown> }).inputs.positive = ['22', 0];
    return base;
  }

  return buildT2IWorkflow(params);
}

export function buildVideoWorkflow(params: VideoWorkflowParams): Record<string, unknown> {
  const { comfySettings, capabilities } = params;
  if (comfySettings.videoProfile === 'custom' && comfySettings.customVideoWorkflowJson.trim()) {
    return applyCustomWorkflowTemplate(comfySettings.customVideoWorkflowJson, {
      PROMPT: params.prompt,
      NEGATIVE_PROMPT: params.negativePrompt,
      REF_IMAGE: params.startImageName,
      END_IMAGE: params.endImageName ?? params.startImageName,
      WIDTH: params.width,
      HEIGHT: params.height,
      SEED: params.seed,
      STEPS: 20,
    });
  }

  const profile = pickVideoProfile(comfySettings, capabilities);
  if (profile === 'minimax_h3') {
    return buildH3I2VWorkflow({
      prompt: params.prompt,
      startImageName: params.startImageName,
      endImageName: params.endImageName,
      width: params.width,
      height: params.height,
      seed: params.seed,
      frameCount: params.frameCount,
      durationSec: params.durationSec,
      filenamePrefix: params.filenamePrefix,
      comfySettings,
      capabilities,
      audioPrompt: params.audioPrompt,
      nativeAudio: params.nativeAudio,
      engineMode: params.engineMode,
      referenceAudioNames: params.referenceAudioNames,
      referenceVideoNames: params.referenceVideoNames,
      audioRelation: params.audioRelation,
      contextWindows: params.contextWindows,
      guideFrames: params.guideFrames,
      guideClipVideoName: params.guideClipVideoName,
      referenceImageNames: params.referenceImageNames,
      windowPrompts: params.windowPrompts,
    });
  }

  const vae = comfySettings.videoVaeName || capabilities?.vaes.find((v) => /wan|ltx/i.test(v)) || 'wan_2.1_vae.safetensors';
  const clip = comfySettings.clipName1 || capabilities?.clips[0] || 'umt5_xxl_fp8_e4m3fn_scaled.safetensors';

  // Safe 16GB VRAM video resolution (480x832 or 832x480)
  const isVertical = params.height > params.width;
  const vWidth = isVertical ? 480 : 832;
  const vHeight = isVertical ? 832 : 480;
  const frames = params.frameCount ?? 77;

  if (profile === 'ltx2_i2v') {
    const model =
      comfySettings.videoModelName ||
      capabilities?.checkpoints.find((c) => /ltx/i.test(c)) ||
      'ltx-2-2b-distilled.safetensors';
    return {
      '1': {
        class_type: 'CheckpointLoaderSimple',
        inputs: { ckpt_name: model },
      },
      '2': {
        class_type: 'CLIPLoader',
        inputs: { clip_name: clip, type: 'ltxv' },
      },
      '3': {
        class_type: 'LoadImage',
        inputs: { image: params.startImageName },
      },
      '4': {
        class_type: 'CLIPTextEncode',
        inputs: { text: params.prompt, clip: ['2', 0] },
      },
      '5': {
        class_type: 'CLIPTextEncode',
        inputs: { text: params.negativePrompt, clip: ['2', 0] },
      },
      '6': {
        class_type: 'LTXVImgToVideo',
        inputs: {
          positive: ['4', 0],
          negative: ['5', 0],
          vae: ['1', 2],
          image: ['3', 0],
          width: vWidth,
          height: vHeight,
          length: frames,
          batch_size: 1,
          strength: 0.9,
        },
      },
      '7': {
        class_type: 'KSampler',
        inputs: {
          seed: params.seed,
          steps: 20,
          cfg: 3.0,
          sampler_name: 'euler',
          scheduler: 'simple',
          denoise: 1.0,
          model: ['1', 0],
          positive: ['6', 0],
          negative: ['6', 1],
          latent_image: ['6', 2],
        },
      },
      '8': {
        class_type: 'VAEDecode',
        inputs: { samples: ['7', 0], vae: ['1', 2] },
      },
      '9': {
        class_type: 'SaveWEBM',
        inputs: {
          filename_prefix: params.filenamePrefix,
          codec: 'vp9',
          fps: 24,
          crf: 22,
          images: ['8', 0],
        },
      },
    };
  }

  // Wan 2.2 TI2V-5B / I2V-14B FP8 native ComfyUI nodes
  const wanModel =
    comfySettings.videoModelName ||
    capabilities?.unets.find((u) => /wan/i.test(u)) ||
    (profile === 'wan22_i2v_fp8'
      ? 'wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors'
      : 'wan2.2_ti2v_5B_fp16.safetensors');

  return {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: wanModel, weight_dtype: 'fp8_e4m3fn' },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: clip, type: 'wan' },
    },
    '3': {
      class_type: 'VAELoader',
      inputs: { vae_name: vae },
    },
    '4': {
      class_type: 'LoadImage',
      inputs: { image: params.startImageName },
    },
    '5': {
      class_type: 'CLIPTextEncode',
      inputs: { text: params.prompt, clip: ['2', 0] },
    },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: { text: params.negativePrompt, clip: ['2', 0] },
    },
    '7': {
      class_type: 'WanImageToVideo',
      inputs: {
        positive: ['5', 0],
        negative: ['6', 0],
        vae: ['3', 0],
        start_image: ['4', 0],
        width: vWidth,
        height: vHeight,
        length: frames,
        batch_size: 1,
      },
    },
    '8': {
      class_type: 'KSampler',
      inputs: {
        seed: params.seed,
        steps: 20,
        cfg: 5.0,
        sampler_name: 'uni_pc',
        scheduler: 'simple',
        denoise: 1.0,
        model: ['1', 0],
        positive: ['7', 0],
        negative: ['7', 1],
        latent_image: ['7', 2],
      },
    },
    '9': {
      class_type: 'VAEDecode',
      inputs: { samples: ['8', 0], vae: ['3', 0] },
    },
    '10': {
      class_type: 'SaveWEBM',
      inputs: {
        filename_prefix: params.filenamePrefix,
        codec: 'vp9',
        fps: 24,
        crf: 22,
        images: ['9', 0],
      },
    },
  };
}
