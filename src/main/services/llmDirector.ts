import crypto from 'node:crypto';
import {
  extractEmotionAndCleanDialogue,
  getShotDialogueLines,
  repairCollapsedSpeakersAcrossShots,
  resolveVerifiedShotSpeaker,
  splitMultiSpeakerDialogue,
  syncShotDialogueFields,
} from '../../shared/dialogueSanitizer';
import {
  CHARACTER_AGE_GROUPS,
  GENRE_TEMPLATES,
  VISUAL_STYLE_PRESETS,
  buildDefaultVoicePreviewLine,
  inferCharacterAgeGroup,
  inferCharacterGender,
  resolveCharacterLockedVoice,
} from '../../shared/presets';
import {
  buildDramaStyleProfile,
  type PipelineStyleSource,
} from '../../shared/dramaStyleProfile';
import type {
  BeatTag,
  CameraAngle,
  CameraMove,
  CharacterAgeGroup,
  CharacterAsset,
  CharacterGender,
  DialogueEmotion,
  DramaProject,
  EngineSettings,
  EpisodePlanItem,
  GenerateBlueprintInput,
  GenerateCharacterInput,
  LocationAsset,
  ShotDialogueLine,
  ShotItem,
  ShotSize,
  TransitionType,
} from '../../shared/types';
import type { VramCoordinator } from './vramCoordinator';

const VALID_BEATS: BeatTag[] = [
  'hook',
  'setup',
  'escalation',
  'twist',
  'climax',
  'cliffhanger',
];
const VALID_SHOT_SIZES: ShotSize[] = ['ECU', 'CU', 'MCU', 'MS', 'WS', 'EWS'];
const VALID_CAMERA_MOVES: CameraMove[] = [
  'static',
  'push_in',
  'pull_out',
  'pan_left',
  'pan_right',
  'whip_zoom',
  'handheld',
];
const VALID_CAMERA_ANGLES: CameraAngle[] = [
  'auto',
  'three_quarter',
  'over_shoulder',
  'side_profile',
  'low_angle',
  'high_angle',
  'back_view',
  'two_shot',
  'group_ensemble',
  'dutch_angle',
  'front_eye_contact',
];
const VALID_TRANSITIONS: TransitionType[] = ['cut', 'dissolve', 'fade_black', 'flash_white'];
const VALID_EMOTIONS: DialogueEmotion[] = [
  'neutral',
  'angry',
  'sad',
  'shocked',
  'tender',
  'sarcastic',
  'whisper',
];

export function extractJsonObject(text: string): unknown {
  const stripped = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  try {
    return JSON.parse(stripped);
  } catch {
    // Strip markdown fences if model ignored instructions
  }

  const fenceMatch = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    return JSON.parse(fenceMatch[1].trim());
  }

  const firstBrace = stripped.indexOf('{');
  const lastBrace = stripped.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return JSON.parse(stripped.slice(firstBrace, lastBrace + 1));
  }

  throw new Error('模型返回内容无法解析为合法 JSON');
}

const BLUEPRINT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scriptSummary', 'characters', 'locations', 'shots'],
  properties: {
    scriptSummary: { type: 'string' },
    characters: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['id', 'name', 'role', 'bio', 'ageAndBuild', 'faceAndHair', 'outfit', 'signatureItem'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          role: { type: 'string', enum: ['protagonist', 'antagonist', 'supporting', 'narrator'] },
          gender: { type: 'string', enum: ['female', 'male'] },
          ageGroup: { type: 'string', enum: ['child', 'teen', 'young', 'middle', 'elder'] },
          bio: { type: 'string' },
          ageAndBuild: { type: 'string' },
          faceAndHair: { type: 'string' },
          outfit: { type: 'string' },
          signatureItem: { type: 'string' },
          defaultEmotion: { type: 'string', enum: [...VALID_EMOTIONS] },
        },
      },
    },
    locations: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['id', 'name', 'timeOfDay', 'atmosphere', 'visualPromptEn'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          timeOfDay: { type: 'string' },
          atmosphere: { type: 'string' },
          visualPromptEn: { type: 'string' },
        },
      },
    },
    shots: {
      type: 'array',
      minItems: 3,
      items: {
        type: 'object',
        required: [
          'beat',
          'title',
          'durationSec',
          'shotSize',
          'cameraMove',
          'cameraAngle',
          'transitionIn',
          'characterIds',
          'locationId',
          'visualDescriptionZh',
          'visualPromptEn',
          'dialogueLines',
        ],
        properties: {
          beat: { type: 'string', enum: [...VALID_BEATS] },
          title: { type: 'string' },
          durationSec: { type: 'number' },
          shotSize: { type: 'string', enum: [...VALID_SHOT_SIZES] },
          cameraMove: { type: 'string', enum: [...VALID_CAMERA_MOVES] },
          cameraAngle: {
            type: 'string',
            enum: [
              'three_quarter',
              'over_shoulder',
              'side_profile',
              'low_angle',
              'high_angle',
              'back_view',
              'two_shot',
              'group_ensemble',
              'dutch_angle',
              'auto',
            ],
          },
          transitionIn: { type: 'string', enum: [...VALID_TRANSITIONS] },
          characterIds: { type: 'array', items: { type: 'string' } },
          locationId: { type: 'string' },
          extrasDescription: { type: 'string' },
          visualDescriptionZh: { type: 'string' },
          visualPromptEn: { type: 'string' },
          dialogueLines: {
            type: 'array',
            minItems: 1,
            maxItems: 3,
            items: {
              type: 'object',
              required: ['speakerId', 'speakerName', 'text'],
              properties: {
                speakerId: { type: 'string' },
                speakerName: { type: 'string' },
                text: { type: 'string' },
                emotion: { type: 'string', enum: [...VALID_EMOTIONS] },
              },
            },
          },
          speakerId: { type: 'string' },
          speakerName: { type: 'string' },
          dialogueText: { type: 'string' },
          dialogueEmotion: { type: 'string', enum: [...VALID_EMOTIONS] },
        },
      },
    },
  },
};

const WRITER_SCRIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scriptSummary', 'characters', 'locations', 'shots'],
  properties: {
    scriptSummary: { type: 'string' },
    characters: {
      type: 'array',
      minItems: 3,
      items: {
        type: 'object',
        required: ['id', 'name', 'role', 'gender', 'ageGroup', 'bio', 'appearanceZh'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          role: { type: 'string', enum: ['protagonist', 'antagonist', 'supporting', 'narrator'] },
          gender: { type: 'string', enum: ['female', 'male'] },
          ageGroup: { type: 'string', enum: ['child', 'teen', 'young', 'middle', 'elder'] },
          bio: { type: 'string' },
          appearanceZh: { type: 'string' },
          defaultEmotion: { type: 'string', enum: [...VALID_EMOTIONS] },
        },
      },
    },
    locations: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['id', 'name', 'timeOfDay', 'atmosphere', 'sceneDetailsZh'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          timeOfDay: { type: 'string' },
          atmosphere: { type: 'string' },
          sceneDetailsZh: { type: 'string' },
        },
      },
    },
    shots: {
      type: 'array',
      minItems: 4,
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'beat',
          'title',
          'durationSec',
          'shotSize',
          'cameraMove',
          'cameraAngle',
          'transitionIn',
          'characterIds',
          'locationId',
          'extrasDescription',
          'visualDescriptionZh',
          'dialogueLines',
        ],
        properties: {
          beat: { type: 'string', enum: [...VALID_BEATS] },
          title: { type: 'string' },
          durationSec: { type: 'number' },
          shotSize: { type: 'string', enum: [...VALID_SHOT_SIZES] },
          cameraMove: { type: 'string', enum: [...VALID_CAMERA_MOVES] },
          cameraAngle: {
            type: 'string',
            enum: [
              'three_quarter',
              'over_shoulder',
              'side_profile',
              'low_angle',
              'high_angle',
              'back_view',
              'two_shot',
              'group_ensemble',
              'dutch_angle',
              'auto',
            ],
          },
          transitionIn: { type: 'string', enum: [...VALID_TRANSITIONS] },
          characterIds: { type: 'array', items: { type: 'string' } },
          locationId: { type: 'string' },
          extrasDescription: { type: 'string' },
          visualDescriptionZh: { type: 'string' },
          dialogueLines: {
            type: 'array',
            minItems: 1,
            maxItems: 3,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['speakerId', 'speakerName', 'text', 'emotion'],
              properties: {
                speakerId: { type: 'string' },
                speakerName: { type: 'string', minLength: 1 },
                text: { type: 'string', minLength: 2 },
                emotion: { type: 'string', enum: [...VALID_EMOTIONS] },
              },
            },
          },
        },
      },
    },
  },
};

const VISUAL_DIRECTOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['characterVisuals', 'locationVisuals', 'shotVisuals'],
  properties: {
    characterVisuals: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'ageAndBuild', 'faceAndHair', 'outfit', 'signatureItem'],
        properties: {
          id: { type: 'string' },
          ageAndBuild: { type: 'string' },
          faceAndHair: { type: 'string' },
          outfit: { type: 'string' },
          signatureItem: { type: 'string' },
        },
      },
    },
    locationVisuals: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'visualPromptEn'],
        properties: {
          id: { type: 'string' },
          visualPromptEn: { type: 'string' },
        },
      },
    },
    shotVisuals: {
      type: 'array',
      items: {
        type: 'object',
        required: ['index', 'visualPromptEn'],
        properties: {
          index: { type: 'number' },
          visualPromptEn: { type: 'string' },
        },
      },
    },
  },
};

const VISUAL_SHOTS_ONLY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['shotVisuals'],
  properties: {
    shotVisuals: {
      type: 'array',
      items: {
        type: 'object',
        required: ['index', 'visualPromptEn'],
        properties: {
          index: { type: 'number' },
          visualPromptEn: { type: 'string' },
        },
      },
    },
  },
};

function buildLockedWriterShotsSchema(
  characters: CharacterAsset[],
  locations: LocationAsset[],
  opts?: {
    minShots?: number;
    maxShots?: number;
    minDialoguePerShot?: number;
    includeScriptSummary?: boolean;
  },
): Record<string, unknown> {
  const charIds = characters.map((c) => c.id).filter(Boolean);
  const locIds = locations.map((l) => l.id).filter(Boolean);
  const speakerIds = charIds.length > 0 ? [...charIds, 'narrator'] : [];
  const baseProps = WRITER_SCRIPT_SCHEMA.properties.shots.items.properties;

  const shotsSchema = {
    type: 'array',
    minItems: opts?.minShots ?? 4,
    maxItems: opts?.maxShots ?? 8,
    items: {
      type: 'object',
      additionalProperties: false,
      required: [...WRITER_SCRIPT_SCHEMA.properties.shots.items.required],
      properties: {
        ...baseProps,
        characterIds: {
          type: 'array',
          minItems: charIds.length > 0 ? 1 : 0,
          maxItems: 4,
          items: charIds.length > 0 ? { type: 'string', enum: charIds } : { type: 'string' },
        },
        locationId: locIds.length > 0 ? { type: 'string', enum: locIds } : { type: 'string' },
        dialogueLines: {
          type: 'array',
          minItems: opts?.minDialoguePerShot ?? 1,
          maxItems: 3,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['speakerId', 'speakerName', 'text', 'emotion'],
            properties: {
              speakerId:
                speakerIds.length > 0 ? { type: 'string', enum: speakerIds } : { type: 'string' },
              speakerName: { type: 'string', minLength: 1 },
              text: { type: 'string', minLength: 2 },
              emotion: { type: 'string', enum: [...VALID_EMOTIONS] },
            },
          },
        },
      },
    },
  };

  if (opts?.includeScriptSummary) {
    return {
      type: 'object',
      additionalProperties: false,
      required: ['scriptSummary', 'shots'],
      properties: {
        scriptSummary: { type: 'string', minLength: 8 },
        shots: shotsSchema,
      },
    };
  }

  return {
    type: 'object',
    additionalProperties: false,
    required: ['shots'],
    properties: {
      shots: shotsSchema,
    },
  };
}

function resolveLlmEndpoint(settings: EngineSettings, vram: VramCoordinator): {
  baseUrl: string;
  model: string;
  apiKey: string;
} {
  if (settings.llm.mode === 'managed_llama_cpp') {
    return {
      baseUrl: vram.getManagedLlamaBaseUrl(),
      model: 'local-gguf',
      apiKey: '',
    };
  }
  return {
    baseUrl: settings.llm.externalBaseUrl.replace(/\/$/, ''),
    model: settings.llm.externalModel || 'local-model',
    apiKey: settings.llm.externalApiKey || '',
  };
}

async function callStructuredChat(
  settings: EngineSettings,
  vram: VramCoordinator,
  systemPrompt: string,
  userPrompt: string,
  schema: Record<string, unknown>,
  abortSignal?: AbortSignal,
  options?: {
    temperature?: number;
    topP?: number;
    presencePenalty?: number;
    frequencyPenalty?: number;
    repeatPenalty?: number;
    maxTokens?: number;
  },
): Promise<unknown> {
  await vram.acquireForLlm(settings);
  const { baseUrl, model, apiKey } = resolveLlmEndpoint(settings, vram);
  const endpoint = `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const baseBody: Record<string, unknown> = {
    model,
    temperature: options?.temperature ?? 0.65,
    chat_template_kwargs: { enable_thinking: false },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };
  if (typeof options?.topP === 'number') baseBody.top_p = options.topP;
  if (typeof options?.presencePenalty === 'number') {
    baseBody.presence_penalty = options.presencePenalty;
  }
  if (typeof options?.frequencyPenalty === 'number') {
    baseBody.frequency_penalty = options.frequencyPenalty;
  }
  if (typeof options?.repeatPenalty === 'number') {
    baseBody.repeat_penalty = options.repeatPenalty;
  }
  if (typeof options?.maxTokens === 'number') {
    baseBody.max_tokens = options.maxTokens;
  }

  // Try native llama.cpp / OpenAI json_schema grammar first, fallback to json_object
  let res = await fetch(endpoint, {
    method: 'POST',
    headers,
    signal: abortSignal ?? AbortSignal.timeout(110000),
    body: JSON.stringify({
      ...baseBody,
      response_format: { type: 'json_object', schema },
    }),
  });

  if (res.status === 400 || res.status === 422) {
    res = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: abortSignal ?? AbortSignal.timeout(110000),
      body: JSON.stringify({
        ...baseBody,
        response_format: { type: 'json_object' },
      }),
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`LLM 服务返回错误 (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('LLM 未返回有效文本内容');
  }
  return extractJsonObject(content);
}

function clampEnum<T extends string>(val: unknown, list: readonly T[], fallback: T): T {
  return typeof val === 'string' && (list as readonly string[]).includes(val)
    ? (val as T)
    : fallback;
}

function inferQwenSpeakerId(role: CharacterAsset['role'], contextText: string, idx: number): string {
  const isFemale =
    /woman|girl|female|lady|heiress|wife|sister|mother|actress|女|姐|妹|妻|妈|千金|小姐|公主|夫人|姑娘|少女/i.test(
      contextText,
    );
  if (isFemale) {
    return role === 'protagonist' || role === 'antagonist' || idx % 2 === 0
      ? 'cn_queen_female'
      : 'cn_sweet_female';
  }
  if (role === 'narrator') return 'cn_narrator_epic';
  if (role === 'antagonist') return 'cn_rival_cold';
  if (role === 'protagonist') {
    const isYoungHero = /\b(?:1\d|2[0-3])-year-old|young|boy\b|少年|青年|剑|侠/i.test(contextText);
    return isYoungHero ? 'cn_hero_young' : 'cn_boss_deep';
  }
  return idx % 2 === 0 ? 'cn_warm_male' : 'cn_hero_young';
}

function cleanDialogueText(raw: unknown): string {
  return extractEmotionAndCleanDialogue(raw, 'neutral').text;
}

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;
const EXPLICIT_ETHNICITY_RE =
  /\b(chinese|east asian|japanese|korean|caucasian|western|european|american|british|french|german|russian|african|afro|black (?:man|woman|person|male|female|people)|indian|middle eastern|arab|latino|hispanic|foreigner|white (?:man|woman|person|male|female|people))\b|欧美|白人|老外|外国人|黑人|非裔|拉丁|中东|日本|韩国|混血/i;
const FEMALE_CAST_CUE_RE =
  /\b(woman|female|girl|lady|heiress|wife|sister|mother|actress|queen|princess)\b|女|姐|妹|妻|妈|千金|小姐|公主|夫人|姑娘|少女/i;

function ensureChineseAgeAndBuild(
  ageAndBuild: string,
  name: string,
  bio: string,
  faceAndHair: string,
): string {
  const trimmed = ageAndBuild.trim() || '26-year-old Chinese adult, balanced frame';
  const charContext = `${name} ${bio}`;
  if (!CJK_CHAR_RE.test(charContext)) return trimmed;

  const fullContext = `${trimmed} ${faceAndHair} ${charContext}`;
  if (/\bEast Asian\b/i.test(trimmed) && !EXPLICIT_ETHNICITY_RE.test(faceAndHair + charContext)) {
    return trimmed.replace(/\bEast Asian\b/gi, 'Chinese');
  }
  if (EXPLICIT_ETHNICITY_RE.test(fullContext)) {
    return trimmed;
  }

  if (/(\b\d+-year-old\s+)(?:(?:young|athletic|tall|slender|petite|handsome|beautiful|graceful|calm|muscular|mature)\s+)*(woman|man|girl|boy|person|adult)\b/i.test(trimmed)) {
    return trimmed.replace(
      /(\b\d+-year-old\s+)(?:((?:young|athletic|tall|slender|petite|handsome|beautiful|graceful|calm|muscular|mature)\s+)*)(woman|man|girl|boy|person|adult)\b/i,
      (_m, agePrefix: string, adj: string | undefined, noun: string) =>
        `${agePrefix}${adj ?? ''}Chinese ${noun}`,
    );
  }

  const genderLabel = FEMALE_CAST_CUE_RE.test(`${trimmed} ${charContext}`)
    ? 'Chinese woman'
    : 'Chinese man';
  return `${genderLabel}, ${trimmed}`;
}

function textBigramDice(a: string, b: string): number {
  const norm = (str: string) =>
    str
      .replace(/[\s，。！？、；：“”‘’（）()《》【】\[\],.!?;:'"\-—…]/g, '')
      .toLowerCase();
  const s1 = norm(a);
  const s2 = norm(b);
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return 0;

  const bigrams1 = new Set<string>();
  for (let i = 0; i < s1.length - 1; i++) {
    bigrams1.add(s1.slice(i, i + 2));
  }
  const bigrams2 = new Set<string>();
  for (let i = 0; i < s2.length - 1; i++) {
    bigrams2.add(s2.slice(i, i + 2));
  }

  let intersection = 0;
  for (const bg of bigrams1) {
    if (bigrams2.has(bg)) intersection++;
  }
  return (2 * intersection) / (bigrams1.size + bigrams2.size);
}

export interface StoryboardQualityReport {
  ok: boolean;
  reasons: string[];
  speakingShotCount: number;
  totalLines: number;
  uniqueSpeakers: number;
  avgLineLen: number;
}

export function evaluateStoryboardQuality(
  shots: ShotItem[],
  characters: CharacterAsset[],
  opts?: { minShots?: number },
): StoryboardQualityReport {
  const minShots = opts?.minShots ?? 4;
  const reasons: string[] = [];

  if (shots.length < minShots) {
    reasons.push(`去重后有效分镜仅 ${shots.length} 镜（至少需要 ${minShots} 镜且每镜剧情不能重复）`);
  }

  const allLines = shots.flatMap((s) => getShotDialogueLines(s));
  const speakingShotCount = shots.filter((s) => getShotDialogueLines(s).length > 0).length;
  const totalLines = allLines.length;
  const avgLineLen =
    totalLines > 0
      ? allLines.reduce((sum, l) => sum + l.text.trim().length, 0) / totalLines
      : 0;

  const nonNarrators = characters.filter((c) => c.role !== 'narrator');
  const nonNarratorIds = new Set(nonNarrators.map((c) => c.id));
  const uniqueSpeakers =
    nonNarrators.length >= 2
      ? new Set(allLines.map((l) => l.speakerId).filter((id) => nonNarratorIds.has(id))).size
      : new Set(allLines.map((l) => l.speakerId).filter(Boolean)).size;

  const minSpeakingShots = shots.length > 0 ? Math.max(3, Math.ceil(shots.length * 0.7)) : 3;
  if (speakingShotCount < minSpeakingShots) {
    reasons.push(`有台词的分镜仅 ${speakingShotCount}/${shots.length} 镜，存在过多空台词镜头`);
  }
  const minTotalLines = Math.max(4, shots.length);
  if (totalLines < minTotalLines) {
    reasons.push(`全集有效台词仅 ${totalLines} 句（至少需要 ${minTotalLines} 句）`);
  }
  if (totalLines > 0 && avgLineLen < 4) {
    reasons.push(`平均对白长度过短（仅 ${avgLineLen.toFixed(1)} 字），缺少实质冲突台词`);
  }
  if (nonNarrators.length >= 2 && uniqueSpeakers < 2) {
    reasons.push(`仅 ${uniqueSpeakers} 位角色开口说话，必须让至少 2 位已锁定角色轮流对白交锋`);
  }
  if (shots.length >= 5 && new Set(shots.map((s) => s.beat)).size < 3) {
    reasons.push('剧情节拍过于单一，缺少起承转合递进');
  }

  return {
    ok: reasons.length === 0,
    reasons,
    speakingShotCount,
    totalLines,
    uniqueSpeakers,
    avgLineLen,
  };
}

function scoreStoryboardCandidate(q: StoryboardQualityReport, shotCount: number): number {
  return q.speakingShotCount * 10 + q.uniqueSpeakers * 5 + shotCount;
}

export function sanitizeBlueprintResult(raw: Record<string, unknown>): {
  scriptSummary: string;
  characters: CharacterAsset[];
  locations: LocationAsset[];
  shots: ShotItem[];
} {
  const rawChars = Array.isArray(raw.characters) ? raw.characters : [];
  const rawLocs = Array.isArray(raw.locations) ? raw.locations : [];
  const rawShots = Array.isArray(raw.shots) ? raw.shots : [];

  const characters: CharacterAsset[] = rawChars.map((item, idx) => {
    const c = item as Record<string, unknown>;
    const name = String(c.name || `角色${idx + 1}`);
    const role = clampEnum(
      c.role,
      ['protagonist', 'antagonist', 'supporting', 'narrator'] as const,
      idx === 0 ? 'protagonist' : 'supporting',
    );
    const bio = String(c.bio || '核心角色');
    const faceAndHair = String(c.faceAndHair || 'black hair, dark eyes, expressive features');
    const ageAndBuild = ensureChineseAgeAndBuild(
      String(c.ageAndBuild || '26-year-old Chinese adult, balanced frame'),
      name,
      bio,
      faceAndHair,
    );
    const outfit = String(c.outfit || 'modern tailored coat');
    const signatureItem = String(c.signatureItem || 'subtle metallic ring');
    const ageGroup = inferCharacterAgeGroup({
      ageGroup: clampEnum(
        c.ageGroup,
        ['child', 'teen', 'young', 'middle', 'elder'] as const,
        'young' as CharacterAgeGroup,
      ),
      name,
      bio,
      visualAnchors: {
        ageAndBuild: String(c.ageAndBuild || ''),
        faceAndHair,
        outfit: String(c.outfit || ''),
        signatureItem: String(c.signatureItem || ''),
        compiledPromptEn: '',
      },
    });
    const explicitGender =
      c.gender === 'female' || c.gender === 'male' ? (c.gender as CharacterGender) : undefined;
    const draftChar: CharacterAsset = {
      id: String(c.id || `char_${idx + 1}`),
      name,
      role,
      gender: explicitGender,
      ageGroup,
      bio,
      visualAnchors: {
        ageAndBuild,
        faceAndHair,
        outfit,
        signatureItem,
        compiledPromptEn: `${ageAndBuild}, ${faceAndHair}, wearing ${outfit}, ${signatureItem}`,
      },
      voice: {
        speakerId: inferQwenSpeakerId(
          role,
          `${explicitGender ?? ''} ${ageAndBuild} ${bio} ${name}`,
          idx,
        ),
        rate: 1.0,
        defaultEmotion: clampEnum(c.defaultEmotion, VALID_EMOTIONS, 'neutral'),
      },
      seed: 100000 + Math.floor(Math.random() * 890000),
      locked: true,
    };
    const lockedVoice = resolveCharacterLockedVoice(draftChar);
    const syncedChar: CharacterAsset = {
      ...draftChar,
      gender: lockedVoice.gender,
      ageGroup: lockedVoice.ageGroup,
      voice: {
        ...draftChar.voice,
        speakerId: lockedVoice.speakerId,
      },
    };
    syncedChar.voice.previewText =
      cleanDialogueText(c.previewText) || buildDefaultVoicePreviewLine(syncedChar);
    return syncedChar;
  });

  const locations: LocationAsset[] = rawLocs.map((item, idx) => {
    const l = item as Record<string, unknown>;
    return {
      id: String(l.id || `loc_${idx + 1}`),
      name: String(l.name || `主场景${idx + 1}`),
      timeOfDay: String(l.timeOfDay || '夜晚'),
      atmosphere: String(l.atmosphere || '电影感强烈光影'),
      visualPromptEn: String(l.visualPromptEn || 'cinematic interior scene, dramatic lighting'),
      locked: true,
    };
  });

  const shots: ShotItem[] = [];
  rawShots.forEach((item, rawIdx) => {
    const s = item as Record<string, unknown>;
    const beat = clampEnum(
      s.beat,
      VALID_BEATS,
      rawIdx === 0 ? 'hook' : rawIdx === rawShots.length - 1 ? 'cliffhanger' : 'escalation',
    );
    const title = String(s.title || `第 ${rawIdx + 1} 镜`);
    const visualDescriptionZh = String(s.visualDescriptionZh || title || '电影画面');
    const visualPromptEn = String(s.visualPromptEn || 'cinematic film frame, dramatic emotion');
    const baseCharacterIds = Array.isArray(s.characterIds)
      ? Array.from(
          new Set(
            s.characterIds
              .map(String)
              .filter((id) => characters.some((c) => c.id === id)),
          ),
        ).slice(0, 4)
      : characters[0]
        ? [characters[0].id]
        : [];
    const locationId =
      typeof s.locationId === 'string' && locations.some((l) => l.id === s.locationId)
        ? s.locationId
        : locations[0]?.id;
    const rawDuration = Number(s.durationSec);
    const maxShotDur = beat === 'hook' ? 6.5 : 12.0;
    const clampedDur = Number.isFinite(rawDuration)
      ? Number(Math.min(maxShotDur, Math.max(3.2, rawDuration)).toFixed(1))
      : beat === 'hook'
        ? 4.8
        : 5.5;
    const baseAngle = clampEnum(s.cameraAngle, VALID_CAMERA_ANGLES, 'auto');
    const baseEmotion = clampEnum(s.dialogueEmotion, VALID_EMOTIONS, 'neutral');
    const speakerIdRaw = s.speakerId ? String(s.speakerId).trim() : '';
    const speakerNameRaw = s.speakerName ? String(s.speakerName).trim() : '';

    // Support native multi-turn dialogueLines (1-3 turns inside 1 shot) or legacy dialogueText
    const rawLines = Array.isArray(s.dialogueLines)
      ? (s.dialogueLines as Array<Record<string, unknown>>)
      : [];
    const verifiedLines: ShotDialogueLine[] = [];

    if (rawLines.length > 0) {
      rawLines.slice(0, 3).forEach((lineObj, lineIdx) => {
        const lineEmo = clampEnum(lineObj.emotion, VALID_EMOTIONS, baseEmotion);
        const cleaned = extractEmotionAndCleanDialogue(lineObj.text, lineEmo);
        if (!cleaned.text) return;
        const rawLineSpeakerId = lineObj.speakerId ? String(lineObj.speakerId).trim() : '';
        const rawLineSpeakerName = lineObj.speakerName ? String(lineObj.speakerName).trim() : '';
        const speakerRes = resolveVerifiedShotSpeaker({
          rawSpeakerId: rawLineSpeakerId,
          rawSpeakerName: rawLineSpeakerName,
          explicitPrefixSpeaker: cleaned.explicitSpeakerName,
          cleanedText: cleaned.text,
          title,
          visualDescriptionZh,
          shotCharacterIds: baseCharacterIds,
          characters,
        });
        verifiedLines.push({
          id: `dl_${rawIdx + 1}_${lineIdx + 1}`,
          speakerId: speakerRes.isNarrator ? 'narrator' : speakerRes.speakerId,
          speakerName: speakerRes.isNarrator ? '旁白' : speakerRes.speakerName,
          text: cleaned.text,
          emotion: cleaned.emotion,
        });
      });
    } else {
      const turns = splitMultiSpeakerDialogue(s.dialogueText, characters);
      const turnList =
        turns.length > 0
          ? turns.slice(0, 3)
          : [{ rawLine: typeof s.dialogueText === 'string' ? s.dialogueText : '' }];
      turnList.forEach((turn, lineIdx) => {
        const cleaned = extractEmotionAndCleanDialogue(turn.rawLine, baseEmotion);
        if (!cleaned.text) return;
        const speakerRes = resolveVerifiedShotSpeaker({
          rawSpeakerId: turn.speakerName ? undefined : speakerIdRaw,
          rawSpeakerName: turn.speakerName ?? speakerNameRaw,
          explicitPrefixSpeaker: cleaned.explicitSpeakerName,
          cleanedText: cleaned.text,
          title,
          visualDescriptionZh,
          shotCharacterIds: baseCharacterIds,
          characters,
        });
        verifiedLines.push({
          id: `dl_${rawIdx + 1}_${lineIdx + 1}`,
          speakerId: speakerRes.isNarrator ? 'narrator' : speakerRes.speakerId,
          speakerName: speakerRes.isNarrator ? '旁白' : speakerRes.speakerName,
          text: cleaned.text,
          emotion: cleaned.emotion,
        });
      });
    }

    const speakingCharIds = verifiedLines
      .map((l) => l.speakerId)
      .filter((id) => id !== 'narrator' && characters.some((c) => c.id === id));
    const shotCharacterIds = Array.from(
      new Set([...speakingCharIds, ...baseCharacterIds]),
    ).slice(0, 4);

    // Ensure duration comfortably accommodates multi-turn dialogue without rushing
    const estSpeechDur =
      verifiedLines.reduce((acc, l) => acc + Math.max(1.8, l.text.length / 4.2), 0) +
      Math.max(0, verifiedLines.length - 1) * 0.28 +
      0.55;
    const finalDur = Number(
      Math.min(12.0, Math.max(clampedDur, Math.min(11.5, estSpeechDur))).toFixed(1),
    );
    const extrasDescription =
      typeof s.extrasDescription === 'string' && s.extrasDescription.trim()
        ? s.extrasDescription.trim()
        : undefined;

    const shotIdx = shots.length + 1;
    const baseDraftShot: ShotItem = {
      id: `shot_${String(shotIdx).padStart(2, '0')}_${crypto.randomBytes(2).toString('hex')}`,
      index: shotIdx,
      beat,
      title,
      durationSec: finalDur,
      shotSize: clampEnum(s.shotSize, VALID_SHOT_SIZES, 'MCU'),
      cameraMove: clampEnum(s.cameraMove, VALID_CAMERA_MOVES, 'push_in'),
      cameraAngle: baseAngle,
      transitionIn: clampEnum(s.transitionIn, VALID_TRANSITIONS, 'cut'),
      characterIds: shotCharacterIds,
      locationId,
      extrasDescription,
      visualDescriptionZh,
      visualPromptEn,
      negativePromptEn: 'deformed face, extra fingers, watermark, text, blurry',
      dialogueLines: verifiedLines,
      takes: [],
      status: 'draft',
    };
    shots.push(syncShotDialogueFields(baseDraftShot, verifiedLines));
  });

  // Prune exact & near-duplicate cyclic loop shots emitted by small local models
  const dedupedShots: ShotItem[] = [];
  for (const s of shots) {
    const lineSig = getShotDialogueLines(s)
      .map((l) => l.text.trim())
      .join('/');
    const desc = s.visualDescriptionZh.trim();
    const key = `${s.title.trim()}|${lineSig || desc}`;
    const isDuplicate =
      dedupedShots.length >= 1 &&
      dedupedShots.some((prev) => {
        const prevLineSig = getShotDialogueLines(prev)
          .map((l) => l.text.trim())
          .join('/');
        const prevDesc = prev.visualDescriptionZh.trim();
        const prevKey = `${prev.title.trim()}|${prevLineSig || prevDesc}`;
        if (key === prevKey) return true;
        if (lineSig === prevLineSig && textBigramDice(desc, prevDesc) >= 0.68) return true;
        if (
          lineSig.length >= 6 &&
          prevLineSig.length >= 6 &&
          textBigramDice(lineSig, prevLineSig) >= 0.8
        ) {
          return true;
        }
        return false;
      });
    if (isDuplicate) {
      continue;
    }
    dedupedShots.push({ ...s, index: dedupedShots.length + 1 });
  }

  const repaired = repairCollapsedSpeakersAcrossShots(dedupedShots, characters);

  return {
    scriptSummary: String(raw.scriptSummary || '商业短剧剧本已生成'),
    characters,
    locations,
    shots: repaired.shots,
  };
}

export async function testLlmConnection(
  settings: EngineSettings,
  vram: VramCoordinator,
): Promise<{ ok: boolean; message: string; latencyMs?: number }> {
  if (settings.llm.mode === 'offline_template') {
    return {
      ok: true,
      message: '当前为「内置商业模板离线导演」模式（零依赖立即可用）',
      latencyMs: 1,
    };
  }

  const started = Date.now();
  try {
    await vram.acquireForLlm(settings);
    const { baseUrl, apiKey, model } = resolveLlmEndpoint(settings, vram);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        model,
        max_tokens: 48,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'Return JSON only.' },
          { role: 'user', content: 'Return {"status":"ready"}' },
        ],
      }),
    });
    if (!res.ok) {
      return { ok: false, message: `连接失败 HTTP ${res.status}` };
    }
    return {
      ok: true,
      message: `本地 LLM 连通且 JSON 输出正常 (${baseUrl})`,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : '连接本地 LLM 失败',
    };
  }
}

const WRITER_ROOM_SYSTEM_PROMPT =
  '你是一位顶尖商业华语短剧总编剧兼文学统筹（Writer Room Showrunner）。只输出符合 JSON Schema 的纯中文创作结果。' +
  '擅长反套路戏剧冲突、人物关系暗流与生活化高张力潜台词，绝不写空洞口号或网文陈词滥调。';

const VISUAL_DIRECTOR_SYSTEM_PROMPT =
  'You are an experienced visual director for Chinese cinema and AI image generation (FLUX / Wan2.2). ' +
  'Translate Chinese character, location, and shot descriptions into concise, vivid, photorealistic or stylized English visual prompts strictly preserving Chinese/East Asian ethnicity and specified ages.';

function buildShotBeatsGuide(desiredShots: number): string {
  return `- 第1镜(hook): 开局撞击（4.5-6.0秒）
- 第2镜(setup): 人物试探与站位暴露关系（5.0-7.5秒）
- 第3镜(escalation): 矛盾加压与群体施压（5.5-8.5秒）
- 第4镜(twist): 隐藏线索/旧物反转揭晓（5.5-8.5秒）
- 第5镜(climax): 核心情绪当众爆发或逆转打脸（6.0-8.5秒）
${desiredShots >= 6 ? '- 第6镜及以后(cliffhanger): 悬念收尾钩住下一集（4.5-6.5秒）' : ''}`.trim();
}

export async function generateBlueprintAndBible(
  settings: EngineSettings,
  existingProject: DramaProject,
  input: GenerateBlueprintInput,
  vram: VramCoordinator,
  abortSignal?: AbortSignal,
): Promise<{
  project: DramaProject;
  modeUsed: 'llm' | 'offline_template';
  warning?: string;
}> {
  const template =
    GENRE_TEMPLATES.find((t) => t.id === input.genre) ?? GENRE_TEMPLATES[0];
  const stylePreset = VISUAL_STYLE_PRESETS[input.visualStyle];

  if (settings.llm.mode === 'offline_template') {
    const blueprint = template.buildBlueprint(
      input.title || existingProject.title,
      input.idea,
      input.targetDurationSec,
    );
    return {
      modeUsed: 'offline_template',
      project: {
        ...existingProject,
        title: input.title.trim() || existingProject.title,
        logline: input.idea.trim().slice(0, 140),
        genre: input.genre,
        aspectRatio: input.aspectRatio,
        visualStyle: input.visualStyle,
        targetDurationSec: input.targetDurationSec,
        scriptSummary: blueprint.scriptSummary,
        characters: blueprint.characters,
        locations: blueprint.locations,
        shots: blueprint.shots,
      },
    };
  }

  const desiredShots = Math.max(5, Math.min(7, Math.round(input.targetDurationSec / 7.5)));
  const isPeriodStyle = input.visualStyle === 'donghua_3d' || input.visualStyle === 'guofeng_ink';
  const writerUserPrompt = `请为一部高品质商业华语短剧创作剧本、群像人物设定、场景母库与电影感分镜脚本：
剧名：${input.title}
题材：${template.name}（${template.description}）
画幅：${input.aspectRatio}
视觉风格基调：${stylePreset.name}
核心创意：${input.idea}
目标总时长：约 ${input.targetDurationSec} 秒，请按以下单向递进节奏拆分为 ${desiredShots} 个各不相同的分镜：
${buildShotBeatsGuide(desiredShots)}

【剧作与表演硬性准则】
1. 严禁循环重复：每一镜必须有【全新的中文分镜标题 title】和【单向推进的新剧情与新台词】，绝对禁止重复之前任何镜头的标题、动作或台词！
2. 拒绝烂俗套路：严禁出现“三年之期已到”、“区区蝼蚁”、“不知死活”、“冷笑一声”、“你竟敢”等脸谱化空话！对白要有具体细节、身份反差与潜台词交锋，每句 10-28 字。
3. 丰满群像卡司（3-5位角色）：人物 ageGroup 跨越不同年龄层与阵营（含主角、长辈/幕后施压者、对手、关键旁观者），每人标明真实中文姓名、gender（female/male）、ageGroup（child/teen/young/middle/elder）、性格小传 bio 与外貌穿搭 appearanceZh。
4. 同镜多人交互与准确说话人+情绪：每镜 dialogueLines 写 1-3 句真实交锋！说话角色 speakerId 与台词立场必须严格匹配角色身份（例如施压长辈的话只能由长辈 speakerId 说，绝不可安在主角或顺从者头上！）。每句 emotion 必须根据语境精准填写具体情绪（如 whisper、shocked、angry、sarcastic、sad、tender），禁止全部填 neutral；text 中严禁“（低声）”或“林默：”等括号或前缀。
5. 群像同框与背景路人：至少安排 1-2 个【多人同框群像镜头】（cameraAngle="group_ensemble"，characterIds 放 3-4 位含沉默注视者的在场角色）；在会议室/宴会/街道等公共空间中，必须把路人、宾客、同事或侍从写入 extrasDescription（如“两侧屏息偷看的会议室同事”），私有独处空间才留空 ""。
6. 轮换专业机位：灵活交替 over_shoulder、three_quarter、side_profile、two_shot、group_ensemble、low_angle。`;

  try {
    // Stage 1: Pure Chinese Writer's Room with quality gate + 1-shot retry
    type WriterRaw = {
      scriptSummary?: string;
      characters?: Array<Record<string, unknown>>;
      locations?: Array<Record<string, unknown>>;
      shots?: Array<Record<string, unknown>>;
    };
    let storyRaw: WriterRaw = {};
    let bestScore = -1;
    let lastFailReasons: string[] = [];

    for (let attempt = 0; attempt < 2; attempt++) {
      const promptForAttempt =
        attempt === 0
          ? writerUserPrompt
          : `${writerUserPrompt}\n\n【上一稿未通过质检，原因：${lastFailReasons.join('；')}。请彻底重写，严禁重复镜头、严禁留空对白，必须让全部主要角色轮流开口交锋】`;
      try {
        const candidateRaw = (await callStructuredChat(
          settings,
          vram,
          WRITER_ROOM_SYSTEM_PROMPT,
          promptForAttempt,
          WRITER_SCRIPT_SCHEMA,
          abortSignal,
          attempt === 0
            ? {
                temperature: 0.78,
                topP: 0.9,
                presencePenalty: 0.6,
                frequencyPenalty: 0.8,
                repeatPenalty: 1.18,
                maxTokens: 3200,
              }
            : {
                temperature: 0.86,
                topP: 0.92,
                presencePenalty: 0.75,
                frequencyPenalty: 0.95,
                repeatPenalty: 1.24,
                maxTokens: 3200,
              },
        )) as WriterRaw;

        const cChars = Array.isArray(candidateRaw.characters) ? candidateRaw.characters : [];
        const cLocs = Array.isArray(candidateRaw.locations) ? candidateRaw.locations : [];
        const cShots = Array.isArray(candidateRaw.shots) ? candidateRaw.shots : [];
        const preview = sanitizeBlueprintResult({
          scriptSummary: candidateRaw.scriptSummary,
          characters: cChars,
          locations: cLocs,
          shots: cShots,
        });
        const q = evaluateStoryboardQuality(preview.shots, preview.characters, { minShots: 4 });
        const sc = scoreStoryboardCandidate(q, preview.shots.length);
        if (sc > bestScore) {
          bestScore = sc;
          storyRaw = candidateRaw;
        }
        if (q.ok) {
          lastFailReasons = [];
          break;
        }
        lastFailReasons = q.reasons;
      } catch (attemptErr) {
        lastFailReasons = [attemptErr instanceof Error ? attemptErr.message : '生成异常'];
        if (attempt === 1 && !storyRaw.shots?.length) throw attemptErr;
      }
    }

    const rawChars = Array.isArray(storyRaw.characters) ? storyRaw.characters : [];
    const rawLocs = Array.isArray(storyRaw.locations) ? storyRaw.locations : [];
    const rawShots = Array.isArray(storyRaw.shots) ? storyRaw.shots : [];
    if (rawShots.length === 0) {
      throw new Error('Stage 1 编剧未生成有效分镜列表');
    }

    // Stage 2: Visual Director — accurate English visual anchors (falls back cleanly if offline/slow)
    let visualRaw: {
      characterVisuals?: Array<Record<string, unknown>>;
      locationVisuals?: Array<Record<string, unknown>>;
      shotVisuals?: Array<Record<string, unknown>>;
    } = {};

    try {
      const stage2Input = {
        visualStyle: `${stylePreset.name} (${stylePreset.promptPrefixEn})`,
        characters: rawChars.map((c) => ({
          id: c.id,
          name: c.name,
          gender: c.gender,
          ageGroup: c.ageGroup,
          appearanceZh: c.appearanceZh || c.bio,
        })),
        locations: rawLocs.map((l) => ({
          id: l.id,
          name: l.name,
          timeOfDay: l.timeOfDay,
          atmosphere: l.atmosphere,
          sceneDetailsZh: l.sceneDetailsZh,
        })),
        shots: rawShots.map((s, idx) => ({
          index: idx + 1,
          shotSize: s.shotSize,
          cameraAngle: s.cameraAngle,
          extrasDescription: s.extrasDescription || '',
          visualDescriptionZh: s.visualDescriptionZh,
        })),
      };

      visualRaw = (await callStructuredChat(
        settings,
        vram,
        VISUAL_DIRECTOR_SYSTEM_PROMPT,
        `Translate the Chinese visual descriptions into crisp English SD/FLUX prompts. All characters MUST explicitly specify East Asian / Chinese features ("Chinese woman", "Chinese man", "Chinese elder", "Chinese child") unless explicitly foreign. Output strict JSON:\n${JSON.stringify(stage2Input)}`,
        VISUAL_DIRECTOR_SCHEMA,
        abortSignal,
        { temperature: 0.45, maxTokens: 2400 },
      )) as typeof visualRaw;
    } catch {
      // Fall back to deterministic Chinese-preserving English visual anchors below so Stage 1 story survives!
    }

    const charVisualMap = new Map(
      (Array.isArray(visualRaw.characterVisuals) ? visualRaw.characterVisuals : []).map((v) => [
        String(v.id || ''),
        v,
      ]),
    );
    const locVisualMap = new Map(
      (Array.isArray(visualRaw.locationVisuals) ? visualRaw.locationVisuals : []).map((v) => [
        String(v.id || ''),
        v,
      ]),
    );
    const shotVisualMap = new Map(
      (Array.isArray(visualRaw.shotVisuals) ? visualRaw.shotVisuals : []).map((v, idx) => [
        Number(v.index) || idx + 1,
        v,
      ]),
    );

    const mergedCharacters = rawChars.map((c, idx) => {
      const cid = String(c.id || `char_${idx + 1}`);
      const cv = charVisualMap.get(cid);
      const genderVal: CharacterGender = c.gender === 'female' ? 'female' : 'male';
      const ageVal: CharacterAgeGroup =
        typeof c.ageGroup === 'string' && c.ageGroup in CHARACTER_AGE_GROUPS
          ? (c.ageGroup as CharacterAgeGroup)
          : 'young';
      const agePreset = CHARACTER_AGE_GROUPS[ageVal];
      const fallbackAge = genderVal === 'female' ? agePreset.femaleAgeEn : agePreset.maleAgeEn;
      const fallbackFace = genderVal === 'female' ? agePreset.femaleFaceEn : agePreset.maleFaceEn;
      const fallbackOutfit = isPeriodStyle
        ? genderVal === 'female'
          ? 'layered Chinese historical embroidered silk robes'
          : 'traditional Chinese dark brocade robes with jade belt'
        : genderVal === 'female'
          ? agePreset.femaleOutfitEn
          : agePreset.maleOutfitEn;

      return {
        ...c,
        id: cid,
        ageAndBuild: String(cv?.ageAndBuild || fallbackAge),
        faceAndHair: String(cv?.faceAndHair || fallbackFace),
        outfit: String(cv?.outfit || fallbackOutfit),
        signatureItem: String(cv?.signatureItem || 'subtle realistic accessory'),
      };
    });

    const mergedLocations = rawLocs.map((l, idx) => {
      const lid = String(l.id || `loc_${idx + 1}`);
      const lv = locVisualMap.get(lid);
      return {
        ...l,
        id: lid,
        visualPromptEn: String(
          lv?.visualPromptEn ||
            `${stylePreset.promptPrefixEn}, atmospheric Chinese drama film set, ${String(l.timeOfDay || 'evening')}, dramatic practical lighting, clean depth of field`,
        ),
      };
    });

    const mergedShots = rawShots.map((s, idx) => {
      const sv = shotVisualMap.get(idx + 1);
      return {
        ...s,
        visualPromptEn: String(
          sv?.visualPromptEn ||
            `${stylePreset.promptPrefixEn}, cinematic ${String(s.shotSize || 'MS')} framing, authentic Chinese drama film still, natural blocking and dramatic tension`,
        ),
      };
    });

    const parsed = sanitizeBlueprintResult({
      scriptSummary: storyRaw.scriptSummary,
      characters: mergedCharacters,
      locations: mergedLocations,
      shots: mergedShots,
    });
    const finalQuality = evaluateStoryboardQuality(parsed.shots, parsed.characters, { minShots: 4 });
    if (parsed.shots.length === 0 || finalQuality.speakingShotCount === 0) {
      throw new Error('LLM 生成分镜对白为空或重复率过高');
    }

    return {
      modeUsed: 'llm',
      warning:
        !finalQuality.ok && lastFailReasons.length > 0
          ? `分镜经 AI 质检已尽力补全（${lastFailReasons.join('；')}）`
          : undefined,
      project: {
        ...existingProject,
        title: input.title.trim() || existingProject.title,
        logline: input.idea.trim().slice(0, 140),
        genre: input.genre,
        aspectRatio: input.aspectRatio,
        visualStyle: input.visualStyle,
        targetDurationSec: input.targetDurationSec,
        scriptSummary: parsed.scriptSummary,
        characters: parsed.characters,
        locations: parsed.locations,
        shots: parsed.shots,
      },
    };
  } catch (err) {
    const blueprint = template.buildBlueprint(
      input.title || existingProject.title,
      input.idea,
      input.targetDurationSec,
    );
    return {
      modeUsed: 'offline_template',
      warning: `本地 LLM 调用失败，已无缝切换至内置商业模板引擎（原因：${
        err instanceof Error ? err.message : '未知错误'
      }）`,
      project: {
        ...existingProject,
        title: input.title.trim() || existingProject.title,
        logline: input.idea.trim().slice(0, 140),
        genre: input.genre,
        aspectRatio: input.aspectRatio,
        visualStyle: input.visualStyle,
        targetDurationSec: input.targetDurationSec,
        scriptSummary: blueprint.scriptSummary,
        characters: blueprint.characters,
        locations: blueprint.locations,
        shots: blueprint.shots,
      },
    };
  }
}

function remapTemplateShotsToLockedAssets(
  templateShots: ShotItem[],
  templateCharacters: CharacterAsset[],
  lockedCharacters: CharacterAsset[],
  lockedLocations: LocationAsset[],
): ShotItem[] {
  const remapChar = (tplCharId?: string, idx = 0) => {
    if (tplCharId === 'narrator') return undefined;
    const tplIdx = templateCharacters.findIndex((c) => c.id === tplCharId);
    if (tplIdx >= 0 && lockedCharacters.length > 0) {
      return lockedCharacters[tplIdx % lockedCharacters.length];
    }
    return lockedCharacters[idx % Math.max(1, lockedCharacters.length)];
  };

  return templateShots.map((s, sIdx) => {
    const mappedChars = s.characterIds
      .map((cid, cIdx) => remapChar(cid, cIdx)?.id)
      .filter((id): id is string => Boolean(id));
    const dedupedChars = Array.from(new Set(mappedChars));
    const origLines = getShotDialogueLines(s);
    const remappedLines: ShotDialogueLine[] = origLines.map((line, lIdx) => {
      if (line.speakerId === 'narrator') return line;
      const spkChar = remapChar(line.speakerId, sIdx + lIdx);
      return {
        ...line,
        speakerId: spkChar?.id ?? line.speakerId,
        speakerName: spkChar?.name ?? line.speakerName,
      };
    });
    const baseShot: ShotItem = {
      ...s,
      characterIds:
        dedupedChars.length > 0
          ? dedupedChars
          : lockedCharacters.length > 0
            ? [lockedCharacters[sIdx % lockedCharacters.length].id]
            : [],
      locationId: lockedLocations[0]?.id ?? s.locationId,
      dialogueLines: remappedLines,
    };
    return syncShotDialogueFields(baseShot, remappedLines);
  });
}

function formatLockedAssetsForChineseWriter(
  characters: CharacterAsset[],
  locations: LocationAsset[],
) {
  const roleLabel: Record<CharacterAsset['role'], string> = {
    protagonist: '主角',
    antagonist: '对手/反派',
    supporting: '配角',
    narrator: '旁白',
  };
  const ageLabel: Record<CharacterAgeGroup, string> = {
    child: '儿童',
    teen: '少年',
    young: '青年',
    middle: '中年',
    elder: '老年',
  };
  const charCatalogZh = characters.map((c) => {
    const g = inferCharacterGender(c);
    const ag = inferCharacterAgeGroup(c);
    const entry: Record<string, unknown> = {
      id: c.id,
      name: c.name,
      role: roleLabel[c.role] ?? '配角',
      gender: g === 'female' ? '女' : '男',
      ageGroup: ageLabel[ag] ?? '青年',
    };
    if (CJK_CHAR_RE.test(c.bio || '')) {
      entry.bio = c.bio.trim();
    }
    return entry;
  });

  const locCatalogZh = locations.map((l) => {
    const entry: Record<string, unknown> = { id: l.id, name: l.name };
    if (CJK_CHAR_RE.test(l.timeOfDay || '')) entry.timeOfDay = l.timeOfDay.trim();
    if (CJK_CHAR_RE.test(l.atmosphere || '')) entry.atmosphere = l.atmosphere.trim();
    return entry;
  });

  return { charCatalogZh, locCatalogZh };
}

async function translateLockedShotsVisuals(
  settings: EngineSettings,
  vram: VramCoordinator,
  stylePreset: (typeof VISUAL_STYLE_PRESETS)[DramaProject['visualStyle']],
  characters: CharacterAsset[],
  locations: LocationAsset[],
  rawShots: Array<Record<string, unknown>>,
  abortSignal?: AbortSignal,
): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  try {
    const stage2Input = {
      visualStyle: `${stylePreset.name} (${stylePreset.promptPrefixEn})`,
      characters: characters.map((c) => ({
        id: c.id,
        name: c.name,
        visualAnchors: c.visualAnchors.compiledPromptEn,
      })),
      locations: locations.map((l) => ({
        id: l.id,
        name: l.name,
        visualPromptEn: l.visualPromptEn,
      })),
      shots: rawShots.map((s, idx) => ({
        index: idx + 1,
        shotSize: s.shotSize,
        cameraAngle: s.cameraAngle,
        characterIds: s.characterIds,
        locationId: s.locationId,
        extrasDescription: s.extrasDescription || '',
        visualDescriptionZh: s.visualDescriptionZh,
      })),
    };

    const visualRaw = (await callStructuredChat(
      settings,
      vram,
      VISUAL_DIRECTOR_SYSTEM_PROMPT,
      `Translate each shot's Chinese visualDescriptionZh into crisp English SD/FLUX prompts matching the locked characters and locations. Preserve authentic Chinese casting and exact outfits. Output strict JSON:\n${JSON.stringify(stage2Input)}`,
      VISUAL_SHOTS_ONLY_SCHEMA,
      abortSignal,
      { temperature: 0.45, maxTokens: 2000 },
    )) as { shotVisuals?: Array<Record<string, unknown>> };

    for (const [idx, item] of (Array.isArray(visualRaw.shotVisuals)
      ? visualRaw.shotVisuals
      : []
    ).entries()) {
      const k = Number(item.index) || idx + 1;
      if (typeof item.visualPromptEn === 'string' && item.visualPromptEn.trim()) {
        out.set(k, item.visualPromptEn.trim());
      }
    }
  } catch {
    // Deterministic English fallback below preserves story + dialogue cleanly
  }
  return out;
}

async function generateLockedShotsTwoStage(
  settings: EngineSettings,
  project: DramaProject,
  vram: VramCoordinator,
  opts?: {
    includeScriptSummary?: boolean;
    seasonNumber?: number;
    episodeNumber?: number;
    totalEpisodes?: number;
    episodeTitle?: string;
    episodeIdea?: string;
    prevCliffhanger?: string;
    preferredLocationIds?: string[];
  },
  abortSignal?: AbortSignal,
): Promise<{
  ok: boolean;
  scriptSummary: string;
  shots: ShotItem[];
  warning?: string;
  reasons: string[];
}> {
  const template = GENRE_TEMPLATES.find((t) => t.id === project.genre) ?? GENRE_TEMPLATES[0];
  const stylePreset = VISUAL_STYLE_PRESETS[project.visualStyle];
  const desiredShots = Math.max(5, Math.min(7, Math.round((project.targetDurationSec || 48) / 8.5)));
  const preferredLocSet = new Set(opts?.preferredLocationIds ?? []);
  const orderedLocations =
    preferredLocSet.size > 0
      ? [
          ...project.locations.filter((l) => preferredLocSet.has(l.id)),
          ...project.locations.filter((l) => !preferredLocSet.has(l.id)),
        ]
      : project.locations;
  const { charCatalogZh, locCatalogZh } = formatLockedAssetsForChineseWriter(
    project.characters,
    orderedLocations,
  );
  const schema = buildLockedWriterShotsSchema(project.characters, project.locations, {
    minShots: 4,
    maxShots: 8,
    minDialoguePerShot: 1,
    includeScriptSummary: opts?.includeScriptSummary,
  });

  const currentEp =
    project.series?.episodePlans.find((e) => e.episodeNumber === project.series?.episodeNumber);
  const epConflict =
    opts?.episodeIdea?.trim() ||
    currentEp?.hookSummary?.trim() ||
    project.scriptSummary?.trim() ||
    project.logline?.trim() ||
    template.sampleIdea;
  const epCliff = opts?.prevCliffhanger?.trim() || currentEp?.cliffhanger?.trim() || '';
  const charListStr = project.characters.map((c) => `${c.name}(id=${c.id})`).join('、');
  const preferredLocNames =
    preferredLocSet.size > 0
      ? orderedLocations
          .filter((l) => preferredLocSet.has(l.id))
          .map((l) => `${l.name}(id=${l.id})`)
          .join('、')
      : '';

  const displayTitle = project.title.startsWith('《') ? project.title : `《${project.title}》`;
  const stage1UserPrompt = `请围绕以下已锁定的中文角色与场景母库，重新编写完整有声对手戏分镜脚本：
${opts?.episodeNumber ? `剧集进度：第 ${opts.seasonNumber ?? 1} 季 第 ${opts.episodeNumber}/${opts.totalEpisodes ?? 1} 集《${opts.episodeTitle || project.title}》\n` : `剧名：${displayTitle}\n`}题材：${template.name}（${template.description}）
核心创意：${project.logline || project.scriptSummary || epConflict}
剧情冲突摘要：${epConflict}
${epCliff ? `关键转折/悬念钩子：${epCliff}\n` : ''}已锁定角色（必须全部登场并开口交锋：${charListStr}）：${JSON.stringify(charCatalogZh)}
已锁定场景列表：${JSON.stringify(locCatalogZh)}
${preferredLocNames ? `本集优先场景：${preferredLocNames}\n` : ''}
请严格拆分为 ${desiredShots} 个单向推进、情节与台词互不重复的分镜：
${buildShotBeatsGuide(desiredShots)}

【分镜与台词强制标准】
1. 严禁循环重复：每一镜必须有不同的 title、不同的动作与全新的对白！绝不允许在同一个门口反复站立、重复动作或复制相似语句！
2. 每镜必有高品质对白（dialogueLines 至少 1-3 句）：单句 8-28 字，具体有冲突潜台词，拒绝空洞口号！严禁使用“（低声）”括号或“林默:”前缀。
3. 全员轮流交锋：当角色 ≥ 2 位时，必须合理分配 speakerId 与 characterIds，至少 2 位以上主要角色必须真正开口说话并同框对峙，严禁全片只有 1 人出现！
4. 精确情绪与纯中文描述：每句 emotion 必须填写符合语境的具体情绪（whisper、shocked、angry、sarcastic、sad、tender、neutral，禁止全员只填 neutral）；title、visualDescriptionZh 与台词必须 100% 纯中文，所有道具必须写中文如“素描本”，严禁夹杂任何英文单词。
5. 若场景有围观同事/路人填 extrasDescription，独处留空 ""；合理轮换 over_shoulder、three_quarter、side_profile、two_shot、low_angle${project.characters.length >= 3 ? '、group_ensemble' : ''}。`;

  const lockedCharsForSanitize = project.characters.map((c) => ({ ...c, ...c.visualAnchors }));
  let bestCandidate: {
    scriptSummary: string;
    rawShots: Array<Record<string, unknown>>;
    shots: ShotItem[];
    q: StoryboardQualityReport;
    score: number;
  } | null = null;
  let lastReasons: string[] = [];

  for (let attempt = 0; attempt < 2; attempt++) {
    const promptForAttempt =
      attempt === 0
        ? stage1UserPrompt
        : `${stage1UserPrompt}\n\n【上一稿未通过质检，原因：${lastReasons.join('；')}。请彻底重写，严禁重复镜头、严禁留空对白，必须让 ${charListStr} 轮流开口交锋】`;
    try {
      const raw = (await callStructuredChat(
        settings,
        vram,
        WRITER_ROOM_SYSTEM_PROMPT,
        promptForAttempt,
        schema,
        abortSignal,
        attempt === 0
          ? {
              temperature: 0.78,
              topP: 0.9,
              presencePenalty: 0.6,
              frequencyPenalty: 0.8,
              repeatPenalty: 1.18,
              maxTokens: 3200,
            }
          : {
              temperature: 0.86,
              topP: 0.92,
              presencePenalty: 0.75,
              frequencyPenalty: 0.95,
              repeatPenalty: 1.24,
              maxTokens: 3200,
            },
      )) as { scriptSummary?: unknown; shots?: Array<Record<string, unknown>> };

      const rawShots = Array.isArray(raw.shots) ? raw.shots : [];
      const placeholderShots = rawShots.map((s) => ({
        ...s,
        visualPromptEn: `${stylePreset.promptPrefixEn}, cinematic ${String(s.shotSize || 'MS')} framing, authentic Chinese drama film still, natural blocking and dramatic tension`,
      }));
      const scriptSummary =
        typeof raw.scriptSummary === 'string' && raw.scriptSummary.trim()
          ? raw.scriptSummary.trim()
          : project.scriptSummary;

      const sanitized = sanitizeBlueprintResult({
        scriptSummary,
        characters: lockedCharsForSanitize,
        locations: project.locations,
        shots: placeholderShots,
      });
      const q = evaluateStoryboardQuality(sanitized.shots, project.characters, { minShots: 4 });
      const sc = scoreStoryboardCandidate(q, sanitized.shots.length);

      if (!bestCandidate || sc > bestCandidate.score) {
        bestCandidate = {
          scriptSummary,
          rawShots,
          shots: sanitized.shots,
          q,
          score: sc,
        };
      }
      if (q.ok) {
        lastReasons = [];
        break;
      }
      lastReasons = q.reasons;
    } catch (err) {
      lastReasons = [err instanceof Error ? err.message : 'LLM 分镜生成失败'];
    }
  }

  const minRescueSpeaking = bestCandidate
    ? Math.max(2, Math.ceil(bestCandidate.shots.length * 0.5))
    : 2;
  const usable =
    bestCandidate &&
    (bestCandidate.q.ok ||
      (bestCandidate.shots.length >= 3 && bestCandidate.q.speakingShotCount >= minRescueSpeaking));

  if (!usable || !bestCandidate) {
    return {
      ok: false,
      scriptSummary: project.scriptSummary,
      shots: [],
      reasons: lastReasons.length > 0 ? lastReasons : ['生成结果未包含有效对白分镜'],
    };
  }

  const visualMap = await translateLockedShotsVisuals(
    settings,
    vram,
    stylePreset,
    project.characters,
    project.locations,
    bestCandidate.rawShots,
    abortSignal,
  );

  const enrichedRawShots = bestCandidate.rawShots.map((s, idx) => ({
    ...s,
    visualPromptEn:
      visualMap.get(idx + 1) ||
      `${stylePreset.promptPrefixEn}, cinematic ${String(s.shotSize || 'MS')} framing, authentic Chinese drama film still, natural blocking and dramatic tension`,
  }));

  const finalSanitized = sanitizeBlueprintResult({
    scriptSummary: bestCandidate.scriptSummary,
    characters: lockedCharsForSanitize,
    locations: project.locations,
    shots: enrichedRawShots,
  });

  const fixedShots = finalSanitized.shots.map((s) => ({
    ...s,
    characterIds: s.characterIds.filter((id) =>
      project.characters.some((c) => c.id === id),
    ),
    locationId: project.locations.some((l) => l.id === s.locationId)
      ? s.locationId
      : project.locations[0]?.id,
  }));

  return {
    ok: fixedShots.length >= 3,
    scriptSummary: bestCandidate.scriptSummary,
    shots: fixedShots,
    warning: bestCandidate.q.ok
      ? undefined
      : `分镜经两次 AI 质检后已尽力补全对白（${lastReasons.join('；')}）`,
    reasons: lastReasons,
  };
}

export async function generateStoryboardFromLockedBible(
  settings: EngineSettings,
  project: DramaProject,
  vram: VramCoordinator,
  abortSignal?: AbortSignal,
): Promise<{
  project: DramaProject;
  modeUsed: 'llm' | 'offline_template';
  warning?: string;
}> {
  const buildTemplateRemapShots = () => {
    const template =
      GENRE_TEMPLATES.find((t) => t.id === project.genre) ?? GENRE_TEMPLATES[0];
    const bp = template.buildBlueprint(
      project.title,
      project.logline || template.sampleIdea,
      project.targetDurationSec,
    );
    return remapTemplateShotsToLockedAssets(
      bp.shots,
      bp.characters,
      project.characters,
      project.locations,
    );
  };

  if (settings.llm.mode === 'offline_template') {
    return {
      modeUsed: 'offline_template',
      project: {
        ...project,
        shots: buildTemplateRemapShots(),
      },
    };
  }

  const res = await generateLockedShotsTwoStage(settings, project, vram, undefined, abortSignal);
  if (res.ok && res.shots.length > 0) {
    return {
      modeUsed: 'llm',
      warning: res.warning,
      project: { ...project, shots: res.shots },
    };
  }

  const hasExistingDialogue = project.shots.some((s) => getShotDialogueLines(s).length > 0);
  if (hasExistingDialogue) {
    return {
      modeUsed: 'offline_template',
      warning: `分镜重生成未通过质检，已保留原分镜（${res.reasons.join('；')}）`,
      project,
    };
  }

  return {
    modeUsed: 'offline_template',
    warning: `本地 LLM 分镜对白缺失（${res.reasons.join('；')}），已基于锁定角色自动重构有声分镜`,
    project: {
      ...project,
      shots: buildTemplateRemapShots(),
    },
  };
}

export async function refineSingleShotWithDirector(
  settings: EngineSettings,
  project: DramaProject,
  shotId: string,
  instruction: string,
  vram: VramCoordinator,
  abortSignal?: AbortSignal,
): Promise<{ project: DramaProject; modeUsed: 'llm' | 'offline_template' }> {
  const target = project.shots.find((s) => s.id === shotId);
  if (!target) throw new Error('找不到目标分镜');

  if (settings.llm.mode === 'offline_template') {
    const lower = instruction.toLowerCase();
    let nextSize = target.shotSize;
    let nextMove = target.cameraMove;
    if (instruction.includes('特写') || lower.includes('close')) nextSize = 'ECU';
    else if (instruction.includes('全景') || lower.includes('wide')) nextSize = 'WS';
    if (instruction.includes('推') || instruction.includes('紧张')) nextMove = 'push_in';
    else if (instruction.includes('拉') || instruction.includes('揭示')) nextMove = 'pull_out';

    const nextShots = project.shots.map((s) =>
      s.id !== shotId
        ? s
        : {
            ...s,
            shotSize: nextSize,
            cameraMove: nextMove,
            visualDescriptionZh: `${s.visualDescriptionZh}（导演调整：${instruction.trim()}）`,
            visualPromptEn: `${s.visualPromptEn}, ${instruction.trim()}`,
          },
    );
    return { modeUsed: 'offline_template', project: { ...project, shots: nextShots } };
  }

  const singleSchema = {
    type: 'object',
    required: ['title', 'shotSize', 'cameraMove', 'visualDescriptionZh', 'visualPromptEn'],
    properties: {
      title: { type: 'string' },
      shotSize: { type: 'string' },
      cameraMove: { type: 'string' },
      durationSec: { type: 'number' },
      visualDescriptionZh: { type: 'string' },
      visualPromptEn: { type: 'string' },
      speakerId: { type: 'string' },
      speakerName: { type: 'string' },
      dialogueText: { type: 'string' },
      dialogueEmotion: { type: 'string' },
    },
  };

  const raw = (await callStructuredChat(
    settings,
    vram,
    'You are a film director refining one single storyboard shot according to user feedback. Output strict JSON.',
    `可选角色：${JSON.stringify(project.characters.map((c) => ({ id: c.id, name: c.name })))}\n当前镜头：${JSON.stringify({
      title: target.title,
      shotSize: target.shotSize,
      cameraMove: target.cameraMove,
      durationSec: target.durationSec,
      visualDescriptionZh: target.visualDescriptionZh,
      visualPromptEn: target.visualPromptEn,
      speakerId: target.dialogue?.speakerId ?? '',
      speakerName: target.dialogue?.speakerName ?? '',
      dialogueText: target.dialogue?.text ?? '',
      dialogueEmotion: target.dialogue?.emotion ?? 'neutral',
    })}\n导演修改要求：${instruction}`,
    singleSchema,
    abortSignal,
  )) as Record<string, unknown>;

  const nextShots = project.shots.map((s) => {
    if (s.id !== shotId) return s;
    const baseEmo = clampEnum(raw.dialogueEmotion, VALID_EMOTIONS, s.dialogue?.emotion ?? 'neutral');
    const parsedLine = extractEmotionAndCleanDialogue(raw.dialogueText, baseEmo);
    const nextText = parsedLine.text || s.dialogue?.text || '';
    const verified = resolveVerifiedShotSpeaker({
      rawSpeakerId: raw.speakerId ? String(raw.speakerId).trim() : s.dialogue?.speakerId,
      rawSpeakerName: raw.speakerName ? String(raw.speakerName).trim() : s.dialogue?.speakerName,
      explicitPrefixSpeaker: parsedLine.explicitSpeakerName,
      cleanedText: nextText,
      title: String(raw.title || s.title),
      visualDescriptionZh: String(raw.visualDescriptionZh || s.visualDescriptionZh),
      shotCharacterIds: s.characterIds,
      characters: project.characters,
    });
    const nextSpeakerId = verified.speakerId;
    const nextSpeakerName = verified.speakerName;
    const nextEmotion = parsedLine.emotion;
    const dialogueChanged =
      Boolean(s.dialogue) &&
      (nextText !== s.dialogue?.text ||
        nextSpeakerId !== s.dialogue?.speakerId ||
        nextEmotion !== s.dialogue?.emotion);
    const dur = Number(raw.durationSec);
    return {
      ...s,
      title: String(raw.title || s.title),
      shotSize: clampEnum(raw.shotSize, VALID_SHOT_SIZES, s.shotSize),
      cameraMove: clampEnum(raw.cameraMove, VALID_CAMERA_MOVES, s.cameraMove),
      durationSec: Number.isFinite(dur) ? Math.min(10, Math.max(2, dur)) : s.durationSec,
      visualDescriptionZh: String(raw.visualDescriptionZh || s.visualDescriptionZh),
      visualPromptEn: String(raw.visualPromptEn || s.visualPromptEn),
      dialogue: nextText
        ? {
            ...(s.dialogue ?? {}),
            speakerId: nextSpeakerId,
            speakerName: nextSpeakerName,
            text: nextText,
            emotion: nextEmotion,
            audioPath: dialogueChanged ? undefined : s.dialogue?.audioPath,
            audioDurationSec: dialogueChanged ? undefined : s.dialogue?.audioDurationSec,
          }
        : s.dialogue,
    };
  });

  return { modeUsed: 'llm', project: { ...project, shots: nextShots } };
}

export async function planSeasonEpisodes(
  settings: EngineSettings,
  project: DramaProject,
  input: { seasonNumber: number; totalEpisodes: number; premise?: string },
  vram: VramCoordinator,
  abortSignal?: AbortSignal,
): Promise<{
  episodePlans: EpisodePlanItem[];
  modeUsed: 'llm' | 'offline_template';
  warning?: string;
}> {
  const totalEpisodes = Math.max(1, Math.min(30, Math.round(input.totalEpisodes || 6)));
  const seasonNumber = Math.max(1, Math.round(input.seasonNumber || 1));
  const premise = (input.premise || project.logline || project.scriptSummary || project.title).trim();
  const existingSeason = project.seasons?.find((s) => s.seasonNumber === seasonNumber);
  const existingMap = new Map<number, { status: EpisodePlanItem['status']; projectId?: string }>(
    existingSeason
      ? existingSeason.episodes.map((ep) => [
          ep.episodeNumber,
          { status: ep.status, projectId: project.id },
        ])
      : project.series?.seasonNumber === seasonNumber
        ? project.series.episodePlans.map((ep) => [
            ep.episodeNumber,
            { status: ep.status, projectId: project.id },
          ])
        : [],
  );

  const buildFallbackPlans = (): EpisodePlanItem[] => {
    const beats = [
      ['开局危机与身份隐忍', '当众亮出第一道隐藏底牌'],
      ['旧敌反扑设下死局', '危机中唤醒更强力量反杀'],
      ['盟友背叛真假难辨', '匿名密信揭开十年前旧案'],
      ['幕后黑手首次露面', '孤身赴约却反客为主设局'],
      ['巅峰对峙决战前夕', '底牌耗尽之际逆境破局'],
      ['一战定鼎风云再起', '神秘势力现身引出下一重天'],
    ];
    return Array.from({ length: totalEpisodes }, (_, i) => {
      const epNum = i + 1;
      const existing = existingMap.get(epNum);
      const pair = beats[i % beats.length];
      return {
        episodeNumber: epNum,
        title:
          seasonNumber === 1 && epNum === 1 && project.title && !existingSeason
            ? project.title.replace(/^《|》$/g, '').slice(0, 14)
            : `第${epNum}集·${pair[0].slice(0, 8)}`,
        hookSummary: `第${seasonNumber}季第${epNum}集：围绕「${premise.slice(0, 26)}」展开${pair[0]}。`,
        cliffhanger: pair[1],
        status:
          existing?.status ??
          (seasonNumber === 1 && epNum === 1 && !project.seasons?.length ? 'drafted' : 'planned'),
        projectId: project.id,
      };
    });
  };

  if (settings.llm.mode === 'offline_template') {
    return { modeUsed: 'offline_template', episodePlans: buildFallbackPlans() };
  }

  const schema = {
    type: 'object',
    required: ['episodes'],
    properties: {
      episodes: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['episodeNumber', 'title', 'hookSummary', 'cliffhanger'],
          properties: {
            episodeNumber: { type: 'number' },
            title: { type: 'string' },
            hookSummary: { type: 'string' },
            cliffhanger: { type: 'string' },
          },
        },
      },
    },
  };

  try {
    const raw = (await callStructuredChat(
      settings,
      vram,
      'You are an experienced commercial serialized short-drama showrunner. Output strict JSON with connected Chinese episode outlines.',
      `请为系列短剧《${project.title}》第 ${seasonNumber} 季规划共 ${totalEpisodes} 集的连续分集大纲。\n核心主线：${premise}\n固定主角：${project.characters.map((c) => `${c.name}(${c.bio})`).join('、')}\n要求：每集标题 4-12 字纯中文，hookSummary 概括本集3秒钩子与核心爽点冲突，cliffhanger 写清集尾留钩悬念以衔接下一集。`,
      schema,
      abortSignal,
    )) as { episodes?: Array<Record<string, unknown>> };

    const rawEps = Array.isArray(raw.episodes) ? raw.episodes : [];
    const fallback = buildFallbackPlans();
    const episodePlans: EpisodePlanItem[] = Array.from({ length: totalEpisodes }, (_, i) => {
      const epNum = i + 1;
      const hit = rawEps.find((e) => Math.round(Number(e.episodeNumber)) === epNum) ?? rawEps[i];
      const existing = existingMap.get(epNum);
      const fb = fallback[i];
      return {
        episodeNumber: epNum,
        title: cleanDialogueText(hit?.title) || String(hit?.title || fb.title).trim(),
        hookSummary: String(hit?.hookSummary || fb.hookSummary).trim(),
        cliffhanger: String(hit?.cliffhanger || fb.cliffhanger).trim(),
        status:
          existing?.status ??
          (seasonNumber === 1 && epNum === 1 && !project.seasons?.length ? 'drafted' : 'planned'),
        projectId: project.id,
      };
    });

    return { modeUsed: 'llm', episodePlans };
  } catch (err) {
    return {
      modeUsed: 'offline_template',
      warning: `分集大纲调用本地 LLM 失败，已切换至模板规划（${err instanceof Error ? err.message : '未知错误'}）`,
      episodePlans: buildFallbackPlans(),
    };
  }
}

export async function generateEpisodeStoryboardFromSeries(
  settings: EngineSettings,
  episodeProject: DramaProject,
  opts: {
    seasonNumber: number;
    episodeNumber: number;
    totalEpisodes: number;
    episodeTitle: string;
    episodeIdea: string;
    prevCliffhanger?: string;
    preferredLocationIds?: string[];
  },
  vram: VramCoordinator,
  abortSignal?: AbortSignal,
): Promise<{ project: DramaProject; modeUsed: 'llm' | 'offline_template'; warning?: string }> {
  const buildFallbackShots = (): ShotItem[] => {
    const template =
      GENRE_TEMPLATES.find((t) => t.id === episodeProject.genre) ?? GENRE_TEMPLATES[0];
    const bp = template.buildBlueprint(
      opts.episodeTitle,
      opts.episodeIdea || episodeProject.logline,
      episodeProject.targetDurationSec,
    );
    return remapTemplateShotsToLockedAssets(
      bp.shots,
      bp.characters,
      episodeProject.characters,
      episodeProject.locations,
    ).map((s, idx) => ({
      ...s,
      id: `shot_${String(idx + 1).padStart(2, '0')}_${crypto.randomBytes(2).toString('hex')}`,
    }));
  };

  if (settings.llm.mode === 'offline_template') {
    return {
      modeUsed: 'offline_template',
      project: {
        ...episodeProject,
        scriptSummary: `【S${opts.seasonNumber}E${opts.episodeNumber} · ${opts.episodeTitle}】${opts.episodeIdea}`,
        shots: buildFallbackShots(),
      },
    };
  }

  const res = await generateLockedShotsTwoStage(
    settings,
    episodeProject,
    vram,
    {
      includeScriptSummary: true,
      seasonNumber: opts.seasonNumber,
      episodeNumber: opts.episodeNumber,
      totalEpisodes: opts.totalEpisodes,
      episodeTitle: opts.episodeTitle,
      episodeIdea: opts.episodeIdea,
      prevCliffhanger: opts.prevCliffhanger,
      preferredLocationIds: opts.preferredLocationIds,
    },
    abortSignal,
  );

  if (res.ok && res.shots.length > 0) {
    return {
      modeUsed: 'llm',
      warning: res.warning,
      project: {
        ...episodeProject,
        scriptSummary: res.scriptSummary || opts.episodeIdea,
        shots: res.shots,
      },
    };
  }

  return {
    modeUsed: 'offline_template',
    warning: `生成第 ${opts.episodeNumber} 集分镜未通过质检（${res.reasons.join('；')}），已使用模板延续`,
    project: {
      ...episodeProject,
      scriptSummary: `【S${opts.seasonNumber}E${opts.episodeNumber} · ${opts.episodeTitle}】${opts.episodeIdea}`,
      shots: buildFallbackShots(),
    },
  };
}

export async function aiEditProjectScript(
  settings: EngineSettings,
  project: DramaProject,
  instruction: string,
  vram: VramCoordinator,
  abortSignal?: AbortSignal,
): Promise<{ project: DramaProject; modeUsed: 'llm' | 'offline_template'; warning?: string }> {
  const cleanInstr = instruction.trim();
  if (!cleanInstr) throw new Error('请输入想要 AI 修改的剧本/台词要求');

  if (settings.llm.mode === 'offline_template') {
    const updatedShots = project.shots.map((s, idx) => {
      if (idx === 0 && s.dialogue?.text) {
        return {
          ...s,
          visualDescriptionZh: `${s.visualDescriptionZh}（改稿：${cleanInstr.slice(0, 24)}）`,
        };
      }
      return s;
    });
    return {
      modeUsed: 'offline_template',
      project: {
        ...project,
        scriptSummary: `${project.scriptSummary} · [已按要求微调：${cleanInstr.slice(0, 30)}]`,
        shots: updatedShots,
      },
    };
  }

  const schema = {
    type: 'object',
    required: ['scriptSummary', 'shots'],
    properties: {
      scriptSummary: { type: 'string' },
      shots: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'title', 'visualDescriptionZh', 'visualPromptEn'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            visualDescriptionZh: { type: 'string' },
            visualPromptEn: { type: 'string' },
            extrasDescription: { type: 'string' },
            dialogueLines: {
              type: 'array',
              items: {
                type: 'object',
                required: ['speakerId', 'speakerName', 'text'],
                properties: {
                  speakerId: { type: 'string' },
                  speakerName: { type: 'string' },
                  text: { type: 'string' },
                  emotion: { type: 'string', enum: [...VALID_EMOTIONS] },
                },
              },
            },
            speakerId: { type: 'string' },
            speakerName: { type: 'string' },
            dialogueText: { type: 'string' },
            dialogueEmotion: { type: 'string' },
          },
        },
      },
    },
  };

  const compactShots = project.shots.map((s) => ({
    id: s.id,
    index: s.index,
    title: s.title,
    visualDescriptionZh: s.visualDescriptionZh,
    visualPromptEn: s.visualPromptEn,
    extrasDescription: s.extrasDescription ?? '',
    dialogueLines: getShotDialogueLines(s).map((l) => ({
      speakerId: l.speakerId,
      speakerName: l.speakerName,
      text: l.text,
      emotion: l.emotion,
    })),
  }));

  const raw = (await callStructuredChat(
    settings,
    vram,
    'You are an interactive script & dialogue doctor for a Chinese short drama. Modify ONLY the requested parts of the existing shots while preserving each shot id cleanly. Output strict JSON.',
    `角色表：${JSON.stringify(project.characters.map((c) => ({ id: c.id, name: c.name })))}\n当前剧情梗概：${project.scriptSummary}\n当前全集分镜：${JSON.stringify(compactShots)}\n用户改稿要求：${cleanInstr}\n注意：保持每个分镜原有的 id 不变；未提及修改的镜头原样保留；title、visualDescriptionZh 与 dialogueLines 里的 text 必须是纯中文且不含“（低声）”等括号或角色名前缀，多人交互台词时每句 speakerId 必须对应当前真正开口的角色。`,
    schema,
    abortSignal,
    { temperature: 0.72, presencePenalty: 0.25, maxTokens: 2800 },
  )) as { scriptSummary?: string; shots?: Array<Record<string, unknown>> };

  const editedList = Array.isArray(raw.shots) ? raw.shots : [];
  const nextShots = project.shots.map((orig, idx) => {
    const patch = editedList.find((item) => String(item.id || '') === orig.id) ?? editedList[idx];
    if (!patch) return orig;

    const origLines = getShotDialogueLines(orig);
    const nextTitle = String(patch.title || orig.title);
    const nextDesc = String(patch.visualDescriptionZh || orig.visualDescriptionZh);
    const nextExtras =
      typeof patch.extrasDescription === 'string'
        ? patch.extrasDescription.trim() || undefined
        : orig.extrasDescription;

    let rebuiltLines: ShotDialogueLine[] = [];
    if (Array.isArray(patch.dialogueLines) && patch.dialogueLines.length > 0) {
      rebuiltLines = (patch.dialogueLines as Array<Record<string, unknown>>)
        .slice(0, 3)
        .map((pl, lIdx) => {
          const origLine = origLines[lIdx];
          const baseEmo = clampEnum(
            pl.emotion,
            VALID_EMOTIONS,
            origLine?.emotion ?? orig.dialogue?.emotion ?? 'neutral',
          );
          const parsedLine = extractEmotionAndCleanDialogue(pl.text, baseEmo);
          const nextText = parsedLine.text || origLine?.text || '';
          const verified = resolveVerifiedShotSpeaker({
            rawSpeakerId: pl.speakerId ? String(pl.speakerId).trim() : origLine?.speakerId,
            rawSpeakerName: pl.speakerName
              ? String(pl.speakerName).trim()
              : origLine?.speakerName,
            explicitPrefixSpeaker: parsedLine.explicitSpeakerName,
            cleanedText: nextText,
            title: nextTitle,
            visualDescriptionZh: nextDesc,
            shotCharacterIds: orig.characterIds,
            characters: project.characters,
          });
          const spId = verified.isNarrator ? 'narrator' : verified.speakerId;
          const spName = verified.isNarrator ? '旁白' : verified.speakerName;
          const unchanged =
            origLine &&
            nextText === origLine.text &&
            spId === origLine.speakerId &&
            parsedLine.emotion === origLine.emotion;
          return {
            id: origLine?.id ?? `dl_${orig.index}_${lIdx + 1}`,
            speakerId: spId,
            speakerName: spName,
            text: nextText,
            emotion: parsedLine.emotion,
            audioPath: unchanged ? origLine.audioPath : undefined,
            audioDurationSec: unchanged ? origLine.audioDurationSec : undefined,
          };
        })
        .filter((l) => Boolean(l.text));
    } else if (patch.dialogueText !== undefined || patch.speakerId !== undefined) {
      const baseEmo = clampEnum(
        patch.dialogueEmotion,
        VALID_EMOTIONS,
        orig.dialogue?.emotion ?? 'neutral',
      );
      const parsedLine = extractEmotionAndCleanDialogue(patch.dialogueText, baseEmo);
      const nextText = parsedLine.text || orig.dialogue?.text || '';
      const verified = resolveVerifiedShotSpeaker({
        rawSpeakerId: patch.speakerId ? String(patch.speakerId).trim() : orig.dialogue?.speakerId,
        rawSpeakerName: patch.speakerName
          ? String(patch.speakerName).trim()
          : orig.dialogue?.speakerName,
        explicitPrefixSpeaker: parsedLine.explicitSpeakerName,
        cleanedText: nextText,
        title: nextTitle,
        visualDescriptionZh: nextDesc,
        shotCharacterIds: orig.characterIds,
        characters: project.characters,
      });
      const dialogueChanged =
        nextText !== (orig.dialogue?.text ?? '') ||
        verified.speakerId !== (orig.dialogue?.speakerId ?? '') ||
        parsedLine.emotion !== (orig.dialogue?.emotion ?? 'neutral');
      rebuiltLines = nextText
        ? [
            {
              id: origLines[0]?.id ?? `dl_${orig.index}_1`,
              speakerId: verified.isNarrator ? 'narrator' : verified.speakerId,
              speakerName: verified.isNarrator ? '旁白' : verified.speakerName,
              text: nextText,
              emotion: parsedLine.emotion,
              audioPath: dialogueChanged ? undefined : origLines[0]?.audioPath ?? orig.dialogue?.audioPath,
              audioDurationSec: dialogueChanged
                ? undefined
                : origLines[0]?.audioDurationSec ?? orig.dialogue?.audioDurationSec,
            },
          ]
        : origLines;
    } else {
      rebuiltLines = origLines;
    }

    return syncShotDialogueFields(
      {
        ...orig,
        title: nextTitle,
        extrasDescription: nextExtras,
        visualDescriptionZh: nextDesc,
        visualPromptEn: String(patch.visualPromptEn || orig.visualPromptEn),
      },
      rebuiltLines,
    );
  });

    return {
      modeUsed: 'llm',
      project: {
        ...project,
        scriptSummary: String(raw.scriptSummary || project.scriptSummary),
        shots: nextShots,
      },
    };
  }

const AGE_DEFAULT_NAMES: Record<CharacterAgeGroup, { male: string[]; female: string[] }> = {
  child: { male: ['阿宝', '陆小团', '念安', '星儿'], female: ['糖糖', '苏小暖', '朵朵', '念念'] },
  teen: { male: ['陆燃', '顾行舟', '林昼', '江辞'], female: ['林鹿', '夏知栀', '温柠', '沈星遥'] },
  young: { male: ['顾沉', '谢凛', '萧夜', '傅司寒'], female: ['沈清澜', '苏晚', '温浅', '姜昭'] },
  middle: { male: ['陆振川', '萧崇山', '周敬之', '沈国栋'], female: ['林婉仪', '柳如霜', '宋知华', '周夫人'] },
  elder: { male: ['玄霄老祖', '陆太爷', '清虚道长', '顾老爷子'], female: ['林老夫人', '白眉太后', '孟婆婆', '沈奶奶'] },
};

function inferRoleFromText(brief: string, explicit?: CharacterAsset['role']): CharacterAsset['role'] {
  if (explicit) return explicit;
  if (/旁白|解说|narrator/i.test(brief)) return 'narrator';
  if (/反派|恶毒|boss|仇敌|绿茶|阴险|对手|挑衅/i.test(brief)) return 'antagonist';
  if (/主角|男主|女主|圣子|战神|霸总/i.test(brief)) return 'protagonist';
  return 'supporting';
}

function buildOfflineCharacterProfile(
  project: DramaProject,
  input: GenerateCharacterInput,
  existing?: CharacterAsset,
  styleSource?: PipelineStyleSource,
): CharacterAsset {
  const brief = input.brief.trim();
  const styleProfile = buildDramaStyleProfile(project, styleSource);
  const tempChar = {
    name: brief || existing?.name || '新角色',
    bio: brief || existing?.bio || '',
    gender: input.gender && input.gender !== 'auto' ? input.gender : existing?.gender,
    ageGroup: input.ageGroup && input.ageGroup !== 'auto' ? input.ageGroup : undefined,
    visualAnchors: existing?.visualAnchors ?? {
      ageAndBuild: '',
      faceAndHair: '',
      outfit: '',
      signatureItem: '',
      compiledPromptEn: '',
    },
  };

  const inferredGender: CharacterGender =
    input.gender && input.gender !== 'auto'
      ? input.gender
      : inferCharacterGender({
          ...tempChar,
          gender: undefined,
        });
  const inferredAge: CharacterAgeGroup =
    input.ageGroup && input.ageGroup !== 'auto'
      ? input.ageGroup
      : inferCharacterAgeGroup(tempChar);

  const role = inferRoleFromText(brief, input.role ?? existing?.role);
  const ageCfg = CHARACTER_AGE_GROUPS[inferredAge];

  // Extract name if user wrote "名字：..." or short phrase
  const explicitNameMatch = brief.match(/^(?:姓名[:：]?\s*)?([\u4e00-\u9fff]{2,4})(?=[，,：:、\s]|是|，|$)/);
  const fallbackNames = AGE_DEFAULT_NAMES[inferredAge][inferredGender];
  const name =
    existing && !existing.name.startsWith('新角色')
      ? existing.name
      : explicitNameMatch?.[1] && !/岁|儿童|男童|女童|少年|少女|中年|老年|爷爷|奶奶|霸总|反派|道童|老祖/.test(explicitNameMatch[1])
        ? explicitNameMatch[1]
        : fallbackNames[project.characters.length % fallbackNames.length];

  const isPeriodStyle =
    project.visualStyle === 'donghua_3d' ||
    project.visualStyle === 'guofeng_ink' ||
    styleProfile.isXianxia;
  const isCyberStyle = project.visualStyle === 'cyber_noir';

  const ageAndBuild = inferredGender === 'female' ? ageCfg.femaleAgeEn : ageCfg.maleAgeEn;
  const faceAndHair = inferredGender === 'female' ? ageCfg.femaleFaceEn : ageCfg.maleFaceEn;
  const baseOutfit = inferredGender === 'female' ? ageCfg.femaleOutfitEn : ageCfg.maleOutfitEn;
  const outfit = isPeriodStyle
    ? inferredGender === 'female'
      ? 'intricate embroidered Chinese hanfu robes with flowing silk sash'
      : 'layered traditional Chinese xianxia silk robes with brocade trim'
    : isCyberStyle
      ? 'sleek dark neo-noir techwear trench coat with subtle neon trim'
      : baseOutfit;
  const signatureItem = styleProfile.isXianxia
    ? inferredAge === 'elder'
      ? 'jade hair crown, embroidered sect sash and restrained jade pendants'
      : inferredAge === 'child'
        ? 'small jade protective pendant on a woven red-brown cord'
        : 'layered sect robe details, jade belt ornament and subtle embroidered motif'
    : inferredAge === 'elder'
      ? isPeriodStyle
        ? 'carved jade hair ornament and embroidered sash'
        : 'carved sandalwood bracelet and gold reading spectacles'
      : inferredAge === 'child'
        ? 'small age-appropriate pendant on a soft cord'
        : isPeriodStyle
          ? 'engraved bronze pendant and layered fabric accessories'
          : 'minimalist luxury wristwatch or silver signet';

  const defaultEmotion: DialogueEmotion =
    role === 'antagonist'
      ? 'sarcastic'
      : inferredAge === 'child'
        ? 'tender'
        : inferredAge === 'elder'
          ? 'neutral'
          : role === 'protagonist'
            ? 'neutral'
            : 'tender';

  const speakerId =
    inferredGender === 'female' ? ageCfg.defaultFemaleSpeaker : ageCfg.defaultMaleSpeaker;

  const built: CharacterAsset = {
    id: existing?.id ?? `char_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
    name,
    role,
    gender: inferredGender,
    ageGroup: inferredAge,
    bio: brief || existing?.bio || `${ageCfg.label}·${role === 'antagonist' ? '强冲突对手' : '核心人物'}`,
    visualAnchors: {
      ageAndBuild,
      faceAndHair,
      outfit,
      signatureItem,
      compiledPromptEn: `${ageAndBuild}, ${faceAndHair}, wearing ${outfit}, ${signatureItem}`,
    },
    voice: {
      speakerId,
      rate: 1.0,
      defaultEmotion,
      refAudioPath: existing?.voice.refAudioPath,
    },
    referenceImagePath: existing?.referenceImagePath,
    seed: 100000 + Math.floor(Math.random() * 890000),
    locked: existing?.locked ?? true,
  };
  const locked = resolveCharacterLockedVoice(built);
  built.gender = locked.gender;
  built.ageGroup = locked.ageGroup;
  built.voice.speakerId = locked.speakerId;
  built.voice.previewText = buildDefaultVoicePreviewLine(built, project);
  return built;
}

export async function generateCharacterProfile(
  settings: EngineSettings,
  project: DramaProject,
  input: GenerateCharacterInput,
  vram: VramCoordinator,
  abortSignal?: AbortSignal,
  styleSource?: PipelineStyleSource,
): Promise<{
  project: DramaProject;
  character: CharacterAsset;
  modeUsed: 'llm' | 'offline_template';
  warning?: string;
}> {
  const existing = input.existingCharacterId
    ? project.characters.find((c) => c.id === input.existingCharacterId)
    : undefined;
  const offlineFallback = buildOfflineCharacterProfile(
    project,
    input,
    existing,
    styleSource,
  );
  const styleProfile = buildDramaStyleProfile(project, styleSource);
  abortSignal?.throwIfAborted();

  const upsert = (char: CharacterAsset): DramaProject => ({
    ...project,
    characters: existing
      ? project.characters.map((c) => (c.id === existing.id ? char : c))
      : [...project.characters, char],
  });

  if (settings.llm.mode === 'offline_template') {
    return {
      modeUsed: 'offline_template',
      character: offlineFallback,
      project: upsert(offlineFallback),
    };
  }

  const schema = {
    type: 'object',
    required: [
      'name',
      'role',
      'gender',
      'ageGroup',
      'bio',
      'ageAndBuild',
      'faceAndHair',
      'outfit',
      'signatureItem',
      'defaultEmotion',
      'previewText',
    ],
    properties: {
      name: { type: 'string' },
      role: { type: 'string' },
      gender: { type: 'string' },
      ageGroup: { type: 'string' },
      bio: { type: 'string' },
      ageAndBuild: { type: 'string' },
      faceAndHair: { type: 'string' },
      outfit: { type: 'string' },
      signatureItem: { type: 'string' },
      defaultEmotion: { type: 'string' },
      previewText: { type: 'string' },
    },
  };

  try {
    const forcedGenderHint =
      input.gender && input.gender !== 'auto'
        ? `性别必须严格为 ${input.gender}`
        : '根据描述判断性别 (male 或 female)';
    const forcedAgeHint =
      input.ageGroup && input.ageGroup !== 'auto'
        ? `年龄段必须严格为 ${input.ageGroup}`
        : '根据描述判断年龄段: child(6-12岁), teen(13-19岁), young(20-36岁), middle(38-58岁), elder(60岁+)';
    const raw = (await callStructuredChat(
      settings,
      vram,
      'You are an experienced Chinese short-drama casting & character bible designer. Return strict JSON only.',
      `${styleProfile.llmBriefZh}\n用户一句话角色要求：${input.brief || existing?.bio || '立体饱满的配角'}\n${forcedGenderHint}\n${forcedAgeHint}\n请生成完整角色资料：\n1. name、bio（精炼中文人设，15-40字，必须符合上述题材、剧情和当前剧集基调）、previewText（1句14-30字贴合性格年龄情绪的纯中文试听台词，不加角色名前缀或引号）；\n2. ageAndBuild, faceAndHair, outfit, signatureItem 必须用英文精炼描述视觉特征（明确含真实年龄、Chinese boy/girl/man/woman/senior、发型发色、符合本剧世界观的服装、可穿戴身份细节）；不要在 signatureItem 中设计必须手持的武器、法器或独立道具，武器道具会在独立道具页生成。`,
      schema,
      abortSignal,
    )) as Record<string, unknown>;

    const finalGender =
      input.gender && input.gender !== 'auto'
        ? input.gender
        : clampEnum(raw.gender, ['male', 'female'] as const, offlineFallback.gender ?? 'male');
    const finalAgeGroup =
      input.ageGroup && input.ageGroup !== 'auto'
        ? input.ageGroup
        : clampEnum(
            raw.ageGroup,
            ['child', 'teen', 'young', 'middle', 'elder'] as const,
            offlineFallback.ageGroup ?? 'young',
          );
    const name = String(raw.name || offlineFallback.name).trim();
    const bio = String(raw.bio || offlineFallback.bio).trim();
    const faceAndHair = String(raw.faceAndHair || offlineFallback.visualAnchors.faceAndHair).trim();
    const ageAndBuild = ensureChineseAgeAndBuild(
      String(raw.ageAndBuild || offlineFallback.visualAnchors.ageAndBuild),
      name,
      bio,
      faceAndHair,
    );
    const outfit = String(raw.outfit || offlineFallback.visualAnchors.outfit).trim();
    const signatureItem = String(
      raw.signatureItem || offlineFallback.visualAnchors.signatureItem,
    ).trim();

    const merged: CharacterAsset = {
      id: existing?.id ?? offlineFallback.id,
      name,
      role: clampEnum(
        raw.role,
        ['protagonist', 'antagonist', 'supporting', 'narrator'] as const,
        offlineFallback.role,
      ),
      gender: finalGender,
      ageGroup: finalAgeGroup,
      bio,
      visualAnchors: {
        ageAndBuild,
        faceAndHair,
        outfit,
        signatureItem,
        compiledPromptEn: `${ageAndBuild}, ${faceAndHair}, wearing ${outfit}, ${signatureItem}`,
      },
      voice: {
        speakerId:
          finalGender === 'female'
            ? CHARACTER_AGE_GROUPS[finalAgeGroup].defaultFemaleSpeaker
            : CHARACTER_AGE_GROUPS[finalAgeGroup].defaultMaleSpeaker,
        rate: 1.0,
        defaultEmotion: clampEnum(raw.defaultEmotion, VALID_EMOTIONS, offlineFallback.voice.defaultEmotion),
        refAudioPath: existing?.voice.refAudioPath,
      },
      referenceImagePath: existing?.referenceImagePath,
      seed: 100000 + Math.floor(Math.random() * 890000),
      locked: existing?.locked ?? true,
    };

    const locked = resolveCharacterLockedVoice(merged);
    merged.voice.speakerId = locked.speakerId;
    merged.voice.previewText =
      cleanDialogueText(raw.previewText) || buildDefaultVoicePreviewLine(merged, project);

    return { modeUsed: 'llm', character: merged, project: upsert(merged) };
  } catch (err) {
    if (
      abortSignal?.aborted ||
      (err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message)))
    ) {
      throw err;
    }
    return {
      modeUsed: 'offline_template',
      warning: `AI 生成角色已自动使用本地档案库补全（${err instanceof Error ? err.message : '未连接 LLM'}）`,
      character: offlineFallback,
      project: upsert(offlineFallback),
    };
  }
}

export async function generateCharacterPreviewLine(
  settings: EngineSettings,
  project: DramaProject,
  character: CharacterAsset,
  vram: VramCoordinator,
  variantIndex = 1,
  abortSignal?: AbortSignal,
): Promise<{
  project: DramaProject;
  previewText: string;
  modeUsed: 'llm' | 'offline_template';
}> {
  const fallback = buildDefaultVoicePreviewLine(character, project, variantIndex);
  const saveWithLine = (line: string): DramaProject => ({
    ...project,
    characters: project.characters.map((c) =>
      c.id === character.id ? { ...c, voice: { ...c.voice, previewText: line } } : c,
    ),
  });

  if (settings.llm.mode === 'offline_template') {
    return { modeUsed: 'offline_template', previewText: fallback, project: saveWithLine(fallback) };
  }

  try {
    const ageLabel = CHARACTER_AGE_GROUPS[inferCharacterAgeGroup(character)].label;
    const genderLabel = inferCharacterGender(character) === 'female' ? '女' : '男';
    const raw = (await callStructuredChat(
      settings,
      vram,
      'You are a Chinese short-drama dialogue writer. Output strict JSON with one single natural Mandarin audition line.',
      `剧名：《${project.title}》\n剧情：${project.scriptSummary || project.logline}\n角色：${character.name}（${genderLabel}，${ageLabel}，角色人设：${character.bio}，默认情绪：${character.voice.defaultEmotion}）\n当前已有试听句：${character.voice.previewText || '无'}\n请写一句新的 14～30 字纯中文试听台词（严禁加角色名前缀或引号，口语感强、符合年龄与性格，适合直接配音试听）。`,
      {
        type: 'object',
        required: ['previewText'],
        properties: { previewText: { type: 'string' } },
      },
      abortSignal,
    )) as { previewText?: string };

    const line = cleanDialogueText(raw.previewText) || fallback;
    return { modeUsed: 'llm', previewText: line, project: saveWithLine(line) };
  } catch {
    return { modeUsed: 'offline_template', previewText: fallback, project: saveWithLine(fallback) };
  }
}
