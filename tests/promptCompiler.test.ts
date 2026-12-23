import { describe, expect, it } from 'vitest';
import { sanitizeBlueprintResult } from '../src/main/services/llmDirector';
import { GENRE_TEMPLATES, analyzeCommercialPacing, inferCharacterAgeGroup } from '../src/shared/presets';
import {
  adaptVisualAnchorsForGender,
  adaptVisualAnchorsForProfile,
  compileCharacterSheetPrompt,
  compileLocationPrompt,
  compileShotPrompt,
  compileVideoMotionPrompt,
  formatLocationDescription,
  getSdVideoDimensions,
  resolveShotCameraAngle,
} from '../src/shared/promptCompiler';
import type { DramaProject } from '../src/shared/types';

function makeSampleProject(): DramaProject {
  const tpl = GENRE_TEMPLATES[0];
  const bp = tpl.buildBlueprint('测试短剧', '逆袭开篇', 30);
  return {
    id: 'test_proj',
    title: '测试短剧',
    logline: '逆袭开篇',
    genre: 'revenge',
    aspectRatio: '9:16',
    visualStyle: 'cinematic_realism',
    targetDurationSec: 30,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    scriptSummary: bp.scriptSummary,
    characters: bp.characters,
    locations: bp.locations,
    shots: bp.shots,
    editConfig: {
      colorGrade: 'obsidian_gold',
      subtitleStyle: 'viral_bold',
      useProceduralBgm: true,
      bgmVolume: 0.25,
      bgmAutoDucking: true,
      fps: 24,
      letterbox239: false,
    },
  };
}

describe('PromptCompiler & PacingAnalyzer', () => {
  it('weaves locked character visual anchors and location into shot prompt', () => {
    const project = makeSampleProject();
    const shot = project.shots[0];
    const compiled = compileShotPrompt(project, shot);
    expect(compiled.positive).toContain(project.characters[0].visualAnchors.compiledPromptEn);
    expect(compiled.positive).toContain(project.locations[0].visualPromptEn);
    expect(compiled.aspectDimensions).toEqual({ width: 768, height: 1344 });

    const charSheet = compileCharacterSheetPrompt(project, project.characters[0]);
    expect(charSheet.positive).toContain(project.characters[0].visualAnchors.signatureItem);
    expect(charSheet.positive.startsWith('Chinese TV drama casting portrait photo')).toBe(true);
  });

  it('auto-injects Chinese casting cues when LLM omits ethnicity for Chinese characters', () => {
    const project = makeSampleProject();
    project.characters[0] = {
      ...project.characters[0],
      name: '顾长风',
      bio: '隐世豪门继承人',
      visualAnchors: {
        ageAndBuild: '28-year-old athletic man, tall build',
        faceAndHair: 'sharp jawline, neat short black hair, calm eyes',
        outfit: 'tailored black wool coat',
        signatureItem: 'obsidian ring',
        compiledPromptEn:
          '28-year-old athletic man, tall build, sharp jawline, neat short black hair, calm eyes, wearing tailored black wool coat, obsidian ring',
      },
    };

    const charSheet = compileCharacterSheetPrompt(project, project.characters[0]);
    expect(charSheet.positive).toContain('Chinese man');
    expect(charSheet.positive.indexOf('authentic Chinese')).toBeLessThan(
      charSheet.positive.indexOf('ARRI Alexa'),
    );

    const shotPrompt = compileShotPrompt(project, project.shots[0]);
    expect(shotPrompt.positive).toContain('authentic Chinese man');
    expect(shotPrompt.positive).toContain('Chinese cinema film still');
  });

  it('respects explicit non-Chinese ethnicity requests without forcing Chinese casting', () => {
    const project = makeSampleProject();
    const foreignChar = {
      ...project.characters[0],
      name: '亚瑟侦探',
      bio: '来自伦敦的英国侦探',
      visualAnchors: {
        ageAndBuild: '35-year-old British man, tall slender build',
        faceAndHair: 'wavy brown hair, sharp blue eyes',
        outfit: 'classic tweed trench coat',
        signatureItem: 'brass pocket watch',
        compiledPromptEn:
          '35-year-old British man, tall slender build, wavy brown hair, sharp blue eyes, wearing classic tweed trench coat, brass pocket watch',
      },
    };
    project.characters[0] = foreignChar;

    const charSheet = compileCharacterSheetPrompt(project, foreignChar);
    expect(charSheet.positive).not.toContain('authentic Chinese');
    expect(charSheet.positive).toContain('35-year-old British man');
  });

  it('sanitizes LLM blueprint output with Chinese ethnicity anchors and valid Qwen3-TTS voices', () => {
    const sanitized = sanitizeBlueprintResult({
      scriptSummary: '豪门逆袭测试剧本',
      characters: [
        {
          id: 'c1',
          name: '萧尘',
          role: 'protagonist',
          bio: '隐退战神总裁',
          ageAndBuild: '28-year-old athletic man',
          faceAndHair: 'short dark hair, sharp eyes',
          outfit: 'black trench coat',
          signatureItem: 'dragon ring',
        },
        {
          id: 'c2',
          name: '沈清秋',
          role: 'supporting',
          bio: '冷静女总裁千金',
          ageAndBuild: '25-year-old slender woman',
          faceAndHair: 'long dark wavy hair',
          outfit: 'ivory silk blazer',
          signatureItem: 'pearl earrings',
        },
      ],
      locations: [{ id: 'l1', name: '云端宴会厅', timeOfDay: '夜', atmosphere: '金碧辉煌', visualPromptEn: 'luxury banquet hall' }],
      shots: [
        {
          beat: 'hook',
          title: '红酒泼脸',
          durationSec: 3.2,
          shotSize: 'CU',
          cameraMove: 'whip_zoom',
          transitionIn: 'cut',
          characterIds: ['c1'],
          locationId: 'l1',
          visualDescriptionZh: '开局冲突',
          visualPromptEn: 'man staring coldly',
          speakerId: 'c1',
          speakerName: '萧尘',
          dialogueText: '萧尘：“你确定要和我作对？”',
          dialogueEmotion: 'angry',
        },
      ],
    });

    expect(sanitized.characters[0].visualAnchors.ageAndBuild).toContain('Chinese man');
    expect(sanitized.characters[1].visualAnchors.ageAndBuild).toContain('Chinese woman');
    expect(sanitized.characters[0].voice.speakerId).toBe('cn_boss_deep');
    expect(sanitized.characters[1].voice.speakerId).toBe('cn_sweet_female');
    expect(sanitized.shots[0].dialogue?.text).toBe('你确定要和我作对？');
  });

  it('compiles dynamic video motion prompt and safe video dimensions', () => {
    const project = makeSampleProject();
    expect(getSdVideoDimensions('9:16')).toEqual({ width: 512, height: 896 });
    expect(getSdVideoDimensions('16:9')).toEqual({ width: 896, height: 512 });

    const motionPrompt = compileVideoMotionPrompt(project, project.shots[0]);
    expect(motionPrompt).toContain('authentic Chinese cast');
    expect(motionPrompt).toContain(project.shots[0].visualPromptEn);
    expect(motionPrompt).toContain('smooth continuous motion starting seamlessly');
  });

  it('scores commercial pacing for 3-second hook, twist, and cliffhanger', () => {
    const project = makeSampleProject();
    const report = analyzeCommercialPacing(project.shots);
    expect(report.score).toBe(100);
    expect(report.checks.every((c) => c.passed)).toBe(true);
  });

  it('compiles Chinese location name, timeOfDay, and atmosphere while ignoring generic placeholder', () => {
    const project = makeSampleProject();
    const loc = {
      id: 'loc_custom',
      name: '江南烟雨石板古桥',
      timeOfDay: '清晨薄雾',
      atmosphere: '青瓦白墙、垂柳乌篷船倒映水面',
      visualPromptEn: 'cinematic interior environment, atmospheric lighting, high detail',
      locked: true,
    };
    const desc = formatLocationDescription(loc);
    expect(desc).toContain('江南烟雨石板古桥');
    expect(desc).toContain('清晨薄雾');
    expect(desc).toContain('青瓦白墙、垂柳乌篷船倒映水面');
    expect(desc).not.toContain('cinematic interior environment');

    const compiled = compileLocationPrompt(project, loc);
    expect(compiled.positive.startsWith('江南烟雨石板古桥')).toBe(true);
    expect(compiled.positive).not.toContain('cinematic interior environment');

    const customEnLoc = { ...loc, visualPromptEn: 'ancient stone arch bridge over misty canal' };
    expect(compileLocationPrompt(project, customEnLoc).positive).toContain(
      'ancient stone arch bridge over misty canal',
    );
  });

  it('switches character gender cleanly in visual anchors and character sheet prompts (male <-> female)', () => {
    const project = makeSampleProject();
    const maleLead = project.characters[0]; // 林默 (male starter character)
    const adaptedFemaleAnchors = adaptVisualAnchorsForGender(maleLead.visualAnchors, 'female');
    expect(adaptedFemaleAnchors.ageAndBuild).toContain('Chinese woman');
    expect(adaptedFemaleAnchors.ageAndBuild).not.toMatch(/\bman\b/i);
    expect(adaptedFemaleAnchors.faceAndHair).toContain('long dark hair');

    // Even if visualAnchors were NOT rewritten yet, setting gender: 'female' must still produce female prompt & negative male cues
    const femaleWithOldMaleAnchors = { ...maleLead, gender: 'female' as const };
    const femalePrompt = compileCharacterSheetPrompt(project, femaleWithOldMaleAnchors);
    expect(femalePrompt.positive).toContain('Chinese woman actress');
    expect(femalePrompt.positive).not.toMatch(/\bman\b|\bmale\b|Chinese man/i);
    expect(femalePrompt.negative).toContain('man, male, boy, beard');

    // Reverse check: female character switched to male
    const femaleLead = project.characters[2]; // 苏晴
    const adaptedMaleAnchors = adaptVisualAnchorsForGender(femaleLead.visualAnchors, 'male');
    expect(adaptedMaleAnchors.ageAndBuild).toContain('Chinese man');
    expect(adaptedMaleAnchors.ageAndBuild).not.toMatch(/\bwoman\b/i);
    const malePrompt = compileCharacterSheetPrompt(project, {
      ...femaleLead,
      gender: 'male',
      visualAnchors: adaptedMaleAnchors,
    });
    expect(malePrompt.positive).toContain('Chinese man actor');
    expect(malePrompt.positive).not.toMatch(/\bwoman\b|\bfemale\b|Chinese woman/i);
    expect(malePrompt.negative).toContain('woman, female, girl');
  });

  it('assigns non-frontal cinematic camera angles and anti-mugshot negatives by default', () => {
    const project = makeSampleProject();
    const resolvedAngles = project.shots.map((shot) => resolveShotCameraAngle(project, shot));
    expect(resolvedAngles.every((a) => a !== 'front_eye_contact')).toBe(true);
    expect(new Set(resolvedAngles).size).toBeGreaterThanOrEqual(2);

    const compiledNonFront = compileShotPrompt(project, project.shots[0]);
    expect(compiledNonFront.positive).toContain('never looking into lens');
    expect(compiledNonFront.negative).toContain('front-facing mugshot');
    expect(compiledNonFront.negative).toContain('looking at camera');

    const frontOptInShot = { ...project.shots[0], cameraAngle: 'front_eye_contact' as const };
    const compiledFront = compileShotPrompt(project, frontOptInShot);
    expect(compiledFront.negative).not.toContain('front-facing mugshot');
  });

  it('compiles accurate visual prompts across child, teen, middle, and elder age groups', () => {
    const project = makeSampleProject();
    const base = project.characters[0];

    const childAnchors = adaptVisualAnchorsForProfile(base.visualAnchors, 'male', 'child');
    const childSheet = compileCharacterSheetPrompt(project, {
      ...base,
      name: '阿宝',
      gender: 'male',
      ageGroup: 'child',
      visualAnchors: childAnchors,
    });
    expect(childSheet.positive).toContain('child boy');
    expect(childSheet.negative).toContain('elderly');

    const elderAnchors = adaptVisualAnchorsForProfile(base.visualAnchors, 'female', 'elder');
    const elderSheet = compileCharacterSheetPrompt(project, {
      ...base,
      name: '林老夫人',
      gender: 'female',
      ageGroup: 'elder',
      visualAnchors: elderAnchors,
    });
    expect(elderSheet.positive).toContain('elderly senior');
    expect(elderSheet.positive).toContain('silver-white hair');
    expect(elderSheet.negative).toContain('child');
  });

  it('resolves group_ensemble for 3+ characters, includes silent onlookers/extras, prevShot continuity, and enriched templates', () => {
    const project = makeSampleProject();
    // Ensure the 4 upgraded genre templates each build 3-4 cross-age cast, natural durations (4.5-9.0s), and multi-turn dialogue
    const upgradedIds = new Set(['revenge', 'suspense', 'romance', 'xianxia']);
    for (const tpl of GENRE_TEMPLATES.filter((t) => upgradedIds.has(t.id))) {
      const bp = tpl.buildBlueprint(`《${tpl.name}测试》`, tpl.sampleIdea, 45);
      expect(bp.characters.length).toBeGreaterThanOrEqual(3);
      const ages = new Set(bp.characters.map((c) => c.ageGroup ?? inferCharacterAgeGroup(c)));
      expect(ages.size).toBeGreaterThanOrEqual(2);
      const multiTurnShots = bp.shots.filter((s) => (s.dialogueLines?.length ?? 0) >= 2);
      expect(multiTurnShots.length).toBeGreaterThanOrEqual(1);
      for (const s of bp.shots) {
        expect(s.durationSec).toBeGreaterThanOrEqual(4.5);
        expect(s.durationSec).toBeLessThanOrEqual(9.0);
      }
      const report = analyzeCommercialPacing(bp.shots);
      expect(report.score).toBe(100);
      expect(report.checks.find((c) => c.id === 'hook')?.passed).toBe(true);
      expect(report.checks.find((c) => c.id === 'rhythm')?.passed).toBe(true);
    }

    // 3+ characterIds -> group_ensemble + speaking/onlooker distinction + extrasDescription + prevShot continuity
    const multiShot = {
      ...project.shots[1],
      cameraAngle: 'auto' as const,
      characterIds: project.characters.slice(0, 3).map((c) => c.id),
      extrasDescription: '宴会厅四周窃窃私语的宾客、持盘侍者',
    };
    const resolvedAngle = resolveShotCameraAngle(project, multiShot);
    expect(resolvedAngle).toBe('group_ensemble');

    const prevSameLoc = {
      ...project.shots[0],
      locationId: multiShot.locationId,
    };
    const compiled = compileShotPrompt(project, multiShot, prevSameLoc);
    expect(compiled.positive).toContain('cinematic multi-character ensemble staging');
    expect(compiled.positive).toContain('silent onlooker reacting naturally');
    expect(compiled.positive).toContain('background non-speaking extras');
    expect(compiled.positive).toContain('continuing seamlessly in the exact same lighting');

    const videoPrompt = compileVideoMotionPrompt(project, multiShot);
    expect(videoPrompt).toContain('reacting silently with subtle breathing and eye movement');
    expect(videoPrompt).toContain('background non-speaking onlookers');

    const soloSpeakerShot = {
      ...multiShot,
      dialogueLines: [
        { id: 'dl_solo', speakerId: project.characters[0].id, speakerName: project.characters[0].name, text: '都退下。', emotion: 'neutral' as const },
      ],
    };
    const audioDrivenPrompt = compileVideoMotionPrompt(project, soloSpeakerShot, { audioDriven: true });
    expect(audioDrivenPrompt).toContain('synchronized lip articulation matching spoken audio cadence');
    expect(audioDrivenPrompt).toContain('ONLY the ');
    expect(audioDrivenPrompt).toContain('is speaking aloud');
    expect(audioDrivenPrompt).toContain('wearing ');
    expect(audioDrivenPrompt).toContain('lips firmly closed and sealed shut');

    const twoSpeakerShot = {
      ...multiShot,
      dialogueLines: [
        { id: 'dl_a', speakerId: project.characters[0].id, speakerName: project.characters[0].name, text: '你来了。', emotion: 'neutral' as const },
        { id: 'dl_b', speakerId: project.characters[1].id, speakerName: project.characters[1].name, text: '我一直都在。', emotion: 'neutral' as const },
      ],
    };
    const twoSpeakerPrompt = compileVideoMotionPrompt(project, twoSpeakerShot, { audioDriven: true });
    expect(twoSpeakerPrompt).toContain('speaks only in turn with natural lip movement');
    expect(twoSpeakerPrompt).toContain('lips firmly closed and sealed shut');

    const silentShot = {
      ...project.shots[0],
      dialogue: undefined,
      dialogueLines: [],
    };
    const silentVideoPrompt = compileVideoMotionPrompt(project, silentShot);
    expect(silentVideoPrompt).toContain('lips closed');
  });

  it('orders multi-speaker S2V prompts by dialogue speaking order and isolates per-turn activeSpeakerId', () => {
    const project = makeSampleProject();
    // Global character registration has female first [0] and male second [1]
    const femaleChar = {
      ...project.characters[2],
      id: 'c_female',
      name: '温乔',
      gender: 'female' as const,
      visualAnchors: {
        ...project.characters[2].visualAnchors,
        outfit: 'Blue sweater over a white blouse',
      },
    };
    const maleChar = {
      ...project.characters[0],
      id: 'c_male',
      name: '林默',
      gender: 'male' as const,
      visualAnchors: {
        ...project.characters[0].visualAnchors,
        outfit: 'Navy blazer over a gray shirt',
      },
    };
    project.characters = [femaleChar, maleChar];

    const shot2 = {
      ...project.shots[1],
      characterIds: ['c_female', 'c_male'],
      visualPromptEn: 'A 32-year-old Chinese man approaching a crouching woman in a convenience store',
      dialogueLines: [
        {
          id: 'dl_1',
          speakerId: 'c_male',
          speakerName: '林默',
          text: '你躲这雨多久了？',
          emotion: 'neutral' as const,
        },
        {
          id: 'dl_2',
          speakerId: 'c_female',
          speakerName: '温乔',
          text: '我刚进来。',
          emotion: 'angry' as const,
        },
      ],
    };

    const fullTurnPrompt = compileVideoMotionPrompt(project, shot2, { audioDriven: true });
    expect(fullTurnPrompt.indexOf('Chinese man wearing Navy blazer')).toBeLessThan(
      fullTurnPrompt.indexOf('Chinese woman wearing Blue sweater'),
    );
    expect(fullTurnPrompt).toContain('First ONLY the Chinese man wearing Navy blazer');
    expect(fullTurnPrompt).toContain('next ONLY the Chinese woman wearing Blue sweater');

    const turn1Prompt = compileVideoMotionPrompt(project, shot2, {
      audioDriven: true,
      activeSpeakerId: 'c_male',
      activeEmotion: 'neutral',
    });
    expect(turn1Prompt).toContain('ONLY the Chinese man wearing Navy blazer');
    expect(turn1Prompt).toContain('Chinese woman wearing Blue sweater');
    expect(turn1Prompt).toContain('lips firmly closed and sealed shut');
    expect(turn1Prompt.indexOf('listens completely silently')).toBeLessThan(
      turn1Prompt.indexOf(shot2.visualPromptEn),
    );

    const turn2Prompt = compileVideoMotionPrompt(project, shot2, {
      audioDriven: true,
      activeSpeakerId: 'c_female',
      activeEmotion: 'angry',
    });
    expect(turn2Prompt).toContain('ONLY the Chinese woman wearing Blue sweater');
    expect(turn2Prompt).toContain('intense sharp gaze and furrowed brow');
    expect(turn2Prompt.indexOf('ONLY the Chinese woman')).toBeLessThan(
      turn2Prompt.indexOf(shot2.visualPromptEn),
    );

    const narratorTurnPrompt = compileVideoMotionPrompt(project, shot2, {
      audioDriven: true,
      activeSpeakerId: 'narrator',
    });
    expect(narratorTurnPrompt).toContain('voice-over narration from off-screen');
    expect(narratorTurnPrompt).toContain('all on-screen characters remain completely silent');

    const h3NativePrompt = compileVideoMotionPrompt(project, shot2, { h3Native: true });
    expect(h3NativePrompt).not.toContain('natural speaking jaw');
    expect(h3NativePrompt).not.toContain('natural speaking mouth');
    expect(h3NativePrompt).not.toContain('toward the subject');
  });
});
