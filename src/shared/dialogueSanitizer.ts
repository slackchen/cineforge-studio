import type { CharacterAsset, DialogueEmotion, ShotDialogueLine, ShotItem } from './types';

export function getShotDialogueLines(
  shot: Pick<ShotItem, 'dialogue' | 'dialogueLines'>,
): ShotDialogueLine[] {
  if (Array.isArray(shot.dialogueLines) && shot.dialogueLines.length > 0) {
    return shot.dialogueLines;
  }
  if (shot.dialogue && shot.dialogue.text?.trim()) {
    return [
      {
        id: 'line_1',
        speakerId: shot.dialogue.speakerId,
        speakerName: shot.dialogue.speakerName,
        text: shot.dialogue.text,
        emotion: shot.dialogue.emotion,
        audioPath: shot.dialogue.audioPath,
        audioDurationSec: shot.dialogue.audioDurationSec,
      },
    ];
  }
  return [];
}

export function syncShotDialogueFields(shot: ShotItem, lines: ShotDialogueLine[]): ShotItem {
  const nonEmpty = lines.filter((l) => l.text.trim().length > 0 || lines.length === 1);
  if (nonEmpty.length === 0) {
    return {
      ...shot,
      dialogue: undefined,
      dialogueLines: undefined,
    };
  }
  const first = nonEmpty[0];
  return {
    ...shot,
    dialogue: {
      speakerId: first.speakerId,
      speakerName: first.speakerName,
      text: first.text,
      emotion: first.emotion,
      audioPath: first.audioPath,
      audioDurationSec: first.audioDurationSec,
    },
    dialogueLines: nonEmpty,
  };
}

const STAGE_BRACKET_RE = /[（(【\[][^）)\]】]{1,28}[）)\]】]/g;

const EMOTION_CUE_RULES: Array<[RegExp, DialogueEmotion]> = [
  [/低声|低语|轻声|耳语|悄悄|小声|默念|whisper/i, 'whisper'],
  [/震惊|惊恐|惊愕|骇然|不可置信|惊呼|吃惊|惶恐|怔住|shocked/i, 'shocked'],
  [/怒|愤怒|怒斥|厉声|咆哮|嘶吼|咬牙|喝道|生气|暴怒|angry/i, 'angry'],
  [/冷笑|嘲讽|嗤笑|不屑|讥讽|轻蔑|嘲弄|阴阳|sarcastic/i, 'sarcastic'],
  [/悲|伤心|哭|哽咽|落泪|绝望|低落|难过|惨然|sad/i, 'sad'],
  [/温柔|轻柔|深情|柔声|安抚|宠溺|微笑|含笑|tender/i, 'tender'],
];

const QUOTE_PAIRS: Array<[string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
];

function stripOuterQuotes(text: string): string {
  let out = text.trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [open, close] of QUOTE_PAIRS) {
      if (out.length >= 2 && out.startsWith(open) && out.endsWith(close)) {
        out = out.slice(open.length, -close.length).trim();
        changed = true;
      }
    }
  }
  return out;
}

/**
 * Strips all parenthetical / bracketed stage directions (e.g. `（低声）`, `(震惊)`, `[冷笑]`, `【愤怒】`)
 * from spoken dialogue lines so they are never read aloud by TTS or shown in subtitles.
 */
export function stripStageDirections(raw: string): string {
  if (!raw) return '';
  let prev = '';
  let cur = String(raw);
  while (cur !== prev) {
    prev = cur;
    cur = cur.replace(STAGE_BRACKET_RE, ' ');
  }
  return cur
    .replace(/^[（(【\[][^）)\]】\n]{1,14}[）)\]】]\s*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([，。！？；：、,.!?])/g, '$1')
    .trim();
}

function inferEmotionFromBracketText(bracketInner: string): DialogueEmotion | null {
  for (const [re, emotion] of EMOTION_CUE_RULES) {
    if (re.test(bracketInner)) return emotion;
  }
  return null;
}

export function extractEmotionAndCleanDialogue(
  raw: unknown,
  fallbackEmotion: DialogueEmotion = 'neutral',
): {
  text: string;
  emotion: DialogueEmotion;
  explicitSpeakerName?: string;
} {
  if (typeof raw !== 'string') {
    return { text: '', emotion: fallbackEmotion };
  }

  let working = raw.trim();
  if (!working) return { text: '', emotion: fallbackEmotion };

  // Extract emotion cues embedded inside any stage brackets before stripping them
  let detectedEmotion: DialogueEmotion = fallbackEmotion;
  const matches = working.matchAll(STAGE_BRACKET_RE);
  for (const m of matches) {
    const inferred = inferEmotionFromBracketText(m[0]);
    if (inferred && (detectedEmotion === 'neutral' || inferred !== 'neutral')) {
      detectedEmotion = inferred;
      break;
    }
  }

  // Extract optional explicit leading speaker prefix (e.g., "林默（低声）：..." or "（低声）林默：...")
  let explicitSpeakerName: string | undefined;
  const prefixRe =
    /^(?:[（(【\[][^）)\]】]{1,20}[）)\]】]\s*)*([A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff·]{0,11})(?:\s*[（(【\[][^）)\]】]{1,14}[）)\]】])?\s*[:：]\s*(.+)$/s;
  const prefixMatch = working.match(prefixRe);
  if (prefixMatch?.[1] && prefixMatch[2]) {
    const cand = prefixMatch[1].trim();
    if (!/^(?:提示|时间|地点|场景|画面|备注|字幕|旁白备注)$/.test(cand)) {
      explicitSpeakerName = cand;
      working = prefixMatch[2].trim();
    }
  }

  working = stripStageDirections(working);
  working = stripOuterQuotes(working);

  // One more pass in case quotes wrapped another "姓名：" or "(动作)"
  const nestedPrefix = working.match(
    /^([A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff·]{0,11})\s*[:：]\s*(.+)$/s,
  );
  if (nestedPrefix?.[1] && nestedPrefix[2]) {
    if (!explicitSpeakerName) explicitSpeakerName = nestedPrefix[1].trim();
    working = stripOuterQuotes(stripStageDirections(nestedPrefix[2]));
  }

  return {
    text: working.trim(),
    emotion: detectedEmotion,
    explicitSpeakerName,
  };
}

export function splitMultiSpeakerDialogue(
  rawDialogue: unknown,
  characters: CharacterAsset[],
): Array<{ speakerName?: string; rawLine: string }> {
  if (typeof rawDialogue !== 'string') return [];
  const trimmed = rawDialogue.trim();
  if (!trimmed) return [];

  const validNames = new Set(characters.map((c) => c.name.trim()).filter(Boolean));
  validNames.add('旁白');

  // Split multi-line dialogue first
  const lines = trimmed
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  // If single line contains inline "。林默：..." turns, insert split markers before known speakers
  const expandedLines: string[] = [];
  if (lines.length === 1 && validNames.size > 0) {
    const escapedNames = Array.from(validNames)
      .sort((a, b) => b.length - a.length)
      .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const inlineSplitRe = new RegExp(
      `([。！？!?…」』"])\\s*(?=(?:${escapedNames.join('|')})(?:\\s*[（(][^）)]{1,12}[）)])?\\s*[:：])`,
      'g',
    );
    const segmented = lines[0].replace(inlineSplitRe, '$1\n').split('\n').map((s) => s.trim()).filter(Boolean);
    expandedLines.push(...segmented);
  } else {
    expandedLines.push(...lines);
  }

  const parsedTurns: Array<{ speakerName?: string; rawLine: string }> = [];
  for (const seg of expandedLines) {
    const extracted = extractEmotionAndCleanDialogue(seg, 'neutral');
    parsedTurns.push({
      speakerName: extracted.explicitSpeakerName,
      rawLine: seg,
    });
  }

  const distinctSpeakers = new Set(
    parsedTurns
      .map((t) => t.speakerName)
      .filter((n): n is string => Boolean(n && validNames.has(n))),
  );
  if (parsedTurns.length >= 2 && distinctSpeakers.size >= 2) {
    return parsedTurns;
  }
  return [{ rawLine: trimmed }];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchCharacterByToken(token: string | undefined, characters: CharacterAsset[]): CharacterAsset | undefined {
  const clean = token?.trim();
  if (!clean) return undefined;
  return (
    characters.find((c) => c.id === clean) ??
    characters.find((c) => c.id.toLowerCase() === clean.toLowerCase()) ??
    characters.find((c) => c.name === clean) ??
    characters.find((c) => clean.includes(c.name) || c.name.includes(clean))
  );
}

function isAddressedAsVocative(text: string, candidateName: string): boolean {
  const clean = stripStageDirections(text).trim();
  if (!clean || !candidateName) return false;
  const escaped = escapeRegExp(candidateName);
  // e.g. "温乔，我需要你帮忙" / "温乔，你必须知道真相" / "喂，温乔！" / "...，温乔。"
  const leadingVocative = new RegExp(
    `^(?:喂[，,、\\s]*)?${escaped}(?:[，,！!？?、\\s]|啊|呀|呐|你|快|别|听)`,
  );
  const trailingVocative = new RegExp(`[，,、\\s]${escaped}[！!？?。.]?$`);
  return leadingVocative.test(clean) || trailingVocative.test(clean);
}

function scoreSpeakerInContext(
  char: CharacterAsset,
  title: string,
  visualDesc: string,
  cleanedText: string,
  shotCharacterIds: string[],
): number {
  let score = 0;
  const escaped = escapeRegExp(char.name);
  if (!escaped) return 0;

  if (isAddressedAsVocative(cleanedText, char.name)) {
    score -= 25;
  }

  // Direct speaking / explanatory verbs or subject appearance in shot title
  if (new RegExp(`${escaped}(?:登场|解释|开口|冷笑|怒斥|质问|回应|反击|警告|告白|独白)`).test(title)) {
    score += 12;
  } else if (title.includes(char.name)) {
    score += 5;
  }

  // Visual description acting/speaking subject analysis (skip solo bonus on shared "A和B..." descriptions)
  if (visualDesc) {
    const trimmedDesc = visualDesc.replace(/^镜头(?:缓缓)?(?:切到|切换到|转向|拉近|扫过|聚焦(?:在|于)?)\s*[^，。]{0,12}[，,]?\s*/, '');
    const isJointSubject = new RegExp(`^${escaped}\\s*(?:和|与|同)`).test(trimmedDesc);
    if (trimmedDesc.startsWith(char.name) && !isJointSubject) {
      score += 6;
    }
    if (
      new RegExp(
        `${escaped}[^。；]{0,24}(?:说|道|问|答|解释|开口|低声|轻声|冷笑|喝道|怒斥|喊|低语|宣布|质问|递上|走上前|站起身|走进)`,
      ).test(visualDesc)
    ) {
      score += 10;
    }
    if (new RegExp(`(?:向|对|朝|看着|走向|走到|对着)${escaped}`).test(visualDesc)) {
      score -= 6;
    }
  }

  // Prefer non-excluded character listed earlier in shot.characterIds
  const posInShot = shotCharacterIds.indexOf(char.id);
  if (posInShot === 0) score += 3;
  else if (posInShot > 0) score += 1;

  return score;
}

export function resolveVerifiedShotSpeaker(params: {
  rawSpeakerId?: string;
  rawSpeakerName?: string;
  explicitPrefixSpeaker?: string;
  cleanedText: string;
  title: string;
  visualDescriptionZh: string;
  shotCharacterIds: string[];
  characters: CharacterAsset[];
  forceReverify?: boolean;
}): {
  speakerId: string;
  speakerName: string;
  isNarrator: boolean;
  corrected: boolean;
} {
  const {
    rawSpeakerId,
    rawSpeakerName,
    explicitPrefixSpeaker,
    cleanedText,
    title,
    visualDescriptionZh,
    shotCharacterIds,
    characters,
    forceReverify = false,
  } = params;

  const prefixChar = matchCharacterByToken(explicitPrefixSpeaker, characters);
  if (prefixChar) {
    const prevMatched = matchCharacterByToken(rawSpeakerId, characters);
    return {
      speakerId: prefixChar.id,
      speakerName: prefixChar.name,
      isNarrator: false,
      corrected: prevMatched?.id !== prefixChar.id,
    };
  }
  if (explicitPrefixSpeaker === '旁白') {
    return {
      speakerId: 'narrator',
      speakerName: '旁白',
      isNarrator: true,
      corrected: rawSpeakerId !== 'narrator',
    };
  }

  const isExplicitNarrator =
    rawSpeakerId === 'narrator' || rawSpeakerName === '旁白';
  if (isExplicitNarrator && !forceReverify) {
    return {
      speakerId: 'narrator',
      speakerName: '旁白',
      isNarrator: true,
      corrected: false,
    };
  }

  const rawMatched =
    matchCharacterByToken(rawSpeakerId, characters) ??
    matchCharacterByToken(rawSpeakerName, characters);

  const pickBestByContext = (excludeId?: string): CharacterAsset | undefined => {
    const pool = characters.filter((c) => c.id !== excludeId);
    if (pool.length === 0) return characters[0];
    let best = pool[0];
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const cand of pool) {
      const s = scoreSpeakerInContext(cand, title, visualDescriptionZh, cleanedText, shotCharacterIds);
      if (s > bestScore) {
        bestScore = s;
        best = cand;
      }
    }
    return best;
  };

  // Case A: Missing or invalid speaker from LLM -> infer from context instead of defaulting blindly to characters[0]
  if (!rawMatched && !isExplicitNarrator) {
    const inferred = pickBestByContext();
    if (inferred) {
      return {
        speakerId: inferred.id,
        speakerName: inferred.name,
        isNarrator: false,
        corrected: true,
      };
    }
    return { speakerId: 'narrator', speakerName: '旁白', isNarrator: true, corrected: false };
  }

  // Case B: Self-addressing contradiction ("温乔，我需要你帮忙" assigned to speaker 温乔)
  if (rawMatched && characters.length >= 2 && isAddressedAsVocative(cleanedText, rawMatched.name)) {
    const better = pickBestByContext(rawMatched.id);
    if (better && better.id !== rawMatched.id) {
      return {
        speakerId: better.id,
        speakerName: better.name,
        isNarrator: false,
        corrected: true,
      };
    }
  }

  // Case C: Overwhelming context contradiction OR forceReverify during collapsed single-speaker recovery
  if (characters.length >= 2 && rawMatched) {
    const currentScore = scoreSpeakerInContext(
      rawMatched,
      title,
      visualDescriptionZh,
      cleanedText,
      shotCharacterIds,
    );
    const best = pickBestByContext();
    if (best && best.id !== rawMatched.id) {
      const bestScore = scoreSpeakerInContext(
        best,
        title,
        visualDescriptionZh,
        cleanedText,
        shotCharacterIds,
      );
      const threshold = forceReverify ? 5 : 12;
      if (bestScore >= currentScore + threshold) {
        return {
          speakerId: best.id,
          speakerName: best.name,
          isNarrator: false,
          corrected: true,
        };
      }
    }
  }

  if (rawMatched) {
    return {
      speakerId: rawMatched.id,
      speakerName: rawMatched.name,
      isNarrator: false,
      corrected: false,
    };
  }

  return { speakerId: 'narrator', speakerName: '旁白', isNarrator: true, corrected: false };
}

/**
 * Repairs legacy or LLM-collapsed shots in one pass (covering single-line and multi-turn `dialogueLines`):
 * 1) Strips any `(...)` / `（...）` / `【...】` stage directions & updates emotion.
 * 2) Fixes vocative / prefix / action-subject contradictions on every turn.
 * 3) If >= 3 dialogue turns all share the exact same character despite >= 2 characters existing,
 *    re-evaluates turns with strong contextual evidence for another character.
 */
export function repairCollapsedSpeakersAcrossShots(
  shots: ShotItem[],
  characters: CharacterAsset[],
): { shots: ShotItem[]; fixedCount: number } {
  if (shots.length === 0) return { shots, fixedCount: 0 };

  let fixedCount = 0;

  const initialLines = shots.flatMap((s) => getShotDialogueLines(s).filter((l) => Boolean(l.text?.trim())));
  const initialDistinct = new Set(initialLines.map((l) => l.speakerId));
  const initiallyCollapsed =
    characters.length >= 2 && initialLines.length >= 3 && initialDistinct.size === 1;

  // Pass 1: clean brackets, extract emotions, resolve direct prefix & vocative/context contradictions across all lines
  const pass1 = shots.map((shot) => {
    const rawLines = getShotDialogueLines(shot);
    if (rawLines.length === 0) return shot;

    let nextCharacterIds = [...shot.characterIds];
    const nextLines: ShotDialogueLine[] = rawLines.map((orig) => {
      const cleaned = extractEmotionAndCleanDialogue(orig.text, orig.emotion);
      const verified = resolveVerifiedShotSpeaker({
        rawSpeakerId: orig.speakerId,
        rawSpeakerName: orig.speakerName,
        explicitPrefixSpeaker: cleaned.explicitSpeakerName,
        cleanedText: cleaned.text,
        title: shot.title,
        visualDescriptionZh: shot.visualDescriptionZh,
        shotCharacterIds: nextCharacterIds,
        characters,
        forceReverify: initiallyCollapsed,
      });

      const textChanged = cleaned.text !== orig.text;
      const speakerChanged = verified.speakerId !== orig.speakerId;
      const emotionChanged = cleaned.emotion !== orig.emotion;
      if (textChanged || speakerChanged || emotionChanged) {
        fixedCount++;
      }

      if (
        !verified.isNarrator &&
        characters.some((c) => c.id === verified.speakerId) &&
        !nextCharacterIds.includes(verified.speakerId)
      ) {
        nextCharacterIds = [...nextCharacterIds, verified.speakerId];
      }

      return {
        ...orig,
        speakerId: verified.speakerId,
        speakerName: verified.speakerName,
        text: cleaned.text,
        emotion: cleaned.emotion,
        audioPath: textChanged || speakerChanged ? undefined : orig.audioPath,
        audioDurationSec: textChanged || speakerChanged ? undefined : orig.audioDurationSec,
      };
    });

    return syncShotDialogueFields({ ...shot, characterIds: nextCharacterIds }, nextLines);
  });

  // Pass 2: check if dialogue still collapsed to a single character across >= 3 lines
  const remainingLines = pass1.flatMap((s) => getShotDialogueLines(s).filter((l) => Boolean(l.text?.trim())));
  const distinctSpeakers = new Set(remainingLines.map((l) => l.speakerId));

  if (characters.length >= 2 && remainingLines.length >= 3 && distinctSpeakers.size === 1) {
    const pass2 = pass1.map((shot) => {
      const lines = getShotDialogueLines(shot);
      if (lines.length === 0) return shot;
      let changedInShot = false;
      const verifiedLines = lines.map((line) => {
        const verified = resolveVerifiedShotSpeaker({
          rawSpeakerId: line.speakerId,
          rawSpeakerName: line.speakerName,
          cleanedText: line.text,
          title: shot.title,
          visualDescriptionZh: shot.visualDescriptionZh,
          shotCharacterIds: shot.characterIds,
          characters,
          forceReverify: true,
        });
        if (verified.speakerId !== line.speakerId) {
          fixedCount++;
          changedInShot = true;
          return {
            ...line,
            speakerId: verified.speakerId,
            speakerName: verified.speakerName,
            audioPath: undefined,
            audioDurationSec: undefined,
          };
        }
        return line;
      });
      return changedInShot ? syncShotDialogueFields(shot, verifiedLines) : shot;
    });
    return { shots: pass2, fixedCount };
  }

  return { shots: pass1, fixedCount };
}
