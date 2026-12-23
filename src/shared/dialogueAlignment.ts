import type { DialogueAlignmentCue, ShotDialogueLine } from './types';

export interface TimedSubtitleCue {
  startSec: number;
  endSec: number;
  speakerName?: string;
  text: string;
  lineId?: string;
  timingSource?: 'native' | 'estimate' | 'override';
}

/** 去掉空白、标点和表情符号后再比较，避免 ASR 漏标点导致匹配失败。 */
export function normalizeDialogueText(text: string): string {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/[\s\p{P}\p{S}]/gu, '')
    .toLowerCase();
}

function longestCommonSubsequenceRatio(a: string, b: string): number {
  if (!a || !b) return 0;
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const lcs = dp[a.length][b.length];
  return lcs / Math.max(a.length, b.length);
}

function dialogueSimilarity(asrText: string, scriptText: string): number {
  const a = normalizeDialogueText(asrText);
  const b = normalizeDialogueText(scriptText);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) {
    return Math.min(1, Math.min(a.length, b.length) / Math.max(a.length, b.length) + 0.12);
  }
  return longestCommonSubsequenceRatio(a, b);
}

interface ScriptMatch {
  index: number;
  score: number;
}

function sharesScriptCharacter(asrText: string, scriptText: string): boolean {
  const asr = normalizeDialogueText(asrText);
  const script = normalizeDialogueText(scriptText);
  if (!asr || !script) return false;
  // 中文 ASR 常把句首口吃/断句识别成很短的残片（如“陆离这”）。
  // 只要求相邻残片与剧本共享一个实际字符，时间邻近性由调用方限制。
  return Array.from(asr).some((char) => script.includes(char));
}

function bestScriptMatch(text: string, scriptLines: ShotDialogueLine[]): ScriptMatch | undefined {
  let best: ScriptMatch | undefined;
  scriptLines.forEach((line, index) => {
    const score = dialogueSimilarity(text, line.text);
    if (!best || score > best.score) best = { index, score };
  });
  return best && best.score >= 0.34 ? best : undefined;
}

/**
 * ASR 负责“什么时候说”，剧本负责“说的是什么”。
 * 当识别片段与剧本句匹配时，用剧本原文修正 ASR 错字、标点和说话人。
 */
export function correctAlignmentWithScript(
  cues: DialogueAlignmentCue[],
  scriptLines: ShotDialogueLine[],
): DialogueAlignmentCue[] {
  const validCues = cues.filter((cue) => cue.text.trim() && Number.isFinite(cue.startSec) && Number.isFinite(cue.endSec));
  if (scriptLines.length === 0) return validCues;

  const matches = validCues.map((cue, index) => {
    // 句数一致时按顺序优先，避免相似台词互相抢匹配。
    if (validCues.length === scriptLines.length) {
      const score = dialogueSimilarity(cue.text, scriptLines[index].text);
      if (score >= 0.24) return { index, score };
    }
    return bestScriptMatch(cue.text, scriptLines);
  });

  const groups: Array<{ start: number; end: number; matchIndex?: number; cues: DialogueAlignmentCue[] }> = [];
  validCues.forEach((cue, i) => {
    const matchIndex = matches[i]?.index;
    const last = groups[groups.length - 1];
    // 同一句剧本可能被 H3 的停顿或 ASR 断句拆成多个片段（例如“我……不服”）。
    // 只要相邻片段命中同一条剧本行，就合并为一条字幕，不按固定停顿阈值切断。
    if (last && matchIndex !== undefined && matchIndex === last.matchIndex) {
      last.end = Math.max(last.end, cue.endSec);
      last.cues.push(cue);
      return;
    }
    groups.push({
      start: cue.startSec,
      end: cue.endSec,
      matchIndex,
      cues: [cue],
    });
  });

  // H3 偶发把呼吸、音乐或音效误识别成短词（例如“云阙”）。工程已有剧本时，
  // 只输出能与剧本匹配的片段；但与命中片段紧邻、且共享字符的口吃/断句残片应并回同一句，
  // 避免字幕开始时间被 ASR 的低相似度断句整体推后。
  const mergedAdjacentFragments: typeof groups = [];
  for (const group of groups) {
    const last = mergedAdjacentFragments[mergedAdjacentFragments.length - 1];
    const scriptForGroup =
      group.matchIndex === undefined ? undefined : scriptLines[group.matchIndex];

    if (
      group.matchIndex === undefined &&
      last?.matchIndex !== undefined &&
      group.start - last.end <= 0.45 &&
      group.end - group.start <= 3.5 &&
      sharesScriptCharacter(
        group.cues.map((cue) => cue.text).join(''),
        scriptLines[last.matchIndex].text,
      )
    ) {
      last.end = Math.max(last.end, group.end);
      last.cues.push(...group.cues);
      continue;
    }

    if (
      group.matchIndex !== undefined &&
      last?.matchIndex === undefined &&
      last &&
      group.start - last.end <= 0.45 &&
      last.end - last.start <= 3.5 &&
      sharesScriptCharacter(
        last.cues.map((cue) => cue.text).join(''),
        scriptForGroup?.text ?? '',
      )
    ) {
      group.start = Math.min(group.start, last.start);
      group.cues.unshift(...last.cues);
      mergedAdjacentFragments.pop();
    }

    mergedAdjacentFragments.push(group);
  }

  const hasScriptMatch = mergedAdjacentFragments.some((group) => group.matchIndex !== undefined);
  const acceptedGroups = hasScriptMatch
    ? mergedAdjacentFragments.filter((group) => group.matchIndex !== undefined)
    : mergedAdjacentFragments;

  return acceptedGroups.map((group) => {
    const script = group.matchIndex === undefined ? undefined : scriptLines[group.matchIndex];
    const confidenceValues = group.cues
      .map((cue) => cue.confidence)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    return {
      startSec: Math.min(...group.cues.map((cue) => cue.startSec)),
      endSec: Math.max(...group.cues.map((cue) => cue.endSec)),
      text: script?.text.trim() || group.cues.map((cue) => cue.text.trim()).join(''),
      speakerName: script?.speakerName || group.cues.find((cue) => cue.speakerName)?.speakerName,
      lineId: script?.id,
      confidence:
        confidenceValues.length > 0
          ? confidenceValues.reduce((sum, value) => sum + value, 0) / confidenceValues.length
          : undefined,
    };
  });
}

/** 去掉越界/过短片段，并按源媒体时长收口，避免字幕超出视频末尾。 */
export function clampAlignmentCues(
  cues: DialogueAlignmentCue[],
  sourceDurationSec = 0,
): DialogueAlignmentCue[] {
  const duration = sourceDurationSec > 0 ? sourceDurationSec : Number.POSITIVE_INFINITY;
  return cues
    .map((cue) => {
      const startSec = Math.max(0, Math.min(cue.startSec, duration));
      const endSec = Math.max(startSec, Math.min(cue.endSec, duration));
      return { ...cue, startSec, endSec };
    })
    .filter((cue) => cue.endSec - cue.startSec >= 0.08)
    .sort((a, b) => a.startSec - b.startSec);
}

/**
 * 将 take 本地时间戳转换为整片时间轴时间。
 * timelineStartSec 已包含转场重叠偏移；timelineDurationSec 是该镜在时间轴上的有效时长。
 */
export interface PreviewLineTimingOverride {
  /** 外部 TTS/上传配音的实际时长；缺失时按剧本估算。 */
  durationSec?: number;
  /** 相对 ASR 原生口型窗口（或顺序估算起点）的偏移。 */
  dubOffsetSec?: number;
}

/**
 * 构造单镜本地时间轴字幕。剪辑台预览与 FFmpeg 导出共用同一套 ASR/估算规则，
 * 避免预览按“当前镜头”常显，而成片按真实说话区间显隐。
 */
export function buildLocalShotSubtitleCues(params: {
  lines: ShotDialogueLine[];
  alignment?: { cues?: DialogueAlignmentCue[] } | null;
  leadInSec?: number;
  lineGapSec?: number;
  overrides?: Record<string, PreviewLineTimingOverride | undefined>;
}): TimedSubtitleCue[] {
  const leadInSec = params.leadInSec ?? 0.14;
  const lineGapSec = params.lineGapSec ?? 0.28;
  const scriptLines = params.lines.filter((line) => line.text.trim());
  const nativeCues = params.alignment?.cues?.length
    ? clampAlignmentCues(correctAlignmentWithScript(params.alignment.cues, scriptLines))
    : [];
  const cueByLineId = new Map(
    nativeCues.filter((cue) => cue.lineId).map((cue) => [cue.lineId as string, cue]),
  );

  const cues: TimedSubtitleCue[] = [];
  const overriddenLineIds = new Set<string>();
  let cursor = leadInSec;

  for (const line of scriptLines) {
    const nativeCue = cueByLineId.get(line.id);
    const override = params.overrides?.[line.id];
    const durationSec = Math.max(
      0.45,
      override?.durationSec ?? line.audioDurationSec ?? Math.max(1.8, line.text.length / 4.2),
    );
    const dubOffsetSec = override?.dubOffsetSec ?? line.dubOffsetSec ?? 0;

    if (override) {
      overriddenLineIds.add(line.id);
      const windowStart = nativeCue
        ? nativeCue.startSec + dubOffsetSec
        : cursor + dubOffsetSec;
      const startSec = Math.max(0.03, windowStart - 0.04);
      const endSec = windowStart + durationSec + 0.12;
      if (endSec > startSec + 0.05) {
        cues.push({
          startSec,
          endSec,
          text: line.text,
          speakerName: line.speakerName,
          lineId: line.id,
          timingSource: 'override',
        });
      }
    } else if (nativeCues.length === 0) {
      const startSec = Math.max(0.05, cursor - 0.04);
      const endSec = cursor + durationSec + 0.12;
      if (endSec > startSec + 0.05) {
        cues.push({
          startSec,
          endSec,
          text: line.text,
          speakerName: line.speakerName,
          lineId: line.id,
          timingSource: 'estimate',
        });
      }
    }

    cursor += durationSec + lineGapSec;
  }

  if (nativeCues.length > 0) {
    for (const cue of nativeCues) {
      if (cue.lineId && overriddenLineIds.has(cue.lineId)) continue;
      if (cue.endSec <= cue.startSec + 0.05 || !cue.text.trim()) continue;
      cues.push({
        startSec: cue.startSec,
        endSec: cue.endSec,
        text: cue.text,
        speakerName: cue.speakerName,
        lineId: cue.lineId,
        timingSource: 'native',
      });
    }
  }

  return cues.sort((a, b) => a.startSec - b.startSec);
}

export function resolveNativeTimelineCues(params: {
  cues: DialogueAlignmentCue[];
  scriptLines: ShotDialogueLine[];
  sourceDurationSec?: number;
  timelineStartSec: number;
  timelineDurationSec: number;
  totalDurationSec?: number;
}): TimedSubtitleCue[] {
  const corrected = correctAlignmentWithScript(params.cues, params.scriptLines);
  const clamped = clampAlignmentCues(corrected, params.sourceDurationSec);
  const timelineEnd =
    params.timelineStartSec + Math.max(0.1, params.timelineDurationSec);
  const totalEnd =
    params.totalDurationSec && params.totalDurationSec > 0
      ? Math.min(timelineEnd, params.totalDurationSec)
      : timelineEnd;

  return clamped
    .map((cue) => {
      const startSec = params.timelineStartSec + cue.startSec;
      const endSec = Math.min(params.timelineStartSec + cue.endSec, totalEnd);
      return {
        startSec: Math.max(0, startSec),
        endSec,
        speakerName: cue.speakerName,
        text: cue.text,
        lineId: cue.lineId,
      };
    })
    .filter((cue) => cue.endSec > cue.startSec + 0.05 && cue.text.trim());
}

export interface AsrTokenTimestamp {
  token: string;
  startSec: number;
  endSec?: number;
}

/**
 * 从 sherpa-onnx-offline.exe 的 stdout/stderr 文本中提取识别结果 JSON（忽略日志前缀行）。
 */
export function parseSherpaOfflineOutput(
  rawOutput: string,
): { text: string; tokens: AsrTokenTimestamp[] } | null {
  const lines = String(rawOutput ?? '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith('{') || !line.endsWith('}')) continue;
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (typeof parsed.text !== 'string') continue;
      const rawTokens = Array.isArray(parsed.tokens) ? parsed.tokens : [];
      const rawTimestamps = Array.isArray(parsed.timestamps) ? parsed.timestamps : [];
      const rawDurations = Array.isArray(parsed.durations) ? parsed.durations : [];
      const pairCount = Math.min(rawTokens.length, rawTimestamps.length);
      const tokens: AsrTokenTimestamp[] = [];
      for (let k = 0; k < pairCount; k++) {
        const token = String(rawTokens[k] ?? '');
        const startSec = Number(rawTimestamps[k]);
        if (!Number.isFinite(startSec)) continue;
        const dur = Number(rawDurations[k]);
        const endSec = Number.isFinite(dur) && dur > 0 ? startSec + dur : undefined;
        tokens.push({ token, startSec: Math.max(0, startSec), endSec });
      }
      return {
        text: parsed.text.replace(/<\|[^|>]+\|>/g, '').trim(),
        tokens,
      };
    } catch {
      // 继续尝试上一行。
    }
  }
  return null;
}

interface TimedAsrChar {
  ch: string;
  startSec: number;
  endSec: number;
}

function longestContiguousCluster(
  indices: number[],
  asrChars: TimedAsrChar[],
  maxGapSec = 1.8,
): number[] {
  if (indices.length <= 1) return indices;
  const sorted = [...indices].sort((a, b) => a - b);
  let bestCluster: number[] = [sorted[0]];
  let current: number[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = asrChars[sorted[i - 1]];
    const curr = asrChars[sorted[i]];
    if (curr.startSec - prev.endSec <= maxGapSec) {
      current.push(sorted[i]);
    } else {
      if (current.length > bestCluster.length) bestCluster = current;
      current = [sorted[i]];
    }
  }
  if (current.length > bestCluster.length) bestCluster = current;
  return bestCluster;
}

function buildTimedAsrChars(
  tokens: AsrTokenTimestamp[],
  mediaDurationSec: number,
): TimedAsrChar[] {
  const durCap = mediaDurationSec > 0 ? mediaDurationSec : Number.POSITIVE_INFINITY;
  const rawValid: Array<{ norm: string; startSec: number; endSec?: number }> = [];

  for (const item of tokens) {
    const stripped = String(item.token ?? '').replace(/<\|[^|>]+\|>/g, '');
    const norm = normalizeDialogueText(stripped);
    if (!norm || !Number.isFinite(item.startSec)) continue;
    rawValid.push({
      norm,
      startSec: Math.max(0, Math.min(durCap, item.startSec)),
      endSec:
        typeof item.endSec === 'number' && Number.isFinite(item.endSec) && item.endSec > item.startSec
          ? Math.min(durCap, item.endSec)
          : undefined,
    });
  }

  const chars: TimedAsrChar[] = [];
  for (let i = 0; i < rawValid.length; i++) {
    const item = rawValid[i];
    const nextStart = rawValid[i + 1]?.startSec;
    const defaultEnd =
      nextStart !== undefined
        ? Math.max(item.startSec + 0.04, Math.min(nextStart, item.startSec + 0.35))
        : Math.min(durCap, item.startSec + 0.28);
    const spanEnd = item.endSec !== undefined ? Math.max(item.startSec + 0.04, item.endSec) : defaultEnd;
    const charList = Array.from(item.norm);
    const step = (spanEnd - item.startSec) / charList.length;
    for (let c = 0; c < charList.length; c++) {
      const chStart = item.startSec + c * step;
      const chEnd = c === charList.length - 1 ? spanEnd : item.startSec + (c + 1) * step;
      chars.push({ ch: charList[c], startSec: chStart, endSec: Math.max(chStart + 0.02, chEnd) });
    }
  }
  return chars;
}

/**
 * 使用半全局单调 Needleman-Wunsch DP 将逐字 ASR 时间戳强制对齐到剧本对白行：
 * - 前导/尾随 ASR 噪点零惩罚（不把字幕起始时间拉早或拖长）；
 * - 容忍仙侠专名同音错字（替换惩罚轻于删除/插入）；
 * - 对相邻台词强制单调不重叠，对被强音效掩盖的漏句在空隙内按字数插值补全。
 */
export function alignTokenTimestampsToScript(params: {
  tokens: AsrTokenTimestamp[];
  scriptLines: ShotDialogueLine[];
  mediaDurationSec?: number;
}): DialogueAlignmentCue[] {
  const mediaDurationSec = params.mediaDurationSec ?? 0;
  const durCap = mediaDurationSec > 0 ? mediaDurationSec : Number.POSITIVE_INFINITY;
  const asrChars = buildTimedAsrChars(params.tokens, mediaDurationSec);
  const scriptLines = params.scriptLines.filter((line) => line.text.trim());

  if (asrChars.length === 0) return [];

  if (scriptLines.length === 0) {
    const groups: DialogueAlignmentCue[] = [];
    let gStart = asrChars[0].startSec;
    let gEnd = asrChars[0].endSec;
    let gText = asrChars[0].ch;
    for (let i = 1; i < asrChars.length; i++) {
      const ch = asrChars[i];
      if (ch.startSec - gEnd >= 0.55) {
        groups.push({ startSec: gStart, endSec: gEnd, text: gText });
        gStart = ch.startSec;
        gEnd = ch.endSec;
        gText = ch.ch;
      } else {
        gEnd = Math.max(gEnd, ch.endSec);
        gText += ch.ch;
      }
    }
    groups.push({ startSec: gStart, endSec: gEnd, text: gText });
    return clampAlignmentCues(groups, mediaDurationSec);
  }

  const scriptChars: Array<{ ch: string; lineIdx: number }> = [];
  scriptLines.forEach((line, lineIdx) => {
    for (const ch of Array.from(normalizeDialogueText(line.text))) {
      scriptChars.push({ ch, lineIdx });
    }
  });

  if (scriptChars.length === 0) return [];

  const M = scriptChars.length;
  const N = asrChars.length;
  const MATCH = 3.0;
  const MISMATCH = -0.6;
  const INSERT_ASR = -0.9; // ASR 多出的字/幻觉
  const DELETE_SCRIPT = -1.1; // 剧本漏识别的字

  const cols = N + 1;
  const dp = new Float64Array((M + 1) * cols);
  // 0 = diag, 1 = up (delete script char), 2 = left (insert ASR char)
  const bt = new Uint8Array((M + 1) * cols);

  // 第 0 行保持 0：允许跳过开头任意噪点/呼吸/音效幻觉。
  for (let i = 1; i <= M; i++) {
    dp[i * cols] = i * DELETE_SCRIPT;
    bt[i * cols] = 1;
  }

  for (let i = 1; i <= M; i++) {
    const sCh = scriptChars[i - 1].ch;
    const rowOff = i * cols;
    const prevRowOff = (i - 1) * cols;
    for (let j = 1; j <= N; j++) {
      const aCh = asrChars[j - 1].ch;
      const diag = dp[prevRowOff + (j - 1)] + (sCh === aCh ? MATCH : MISMATCH);
      const up = dp[prevRowOff + j] + DELETE_SCRIPT;
      const left = dp[rowOff + (j - 1)] + INSERT_ASR;

      if (diag >= up && diag >= left) {
        dp[rowOff + j] = diag;
        bt[rowOff + j] = 0;
      } else if (up >= left) {
        dp[rowOff + j] = up;
        bt[rowOff + j] = 1;
      } else {
        dp[rowOff + j] = left;
        bt[rowOff + j] = 2;
      }
    }
  }

  // 末行取全局最大 j：允许跳过结尾任意噪点/幻觉。
  let bestJ = 0;
  let bestScore = dp[M * cols];
  for (let j = 1; j <= N; j++) {
    const val = dp[M * cols + j];
    if (val >= bestScore) {
      bestScore = val;
      bestJ = j;
    }
  }

  const exactByLine: number[][] = Array.from({ length: scriptLines.length }, () => []);
  const allByLine: number[][] = Array.from({ length: scriptLines.length }, () => []);

  let ci = M;
  let cj = bestJ;
  while (ci > 0 && cj > 0) {
    const move = bt[ci * cols + cj];
    if (move === 0) {
      const sc = scriptChars[ci - 1];
      const ac = asrChars[cj - 1];
      allByLine[sc.lineIdx].push(cj - 1);
      if (sc.ch === ac.ch) {
        exactByLine[sc.lineIdx].push(cj - 1);
      }
      ci -= 1;
      cj -= 1;
    } else if (move === 1) {
      ci -= 1;
    } else {
      cj -= 1;
    }
  }

  const windows: Array<{ startSec: number; endSec: number } | null> = scriptLines.map(
    (_line, lineIdx) => {
      const exactIndices = exactByLine[lineIdx];
      const allIndices = allByLine[lineIdx];
      if (exactIndices.length > 0) {
        const coreIndices = longestContiguousCluster(exactIndices, asrChars, 1.8);
        const coreFirstIdx = coreIndices[0];
        const coreLastIdx = coreIndices[coreIndices.length - 1];
        const coreStart = asrChars[coreFirstIdx].startSec;
        const coreEnd = asrChars[coreLastIdx].endSec;

        let minStart = coreStart;
        let maxEnd = coreEnd;
        for (const idx of allIndices) {
          const ch = asrChars[idx];
          if (ch.startSec < minStart && coreStart - ch.endSec <= 0.9 && idx < coreFirstIdx) {
            minStart = ch.startSec;
          }
          if (ch.endSec > maxEnd && ch.startSec - coreEnd <= 0.9 && idx > coreLastIdx) {
            maxEnd = ch.endSec;
          }
        }
        return {
          startSec: Math.max(0, minStart - 0.04),
          endSec: Math.min(durCap, maxEnd + 0.14),
        };
      }
      if (scriptLines.length === 1) {
        const allAsrIdx = Array.from({ length: asrChars.length }, (_, k) => k);
        const mainCluster = longestContiguousCluster(allAsrIdx, asrChars, 1.8);
        const first = asrChars[mainCluster[0]];
        const last = asrChars[mainCluster[mainCluster.length - 1]];
        return {
          startSec: Math.max(0, first.startSec - 0.04),
          endSec: Math.min(durCap, last.endSec + 0.14),
        };
      }
      return null;
    },
  );

  // 多句中若有某句因 SFX 淹没未命中，在前后句空隙 >= 0.5s 时按字数比例插值补全。
  for (let i = 0; i < windows.length; i++) {
    if (windows[i] !== null) continue;
    let gapEndIdx = i;
    while (gapEndIdx + 1 < windows.length && windows[gapEndIdx + 1] === null) {
      gapEndIdx += 1;
    }
    const prevWin = i > 0 ? windows[i - 1] : null;
    const nextWin = gapEndIdx + 1 < windows.length ? windows[gapEndIdx + 1] : null;
    const gapStart = prevWin ? prevWin.endSec + 0.02 : 0;
    const gapEnd = nextWin ? nextWin.startSec - 0.02 : durCap;
    if (Number.isFinite(gapEnd) && gapEnd - gapStart >= 0.5) {
      const weights = [];
      let totalWeight = 0;
      for (let k = i; k <= gapEndIdx; k++) {
        const w = Math.max(1, normalizeDialogueText(scriptLines[k].text).length);
        weights.push(w);
        totalWeight += w;
      }
      let cur = gapStart;
      for (let k = i; k <= gapEndIdx; k++) {
        const share = ((gapEnd - gapStart) * weights[k - i]) / totalWeight;
        windows[k] = {
          startSec: Math.max(0, cur),
          endSec: Math.min(gapEnd, cur + share),
        };
        cur += share;
      }
    }
    i = gapEndIdx;
  }

  // 强制相邻两句单调不重叠：cue[k].endSec <= cue[k+1].startSec - 0.02
  const validIndices: number[] = [];
  windows.forEach((w, idx) => {
    if (w) validIndices.push(idx);
  });
  for (let p = 0; p + 1 < validIndices.length; p++) {
    const curWin = windows[validIndices[p]]!;
    const nextWin = windows[validIndices[p + 1]]!;
    if (nextWin.startSec < curWin.startSec + 0.1) {
      nextWin.startSec = Math.min(durCap, curWin.startSec + 0.1);
    }
    if (curWin.endSec > nextWin.startSec - 0.02) {
      curWin.endSec = Math.max(curWin.startSec + 0.08, nextWin.startSec - 0.02);
    }
    if (nextWin.endSec <= nextWin.startSec + 0.08) {
      nextWin.endSec = Math.min(durCap, nextWin.startSec + 0.12);
    }
  }

  const cues: DialogueAlignmentCue[] = [];
  for (let i = 0; i < scriptLines.length; i++) {
    const win = windows[i];
    if (!win || win.endSec <= win.startSec + 0.05) continue;
    const line = scriptLines[i];
    cues.push({
      startSec: Number(win.startSec.toFixed(3)),
      endSec: Number(win.endSec.toFixed(3)),
      text: line.text.trim(),
      speakerName: line.speakerName,
      lineId: line.id,
    });
  }

  return clampAlignmentCues(cues, mediaDurationSec);
}
