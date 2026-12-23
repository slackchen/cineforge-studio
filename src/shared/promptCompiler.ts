import { getShotDialogueLines } from './dialogueSanitizer';
import {
  normalizeBeat,
  normalizeCameraAngle,
  normalizeCameraMove,
  normalizeShotSize,
  normalizeStringArray,
} from './shotCompatibility';
import {
  CAMERA_ANGLE_PRESETS,
  CAMERA_MOVE_PRESETS,
  CHARACTER_AGE_GROUPS,
  SHOT_SIZE_PRESETS,
  VISUAL_STYLE_PRESETS,
  inferCharacterAgeGroup,
  inferCharacterGender,
} from './presets';
import type {
  CameraAngle,
  CharacterAgeGroup,
  CharacterAsset,
  CharacterGender,
  DialogueEmotion,
  DramaProject,
  LocationAsset,
  ShotItem,
} from './types';

export interface CompiledPrompt {
  positive: string;
  negative: string;
  aspectDimensions: { width: number; height: number };
}

const CJK_RE = /[\u4e00-\u9fff]/;
const EXPLICIT_NON_CHINESE_RE =
  /\b(caucasian|western|european|american|british|french|german|russian|african|afro|black (?:man|woman|person|male|female|people)|indian|middle eastern|arab|latino|hispanic|foreigner|white (?:man|woman|person|male|female|people)|blonde hair|blue eyes)\b|欧美|白人|老外|外国人|黑人|非裔|拉丁|中东|金发碧眼/i;
const FEMALE_CUE_RE =
  /\b(woman|female|girl|lady|heiress|wife|sister|mother|actress|queen|princess)\b|女|姐|妹|妻|妈|千金|小姐|公主|夫人|姑娘|少女/i;
const MALE_CUE_RE =
  /\b(man|male|boy|gentleman|husband|brother|father|actor|king|prince|ceo|boss)\b|男|哥|弟|夫|父|少爷|总裁|大叔|青年|少年|先生/i;

export function isChineseDramaProject(project: DramaProject): boolean {
  if (CJK_RE.test(`${project.title} ${project.logline} ${project.scriptSummary}`)) return true;
  return project.characters.some((c) => CJK_RE.test(`${c.name} ${c.bio}`));
}

export function shouldEnforceChineseCasting(
  project: DramaProject,
  character: CharacterAsset,
): boolean {
  const combinedContext = `${character.name} ${character.bio} ${character.visualAnchors.ageAndBuild} ${character.visualAnchors.faceAndHair} ${character.visualAnchors.compiledPromptEn}`;
  if (EXPLICIT_NON_CHINESE_RE.test(combinedContext)) return false;
  return CJK_RE.test(`${character.name} ${character.bio}`) || isChineseDramaProject(project);
}

export function sanitizeAnchorsForGender(text: string, gender: CharacterGender): string {
  if (!text?.trim()) return '';
  let out = text;
  if (gender === 'female') {
    out = out
      .replace(
        /\b(?:young\s+|handsome\s+|tall\s+|cold\s+|dominant\s+)?chinese\s+(?:man|male|boy|gentleman|guy)\b/gi,
        'Chinese woman',
      )
      .replace(
        /\b(?:young\s+|handsome\s+|tall\s+|cold\s+|dominant\s+)?(?:man|male|boy|gentleman|guy)\b/gi,
        'woman',
      )
      .replace(/\bmasculine\b/gi, 'feminine')
      .replace(/\b(?:beard|bearded|stubble|mustache|goatee|adam'?s\s*apple)\b/gi, '')
      .replace(
        /\bshort\s+(?:(?:neatly\s+)?parted|styled|undercut|cropped|buzz|black|dark)(?:\s+(?:neatly\s+parted|styled|undercut|cropped|buzz|black|dark))?\s+hair\b/gi,
        'long dark hair',
      )
      .replace(/\bsharp\s+(?:chiseled\s+)?jawline\b/gi, 'delicate oval jawline')
      .replace(/\btuxedo\b/gi, 'elegant evening gown')
      .replace(/\b(?:necktie|bow\s*tie)\b/gi, '')
      .replace(/中国男子|青年男子|男性|男子|男人|少爷|大叔|帅哥|男主/g, '中国女子');
  } else {
    out = out
      .replace(
        /\b(?:young\s+|beautiful\s+|slender\s+|graceful\s+)?chinese\s+(?:woman|female|girl|lady|heiress)\b/gi,
        'Chinese man',
      )
      .replace(
        /\b(?:young\s+|beautiful\s+|slender\s+|graceful\s+)?(?:woman|female|girl|lady|heiress)\b/gi,
        'man',
      )
      .replace(/\bfeminine\b/gi, 'masculine')
      .replace(
        /\blong\s+(?:wavy|silky|flowing|straight|chestnut|black|dark)(?:\s+(?:wavy|silky|flowing|straight|chestnut|black|dark))?\s+hair\b/gi,
        'short neatly styled dark hair',
      )
      .replace(
        /\b(?:evening\s+(?:blazer\s+)?dress|gown|skirt|cheongsam|qipao)\b/gi,
        'tailored dark cinema suit',
      )
      .replace(/\b(?:pearl\s+earrings|lipstick|delicate\s+makeup)\b/gi, '')
      .replace(/中国女子|青年女子|女性|女子|女人|少女|千金|小姐|美女|女主|姑娘/g, '中国男子');
  }

  return out
    .replace(/,\s*,+/g, ', ')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function adaptVisualAnchorsForProfile(
  anchors: CharacterAsset['visualAnchors'],
  targetGender: CharacterGender,
  targetAgeGroup: CharacterAgeGroup,
): CharacterAsset['visualAnchors'] {
  const meta = CHARACTER_AGE_GROUPS[targetAgeGroup];
  const ageLabel = targetGender === 'female' ? meta.femaleAgeEn : meta.maleAgeEn;
  const faceLabel = targetGender === 'female' ? meta.femaleFaceEn : meta.maleFaceEn;
  const outfitLabel = targetGender === 'female' ? meta.femaleOutfitEn : meta.maleOutfitEn;

  const cleanedOutfit = sanitizeAnchorsForGender(anchors.outfit, targetGender);
  const signatureItem = sanitizeAnchorsForGender(anchors.signatureItem, targetGender);
  const keepOriginalOutfit =
    cleanedOutfit &&
    !/^(modern cinematic attire|modern tailored coat)$/i.test(cleanedOutfit.trim()) &&
    targetAgeGroup === 'young';

  const ageAndBuild = ageLabel;
  const faceAndHair = faceLabel;
  const outfit = keepOriginalOutfit ? cleanedOutfit : outfitLabel;
  const compiledPromptEn = [ageAndBuild, faceAndHair, outfit, signatureItem]
    .filter(Boolean)
    .join(', ');

  return {
    ageAndBuild,
    faceAndHair,
    outfit,
    signatureItem,
    compiledPromptEn,
  };
}

export function adaptVisualAnchorsForGender(
  anchors: CharacterAsset['visualAnchors'],
  targetGender: CharacterGender,
  targetAgeGroup: CharacterAgeGroup = 'young',
): CharacterAsset['visualAnchors'] {
  if (targetAgeGroup !== 'young') {
    return adaptVisualAnchorsForProfile(anchors, targetGender, targetAgeGroup);
  }
  let ageAndBuild = sanitizeAnchorsForGender(anchors.ageAndBuild, targetGender);
  const faceAndHair = sanitizeAnchorsForGender(anchors.faceAndHair, targetGender);
  const outfit = sanitizeAnchorsForGender(anchors.outfit, targetGender);
  const signatureItem = sanitizeAnchorsForGender(anchors.signatureItem, targetGender);

  if (targetGender === 'female') {
    if (!FEMALE_CUE_RE.test(ageAndBuild)) {
      ageAndBuild = ageAndBuild
        ? `25-year-old Chinese woman, graceful build, ${ageAndBuild}`
        : '25-year-old Chinese woman, graceful slender build';
    }
  } else {
    if (!MALE_CUE_RE.test(ageAndBuild)) {
      ageAndBuild = ageAndBuild
        ? `27-year-old Chinese man, athletic build, ${ageAndBuild}`
        : '27-year-old Chinese man, calm athletic build';
    }
  }

  const compiledPromptEn = [ageAndBuild, faceAndHair, outfit, signatureItem]
    .filter(Boolean)
    .join(', ');

  return {
    ageAndBuild,
    faceAndHair,
    outfit,
    signatureItem,
    compiledPromptEn,
  };
}

function formatAgeCastingLead(
  chineseCast: boolean,
  gender: CharacterGender,
  ageGroup: CharacterAgeGroup,
): string {
  const origin = chineseCast ? 'authentic Chinese ' : '';
  const eastAsian = chineseCast ? ', natural Chinese East Asian facial features, dark eyes' : '';
  switch (ageGroup) {
    case 'child':
      return gender === 'female'
        ? `1 ${origin}little child girl (7-9 years old), innocent childlike face${eastAsian}`
        : `1 ${origin}little child boy (7-9 years old), innocent childlike face${eastAsian}`;
    case 'teen':
      return gender === 'female'
        ? `1 ${origin}teenage girl (16 years old), youthful student features${eastAsian}`
        : `1 ${origin}teenage boy (16 years old), youthful student features${eastAsian}`;
    case 'middle':
      return gender === 'female'
        ? `1 mature middle-aged ${origin}woman (44 years old), poised dignified feminine features${eastAsian}`
        : `1 mature middle-aged ${origin}man (45 years old), steady dignified masculine features${eastAsian}`;
    case 'elder':
      return gender === 'female'
        ? `1 elderly senior ${origin}grandmother (70 years old), silver-white hair, dignified age wrinkles, kind sharp eyes${eastAsian}`
        : `1 elderly senior ${origin}old man (72 years old), silver-white hair and white beard, dignified weathered wrinkles${eastAsian}`;
    default:
      return chineseCast
        ? gender === 'female'
          ? '1 authentic Chinese woman, female actress, natural Chinese East Asian feminine facial features, dark eyes'
          : '1 authentic Chinese man, male actor, natural Chinese East Asian masculine facial features, dark eyes'
        : gender === 'female'
          ? '1 woman, female'
          : '1 man, male';
  }
}

function getAgeGroupNegatives(ageGroup: CharacterAgeGroup): string {
  switch (ageGroup) {
    case 'child':
      return ', adult, grownup, middle-aged, elderly, old, beard, mustache, wrinkles, heavy makeup';
    case 'teen':
      return ', child, toddler, middle-aged, elderly, wrinkles, beard';
    case 'middle':
      return ', child, toddler, teenager, teenage boy, teenage girl';
    case 'elder':
      return ', child, toddler, teenager, young adult, 20-year-old, smooth baby face';
    default:
      return ', child, toddler, elderly wrinkled senior';
  }
}

function formatCharacterAnchors(project: DramaProject, character: CharacterAsset): string {
  const gender = inferCharacterGender(character);
  const ageGroup = inferCharacterAgeGroup(character);
  const rawAnchors =
    character.visualAnchors.compiledPromptEn ||
    [
      character.visualAnchors.ageAndBuild,
      character.visualAnchors.faceAndHair,
      character.visualAnchors.outfit,
      character.visualAnchors.signatureItem,
    ]
      .filter(Boolean)
      .join(', ');
  const cleanedAnchors = sanitizeAnchorsForGender(rawAnchors, gender);
  const lead = formatAgeCastingLead(shouldEnforceChineseCasting(project, character), gender, ageGroup);
  return [lead, cleanedAnchors].filter(Boolean).join(', ');
}

export function getSafeComfyDimensions(aspectRatio: '9:16' | '16:9'): {
  width: number;
  height: number;
} {
  // Optimized for RTX 5060 Ti 16GB VRAM (multiples of 64)
  return aspectRatio === '9:16'
    ? { width: 768, height: 1344 }
    : { width: 1344, height: 768 };
}

export function getSdLocalDimensions(
  aspectRatio: '9:16' | '16:9',
  isCharacterSheet = false,
): { width: number; height: number } {
  if (isCharacterSheet) return { width: 512, height: 672 };
  return aspectRatio === '9:16'
    ? { width: 576, height: 1024 }
    : { width: 1024, height: 576 };
}

export function getSdVideoDimensions(aspectRatio: '9:16' | '16:9'): {
  width: number;
  height: number;
} {
  return aspectRatio === '9:16'
    ? { width: 512, height: 896 }
    : { width: 896, height: 512 };
}

export function compileVideoMotionPrompt(
  project: DramaProject,
  shot: ShotItem,
  opts?: {
    audioDriven?: boolean;
    activeSpeakerId?: string;
    activeEmotion?: DialogueEmotion;
    h3Native?: boolean;
    visualPromptOverride?: string;
  },
): string {
  const style =
    VISUAL_STYLE_PRESETS[project.visualStyle] ?? VISUAL_STYLE_PRESETS.cinematic_realism;
  const cameraMove =
    CAMERA_MOVE_PRESETS[normalizeCameraMove(shot.cameraMove)] ?? CAMERA_MOVE_PRESETS.push_in;
  const characterIds = normalizeStringArray(shot.characterIds);
  const dialogueLines = getShotDialogueLines(shot).filter((l) => Boolean(l.text.trim()));
  const primaryLine = dialogueLines[0] ?? shot.dialogue;

  const charById = new Map(project.characters.map((c) => [c.id, c]));
  const rawBound = characterIds
    .map((id) => charById.get(id))
    .filter((c): c is CharacterAsset => Boolean(c));
  const priorityIds: string[] = [];
  const pushPriorityId = (id?: string) => {
    if (!id || id === 'narrator' || priorityIds.includes(id)) return;
    if (characterIds.includes(id)) priorityIds.push(id);
  };
  if (opts?.activeSpeakerId) {
    pushPriorityId(opts.activeSpeakerId);
  }
  for (const line of dialogueLines) {
    pushPriorityId(line.speakerId);
  }
  for (const c of rawBound) {
    pushPriorityId(c.id);
  }
  const boundChars = priorityIds
    .map((id) => charById.get(id))
    .filter((c): c is CharacterAsset => Boolean(c));

  const chineseCastInShot =
    isChineseDramaProject(project) &&
    (boundChars.length === 0 || boundChars.some((c) => shouldEnforceChineseCasting(project, c)));

  const speakingIds = new Set(dialogueLines.map((l) => l.speakerId));
  const hasExplicitTurn =
    typeof opts?.activeSpeakerId === 'string' && opts.activeSpeakerId.length > 0;
  const isNarratorOrOffscreen =
    hasExplicitTurn &&
    (opts!.activeSpeakerId === 'narrator' ||
      !boundChars.some((c) => c.id === opts!.activeSpeakerId));
  const effectiveSpeakingIds = hasExplicitTurn
    ? isNarratorOrOffscreen
      ? new Set<string>()
      : new Set<string>([opts!.activeSpeakerId!])
    : speakingIds;

  const hasDialogueOnScreen = hasExplicitTurn
    ? effectiveSpeakingIds.size > 0
    : dialogueLines.some(
        (l) =>
          l.speakerId !== 'narrator' && (!l.speakerId || shot.characterIds.includes(l.speakerId)),
      );

  const activeEmotion =
    opts?.activeEmotion ??
    (hasExplicitTurn
      ? dialogueLines.find((l) => l.speakerId === opts!.activeSpeakerId)?.emotion
      : undefined) ??
    primaryLine?.emotion;

  const describeCast = (c: CharacterAsset): string => {
    const isFemale = inferCharacterGender(c) === 'female';
    const castNoun = isFemale
      ? chineseCastInShot
        ? 'Chinese woman'
        : 'woman'
      : chineseCastInShot
        ? 'Chinese man'
        : 'man';
    if (!opts?.audioDriven || boundChars.length < 2 || !hasDialogueOnScreen) {
      return castNoun;
    }
    const rawOutfit = sanitizeAnchorsForGender(c.visualAnchors.outfit ?? '', inferCharacterGender(c))
      .replace(/wearing\s+/gi, '')
      .trim();
    const shortOutfit =
      rawOutfit && !/^(modern cinematic attire|modern tailored coat)$/i.test(rawOutfit)
        ? rawOutfit.split(/\s+/).slice(0, 7).join(' ').replace(/[,.;]+$/, '')
        : '';
    return shortOutfit ? `${castNoun} wearing ${shortOutfit}` : castNoun;
  };

  let soloSpeakerDirective = '';
  if (opts?.audioDriven && hasExplicitTurn && effectiveSpeakingIds.size === 0 && boundChars.length > 0) {
    soloSpeakerDirective =
      'voice-over narration from off-screen; all on-screen characters remain completely silent with lips firmly closed and sealed shut, no talking, subtle breathing and blinking only';
  } else if (
    opts?.audioDriven &&
    boundChars.length >= 2 &&
    hasDialogueOnScreen &&
    effectiveSpeakingIds.size === 1
  ) {
    const speakerChar = boundChars.find((c) => effectiveSpeakingIds.has(c.id));
    const listeners = boundChars.filter((c) => !effectiveSpeakingIds.has(c.id));
    const listenerDescs = listeners.map((c) => `the ${describeCast(c)}`);
    if (speakerChar && listenerDescs.length > 0) {
      const pronoun = inferCharacterGender(speakerChar) === 'female' ? 'her' : 'his';
      const verb = listeners.length === 1 ? 'remains' : 'remain';
      soloSpeakerDirective = `ONLY the ${describeCast(speakerChar)} is speaking aloud, moving ${pronoun} mouth and lips naturally in sync with the voice; ${listenerDescs.join(' and ')} ${verb} completely silent with lips firmly closed and sealed shut, never opening mouth or gesturing as if talking`;
    }
  } else if (
    opts?.audioDriven &&
    boundChars.length >= 2 &&
    hasDialogueOnScreen &&
    effectiveSpeakingIds.size >= 2
  ) {
    const turnChars: CharacterAsset[] = [];
    for (const line of dialogueLines) {
      const ch = charById.get(line.speakerId);
      if (!ch || !shot.characterIds.includes(ch.id)) continue;
      if (turnChars[turnChars.length - 1]?.id !== ch.id) {
        turnChars.push(ch);
      }
    }
    if (turnChars.length >= 2) {
      soloSpeakerDirective = turnChars
        .map((sc, idx) => {
          const prefix = idx === 0 ? 'First' : idx === 1 ? 'next' : 'then';
          const others = boundChars
            .filter((c) => c.id !== sc.id)
            .map((c) => `the ${describeCast(c)}`);
          const stayVerb = others.length === 1 ? 'stays' : 'stay';
          const action = idx === 0 ? 'speaks aloud' : 'replies aloud';
          return `${prefix} ONLY the ${describeCast(sc)} ${action} while ${others.join(' and ')} ${stayVerb} silent with lips closed`;
        })
        .join('; ');
    }
  }

  const charHint = boundChars
    .map((c) => {
      const desc = describeCast(c);
      let roleCue: string;
      if (opts?.audioDriven && boundChars.length >= 2 && hasDialogueOnScreen) {
        if (!effectiveSpeakingIds.has(c.id)) {
          roleCue =
            'listens completely silently with lips firmly closed and sealed shut, never opening mouth or talking, subtle breathing and blinking only';
        } else if (effectiveSpeakingIds.size === 1) {
          roleCue =
            'is the ONLY character speaking aloud, moving mouth and lips naturally in sync with the voice while keeping exact appearance from starting frame';
        } else {
          roleCue =
            'speaks only in turn with natural lip movement matching their own voice, keeping lips closed while others speak';
        }
      } else if (opts?.audioDriven && hasExplicitTurn && effectiveSpeakingIds.size === 0) {
        roleCue = 'listens silently with lips firmly closed and sealed shut, subtle breathing and blinking only';
      } else {
        roleCue =
          boundChars.length >= 2 && !effectiveSpeakingIds.has(c.id)
            ? 'reacting silently with subtle breathing and eye movement'
            : dialogueLines.length === 0
              ? 'keeping exact appearance from starting frame, lips closed, calm silent presence'
              : 'keeping exact appearance from starting frame';
      }
      return `${desc} ${roleCue}`;
    })
    .join(', ');

  const emotionCue = !hasDialogueOnScreen
    ? 'lips closed, silent contemplative expression, subtle breathing and gaze shift'
    : opts?.audioDriven
      ? `natural expressive speaking facial animation, synchronized lip articulation matching spoken audio cadence, subtle head nods and realistic hand or shoulder gestures, ${
          activeEmotion === 'angry'
            ? 'intense sharp gaze and furrowed brow'
            : activeEmotion === 'sad'
              ? 'sorrowful moist eyes and trembling breath'
              : activeEmotion === 'shocked'
                ? 'widened eyes and reactive intake of breath'
                : activeEmotion === 'sarcastic'
                  ? 'confident smirk and subtle brow raise'
                  : activeEmotion === 'tender'
                    ? 'warm gentle eyes and relaxed smile'
                    : 'authentic emotional facial acting'
        }`
      : opts?.h3Native
        ? activeEmotion === 'angry'
          ? 'intense determined expression, sharp gaze and furrowed brow'
          : activeEmotion === 'sad'
            ? 'sorrowful emotional expression, slight trembling breath and natural eye blink'
            : activeEmotion === 'shocked'
              ? 'shocked widened eyes, subtle reactive head tilt'
              : activeEmotion === 'sarcastic'
                ? 'smug sneering smirk, slight confident nod'
                : activeEmotion === 'tender'
                  ? 'gentle warm expression, soft natural blink'
                  : 'natural expressive eyes and subtle emotional micro-expressions'
        : activeEmotion === 'angry'
          ? 'intense determined expression, natural speaking jaw and eyebrow movement'
          : activeEmotion === 'sad'
            ? 'sorrowful emotional expression, slight trembling breath and natural eye blink'
            : activeEmotion === 'shocked'
              ? 'shocked widened eyes, subtle reactive head tilt'
              : activeEmotion === 'sarcastic'
                ? 'smug sneering smirk, slight confident nod'
                : activeEmotion === 'tender'
                  ? 'gentle warm expression, soft natural blink'
                  : 'natural speaking mouth and subtle expressive facial motion';

  const isDonghuaOrAnime =
    project.visualStyle === 'donghua_3d' ||
    project.visualStyle === 'anime_film' ||
    project.visualStyle === 'guofeng_ink';

  let cameraHint =
    shot.cameraMove === 'static'
      ? 'steady cinematic camera, gentle natural character acting, subtle head turn and breathing'
      : cameraMove.videoPromptEn;
  if (opts?.h3Native && boundChars.length >= 2 && hasDialogueOnScreen) {
    cameraHint =
      effectiveSpeakingIds.size >= 3
        ? cameraHint.replace(
            /toward the subject/gi,
            'focused on each active speaker in turn without cropping speakers out of view',
          )
        : cameraHint.replace(
            /toward the subject/gi,
            'keeping every speaking character clearly framed without cropping speakers out of view',
          );
    if (effectiveSpeakingIds.size >= 3 && !/focused on each active speaker/i.test(cameraHint)) {
      cameraHint = 'steady cinematic framing focused on each active speaker in turn without cropping speakers out of view';
    }
  }

  const cameraAngle = resolveShotCameraAngle(project, shot);
  const angleCue =
    CAMERA_ANGLE_PRESETS[cameraAngle]?.promptEn ??
    CAMERA_ANGLE_PRESETS.three_quarter.promptEn;

  const shotVisualPrompt = opts?.visualPromptOverride?.trim() || shot.visualPromptEn;
  const visualAndRoles =
    opts?.h3Native && boundChars.length >= 2
      ? [shotVisualPrompt]
      : opts?.audioDriven && hasExplicitTurn
        ? [charHint, shotVisualPrompt]
        : [shotVisualPrompt, charHint];

  return [
    soloSpeakerDirective,
    isDonghuaOrAnime ? style.promptPrefixEn : 'Cinematic live-action Chinese drama footage',
    chineseCastInShot ? 'authentic Chinese cast' : '',
    angleCue,
    ...visualAndRoles,
    shot.extrasDescription ? `background non-speaking onlookers: ${shot.extrasDescription}` : '',
    emotionCue,
    cameraHint,
    'smooth continuous motion starting seamlessly from the first frame, steady hair color and face identity, natural off-camera acting continuity, realistic cloth and lighting physics, sharp details',
  ]
    .filter(Boolean)
    .join(', ');
}

export function compileCharacterSheetPrompt(
  project: DramaProject,
  character: CharacterAsset,
): CompiledPrompt {
  const style =
    VISUAL_STYLE_PRESETS[project.visualStyle] ?? VISUAL_STYLE_PRESETS.cinematic_realism;
  const chineseCast = shouldEnforceChineseCasting(project, character);
  const gender = inferCharacterGender(character);
  const ageGroup = inferCharacterAgeGroup(character);
  const anchors = formatCharacterAnchors(project, character);
  const roleWord = gender === 'female' ? 'female' : 'male';
  const ageDesc =
    ageGroup === 'child'
      ? `child ${gender === 'female' ? 'girl' : 'boy'}`
      : ageGroup === 'teen'
        ? `teenage ${gender === 'female' ? 'girl' : 'boy'}`
        : ageGroup === 'middle'
          ? `mature middle-aged ${gender === 'female' ? 'woman' : 'man'}`
          : ageGroup === 'elder'
            ? `elderly senior ${gender === 'female' ? 'woman' : 'man'}`
            : `${gender === 'female' ? 'woman actress' : 'man actor'}`;

  const portraitLead = chineseCast
    ? `Chinese TV drama casting portrait photo, 1 authentic Chinese ${ageDesc}, single ${roleWord} portrait, upper body with clear facial features, neutral dark studio backdrop, centered composition, consistent identity`
    : `character design reference portrait, 1 ${ageDesc}, single ${roleWord} portrait, upper body and clear facial features, neutral studio backdrop, centered composition, consistent identity`;

  const positive = (
    chineseCast
      ? [portraitLead, anchors, style.promptPrefixEn]
      : [style.promptPrefixEn, portraitLead, anchors]
  )
    .filter(Boolean)
    .join(', ');

  const extraCastNeg = chineseCast
    ? ', western face, caucasian, european, blonde hair, blue eyes'
    : '';
  const extraGenderNeg =
    gender === 'female'
      ? ", man, male, boy, beard, stubble, mustache, masculine face, adam's apple, necktie"
      : ', woman, female, girl, lipstick, feminine makeup, evening dress, skirt, pearl earrings';
  const extraAgeNeg = getAgeGroupNegatives(ageGroup);

  return {
    positive,
    negative: `${style.negativePromptEn}, multiple people, crowd, cropped head${extraCastNeg}${extraGenderNeg}${extraAgeNeg}`,
    aspectDimensions: { width: 768, height: 1024 },
  };
}

const GENERIC_LOCATION_PLACEHOLDER = 'cinematic interior environment, atmospheric lighting, high detail';

export function formatLocationDescription(location: LocationAsset): string {
  const customEn =
    location.visualPromptEn?.trim() &&
    location.visualPromptEn.trim().toLowerCase() !== GENERIC_LOCATION_PLACEHOLDER
      ? location.visualPromptEn.trim()
      : '';
  return [
    location.name?.trim(),
    location.timeOfDay?.trim(),
    location.atmosphere?.trim(),
    customEn,
  ]
    .filter(Boolean)
    .join(', ');
}

export function compileLocationPrompt(
  project: DramaProject,
  location: LocationAsset,
): CompiledPrompt {
  const style =
    VISUAL_STYLE_PRESETS[project.visualStyle] ?? VISUAL_STYLE_PRESETS.cinematic_realism;
  const locDesc = formatLocationDescription(location);
  const locContext = `${location.name} ${location.timeOfDay} ${location.atmosphere} ${location.visualPromptEn}`;
  const chineseProduction =
    isChineseDramaProject(project) && !EXPLICIT_NON_CHINESE_RE.test(locContext);

  const positive = [
    locDesc,
    style.promptPrefixEn,
    chineseProduction
      ? 'empty architectural environment concept art, no people, Chinese cinema production design'
      : 'empty architectural environment concept art, no people, cinematic production design',
  ]
    .filter(Boolean)
    .join(', ');

  return {
    positive,
    negative: `${style.negativePromptEn}, people, crowd, portrait`,
    aspectDimensions: getSafeComfyDimensions(project.aspectRatio),
  };
}

export function resolveShotCameraAngle(
  _project: DramaProject,
  shot: Pick<ShotItem, 'cameraAngle' | 'beat' | 'shotSize' | 'characterIds' | 'index'>,
): Exclude<CameraAngle, 'auto'> {
  const explicitAngle = normalizeCameraAngle(shot.cameraAngle);
  if (explicitAngle && explicitAngle !== 'auto') {
    return explicitAngle;
  }
  const characterIds = normalizeStringArray(shot.characterIds);
  const shotSize = normalizeShotSize(shot.shotSize);
  const beat = normalizeBeat(shot.beat);
  const charCount = characterIds.length;
  if (charCount >= 3) {
    return 'group_ensemble';
  }
  const hasMultipleChars = charCount >= 2;
  if (shotSize === 'WS' || shotSize === 'EWS') {
    if (hasMultipleChars) return 'two_shot';
    return shot.index % 2 === 0 ? 'high_angle' : 'back_view';
  }
  if (beat === 'cliffhanger') {
    return shot.index % 2 === 0 ? 'back_view' : 'side_profile';
  }
  if (beat === 'hook') {
    if (hasMultipleChars) return 'two_shot';
    return shotSize === 'ECU' ? 'three_quarter' : 'low_angle';
  }
  if (beat === 'twist' || beat === 'climax') {
    const climaxCycle: Exclude<CameraAngle, 'auto'>[] = [
      'low_angle',
      'dutch_angle',
      'over_shoulder',
      'three_quarter',
    ];
    return climaxCycle[(Math.max(1, shot.index) - 1) % climaxCycle.length];
  }
  if (hasMultipleChars) {
    return shot.index % 2 === 0 ? 'over_shoulder' : 'two_shot';
  }
  const normalCycle: Exclude<CameraAngle, 'auto'>[] = [
    'three_quarter',
    'over_shoulder',
    'side_profile',
    'high_angle',
    'low_angle',
  ];
  return normalCycle[(Math.max(1, shot.index) - 1) % normalCycle.length];
}

export function compileShotPrompt(
  project: DramaProject,
  shot: ShotItem,
  prevShot?: ShotItem,
): CompiledPrompt {
  const style =
    VISUAL_STYLE_PRESETS[project.visualStyle] ?? VISUAL_STYLE_PRESETS.cinematic_realism;
  const shotSize =
    SHOT_SIZE_PRESETS[normalizeShotSize(shot.shotSize)] ?? SHOT_SIZE_PRESETS.MS;
  const cameraMove =
    CAMERA_MOVE_PRESETS[normalizeCameraMove(shot.cameraMove)] ?? CAMERA_MOVE_PRESETS.push_in;
  const angle = resolveShotCameraAngle(project, shot);
  const anglePreset = CAMERA_ANGLE_PRESETS[angle] ?? CAMERA_ANGLE_PRESETS.three_quarter;

  const characterIds = normalizeStringArray(shot.characterIds);
  const boundChars = project.characters.filter((c) => characterIds.includes(c.id));
  const speakingIds = new Set(getShotDialogueLines(shot).map((l) => l.speakerId));
  const charAnchors = boundChars
    .map((c) => {
      const roleSuffix =
        boundChars.length >= 2 && !speakingIds.has(c.id)
          ? ', silent onlooker reacting naturally in background/side of frame'
          : '';
      return `[${c.name}: ${formatCharacterAnchors(project, c)}${roleSuffix}]`;
    })
    .join(', ');

  const chineseCastInShot =
    isChineseDramaProject(project) &&
    (boundChars.length === 0 || boundChars.some((c) => shouldEnforceChineseCasting(project, c)));

  const boundLoc = project.locations.find((l) => l.id === shot.locationId);
  const locDesc = boundLoc ? formatLocationDescription(boundLoc) : '';
  const locPart = locDesc ? `setting: ${locDesc}` : '';
  const continuityCue =
    prevShot && prevShot.locationId && prevShot.locationId === shot.locationId
      ? 'continuing seamlessly in the exact same lighting, color temperature, and spatial environment as the previous shot'
      : '';
  const extrasCue = shot.extrasDescription?.trim()
    ? `background non-speaking extras: ${shot.extrasDescription.trim()}`
    : '';

  const poseRetargetLead =
    angle === 'front_eye_contact'
      ? anglePreset.promptEn
      : `candid cinematic movie scene still, preserve character identity and outfit from reference while completely changing pose, head turn and camera angle, ${anglePreset.promptEn}, natural candid gaze looking off-camera toward scene partner or action (never looking into lens)`;

  const positive = [
    poseRetargetLead,
    style.promptPrefixEn,
    shotSize.promptEn,
    chineseCastInShot ? 'Chinese cinema film still, authentic Chinese cast' : '',
    shot.visualPromptEn,
    charAnchors,
    extrasCue,
    locPart,
    continuityCue,
    cameraMove.videoPromptEn,
  ]
    .filter(Boolean)
    .join(', ');

  const extraNeg = chineseCastInShot
    ? ', western face, caucasian, european, blonde hair, blue eyes'
    : '';
  const antiMugshotNeg =
    angle === 'front_eye_contact'
      ? ''
      : ', looking at camera, direct eye contact with viewer, front-facing mugshot, passport photo, centered symmetrical ID portrait, staring straight into camera lens, stiff studio portrait pose';
  const negative = [style.negativePromptEn, shot.negativePromptEn]
    .filter(Boolean)
    .join(', ')
    .concat(extraNeg, antiMugshotNeg);

  return {
    positive,
    negative,
    aspectDimensions: getSafeComfyDimensions(project.aspectRatio),
  };
}
