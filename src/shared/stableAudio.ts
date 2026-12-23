import type { CanonicalMusicMood } from './types';

export const STABLE_AUDIO_MEDIUM_CHECKPOINT = 'stable_audio_3_medium.safetensors';
export const STABLE_AUDIO_T5_ENCODER = 't5gemma_b_b_ul2.safetensors';

const MOOD_PROMPTS: Record<string, string> = {
  fate_mystery:
    'mysterious xianxia destiny, cold airy pads, sparse guzheng and low strings, ancient prophecy, restrained suspense, wide cinematic space',
  sect_oppression:
    'oppressive cultivation sect atmosphere, deep drone, slow ominous strings, distant ritual percussion, authoritarian tension, dark Chinese fantasy',
  sorrow_defiance:
    'sorrowful yet defiant Chinese fantasy theme, emotional erhu-like lead, fragile piano and swelling strings, grief turning into unbroken resolve',
  awakening_awe:
    'awe-inspiring immortal awakening, luminous orchestral pads, ethereal choir-like synth texture, slow powerful crescendo, heavenly gate opening, majestic but no vocals',
  battle_action:
    'intense xianxia battle instrumental, driving taiko-like percussion, aggressive low strings and brass, rhythmic martial tension, no trailer sound effects',
  calm_emotion:
    'quiet emotional Chinese fantasy cue, soft guzheng, gentle piano and warm strings, tender, reflective, sparse melody',
  daily_light:
    'light everyday xianxia slice-of-life music, airy woodwinds, plucked strings, gentle percussion, warm and natural',
  custom: 'cinematic Chinese fantasy instrumental atmosphere',
};

export interface BuildMusicPromptOptions {
  moodId?: string | null;
  userPrompt?: string | null;
  context?: string | null;
}

export function buildAtmosphereMusicPrompt({ moodId, userPrompt, context }: BuildMusicPromptOptions): string {
  const mood = MOOD_PROMPTS[(moodId ?? 'custom') as CanonicalMusicMood] ?? MOOD_PROMPTS.custom;
  const parts = [
    userPrompt?.trim(),
    context?.trim(),
    mood,
    'seamless instrumental film score bed, stable tempo and dynamics, coherent phrasing, no vocals, no narration, no dialogue, no hard cuts, no sound effects',
  ].filter(Boolean);
  return parts.join('. ').replace(/\.\.+/g, '.').slice(0, 1800);
}

export function clampMusicDurationSec(value: number | undefined, maxDurationSec = 60): number {
  if (!Number.isFinite(value)) return 30;
  return Math.min(maxDurationSec, Math.max(8, Math.round(value as number)));
}

export interface StableAudioWorkflowOptions {
  prompt: string;
  durationSec: number;
  seed: number;
  checkpointName?: string;
  textEncoderName?: string;
  filenamePrefix: string;
  steps?: number;
  cfg?: number;
  samplerName?: string;
  scheduler?: string;
}

/**
 * Stable Audio 3 ComfyUI API graph.
 * 节点顺序对应官方 audio_stable_audio_3_medium 模板的最小可执行链路：
 * Checkpoint + T5/Gemma CLIP -> 正负提示词 -> EmptyLatentAudio -> LCM KSampler -> Audio VAE -> MP3。
 */
export function buildStableAudioWorkflow(options: StableAudioWorkflowOptions): Record<string, unknown> {
  const duration = clampMusicDurationSec(options.durationSec);
  const seed = Number.isInteger(options.seed) ? options.seed >>> 0 : Math.floor(Math.random() * 2 ** 31);
  return {
    '10': {
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: options.checkpointName || STABLE_AUDIO_MEDIUM_CHECKPOINT },
    },
    '11': {
      class_type: 'CLIPLoader',
      inputs: {
        clip_name: options.textEncoderName || STABLE_AUDIO_T5_ENCODER,
        type: 'stable_audio',
      },
    },
    '20': {
      class_type: 'CLIPTextEncode',
      inputs: { text: options.prompt, clip: ['11', 0] },
    },
    '21': {
      class_type: 'CLIPTextEncode',
      inputs: { text: '', clip: ['11', 0] },
    },
    '30': {
      class_type: 'EmptyLatentAudio',
      inputs: { seconds: duration, batch_size: 1 },
    },
    '40': {
      class_type: 'KSampler',
      inputs: {
        model: ['10', 0],
        seed,
        steps: options.steps ?? 8,
        cfg: options.cfg ?? 1,
        sampler_name: options.samplerName ?? 'lcm',
        scheduler: options.scheduler ?? 'simple',
        positive: ['20', 0],
        negative: ['21', 0],
        latent_image: ['30', 0],
        denoise: 1,
      },
    },
    '50': {
      class_type: 'VAEDecodeAudio',
      inputs: { samples: ['40', 0], vae: ['10', 2] },
    },
    '60': {
      class_type: 'SaveAudioMP3',
      inputs: {
        audio: ['50', 0],
        filename_prefix: options.filenamePrefix,
        quality: 'V0',
      },
    },
  };
}
