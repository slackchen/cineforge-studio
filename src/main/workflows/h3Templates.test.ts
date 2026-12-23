import { describe, expect, it } from 'vitest';
import type { EngineSettings } from '../../shared/types';
import { buildH3I2VWorkflow, h3FrameLength } from './h3Templates';
import { buildVideoWorkflow } from './templates';
import { buildQwenImageWorkflow } from './qwenImageTemplates';

const comfy = {
  h3: {
    profile: 'draft',
    timeoutMin: 60,
    externalDialogue: true,
    refImageSize: 'match',
  },
} as unknown as EngineSettings['comfy'];

describe('h3FrameLength', () => {
  it('aligns to the 17k+5 grid and keeps a 124-frame minimum', () => {
    expect(h3FrameLength(5)).toBe(124);
    expect(h3FrameLength(3)).toBe(124);
    expect(h3FrameLength(10)).toBe(243);
  });
});

describe('buildH3I2VWorkflow', () => {
  it('builds the draft turbo I2V graph without H3 native dialogue', () => {
    const graph = buildH3I2VWorkflow({
      prompt: '云绝抬眼，断剑微鸣',
      startImageName: 's07.png',
      seed: 42,
      durationSec: 4,
      filenamePrefix: 'cf_h3_s07',
      comfySettings: comfy,
    });

    expect(graph['20']).toMatchObject({
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: expect.objectContaining({
        width: 480,
        height: 864,
        length: 124,
        first_frame: ['10', 0],
      }),
    });
    expect(graph['2']).toMatchObject({ inputs: { type: 'minimax' } });
    expect(graph['11']).toMatchObject({ class_type: 'LoraLoaderModelOnly' });
    expect(graph['32']).toMatchObject({
      inputs: expect.objectContaining({ scheduler: 'simple', steps: 8 }),
    });
    expect(graph['42']).toMatchObject({ class_type: 'SaveVideo' });
    expect(String((graph['20'] as { inputs: { prompt: string } }).inputs.prompt)).toContain(
      '不生成需要辨识的人物对白',
    );
  });

  it('uses the final profile at 768x1344 and 20 steps without turbo LoRA', () => {
    const finalComfy = {
      ...comfy,
      h3: { ...comfy.h3, profile: 'final' as const },
    };
    const graph = buildH3I2VWorkflow({
      prompt: '太虚宣判',
      startImageName: 's06.png',
      seed: 7,
      filenamePrefix: 'cf_h3_s06',
      comfySettings: finalComfy,
    });

    expect(graph['11']).toBeUndefined();
    expect(graph['20']).toMatchObject({
      inputs: expect.objectContaining({ width: 768, height: 1344, length: 124 }),
    });
    expect(graph['32']).toMatchObject({ inputs: expect.objectContaining({ steps: 20 }) });
  });
});

describe('buildQwenImageWorkflow', () => {
  it('flattens one identity reference into image_1 and routes VAE into the encoder', () => {
    const graph = buildQwenImageWorkflow({
      prompt: '角色三视图',
      negativePrompt: '无武器',
      width: 1600,
      height: 928,
      seed: 9,
      filenamePrefix: 'yunjue-turnaround',
      referenceImageName: 'yunjue-portrait.png',
      comfySettings: {
        unetName: '',
        clipName1: '',
        vaeName: '',
      } as unknown as EngineSettings['comfy'],
    });

    expect(graph['4']).toMatchObject({
      class_type: 'QwenImage21Cache',
      inputs: expect.objectContaining({ device: 'cpu', dtype: 'default' }),
    });
    expect(graph['20']).toMatchObject({
      class_type: 'LoadImage',
      inputs: { image: 'yunjue-portrait.png' },
    });
    expect(graph['6']).toMatchObject({
      class_type: 'TextEncodeQwenImage21',
      inputs: expect.objectContaining({
        'images.image_1': ['20', 0],
        vae: ['3', 0],
      }),
    });
    expect(graph['7']).toMatchObject({
      inputs: expect.objectContaining({ width: 1600, height: 928 }),
    });
    expect(graph['8']).toMatchObject({
      inputs: expect.objectContaining({
        steps: 25,
        cfg: 1,
        sampler_name: 'euler',
        scheduler: 'simple',
      }),
    });
  });
});

describe('H3 clip_guide and Ref2VA dual-track graphs', () => {
  it('wires 22-frame AddGuide video+audio clip at frame 0 without colliding first_frame', () => {
    const graph = buildH3I2VWorkflow({
      prompt: 'integrated_multimodal_description: [Shot 1] Wide cliff arena.',
      startImageName: 's02.png',
      guideClipVideoName: 's01_tail_22f.mp4',
      guideFrames: [{ imageName: 's02.png', frameIdx: 22 }],
      width: 1344,
      height: 768,
      seed: 123,
      durationSec: 13.5,
      nativeAudio: true,
      filenamePrefix: 'cf_h3_s02',
      comfySettings: comfy,
    });

    expect(graph['10']).toBeUndefined();
    expect((graph['20'] as { inputs: Record<string, unknown> }).inputs.first_frame).toBeUndefined();
    expect(graph['4']).toMatchObject({ class_type: 'VAELoader' });
    expect(graph['75']).toMatchObject({
      class_type: 'LoadVideo',
      inputs: { file: 's01_tail_22f.mp4' },
    });
    expect(graph['85']).toMatchObject({
      class_type: 'GetVideoComponents',
      inputs: { video: ['75', 0] },
    });
    expect(graph['21']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: expect.objectContaining({
        positive: ['20', 0],
        latent: ['20', 1],
        frame_idx: 0,
        vae: ['3', 0],
        audio_vae: ['4', 0],
        image: ['85', 0],
        audio: ['85', 1],
      }),
    });
    expect(graph['22']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: expect.objectContaining({
        positive: ['21', 0],
        frame_idx: 22,
        image: ['60', 0],
      }),
    });
    expect((graph['33'] as { inputs: { conditioning: unknown } }).inputs.conditioning).toEqual(['22', 0]);
  });

  it('wires multiple Ref2VA reference images and switches BlockSparseAttention sink to text_and_audio', () => {
    const graph = buildH3I2VWorkflow({
      prompt: 'subject_definitions: <Picture 1> actor A',
      startImageName: 'yunjue-portrait.png',
      referenceImageNames: ['luli-portrait.png', 'wensword-north.png'],
      width: 1344,
      height: 768,
      seed: 99,
      durationSec: 12,
      engineMode: 'r2v',
      sparseAttention: { method: 'spark-attn', keepPercent: 25 },
      filenamePrefix: 'cf_r2v_s02',
      comfySettings: comfy,
    });

    expect(graph['20']).toMatchObject({
      class_type: 'MiniMaxH3ReferenceToVideo',
      inputs: expect.objectContaining({
        ref_image_0: ['10', 0],
        ref_image_1: ['150', 0],
        ref_image_2: ['151', 0],
      }),
    });
    expect(graph['150']).toMatchObject({
      class_type: 'LoadImage',
      inputs: { image: 'luli-portrait.png' },
    });
    expect(graph['151']).toMatchObject({
      class_type: 'LoadImage',
      inputs: { image: 'wensword-north.png' },
    });
    expect(graph['14']).toMatchObject({
      class_type: 'BlockSparseAttention',
      inputs: expect.objectContaining({
        sink_conditioning: 'text_and_audio',
      }),
    });
  });

  it('forwards endImageName through buildVideoWorkflow and chains 4 AddGuide anchors cleanly', () => {
    const endGraph = buildVideoWorkflow({
      prompt: 'integrated_multimodal_description: [Shot 1] Wide shot.',
      negativePrompt: '',
      startImageName: 's05.png',
      endImageName: 's05-end.png',
      width: 1344,
      height: 768,
      seed: 12,
      durationSec: 13,
      filenamePrefix: 'cf_s05_end',
      comfySettings: { ...comfy, videoProfile: 'minimax_h3' as const },
    });
    expect(endGraph['13']).toMatchObject({
      class_type: 'LoadImage',
      inputs: { image: 's05-end.png' },
    });
    expect((endGraph['20'] as { inputs: Record<string, unknown> }).inputs.last_frame).toEqual(['13', 0]);

    const chainGraph = buildH3I2VWorkflow({
      prompt: 'integrated_multimodal_description: [Shot 1] Live-action scene.',
      startImageName: 's02.png',
      guideClipVideoName: 's01_tail_22f.mp4',
      guideFrames: [
        { imageName: 's02.png', frameIdx: 22 },
        { imageName: 's02-sub2.png', frameIdx: 104 },
        { imageName: 's02-sub3.png', frameIdx: 228 },
      ],
      width: 1344,
      height: 768,
      seed: 77,
      durationSec: 13.9,
      nativeAudio: true,
      filenamePrefix: 'cf_h3_4guide',
      comfySettings: comfy,
    });
    expect(chainGraph['21']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: expect.objectContaining({ positive: ['20', 0], frame_idx: 0 }),
    });
    expect(chainGraph['22']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: expect.objectContaining({ positive: ['21', 0], frame_idx: 22 }),
    });
    expect(chainGraph['23']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: expect.objectContaining({ positive: ['22', 0], frame_idx: 104 }),
    });
    expect(chainGraph['24']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: expect.objectContaining({ positive: ['23', 0], frame_idx: 228 }),
    });
    expect((chainGraph['33'] as { inputs: { conditioning: unknown } }).inputs.conditioning).toEqual(['24', 0]);
  });
});
