import { describe, expect, it } from 'vitest';
import { buildH3AudioPrompt } from '../src/shared/h3AudioPrompt';
import {
  alignH3FrameLength,
  buildH3ContextWindowPlan,
  computeH3ContextWindows,
  estimateH3ContextWindowCount,
  planH3Continuity,
  resolveH3ContextTriggerFrames,
  resolveH3ContextWindowPlanForFrames,
} from '../src/shared/h3Continuity';
import { buildH3I2VWorkflow, h3FrameLength } from '../src/main/workflows/h3Templates';
import type { ComfyCapabilities, DramaProject, ShotTake } from '../src/shared/types';

function makeProject(transitionIn: 'cut' | 'fade' = 'cut'): DramaProject {
  return {
    genre: 'xianxia',
    shots: [
      {
        id: 's06',
        index: 6,
        locationId: 'cliff',
        transitionIn: 'cut',
        title: '宣判',
        visualDescriptionZh: '',
        visualPromptEn: '',
        negativePromptEn: '',
        takes: [],
        status: 'ready',
      },
      {
        id: 's07',
        index: 7,
        locationId: 'cliff',
        transitionIn,
        title: '不服',
        visualDescriptionZh: '',
        visualPromptEn: '',
        negativePromptEn: '',
        takes: [],
        status: 'draft',
      },
    ],
    characters: [],
  } as unknown as DramaProject;
}

const previousTake = {
  id: 'take-prev',
  kind: 'video',
  mediaPath: 'shots/s06.mp4',
  seed: 1,
  engineUsed: 'minimax_h3_i2v',
  promptSnapshot: '',
  createdAt: '',
  nativeAudio: true,
} as ShotTake;

const r2vCaps = {
  reachable: true,
  h3Models: {
    ref2va: 'ref2va.safetensors',
    textEncoder: 'text.safetensors',
    videoVae: 'video.safetensors',
    audioVae: 'audio.safetensors',
    r2vReady: true,
  },
  h3Features: {
    r2v: true,
    addGuide: true,
    contextWindows: true,
    audioDecode: true,
    lastFrame: true,
  },
} as unknown as ComfyCapabilities;

describe('planH3Continuity', () => {
  it('uses R2V audio reference for a continuous hard cut when ready', () => {
    const plan = planH3Continuity({
      project: makeProject(),
      shotIndex: 1,
      generationAudioMode: 'native',
      preference: 'auto',
      capabilities: r2vCaps,
      previousTake,
      previousMediaAvailable: true,
    });

    expect(plan.mode).toBe('audio_reference');
    expect(plan.useR2V).toBe(true);
    expect(plan.relation).toBe('reference');
    expect(plan.previousMediaRelPath).toBe('shots/s06.mp4');
    expect(plan.meta.continuity).toBe('audio_reference');
  });

  it('uses a short previous-tail video and keyframe bridge for seamless cuts', () => {
    const project = makeProject();
    project.shots[1].bridgeWithPrevious = true;

    const plan = planH3Continuity({
      project,
      shotIndex: 1,
      generationAudioMode: 'native',
      preference: 'auto',
      capabilities: r2vCaps,
      previousTake,
      previousMediaAvailable: true,
      previousVideoAvailable: true,
    });

    expect(plan.mode).toBe('seamless_bridge');
    expect(plan.useR2V).toBe(true);
    expect(plan.bridgeTailSec).toBe(2);
    expect(plan.previousVideoRelPath).toBe('shots/s06.mp4');
    expect(plan.meta.continuity).toBe('seamless_bridge');
  });

  it('degrades bridge planning when the previous video is unavailable', () => {
    const project = makeProject();
    project.shots[1].bridgeWithPrevious = true;

    const plan = planH3Continuity({
      project,
      shotIndex: 1,
      generationAudioMode: 'native',
      preference: 'auto',
      capabilities: r2vCaps,
      previousTake,
      previousMediaAvailable: true,
      previousVideoAvailable: false,
    });

    expect(plan.mode).toBe('audio_reference');
    expect(plan.warnings.join(' ')).toContain('视频母带');
  });

  it('degrades to prompt continuity when Ref2VA is unavailable without blocking preview', () => {
    const caps = {
      ...r2vCaps,
      h3Models: { ...r2vCaps.h3Models, ref2va: undefined, r2vReady: false },
      h3Features: { ...r2vCaps.h3Features, r2v: false },
    } as unknown as ComfyCapabilities;

    const plan = planH3Continuity({
      project: makeProject(),
      shotIndex: 1,
      generationAudioMode: 'native',
      preference: 'auto',
      capabilities: caps,
      previousTake,
      previousMediaAvailable: true,
    });

    expect(plan.mode).toBe('prompt');
    expect(plan.useR2V).toBe(false);
    expect(plan.warnings).toHaveLength(0);
  });

  it('warns when explicit reference preference cannot be executed', () => {
    const plan = planH3Continuity({
      project: makeProject(),
      shotIndex: 1,
      generationAudioMode: 'native',
      preference: 'reference',
      capabilities: null,
      previousTake,
      previousMediaAvailable: true,
    });

    expect(plan.mode).toBe('prompt');
    expect(plan.warnings.join(' ')).toContain('Ref2VA');
  });

  it('does not force music continuity across a scene-changing transition', () => {
    const plan = planH3Continuity({
      project: makeProject('fade'),
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: r2vCaps,
      previousTake,
      previousMediaAvailable: true,
    });

    expect(plan.mode).toBe('independent');
    expect(plan.useR2V).toBe(false);
  });

  it('respects explicit independent mode and post-dub routing', () => {
    const independent = planH3Continuity({
      project: makeProject(),
      shotIndex: 1,
      generationAudioMode: 'native',
      preference: 'independent',
      capabilities: r2vCaps,
      previousTake,
      previousMediaAvailable: true,
    });
    const postDub = planH3Continuity({
      project: makeProject(),
      shotIndex: 1,
      generationAudioMode: 'post_dub',
      capabilities: r2vCaps,
      previousTake,
      previousMediaAvailable: true,
    });

    expect(independent.mode).toBe('independent');
    expect(postDub.mode).toBe('independent');
  });

  it('uses context windows only for long non-hard-cut continuous generation', () => {
    const project = makeProject('fade');
    project.shots[1].durationSec = 18;
    const plan = planH3Continuity({
      project,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: r2vCaps,
      durationSec: 18,
      frameCount: 446,
    });

    expect(plan.mode).toBe('context_window');
    expect(plan.contextWindows).toMatchObject({
      contextLength: 158,
      contextOverlap: 39,
      fuseMethod: 'pyramid',
      freeNoise: false,
      sequentialRatio: 0.5,
      carryFrames: 22,
    });
  });

  it('uses VRAM-aware context window trigger across all continuity modes without changing short shots', () => {
    const lowVramCaps = {
      ...r2vCaps,
      vramTotalMB: 16310,
      h3Features: { ...r2vCaps.h3Features, contextWindowsSequential: true },
    } as unknown as ComfyCapabilities;
    const highVramCaps = {
      ...r2vCaps,
      vramTotalMB: 24576,
      h3Features: { ...r2vCaps.h3Features, contextWindowsSequential: true },
    } as unknown as ComfyCapabilities;

    expect(resolveH3ContextTriggerFrames(lowVramCaps)).toBe(158);
    expect(resolveH3ContextTriggerFrames(highVramCaps)).toBe(362);
    expect(resolveH3ContextTriggerFrames(null)).toBe(158);

    // Short shots (<= 158 frames) stay single-pass on 16GB VRAM
    const shortProject = makeProject('cut');
    shortProject.shots[1].transitionIn = 'coherent';
    shortProject.shots[1].durationSec = 4.6; // +2s = 6.6s -> 158 frames
    const shortCoherent = planH3Continuity({
      project: shortProject,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: lowVramCaps,
      previousTake,
      previousVideoAvailable: true,
    });
    expect(shortCoherent.mode).toBe('coherent_transition');
    expect(shortCoherent.useContextWindows).toBe(false);
    expect(shortCoherent.contextWindows).toBeUndefined();

    // Long coherent shot (e2-s04: 8.2s + 2s = 10.2s -> 260 frames) enables context windows on 16GB
    const longCoherentProj = makeProject('cut');
    longCoherentProj.shots[1].transitionIn = 'coherent';
    longCoherentProj.shots[1].durationSec = 8.2;
    const longCoherentLow = planH3Continuity({
      project: longCoherentProj,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: lowVramCaps,
      previousTake,
      previousVideoAvailable: true,
    });
    expect(longCoherentLow.mode).toBe('coherent_transition');
    expect(longCoherentLow.useContextWindows).toBe(true);
    expect(longCoherentLow.meta.contextWindows).toBe(true);
    expect(longCoherentLow.contextWindows).toMatchObject({
      contextLength: 158,
      contextOverlap: 39,
      sequentialRatio: 0.5,
      carryFrames: 22,
    });

    // Same 260f shot stays single-pass on 24GB VRAM
    const longCoherentHigh = planH3Continuity({
      project: longCoherentProj,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: highVramCaps,
      previousTake,
      previousVideoAvailable: true,
    });
    expect(longCoherentHigh.useContextWindows).toBe(false);

    // Same-scene hard cut (prompt mode, no R2V) still enables context windows on long shots (e2-s05 209f, e2-s20 328f)
    const noR2vLowCaps = {
      ...lowVramCaps,
      h3Models: { ...lowVramCaps.h3Models, ref2va: undefined, r2vReady: false },
      h3Features: { ...lowVramCaps.h3Features, r2v: false },
    } as unknown as ComfyCapabilities;
    const hardCutProj = makeProject('cut');
    hardCutProj.shots[1].durationSec = 8.4; // 209 frames
    const promptLong = planH3Continuity({
      project: hardCutProj,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: noR2vLowCaps,
      previousTake,
      previousMediaAvailable: true,
    });
    expect(promptLong.mode).toBe('prompt');
    expect(promptLong.useContextWindows).toBe(true);
    expect(promptLong.meta.contextWindows).toBe(true);

    hardCutProj.shots[1].durationSec = 13.4; // 328 frames
    const e2s20 = planH3Continuity({
      project: hardCutProj,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: noR2vLowCaps,
      previousTake,
      previousMediaAvailable: true,
    });
    expect(e2s20.mode).toBe('prompt');
    expect(e2s20.useContextWindows).toBe(true);

    // Explicit independent shot > 158 frames also enables context windows on 16GB
    const indepLong = planH3Continuity({
      project: hardCutProj,
      shotIndex: 1,
      generationAudioMode: 'native',
      preference: 'independent',
      capabilities: noR2vLowCaps,
      durationSec: 10.2, // 260 frames
    });
    expect(indepLong.mode).toBe('independent');
    expect(indepLong.useContextWindows).toBe(true);
    expect(indepLong.meta.contextWindows).toBe(true);

    // Window count estimation matches ComfyUI static_standard grid
    const win = longCoherentLow.contextWindows!;
    expect(estimateH3ContextWindowCount(141, win)).toBe(1);
    expect(estimateH3ContextWindowCount(158, win)).toBe(1);
    expect(estimateH3ContextWindowCount(175, win)).toBe(2);
    expect(estimateH3ContextWindowCount(209, win)).toBe(2);
    expect(estimateH3ContextWindowCount(260, win)).toBe(2);
    expect(estimateH3ContextWindowCount(277, win)).toBe(2);
    expect(estimateH3ContextWindowCount(328, win)).toBe(3);
    expect(estimateH3ContextWindowCount(345, win)).toBe(3);
    expect(alignH3FrameLength(10.2)).toBe(260);
  });

  it('keeps <= 362 frame shots single-pass on 16GB VRAM when BlockSparseAttention is available', () => {
    const sparse16gCaps = {
      ...r2vCaps,
      vramTotalMB: 16310,
      h3Models: { ...r2vCaps.h3Models, ref2va: undefined, r2vReady: false },
      h3Features: {
        ...r2vCaps.h3Features,
        r2v: false,
        contextWindowsSequential: true,
        blockSparseAttention: true,
      },
    } as unknown as ComfyCapabilities;
    const sparse12gCaps = {
      ...sparse16gCaps,
      vramTotalMB: 12288,
    } as unknown as ComfyCapabilities;

    expect(resolveH3ContextTriggerFrames(sparse16gCaps)).toBe(362);
    expect(resolveH3ContextTriggerFrames(sparse12gCaps)).toBe(158);

    // e2-s04: 8.2s coherent (+2s = 10.2s -> 260 frames)
    const s04Proj = makeProject('cut');
    s04Proj.shots[1].transitionIn = 'coherent';
    s04Proj.shots[1].durationSec = 8.2;
    const s04Plan = planH3Continuity({
      project: s04Proj,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: sparse16gCaps,
      previousTake,
      previousVideoAvailable: true,
    });
    expect(s04Plan.mode).toBe('coherent_transition');
    expect(s04Plan.useContextWindows).toBe(false);
    expect(s04Plan.contextWindows).toBeUndefined();

    // e2-s05: 8.4s prompt (209 frames)
    const s05Proj = makeProject('cut');
    s05Proj.shots[1].durationSec = 8.4;
    const s05Plan = planH3Continuity({
      project: s05Proj,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: sparse16gCaps,
      previousTake,
      previousMediaAvailable: true,
    });
    expect(s05Plan.mode).toBe('prompt');
    expect(s05Plan.useContextWindows).toBe(false);
    expect(s05Plan.contextWindows).toBeUndefined();

    // e2-s16: 12s coherent (+2s = 14s -> 345 frames)
    const s16Proj = makeProject('cut');
    s16Proj.shots[1].transitionIn = 'coherent';
    s16Proj.shots[1].durationSec = 12;
    const s16Plan = planH3Continuity({
      project: s16Proj,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: sparse16gCaps,
      previousTake,
      previousVideoAvailable: true,
    });
    expect(s16Plan.mode).toBe('coherent_transition');
    expect(s16Plan.useContextWindows).toBe(false);
    expect(s16Plan.contextWindows).toBeUndefined();

    // > 362 frames (413 frames) still enables context windows on 16GB with sparse attention
    const ultraLongProj = makeProject('cut');
    ultraLongProj.shots[1].durationSec = 17.2;
    const ultraPlan = planH3Continuity({
      project: ultraLongProj,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: sparse16gCaps,
      frameCount: 413,
    });
    expect(ultraPlan.useContextWindows).toBe(true);
    expect(ultraPlan.contextWindows).toBeDefined();
  });
});

describe('H3 continuity prompt and graph', () => {
  it('adds the audio tag and prevents copying previous dialogue', () => {
    const prompt = buildH3AudioPrompt(makeProject(), makeProject().shots[1], {
      visualPrompt: '云绝抬头',
      music: true,
      continuity: {
        mode: 'audio_reference',
        audioTag: '<Audio 1>',
        relation: 'reference',
        tailSec: 4.5,
      },
    });

    expect(prompt).toContain('<Audio 1>');
    expect(prompt).toContain('do not copy the raw signal or previous finished dialogue');
    expect(prompt).toContain('without restarting');
    expect(prompt.replace(/<d>[\s\S]*?<\/d>/g, '')).not.toMatch(/[一-龥]/);
  });

  it('adds explicit tail-video bridge directions', () => {
    const prompt = buildH3AudioPrompt(makeProject(), makeProject().shots[1], {
      visualPrompt: '云绝向前逼近',
      music: false,
      continuity: {
        mode: 'seamless_bridge',
        videoTag: '<Video 1>',
        keyframeTag: '<Picture 1>',
        bridgeTailSec: 2,
      },
    });

    expect(prompt).toContain('Seamless long-take bridge');
    expect(prompt).toContain('<Video 1>');
    expect(prompt).toContain('<Picture 1>');
    expect(prompt).toContain('final ~2.0 seconds');
    expect(prompt.replace(/<d>[\s\S]*?<\/d>/g, '')).not.toMatch(/[一-龥]/);
  });

  it('builds an R2V graph with audio reference, first-frame guide and ref model', () => {
    const graph = buildH3I2VWorkflow({
      prompt: 'test',
      startImageName: 's07.png',
      seed: 7,
      filenamePrefix: 'cf_s07',
      referenceAudioNames: ['s06-tail.wav'],
      engineMode: 'r2v',
      audioRelation: 'reference',
      comfySettings: {
        h3: {
          profile: 'draft',
          timeoutMin: 60,
          externalDialogue: false,
          refImageSize: 'match',
          refModel: 'ref2va.safetensors',
          audioVae: 'audio.safetensors',
          refTurboLora: '',
        },
      } as never,
      capabilities: r2vCaps,
    });

    expect(graph['1']).toMatchObject({
      inputs: { unet_name: 'ref2va.safetensors' },
    });
    expect(graph['20']).toMatchObject({
      class_type: 'MiniMaxH3ReferenceToVideo',
      inputs: expect.objectContaining({
        ref_image_0: ['10', 0],
        ref_audio_0: ['50', 0],
        audio_vae: ['4', 0],
      }),
    });
    expect(graph['50']).toMatchObject({
      class_type: 'LoadAudio',
      inputs: { audio: 's06-tail.wav' },
    });
    expect(graph['21']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: expect.objectContaining({
        positive: ['20', 0],
        latent: ['20', 1],
        frame_idx: 0,
        image: ['10', 0],
      }),
    });
    expect(graph['33']).toMatchObject({
      inputs: expect.objectContaining({ conditioning: ['21', 0] }),
    });
    expect(graph['11']).toBeUndefined();
  });

  it('wires a previous-tail video through LoadVideo/GetVideoComponents into R2V', () => {
    const graph = buildH3I2VWorkflow({
      prompt: 'seamless bridge',
      startImageName: 's07-keyframe.png',
      seed: 11,
      filenamePrefix: 'cf_s07_bridge',
      referenceVideoNames: ['s06-bridge-tail.mp4'],
      engineMode: 'r2v',
      comfySettings: {
        h3: {
          profile: 'draft',
          timeoutMin: 60,
          externalDialogue: false,
          refImageSize: 'match',
          refModel: 'ref2va.safetensors',
          audioVae: 'audio.safetensors',
          refTurboLora: '',
        },
      } as never,
      capabilities: r2vCaps,
    });

    expect(graph['70']).toMatchObject({
      class_type: 'LoadVideo',
      inputs: { file: 's06-bridge-tail.mp4' },
    });
    expect(graph['80']).toMatchObject({
      class_type: 'GetVideoComponents',
      inputs: { video: ['70', 0] },
    });
    expect(graph['20']).toMatchObject({
      inputs: expect.objectContaining({
        ref_video_0: ['80', 0],
        ref_video_audio_0: ['80', 1],
        ref_image_0: ['10', 0],
      }),
    });
  });

  it('wires context window model patch with sequential warmup and carry frames', () => {
    const draftGraph = buildH3I2VWorkflow({
      prompt: 'long draft take',
      startImageName: 'long.png',
      seed: 9,
      filenamePrefix: 'cf_long_draft',
      contextWindows: {
        contextLength: 158,
        contextOverlap: 39,
        fuseMethod: 'pyramid',
        freeNoise: false,
        splitConditionsToWindows: false,
        sequentialRatio: 0.5,
        carryFrames: 22,
      },
      comfySettings: {
        h3: {
          profile: 'draft',
          timeoutMin: 60,
          externalDialogue: false,
          refImageSize: 'match',
        },
      } as never,
      capabilities: {
        ...r2vCaps,
        h3Features: { ...r2vCaps.h3Features, contextWindowsSequential: true },
      } as unknown as ComfyCapabilities,
    });
    expect(draftGraph['12']).toMatchObject({
      class_type: 'MiniMaxH3ContextWindows',
      inputs: {
        context_length: 158,
        context_overlap: 39,
        fuse_method: 'pyramid',
        freenoise: false,
        sequential_steps: 4,
        carry_frames: 22,
      },
    });

    const finalGraph = buildH3I2VWorkflow({
      prompt: 'long take',
      startImageName: 'long.png',
      seed: 9,
      filenamePrefix: 'cf_long',
      contextWindows: {
        contextLength: 158,
        contextOverlap: 39,
        fuseMethod: 'pyramid',
        freeNoise: false,
        splitConditionsToWindows: false,
        sequentialRatio: 0.5,
        carryFrames: 22,
      },
      comfySettings: {
        h3: {
          profile: 'final',
          timeoutMin: 60,
          externalDialogue: false,
          refImageSize: 'match',
        },
      } as never,
      capabilities: {
        ...r2vCaps,
        h3Features: { ...r2vCaps.h3Features, contextWindowsSequential: true },
      } as unknown as ComfyCapabilities,
    });

    expect(finalGraph['12']).toMatchObject({
      class_type: 'MiniMaxH3ContextWindows',
      inputs: {
        freenoise: false,
        sequential_steps: 10,
        carry_frames: 22,
      },
    });
    expect(finalGraph['32']).toMatchObject({ inputs: expect.objectContaining({ model: ['12', 0] }) });
    expect(finalGraph['33']).toMatchObject({ inputs: expect.objectContaining({ model: ['12', 0] }) });

    const fallbackGraph = buildH3I2VWorkflow({
      prompt: 'older comfy',
      startImageName: 'long.png',
      seed: 9,
      filenamePrefix: 'cf_long_old',
      contextWindows: {
        contextLength: 158,
        contextOverlap: 39,
        fuseMethod: 'pyramid',
        freeNoise: true,
        splitConditionsToWindows: false,
        sequentialRatio: 0.5,
        carryFrames: 22,
      },
      comfySettings: {
        h3: {
          profile: 'draft',
          timeoutMin: 60,
          externalDialogue: false,
          refImageSize: 'match',
        },
      } as never,
      capabilities: {
        ...r2vCaps,
        h3Features: { ...r2vCaps.h3Features, contextWindowsSequential: false },
      } as unknown as ComfyCapabilities,
    });
    expect((fallbackGraph['12'] as { inputs: Record<string, unknown> }).inputs).toMatchObject({
      freenoise: true,
    });
    expect((fallbackGraph['12'] as { inputs: Record<string, unknown> }).inputs.sequential_steps).toBeUndefined();
  });

  it('plans coherent 2-keyframe transitions with previous last frame and +2s guide frame', () => {
    const project = makeProject();
    project.shots[1].transitionIn = 'coherent';

    const withVideo = planH3Continuity({
      project,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: r2vCaps,
      previousTake,
      previousVideoAvailable: true,
    });
    expect(withVideo.mode).toBe('coherent_transition');
    expect(withVideo.useR2V).toBe(false);
    expect(withVideo.coherentTransitionLeadSec).toBe(2);
    expect(withVideo.coherentGuideFrameIdx).toBe(48);
    expect(withVideo.previousVideoRelPath).toBe('shots/s06.mp4');
    expect(withVideo.meta.guideCount).toBe(2);

    const withKeyframeOnly = planH3Continuity({
      project,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: r2vCaps,
      previousKeyframeRelPath: 'shots/s06-kf.png',
      previousVisualAvailable: true,
    });
    expect(withKeyframeOnly.mode).toBe('coherent_transition');
    expect(withKeyframeOnly.previousKeyframeRelPath).toBe('shots/s06-kf.png');
    expect(withKeyframeOnly.warnings.join('\n')).toContain('关键帧');

    const firstShotProject = makeProject();
    firstShotProject.shots[0].transitionIn = 'coherent';
    const firstShotPlan = planH3Continuity({
      project: firstShotProject,
      shotIndex: 0,
      generationAudioMode: 'native',
      capabilities: r2vCaps,
    });
    expect(firstShotPlan.mode).not.toBe('coherent_transition');
    expect(firstShotPlan.warnings.join('\n')).toContain('首镜');

    const noGuideCaps = {
      ...r2vCaps,
      h3Features: { ...r2vCaps.h3Features, addGuide: false },
    } as unknown as ComfyCapabilities;
    const degraded = planH3Continuity({
      project,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: noGuideCaps,
      previousTake,
      previousVideoAvailable: true,
    });
    expect(degraded.mode).not.toBe('coherent_transition');
    expect(degraded.warnings.join('\n')).toContain('MiniMaxH3AddGuide');
  });

  it('wires MiniMaxH3AddGuide at frame 48 for 2-keyframe coherent H3 workflows and prompts', () => {
    const graph = buildH3I2VWorkflow({
      prompt: 'coherent shot',
      startImageName: 'prev-last.png',
      seed: 123,
      durationSec: 6.6,
      filenamePrefix: 'cf_coherent',
      guideFrames: [{ imageName: 'curr-kf.png', frameIdx: 48 }],
      comfySettings: {
        h3: {
          profile: 'draft',
          timeoutMin: 60,
          externalDialogue: false,
          refImageSize: 'match',
        },
      } as never,
      capabilities: r2vCaps,
    });

    expect(graph['10']).toMatchObject({
      class_type: 'LoadImage',
      inputs: { image: 'prev-last.png' },
    });
    expect(graph['20']).toMatchObject({
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: expect.objectContaining({
        first_frame: ['10', 0],
        length: h3FrameLength(6.6),
      }),
    });
    expect(graph['60']).toMatchObject({
      class_type: 'LoadImage',
      inputs: { image: 'curr-kf.png' },
    });
    expect(graph['22']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: expect.objectContaining({
        positive: ['20', 0],
        latent: ['20', 1],
        vae: ['3', 0],
        image: ['60', 0],
        frame_idx: 48,
      }),
    });
    expect(graph['33']).toMatchObject({
      inputs: expect.objectContaining({
        conditioning: ['22', 0],
      }),
    });

    const project = makeProject();
    project.shots[1].transitionIn = 'coherent';
    const prompt = buildH3AudioPrompt(project, project.shots[1], {
      mode: 'native',
      continuity: {
        mode: 'coherent_transition',
        coherentTransitionLeadSec: 2,
        coherentGuideFrameIdx: 48,
      },
    });
    expect(prompt).toContain('Multi-keyframe coherent transition');
    expect(prompt).toContain('2.0 seconds');
    expect(prompt).toContain('frame 48');
    expect(prompt).toContain('2 keyframes');
    expect(prompt.replace(/<d>[\s\S]*?<\/d>/g, '')).not.toMatch(/[一-龥]/);
  });

  it('computes ComfyUI-compatible static context windows and resolves non-bijective boundary lengths', () => {
    const plan = buildH3ContextWindowPlan({
      ...r2vCaps,
      h3Features: { ...r2vCaps.h3Features, contextWindowsSequential: true },
    } as unknown as ComfyCapabilities);

    // e2-s04: 260 frames (77 lt) -> 2 windows: 0..46 and 30..76
    const w260 = computeH3ContextWindows(260, plan);
    expect(w260).toHaveLength(2);
    expect(w260[0]).toMatchObject({
      index: 0,
      startLatent: 0,
      endLatent: 46,
      startFrame: 0,
      endFrame: 157,
      regionIndex: 0,
    });
    expect(w260[1]).toMatchObject({
      index: 1,
      startLatent: 30,
      endLatent: 76,
      startFrame: 102,
      endFrame: 259,
      regionIndex: 1,
    });
    expect(w260[0].ownedStartSec).toBe(0);
    expect(w260[0].ownedEndSec).toBeCloseTo(158 / 24, 3);
    expect(w260[1].ownedStartSec).toBeCloseTo(158 / 24, 3);
    expect(w260[1].ownedEndSec).toBeCloseTo(260 / 24, 3);
    expect(estimateH3ContextWindowCount(260, plan)).toBe(2);

    // e2-s16: 345 frames (102 lt) -> 3 bijective windows
    const w345 = computeH3ContextWindows(345, plan);
    expect(w345).toHaveLength(3);
    expect(w345.map((w) => w.regionIndex)).toEqual([0, 1, 2]);
    expect(resolveH3ContextWindowPlanForFrames(plan, 345)).toBe(plan);

    // Boundary lengths 294 (87 lt) & 413 (122 lt) collide with overlap=39; resolver steps overlap down to 22
    expect(computeH3ContextWindows(294, plan).map((w) => w.regionIndex)).toEqual([0, 2, 2]);
    const resolved294 = resolveH3ContextWindowPlanForFrames(plan, 294);
    expect(resolved294.contextOverlap).toBe(22);
    const w294 = computeH3ContextWindows(294, resolved294);
    expect(w294.every((w, i) => w.regionIndex === i)).toBe(true);

    expect(computeH3ContextWindows(413, plan).map((w) => w.regionIndex)).toEqual([0, 1, 3, 3]);
    const resolved413 = resolveH3ContextWindowPlanForFrames(plan, 413);
    expect(resolved413.contextOverlap).toBe(22);
    const w413 = computeH3ContextWindows(413, resolved413);
    expect(w413.every((w, i) => w.regionIndex === i)).toBe(true);
  });

  it('plans clip_guide (22f / 5f) single-pass on 16GB spark-attn and degrades cleanly without previous video', () => {
    const sparse16Caps = {
      reachable: true,
      vramTotalMB: 16310,
      h3Features: {
        i2v: true,
        r2v: false,
        addGuide: true,
        audioDecode: true,
        contextWindows: true,
        contextWindowsSequential: true,
        blockSparseAttention: true,
      },
      h3Models: {
        fl2va: 'minimax_h3_fl2va_pruned_w6a8.safetensors',
        textEncoder: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
        videoVae: 'minimax_h3_video_vae_int8_convrot.safetensors',
        audioVae: 'minimax_h3_audio_vae_fp32.safetensors',
      },
    } as unknown as ComfyCapabilities;

    const proj = makeProject('cut');
    proj.shots[1].guideClipFrames = 22;
    proj.shots[1].durationSec = 13.0; // + 22/24 = 13.917s -> 345 frames <= 362

    const plan22 = planH3Continuity({
      project: proj,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: sparse16Caps,
      previousTake,
      previousVideoAvailable: true,
    });
    expect(plan22.mode).toBe('clip_guide');
    expect(plan22.useR2V).toBe(false);
    expect(plan22.useContextWindows).toBe(false);
    expect(plan22.guideClipFrames).toBe(22);
    expect(plan22.guideClipKeyframeIdx).toBe(22);
    expect(plan22.meta.continuity).toBe('clip_guide');

    const planNoVideo = planH3Continuity({
      project: proj,
      shotIndex: 1,
      generationAudioMode: 'native',
      capabilities: sparse16Caps,
      previousVideoAvailable: false,
    });
    expect(planNoVideo.mode).not.toBe('clip_guide');
    expect(planNoVideo.warnings.some((w) => w.includes('clip_guide'))).toBe(true);
  });
});
