// CineForge H3 EP1 动态故事板（animatic）
// 关键帧 + TTS 对白 + Ken Burns + 字幕 -> animatic.mp4
// 同时产出 edit-timeline.json / subtitles.ass / subtitles.srt，供最终合成复用。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const PROD = JSON.parse(await fs.readFile(path.join(ROOT, 'productions/duanjian-h3-ep01/production.json'), 'utf8'));
const MEDIA = PROD.project.mediaRoot.replace(/\//g, path.sep);
const KEY_DIR = path.join(MEDIA, 'keyframes');
const ANIM_DIR = path.join(MEDIA, 'animatic');
const SHOT_DIR = path.join(ANIM_DIR, 'shots');
await fs.mkdir(SHOT_DIR, { recursive: true });

const ttsManifest = JSON.parse(await fs.readFile(path.join(MEDIA, 'audio', 'tts-manifest.json'), 'utf8'));
const linesByShot = new Map();
for (const l of ttsManifest.lines) {
  if (!linesByShot.has(l.shotId)) linesByShot.set(l.shotId, []);
  linesByShot.get(l.shotId).push(l);
}

const FPS = 24;
const W = 1080, H = 1920;
const LEAD = 0.18, GAP = 0.22, TAIL = 0.5;

function assTime(sec) {
  const cs = Math.round(sec * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}
function srtTime(sec) {
  return assTime(sec).replace('.', ',');
}
function escAss(t) {
  return t.replace(/\r?\n/g, '\\N').replace(/[{}]/g, '');
}

// 计算每镜时间轴
const timeline = [];
let cursor = 0;
for (const shot of PROD.shots) {
  const lines = (linesByShot.get(shot.id) || []).sort((a, b) => a.index - b.index);
  let t = LEAD;
  const placed = [];
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) t += GAP;
    placed.push({ ...lines[i], startInShot: Number(t.toFixed(3)), absStart: Number((cursor + t).toFixed(3)) });
    t += lines[i].durationSec;
  }
  const speechEnd = lines.length ? t : 0;
  const duration = Number(Math.max(shot.durationSec, speechEnd + TAIL).toFixed(3));
  timeline.push({
    shotId: shot.id, index: shot.index, title: shot.title, mode: shot.mode,
    start: Number(cursor.toFixed(3)), duration, end: Number((cursor + duration).toFixed(3)),
    keyframe: path.join(KEY_DIR, `${shot.id}.png`),
    dialogue: placed,
  });
  cursor += duration;
}
const total = Number(cursor.toFixed(3));

// 生成每镜配音轨
async function buildShotAudio(tl) {
  const out = path.join(SHOT_DIR, `${tl.shotId}.m4a`);
  const args = ['-y', '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${tl.duration}`];
  tl.dialogue.forEach((d) => args.push('-i', d.absPath));
  const mix = ['[0:a]aformat=sample_rates=48000:channel_layouts=stereo[base]'];
  const labels = ['[base]'];
  tl.dialogue.forEach((d, i) => {
    const idx = i + 1;
    const ms = Math.round(d.startInShot * 1000);
    mix.push(`[${idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${ms}|${ms}[a${idx}]`);
    labels.push(`[a${idx}]`);
  });
  const fc = `${mix.join(';')};${labels.join('')}amix=inputs=${labels.length}:duration=first:normalize=0,atrim=0:${tl.duration},afade=t=out:st=${Math.max(0, tl.duration - 0.25)}:d=0.25[aout]`;
  args.push('-filter_complex', fc, '-map', '[aout]', '-c:a', 'aac', '-b:a', '192k', out);
  await execFileP('ffmpeg', args);
  return out;
}

// 每镜 Ken Burns 视频
async function buildShotVideo(tl, audio) {
  const out = path.join(SHOT_DIR, `${tl.shotId}.mp4`);
  const frames = Math.round(tl.duration * FPS);
  const zoomIn = tl.index % 2 === 0;
  const zoomDelta = 0.055;
  const frameSpan = Math.max(1, frames - 1);
  // 2x 超采样降低 zoompan 坐标取整抖动；用 on 线性推进，避免依赖有状态 zoom 累加。
  const zoomExpression = zoomIn
    ? `1+${zoomDelta}*on/${frameSpan}`
    : `1+${zoomDelta}*(1-on/${frameSpan})`;
  const vf =
    `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase:flags=lanczos,` +
    `crop=${W * 2}:${H * 2},` +
    `zoompan=z='${zoomExpression}':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':` +
    `d=${frames}:s=${W}x${H}:fps=${FPS},format=yuv420p`;
  const args = [
    '-y', '-loop', '1', '-framerate', String(FPS), '-i', tl.keyframe,
    '-i', audio, '-t', String(tl.duration),
    '-vf', vf, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-c:a', 'aac', '-b:a', '192k', '-pix_fmt', 'yuv420p', '-shortest', out,
  ];
  await execFileP('ffmpeg', args);
  return out;
}

console.log(`total timeline ${total}s, rendering ${timeline.length} shots...`);
const concatFile = path.join(SHOT_DIR, 'concat.txt');
const shotMp4s = [];
for (const tl of timeline) {
  const hasImg = await fs.access(tl.keyframe).then(() => true).catch(() => false);
  if (!hasImg) throw new Error(`missing keyframe ${tl.keyframe}`);
  process.stdout.write(`  ${tl.shotId} audio...`);
  const a = await buildShotAudio(tl);
  process.stdout.write(' video...\n');
  const v = await buildShotVideo(tl, a);
  shotMp4s.push(v);
}
await fs.writeFile(concatFile, shotMp4s.map((p) => `file '${p.replace(/\\/g, '/')}'`).join('\n'), 'utf8');

const rawMp4 = path.join(ANIM_DIR, 'animatic_raw.mp4');
await execFileP('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', concatFile, '-c', 'copy', rawMp4]);

// 字幕
const speakerColor = { narrator: 'C8A24B', yunjue: 'F2F2F2', luli: 'E8D9A0', taixu: 'D8C7FF' };
const assHeader = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Microsoft YaHei,62,&H00FFFFFF,&H000000FF,&H00140A00,&H80000000,-1,0,0,0,100,100,1,0,1,4,2,2,70,70,250,1
Style: Narrator,Microsoft YaHei,58,&H004BA2C8,&H000000FF,&H00140A00,&H80000000,-1,1,0,0,100,100,1,0,1,4,2,2,80,80,300,1
Style: Title,Microsoft YaHei,84,&H0036E6FF,&H000000FF,&H00100600,&H90000000,-1,0,0,0,100,100,2,0,1,5,3,8,60,60,360,1
Style: End,Microsoft YaHei,60,&H00FFFFFF,&H000000FF,&H00140A00,&H90000000,-1,0,0,0,100,100,2,0,1,4,2,5,80,80,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
const events = [];
// 片头标题压在 s01 前 2.4s
events.push(`Dialogue: 1,${assTime(0.25)},${assTime(2.6)},Title,,0,0,0,,断剑重铸：九霄问仙`);
for (const tl of timeline) {
  for (const d of tl.dialogue) {
    const st = d.absStart;
    const en = st + d.durationSec + 0.18;
    const style = d.speakerId === 'narrator' ? 'Narrator' : 'Default';
    const name = { yunjue: '云绝', luli: '陆离', taixu: '太虚', narrator: '旁白' }[d.speakerId] || '';
    events.push(`Dialogue: 0,${assTime(st)},${assTime(en)},${style},,0,0,0,,${escAss(d.text)}`);
  }
}
const endStart = total - PROD.edit.endCardSec;
events.push(`Dialogue: 1,${assTime(endStart)},${assTime(total)},End,,0,0,0,,第1集 完\\N下集：剑破九霄`);
const assPath = path.join(ANIM_DIR, 'subtitles.ass');
await fs.writeFile(assPath, assHeader + events.join('\n') + '\n', 'utf8');

// SRT
const srt = [];
let idx = 1;
for (const tl of timeline) for (const d of tl.dialogue) {
  srt.push(String(idx++), `${srtTime(d.absStart)} --> ${srtTime(d.absStart + d.durationSec)}`, d.text, '');
}
await fs.writeFile(path.join(ANIM_DIR, 'subtitles.srt'), srt.join('\n'), 'utf8');

// 烧录（cwd 设为 animatic，规避 Windows 盘符转义）
const finalMp4 = path.join(ANIM_DIR, process.env.ANIMATIC_FILENAME || 'animatic-smooth.mp4');
await execFileP('ffmpeg', ['-y', '-i', rawMp4, '-vf', 'ass=subtitles.ass', '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-c:a', 'copy', finalMp4], { cwd: ANIM_DIR });

await fs.writeFile(path.join(MEDIA, 'edit-timeline.json'), JSON.stringify({ total, fps: FPS, shots: timeline }, null, 2));
console.log('ANIMATIC DONE:', finalMp4, total + 's');
