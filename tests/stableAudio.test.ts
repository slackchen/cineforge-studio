import { describe, expect, it } from 'vitest';
import {
  buildAtmosphereMusicPrompt,
  buildStableAudioWorkflow,
  clampMusicDurationSec,
  STABLE_AUDIO_MEDIUM_CHECKPOINT,
  STABLE_AUDIO_T5_ENCODER,
} from '../src/shared/stableAudio';

describe('stable audio prompt', () => {
  it('builds mood-specific instrumental prompt and preserves user instruction', () => {
    const prompt = buildAtmosphereMusicPrompt({
      moodId: 'sect_oppression',
      userPrompt: '低沉古琴与远处鼓声',
      context: 's04 陆离逼问剑令',
    });

    expect(prompt).toContain('低沉古琴');
    expect(prompt).toContain('s04');
    expect(prompt).toMatch(/oppressive|cultivation sect/i);
    expect(prompt).toContain('no vocals');
  });

  it('falls back to cinematic custom mood', () => {
    const prompt = buildAtmosphereMusicPrompt({ moodId: 'unknown_mood' });
    expect(prompt).toContain('cinematic Chinese fantasy');
  });
});

describe('stable audio workflow', () => {
  it('clamps duration into model-safe range', () => {
    expect(clampMusicDurationSec(1)).toBe(8);
    expect(clampMusicDurationSec(999, 60)).toBe(60);
    expect(clampMusicDurationSec(32)).toBe(32);
  });

  it('creates connected Stable Audio 3 API graph', () => {
    const workflow = buildStableAudioWorkflow({
      prompt: 'dark sect atmosphere',
      durationSec: 18,
      seed: 12345,
      filenamePrefix: 'cineforge/test',
    }) as Record<string, any>;

    expect(workflow['10']).toMatchObject({
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: STABLE_AUDIO_MEDIUM_CHECKPOINT },
    });
    expect(workflow['11']).toMatchObject({
      class_type: 'CLIPLoader',
      inputs: { clip_name: STABLE_AUDIO_T5_ENCODER, type: 'stable_audio' },
    });
    expect(workflow['30'].inputs.seconds).toBe(18);
    expect(workflow['40'].inputs).toMatchObject({
      seed: 12345,
      steps: 8,
      cfg: 1,
      sampler_name: 'lcm',
      scheduler: 'simple',
      positive: ['20', 0],
      negative: ['21', 0],
      latent_image: ['30', 0],
    });
    expect(workflow['50'].inputs.vae).toEqual(['10', 2]);
    expect(workflow['60']).toMatchObject({
      class_type: 'SaveAudioMP3',
      inputs: { audio: ['50', 0], filename_prefix: 'cineforge/test', quality: 'V0' },
    });
  });
});
