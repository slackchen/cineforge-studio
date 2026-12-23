import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  evaluateStoryboardQuality,
  generateStoryboardFromLockedBible,
  sanitizeBlueprintResult,
} from '../src/main/services/llmDirector';
import { ProjectStore } from '../src/main/services/projectStore';
import { getDefaultSettings } from '../src/main/services/settingsStore';
import { buildSrt, wrapSubtitleText } from '../src/main/services/subtitleBuilder';
import { VramCoordinator } from '../src/main/services/vramCoordinator';
import {
  extractEmotionAndCleanDialogue,
  getShotDialogueLines,
  repairCollapsedSpeakersAcrossShots,
  stripStageDirections,
  syncShotDialogueFields,
} from '../src/shared/dialogueSanitizer';
import type { CharacterAsset, ShotItem } from '../src/shared/types';

const tmpDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

const SAMPLE_CHARS: CharacterAsset[] = [
  {
    id: '1',
    name: '温乔',
    role: 'protagonist',
    gender: 'female',
    ageGroup: 'young',
    bio: '插画师',
    visualAnchors: {
      ageAndBuild: '27-year-old Chinese woman',
      faceAndHair: 'black hair',
      outfit: 'blue sweater',
      signatureItem: 'sketchbook',
      compiledPromptEn: '27-year-old Chinese woman, black hair, blue sweater',
    },
    voice: { speakerId: 'cn_queen_female', rate: 1, defaultEmotion: 'neutral' },
    seed: 1001,
    locked: true,
  },
  {
    id: '2',
    name: '林默',
    role: 'supporting',
    gender: 'male',
    ageGroup: 'young',
    bio: '冷面新上司',
    visualAnchors: {
      ageAndBuild: '32-year-old Chinese man',
      faceAndHair: 'black hair',
      outfit: 'navy blazer',
      signatureItem: 'briefcase',
      compiledPromptEn: '32-year-old Chinese man, black hair, navy blazer',
    },
    voice: { speakerId: 'cn_hero_young', rate: 1, defaultEmotion: 'neutral' },
    seed: 2002,
    locked: true,
  },
];

describe('dialogueSanitizer & multi-speaker attribution', () => {
  it('strips full-width and half-width stage direction brackets and extracts emotion cleanly', () => {
    expect(stripStageDirections('(低声)你别走')).toBe('你别走');
    expect(stripStageDirections('（震惊）真的吗？（后退一步）')).toBe('真的吗？');
    expect(stripStageDirections('[冷笑]凭你？')).toBe('凭你？');
    expect(stripStageDirections('【愤怒】滚出去！')).toBe('滚出去！');

    const extracted = extractEmotionAndCleanDialogue('林默（低声）：你先听我解释。', 'neutral');
    expect(extracted.explicitSpeakerName).toBe('林默');
    expect(extracted.emotion).toBe('whisper');
    expect(extracted.text).toBe('你先听我解释。');

    expect(wrapSubtitleText('（惊恐）别过来！', 12)).toEqual(['别过来！']);
    const srt = buildSrt(
      [{ index: 1, startSec: 0, endSec: 2, speaker: '温乔', text: '(低声)这...这是什么？' }],
      '9:16',
    );
    expect(srt).not.toContain('低声');
    expect(srt).toContain('这...这是什么？');
  });

  it('repairs collapsed 8-shot dialogue from real project《失约的第七个春天》and strips stage brackets', () => {
    const legacyShots: ShotItem[] = [
      {
        id: 's1',
        index: 1,
        beat: 'hook',
        title: '雨夜便利店',
        durationSec: 3,
        shotSize: 'MCU',
        cameraMove: 'push_in',
        transitionIn: 'dissolve',
        characterIds: ['1'],
        visualDescriptionZh: '温乔站在收银台前低头看着素描本。',
        visualPromptEn: 'woman in convenience store',
        negativePromptEn: '',
        dialogue: { speakerId: '1', speakerName: '温乔', text: '（低声）这...这是什么？', emotion: 'neutral' },
        takes: [],
        status: 'draft',
      },
      {
        id: 's2',
        index: 2,
        beat: 'escalation',
        title: '红绳浮现',
        durationSec: 3.3,
        shotSize: 'MCU',
        cameraMove: 'push_in',
        transitionIn: 'dissolve',
        characterIds: ['1'],
        visualDescriptionZh: '镜头聚焦在温乔手腕上的红绳。',
        visualPromptEn: 'red rope on wrist',
        negativePromptEn: '',
        dialogue: { speakerId: '1', speakerName: '温乔', text: '（震惊）这...这是什么？', emotion: 'neutral' },
        takes: [],
        status: 'draft',
      },
      {
        id: 's3',
        index: 3,
        beat: 'escalation',
        title: '林默登场',
        durationSec: 3.6,
        shotSize: 'MCU',
        cameraMove: 'push_in',
        transitionIn: 'dissolve',
        characterIds: ['2', '1'],
        visualDescriptionZh: '林默走进便利店，走到温乔面前递上一杯热咖啡。',
        visualPromptEn: 'man handing coffee',
        negativePromptEn: '',
        dialogue: { speakerId: '1', speakerName: '温乔', text: '（平静）温乔，我需要你帮忙。', emotion: 'neutral' },
        takes: [],
        status: 'draft',
      },
      {
        id: 's4',
        index: 4,
        beat: 'escalation',
        title: '红绳反应',
        durationSec: 3.9,
        shotSize: 'MCU',
        cameraMove: 'push_in',
        transitionIn: 'dissolve',
        characterIds: ['1'],
        visualDescriptionZh: '温乔猛地后退一步，眼神充满恐惧。',
        visualPromptEn: 'woman steps back',
        negativePromptEn: '',
        dialogue: { speakerId: '1', speakerName: '温乔', text: '（惊恐）你...你到底是谁？', emotion: 'neutral' },
        takes: [],
        status: 'draft',
      },
      {
        id: 's5',
        index: 5,
        beat: 'escalation',
        title: '办公室场景',
        durationSec: 3.6,
        shotSize: 'MCU',
        cameraMove: 'push_in',
        transitionIn: 'dissolve',
        characterIds: ['2', '1'],
        visualDescriptionZh: '林默坐在办公桌前，温乔站在他对面。',
        visualPromptEn: 'man at office desk',
        negativePromptEn: '',
        dialogue: { speakerId: '1', speakerName: '温乔', text: '（冷静）温乔，你必须知道真相。', emotion: 'neutral' },
        takes: [],
        status: 'draft',
      },
      {
        id: 's6',
        index: 6,
        beat: 'escalation',
        title: '红绳线索',
        durationSec: 3.5,
        shotSize: 'MCU',
        cameraMove: 'push_in',
        transitionIn: 'dissolve',
        characterIds: ['1'],
        visualDescriptionZh: '温乔的眼神透露出一丝不安。',
        visualPromptEn: 'close up eyes',
        negativePromptEn: '',
        dialogue: { speakerId: '1', speakerName: '温乔', text: '（疑惑）这...这到底是什么？', emotion: 'neutral' },
        takes: [],
        status: 'draft',
      },
      {
        id: 's7',
        index: 7,
        beat: 'escalation',
        title: '林默解释',
        durationSec: 3.5,
        shotSize: 'MCU',
        cameraMove: 'push_in',
        transitionIn: 'dissolve',
        characterIds: ['2', '1'],
        visualDescriptionZh: '林默站起身走向温乔，开始解释红绳的来历。',
        visualPromptEn: 'man explains',
        negativePromptEn: '',
        dialogue: { speakerId: '1', speakerName: '温乔', text: '（严肃）这是连接你与过去的关键。', emotion: 'neutral' },
        takes: [],
        status: 'draft',
      },
      {
        id: 's8',
        index: 8,
        beat: 'cliffhanger',
        title: '雨夜终章',
        durationSec: 3.7,
        shotSize: 'MCU',
        cameraMove: 'push_in',
        transitionIn: 'dissolve',
        characterIds: ['1', '2'],
        visualDescriptionZh: '林默和温乔站在门口对视。',
        visualPromptEn: 'two standing at door',
        negativePromptEn: '',
        dialogue: { speakerId: '1', speakerName: '温乔', text: '（低语）我...我到底是谁？', emotion: 'neutral' },
        takes: [],
        status: 'draft',
      },
    ];

    const repaired = repairCollapsedSpeakersAcrossShots(legacyShots, SAMPLE_CHARS);
    expect(repaired.fixedCount).toBeGreaterThanOrEqual(8);

    const speakers = repaired.shots.map((s) => s.dialogue?.speakerName);
    expect(speakers).toEqual(['温乔', '温乔', '林默', '温乔', '林默', '温乔', '林默', '温乔']);

    for (const s of repaired.shots) {
      expect(s.dialogue?.text).not.toMatch(/[（(【\[]/);
    }
    expect(repaired.shots[0].dialogue?.emotion).toBe('whisper');
    expect(repaired.shots[1].dialogue?.emotion).toBe('shocked');
    expect(repaired.shots[7].dialogue?.emotion).toBe('whisper');
  });

  it('splits multi-speaker dialogue in a single LLM shot and respects explicit prefixes', () => {
    const blueprint = sanitizeBlueprintResult({
      scriptSummary: '便利店重逢',
      characters: [
        {
          id: '1',
          name: '温乔',
          role: 'protagonist',
          bio: '插画师',
          ageAndBuild: '27-year-old Chinese woman',
          faceAndHair: 'black hair',
          outfit: 'blue sweater',
          signatureItem: 'sketchbook',
        },
        {
          id: '2',
          name: '林默',
          role: 'supporting',
          bio: '冷面新上司',
          ageAndBuild: '32-year-old Chinese man',
          faceAndHair: 'black hair',
          outfit: 'navy blazer',
          signatureItem: 'red cord',
        },
      ],
      locations: [
        {
          id: 'loc1',
          name: '便利店',
          timeOfDay: '雨夜',
          atmosphere: '昏黄暖光',
          visualPromptEn: 'convenience store at rainy night',
        },
      ],
      shots: [
        {
          beat: 'hook',
          title: '红绳对峙',
          durationSec: 5.0,
          shotSize: 'MCU',
          cameraMove: 'push_in',
          transitionIn: 'cut',
          characterIds: ['2', '1'],
          locationId: 'loc1',
          visualDescriptionZh: '林默递过热咖啡，温乔盯着他腕间的红绳。',
          visualPromptEn: 'man handing coffee to shocked woman',
          speakerId: '1',
          dialogueText: '林默（低声）：温乔，别躲了。\n温乔（震惊）：你手上的红绳哪来的？',
        },
        {
          beat: 'cliffhanger',
          title: '真相留白',
          durationSec: 3.4,
          shotSize: 'CU',
          cameraMove: 'static',
          transitionIn: 'cut',
          characterIds: ['2', '1'],
          locationId: 'loc1',
          visualDescriptionZh: '林默嘴角微扬。',
          visualPromptEn: 'man slight smile',
          speakerId: '1',
          dialogueText: '林默（冷笑）：七年前你失约那天留下的。',
        },
      ],
    });

    expect(blueprint.shots).toHaveLength(2);
    expect(blueprint.shots[0].dialogueLines).toHaveLength(2);
    expect(blueprint.shots[0].dialogueLines?.[0].speakerName).toBe('林默');
    expect(blueprint.shots[0].dialogueLines?.[0].text).toBe('温乔，别躲了。');
    expect(blueprint.shots[0].dialogueLines?.[0].emotion).toBe('whisper');

    expect(blueprint.shots[0].dialogueLines?.[1].speakerName).toBe('温乔');
    expect(blueprint.shots[0].dialogueLines?.[1].text).toBe('你手上的红绳哪来的？');
    expect(blueprint.shots[0].dialogueLines?.[1].emotion).toBe('shocked');

    expect(blueprint.shots[1].dialogue?.speakerName).toBe('林默');
    expect(blueprint.shots[1].dialogue?.emotion).toBe('sarcastic');
  });

  it('keeps multi-turn dialogueLines synced with legacy dialogue and repairs collapsed multi-line turns', () => {
    const rawShot: ShotItem = {
      id: 'multi_1',
      index: 1,
      beat: 'escalation',
      title: '大厅对峙',
      durationSec: 6.2,
      shotSize: 'MS',
      cameraMove: 'push_in',
      transitionIn: 'cut',
      characterIds: ['1', '2'],
      visualDescriptionZh: '温乔与林默在大厅对峙。',
      visualPromptEn: 'two people facing off in hall',
      negativePromptEn: '',
      dialogueLines: [
        {
          id: 'l1',
          speakerId: '1',
          speakerName: '温乔',
          text: '（低声）温乔，我其实一直在找你。',
          emotion: 'neutral',
        },
        {
          id: 'l2',
          speakerId: '1',
          speakerName: '温乔',
          text: '林默：那你为什么七年都不联系我？',
          emotion: 'neutral',
        },
        {
          id: 'l3',
          speakerId: '1',
          speakerName: '温乔',
          text: '(震惊)你根本不知道那天发生了什么！',
          emotion: 'neutral',
        },
      ],
      takes: [],
      status: 'draft',
    };

    const synced = syncShotDialogueFields(rawShot, rawShot.dialogueLines!);
    expect(synced.dialogue?.text).toBe('（低声）温乔，我其实一直在找你。');
    expect(getShotDialogueLines(synced)).toHaveLength(3);

    const repaired = repairCollapsedSpeakersAcrossShots([synced], SAMPLE_CHARS);
    const lines = repaired.shots[0].dialogueLines!;
    expect(lines).toHaveLength(3);
    // Turn 1 addressed 温乔 -> repaired to 林默, whisper extracted
    expect(lines[0].speakerName).toBe('林默');
    expect(lines[0].text).toBe('温乔，我其实一直在找你。');
    expect(lines[0].emotion).toBe('whisper');
    // Turn 2 had "林默：" prefix removed cleanly
    expect(lines[1].text).toBe('那你为什么七年都不联系我？');
    // Turn 3 had "(震惊)" stripped cleanly
    expect(lines[2].text).toBe('你根本不知道那天发生了什么！');
    expect(lines[2].emotion).toBe('shocked');
  });

  it('prunes verbatim cyclic duplicate shots in sanitizeBlueprintResult and preserves sequential indices', () => {
    const bp = sanitizeBlueprintResult({
      scriptSummary: '防循环测试',
      characters: [
        { id: 'c1', name: '温乔', role: 'protagonist', gender: 'female', ageGroup: 'young', bio: '插画师', ageAndBuild: '25-year-old Chinese woman', faceAndHair: 'dark hair', outfit: 'coat', signatureItem: 'ring' },
        { id: 'c2', name: '林默', role: 'supporting', gender: 'male', ageGroup: 'young', bio: '甲方总监', ageAndBuild: '29-year-old Chinese man', faceAndHair: 'short dark hair', outfit: 'suit', signatureItem: 'red cord' },
      ],
      locations: [{ id: 'l1', name: '会议室', timeOfDay: '上午', atmosphere: '紧张', visualPromptEn: 'modern boardroom' }],
      shots: [
        { beat: 'hook', title: '旧物重逢', durationSec: 5.0, shotSize: 'MCU', cameraMove: 'push_in', transitionIn: 'cut', characterIds: ['c1', 'c2'], locationId: 'l1', visualDescriptionZh: '会议室对峙', visualPromptEn: 'boardroom', speakerId: 'c1', speakerName: '温乔', dialogueText: '你手腕上的红绳怎么还在？' },
        { beat: 'setup', title: '刻意回避', durationSec: 5.2, shotSize: 'MS', cameraMove: 'static', transitionIn: 'cut', characterIds: ['c2', 'c1'], locationId: 'l1', visualDescriptionZh: '林默拉下袖口', visualPromptEn: 'man hides wrist', speakerId: 'c2', speakerName: '林默', dialogueText: '温小姐认错人了。' },
        { beat: 'twist', title: '母亲施压', durationSec: 5.5, shotSize: 'MS', cameraMove: 'pan_left', transitionIn: 'cut', characterIds: ['c1', 'c2'], locationId: 'l1', visualDescriptionZh: '会议中断', visualPromptEn: 'boardroom silence', speakerId: 'c1', speakerName: '温乔', dialogueText: '那七年前雨夜的伞也是认错人？' },
        // Verbatim duplicates mimicking a 4B loop:
        { beat: 'escalation', title: '母亲施压', durationSec: 5.5, shotSize: 'MS', cameraMove: 'pan_left', transitionIn: 'cut', characterIds: ['c1', 'c2'], locationId: 'l1', visualDescriptionZh: '会议中断', visualPromptEn: 'boardroom silence', speakerId: 'c1', speakerName: '温乔', dialogueText: '那七年前雨夜的伞也是认错人？' },
        { beat: 'cliffhanger', title: '真相落地', durationSec: 4.8, shotSize: 'CU', cameraMove: 'push_in', transitionIn: 'cut', characterIds: ['c2'], locationId: 'l1', visualDescriptionZh: '林默沉默', visualPromptEn: 'close up man', speakerId: 'c2', speakerName: '林默', dialogueText: '散会后在楼下旧书店见。' },
      ],
    });
    expect(bp.shots).toHaveLength(4);
    expect(bp.shots.map((s) => s.index)).toEqual([1, 2, 3, 4]);
    expect(bp.shots.map((s) => s.title)).toEqual(['旧物重逢', '刻意回避', '母亲施压', '真相落地']);
  });

  it('distributes speakers cleanly across project characters in offline generateStoryboardFromLockedBible', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-sb-chars-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    const created = await store.createProject({
      title: '《多角分布测试》',
      genre: 'revenge',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
    });
    const settings = getDefaultSettings(workspace);
    settings.llm.mode = 'offline_template';
    const vram = new VramCoordinator();

    const res = await generateStoryboardFromLockedBible(settings, created, vram);
    const validIds = new Set([...created.characters.map((c) => c.id), 'narrator']);
    const usedSpeakers = new Set(res.project.shots.map((s) => s.dialogue?.speakerId).filter(Boolean));
    expect(usedSpeakers.size).toBeGreaterThanOrEqual(2);
    for (const s of res.project.shots) {
      if (s.dialogue?.speakerId) {
        expect(validIds.has(s.dialogue.speakerId)).toBe(true);
      }
      for (const cid of s.characterIds) {
        expect(created.characters.some((c) => c.id === cid)).toBe(true);
      }
    }
  });

  it('prunes near-duplicate silent loop shots in sanitizeBlueprintResult (sketchbook convenience store loop)', () => {
    const bp = sanitizeBlueprintResult({
      scriptSummary: '防近重复空转测试',
      characters: SAMPLE_CHARS,
      locations: [
        { id: '1', name: '便利店', timeOfDay: '雨夜', atmosphere: '微冷', visualPromptEn: 'convenience store' },
      ],
      shots: [
        { beat: 'setup', title: '雨夜便利店', durationSec: 4.5, shotSize: 'CU', cameraMove: 'static', transitionIn: 'dissolve', characterIds: ['1'], locationId: '1', visualDescriptionZh: '温乔站在便利店门口，雨水顺着发梢滴落，她低头看着手中的 sketchbook，眼神略显疲惫。', visualPromptEn: 's1' },
        { beat: 'setup', title: '雨中便利店', durationSec: 4.5, shotSize: 'CU', cameraMove: 'static', transitionIn: 'dissolve', characterIds: ['1'], locationId: '1', visualDescriptionZh: '温乔走进便利店，雨水顺着发梢滴落，她低头看着手中的 sketchbook，眼神略显疲惫。', visualPromptEn: 's2' },
        { beat: 'setup', title: '便利店内景', durationSec: 4.5, shotSize: 'CU', cameraMove: 'static', transitionIn: 'dissolve', characterIds: ['1'], locationId: '1', visualDescriptionZh: '温乔站在便利店内，雨水顺着发梢滴落，她低头看着手中的 sketchbook，眼神略显疲惫。', visualPromptEn: 's3' },
        { beat: 'setup', title: '便利店外景', durationSec: 4.5, shotSize: 'CU', cameraMove: 'static', transitionIn: 'dissolve', characterIds: ['1'], locationId: '1', visualDescriptionZh: '温乔站在便利店外，雨水顺着发梢滴落，她低头看着手中的 sketchbook，眼神略显疲惫。', visualPromptEn: 's4' },
      ],
    });
    expect(bp.shots).toHaveLength(1);
  });

  it('evaluates storyboard quality for dialogue coverage, line length, multi-speaker balance, and beats', () => {
    const baseShot: ShotItem = {
      id: 's1',
      index: 1,
      beat: 'hook',
      title: '开场',
      durationSec: 5,
      shotSize: 'MCU',
      cameraMove: 'static',
      cameraAngle: 'two_shot',
      transitionIn: 'cut',
      characterIds: ['1', '2'],
      locationId: '1',
      visualDescriptionZh: '两人在雨夜便利店门口对峙。',
      visualPromptEn: 'two shot',
      negativePromptEn: 'blurry',
      takes: [],
      status: 'draft',
    };

    const silentReport = evaluateStoryboardQuality([baseShot, { ...baseShot, id: 's2', index: 2 }], SAMPLE_CHARS);
    expect(silentReport.ok).toBe(false);
    expect(silentReport.speakingShotCount).toBe(0);

    const soloSpeakerShots = ['hook', 'setup', 'escalation', 'twist', 'climax'].map((beat, i) =>
      syncShotDialogueFields(
        { ...baseShot, id: `s_${i}`, index: i + 1, beat: beat as ShotItem['beat'] },
        [{ id: `dl_${i}`, speakerId: '1', speakerName: '温乔', text: `第${i + 1}句只有主角一个人的长台词。`, emotion: 'angry' }],
      ),
    );
    const soloReport = evaluateStoryboardQuality(soloSpeakerShots, SAMPLE_CHARS);
    expect(soloReport.ok).toBe(false);
    expect(soloReport.uniqueSpeakers).toBe(1);

    const shortFillerShots = soloSpeakerShots.map((s, i) =>
      syncShotDialogueFields(s, [
        { id: `dl_${i}`, speakerId: i % 2 === 0 ? '1' : '2', speakerName: i % 2 === 0 ? '温乔' : '林默', text: '嗯。', emotion: 'neutral' },
      ]),
    );
    const shortReport = evaluateStoryboardQuality(shortFillerShots, SAMPLE_CHARS);
    expect(shortReport.ok).toBe(false);
    expect(shortReport.avgLineLen).toBeLessThan(4);

    const validShots = soloSpeakerShots.map((s, i) =>
      syncShotDialogueFields(s, [
        {
          id: `dl_${i}`,
          speakerId: i % 2 === 0 ? '1' : '2',
          speakerName: i % 2 === 0 ? '温乔' : '林默',
          text: `第${i + 1}镜推进冲突的具体中文对白内容。`,
          emotion: 'angry',
        },
      ]),
    );
    const validReport = evaluateStoryboardQuality(validShots, SAMPLE_CHARS);
    expect(validReport.ok).toBe(true);
    expect(validReport.uniqueSpeakers).toBe(2);
    expect(validReport.speakingShotCount).toBe(5);
  });

  it('retries failed silent storyboards and falls back cleanly in generateStoryboardFromLockedBible', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-sb-retry-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    const created = await store.createProject({
      title: '《失约的第七个春天》',
      genre: 'romance',
      aspectRatio: '9:16',
      visualStyle: 'anime_film',
    });
    // English-only bio must NOT leak into Chinese writer Stage 1 prompt
    const englishBioProject = {
      ...created,
      characters: created.characters.slice(0, 2).map((c, idx) => ({
        ...c,
        bio: idx === 0 ? '27-year-old Chinese woman carrying a sketchbook.' : '32-year-old Chinese man.',
      })),
    };

    const capturedPrompts: string[] = [];
    let callIdx = 0;
    const silentPayload = {
      shots: [
        { beat: 'setup', title: '雨夜便利店', durationSec: 4.5, shotSize: 'CU', cameraMove: 'static', cameraAngle: 'three_quarter', transitionIn: 'dissolve', characterIds: [englishBioProject.characters[0].id], locationId: englishBioProject.locations[0].id, extrasDescription: '', visualDescriptionZh: '温乔站在门口看着便利店灯光。', dialogueLines: [] },
      ],
    };
    const validPayload = {
      shots: [
        { beat: 'hook', title: '雨夜偶遇', durationSec: 5.0, shotSize: 'MCU', cameraMove: 'push_in', cameraAngle: 'two_shot', transitionIn: 'cut', characterIds: [englishBioProject.characters[0].id, englishBioProject.characters[1].id], locationId: englishBioProject.locations[0].id, extrasDescription: '', visualDescriptionZh: '便利店檐下灯光微亮，男人将热咖啡递到女人面前。', dialogueLines: [{ speakerId: englishBioProject.characters[1].id, speakerName: englishBioProject.characters[1].name, text: '先暖暖手，外面的雨一时半会停不了。', emotion: 'whisper' }] },
        { beat: 'setup', title: '腕间红绳', durationSec: 5.2, shotSize: 'CU', cameraMove: 'static', cameraAngle: 'over_shoulder', transitionIn: 'cut', characterIds: [englishBioProject.characters[0].id, englishBioProject.characters[1].id], locationId: englishBioProject.locations[0].id, extrasDescription: '', visualDescriptionZh: '她接过纸杯时瞥见他手腕露出的褪色红绳。', dialogueLines: [{ speakerId: englishBioProject.characters[0].id, speakerName: englishBioProject.characters[0].name, text: '你腕上的红绳，是怎么落到你手里的？', emotion: 'shocked' }] },
        { beat: 'escalation', title: '沉默试探', durationSec: 5.6, shotSize: 'MCU', cameraMove: 'pan_left', cameraAngle: 'side_profile', transitionIn: 'cut', characterIds: [englishBioProject.characters[1].id, englishBioProject.characters[0].id], locationId: englishBioProject.locations[0].id, extrasDescription: '', visualDescriptionZh: '男人微微合拢袖口，却没有移开目光。', dialogueLines: [{ speakerId: englishBioProject.characters[1].id, speakerName: englishBioProject.characters[1].name, text: '七年前有人塞进我掌心，让我等第七个春天。', emotion: 'tender' }] },
        { beat: 'twist', title: '伞下旧约', durationSec: 5.8, shotSize: 'MCU', cameraMove: 'push_in', cameraAngle: 'three_quarter', transitionIn: 'cut', characterIds: [englishBioProject.characters[0].id, englishBioProject.characters[1].id], locationId: englishBioProject.locations[0].id, extrasDescription: '', visualDescriptionZh: '温乔指尖一颤，滚烫咖啡差点洒在画本封面上。', dialogueLines: [{ speakerId: englishBioProject.characters[0].id, speakerName: englishBioProject.characters[0].name, text: '可当年爽约离开的人，明明就是你！', emotion: 'angry' }] },
        { beat: 'cliffhanger', title: '新总监上任', durationSec: 5.0, shotSize: 'CU', cameraMove: 'push_in', cameraAngle: 'low_angle', transitionIn: 'cut', characterIds: [englishBioProject.characters[1].id, englishBioProject.characters[0].id], locationId: englishBioProject.locations[0].id, extrasDescription: '', visualDescriptionZh: '门铃清脆作响，男人亮出胸前工牌。', dialogueLines: [{ speakerId: englishBioProject.characters[1].id, speakerName: englishBioProject.characters[1].name, text: '明天早上九点，会议室里正式谈这笔账。', emotion: 'sarcastic' }] },
      ],
    };

    let mode: 'retry_succeeds' | 'always_silent' = 'retry_succeeds';
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body);
        const userMsg = parsed.messages?.[1]?.content ?? '';
        capturedPrompts.push(userMsg);
        callIdx++;
        res.setHeader('Content-Type', 'application/json');
        let payload: unknown;
        if (mode === 'always_silent') {
          payload = silentPayload;
        } else if (callIdx === 1) {
          payload = silentPayload;
        } else if (callIdx === 2) {
          payload = validPayload;
        } else {
          payload = {
            shotVisuals: validPayload.shots.map((s, i) => ({
              index: i + 1,
              visualPromptEn: `anime film frame shot ${i + 1}, rainy night convenience store`,
            })),
          };
        }
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address() as { port: number };
      const settings = getDefaultSettings(workspace);
      settings.llm.mode = 'external_openai';
      settings.llm.externalBaseUrl = `http://127.0.0.1:${addr.port}/v1`;
      const vram = new VramCoordinator();

      // Case 1: Attempt 1 silent -> auto-retries with rejection reasons -> Attempt 2 + Stage 2 succeed
      const retryRes = await generateStoryboardFromLockedBible(settings, englishBioProject, vram);
      expect(retryRes.modeUsed).toBe('llm');
      expect(retryRes.project.shots).toHaveLength(5);
      expect(retryRes.project.shots.every((s) => getShotDialogueLines(s).length >= 1)).toBe(true);
      expect(capturedPrompts[0]).not.toContain('sketchbook');
      expect(capturedPrompts[1]).toContain('上一稿未通过质检');

      // Case 2a: Both attempts fail, existing project has dialogue -> preserves original shots
      mode = 'always_silent';
      const keepRes = await generateStoryboardFromLockedBible(settings, retryRes.project, vram);
      expect(keepRes.warning).toBeTruthy();
      expect(keepRes.project.shots).toHaveLength(5);

      // Case 2b: Both attempts fail, existing project is silent -> remaps template dialogue to locked cast
      const silentProject = {
        ...englishBioProject,
        shots: englishBioProject.shots.map((s) => ({
          ...s,
          dialogue: undefined,
          dialogueLines: [],
        })),
      };
      const fallbackRes = await generateStoryboardFromLockedBible(settings, silentProject, vram);
      expect(fallbackRes.modeUsed).toBe('offline_template');
      expect(fallbackRes.warning).toBeTruthy();
      expect(fallbackRes.project.shots.some((s) => getShotDialogueLines(s).length > 0)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
