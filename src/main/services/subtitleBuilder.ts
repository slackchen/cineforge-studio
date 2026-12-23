import { stripStageDirections } from '../../shared/dialogueSanitizer';
import type { AspectRatio, SubtitleStyle } from '../../shared/types';

export interface SubtitleCue {
  index: number;
  startSec: number;
  endSec: number;
  speaker?: string;
  text: string;
}

export function wrapSubtitleText(text: string, maxCharsPerLine: number): string[] {
  const clean = stripStageDirections(text).replace(/\r?\n/g, ' ').trim();
  if (!clean) return [];

  const lines: string[] = [];
  let current = '';
  let currentWeight = 0;

  for (const ch of clean) {
    const isAscii = ch.charCodeAt(0) < 128;
    const w = isAscii ? 0.55 : 1;
    if (currentWeight + w > maxCharsPerLine && current.length > 0) {
      // Avoid ending line with an opening quote or starting next line with punctuation
      if (/^[，。！？、；：,.!?]/.test(ch)) {
        current += ch;
        lines.push(current.trim());
        current = '';
        currentWeight = 0;
        continue;
      }
      lines.push(current.trim());
      current = ch;
      currentWeight = w;
    } else {
      current += ch;
      currentWeight += w;
    }
  }
  if (current.trim()) {
    lines.push(current.trim());
  }
  return lines;
}

function formatSrtTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}

function formatAssTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.round((clamped - Math.floor(clamped)) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

export function buildSrt(cues: SubtitleCue[], aspectRatio: AspectRatio): string {
  const maxChars = aspectRatio === '9:16' ? 13 : 24;
  return cues
    .filter((c) => c.text.trim())
    .map((cue, idx) => {
      const wrapped = wrapSubtitleText(cue.text, maxChars).join('\n');
      return `${idx + 1}\n${formatSrtTime(cue.startSec)} --> ${formatSrtTime(cue.endSec)}\n${wrapped}\n`;
    })
    .join('\n');
}

export function buildAss(
  cues: SubtitleCue[],
  aspectRatio: AspectRatio,
  style: SubtitleStyle,
): string {
  const isVertical = aspectRatio === '9:16';
  const playResX = isVertical ? 1080 : 1920;
  const playResY = isVertical ? 1920 : 1080;
  const marginV = isVertical ? 390 : 85; // Clears 9:16 Douyin/Reels bottom UI cleanly
  const maxChars = isVertical ? 12 : 22;

  let styleLine =
    `Style: Default,Microsoft YaHei,${isVertical ? 60 : 54},&H00FFFFFF,&H000000FF,&H000B0C10,&H80000000,-1,0,0,0,100,100,1.5,0,1,4,2,2,56,56,${marginV},1`;

  if (style === 'cinema_clean') {
    styleLine = `Style: Default,Microsoft YaHei,${isVertical ? 52 : 46},&H00F2F4F8,&H000000FF,&H66000000,&H99000000,0,0,0,0,100,100,1.0,0,1,2,2,2,64,64,${marginV},1`;
  } else if (style === 'neon_cyber') {
    styleLine = `Style: Default,Microsoft YaHei,${isVertical ? 58 : 50},&H00F5F9FF,&H000000FF,&H00D48E24,&H880B0C10,-1,0,0,0,100,100,1.2,0,1,3.5,2,2,56,56,${marginV},1`;
  }

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${playResX}
PlayResY: ${playResY}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styleLine}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  if (style === 'none') {
    return header;
  }

  const events = cues
    .filter((c) => c.text.trim())
    .map((cue) => {
      const wrapped = wrapSubtitleText(cue.text, maxChars).join('\\N');
      const popTag =
        style === 'viral_bold' ? '{\\fscx92\\fscy92\\t(0,110,\\fscx100\\fscy100)}' : '';
      const safeName = (cue.speaker || '').replace(/,/g, ' ');
      return `Dialogue: 0,${formatAssTime(cue.startSec)},${formatAssTime(cue.endSec)},Default,${safeName},0,0,0,,${popTag}${wrapped}`;
    })
    .join('\n');

  return `${header}${events}\n`;
}
