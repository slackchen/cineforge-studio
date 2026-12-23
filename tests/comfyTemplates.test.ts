import { describe, expect, it } from 'vitest';
import { getDefaultSettings } from '../src/main/services/settingsStore';
import {
  applyCustomWorkflowTemplate,
  buildConsistentKeyframeWorkflow,
  buildT2IWorkflow,
  buildVideoWorkflow,
} from '../src/main/workflows/templates';
import { buildQwenImageWorkflow } from '../src/main/workflows/qwenImageTemplates';

describe('ComfyUI 16GB VRAM Workflow Templates', () => {
  it('builds FLUX FP8 + PuLID face-lock and Wan 2.2 / LTX-2 video workflows', () => {
    const settings = getDefaultSettings('E:\\tmp');
    settings.comfy.imageProfile = 'flux_fp8';
    settings.comfy.faceLockMode = 'pulid';

    const t2i = buildT2IWorkflow({
      prompt: 'cinematic hero',
      negativePrompt: 'blurry',
      width: 768,
      height: 1344,
      seed: 42,
      filenamePrefix: 'cf_test',
      comfySettings: settings.comfy,
    });
    expect((t2i['1'] as { class_type: string }).class_type).toBe('UNETLoader');

    const locked = buildConsistentKeyframeWorkflow({
      prompt: 'cinematic hero in banquet',
      negativePrompt: 'blurry',
      width: 768,
      height: 1344,
      seed: 42,
      filenamePrefix: 'cf_locked',
      comfySettings: settings.comfy,
      refImageName: 'char_ref.png',
    });
    expect((locked['24'] as { class_type: string }).class_type).toBe('ApplyPulidFlux');

    settings.comfy.videoProfile = 'wan22_ti2v_5b';
    const wan = buildVideoWorkflow({
      prompt: 'slow push in',
      negativePrompt: 'blurry',
      startImageName: 'frame.png',
      width: 768,
      height: 1344,
      seed: 42,
      filenamePrefix: 'cf_wan',
      comfySettings: settings.comfy,
    });
    expect((wan['7'] as { class_type: string }).class_type).toBe('WanImageToVideo');

    settings.comfy.videoProfile = 'ltx2_i2v';
    const ltx = buildVideoWorkflow({
      prompt: 'slow push in',
      negativePrompt: 'blurry',
      startImageName: 'frame.png',
      width: 1344,
      height: 768,
      seed: 42,
      filenamePrefix: 'cf_ltx',
      comfySettings: settings.comfy,
    });
    expect((ltx['6'] as { class_type: string }).class_type).toBe('LTXVImgToVideo');
  });

  it('substitutes placeholders safely in custom JSON templates', () => {
    const raw = JSON.stringify({
      '1': { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}', width: '{{WIDTH}}' } },
    });
    const parsed = applyCustomWorkflowTemplate(raw, {
      PROMPT: 'hero "quote" test',
      WIDTH: 768,
    }) as { '1': { inputs: { text: string; width: string } } };
    expect(parsed['1'].inputs.text).toBe('hero "quote" test');
  });

  it('uses CPU prefix cache for Qwen-Image 2.1 multi-reference workflows and auto for pure T2I', () => {
    const settings = getDefaultSettings('E:\\tmp');
    settings.comfy.imageProfile = 'qwen_image21';

    const t2i = buildQwenImageWorkflow({
      prompt: 'cinematic sword tomb',
      negativePrompt: 'blurry',
      width: 896,
      height: 1536,
      seed: 101,
      filenamePrefix: 'cf_qwen_t2i',
      comfySettings: settings.comfy,
    });
    expect(t2i['4']).toEqual({
      class_type: 'QwenImage21Cache',
      inputs: { model: ['1', 0], device: 'auto', dtype: 'default' },
    });

    const refs = [
      'luli-portrait.png',
      'taixu-portrait.png',
      'char_mxq4jm9m_a975-portrait.png',
      'yunjue-portrait.png',
      'sword_tomb-state.png',
    ];
    const multiRef = buildConsistentKeyframeWorkflow({
      prompt: 'multi character cliffhanger',
      negativePrompt: 'blurry',
      width: 896,
      height: 1536,
      seed: 24497,
      steps: 25,
      filenamePrefix: 'cf_qwen_e2-s20',
      comfySettings: settings.comfy,
      referenceImageNames: refs,
    });
    expect(multiRef['4']).toEqual({
      class_type: 'QwenImage21Cache',
      inputs: { model: ['1', 0], device: 'cpu', dtype: 'default' },
    });
    const encoderInputs = (multiRef['6'] as { inputs: Record<string, unknown> }).inputs;
    refs.forEach((name, idx) => {
      const nodeId = String(20 + idx);
      expect(multiRef[nodeId]).toEqual({
        class_type: 'LoadImage',
        inputs: { image: name },
      });
      expect(encoderInputs[`images.image_${idx + 1}`]).toEqual([nodeId, 0]);
    });

    const overridden = buildQwenImageWorkflow({
      prompt: 'override cache test',
      negativePrompt: '',
      width: 896,
      height: 1536,
      seed: 102,
      filenamePrefix: 'cf_qwen_override',
      comfySettings: settings.comfy,
      referenceImageNames: ['a.png'],
      cacheDevice: 'off',
      cacheDtype: 'int8',
    });
    expect(overridden['4']).toEqual({
      class_type: 'QwenImage21Cache',
      inputs: { model: ['1', 0], device: 'off', dtype: 'int8' },
    });
  });
});
