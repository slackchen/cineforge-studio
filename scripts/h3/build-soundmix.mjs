// CineForge EP1 声音母带：TTS/故事板音轨 + 程序化仙侠氛围床 + 可选 SFX 槽。
// 真实音效请放到 audio/sfx/<shotId>-<任意名称>.wav，脚本会按镜头起点自动对齐。
// 输出 animatic-soundmix.mp4；不改变画面，只替换/增强音轨。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const PROD = JSON.parse(
  await fs.readFile(path.join(ROOT, 'productions', 'duanjian-h3-ep01', 'production.json'), 'utf8'),
);
const MEDIA = PROD.project.mediaRoot.replace(/\//g, path.sep);
const ANIM_DIR = path.join(MEDIA, 'animatic');
const AUDIO_DIR = path.join(MEDIA, 'audio');
const BGM_DIR = path.join(AUDIO_DIR, 'bgm');
const SFX_DIR = path.join(AUDIO_DIR, 'sfx');
const INPUT = path.join(ANIM_DIR, process.env.SOUNDMIX_INPUT || 'animatic-smooth.mp4');
const OUTPUT = path.join(ANIM_DIR, process.env.SOUNDMIX_OUTPUT || 'animatic-soundmix.mp4');
const BGM_WAV = path.join(BGM_DIR, 'procedural-xianxia-pad.wav');
const TIMELINE_PATH = path.join(MEDIA, 'edit-timeline.json');
const LOUDNESS = PROD.edit?.loudnessLUFS ?? -14;

await fs.mkdir(BGM_DIR, { recursive: true });
await fs.mkdir(SFX_DIR, { recursive: true });

const timeline = JSON.parse(await fs.readFile(TIMELINE_PATH, 'utf8'));
const productionShots = new Map(PROD.shots.map((shot) => [shot.id, shot]));
const duration = timeline.total;

// 仙侠小调氛围垫：Dm9 - BbMaj7 - F/C - Cadd9 的频率集合。
const chords = [
  [146.83, 220.0, 261.63, 329.63],
  [116.54, 174.61, 220.0, 293.66],
  [130.81, 196.0, 261.63, 329.63],
  [130.81, 196.0, 246.94, 293.66],
];
const chordAt = (voice) =>
  `if(lt(mod(t,14.4),3.6),${chords[0][voice]},` +
  `if(lt(mod(t,14.4),7.2),${chords[1][voice]},` +
  `if(lt(mod(t,14.4),10.8),${chords[2][voice]},${chords[3][voice]})))`;

// 30 秒觉醒前更克制；觉醒后增加一层高频泛音和缓慢脉动。
const intensity = '(0.72+0.28*min(1,max(0,(t-30)/8)))';
const tremolo = '(0.82+0.18*sin(2*PI*0.07*t))';
const bgmExpr =
  `${intensity}*${tremolo}*(` +
  `0.22*sin(2*PI*${chordAt(0)}*t)+` +
  `0.15*sin(2*PI*${chordAt(1)}*t)+` +
  `0.10*sin(2*PI*${chordAt(2)}*t)+` +
  `0.07*sin(2*PI*${chordAt(3)}*t)+` +
  `0.035*sin(2*PI*(${chordAt(2)})*2*t)` +
  `)`;

const fadeOutStart = Math.max(0.5, duration - 2.2);
console.log(`generate procedural xianxia bed ${duration.toFixed(2)}s`);
await execFileP('ffmpeg', [
  '-y',
  '-f', 'lavfi',
  '-i', `aevalsrc='${bgmExpr}':s=48000:d=${duration.toFixed(2)}`,
  '-af',
  `lowpass=f=1500,highpass=f=55,afade=t=in:st=0:d=1.4,afade=t=out:st=${fadeOutStart.toFixed(2)}:d=2.2`,
  '-ac', '2',
  '-c:a', 'pcm_s16le',
  BGM_WAV,
]);

const sfxFiles = [];
for (const shot of timeline.shots) {
  const files = await fs.readdir(SFX_DIR).catch(() => []);
  for (const file of files) {
    if (file.startsWith(`${shot.shotId}-`) && /\.(wav|m4a|mp3|flac)$/i.test(file)) {
      sfxFiles.push({ shotId: shot.shotId, start: shot.start, path: path.join(SFX_DIR, file) });
    }
  }
}
sfxFiles.sort((a, b) => a.start - b.start);

function buildBaseFilters() {
  const filters = [];
  const sfxLabels = [];
  sfxFiles.forEach((sfx, i) => {
    const inputIndex = i + 2;
    const ms = Math.round(sfx.start * 1000);
    const label = `[sfx${i}]`;
    filters.push(
      `[${inputIndex}:a]aformat=sample_rates=48000:channel_layouts=stereo,` +
      `adelay=${ms}|${ms},volume=0.82${label}`,
    );
    sfxLabels.push(label);
  });

  if (sfxLabels.length) {
    filters.push(`${sfxLabels.join('')}amix=inputs=${sfxLabels.length}:duration=longest:normalize=0[sfx_bus]`);
    filters.push('[0:a][sfx_bus]amix=inputs=2:duration=first:normalize=0[dialogue_sfx]');
  } else {
    filters.push('[0:a]aformat=sample_rates=48000:channel_layouts=stereo[dialogue_sfx]');
  }

  filters.push('[dialogue_sfx]asplit=2[voice_sc][voice_mix]');
  filters.push('[1:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=0.16[bgm_bed]');
  filters.push('[bgm_bed][voice_sc]sidechaincompress=threshold=0.035:ratio=4.5:attack=18:release=360:makeup=1[bgm_ducked]');
  filters.push(
    '[voice_mix][bgm_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,' +
    'aresample=48000[mix]',
  );
  return filters;
}

const inputArgs = ['-y', '-i', INPUT, '-i', BGM_WAV];
for (const sfx of sfxFiles) inputArgs.push('-i', sfx.path);

// 第一遍：只测量未做最终响度归一化的混音。
const measureFilters = [
  ...buildBaseFilters(),
  `[mix]loudnorm=I=${LOUDNESS}:TP=-2.2:LRA=11:print_format=json[measured]`,
].join(';');
console.log(`measure ${sfxFiles.length} SFX slots + ducked BGM`);
const measureRun = await execFileP(
  'ffmpeg',
  [...inputArgs, '-filter_complex', measureFilters, '-map', '[measured]', '-f', 'null', '-'],
  { maxBuffer: 1024 * 1024 * 16 },
);
const measureText = measureRun.stderr || measureRun.stdout || '';
const measuredMatch = measureText.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
if (!measuredMatch) throw new Error('未能解析 loudnorm 第一遍测量结果');
const measured = JSON.parse(measuredMatch[0]);

// 第二遍：使用实测值动态归一化，并在 AAC 编码前限制峰值。
const masterFilter =
  `[mix]loudnorm=I=${LOUDNESS}:TP=-2.2:LRA=11:linear=false:` +
  `measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:` +
  `measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:` +
  `offset=${measured.target_offset},` +
  `alimiter=limit=0.70:attack=5:release=50:level=false,aresample=48000[aout]`;
const mixFilters = [...buildBaseFilters(), masterFilter].join(';');

const args = [
  ...inputArgs,
  '-filter_complex', mixFilters,
  '-map', '0:v:0', '-map', '[aout]',
  '-c:v', 'copy',
  '-c:a', 'aac', '-b:a', '256k',
  '-movflags', '+faststart',
  OUTPUT,
];

console.log(`master ${sfxFiles.length} SFX slots -> ${path.basename(OUTPUT)}`);
await execFileP('ffmpeg', args, { maxBuffer: 1024 * 1024 * 16 });

const report = {
  schema: 'cineforge.soundmix/v1',
  updatedAt: new Date().toISOString(),
  input: INPUT,
  output: OUTPUT,
  bgm: BGM_WAV,
  loudnessLUFS: LOUDNESS,
  loudnorm: {
    mode: 'two-pass-dynamic',
    targetTruePeakDBTP: -2.2,
    limiter: 'alimiter=limit=0.70',
    measured: {
      inputI: measured.input_i,
      inputTP: measured.input_tp,
      inputLRA: measured.input_lra,
      inputThresh: measured.input_thresh,
      targetOffset: measured.target_offset,
    },
  },
  ducking: { threshold: 0.035, ratio: 4.5, attackMs: 18, releaseMs: 360, bgmVolume: 0.16 },
  sfx: sfxFiles,
  missingSfxShots: timeline.shots
    .map((s) => ({ shotId: s.shotId, expected: productionShots.get(s.shotId)?.sfx || [] }))
    .filter((s) => s.expected.length > 0 && !sfxFiles.some((f) => f.shotId === s.shotId)),
};
await fs.writeFile(path.join(AUDIO_DIR, 'soundmix-report.json'), JSON.stringify(report, null, 2));
console.log('SOUNDMIX DONE:', OUTPUT);
