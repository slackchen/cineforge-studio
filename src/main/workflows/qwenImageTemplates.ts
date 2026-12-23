import type { ComfyCapabilities, EngineSettings } from '../../shared/types';

export interface QwenImageWorkflowParams {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  seed: number;
  steps?: number;
  filenamePrefix: string;
  referenceImageName?: string;
  referenceImageNames?: string[];
  cacheDevice?: 'auto' | 'gpu' | 'cpu' | 'off';
  cacheDtype?: 'default' | 'int8' | 'int4';
  comfySettings: EngineSettings['comfy'];
  capabilities?: ComfyCapabilities | null;
}

/**
 * Qwen-Image 2.1 官方基础路径：25 steps / CFG 1 / euler / simple。
 * 同一权重支持文生图与 <image1> 指令编辑；参考图通过 TextEncodeQwenImage21
 * 和 VAE 进入条件，目标画布仍由 EmptyLatentImage 决定，以支持横版设定页。
 */
export function buildQwenImageWorkflow(params: QwenImageWorkflowParams): Record<string, unknown> {
  const referenceImageNames = Array.from(
    new Set(
      [params.referenceImageName, ...(params.referenceImageNames ?? [])]
        .filter((name): name is string => Boolean(name)),
    ),
  );
  const { comfySettings, capabilities } = params;
  const diffusion =
    comfySettings.unetName ||
    capabilities?.qwenImageModels?.diffusion ||
    'qwen_image_2.1_int8_convrot.safetensors';
  const textEncoder =
    comfySettings.clipName1 ||
    capabilities?.qwenImageModels?.textEncoder ||
    'qwen3vl_8b_int8_convrot.safetensors';
  const vae =
    comfySettings.vaeName ||
    capabilities?.qwenImageModels?.vae ||
    'qwen_image_2.1_vae_bf16.safetensors';

  const prompt = referenceImageNames.length
    ? `已提供 ${referenceImageNames.length} 张参考图。请严格遵循任务正文中对各 <imageN> 参考图用途的分工；未明确分工时，综合保持人物身份、结构、材质和配色一致。按以下要求生成：\n${params.prompt}`
    : params.prompt;

  // 多参考图场景下 ComfyUI 0.49 Dynamic VRAM 的 KVCacheModel (device='auto') 在显存不足时
  // 会因 VBAR 换出与 CUDA Graph 交互导致前缀 K/V 损坏并产出花图/坏图；
  // 含参考图时默认使用 CPU 锁定内存前缀缓存（PoseBranchCache，无损且异步预取几乎无速度损失）。
  const cacheDevice = params.cacheDevice ?? (referenceImageNames.length > 0 ? 'cpu' : 'auto');
  const cacheDtype = params.cacheDtype ?? 'default';

  const graph: Record<string, unknown> = {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: diffusion, weight_dtype: 'default' },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: textEncoder, type: 'qwen_image' },
    },
    '3': {
      class_type: 'VAELoader',
      inputs: { vae_name: vae },
    },
    '4': {
      class_type: 'QwenImage21Cache',
      inputs: { model: ['1', 0], device: cacheDevice, dtype: cacheDtype },
    },
    '6': {
      class_type: 'TextEncodeQwenImage21',
      inputs: {
        clip: ['2', 0],
        prompt,
        negative_prompt: params.negativePrompt,
        resolution: 1024,
        ...(referenceImageNames.length
          ? {
              vae: ['3', 0],
              ...Object.fromEntries(
                referenceImageNames.map((_, index) => [
                  `images.image_${index + 1}`,
                  [`${20 + index}`, 0],
                ]),
              ),
            }
          : {}),
      },
    },
    '7': {
      class_type: 'EmptyLatentImage',
      inputs: { width: params.width, height: params.height, batch_size: 1 },
    },
    '8': {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['6', 1],
        latent_image: ['7', 0],
        seed: params.seed,
        steps: params.steps ?? 25,
        cfg: 1,
        sampler_name: 'euler',
        scheduler: 'simple',
        denoise: 1,
      },
    },
    '9': {
      class_type: 'VAEDecode',
      inputs: { samples: ['8', 0], vae: ['3', 0] },
    },
    '11': {
      class_type: 'SaveImage',
      inputs: {
        images: ['9', 0],
        filename_prefix: params.filenamePrefix || 'cineforge_qwen',
      },
    },
  };

  referenceImageNames.forEach((imageName, index) => {
    graph[String(20 + index)] = {
      class_type: 'LoadImage',
      inputs: { image: imageName },
    };
  });

  return graph;
}
