import type {
  CharacterAsset,
  DramaProject,
  EditConfig,
  H3AudioReferenceRelation,
  H3ComfySettings,
  H3ContinuityMode,
  ShotDialogueLine,
  ShotItem,
  ShotTake,
} from './types';
import { alignH3FrameLength, type H3ContextWindowSlice } from './h3Continuity';
import { getShotDialogueLines } from './dialogueSanitizer';
import { inferCharacterAgeGroup, inferCharacterGender } from './presets';

export type H3AudioRoutingMode = 'h3_native' | 'post_mix';

export interface H3Ref2VAReferenceItem {
  kind: 'image' | 'video' | 'audio';
  tag: string;
  role: string;
  retention:
    | 'fully_preserved'
    | 'partially_preserved'
    | 'attribute_transfer'
    | 'weak_reference'
    | 'fully_copy';
}

export interface H3AudioPromptOptions {
  /** native：H3 同次生成对白/音效/音乐；post_dub：为后期导入声轨留出干净画面。 */
  mode?: 'native' | 'post_dub';
  dialogue?: boolean;
  sfx?: boolean;
  music?: boolean;
  ambience?: boolean;
  /** 已清理旧后期指令的画面/运镜提示词；传入后会合并进 H3 官方主字段，避免重复拼接。 */
  visualPrompt?: string;
  /** 由生成规划器决定的跨镜声音/长镜头增强指令。 */
  continuity?: {
    mode: H3ContinuityMode;
    audioTag?: string;
    videoTag?: string;
    keyframeTag?: string;
    relation?: H3AudioReferenceRelation;
    tailSec?: number;
    bridgeTailSec?: number;
    coherentTransitionLeadSec?: number;
    coherentGuideFrameIdx?: number;
    guideClipFrames?: number;
  };
  /** 启用 Ref2VA 满血 6 段式官方结构（ref-en.txt）时传入参考清单。 */
  ref2vaReferences?: H3Ref2VAReferenceItem[];
  /** 可选覆盖子机位翻译后的英文画面描述（key 为 subShot.id）。 */
  subShotVisualOverrides?: Record<string, string>;
}

const EMOTION_EN: Record<string, string> = {
  calm: 'calm, restrained',
  happy: 'light, cheerful',
  tender: 'gentle, warm, soft',
  sad: 'subdued, sorrowful, breathy',
  angry: 'angry, tense, forceful',
  sarcastic: 'cool, sarcastic, lightly teasing',
  shocked: 'shocked, urgent, breathless',
  fearful: 'trembling, fearful',
  determined: 'firm, resolute',
};

const EMOTION_ZH_RULES: Array<{ pattern: RegExp; en: string }> = [
  { pattern: /阴冷.*命令|冷厉.*命令|命令/, en: 'cold, commanding' },
  { pattern: /嘲弄|轻蔑|讥笑|鄙夷/, en: 'mocking, contemptuous' },
  { pattern: /压抑.*嘶吼|嘶吼.*气声|嘶吼/, en: 'suppressed, fierce, breathy' },
  { pattern: /惊恐|慌乱|惊慌/, en: 'panicked, fearful' },
  { pattern: /低沉.*悬念|悬念/, en: 'low, suspenseful' },
  { pattern: /恢弘|古音|史诗|庄严/, en: 'grand, resonant, solemn' },
  { pattern: /震惊|急促|错愕/, en: 'shocked, urgent, breathless' },
  { pattern: /讥讽|冷笑|调侃|吐槽/, en: 'cool, sarcastic, lightly teasing' },
  { pattern: /愤怒|怒|斥|咆哮|厉声/, en: 'angry, tense, forceful' },
  { pattern: /悲伤|哀|哭|泣|绝望|痛苦|呜咽/, en: 'subdued, sorrowful, breathy' },
  { pattern: /温柔|轻声|柔和|呢喃/, en: 'gentle, warm, soft' },
  { pattern: /喜悦|开心|轻快|轻松|笑|俏皮/, en: 'light, cheerful' },
  { pattern: /恐惧|害怕|发颤|颤抖/, en: 'trembling, fearful' },
  { pattern: /坚定|果决|决绝|沉稳/, en: 'firm, resolute' },
  { pattern: /平静|克制|冷静|淡漠|冷漠/, en: 'calm, restrained' },
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveEmotionEn(rawEmotion?: string): string {
  const trimmed = String(rawEmotion || '').trim();
  if (!trimmed) return 'natural, expressive dramatic';
  const mapped = EMOTION_EN[trimmed.toLowerCase()];
  if (mapped) return mapped;
  for (const rule of EMOTION_ZH_RULES) {
    if (rule.pattern.test(trimmed)) return rule.en;
  }
  if (!/[一-龥]/.test(trimmed)) {
    return trimmed.toLowerCase().replace(/\s+/g, ' ');
  }
  return 'natural, expressive dramatic';
}

function sanitizeSpokenDialogueText(rawText: string, speakerName?: string): string {
  let text = String(rawText || '')
    .replace(/<\/?d>/gi, '')
    .replace(/\[(?:Chinese|Mandarin|Cantonese|English|Japanese|Korean)\]\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  const labelCandidates = ['旁白', '画外音', 'S\\d+', 'V\\d+', '\\(S\\d+\\)', '\\(V\\d+\\)'];
  const cleanName = String(speakerName || '').trim();
  if (cleanName) {
    labelCandidates.unshift(escapeRegExp(cleanName));
  }
  const prefixRe = new RegExp(`^(?:${labelCandidates.join('|')})\\s*[：:]\\s*`, 'i');
  text = text.replace(prefixRe, '').trim();
  return text;
}

function sanitizeTimbrePrompt(rawTimbre: string | undefined, speakerName?: string): string {
  let timbre = String(rawTimbre || '').replace(/\s+/g, ' ').trim();
  if (!timbre) return '';
  timbre = timbre.replace(/(?:，|,|；|;|。)?\s*(?:避免|不要|切忌|勿用)[^。；;]*/g, '');
  const cleanName = String(speakerName || '').trim();
  if (cleanName.length >= 2) {
    timbre = timbre.replace(new RegExp(escapeRegExp(cleanName), 'g'), '');
  }
  return timbre
    .replace(/[，,]{2,}/g, '，')
    .replace(/[；;]{2,}/g, '；')
    .replace(/^[。；;，,\s]+|[。；;，,\s]+$/g, '')
    .trim();
}

const SOUND_KEYWORDS: Array<{ pattern: RegExp; cue: string }> = [
  { pattern: /雷|thunder|lightning/i, cue: 'distant thunder rolling across the mountain valley and sharp crackle of lightning' },
  { pattern: /雨|rain/i, cue: 'dense rain pattering across stone and cloth' },
  { pattern: /风|wind|山巅|崖/i, cue: 'mountain wind sweeping across cliff faces and robes with airy reverb' },
  { pattern: /跪|kneel|thud/i, cue: 'heavy knee impact on stone with cloth rustle' },
  { pattern: /断剑|碎剑|金属碎裂|broken metal|snap|shatter/i, cue: 'broken sword metal cracking, shards bouncing, and resonant metallic hum' },
  { pattern: /剑鸣|共鸣|resonance|ringing/i, cue: 'clear ringing sword resonance with sustained metallic overtones' },
  { pattern: /万剑|swords?/i, cue: 'dozens of flying swords vibrating and slicing through the air around the scene' },
  { pattern: /拔剑|出鞘|draw.*sword|skid/i, cue: 'sharp metallic scrape of a blade leaving its scabbard' },
  { pattern: /脚步|step|stomp|踏/i, cue: 'footsteps matching stone ground and character distance' },
  { pattern: /鼓|drum|verdict/i, cue: 'deep solemn drum strikes with cavernous echo' },
  { pattern: /心跳|heart/i, cue: 'close low heartbeat growing heavier with tension' },
  { pattern: /血|blood/i, cue: 'subtle tense breathing and damp cloth foley' },
  { pattern: /觉醒|灵纹|能量|灵气|awaken|rise|power/i, cue: 'rising spiritual energy hum, flowing aura, and billowing robes' },
  { pattern: /冲击波|爆炸|爆|shock|burst|boom|impact/i, cue: 'low-frequency shockwave impact, flying gravel, and sudden air compression' },
  { pattern: /挥|斩|劈|slash|whoosh/i, cue: 'crisp whoosh of a weapon slicing through the air' },
  { pattern: /拂尘|whisk/i, cue: 'crisp whip-like crack of a horsetail whisk' },
  { pattern: /山门|大门|gate/i, cue: 'heavy stone gate rumbling and grinding with deep resonance' },
  { pattern: /火|flame|fire/i, cue: 'crackling flames and rising heat roar' },
  { pattern: /琴|guqin|zither/i, cue: 'warm guqin strings resonating softly' },
];

const EXPLICIT_SFX_CUE_MAP: Array<{ pattern: RegExp; en: string }> = [
  { pattern: /剑刃摩擦|拔剑|出鞘/, en: 'metallic blade scrape' },
  { pattern: /剑鸣|共鸣/, en: 'sword resonance' },
  { pattern: /雷/, en: 'distant thunder' },
  { pattern: /雨/, en: 'rain patter' },
  { pattern: /风/, en: 'wind ambience' },
  { pattern: /鼓/, en: 'drum strike' },
  { pattern: /脚步/, en: 'footsteps' },
  { pattern: /心跳/, en: 'heartbeat' },
  { pattern: /冲击|爆|轰/, en: 'impact shockwave' },
  { pattern: /衣|摩擦/, en: 'cloth rustle' },
  { pattern: /金属|碎裂/, en: 'metallic shatter' },
];

function mapExplicitCueToEnglish(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return '';
  if (!/[一-龥]/.test(trimmed)) return trimmed;
  for (const item of EXPLICIT_SFX_CUE_MAP) {
    if (item.pattern.test(trimmed)) return item.en;
  }
  return '';
}

function shotText(shot: ShotItem): string {
  return [
    shot.title,
    shot.visualDescriptionZh,
    shot.visualPromptEn,
    shot.extrasDescription,
    ...(shot.audioCues ?? []).map((cue) => `${cue.label ?? ''} ${cue.path}`),
  ]
    .filter(Boolean)
    .join(' ');
}

function inferSoundscape(shot: ShotItem, maxCues = 3): string[] {
  const text = shotText(shot);
  const cues: string[] = [];
  for (const item of SOUND_KEYWORDS) {
    if (item.pattern.test(text) && !cues.includes(item.cue)) cues.push(item.cue);
  }
  cues.push('subtle cloth rustle, breathing, footsteps, and foley strictly synchronized with visible motion, maintaining steady natural room tone during quiet moments');
  return Array.from(new Set(cues)).slice(0, maxCues);
}

function inferMusicMood(project: DramaProject, shot: ShotItem, index: number, total: number): string {
  const text = shotText(shot);
  const isClimax = index >= total - 3 || /觉醒|反击|斩|爆|万剑|重铸|开|轰|真相|决战/i.test(text);
  const isSad = /泪|别|死|碎|跪|屈辱|悲伤|绝/i.test(text);
  const isTense = /审判|质问|冷笑|对峙|压迫|怒|斥/i.test(text);

  if (isClimax) {
    return 'Cinematic Chinese xianxia climax score: deep war drums, fast driving strings, brass, and guzheng/pipa tremolos building toward crisp dramatic accents on action beats; heroic and spacious, with no vocals or lyrics.';
  }
  if (isSad) {
    return 'Restrained melancholic xianxia orchestral score: bamboo flute (xiao), sparse guzheng plucks, and warm sustained strings with breathing room; keep music balanced clearly alongside dialogue.';
  }
  if (isTense) {
    return 'Tense confrontation score with low sustained strings, sparse percussion pulses, and delicate guzheng harmonics tightening gradually beneath the dialogue without overwhelming speech.';
  }
  if (project.genre === 'xianxia') {
    return 'Cinematic Chinese xianxia score blending guzheng, xiao flute, erhu, and orchestral strings with restrained low end and clear frequency space for dialogue.';
  }
  return 'Cinematic live-action drama score with restrained strings and atmospheric textures supporting emotional beats while keeping dialogue clear.';
}

function genericRoleLabel(
  character: CharacterAsset | undefined,
  isChineseProject: boolean,
): string {
  const origin = isChineseProject ? 'Chinese ' : '';
  if (!character) return isChineseProject ? 'Chinese speaker' : 'speaker';
  const gender =
    character.gender === 'female' || character.gender === 'male'
      ? character.gender
      : inferCharacterGender(character);
  const ageGroup = inferCharacterAgeGroup(character);
  const isFemale = gender === 'female';
  switch (ageGroup) {
    case 'child':
      return `young ${origin}${isFemale ? 'girl' : 'boy'}`;
    case 'teen':
      return `teenage ${origin}${isFemale ? 'girl' : 'boy'}`;
    case 'middle':
      return `middle-aged ${origin}${isFemale ? 'woman' : 'man'}`;
    case 'elder':
      return `elderly ${origin}${isFemale ? 'woman' : 'man'}`;
    default:
      return `young ${origin}${isFemale ? 'woman' : 'man'}`;
  }
}

function extractVisualDistinguisher(character: CharacterAsset | undefined): string {
  if (!character) return '';
  const text = [
    character.visualAnchors?.outfit,
    character.visualAnchors?.ageAndBuild,
    character.visualAnchors?.faceAndHair,
    character.visualAnchors?.signatureItem,
    character.visualAnchors?.compiledPromptEn,
  ]
    .filter(Boolean)
    .join(' ');
  const groups: Array<Array<{ pattern: RegExp; phrase: string }>> = [
    [
      { pattern: /银白|silver[- ]?white/i, phrase: 'in silver-white embroidered robes' },
      { pattern: /紫金|purple[- ]?gold/i, phrase: 'in purple-gold robes' },
      { pattern: /灰白|粗布|染血|grey[- ]?white|stained/i, phrase: 'in stained grey-white robes' },
      { pattern: /浅蓝|蔚蓝|pale blue|light blue/i, phrase: 'in pale blue robes' },
      { pattern: /玄黑|黑袍|黑衣|black robe|dark robe/i, phrase: 'in dark robes' },
      { pattern: /红衣|红袍|crimson|red robe/i, phrase: 'in crimson robes' },
      { pattern: /白衣|白袍|white robe/i, phrase: 'in white robes' },
    ],
    [
      { pattern: /白须|white beard/i, phrase: 'with a white beard' },
      { pattern: /玉冠|jade crown/i, phrase: 'wearing a jade crown' },
      { pattern: /单辫|麻花辫|single braid|braid/i, phrase: 'with a single black braid' },
      { pattern: /半束|高马尾|half[- ]?tied|ponytail/i, phrase: 'with half-tied black hair' },
    ],
    [
      { pattern: /拂尘|horsetail whisk|whisk/i, phrase: 'holding a white whisk' },
      { pattern: /玉佩|jade pendant/i, phrase: 'wearing a glowing jade pendant' },
      { pattern: /断剑|broken sword/i, phrase: 'holding a broken sword' },
      { pattern: /长剑|寒光长剑|long sword/i, phrase: 'holding a long sword' },
    ],
  ];
  const matched: string[] = [];
  for (const group of groups) {
    for (const cue of group) {
      if (cue.pattern.test(text)) {
        matched.push(cue.phrase);
        break;
      }
    }
    if (matched.length >= 3) break;
  }
  return matched.join(', ');
}

function defaultVoicePhrase(character: CharacterAsset | undefined): string {
  if (!character) return 'a clear, natural voice';
  const gender =
    character.gender === 'female' || character.gender === 'male'
      ? character.gender
      : inferCharacterGender(character);
  const ageGroup = inferCharacterAgeGroup(character);
  const isFemale = gender === 'female';
  switch (ageGroup) {
    case 'child':
      return 'a soft, innocent child voice';
    case 'teen':
      return isFemale
        ? 'a bright, youthful teenage female voice'
        : 'an energetic, clear teenage male voice';
    case 'middle':
      return isFemale ? 'a composed, mature female voice' : 'a steady, mature male voice';
    case 'elder':
      return isFemale
        ? 'a warm, resonant elderly female voice'
        : 'a deep, authoritative elderly male voice';
    default:
      if (character.role === 'antagonist') {
        return isFemale ? 'a cool, sharp female voice' : 'a cold, commanding male voice';
      }
      return isFemale
        ? 'a clear, natural young female voice'
        : 'a clear, natural young male voice';
  }
}

const TIMBRE_ZH_RULES: Array<{ pattern: RegExp; en: string }> = [
  { pattern: /清脆|清亮|脆亮/, en: 'crisp, clear' },
  { pattern: /灵动|活泼|俏皮/, en: 'lively' },
  { pattern: /十六岁|少女/, en: 'teenage female voice' },
  { pattern: /低沉/, en: 'deep' },
  { pattern: /克制|沉稳/, en: 'restrained, steady' },
  { pattern: /浑厚|威严|苍老|老者/, en: 'deep, authoritative elderly voice' },
  { pattern: /青年男声|少年男声|年轻男/, en: 'young male voice' },
  { pattern: /沙哑|嘶哑|微哑/, en: 'slightly raspy' },
  { pattern: /咬字清晰|吐字清晰/, en: 'crisp articulation' },
  { pattern: /语速略快|语速偏快/, en: 'slightly brisk pace' },
  { pattern: /语速偏慢|语速沉稳/, en: 'measured pace' },
  { pattern: /尾音.*上扬|狡黠/, en: 'playful upward inflection' },
  { pattern: /阴狠|冷厉|冷漠|冰冷/, en: 'cold, sharp' },
  { pattern: /温柔|柔和|温暖/, en: 'warm, gentle' },
  { pattern: /清冷/, en: 'cool, serene' },
  { pattern: /甜美/, en: 'sweet, bright' },
];

function translateTimbreToEnglish(
  rawTimbre: string | undefined,
  character: CharacterAsset | undefined,
  speakerName?: string,
): string {
  const cleaned = sanitizeTimbrePrompt(rawTimbre, speakerName);
  if (!cleaned) return defaultVoicePhrase(character);
  if (!/[一-龥]/.test(cleaned)) return cleaned;

  const traits: string[] = [];
  for (const rule of TIMBRE_ZH_RULES) {
    if (rule.pattern.test(cleaned) && !traits.includes(rule.en)) {
      traits.push(rule.en);
    }
  }
  const hasVoiceNoun = traits.some((t) => /\bvoice\b/i.test(t));
  if (!hasVoiceNoun) {
    traits.push(defaultVoicePhrase(character));
  }
  return traits
    .join(', ')
    .replace(/[一-龥「」『』【】《》；：，。！？、（）]+/g, ' ')
    .replace(/\s*,\s*,+/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildCharacterVisualAliasMap(
  project: DramaProject,
  shot?: ShotItem,
): Array<{ name: string; alias: string }> {
  const isChineseProject =
    project.genre === 'xianxia' ||
    /[一-龥]/.test(`${project.title ?? ''} ${shot?.visualDescriptionZh ?? ''}`);
  const aliases: Array<{ name: string; alias: string }> = [];
  for (const c of project.characters ?? []) {
    const fullName = String(c.name || '').trim();
    if (!fullName) continue;
    const role = genericRoleLabel(c, isChineseProject);
    const dist = extractVisualDistinguisher(c);
    const alias = dist ? `the ${role} ${dist}` : `the ${role}`;
    aliases.push({ name: fullName, alias });
    // Also strip short prefix aliases such as "太虚" for "太虚长老"
    if (fullName.endsWith('长老') && fullName.length > 2) {
      aliases.push({ name: fullName.slice(0, -2), alias });
    }
  }
  return aliases.sort((a, b) => b.name.length - a.name.length);
}

const VISUAL_ZH_DISTILL_RULES: Array<{ pattern: RegExp; en: string }> = [
  { pattern: /星魂剑冢|剑冢深渊|地下剑冢|剑冢/, en: 'dark cavernous sword tomb abyss filled with ancient suspended swords' },
  { pattern: /星陨甬道|失重|星河倒悬/, en: 'weightless starry rift corridor lined with floating stone shards and broken blade fragments' },
  { pattern: /剑心忆境|回忆|静水空间/, en: 'serene glowing golden memory water realm reflecting ancient gates and storm clouds' },
  { pattern: /问仙崖|金色飞升门|飞升门|飞升金门/, en: 'golden celestial ascension gate above a misty cliff opening into a dark blue-purple void vortex' },
  { pattern: /巨大金色水镜|金色水镜|水镜/, en: 'giant golden water-mirror portal ripping open across the dark sky' },
  { pattern: /旋转剑涡|剑涡|剑雨|残剑.*射/, en: 'massive swirling vortex of ancient broken swords rushing through the air' },
  { pattern: /万千残剑.*低垂|臣服|行礼/, en: 'thousands of floating broken swords bowing their tips downward in reverence' },
  { pattern: /青蓝剑气|青蓝.*洪流|剑气如洪流/, en: 'surging torrents of cyan-blue sword energy pouring toward the blade' },
  { pattern: /金蓝.*光带|剑魂光带/, en: 'intertwined golden-blue spiritual light ribbons swirling around the swordsman and broken blade' },
  { pattern: /冲天光柱/, en: 'towering golden-blue energy pillar erupting upward' },
  { pattern: /旧裂纹.*亮|裂纹.*发亮|金蓝微光|符文.*流动/, en: 'ancient glowing cracks and flowing golden-blue runes illuminating the sword blade' },
  { pattern: /重铸.*长剑|新的剑刃轮廓|长剑.*秋水/, en: 'broken shards fusing together into a gleaming newly reforged longsword' },
  { pattern: /单膝.*跪地|硬生生站起|撑剑.*站起/, en: 'kneeling on one knee before forcing himself upright while gripping his sword' },
  { pattern: /嘴角.*血|流血/, en: 'subtle trace of blood at the corner of the young man mouth' },
  { pattern: /衣袍.*长发.*掀起|衣袍.*飘动/, en: 'robes and long hair billowing violently from spiritual pressure' },
  { pattern: /青铜纹路发光|青铜剑台/, en: 'glowing engraved bronze circular sword platform' },
  { pattern: /碎石悬浮|碎片.*漂浮/, en: 'levitating stone debris and glowing dust particles suspended in the air' },
  { pattern: /能量冲击/, en: 'intense energy shockwave rippling outward' },
  { pattern: /伸出手|双手结印/, en: 'graceful reaching hand gesture with soft glowing spiritual light' },
  { pattern: /灵体.*闪烁|光粒/, en: 'ethereal translucent spirit aura shimmering with fine golden-blue light particles' },
  { pattern: /冷笑|阴狠|冷漠下令/, en: 'cold menacing expression and sharp narrowed gaze' },
  { pattern: /担忧|眼眶.*微红|含泪/, en: 'worried emotional eyes with subtle glistening tears' },
  { pattern: /格挡|翻滚|滑过/, en: 'agile evasive roll and defensive sword parry' },
  { pattern: /抬头|对视|眼神交流/, en: 'expressive eye contact and natural gaze shift' },
];

function distillChineseVisualToEnglish(zhText: string): string {
  const cues: string[] = [];
  for (const rule of VISUAL_ZH_DISTILL_RULES) {
    if (rule.pattern.test(zhText) && !cues.includes(rule.en)) {
      cues.push(rule.en);
    }
  }
  return cues.slice(0, 8).join(', ');
}

function stripSpecialH3Tokens(text: string): string {
  return text.replace(
    /<\/?d>|<\|(?:cutoff|lyrics_start|lyrics_end|caption_start|caption_end)\|>/gi,
    '',
  );
}

/** 判断是否存在需要画面角色开口的对白；旁白/画外音不应强制画内人物做口型。 */
export function hasOnScreenSpokenDialogue(shot: ShotItem): boolean {
  return getShotDialogueLines(shot).some((line) => {
    if (!line.text.trim()) return false;
    if (line.speakerId === 'narrator' || line.speakerName === '旁白') return false;
    return !line.speakerId || !shot.characterIds?.length || shot.characterIds.includes(line.speakerId);
  });
}

export function sanitizeH3VisualPrompt(prompt: string): string {
  let text = stripSpecialH3Tokens(String(prompt || ''))
    .replace(/竖屏\s*9\s*[:：]\s*16\s*/gi, '')
    .replace(/横屏\s*16\s*[:：]\s*9\s*/gi, '')
    .replace(/保持脸型、发型、服装[^。；;]*[。；;]?/g, '')
    .replace(/不出现多余[^。；;]*[。；;]?/g, '');

  // Strip standalone editorial/framing headline clauses (e.g. "宏大动作高潮。", "低角度环绕全景。",
  // "过肩镜头，") when they contain no scene action, whether at start or right after an English framing prefix.
  const headlineWordRe = /(?:高潮|收尾|镜头|中景|近景|远景|特写|全景|场景|剪辑)/;
  const actionWordRe =
    /(?:看|握|走|跑|站|跪|拔|挥|斩|说|笑|哭|伸|挡|抬|转|落|飞|浮|裂|亮|冲|推|化作|缠绕|凝聚|汇聚|浮现)/;
  const stripEditorialHeadline = (segment: string): string => {
    const m = segment.match(/^\s*([^，,。；;\n]{1,20})([，,。；;])\s*/);
    if (!m) return segment;
    const head = m[1];
    if (headlineWordRe.test(head) && !actionWordRe.test(head)) {
      return segment.slice(m[0].length);
    }
    return segment;
  };
  text = stripEditorialHeadline(text);
  // Also handle English framing prefix followed by ", <Chinese headline>。" / ", <Chinese headline>，"
  text = text.replace(
    /(,\s*)([一-龥A-Za-z0-9\s·：:]{1,20})([，,。；;])\s*/g,
    (full, comma: string, head: string) => {
      if (/[一-龥]/.test(head) && headlineWordRe.test(head) && !actionWordRe.test(head)) {
        return comma;
      }
      return full;
    },
  );

  // H3's base-en.txt template requires 100% English outside <d>[Chinese]...</d>.
  // Any leftover Chinese prose causes H3's Audio DiT to read the visual description aloud.
  if (/[一-龥]/.test(text)) {
    const distilled = distillChineseVisualToEnglish(text);
    text = text
      .replace(/[一-龥]+(?:[「」『』【】《》；：，。！？、（）—…·\s]+[一-龥]+)*/g, distilled ? `, ${distilled}, ` : ' ')
      .replace(/[「」『』【】《》；：，。！？、（）]+/g, ' ');
    // Deduplicate distilled cue block if multiple Chinese runs were replaced
    if (distilled) {
      let seen = false;
      text = text.split(distilled).reduce((acc, part, idx) => {
        if (idx === 0) return part;
        if (!seen) {
          seen = true;
          return `${acc}${distilled}${part}`;
        }
        return `${acc}${part}`;
      }, '');
    }
  }

  return text
    .replace(/^[，,；;。.\s]+/, '')
    .replace(/(?:,\s*){2,}/g, ', ')
    .replace(/\s+,/g, ',')
    .replace(/,\s*\./g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 清除旧 Wan/外部 TTS 工作流写进画面提示词的“不做口型、对白后期合成”等指令。
 * 原生 H3 声画联合生成时，这些句子会和新的对白字段直接冲突。
 */
export function stripLegacyPostDubDirections(
  prompt: string,
  options: { removeSilentLipDirections?: boolean } = {},
): string {
  let text = String(prompt || '');

  text = text.replace(
    /[^。；;\n]*(?:对白|台词|旁白|声音|配音|口型)[^。；;\n]*(?:后期合成|后期配音|后期混音|后期制作|后期统一|外部TTS|TTS合成|post[- ]?dub|dubbed later)[^。；;\n]*[。；;]?/gi,
    '',
  );

  if (options.removeSilentLipDirections !== false) {
    text = text.replace(
      /[^。；;\n]*(?:不做|不要|无需|没有|避免)[^。；;\n]*(?:说话口型|对白口型|口型同步|说话动作|开口说话)[^。；;\n]*[。；;]?/gi,
      '',
    );
    text = text.replace(
      /[^。；;\n]*(?:人物|角色|嘴唇)?[^。；;\n]*(?:不说话|无口型|不做说话|嘴唇(?:仅|保持)?(?:紧闭|闭合|不动|不张开)|keep lips closed|no lip sync|no talking)[^。；;\n]*[。；;]?/gi,
      '',
    );
  }

  return text
    .replace(/[，,；;]\s*[。.]/g, '。')
    .replace(/\s+/g, ' ')
    .trim();
}

type SpeakerCodeMap = Map<string, string>;

function speakerKey(line: { speakerId?: string; speakerName?: string }): string {
  if (line.speakerId === 'narrator' || line.speakerName === '旁白') return '__narrator__';
  return line.speakerId || line.speakerName || '__unknown__';
}

/** 按 MiniMax H3 官方规范生成 (S1)/(S2)/... 说话人编号；传入 shot 时按本镜出场顺序从 S1 起编。 */
export function buildSpeakerCodeMap(project: DramaProject, shot?: ShotItem): SpeakerCodeMap {
  const codes: SpeakerCodeMap = new Map();
  let nextSpeaker = 1;
  const targetShots = shot ? [shot] : project.shots;

  for (const item of targetShots) {
    for (const line of getShotDialogueLines(item)) {
      if (!line.text.trim()) continue;
      const key = speakerKey(line);
      if (codes.has(key)) continue;
      codes.set(key, `S${nextSpeaker++}`);
    }
  }
  return codes;
}

function sceneContinuityKey(shot: ShotItem | undefined): string {
  return String(shot?.locationId || shot?.sceneId || '').trim();
}

export function isH3ContinuousHardCut(previous: ShotItem | undefined, current: ShotItem): boolean {
  if (!previous) return false;
  const previousScene = sceneContinuityKey(previous);
  const currentScene = sceneContinuityKey(current);
  if (!previousScene || previousScene !== currentScene) return false;
  const transition = String(current.transitionIn || 'cut');
  return transition === 'cut' || transition === 'coherent';
}

function crossCutAudioTags(line: {
  continuesAcrossCut?: boolean;
  carriedFromPreviousCut?: boolean;
}): string {
  const tags: string[] = [];
  if (line.carriedFromPreviousCut) {
    tags.push(
      '<scenetrans>Carry over the trailing breath, room tone, ambient reverb, and continuous motion sound smoothly from the previous cut without restarting or breaking spatial continuity.</scenetrans>',
    );
  }
  if (line.continuesAcrossCut) {
    tags.push(
      '<scenetrans>This line continues across the cut into the next shot; maintain continuous breath, emotion, and room reverb without ending abruptly at the cut point.</scenetrans>',
    );
  }
  return tags.join('');
}

function estimateDialogueLineDurationSec(line: ShotDialogueLine): number {
  if (
    typeof line.audioDurationSec === 'number' &&
    Number.isFinite(line.audioDurationSec) &&
    line.audioDurationSec > 0
  ) {
    return line.audioDurationSec;
  }
  const cleaned = sanitizeSpokenDialogueText(line.text, line.speakerName).replace(
    /[\s，,。！？!?；;：:…—·“”‘’"'（）()]/gu,
    '',
  );
  return Math.max(1.0, cleaned.length * 0.24 + 0.4);
}

function splitLongSingleLineIntoSentences(line: ShotDialogueLine): ShotDialogueLine[] {
  const trimmed = line.text.trim();
  const parts = trimmed
    .split(/(?<=[。！？!?]+)\s*/u)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length < 2) return [line];

  const totalDuration = estimateDialogueLineDurationSec(line);
  const weights = parts.map((part) => Math.max(1, part.replace(/\s+/gu, '').length));
  const weightSum = weights.reduce((a, b) => a + b, 0);

  return parts.map((part, idx) => ({
    ...line,
    id: `${line.id}_part${idx + 1}`,
    text: part,
    audioDurationSec: (totalDuration * weights[idx]) / weightSum,
    carriedFromPreviousCut: idx === 0 ? line.carriedFromPreviousCut : undefined,
    continuesAcrossCut: idx === parts.length - 1 ? line.continuesAcrossCut : undefined,
  }));
}

/** 按各上下文窗口实际拥有的时间片分配对白，确保每句台词至多进入一个窗口。 */
export function distributeDialogueLinesAcrossWindows(
  lines: ShotDialogueLine[],
  windows: H3ContextWindowSlice[],
  leadSec = 0,
): ShotDialogueLine[][] {
  const spoken = lines.filter((line) => line.text.trim().length > 0);
  if (windows.length <= 1) return [spoken];

  const buckets: ShotDialogueLine[][] = windows.map(() => []);
  if (spoken.length === 0) return buckets;

  let units: ShotDialogueLine[] = spoken;
  if (spoken.length === 1) {
    const window0SpeechBudget = Math.max(0.5, windows[0].ownedEndSec - leadSec);
    const window1OwnedDur = windows[1].ownedEndSec - windows[1].ownedStartSec;
    if (
      estimateDialogueLineDurationSec(spoken[0]) > window0SpeechBudget &&
      window1OwnedDur >= 2.0
    ) {
      units = splitLongSingleLineIntoSentences(spoken[0]);
    }
  }

  const totalSec = Math.max(windows[windows.length - 1].ownedEndSec, 0.1);
  const speechStartSec = Math.min(Math.max(0, leadSec), totalSec * 0.4);
  const durations = units.map(estimateDialogueLineDurationSec);
  const sumDur = durations.reduce((a, b) => a + b, 0);
  const availSec = Math.max(0.1, totalSec - speechStartSec);
  const gap = Math.max(0, Math.min(0.6, (availSec - sumDur) / (units.length + 1)));
  const scale = sumDur > availSec ? availSec / sumDur : 1;

  let cursor = speechStartSec + gap;
  let lastAssignedWinIdx = 0;

  for (let i = 0; i < units.length; i++) {
    const unitDur = durations[i] * scale;
    const midSec = cursor + unitDur * 0.5;
    cursor += unitDur + gap;

    let winIdx = windows.findIndex((w) => midSec <= w.ownedEndSec);
    if (winIdx === -1) winIdx = windows.length - 1;
    while (winIdx > 0 && windows[winIdx].ownedEndSec - windows[winIdx].ownedStartSec < 1.0) {
      winIdx -= 1;
    }
    winIdx = Math.max(winIdx, lastAssignedWinIdx);
    buckets[winIdx].push(units[i]);
    lastAssignedWinIdx = winIdx;
  }

  return buckets;
}

interface FormatDialogueContext {
  windowCount?: number;
  leadSec?: number;
  shotDurationSec?: number;
  rawVisualPrompt?: string;
}

function formatH3Timestamp(sec: number): string {
  const clamped = Math.max(0.5, sec);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(3).padStart(6, '0')}`;
}

function buildMultiSubShotTimeline(
  project: DramaProject,
  shot: ShotItem,
  speakerCodes: SpeakerCodeMap,
  options: H3AudioPromptOptions,
  leadSec: number,
  dialogueEnabled: boolean,
): string | null {
  const subShots = shot.subShots;
  if (!subShots || subShots.length < 2) return null;

  const characters = new Map(project.characters.map((c) => [c.id, c]));
  const allShotLines = getShotDialogueLines(shot).filter((line) => line.text.trim());
  const isChineseProject =
    project.genre === 'xianxia' ||
    /[一-龥]/.test(
      `${project.title ?? ''} ${shot.visualDescriptionZh ?? ''} ${allShotLines.map((l) => l.text).join(' ')}`,
    );
  const onScreenCharIds = Array.from(new Set(shot.characterIds ?? [])).filter(Boolean);
  const onScreenCharCount = onScreenCharIds.length;

  const buildCharacterAnchor = (
    character: CharacterAsset | undefined,
    forceDistinguisher = true,
  ): string => {
    const roleLabel = genericRoleLabel(character, isChineseProject);
    const distinguisher = forceDistinguisher ? extractVisualDistinguisher(character) : '';
    return distinguisher ? `${roleLabel} ${distinguisher}` : roleLabel;
  };

  // Assign each dialogue line to at most one sub-shot: explicit dialogueLineIds first, then speakerIds.
  const assignedLineIds = new Set<string>();
  const subShotLines: ShotDialogueLine[][] = subShots.map((sub) => {
    if (!dialogueEnabled) return [];
    const matched: ShotDialogueLine[] = [];
    if (sub.dialogueLineIds?.length) {
      for (const lineId of sub.dialogueLineIds) {
        if (assignedLineIds.has(lineId)) continue;
        const found = allShotLines.find((l) => l.id === lineId);
        if (found) {
          matched.push(found);
          assignedLineIds.add(found.id);
        }
      }
    }
    return matched;
  });

  // Assign any remaining unassigned lines by matching speakerIds on the first eligible sub-shot.
  if (dialogueEnabled) {
    for (const line of allShotLines) {
      if (assignedLineIds.has(line.id)) continue;
      let targetIdx = subShots.findIndex(
        (sub) => sub.speakerIds?.includes(line.speakerId),
      );
      if (targetIdx === -1) targetIdx = subShots.length - 1;
      subShotLines[targetIdx].push(line);
      assignedLineIds.add(line.id);
    }
  }

  const introduced = new Set<string>();
  const blocks: string[] = [];
  const totalSec = alignH3FrameLength((shot.durationSec ?? 12) + leadSec) / 24;
  const maxCutSec = Math.max(1.0, totalSec - 0.8);
  let lastCutSec = 0;
  const liveActionAnchor =
    'Live-action Chinese historical martial-arts television drama filmed on 35mm cinema camera with real human actors, natural skin pores, realistic damp hair, physical woven linen and silk fabrics, and real optical lens depth; strictly photorealistic live-action film photography throughout every cut, never 3D animation, never donghua, never CGI doll rendering.';

  for (let i = 0; i < subShots.length; i++) {
    const sub = subShots[i];
    const overrideText = options.subShotVisualOverrides?.[sub.id];
    const visualRaw = overrideText ?? sub.visualPromptEn ?? '';
    const visualClean = sanitizeH3VisualPrompt(visualRaw);
    const shotHeader =
      i === 0
        ? '[Shot 1]'
        : (() => {
            const rawTs = Math.max(0.5, sub.startSec + leadSec);
            const ts = Math.min(maxCutSec, Math.max(rawTs, lastCutSec + 0.5));
            lastCutSec = ts;
            return `[Shot ${i + 1}] At ${formatH3Timestamp(ts)},`;
          })();

    const lines = subShotLines[i] ?? [];
    const dialogueParts: string[] = [];

    if (lines.length === 0) {
      if (dialogueEnabled && onScreenCharCount > 0) {
        dialogueParts.push(
          'No spoken dialogue in this shot; all visible characters remain silent with lips closed.',
        );
      }
    } else {
      lines.forEach((line, lineIdx) => {
        const isNarrator = line.speakerId === 'narrator' || line.speakerName === '旁白';
        const isOffScreen =
          isNarrator ||
          (Boolean(line.speakerId) &&
            onScreenCharCount > 0 &&
            !onScreenCharIds.includes(line.speakerId));
        const code = speakerCodes.get(speakerKey(line)) ?? 'S1';
        const character = characters.get(line.speakerId);
        const timbre = translateTimbreToEnglish(
          character?.voice?.timbrePrompt,
          character,
          line.speakerName,
        );
        const hasCustomTimbre = Boolean(
          sanitizeTimbrePrompt(character?.voice?.timbrePrompt, line.speakerName),
        );
        const tone = resolveEmotionEn(line.emotion);
        const toneArticle = /^[aeiou]/i.test(tone) ? 'an' : 'a';
        const text = sanitizeSpokenDialogueText(line.text, line.speakerName);
        const crossTags = crossCutAudioTags(line);
        const firstMention = !introduced.has(code);
        introduced.add(code);

        if (isOffScreen) {
          let subject: string;
          if (firstMention) {
            if (isNarrator) {
              subject = hasCustomTimbre
                ? `an unseen off-screen narrator (${code}) with voice timbre: ${timbre}`
                : `an unseen off-screen narrator with a deep, mature cinematic voice (${code})`;
            } else {
              const roleLabel = genericRoleLabel(character, isChineseProject);
              subject = hasCustomTimbre
                ? `an unseen off-screen ${roleLabel} (${code}) with voice timbre: ${timbre}`
                : `an unseen off-screen ${roleLabel} with ${defaultVoicePhrase(character)} (${code})`;
            }
          } else if (isNarrator) {
            subject = `the same unseen off-screen narrator (${code})`;
          } else {
            const roleLabel = genericRoleLabel(character, isChineseProject);
            subject = `the same unseen off-screen ${roleLabel} (${code})`;
          }
          const bridge = lineIdx === 0 ? 'while' : ', then';
          dialogueParts.push(
            `All visible characters on screen remain silent with lips completely closed and no mouth movement${bridge === 'while' ? ' while' : ', then'} ${subject} says in an off-screen voiceover in ${toneArticle} ${tone} tone: <d>[Chinese] ${text}</d>${crossTags}`,
          );
          return;
        }

        const desc = buildCharacterAnchor(character, true);
        const voiceClause = hasCustomTimbre
          ? `with voice timbre: ${timbre}`
          : `with ${defaultVoicePhrase(character)}`;
        const subject = firstMention
          ? hasCustomTimbre
            ? `the ${desc} (${code}) ${voiceClause}`
            : `the ${desc} ${voiceClause} (${code})`
          : `(${code})`;
        const prefix = lineIdx === 0 ? subject.charAt(0).toUpperCase() + subject.slice(1) : `Then ${subject}`;
        const verb = lineIdx === 0 ? 'speaks' : 'replies';
        dialogueParts.push(
          `${prefix} ${verb} in sync with natural lip movements in ${toneArticle} ${tone} tone: <d>[Chinese] ${text}</d>${crossTags}`,
        );
      });

      const subActiveSpeakers = new Set(lines.map((l) => l.speakerId).filter(Boolean));
      const hasOnScreenLine = lines.some(
        (l) =>
          l.speakerId !== 'narrator' &&
          l.speakerName !== '旁白' &&
          (!onScreenCharCount || onScreenCharIds.includes(l.speakerId)),
      );
      if (hasOnScreenLine) {
        const silentIds = onScreenCharIds.filter(
          (cid) => cid !== 'narrator' && !subActiveSpeakers.has(cid),
        );
        if (silentIds.length > 0 && (sub.speakerIds?.length || onScreenCharCount >= 2)) {
          dialogueParts.push('All other visible characters keep their lips completely closed.');
        }
      }
    }

    const visualSentenceRaw = visualClean
      ? /[.!?]$/.test(visualClean)
        ? visualClean
        : `${visualClean}.`
      : 'Cinematic live-action Chinese drama footage with deep 3D perspective and natural lighting.';
    const visualSentence =
      i === 0
        ? visualSentenceRaw
        : /live[- ]?action/i.test(visualSentenceRaw)
          ? visualSentenceRaw
          : `continuing in the same photorealistic live-action film texture with real human faces and matching costumes, ${visualSentenceRaw}`;
    blocks.push([shotHeader, visualSentence, ...dialogueParts].join(' '));
  }

  if (dialogueEnabled && allShotLines.length > 0) {
    blocks.push(
      'Only the explicitly scripted dialogue lines are spoken; the instant the final line finishes, all on-screen characters close their lips completely with no further speech, narration, or vocalization.',
    );
  }

  return `${liveActionAnchor} ${blocks.join(' ')}`;
}

function formatDialogueBlock(
  project: DramaProject,
  shot: ShotItem,
  speakerCodes: SpeakerCodeMap,
  linesOverride?: ShotDialogueLine[],
  silentOverride?: string,
  context?: FormatDialogueContext,
): string {
  const allShotLines = getShotDialogueLines(shot).filter((line) => line.text.trim());
  const lines = (linesOverride ?? allShotLines).filter((line) => line.text.trim());
  if (lines.length === 0) {
    return (
      silentOverride ??
      'No spoken dialogue or narration; on-screen characters remain silent with lips closed.'
    );
  }

  const characters = new Map(project.characters.map((c) => [c.id, c]));
  const isChineseProject =
    project.genre === 'xianxia' ||
    /[一-龥]/.test(
      `${project.title ?? ''} ${shot.visualDescriptionZh ?? ''} ${allShotLines.map((l) => l.text).join(' ')}`,
    );

  const onScreenCharIds = Array.from(new Set(shot.characterIds ?? [])).filter(Boolean);
  const onScreenCharCount = onScreenCharIds.length;

  // 统计本镜所有出场角色的通用称谓，确保多人镜头中每位说话人和沉默角色都有清晰的外观/道具锚点且绝不使用专有姓名。
  const roleLabelCounts = new Map<string, number>();
  const countedCharIds = new Set<string>();
  for (const cid of onScreenCharIds) {
    if (countedCharIds.has(cid)) continue;
    countedCharIds.add(cid);
    const label = genericRoleLabel(characters.get(cid), isChineseProject);
    roleLabelCounts.set(label, (roleLabelCounts.get(label) ?? 0) + 1);
  }
  for (const line of allShotLines) {
    const isNarrator = line.speakerId === 'narrator' || line.speakerName === '旁白';
    const isOffScreenChar =
      !isNarrator &&
      Boolean(line.speakerId) &&
      onScreenCharCount > 0 &&
      !onScreenCharIds.includes(line.speakerId);
    if (isNarrator || isOffScreenChar) continue;
    if (line.speakerId && countedCharIds.has(line.speakerId)) continue;
    if (line.speakerId) countedCharIds.add(line.speakerId);
    const label = genericRoleLabel(characters.get(line.speakerId), isChineseProject);
    roleLabelCounts.set(label, (roleLabelCounts.get(label) ?? 0) + 1);
  }

  const isLineOffScreen = (line: ShotDialogueLine): boolean => {
    const isNarrator = line.speakerId === 'narrator' || line.speakerName === '旁白';
    return (
      isNarrator ||
      (Boolean(line.speakerId) && onScreenCharCount > 0 && !onScreenCharIds.includes(line.speakerId))
    );
  };

  const onScreenDistinctSpeakers = new Set(
    lines.filter((line) => !isLineOffScreen(line)).map((line) => speakerKey(line)),
  );
  const windowCount = context?.windowCount ?? 1;
  const leadSec = Math.max(0, context?.leadSec ?? 0);
  const totalSec = alignH3FrameLength((context?.shotDurationSec ?? shot.durationSec ?? 5) + leadSec) / 24;
  const rawVisualPrompt = `${context?.rawVisualPrompt ?? ''} ${shot.visualPromptEn ?? ''}`;
  const useMultiShotSpeakerCuts =
    windowCount === 1 &&
    (onScreenDistinctSpeakers.size >= 3 ||
      (onScreenDistinctSpeakers.size >= 2 && /交叉剪辑|反打|交替切|切镜/.test(rawVisualPrompt)));

  const buildCharacterAnchor = (
    character: CharacterAsset | undefined,
    forceDistinguisher = false,
  ): string => {
    const roleLabel = genericRoleLabel(character, isChineseProject);
    const shouldDistinguish =
      forceDistinguisher ||
      onScreenCharCount >= 2 ||
      (roleLabelCounts.get(roleLabel) ?? 0) > 1;
    const distinguisher = shouldDistinguish ? extractVisualDistinguisher(character) : '';
    return distinguisher ? `${roleLabel} ${distinguisher}` : roleLabel;
  };

  // Precompute cumulative cut timestamps when using official MiniMax-H3 multi-shot speaker cuts
  const cutOpeningFirstLine =
    useMultiShotSpeakerCuts &&
    onScreenCharCount >= 2 &&
    lines.length > 0 &&
    !isLineOffScreen(lines[0]);
  const cutTimestamps: number[] = [];
  if (useMultiShotSpeakerCuts) {
    const firstSpeakerCutSec = cutOpeningFirstLine ? Math.max(0.6, leadSec + 0.6) : leadSec;
    const maxCutSec = Math.max(2.0, totalSec - 1.0);
    const lineSpans = lines.map(
      (line) => estimateDialogueLineDurationSec(line) + (line.pauseAfterSec ?? 0.25),
    );
    const totalPlanned = lineSpans.reduce((a, b) => a + b, 0);
    const availForSpeech = Math.max(0.5, totalSec - firstSpeakerCutSec - 0.3);
    const timeScale = totalPlanned > availForSpeech ? availForSpeech / totalPlanned : 1;
    let cursor = firstSpeakerCutSec;
    for (let i = 0; i < lines.length; i++) {
      if (i === 0) {
        cutTimestamps.push(cutOpeningFirstLine ? Math.min(firstSpeakerCutSec, maxCutSec) : 0);
      } else {
        const ts = Math.min(Math.max(0.5, cursor), maxCutSec);
        const prevTs = cutTimestamps[cutTimestamps.length - 1] ?? 0;
        cutTimestamps.push(Math.max(ts, Math.min(maxCutSec, prevTs + 0.5)));
      }
      cursor += lineSpans[i] * timeScale;
    }
  }

  const introduced = new Set<string>();
  let shotNumber = 1;
  let lastSpeakerCode: string | undefined;

  const formatted = lines.map((line, index) => {
    const isNarrator = line.speakerId === 'narrator' || line.speakerName === '旁白';
    const isOffScreen = isLineOffScreen(line);
    const code = speakerCodes.get(speakerKey(line)) ?? 'S1';

    const character = characters.get(line.speakerId);
    const timbre = translateTimbreToEnglish(character?.voice?.timbrePrompt, character, line.speakerName);
    const hasCustomTimbre = Boolean(sanitizeTimbrePrompt(character?.voice?.timbrePrompt, line.speakerName));
    const tone = resolveEmotionEn(line.emotion);
    const text = sanitizeSpokenDialogueText(line.text, line.speakerName);
    const crossTags = crossCutAudioTags(line);

    const firstMention = !introduced.has(code);
    introduced.add(code);

    const toneArticle = /^[aeiou]/i.test(tone) ? 'an' : 'a';

    if (isOffScreen) {
      let subject: string;
      if (firstMention) {
        if (isNarrator) {
          subject = hasCustomTimbre
            ? `an unseen off-screen narrator (${code}) with voice timbre: ${timbre}`
            : `an unseen off-screen narrator with a deep, mature cinematic voice (${code})`;
        } else {
          const roleLabel = genericRoleLabel(character, isChineseProject);
          subject = hasCustomTimbre
            ? `an unseen off-screen ${roleLabel} (${code}) with voice timbre: ${timbre}`
            : `an unseen off-screen ${roleLabel} with ${defaultVoicePhrase(character)} (${code})`;
        }
      } else if (isNarrator) {
        subject = `the same unseen off-screen narrator (${code})`;
      } else {
        const roleLabel = genericRoleLabel(character, isChineseProject);
        subject = `the same unseen off-screen ${roleLabel} (${code})`;
      }
      const clauseLead =
        index === 0
          ? 'All visible characters on screen remain silent with lips completely closed and no mouth movement while'
          : 'All visible characters on screen remain silent with lips completely closed and no mouth movement, then';
      lastSpeakerCode = code;
      return `${clauseLead} ${subject} says in an off-screen voiceover in ${toneArticle} ${tone} tone: <d>[Chinese] ${text}</d>${crossTags}`;
    }

    const desc = buildCharacterAnchor(character);
    const voiceClause = hasCustomTimbre
      ? `with voice timbre: ${timbre}`
      : `with ${defaultVoicePhrase(character)}`;

    if (useMultiShotSpeakerCuts) {
      if (index === 0) {
        lastSpeakerCode = code;
        if (cutOpeningFirstLine) {
          shotNumber = 2;
          const tsStr = formatH3Timestamp(cutTimestamps[0] ?? 0.6);
          return `All visible characters remain completely silent with lips closed during the brief opening establishing beat. [Shot 2] At ${tsStr}, the camera cuts to a clear medium close-up of the ${desc} from <Picture 1>. (${code}) ${voiceClause} speaks in sync with natural lip movements in ${toneArticle} ${tone} tone: <d>[Chinese] ${text}</d>${crossTags} All other visible characters keep their lips completely closed.`;
        }
        const subject = hasCustomTimbre
          ? `the ${desc} (${code}) ${voiceClause}`
          : `the ${desc} ${voiceClause} (${code})`;
        const sentenceStart = subject.charAt(0).toUpperCase() + subject.slice(1);
        return `${sentenceStart} speaks in sync with natural lip movements in ${toneArticle} ${tone} tone: <d>[Chinese] ${text}</d>${crossTags} All other on-screen characters keep their lips completely closed.`;
      }
      if (code !== lastSpeakerCode) {
        shotNumber += 1;
        const tsStr = formatH3Timestamp(cutTimestamps[index] ?? 0.5);
        const delivery = firstMention
          ? `(${code}) ${voiceClause} speaks in sync with natural lip movements in ${toneArticle} ${tone} tone`
          : `(${code}) speaks in sync with natural lip movements in ${toneArticle} ${tone} tone`;
        lastSpeakerCode = code;
        return `[Shot ${shotNumber}] At ${tsStr}, the camera cuts to a clear medium close-up of the ${desc} from <Picture 1>. ${delivery}: <d>[Chinese] ${text}</d>${crossTags} All other visible characters keep their lips completely closed.`;
      }
      lastSpeakerCode = code;
      return `(${code}) continues speaking in sync with natural lip movements in ${toneArticle} ${tone} tone: <d>[Chinese] ${text}</d>${crossTags} All other visible characters keep their lips completely closed.`;
    }

    let subject: string;
    if (firstMention) {
      subject = hasCustomTimbre
        ? `the ${desc} (${code}) ${voiceClause}`
        : `the ${desc} ${voiceClause} (${code})`;
    } else {
      subject = `(${code})`;
    }
    const sentenceStart =
      index === 0
        ? subject.charAt(0).toUpperCase() + subject.slice(1)
        : `Then ${subject}`;
    const verb = index === 0 ? 'speaks' : 'replies';
    lastSpeakerCode = code;
    return `${sentenceStart} ${verb} in sync with natural lip movements in ${toneArticle} ${tone} tone: <d>[Chinese] ${text}</d>${crossTags}`;
  });

  // Explicitly lock any on-screen character who never speaks in these lines
  const activeSpeakerIds = new Set(lines.map((line) => line.speakerId).filter(Boolean));
  const silentOnScreenDescs = onScreenCharIds
    .filter((cid) => cid !== 'narrator' && !activeSpeakerIds.has(cid))
    .map((cid) => characters.get(cid))
    .filter((c): c is CharacterAsset => Boolean(c))
    .map((c) => `the ${buildCharacterAnchor(c, true)}`);
  if (silentOnScreenDescs.length > 0) {
    const verb = silentOnScreenDescs.length === 1 ? 'remains' : 'remain';
    const speakVerb = silentOnScreenDescs.length === 1 ? 'speaks' : 'speak';
    formatted.push(
      `Throughout the shot, ${silentOnScreenDescs.join(' and ')} ${verb} completely silent with lips firmly closed and never ${speakVerb}.`,
    );
  }

  // Guard against H3 babbling through trailing silence without injecting literal <d>/</d> control tokens
  const speechSec = lines.reduce((sum, l) => sum + estimateDialogueLineDurationSec(l), 0);
  const trailingGap = totalSec - leadSec - speechSec;
  if (trailingGap >= 2.0) {
    formatted.push(
      'Only the explicitly scripted dialogue line is spoken. The instant the final scripted line finishes, all on-screen characters close their lips completely and stop all speaking motion; for the entire remainder of the shot there is zero further speech, narration, shouting, or vocalization—only silent physical acting, natural breathing, and environmental soundscape.',
    );
  } else {
    formatted.push(
      'Only the explicitly scripted dialogue lines are spoken; once the final line finishes, all on-screen characters close their lips completely with no further speech or narration.',
    );
  }

  return formatted.join(' ');
}

/**
 * 生成 Comfy/MiniMax H3 官方推荐的多模态声音字段。
 * H3 的人声、环境声、音效和音乐与画面在同一次前向中联合生成，不能只靠后期叠加。
 */
export interface H3AudioPromptCoreOverrides {
  speakerCodes?: SpeakerCodeMap;
  linesOverride?: ShotDialogueLine[];
  silentOverride?: string;
  windowIndex?: number;
  windowCount?: number;
}

function buildH3AudioPromptCore(
  project: DramaProject,
  shot: ShotItem,
  options: H3AudioPromptOptions = {},
  overrides?: H3AudioPromptCoreOverrides,
): string {
  const mode = options.mode ?? 'native';
  const dialogueEnabled = options.dialogue !== false;
  const sfxEnabled = options.sfx !== false;
  // 新产品流默认不在 H3 母带里生成 BGM：对白、动作音效和环境声仍由 H3 联合生成，
  // 音乐改由按情绪组管理的后期音乐床统一铺设，避免逐镜旋律断裂且无法无损剥离。
  const musicEnabled = options.music === true;
  const ambienceEnabled = options.ambience !== false;
  const index = Math.max(0, project.shots.findIndex((s) => s.id === shot.id));
  const total = Math.max(1, project.shots.length);
  const windowIndex = overrides?.windowIndex ?? 0;
  const windowCount = overrides?.windowCount ?? 1;
  const isContinuationWindow = windowCount > 1 && windowIndex > 0;

  const continuity = options.continuity;
  const coherentLeadSec = continuity?.coherentTransitionLeadSec ?? 2;
  const coherentGuideFrame = continuity?.coherentGuideFrameIdx ?? 48;
  const coherentDirective =
    !isContinuationWindow && continuity?.mode === 'coherent_transition'
      ? `Multi-keyframe coherent transition (2 keyframes): frame 0 (<Picture 1>) starts seamlessly from the previous shot final frame and smoothly transitions over ${coherentLeadSec.toFixed(1)} seconds to the target keyframe anchored at frame ${coherentGuideFrame} without hard cuts, flash frames, dissolves, or position resets; after ${coherentLeadSec.toFixed(1)} seconds, the main performance unfolds naturally.`
      : '';

  const visualPrompt = options.visualPrompt
    ? sanitizeH3VisualPrompt(options.visualPrompt)
    : '';
  const spatialAxisClean = shot.spatialAxisNote
    ? sanitizeH3VisualPrompt(shot.spatialAxisNote)
    : '';
  const baseVisualCore = visualPrompt
    ? /^\s*\[Shot\b/i.test(visualPrompt)
      ? visualPrompt
      : `[Shot 1] ${visualPrompt}`
    : '[Shot 1] Cinematic live-action Chinese drama footage with synchronized natural audio and film-grade realism.';
  const baseVisual =
    spatialAxisClean && !baseVisualCore.includes(spatialAxisClean)
      ? `${baseVisualCore} ${spatialAxisClean}`
      : baseVisualCore;

  if (mode === 'post_dub') {
    const postDubParts = [
      baseVisual,
      ...(coherentDirective ? [coherentDirective] : []),
      'All on-screen characters remain silent with lips closed; dialogue will be added in post-production.',
    ];
    return [
      `integrated_multimodal_description: ${postDubParts.join(' ')}`,
      'overall_soundscape: Light natural room tone and subtle breathing only, without recognizable speech or prominent music.',
      'non_diegetic_music: N/A',
    ].join('\n');
  }

  const previousShot = index > 0 ? project.shots[index - 1] : undefined;
  const continuousScene =
    continuity?.mode !== 'independent' && isH3ContinuousHardCut(previousShot, shot);
  const speakerCodes = overrides?.speakerCodes ?? buildSpeakerCodeMap(project, shot);
  const clipGuideFrames =
    !isContinuationWindow && continuity?.mode === 'clip_guide'
      ? (continuity.guideClipFrames ?? 0)
      : 0;
  const leadSecForTimeline =
    !isContinuationWindow && continuity?.mode === 'coherent_transition'
      ? coherentLeadSec
      : clipGuideFrames > 0
        ? clipGuideFrames / 24
        : 0;

  const multiSubShotDescription =
    !isContinuationWindow && windowCount === 1
      ? buildMultiSubShotTimeline(
          project,
          shot,
          speakerCodes,
          options,
          leadSecForTimeline,
          dialogueEnabled,
        )
      : null;

  const dialogueBlock = multiSubShotDescription
    ? ''
    : dialogueEnabled
      ? formatDialogueBlock(
          project,
          shot,
          speakerCodes,
          overrides?.linesOverride,
          overrides?.silentOverride,
          {
            windowCount,
            leadSec: leadSecForTimeline,
            shotDurationSec: shot.durationSec,
            rawVisualPrompt: options.visualPrompt ?? shot.visualPromptEn,
          },
        )
      : 'No spoken dialogue or narration; on-screen characters remain silent with lips closed.';

  const continuitySoundscape = continuousScene
    ? 'Cross-shot audio continuity: this shot follows a continuous same-scene cut, so wind, room tone, natural spatial reverb, character distance, and ongoing motion foley continue smoothly without abrupt acoustic shifts or dropouts.'
    : '';

  const generationDirectives: string[] = [];
  if (isContinuationWindow) {
    generationDirectives.push(
      `Continuation segment (${windowIndex + 1}/${windowCount}): continue the camera motion and acting smoothly from the previous segment, strictly locking character faces, hairstyles, outfits, props, and background to <Picture 1> with matching lighting, voice timbre, and room tone; do not cut scenes, alter appearances, or repeat already spoken lines.`,
    );
  } else if (continuity?.mode === 'clip_guide') {
    const nFrames = continuity.guideClipFrames ?? 22;
    generationDirectives.push(
      `Video-and-audio clip continuation: frames 0 to ${Math.max(0, nFrames - 1)} anchor the exact trailing motion, 3D lighting, rain/wind physics, and room acoustics of the previous shot. Continue directly from frame ${nFrames} without flash frames, lighting resets, or spatial axis flips; do not repeat any speech from the anchored opening frames.`,
    );
  } else if (continuity?.mode === 'coherent_transition') {
    generationDirectives.push(
      [
        coherentDirective,
        ` Spoken dialogue begins naturally only after the ${coherentLeadSec.toFixed(1)}-second transition settles; during the opening ${coherentLeadSec.toFixed(1)} seconds, carry over the previous shot ambient bed, room reverb, and motion foley smoothly.`,
      ].join(''),
    );
  } else if (continuity?.mode === 'seamless_bridge') {
    const bridgeSeconds = continuity.bridgeTailSec ?? continuity.tailSec ?? 2;
    generationDirectives.push(
      [
        'Seamless long-take bridge:',
        continuity.videoTag
          ? ` ${continuity.videoTag} shows the final ~${bridgeSeconds.toFixed(1)} seconds of the previous shot and must be continued seamlessly as the same camera motion rather than starting a new independent shot.`
          : ` Continue the camera motion, framing, lighting, outfits, and spatial direction from the final ~${bridgeSeconds.toFixed(1)} seconds of the previous shot.`,
        continuity.keyframeTag
          ? ` ${continuity.keyframeTag} anchors the target mid-shot composition; guide character placement, expressions, props, and camera smoothly into it without jumps or resets.`
          : ' Smoothly move into the target composition without jumps or resets.',
        ' Maintain matching velocity, camera momentum, screen axis, and eye-line across the cut with no flash frames, dissolves, or abrupt cuts. Carry over room tone, reverb, breathing, cloth rustle, and motion foley without repeating completed dialogue.',
      ].join(''),
    );
  } else if (continuity?.mode === 'audio_reference' && continuity.audioTag) {
    const relation = continuity.relation ?? 'reference';
    const continuousLayers = musicEnabled
      ? 'music bed, ambient noise, and motion foley'
      : 'ambient noise, room tone, and motion foley';
    const relationInstruction =
      relation === 'fully_copy'
        ? 'Use this reference as the continuous sound bed across the cut.'
        : relation === 'partially_copy'
          ? `Continue only the unfinished ${continuousLayers}; do not repeat finished dialogue from the previous shot.`
          : relation === 'weak_reference'
            ? musicEnabled
              ? 'Reference only its broad sonic mood, spatial atmosphere, tempo feel, and emotional arc without copying exact melodies, speech, or waveforms.'
              : 'Reference only its spatial atmosphere, room tone, pacing, and emotional arc without copying exact melodies, speech, or waveforms.'
            : musicEnabled
              ? 'Reference only its musical passage, tempo, key, instrumentation, room reverb, ambient bed, and pacing; do not copy the raw signal or previous finished dialogue.'
              : 'Reference only its room reverb, ambient bed, motion distance, and pacing; do not copy music melodies, raw waveforms, or previous finished dialogue.';
    const musicContinuityInstruction = musicEnabled
      ? ' Do not introduce abrupt new downbeats, key changes, or unrelated musical styles across the cut.'
      : ' Keep room tone, ambience, and motion foley continuous across the cut without generating background music.';
    generationDirectives.push(
      `Cross-shot audio reference: ${continuity.audioTag} is the final${
        continuity.tailSec ? ` ~${continuity.tailSec.toFixed(1)}s` : ''
      } audio from the previous shot. ${relationInstruction}${musicContinuityInstruction}`,
    );
  } else if (continuity?.mode === 'context_window') {
    generationDirectives.push(
      musicEnabled
        ? 'Long-take continuity: maintain seamless ambient sound, action foley, and background score across internal window boundaries without restarts, volume jumps, or dropouts.'
        : 'Long-take continuity: maintain seamless ambient sound and action foley across internal window boundaries without dropouts, and do not generate background music.',
    );
  }

  const hasSpokenDialogue = getShotDialogueLines(shot).some((line) => line.text.trim());
  const explicitCues = (shot.audioCues ?? [])
    .map((cue) => (cue.label ? mapExplicitCueToEnglish(cue.label) : ''))
    .filter(Boolean);
  const soundscape = [
    ambienceEnabled ? inferSoundscape(shot, hasSpokenDialogue ? 2 : 4).join('; ') : '',
    explicitCues.length
      ? `Notable foley details: ${Array.from(new Set(explicitCues)).slice(0, 3).join(', ')}`
      : '',
    continuitySoundscape,
    sfxEnabled
      ? 'Action sound effects remain crisp, restrained, and synchronized with visible events while prioritizing clear dialogue'
      : 'No prominent action sound effects',
  ]
    .filter(Boolean)
    .slice(0, 4)
    .join('; ');

  let music = musicEnabled ? inferMusicMood(project, shot, index, total) : 'N/A';
  if (musicEnabled && continuousScene && continuity?.mode !== 'audio_reference') {
    music +=
      ' Continue the same musical passage, motif, key, tempo, instrumentation, and dynamic arc from the previous shot without restarting on the cut.';
  }
  if (musicEnabled && continuity?.mode === 'audio_reference') {
    music +=
      ' Anchor strictly to the musical passage in the audio reference, preserving key, tempo, beat alignment, instrumentation, and dynamics without restarting.';
  }

  const detailBody = multiSubShotDescription
    ? [...generationDirectives, multiSubShotDescription].join(' ')
    : [baseVisual, ...generationDirectives, dialogueBlock].join(' ');

  const soundscapeText = sfxEnabled || ambienceEnabled ? soundscape : 'N/A';

  // Official Ref2VA 6-section format (ref-en.txt) when multi-modal reference list is supplied.
  if (options.ref2vaReferences && options.ref2vaReferences.length > 0) {
    const subjectDefs = options.ref2vaReferences
      .map((ref) => `${ref.tag}: ${sanitizeH3VisualPrompt(ref.role)}`)
      .join('; ');
    const retention = options.ref2vaReferences
      .map((ref) => `${ref.tag}=${ref.retention}`)
      .join('; ');
    const taskKinds = new Set<string>();
    for (const ref of options.ref2vaReferences) {
      if (ref.kind === 'image') taskKinds.add('image reference');
      if (ref.kind === 'video') taskKinds.add('video continuation');
      if (ref.kind === 'audio') taskKinds.add('audio reference');
    }
    const summaryPrefix = `[${Array.from(taskKinds).join(' + ')}]`;
    return [
      `subject_definitions: ${subjectDefs}`,
      `summary: ${summaryPrefix} Multi-shot live-action Chinese drama sequence preserving strict 180-degree screen axis, character identities, outfits, 3D environment geometry, and room acoustics across cuts.`,
      `retention_analysis: ${retention}`,
      `detailed_description: ${detailBody}`,
      `overall_soundscape: ${soundscapeText}`,
      `non_diegetic_music: ${music}`,
    ].join('\n');
  }

  return [
    `integrated_multimodal_description: ${detailBody}`,
    `overall_soundscape: ${soundscapeText}`,
    `non_diegetic_music: ${music}`,
  ].join('\n');
}

/**
 * 生成 Comfy/MiniMax H3 官方推荐的多模态声音字段。
 * H3 的人声、环境声、音效和音乐与画面在同一次前向中联合生成，不能只靠后期叠加。
 */
export function buildH3AudioPrompt(
  project: DramaProject,
  shot: ShotItem,
  options: H3AudioPromptOptions = {},
): string {
  return buildH3AudioPromptCore(project, shot, options);
}

/** 为多上下文窗口的 H3 镜头生成按时间段切分的独立提示词，避免每个窗口重复朗读全部对白。 */
export function buildH3WindowAudioPrompts(
  project: DramaProject,
  shot: ShotItem,
  options: H3AudioPromptOptions,
  windows: H3ContextWindowSlice[],
): string[] {
  if (windows.length <= 1 || options.mode === 'post_dub') {
    return [buildH3AudioPrompt(project, shot, options)];
  }

  const speakerCodes = buildSpeakerCodeMap(project, shot);
  const leadSec =
    options.continuity?.mode === 'coherent_transition'
      ? (options.continuity.coherentTransitionLeadSec ?? 2)
      : 0;
  const buckets =
    options.dialogue === false
      ? windows.map(() => [] as ShotDialogueLine[])
      : distributeDialogueLinesAcrossWindows(getShotDialogueLines(shot), windows, leadSec);

  return windows.map((_win, windowIndex) =>
    buildH3AudioPromptCore(project, shot, options, {
      speakerCodes,
      linesOverride: buckets[windowIndex],
      silentOverride:
        windowIndex > 0
          ? 'No spoken dialogue or narration in this continuation segment; on-screen characters continue their actions and reactions naturally in silence with lips closed.'
          : undefined,
      windowIndex,
      windowCount: windows.length,
    }),
  );
}

export function resolveProjectAudioMode(
  editConfig?: Partial<EditConfig>,
  pipelineKind?: string,
): H3AudioRoutingMode {
  if (editConfig?.audioMode === 'post_mix' || editConfig?.audioMode === 'h3_native') {
    return editConfig.audioMode;
  }
  return pipelineKind === 'h3_file_pipeline' ? 'h3_native' : 'post_mix';
}

export function resolveH3GenerationAudioMode(
  editConfig: Partial<EditConfig> | undefined,
  h3Settings?: H3ComfySettings,
): 'native' | 'post_dub' {
  if (h3Settings?.audioMode === 'post_dub') return 'post_dub';
  if (editConfig?.audioMode === 'post_mix') return 'post_dub';
  if (h3Settings?.audioMode === 'native') return 'native';
  return resolveProjectAudioMode(editConfig) === 'h3_native' ? 'native' : 'post_dub';
}

export interface H3AudioSwitches {
  dialogue: boolean;
  sfx: boolean;
  music: boolean;
  ambience: boolean;
}

/**
 * 当前剧集默认采用“H3 无配乐同期声床 + 后期情绪音乐组”。
 * 只有工程显式打开 h3NativeMusic 时，才让 H3 同次生成 BGM。
 */
export function resolveH3AudioSwitches(
  editConfig?: Partial<EditConfig>,
  h3Settings?: H3ComfySettings,
): H3AudioSwitches {
  return {
    dialogue: h3Settings?.nativeDialogue !== false,
    sfx: h3Settings?.nativeSfx !== false,
    music: editConfig?.h3NativeMusic === true,
    ambience: h3Settings?.nativeAmbience !== false,
  };
}

/** 只有带原生音轨标记的 H3 take 才直接播放源声；老 take 继续走后期兼容混音。 */
export function takeUsesNativeAudio(
  take: ShotTake | undefined,
  editConfig?: Partial<EditConfig>,
  pipelineKind?: string,
): boolean {
  if (!take?.nativeAudio) return false;
  return resolveProjectAudioMode(editConfig, pipelineKind) === 'h3_native';
}
