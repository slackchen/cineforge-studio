import { describe, expect, it } from 'vitest';
import { GENRE_TEMPLATES } from '../src/shared/presets';
import type { DramaProject, EngineSettings, ShotTake } from '../src/shared/types';
import {
  buildH3AudioPrompt,
  buildH3WindowAudioPrompts,
  hasOnScreenSpokenDialogue,
  resolveH3AudioSwitches,
  resolveH3GenerationAudioMode,
  resolveProjectAudioMode,
  sanitizeH3VisualPrompt,
  stripLegacyPostDubDirections,
  takeUsesNativeAudio,
} from '../src/shared/h3AudioPrompt';
import { compileVideoMotionPrompt } from '../src/shared/promptCompiler';
import { buildH3ContextWindowPlan, computeH3ContextWindows } from '../src/shared/h3Continuity';
import { buildH3I2VWorkflow } from '../src/main/workflows/h3Templates';

function makeProject(): DramaProject {
  const blueprint = GENRE_TEMPLATES[0].buildBlueprint('断剑重铸', '仙侠逆袭', 60);
  const shot = blueprint.shots[0];
  shot.dialogueLines = [
    {
      id: 'line_1',
      speakerId: 'rival',
      speakerName: '陆离',
      text: '剑令，交出来。',
      emotion: 'angry',
    },
  ];
  shot.audioCues = [{ path: 'audio/sfx/s01-sword.wav', label: '剑刃摩擦' }];
  return {
    id: 'h3_audio_test',
    title: '断剑重铸',
    logline: '剑修逆袭',
    genre: 'xianxia',
    aspectRatio: '9:16',
    visualStyle: 'cinematic_realism',
    targetDurationSec: 60,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    scriptSummary: blueprint.scriptSummary,
    characters: [
      {
        ...blueprint.characters[0],
        id: 'rival',
        name: '陆离',
        role: 'antagonist',
        gender: 'male',
        ageGroup: 'young',
      },
    ],
    locations: blueprint.locations,
    shots: [shot],
    editConfig: {
      colorGrade: 'guofeng_jade',
      subtitleStyle: 'viral_bold',
      useProceduralBgm: false,
      bgmVolume: 0.2,
      bgmAutoDucking: true,
      fps: 24,
      letterbox239: false,
    },
  };
}

function makeH3Settings(audioMode: 'native' | 'post_dub' = 'native') {
  return {
    h3: {
      profile: 'draft',
      timeoutMin: 60,
      externalDialogue: audioMode === 'post_dub',
      audioMode,
      nativeDialogue: true,
      nativeSfx: true,
      nativeMusic: true,
      nativeAmbience: true,
      refImageSize: 'match',
    },
  } as unknown as EngineSettings['comfy'];
}

function assertCleanH3Prompt(prompt: string): void {
  const lines = prompt.split('\n');
  expect(lines).toHaveLength(3);
  const outsideDialogue = prompt.replace(/<d>[\s\S]*?<\/d>/g, '');
  expect(outsideDialogue).not.toMatch(/[一-龥]/);
  expect(outsideDialogue).not.toMatch(
    /<\/?d>|<\|(?:cutoff|lyrics_start|lyrics_end|caption_start|caption_end)\|>/i,
  );
}

describe('H3 native audio prompt', () => {
  it('builds strict 3-field H3 prompt with dialogue inside integrated_multimodal_description and no speaker proper name', () => {
    const project = makeProject();
    const prompt = buildH3AudioPrompt(project, project.shots[0], { mode: 'native' });
    const lines = prompt.split('\n');

    assertCleanH3Prompt(prompt);
    expect(lines[0].startsWith('integrated_multimodal_description: [Shot 1]')).toBe(true);
    expect(lines[1].startsWith('overall_soundscape:')).toBe(true);
    expect(lines[2]).toBe('non_diegetic_music: N/A');

    expect(lines[0]).toContain('(S1)');
    expect(lines[0]).toContain('<d>[Chinese] 剑令，交出来。</d>');
    expect(lines[0]).not.toContain('陆离');
    expect(prompt).toMatch(/sword|blade|metallic/i);
  });

  it('defaults to a music-free H3 bed while retaining dialogue and sound effects', () => {
    const project = makeProject();
    const prompt = buildH3AudioPrompt(project, project.shots[0], { mode: 'native' });

    assertCleanH3Prompt(prompt);
    expect(prompt).toContain('non_diegetic_music: N/A');
    expect(prompt).toContain('<d>[Chinese] 剑令，交出来。</d>');
    expect(prompt).toMatch(/Action sound effects|metallic blade scrape/i);
  });

  it('keeps H3 native music present only when explicitly enabled', () => {
    const project = makeProject();
    const prompt = buildH3AudioPrompt(project, project.shots[0], {
      mode: 'native',
      music: true,
    });
    const lines = prompt.split('\n');

    assertCleanH3Prompt(prompt);
    expect(lines[2]).toMatch(/^non_diegetic_music:\s*(?!N\/A\b).+/);
  });

  it('resolves project-level H3 music default as off', () => {
    expect(resolveH3AudioSwitches(undefined, makeH3Settings('native').h3).music).toBe(false);
    expect(
      resolveH3AudioSwitches({ h3NativeMusic: true }, makeH3Settings('native').h3).music,
    ).toBe(true);
    expect(resolveH3AudioSwitches(undefined, makeH3Settings('native').h3).dialogue).toBe(true);
    expect(resolveH3AudioSwitches(undefined, makeH3Settings('native').h3).sfx).toBe(true);
  });

  it('keeps speaker IDs/timbre stable and asks same-scene cuts to continue sound', () => {
    const project = makeProject();
    project.characters[0].voice = {
      ...project.characters[0].voice,
      timbrePrompt: '低沉克制的青年男声，咬字清晰并带轻微沙哑',
    };

    const first = project.shots[0];
    first.locationId = 'loc_cliff';
    first.transitionIn = 'cut';
    first.dialogueLines![0].continuesAcrossCut = true;

    const second: DramaProject['shots'][number] = {
      ...structuredClone(first),
      id: 's02',
      index: 2,
      transitionIn: 'cut',
      dialogueLines: [
        {
          id: 'line_2',
          speakerId: 'rival',
          speakerName: '陆离',
          text: '别逼我动手。',
          emotion: 'angry',
          carriedFromPreviousCut: true,
        },
      ],
    };
    project.shots.push(second);

    const firstPrompt = buildH3AudioPrompt(project, first, { mode: 'native' });
    const secondPrompt = buildH3AudioPrompt(project, second, { mode: 'native' });

    assertCleanH3Prompt(firstPrompt);
    assertCleanH3Prompt(secondPrompt);
    expect(firstPrompt).toContain('(S1)');
    expect(firstPrompt).toMatch(/deep.*restrained.*young male voice/i);
    expect(firstPrompt).toContain('continues across the cut into the next shot');
    expect(secondPrompt).toContain('(S1)');
    expect(secondPrompt).toContain('Cross-shot audio continuity');
    expect(secondPrompt).toContain('reverb');
    expect(secondPrompt).toContain('<scenetrans>');
  });

  it('removes legacy post-dub and silent-lip directions for on-screen native dialogue', () => {
    const project = makeProject();
    const shot = project.shots[0];
    shot.characterIds = ['rival'];
    shot.visualPromptEn =
      '镜头缓慢推近。人物不做说话口型，对白后期合成。陆离举剑指向镜头。';

    expect(hasOnScreenSpokenDialogue(shot)).toBe(true);
    const cleaned = stripLegacyPostDubDirections(shot.visualPromptEn, {
      removeSilentLipDirections: true,
    });

    expect(cleaned).toContain('镜头缓慢推近');
    expect(cleaned).toContain('陆离举剑指向镜头');
    expect(cleaned).not.toContain('后期合成');
    expect(cleaned).not.toContain('不做说话口型');
  });

  it('clears replaceable music and dialogue when post mix is selected', () => {
    const project = makeProject();
    const prompt = buildH3AudioPrompt(project, project.shots[0], { mode: 'post_dub' });

    expect(prompt).toContain('non_diegetic_music: N/A');
    expect(prompt).not.toContain('<d>[Chinese]');
    expect(prompt).toContain('post-production');
    expect(prompt.split('\n')).toHaveLength(3);
  });

  it('uses per-shot (S1) numbering, off-screen voiceover syntax, timbre cleanup, and name-free disambiguation', () => {
    const project = makeProject();
    project.characters.push(
      {
        ...structuredClone(project.characters[0]),
        id: 'yunjue',
        name: '云绝',
        role: 'protagonist',
        gender: 'male',
        ageGroup: 'young',
        visualAnchors: {
          ageAndBuild: '20岁清瘦少年剑修，穿灰白染血粗布旧袍',
          faceAndHair: '',
          outfit: '',
          signatureItem: '',
          compiledPromptEn: '',
        },
      },
      {
        ...structuredClone(project.characters[0]),
        id: 'yunli',
        name: '云璃',
        role: 'supporting',
        gender: 'female',
        ageGroup: 'teen',
        voice: {
          ...project.characters[0].voice,
          timbrePrompt: '云璃清脆灵动的十六岁少女声线，语速略快；避免成熟御姐音和夸张夹子音。',
        },
      },
    );
    project.characters[0].visualAnchors = {
      ageAndBuild: '24岁大师兄，银白绣金道袍',
      faceAndHair: '',
      outfit: '',
      signatureItem: '',
      compiledPromptEn: '',
    };

    // Shot later in the episode with a single speaker (云绝) must still start at (S1) and never leak name
    const singleLaterShot: DramaProject['shots'][number] = {
      ...structuredClone(project.shots[0]),
      id: 's07',
      index: 7,
      characterIds: ['yunjue'],
      dialogueLines: [
        {
          id: 'l_s07',
          speakerId: 'yunjue',
          speakerName: '云绝',
          text: '云绝：我……不服。',
          emotion: '压抑嘶吼的气声' as never,
        },
      ],
    };
    project.shots.push(singleLaterShot);
    const s07Prompt = buildH3AudioPrompt(project, singleLaterShot, { mode: 'native' });
    const s07Line0 = s07Prompt.split('\n')[0];
    assertCleanH3Prompt(s07Prompt);
    expect(s07Line0).toContain('(S1)');
    expect(s07Line0).toContain('<d>[Chinese] 我……不服。</d>');
    expect(s07Line0).not.toContain('云绝');

    // Narrator must use (S1), off-screen voiceover, lips closed, no (V1) or 旁白内容：
    const narratorShot: DramaProject['shots'][number] = {
      ...structuredClone(project.shots[0]),
      id: 's01_vo',
      index: 1,
      characterIds: ['yunjue'],
      dialogueLines: [
        {
          id: 'l_vo',
          speakerId: 'narrator',
          speakerName: '旁白',
          text: '旁白：飞升之门开启。',
          emotion: '低沉悬念' as never,
        },
      ],
    };
    const voPrompt = buildH3AudioPrompt(project, narratorShot, { mode: 'native' });
    const voLine0 = voPrompt.split('\n')[0];
    expect(voLine0).toContain('(S1)');
    expect(voLine0).not.toContain('(V1)');
    expect(voLine0).not.toContain('旁白内容');
    expect(voLine0).toContain('says in an off-screen voiceover');
    expect(voLine0).toContain('lips completely closed');
    expect(voLine0).toContain('<d>[Chinese] 飞升之门开启。</d>');

    // Off-screen character (云璃 speaking while only 云绝 is on screen) uses off-screen voiceover & cleans timbre
    const offCharShot: DramaProject['shots'][number] = {
      ...structuredClone(project.shots[0]),
      id: 'e2-s03',
      index: 3,
      characterIds: ['yunjue'],
      dialogueLines: [
        {
          id: 'l_off',
          speakerId: 'yunli',
          speakerName: '云璃',
          text: '恭喜，答对了。',
          emotion: 'sarcastic',
        },
      ],
    };
    const offCharPrompt = buildH3AudioPrompt(project, offCharShot, { mode: 'native' });
    const offCharLine0 = offCharPrompt.split('\n')[0];
    assertCleanH3Prompt(offCharPrompt);
    expect(offCharLine0).toContain('(S1)');
    expect(offCharLine0).toContain('says in an off-screen voiceover');
    expect(offCharLine0).toContain('lips completely closed');
    expect(offCharLine0).not.toContain('云璃');
    expect(offCharLine0).not.toContain('避免成熟御姐音');
    expect(offCharLine0).toContain('<d>[Chinese] 恭喜，答对了。</d>');

    // Multi-speaker shot keeps natural self-intro ("我叫云璃") while reusing (S1)/(S2)
    const multiShot: DramaProject['shots'][number] = {
      ...structuredClone(project.shots[0]),
      id: 'e2-s05',
      index: 5,
      characterIds: ['yunjue', 'yunli'],
      dialogueLines: [
        {
          id: 'l_m1',
          speakerId: 'yunli',
          speakerName: '云璃',
          text: '我叫云璃，是这柄剑的剑灵。',
          emotion: 'happy' as never,
        },
        {
          id: 'l_m2',
          speakerId: 'yunjue',
          speakerName: '云绝',
          text: '剑灵也会趁火打劫？',
          emotion: 'sarcastic',
        },
        {
          id: 'l_m3',
          speakerId: 'yunli',
          speakerName: '云璃',
          text: '没错。',
          emotion: 'happy' as never,
        },
      ],
    };
    const multiLine0 = buildH3AudioPrompt(project, multiShot, { mode: 'native' }).split('\n')[0];
    expect(multiLine0).toContain('(S1)');
    expect(multiLine0).toContain('(S2)');
    expect(multiLine0).toContain('<d>[Chinese] 我叫云璃，是这柄剑的剑灵。</d>');
    expect(multiLine0).toContain('Then (S1) replies');
    expect(multiLine0).not.toContain('云绝');

    // Two same-gender speakers disambiguate via clothing cues without proper names
    const duelShot: DramaProject['shots'][number] = {
      ...structuredClone(project.shots[0]),
      id: 'duel',
      index: 8,
      characterIds: ['yunjue', 'rival'],
      dialogueLines: [
        {
          id: 'l_d1',
          speakerId: 'rival',
          speakerName: '陆离',
          text: '交出来。',
          emotion: 'angry',
        },
        {
          id: 'l_d2',
          speakerId: 'yunjue',
          speakerName: '云绝',
          text: '休想。',
          emotion: 'determined' as never,
        },
      ],
    };
    const duelLine0 = buildH3AudioPrompt(project, duelShot, { mode: 'native' }).split('\n')[0];
    expect(duelLine0).toContain('in silver-white embroidered robes');
    expect(duelLine0).toContain('in stained grey-white robes');
    expect(duelLine0).not.toContain('陆离');
    expect(duelLine0).not.toContain('云绝');
  });

  it('resolves project and generation routing with old project compatibility', () => {
    expect(resolveProjectAudioMode(undefined, 'h3_file_pipeline')).toBe('h3_native');
    expect(resolveProjectAudioMode({ audioMode: 'post_mix' })).toBe('post_mix');
    expect(resolveH3GenerationAudioMode({ audioMode: 'post_mix' }, makeH3Settings('native').h3)).toBe(
      'post_dub',
    );

    const nativeTake = { nativeAudio: true } as ShotTake;
    const oldTake = {} as ShotTake;
    expect(takeUsesNativeAudio(nativeTake, { audioMode: 'h3_native' })).toBe(true);
    expect(takeUsesNativeAudio(oldTake, { audioMode: 'h3_native' })).toBe(false);
    expect(takeUsesNativeAudio(nativeTake, { audioMode: 'post_mix' })).toBe(false);
  });

  it('connects H3 audio VAE decode into CreateVideo and SaveVideo', () => {
    const graph = buildH3I2VWorkflow({
      prompt: 'visual prompt',
      startImageName: 's01.png',
      seed: 1,
      filenamePrefix: 'test',
      comfySettings: makeH3Settings('native'),
      nativeAudio: true,
    });

    expect(graph['4']).toMatchObject({
      class_type: 'VAELoader',
      inputs: { vae_name: 'minimax_h3_audio_vae_fp32.safetensors' },
    });
    expect(graph['43']).toMatchObject({
      class_type: 'VAEDecodeAudio',
      inputs: { samples: ['34', 0], vae: ['4', 0] },
    });
    expect((graph['41'] as { inputs: { audio?: unknown } }).inputs.audio).toEqual(['43', 0]);
  });

  it('omits audio decode when native audio is disabled', () => {
    const graph = buildH3I2VWorkflow({
      prompt: 'visual prompt',
      startImageName: 's01.png',
      seed: 1,
      filenamePrefix: 'test',
      comfySettings: makeH3Settings('post_dub'),
      nativeAudio: false,
    });

    expect(graph['4']).toBeUndefined();
    expect(graph['43']).toBeUndefined();
    expect((graph['41'] as { inputs: { audio?: unknown } }).inputs.audio).toBeUndefined();
  });

  it('splits multi-window dialogue across context windows without repeating lines', () => {
    const project = makeProject();
    project.characters.push(
      {
        ...structuredClone(project.characters[0]),
        id: 'yunli',
        name: '云璃',
        role: 'supporting',
        gender: 'female',
        ageGroup: 'teen',
      },
      {
        ...structuredClone(project.characters[0]),
        id: 'yunjue',
        name: '云绝',
        role: 'protagonist',
        gender: 'male',
        ageGroup: 'young',
      },
    );

    const plan = buildH3ContextWindowPlan();

    // e2-s04: 260 frames (2 windows), coherent +2s lead-in, 2 lines
    const s04: DramaProject['shots'][number] = {
      ...structuredClone(project.shots[0]),
      id: 'e2-s04',
      index: 4,
      durationSec: 8.2,
      transitionIn: 'coherent',
      characterIds: ['yunli', 'yunjue'],
      dialogueLines: [
        {
          id: 'l1',
          speakerId: 'yunli',
          speakerName: '云璃',
          text: '别拔了，再拔，你那半截剑也只剩半截柄。',
          emotion: 'sarcastic',
          audioDurationSec: 4.81,
        },
        {
          id: 'l2',
          speakerId: 'yunjue',
          speakerName: '云绝',
          text: '你是谁？为何会在我的剑里？',
          emotion: 'shocked',
          audioDurationSec: 2.65,
        },
      ],
    };
    const w260 = computeH3ContextWindows(260, plan);
    const s04Prompts = buildH3WindowAudioPrompts(
      project,
      s04,
      {
        mode: 'native',
        continuity: {
          mode: 'coherent_transition',
          coherentTransitionLeadSec: 2,
          coherentGuideFrameIdx: 48,
        },
      },
      w260,
    );
    expect(s04Prompts).toHaveLength(2);
    assertCleanH3Prompt(s04Prompts[0]);
    assertCleanH3Prompt(s04Prompts[1]);
    expect(s04Prompts[0]).toContain('Multi-keyframe coherent transition');
    expect(s04Prompts[0]).toContain('别拔了，再拔，你那半截剑也只剩半截柄。');
    expect(s04Prompts[0]).not.toContain('你是谁？为何会在我的剑里？');
    expect(s04Prompts[0]).toContain('(S1)');
    expect(s04Prompts[0]).not.toContain('云璃');

    expect(s04Prompts[1]).toContain('Continuation segment (2/2)');
    expect(s04Prompts[1]).toContain('<Picture 1>');
    expect(s04Prompts[1]).not.toContain('frame 0 (<Picture 1>) starts seamlessly');
    expect(s04Prompts[1]).toContain('你是谁？为何会在我的剑里？');
    expect(s04Prompts[1]).not.toContain('别拔了，再拔，你那半截剑也只剩半截柄。');
    expect(s04Prompts[1]).toContain('(S2)');
    expect(s04Prompts[1]).not.toContain('云绝');

    // Short trailing window (175 frames, owned W1 = 0.71s): keep single line in W0, silence in W1
    const s08: DramaProject['shots'][number] = {
      ...structuredClone(s04),
      id: 'e2-s08',
      durationSec: 6.8,
      transitionIn: 'cut',
      dialogueLines: [
        {
          id: 'l_s08',
          speakerId: 'yunli',
          speakerName: '云璃',
          text: '左边！低头！你是剑修，不是木桩！',
          emotion: 'angry',
          audioDurationSec: 4.01,
        },
      ],
    };
    const s08Prompts = buildH3WindowAudioPrompts(
      project,
      s08,
      { mode: 'native' },
      computeH3ContextWindows(175, plan),
    );
    expect(s08Prompts).toHaveLength(2);
    expect(s08Prompts[0]).toContain('左边！低头！你是剑修，不是木桩！');
    expect(s08Prompts[1]).not.toContain('<d>');
    expect(s08Prompts[1]).toContain('silence with lips closed');

    // Long single multi-sentence line (e2-s15: 277 frames, coherent +2s, 9.02s) splits across sentences
    const s15: DramaProject['shots'][number] = {
      ...structuredClone(s04),
      id: 'e2-s15',
      durationSec: 9.5,
      transitionIn: 'coherent',
      dialogueLines: [
        {
          id: 'l_s15',
          speakerId: 'yunli',
          speakerName: '云璃',
          text: '三百年前，他也站在这里。明明可以独自飞升，却为了护一群人，把剑断了，把魂火也散了。',
          emotion: 'sad',
          audioDurationSec: 9.02,
        },
      ],
    };
    const s15Prompts = buildH3WindowAudioPrompts(
      project,
      s15,
      {
        mode: 'native',
        continuity: {
          mode: 'coherent_transition',
          coherentTransitionLeadSec: 2,
          coherentGuideFrameIdx: 48,
        },
      },
      computeH3ContextWindows(277, plan),
    );
    expect(s15Prompts).toHaveLength(2);
    expect(s15Prompts[0]).toContain('三百年前，他也站在这里。');
    expect(s15Prompts[0]).not.toContain('明明可以独自飞升');
    expect(s15Prompts[1]).toContain('明明可以独自飞升，却为了护一群人，把剑断了，把魂火也散了。');
    expect(s15Prompts[1]).not.toContain('三百年前，他也站在这里。');

    // 3-window 3-line shot (e2-s16: 345 frames) assigns one line per window
    const s16: DramaProject['shots'][number] = {
      ...structuredClone(s04),
      id: 'e2-s16',
      durationSec: 12,
      transitionIn: 'coherent',
      dialogueLines: [
        { id: 'a', speakerId: 'yunjue', speakerName: '云绝', text: '他后悔吗？', emotion: 'neutral', audioDurationSec: 1.23 },
        { id: 'b', speakerId: 'yunli', speakerName: '云璃', text: '他说，剑可断，人不能跪。你看，你和他一样嘴硬。', emotion: 'tender', audioDurationSec: 5.96 },
        { id: 'c', speakerId: 'yunjue', speakerName: '云绝', text: '我不是他。我只是不想再被人踩在脚下。', emotion: 'angry', audioDurationSec: 3.75 },
      ],
    };
    const s16Prompts = buildH3WindowAudioPrompts(
      project,
      s16,
      {
        mode: 'native',
        continuity: {
          mode: 'coherent_transition',
          coherentTransitionLeadSec: 2,
          coherentGuideFrameIdx: 48,
        },
      },
      computeH3ContextWindows(345, plan),
    );
    expect(s16Prompts).toHaveLength(3);
    expect(s16Prompts[0]).toContain('他后悔吗？');
    expect(s16Prompts[0]).not.toContain('剑可断');
    expect(s16Prompts[1]).toContain('剑可断');
    expect(s16Prompts[1]).not.toContain('他后悔吗？');
    expect(s16Prompts[1]).not.toContain('我不是他');
    expect(s16Prompts[2]).toContain('我不是他');
    expect(s16Prompts[2]).not.toContain('剑可断');
  });

  it('wires ConditioningCombine and split_conds_to_windows for multi-window H3 workflows', () => {
    const plan = buildH3ContextWindowPlan();

    // 260 frames: guide frame 48 overlaps ONLY window 0 (0..157), NOT window 1 (102..259)
    const graph2 = buildH3I2VWorkflow({
      prompt: 'fallback',
      windowPrompts: ['win0 prompt', 'win1 prompt'],
      startImageName: 'prev-last.png',
      endImageName: 'end.png',
      seed: 42,
      frameCount: 260,
      filenamePrefix: 'cf_split_2',
      comfySettings: makeH3Settings('native'),
      contextWindows: plan,
      guideFrames: [{ imageName: 'curr-kf.png', frameIdx: 48 }],
    });

    expect(graph2['12']).toMatchObject({
      class_type: 'MiniMaxH3ContextWindows',
      inputs: expect.objectContaining({
        split_conds_to_windows: true,
        sequential_steps: 8,
        carry_frames: 39,
      }),
    });
    expect(graph2['20']).toMatchObject({
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: expect.objectContaining({
        prompt: 'win0 prompt',
        first_frame: ['10', 0],
      }),
    });
    expect((graph2['20'] as { inputs: Record<string, unknown> }).inputs.last_frame).toBeUndefined();

    expect(graph2['201']).toMatchObject({
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: expect.objectContaining({
        prompt: 'win1 prompt',
        first_frame: ['60', 0],
        last_frame: ['13', 0],
        length: 260,
      }),
    });

    expect(graph2['22']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: expect.objectContaining({
        positive: ['20', 0],
        latent: ['20', 1],
        frame_idx: 48,
      }),
    });
    expect(graph2['250']).toBeUndefined();

    expect(graph2['221']).toMatchObject({
      class_type: 'ConditioningCombine',
      inputs: {
        conditioning_1: ['22', 0],
        conditioning_2: ['201', 0],
      },
    });
    expect(graph2['33']).toMatchObject({
      inputs: expect.objectContaining({
        conditioning: ['221', 0],
      }),
    });

    // 175 frames: guide frame 48 overlaps BOTH window 0 (0..157) and window 1 (17..174)
    const graphOverlapGuide = buildH3I2VWorkflow({
      prompt: 'fallback',
      windowPrompts: ['w0', 'w1'],
      startImageName: 'prev.png',
      seed: 42,
      frameCount: 175,
      filenamePrefix: 'cf_split_overlap',
      comfySettings: makeH3Settings('native'),
      contextWindows: plan,
      guideFrames: [{ imageName: 'curr-kf.png', frameIdx: 48 }],
    });
    expect(graphOverlapGuide['22']).toBeDefined();
    expect(graphOverlapGuide['250']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: expect.objectContaining({
        positive: ['201', 0],
        latent: ['20', 1],
        image: ['60', 0],
        frame_idx: 48,
      }),
    });
    expect(graphOverlapGuide['221']).toMatchObject({
      class_type: 'ConditioningCombine',
      inputs: {
        conditioning_1: ['22', 0],
        conditioning_2: ['250', 0],
      },
    });

    // 3 windows: chains ConditioningCombine 221 -> 222
    const graph3 = buildH3I2VWorkflow({
      prompt: 'fallback',
      windowPrompts: ['w0', 'w1', 'w2'],
      startImageName: 'prev.png',
      seed: 7,
      frameCount: 345,
      filenamePrefix: 'cf_split_3',
      comfySettings: makeH3Settings('native'),
      contextWindows: plan,
    });
    expect(graph3['201']).toMatchObject({
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: expect.objectContaining({ first_frame: ['10', 0] }),
    });
    expect(graph3['202']).toMatchObject({
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: expect.objectContaining({ first_frame: ['10', 0] }),
    });
    expect(graph3['221']).toMatchObject({
      class_type: 'ConditioningCombine',
      inputs: { conditioning_1: ['20', 0], conditioning_2: ['201', 0] },
    });
    expect(graph3['222']).toMatchObject({
      class_type: 'ConditioningCombine',
      inputs: { conditioning_1: ['221', 0], conditioning_2: ['202', 0] },
    });
    expect(graph3['33']).toMatchObject({
      inputs: expect.objectContaining({ conditioning: ['222', 0] }),
    });

    // Final profile (20 steps) with split window prompts also runs all 20 steps sequentially with full overlap carry
    const finalSplitSettings = makeH3Settings('native');
    finalSplitSettings.h3.profile = 'final';
    const graphFinalSplit = buildH3I2VWorkflow({
      prompt: 'fallback',
      windowPrompts: ['w0', 'w1'],
      startImageName: 'prev.png',
      seed: 9,
      frameCount: 413,
      filenamePrefix: 'cf_split_final',
      comfySettings: finalSplitSettings,
      contextWindows: plan,
    });
    expect(graphFinalSplit['12']).toMatchObject({
      class_type: 'MiniMaxH3ContextWindows',
      inputs: expect.objectContaining({
        split_conds_to_windows: true,
        sequential_steps: 20,
        carry_frames: 39,
      }),
    });
  });

  it('wires single-pass 260-frame coherent workflow with BlockSparseAttention and no context windows', () => {
    const capsSparse16g = {
      reachable: true,
      url: 'http://127.0.0.1:8188',
      vramTotalMB: 16310,
      checkpoints: [],
      unets: [],
      clips: [],
      vaes: [],
      hasFlux: false,
      hasZImage: false,
      hasPulid: false,
      hasKontext: false,
      hasIpAdapter: false,
      hasWanVideo: false,
      hasLtxVideo: false,
      hasMiniMaxH3: true,
      hasQwenImage21: false,
      h3Features: {
        r2v: false,
        addGuide: true,
        contextWindows: true,
        contextWindowsSequential: true,
        blockSparseAttention: true,
        audioDecode: true,
        lastFrame: true,
      },
      h3Models: {
        fl2va: 'minimax_h3_fl2va_pruned_w6a8.safetensors',
        turboLora: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
        ready: true,
      },
      recommendedImageProfile: 'sdxl' as const,
      recommendedVideoProfile: 'minimax_h3' as const,
    };

    const singlePassCoherent = buildH3I2VWorkflow({
      prompt: 'single pass coherent 260f',
      startImageName: 'prev-last.png',
      seed: 42,
      frameCount: 260,
      filenamePrefix: 'cf_single_260',
      comfySettings: makeH3Settings('native'),
      capabilities: capsSparse16g,
      guideFrames: [{ imageName: 'curr-kf.png', frameIdx: 48 }],
    });

    expect(singlePassCoherent['14']).toMatchObject({
      class_type: 'BlockSparseAttention',
    });
    expect(singlePassCoherent['22']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: expect.objectContaining({
        frame_idx: 48,
      }),
    });
    expect(singlePassCoherent['12']).toBeUndefined();
    expect(singlePassCoherent['201']).toBeUndefined();
    expect(singlePassCoherent['221']).toBeUndefined();
    expect(singlePassCoherent['32']).toMatchObject({
      inputs: expect.objectContaining({ model: ['14', 0] }),
    });
    expect(singlePassCoherent['33']).toMatchObject({
      inputs: expect.objectContaining({
        model: ['14', 0],
        conditioning: ['22', 0],
      }),
    });
  });

  it('wires BlockSparseAttention (spark-attn 25%) when ComfyUI advertises the node', () => {
    const plan = buildH3ContextWindowPlan();
    const capsWithSparse = {
      reachable: true,
      url: 'http://127.0.0.1:8188',
      checkpoints: [],
      unets: [],
      clips: [],
      vaes: [],
      hasFlux: false,
      hasZImage: false,
      hasPulid: false,
      hasKontext: false,
      hasIpAdapter: false,
      hasWanVideo: false,
      hasLtxVideo: false,
      hasMiniMaxH3: true,
      hasQwenImage21: false,
      h3Features: {
        r2v: false,
        addGuide: true,
        contextWindows: true,
        contextWindowsSequential: true,
        blockSparseAttention: true,
        audioDecode: true,
        lastFrame: true,
      },
      h3Models: {
        fl2va: 'minimax_h3_fl2va_pruned_w6a8.safetensors',
        turboLora: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
        ready: true,
      },
      recommendedImageProfile: 'sdxl' as const,
      recommendedVideoProfile: 'minimax_h3' as const,
    };

    const withContext = buildH3I2VWorkflow({
      prompt: 'sparse + context',
      startImageName: 's01.png',
      seed: 1,
      frameCount: 260,
      filenamePrefix: 'cf_sparse_ctx',
      comfySettings: makeH3Settings('native'),
      capabilities: capsWithSparse,
      contextWindows: plan,
    });
    expect(withContext['14']).toMatchObject({
      class_type: 'BlockSparseAttention',
      inputs: {
        model: ['11', 0],
        selection: 'spark-attn',
        'selection.keep_percent': 25,
        start_percent: 0,
        end_percent: 1,
        dense_blocks: '0, 49',
        min_tokens: 12288,
        extra_tokens: 0,
        sink_conditioning: 'exact_kv_and_rows',
        verbose: true,
      },
    });
    expect(withContext['12']).toMatchObject({
      class_type: 'MiniMaxH3ContextWindows',
      inputs: expect.objectContaining({ model: ['14', 0] }),
    });
    expect(withContext['32']).toMatchObject({
      inputs: expect.objectContaining({ model: ['12', 0] }),
    });
    expect(withContext['33']).toMatchObject({
      inputs: expect.objectContaining({ model: ['12', 0] }),
    });

    const withoutContext = buildH3I2VWorkflow({
      prompt: 'sparse only',
      startImageName: 's01.png',
      seed: 1,
      frameCount: 158,
      filenamePrefix: 'cf_sparse_only',
      comfySettings: makeH3Settings('native'),
      capabilities: capsWithSparse,
    });
    expect(withoutContext['14']).toBeDefined();
    expect(withoutContext['32']).toMatchObject({
      inputs: expect.objectContaining({ model: ['14', 0] }),
    });
    expect(withoutContext['33']).toMatchObject({
      inputs: expect.objectContaining({ model: ['14', 0] }),
    });

    const withoutSparseCap = buildH3I2VWorkflow({
      prompt: 'no sparse cap',
      startImageName: 's01.png',
      seed: 1,
      frameCount: 158,
      filenamePrefix: 'cf_no_sparse',
      comfySettings: makeH3Settings('native'),
    });
    expect(withoutSparseCap['14']).toBeUndefined();
  });

  it('sanitizes editorial Chinese headlines, locks silent characters, and emits multi-shot speaker cuts for e2-s12/s18/s20', () => {
    const project = makeProject();
    project.characters = [
      {
        ...structuredClone(project.characters[0]),
        id: 'yunjue',
        name: '云绝',
        role: 'protagonist',
        gender: 'male',
        ageGroup: 'young',
        visualAnchors: {
          ageAndBuild: '20岁清瘦少年剑修，黑色长发半束，灰白染血粗布旧袍，腰悬半截断剑',
          faceAndHair: '',
          outfit: '',
          signatureItem: '',
          compiledPromptEn: '20岁清瘦少年剑修，黑色长发半束，灰白染血粗布旧袍，腰悬半截断剑',
        },
      },
      {
        ...structuredClone(project.characters[0]),
        id: 'luli',
        name: '陆离',
        role: 'antagonist',
        gender: 'male',
        ageGroup: 'young',
        visualAnchors: {
          ageAndBuild: '24岁大师兄，玉冠束发，银白绣金云纹华贵道袍，手持寒光长剑',
          faceAndHair: '',
          outfit: '',
          signatureItem: '',
          compiledPromptEn: '24岁大师兄，玉冠束发，银白绣金云纹华贵道袍，手持寒光长剑',
        },
      },
      {
        ...structuredClone(project.characters[0]),
        id: 'taixu',
        name: '太虚长老',
        role: 'supporting',
        gender: 'male',
        ageGroup: 'elder',
        visualAnchors: {
          ageAndBuild: '70岁宗门长老，白须及胸，紫金刺绣宽袖道袍，手持白色马尾拂尘',
          faceAndHair: '',
          outfit: '',
          signatureItem: '',
          compiledPromptEn: '70岁宗门长老，白须及胸，紫金刺绣宽袖道袍，手持白色马尾拂尘',
        },
      },
      {
        ...structuredClone(project.characters[0]),
        id: 'yunli',
        name: '云璃',
        role: 'supporting',
        gender: 'female',
        ageGroup: 'teen',
        visualAnchors: {
          ageAndBuild: 'Chinese woman, 16, female',
          faceAndHair: 'long black hair tied in a braid',
          outfit: '浅蓝绣金无袖高领仙裙',
          signatureItem: '胸前小玉佩发出柔和金蓝微光',
          compiledPromptEn: 'Chinese woman, 16, braid, 浅蓝绣金无袖高领仙裙, 玉佩',
        },
        voice: {
          ...project.characters[0].voice,
          timbrePrompt: '清脆灵动的十六岁少女声线',
        },
      },
    ];

    // 1. e2-s18: strip "竖屏9:16宏大动作高潮。" and image-gen boilerplate, lock silent yunjue, strong silence guard
    const s18: DramaProject['shots'][number] = {
      ...structuredClone(project.shots[0]),
      id: 'e2-s18',
      index: 18,
      durationSec: 7.4,
      transitionIn: 'flash_white',
      characterIds: ['yunjue', 'yunli'],
      visualPromptEn:
        '竖屏9:16宏大动作高潮。星魂剑冢中央，云璃化作光带围绕云绝旋转。保持脸型、发型、服装、断剑结构一致。不出现多余剑。',
      dialogueLines: [
        {
          id: 'l_s18',
          speakerId: 'yunli',
          speakerName: '云璃',
          text: '云绝，伸手！这一次，我陪你重铸。',
          emotion: 'determined' as never,
          audioDurationSec: 3.58,
        },
      ],
    };
    const s18Motion = compileVideoMotionPrompt(project, s18, { h3Native: true });
    const s18Prompt = buildH3AudioPrompt(project, s18, { mode: 'native', visualPrompt: s18Motion });
    assertCleanH3Prompt(s18Prompt);
    const s18Lines = s18Prompt.split('\n');
    expect(s18Lines[0]).not.toContain('宏大动作高潮');
    expect(s18Lines[0]).not.toContain('保持脸型、发型、服装');
    expect(s18Lines[0]).not.toContain('不出现多余');
    expect(s18Lines[0]).toContain('dark cavernous sword tomb abyss');
    expect(s18Lines[0]).toContain('in stained grey-white robes');
    expect(s18Lines[0]).toContain('remains completely silent with lips firmly closed');
    expect(s18Lines[0]).toContain('zero further speech');
    expect(sanitizeH3VisualPrompt('竖屏9:16过肩镜头，先从云绝肩后看云璃抬下巴。')).not.toMatch(/[一-龥]/);

    // 2. e2-s12: strip "竖屏9:16低角度环绕全景。", no global speaking jaw cue, strong silence lock for 5.6s tail
    const s12: DramaProject['shots'][number] = {
      ...structuredClone(project.shots[0]),
      id: 'e2-s12',
      index: 12,
      durationSec: 7.2,
      transitionIn: 'coherent',
      characterIds: ['yunjue'],
      visualPromptEn: '竖屏9:16低角度环绕全景。星魂剑冢所有残剑形成旋转剑涡。',
      dialogueLines: [
        {
          id: 'l_s12',
          speakerId: 'yunjue',
          speakerName: '云绝',
          text: '那就碎了——再重铸！',
          emotion: 'angry',
          audioDurationSec: 1.79,
        },
      ],
    };
    const s12Motion = compileVideoMotionPrompt(project, s12, { h3Native: true });
    expect(s12Motion).not.toContain('natural speaking jaw');
    const s12Prompt = buildH3AudioPrompt(project, s12, {
      mode: 'native',
      visualPrompt: s12Motion,
      continuity: {
        mode: 'coherent_transition',
        coherentTransitionLeadSec: 2,
        coherentGuideFrameIdx: 48,
      },
    });
    assertCleanH3Prompt(s12Prompt);
    expect(s12Prompt.split('\n')[0]).not.toContain('低角度环绕全景');
    expect(s12Prompt.split('\n')[0]).toContain('zero further speech');

    // 3. e2-s20: 4 characters / 3 speakers -> full visual anchoring, silent yunjue lock, [Shot 2..4] cuts, no singular push-in
    const s20: DramaProject['shots'][number] = {
      ...structuredClone(project.shots[0]),
      id: 'e2-s20',
      index: 20,
      durationSec: 13.4,
      cameraMove: 'push_in',
      transitionIn: 'cut',
      characterIds: ['luli', 'taixu', 'yunjue', 'yunli'],
      visualPromptEn:
        '竖屏9:16交叉剪辑感的悬疑收尾。星魂剑冢上方的空间像暗色水面一样裂开。',
      dialogueLines: [
        { id: 'd1', speakerId: 'luli', speakerName: '陆离', text: '星魂气息……他竟然还没死。', emotion: 'angry', audioDurationSec: 2.72 },
        { id: 'd2', speakerId: 'taixu', speakerName: '太虚长老', text: '传令封山。剑冢里的东西，绝不能让他带走。', emotion: 'angry', audioDurationSec: 5.45 },
        { id: 'd3', speakerId: 'luli', speakerName: '陆离', text: '这一次，我亲自去。', emotion: 'sarcastic', audioDurationSec: 2.36 },
        { id: 'd4', speakerId: 'yunli', speakerName: '云璃', text: '他们追来了。', emotion: 'fearful' as never, audioDurationSec: 1.54 },
      ],
    };
    const s20Motion = compileVideoMotionPrompt(project, s20, { h3Native: true });
    expect(s20Motion).not.toContain('toward the subject');
    expect(s20Motion).toContain('focused on each active speaker');
    expect(s20Motion).not.toContain('Chinese man reacting silently');

    const s20Prompt = buildH3AudioPrompt(project, s20, { mode: 'native', visualPrompt: s20Motion });
    assertCleanH3Prompt(s20Prompt);
    const s20Lines = s20Prompt.split('\n');
    const line0 = s20Lines[0];
    expect(line0).not.toContain('交叉剪辑感的悬疑收尾');
    expect(line0).toContain('in silver-white embroidered robes, wearing a jade crown, holding a long sword');
    expect(line0).toContain('in purple-gold robes, with a white beard, holding a white whisk');
    expect(line0).toContain('in pale blue robes, with a single black braid, wearing a glowing jade pendant');
    expect(line0).toContain(
      'Throughout the shot, the young Chinese man in stained grey-white robes, with half-tied black hair, holding a broken sword remains completely silent with lips firmly closed and never speaks.',
    );
    expect(line0).not.toContain('陆离');
    expect(line0).not.toContain('太虚长老');
    expect(line0).not.toContain('云绝');

    const shotCuts = [...line0.matchAll(/\[Shot (\d+)\] At 00:(\d+\.\d{3}),/g)];
    expect(shotCuts.map((m) => Number(m[1]))).toEqual([2, 3, 4, 5]);
    const timestamps = shotCuts.map((m) => Number(m[2]));
    expect(timestamps[0]).toBeGreaterThanOrEqual(0.6);
    expect(timestamps[1]).toBeGreaterThan(timestamps[0]);
    expect(timestamps[2]).toBeGreaterThan(timestamps[1]);
    expect(timestamps[3]).toBeGreaterThan(timestamps[2]);
    expect(line0).toContain(
      'All visible characters remain completely silent with lips closed during the brief opening establishing beat. [Shot 2] At 00:00.600, the camera cuts to a clear medium close-up of the young Chinese man in silver-white embroidered robes, wearing a jade crown, holding a long sword from <Picture 1>.',
    );
  });

  it('builds chronological [Shot N] timeline with clip_guide offset and 6-section Ref2VA format', () => {
    const project = makeProject();
    const seqShot: DramaProject['shots'][number] = {
      ...structuredClone(project.shots[0]),
      id: 'seq02',
      index: 2,
      durationSec: 12.5,
      characterIds: ['yunjue', 'rival'],
      guideClipFrames: 22,
      dialogueLines: [
        { id: 'd_a', speakerId: 'rival', speakerName: '陆离', text: '把剑令交出来。', emotion: 'angry' },
        { id: 'd_b', speakerId: 'yunjue', speakerName: '云绝', text: '你还不配。', emotion: 'determined' as never },
      ],
      subShots: [
        {
          id: 'sub1',
          startSec: 0,
          visualPromptEn: 'Wide East-side cross-axis shot of the wet bluestone cliff arena in rain, young man on left kneeling, rival on right stepping closer.',
          speakerIds: ['rival'],
          dialogueLineIds: ['d_a'],
        },
        {
          id: 'sub2',
          startSec: 6.0,
          visualPromptEn: 'Over-the-shoulder reverse shot toward the south cliff sea of clouds and warm golden sunset, young man on left looking up sharply toward screen right.',
          speakerIds: ['yunjue'],
          dialogueLineIds: ['d_b'],
        },
      ],
    };

    const prompt = buildH3AudioPrompt(project, seqShot, {
      mode: 'native',
      continuity: { mode: 'clip_guide', guideClipFrames: 22 },
    });
    assertCleanH3Prompt(prompt);
    expect(prompt).toContain('Video-and-audio clip continuation: frames 0 to 21');
    expect(prompt).toContain('Live-action Chinese historical martial-arts television drama');
    expect(prompt).toContain('never 3D animation, never donghua, never CGI doll rendering');
    expect(prompt).toContain('continuing in the same photorealistic live-action film texture');
    expect(prompt).toContain('[Shot 1]');
    // 6.0 + 22/24 = 6.9166 -> 00:06.917
    expect(prompt).toContain('[Shot 2] At 00:06.917,');
    expect(prompt).toContain('<d>[Chinese] 把剑令交出来。</d>');
    expect(prompt).toContain('<d>[Chinese] 你还不配。</d>');

    const ref2vaPrompt = buildH3AudioPrompt(project, seqShot, {
      mode: 'native',
      ref2vaReferences: [
        { kind: 'image', tag: '<Picture 1>', role: 'Yun Jue identity sheet', retention: 'fully_preserved' },
        { kind: 'video', tag: '<Video 1>', role: 'Trailing 22 frames of Seq 01', retention: 'partially_preserved' },
      ],
    });
    const ref2vaLines = ref2vaPrompt.split('\n');
    expect(ref2vaLines).toHaveLength(6);
    const outsideRef2vaDialogue = ref2vaPrompt.replace(/<d>[\s\S]*?<\/d>/g, '');
    expect(outsideRef2vaDialogue).not.toMatch(/[一-龥]/);
    expect(outsideRef2vaDialogue).not.toMatch(/<\/?d>/i);
    expect(ref2vaPrompt).toContain('subject_definitions:');
    expect(ref2vaPrompt).toContain('summary: [image reference + video continuation]');
    expect(ref2vaPrompt).toContain('retention_analysis: <Picture 1>=fully_preserved; <Video 1>=partially_preserved');
    expect(ref2vaPrompt).toContain('detailed_description:');
    expect(ref2vaPrompt).toContain('overall_soundscape:');
    expect(ref2vaPrompt).toContain('non_diegetic_music:');
  });

  it('keeps second narrator line explicitly off-screen and places closed-lips lock before <d>', () => {
    const project = makeProject();
    project.characters = [
      {
        ...project.characters[0],
        id: 'yunjue',
        name: '云绝',
        gender: 'male',
      },
    ];
    const s12Shot: DramaProject['shots'][number] = {
      ...project.shots[0],
      id: 's12',
      durationSec: 13.5,
      characterIds: ['yunjue'],
      dialogueLines: [
        {
          id: 's12-l1',
          speakerId: 'narrator',
          speakerName: '旁白',
          text: '旧剑已折，星魂归位——',
          emotion: 'neutral',
        },
        {
          id: 's12-l2',
          speakerId: 'narrator',
          speakerName: '旁白',
          text: '九霄之上的飞升之门，今日，为他而开。',
          emotion: 'neutral',
        },
      ],
      subShots: [
        {
          id: 's12-sub1',
          startSec: 0,
          shotSize: 'EWS',
          visualPromptEn: 'Dark thunderclouds tear open above golden clouds.',
          speakerIds: ['narrator'],
          dialogueLineIds: ['s12-l1'],
        },
        {
          id: 's12-sub2',
          startSec: 5.2,
          shotSize: 'WS',
          visualPromptEn: 'Young swordsman rides flying swords upward into golden light.',
          speakerIds: ['narrator'],
          dialogueLineIds: ['s12-l2'],
        },
        {
          id: 's12-sub3',
          startSec: 9.6,
          shotSize: 'CU',
          visualPromptEn: 'Young swordsman looks back with lips firmly sealed.',
          speakerIds: [],
          dialogueLineIds: [],
        },
      ],
    };

    const prompt = buildH3AudioPrompt(project, s12Shot, { mode: 'native' });
    assertCleanH3Prompt(prompt);
    const line0 = prompt.split('\n')[0];
    expect(line0).toContain('an unseen off-screen narrator');
    expect(line0).toContain('the same unseen off-screen narrator (S1)');
    expect(line0).not.toMatch(/\.\s+\(S1\)\s+says in an off-screen voiceover/);

    const firstD = line0.indexOf('<d>[Chinese] 旧剑已折');
    const firstLock = line0.indexOf('lips completely closed');
    expect(firstLock).toBeGreaterThan(-1);
    expect(firstLock).toBeLessThan(firstD);

    const secondD = line0.indexOf('<d>[Chinese] 九霄之上');
    const secondLock = line0.lastIndexOf('lips completely closed', secondD);
    expect(secondLock).toBeGreaterThan(firstD);
    expect(secondLock).toBeLessThan(secondD);
    expect(line0).toContain('[Shot 3] At 00:09.600');
  });
});
