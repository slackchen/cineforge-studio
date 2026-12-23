export type H3RuntimeMirror = 'cn_mirror' | 'official';

export type H3RuntimeComponentGroup =
  | 'h3_core'
  | 'qwen_image_21'
  | 'stable_audio_3'
  | 'h3_ref2va';

export interface H3RuntimeModelSpec {
  id: string;
  group: H3RuntimeComponentGroup;
  label: string;
  /** 相对 ComfyUI models/ 目录的路径（使用 POSIX 分隔符） */
  relPath: string;
  /** ModelScope 仓库（例如 Comfy-Org/MiniMax-H3） */
  modelScopeRepo: string;
  /** HuggingFace 仓库（例如 Comfy-Org/MiniMax-H3） */
  hfRepo: string;
  /** 仓库内文件路径 */
  repoPath: string;
  /** 预期字节数（用于进度展示与防损坏判断） */
  expectedBytes: number;
  /** 最小合法字节数（exactVerify 为 false 时使用） */
  minBytes: number;
  /** true 时要求大小严格等于 expectedBytes */
  exactVerify?: boolean;
  /** 默认是否纳入一键安装 */
  defaultSelected: boolean;
}

export const COMFYUI_GIT_URL = 'https://github.com/comfyanonymous/ComfyUI.git';
export const COMFYUI_ZIP_URL =
  'https://github.com/comfyanonymous/ComfyUI/archive/refs/heads/master.zip';
export const COMFYUI_CN_GIT_MIRROR_URL = 'https://ghfast.top/https://github.com/comfyanonymous/ComfyUI.git';
export const COMFYUI_CN_ZIP_MIRROR_URL =
  'https://ghfast.top/https://github.com/comfyanonymous/ComfyUI/archive/refs/heads/master.zip';

export const UV_WIN_X64_ZIP_URL =
  'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip';
export const UV_WIN_X64_CN_ZIP_URL =
  'https://ghfast.top/https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip';

export const PYTORCH_CU128_INDEX_URL = 'https://download.pytorch.org/whl/cu128';
export const PYPI_OFFICIAL_INDEX_URL = 'https://pypi.org/simple';
export const PYPI_CN_MIRROR_INDEX_URL = 'https://mirrors.aliyun.com/pypi/simple';

export const SHERPA_VERSION = 'v1.13.8';
export const SHERPA_WIN_RELEASE_DIR = `sherpa-onnx-${SHERPA_VERSION}-win-x64-shared-MT-Release`;
export const SHERPA_WIN_RELEASE_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/${SHERPA_VERSION}/${SHERPA_WIN_RELEASE_DIR}.tar.bz2`;
export const SHERPA_SENSEVOICE_MODEL_DIR =
  'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17';
export const SHERPA_SENSEVOICE_MODEL_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${SHERPA_SENSEVOICE_MODEL_DIR}.tar.bz2`;

/**
 * CineForge 新流程（MiniMax H3 + Qwen-Image 2.1 + 可选 Stable Audio 3 / H3 Ref2VA）唯一模型清单。
 * 不包含任何 FLUX / Wan 旧流程模型。
 */
export const H3_MODEL_SPECS: readonly H3RuntimeModelSpec[] = [
  // --- MiniMax H3 Core (5 files) ---
  {
    id: 'h3-fl2va-w6a8',
    group: 'h3_core',
    label: 'MiniMax H3 FL2VA 视频主模型 (W6A8)',
    relPath: 'diffusion_models/minimax_h3_fl2va_pruned_w6a8.safetensors',
    modelScopeRepo: 'Comfy-Org/MiniMax-H3',
    hfRepo: 'Comfy-Org/MiniMax-H3',
    repoPath: 'diffusion_models/minimax_h3_fl2va_pruned_w6a8.safetensors',
    expectedBytes: 15_983_746_636,
    minBytes: 15_500_000_000,
    defaultSelected: true,
  },
  {
    id: 'h3-qwen3vl-32b',
    group: 'h3_core',
    label: 'Qwen3-VL 32B H3 文本编码器 (NVFP4/AWQ)',
    relPath: 'text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
    modelScopeRepo: 'Comfy-Org/MiniMax-H3',
    hfRepo: 'Comfy-Org/MiniMax-H3',
    repoPath: 'text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
    expectedBytes: 15_687_142_551,
    minBytes: 15_000_000_000,
    defaultSelected: true,
  },
  {
    id: 'h3-video-vae',
    group: 'h3_core',
    label: 'MiniMax H3 视频 VAE (INT8 ConvRot)',
    relPath: 'vae/minimax_h3_video_vae_int8_convrot.safetensors',
    modelScopeRepo: 'Comfy-Org/MiniMax-H3',
    hfRepo: 'Comfy-Org/MiniMax-H3',
    repoPath: 'vae/minimax_h3_video_vae_int8_convrot.safetensors',
    expectedBytes: 2_811_065_184,
    minBytes: 2_600_000_000,
    defaultSelected: true,
  },
  {
    id: 'h3-audio-vae',
    group: 'h3_core',
    label: 'MiniMax H3 原生音频 VAE (FP32)',
    relPath: 'vae/minimax_h3_audio_vae_fp32.safetensors',
    modelScopeRepo: 'Comfy-Org/MiniMax-H3',
    hfRepo: 'Comfy-Org/MiniMax-H3',
    repoPath: 'vae/minimax_h3_audio_vae_fp32.safetensors',
    expectedBytes: 605_254_808,
    minBytes: 550_000_000,
    defaultSelected: true,
  },
  {
    id: 'h3-turbo-lora',
    group: 'h3_core',
    label: 'MiniMax H3 8步加速 LoRA (BF16)',
    relPath: 'loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
    modelScopeRepo: 'Comfy-Org/MiniMax-H3',
    hfRepo: 'Comfy-Org/MiniMax-H3',
    repoPath: 'loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
    expectedBytes: 1_956_193_000,
    minBytes: 1_800_000_000,
    defaultSelected: true,
  },

  // --- Qwen-Image 2.1 (3 files) ---
  {
    id: 'qwen21-diffusion',
    group: 'qwen_image_21',
    label: 'Qwen-Image 2.1 主模型 (INT8 ConvRot)',
    relPath: 'diffusion_models/qwen_image_2.1_int8_convrot.safetensors',
    modelScopeRepo: 'Comfy-Org/Qwen-Image-2.1',
    hfRepo: 'Comfy-Org/Qwen-Image-2.1',
    repoPath: 'diffusion_models/qwen_image_2.1_int8_convrot.safetensors',
    expectedBytes: 7_256_783_064,
    minBytes: 7_256_783_064,
    exactVerify: true,
    defaultSelected: true,
  },
  {
    id: 'qwen21-qwen3vl-8b',
    group: 'qwen_image_21',
    label: 'Qwen3-VL 8B 图像编码器 (INT8 ConvRot)',
    relPath: 'text_encoders/qwen3vl_8b_int8_convrot.safetensors',
    modelScopeRepo: 'Comfy-Org/Qwen-Image-2.1',
    hfRepo: 'Comfy-Org/Qwen-Image-2.1',
    repoPath: 'text_encoders/qwen3vl_8b_int8_convrot.safetensors',
    expectedBytes: 9_350_798_360,
    minBytes: 9_350_798_360,
    exactVerify: true,
    defaultSelected: true,
  },
  {
    id: 'qwen21-vae',
    group: 'qwen_image_21',
    label: 'Qwen-Image 2.1 VAE (BF16)',
    relPath: 'vae/qwen_image_2.1_vae_bf16.safetensors',
    modelScopeRepo: 'Comfy-Org/Qwen-Image-2.1',
    hfRepo: 'Comfy-Org/Qwen-Image-2.1',
    repoPath: 'vae/qwen_image_2.1_vae_bf16.safetensors',
    expectedBytes: 675_509_688,
    minBytes: 675_509_688,
    exactVerify: true,
    defaultSelected: true,
  },

  // --- Optional: Stable Audio 3 Medium (2 files) ---
  {
    id: 'sa3-medium-ckpt',
    group: 'stable_audio_3',
    label: 'Stable Audio 3 Medium 配乐主模型',
    relPath: 'checkpoints/stable_audio_3_medium.safetensors',
    modelScopeRepo: 'Comfy-Org/stable-audio-3',
    hfRepo: 'Comfy-Org/stable-audio-3',
    repoPath: 'checkpoints/stable_audio_3_medium.safetensors',
    expectedBytes: 9_222_116_660,
    minBytes: 9_000_000_000,
    defaultSelected: false,
  },
  {
    id: 'sa3-t5gemma',
    group: 'stable_audio_3',
    label: 'Stable Audio 3 T5Gemma 文本编码器',
    relPath: 'text_encoders/t5gemma_b_b_ul2.safetensors',
    modelScopeRepo: 'Comfy-Org/stable-audio-3',
    hfRepo: 'Comfy-Org/stable-audio-3',
    repoPath: 'text_encoders/t5gemma_b_b_ul2.safetensors',
    expectedBytes: 1_187_264_003,
    minBytes: 1_000_000_000,
    defaultSelected: false,
  },

  // --- Optional: MiniMax H3 Ref2VA (1 file) ---
  {
    id: 'h3-ref2va-w6a8',
    group: 'h3_ref2va',
    label: 'MiniMax H3 Ref2VA 多参考视频主模型 (W6A8)',
    relPath: 'diffusion_models/minimax_h3_ref2va_pruned_w6a8.safetensors',
    modelScopeRepo: 'Comfy-Org/MiniMax-H3',
    hfRepo: 'Comfy-Org/MiniMax-H3',
    repoPath: 'diffusion_models/minimax_h3_ref2va_pruned_w6a8.safetensors',
    expectedBytes: 15_983_746_636,
    minBytes: 14_500_000_000,
    defaultSelected: false,
  },
];

export function resolveModelDownloadUrls(
  spec: H3RuntimeModelSpec,
  mirror: H3RuntimeMirror,
): string[] {
  const modelScopeUrl = `https://modelscope.cn/models/${spec.modelScopeRepo}/resolve/master/${spec.repoPath}`;
  const hfMirrorUrl = `https://hf-mirror.com/${spec.hfRepo}/resolve/main/${spec.repoPath}`;
  const hfOfficialUrl = `https://huggingface.co/${spec.hfRepo}/resolve/main/${spec.repoPath}`;

  if (mirror === 'cn_mirror') {
    return [modelScopeUrl, hfMirrorUrl, hfOfficialUrl];
  }
  return [hfOfficialUrl, hfMirrorUrl, modelScopeUrl];
}

export function resolveGithubArchiveUrls(officialUrl: string, mirror: H3RuntimeMirror): string[] {
  const proxiedUrl = `https://ghfast.top/${officialUrl}`;
  return mirror === 'cn_mirror' ? [proxiedUrl, officialUrl] : [officialUrl, proxiedUrl];
}

export function formatBytesGiB(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.00 GiB';
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function isModelFileComplete(currentBytes: number, spec: H3RuntimeModelSpec): boolean {
  if (!Number.isFinite(currentBytes) || currentBytes <= 0) return false;
  if (spec.exactVerify) {
    return currentBytes === spec.expectedBytes;
  }
  // 允许略大于预期值但防止截断或明显异常
  return currentBytes >= spec.minBytes && currentBytes <= spec.expectedBytes * 1.05;
}

export function getGroupModels(group: H3RuntimeComponentGroup): H3RuntimeModelSpec[] {
  return H3_MODEL_SPECS.filter((m) => m.group === group);
}

export function calculateModelsTotalBytes(specs: readonly H3RuntimeModelSpec[]): number {
  return specs.reduce((sum, spec) => sum + spec.expectedBytes, 0);
}
