// CineForge EP1 程序化仙侠音效生成器（无版权素材、可离线复跑）。
// 输出到 audio/sfx/<shotId>-<cue>.wav，build-soundmix.mjs 会按镜头自动对齐。
// 这些音效是占位/终混辅助层；若有正版拟音库，可用同名镜头文件替换或追加。
//
// Usage:
//   node scripts/h3/gen-sfx-procedural.mjs
//   node scripts/h3/gen-sfx-procedural.mjs --only=s05,s08 --force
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
const SFX_DIR = path.join(MEDIA, 'audio', 'sfx');
const TIMELINE_PATH = path.join(MEDIA, 'edit-timeline.json');
const FORCE = process.argv.includes('--force');
const onlyArg = process.argv.find((a) => a.startsWith('--only='))?.split('=')[1];
const ONLY = new Set(onlyArg ? onlyArg.split(',').map((s) => s.trim()) : []);

await fs.mkdir(SFX_DIR, { recursive: true });
const timeline = JSON.parse(await fs.readFile(TIMELINE_PATH, 'utf8'));
const shots = new Map(timeline.shots.map((s) => [s.shotId, s]));

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const f2 = (v) => Number(v).toFixed(2);

async function runFfmpeg(outFile, args) {
  await execFileP('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    maxBuffer: 1024 * 1024 * 8,
  });
}

function delayFilter(delayMs) {
  return delayMs > 0 ? `adelay=${delayMs}|${delayMs}` : 'anull';
}

async function renderSingle(outFile, inputArgs, audioFilter, delayMs) {
  const filter = `${audioFilter},${delayFilter(delayMs)},aresample=48000`;
  await runFfmpeg(outFile, [
    ...inputArgs,
    '-af', filter,
    '-ac', '2',
    '-c:a', 'pcm_s16le',
    outFile,
  ]);
}

// 低频雷/风/地面轰鸣：棕噪低通 + 缓慢起伏。
async function rumble(shotId, name, opt = {}) {
  const shot = shots.get(shotId);
  const duration = clamp(opt.duration ?? Math.min(4, shot.duration - 0.2), 0.4, shot.duration);
  const delay = clamp(opt.delay ?? 0, 0, Math.max(0, shot.duration - duration));
  const fadeIn = Math.min(opt.fadeIn ?? 0.35, duration / 2);
  const fadeOutStart = Math.max(0, duration - Math.min(opt.fadeOut ?? 0.8, duration / 2));
  const volume = opt.volume ?? 0.34;
  const filter = [
    `highpass=f=${opt.hp ?? 38}`,
    `lowpass=f=${opt.lp ?? 360}`,
    `tremolo=f=${opt.tremolo ?? 0.18}:d=0.25`,
    `afade=t=in:st=0:d=${f2(fadeIn)}`,
    `afade=t=out:st=${f2(fadeOutStart)}:d=${f2(duration - fadeOutStart)}`,
    `volume=${volume}`,
  ].join(',');
  const out = path.join(SFX_DIR, `${shotId}-${name}.wav`);
  await renderSingle(out, [
    '-f', 'lavfi', '-i', `anoisesrc=d=${f2(duration)}:c=brown:r=48000:a=0.9`,
  ], filter, Math.round(delay * 1000));
  return out;
}

// 金属摩擦/剑鸣：带通噪声 + 高频泛音衰减。
async function metalScrape(shotId, name, opt = {}) {
  const shot = shots.get(shotId);
  const duration = clamp(opt.duration ?? 1.1, 0.25, shot.duration);
  const delay = clamp(opt.delay ?? 0, 0, Math.max(0, shot.duration - duration));
  const filter = [
    `highpass=f=${opt.hp ?? 900}`,
    `bandpass=f=${opt.center ?? 2800}:width_type=h:w=${opt.width ?? 1500}`,
    `afade=t=in:st=0:d=0.04`,
    `afade=t=out:st=${f2(Math.max(0, duration - 0.22))}:d=0.22`,
    `volume=${opt.volume ?? 0.22}`,
  ].join(',');
  const out = path.join(SFX_DIR, `${shotId}-${name}.wav`);
  await renderSingle(out, [
    '-f', 'lavfi', '-i', `anoisesrc=d=${f2(duration)}:c=white:r=48000:a=0.55`,
  ], filter, Math.round(delay * 1000));
  return out;
}

// 低频冲击：音高下坠的 sub boom。
async function boom(shotId, name, opt = {}) {
  const shot = shots.get(shotId);
  const duration = clamp(opt.duration ?? 1.4, 0.3, shot.duration);
  const delay = clamp(opt.delay ?? 0, 0, Math.max(0, shot.duration - duration));
  const startFreq = opt.startFreq ?? 115;
  const endFreq = opt.endFreq ?? 38;
  const expr = `0.85*exp(-5.2*t)*sin(2*PI*(${startFreq}-${(startFreq - endFreq) / duration}*t)*t)`;
  const filter = `afade=t=out:st=${f2(Math.max(0, duration - 0.18))}:d=0.18,volume=${opt.volume ?? 0.52}`;
  const out = path.join(SFX_DIR, `${shotId}-${name}.wav`);
  await renderSingle(out, [
    '-f', 'lavfi', '-i', `aevalsrc=${expr}:d=${f2(duration)}:s=48000`,
  ], filter, Math.round(delay * 1000));
  return out;
}

// 碎裂/踩踏：短噪声爆裂 + 低频冲击。
async function crackImpact(shotId, name, opt = {}) {
  const shot = shots.get(shotId);
  const duration = clamp(opt.duration ?? 0.85, 0.25, shot.duration);
  const delay = clamp(opt.delay ?? 0, 0, Math.max(0, shot.duration - duration));
  const noiseDur = Math.min(0.32, duration);
  const boomDur = duration;
  const out = path.join(SFX_DIR, `${shotId}-${name}.wav`);
  const graph = [
    `[0:a]highpass=f=700,lowpass=f=5200,afade=t=in:st=0:d=0.01,afade=t=out:st=${f2(noiseDur * 0.55)}:d=${f2(noiseDur * 0.45)},volume=0.34[n]`,
    `[1:a]afade=t=out:st=${f2(Math.max(0, boomDur - 0.2))}:d=0.2,volume=0.46[b]`,
    `[n][b]amix=inputs=2:duration=longest:normalize=0,adelay=${Math.round(delay * 1000)}|${Math.round(delay * 1000)}[aout]`,
  ].join(';');
  await runFfmpeg(out, [
    '-f', 'lavfi', '-i', `anoisesrc=d=${f2(noiseDur)}:c=white:r=48000:a=0.8`,
    '-f', 'lavfi', '-i', `aevalsrc=0.8*exp(-7*t)*sin(2*PI*(105-55*t)*t):d=${f2(boomDur)}:s=48000`,
    '-filter_complex', graph,
    '-map', '[aout]', '-ac', '2', '-c:a', 'pcm_s16le', out,
  ]);
  return out;
}

// 气流/挥剑 whoosh：滤波噪声做淡入淡出。
async function whoosh(shotId, name, opt = {}) {
  const shot = shots.get(shotId);
  const duration = clamp(opt.duration ?? 1.25, 0.35, shot.duration);
  const delay = clamp(opt.delay ?? 0, 0, Math.max(0, shot.duration - duration));
  const filter = [
    `highpass=f=${opt.hp ?? 240}`,
    `lowpass=f=${opt.lp ?? 2600}`,
    `bandpass=f=${opt.center ?? 1100}:width_type=h:w=1800`,
    `afade=t=in:st=0:d=${f2(duration * 0.38)}`,
    `afade=t=out:st=${f2(duration * 0.58)}:d=${f2(duration * 0.42)}`,
    `volume=${opt.volume ?? 0.3}`,
  ].join(',');
  const out = path.join(SFX_DIR, `${shotId}-${name}.wav`);
  await renderSingle(out, [
    '-f', 'lavfi', '-i', `anoisesrc=d=${f2(duration)}:c=pink:r=48000:a=0.7`,
  ], filter, Math.round(delay * 1000));
  return out;
}

// 觉醒上升音：频率与亮度持续爬升，结尾留出冲击点。
async function energyRise(shotId, name, opt = {}) {
  const shot = shots.get(shotId);
  const duration = clamp(opt.duration ?? 3.0, 0.6, shot.duration);
  const delay = clamp(opt.delay ?? 0, 0, Math.max(0, shot.duration - duration));
  const expr =
    `0.16*sin(2*PI*(${opt.f0 ?? 150}*t+${opt.rate ?? 95}*t*t))` +
    `+0.07*sin(2*PI*(${opt.f0 ?? 150}*2*t+${opt.rate ?? 150}*t*t))`;
  const filter = [
    `tremolo=f=7.5:d=0.35`,
    `afade=t=in:st=0:d=0.25`,
    `afade=t=out:st=${f2(Math.max(0, duration - 0.35))}:d=0.35`,
    `volume=${opt.volume ?? 0.42}`,
  ].join(',');
  const out = path.join(SFX_DIR, `${shotId}-${name}.wav`);
  await renderSingle(out, [
    '-f', 'lavfi', '-i', `aevalsrc=${expr}:d=${f2(duration)}:s=48000`,
  ], filter, Math.round(delay * 1000));
  return out;
}

// 剑鸣共振：多个非谐和泛音指数衰减。
async function swordRing(shotId, name, opt = {}) {
  const shot = shots.get(shotId);
  const duration = clamp(opt.duration ?? 1.8, 0.4, shot.duration);
  const delay = clamp(opt.delay ?? 0, 0, Math.max(0, shot.duration - duration));
  const base = opt.freq ?? 760;
  const expr =
    `0.16*exp(-2.4*t)*sin(2*PI*${base}*t)` +
    `+0.09*exp(-3.1*t)*sin(2*PI*${base * 1.48}*t)` +
    `+0.05*exp(-4.2*t)*sin(2*PI*${base * 2.11}*t)`;
  const out = path.join(SFX_DIR, `${shotId}-${name}.wav`);
  await renderSingle(out, [
    '-f', 'lavfi', '-i', `aevalsrc=${expr}:d=${f2(duration)}:s=48000`,
  ], `volume=${opt.volume ?? 0.34}`, Math.round(delay * 1000));
  return out;
}

const cues = [
  ['s01', 'thunder-bed', () => rumble('s01', 'thunder-bed', { duration: 4.4, delay: 0.9, lp: 520, volume: 0.42 })],
  ['s02', 'kneel-thud', () => boom('s02', 'kneel-thud', { duration: 0.9, delay: 1.15, startFreq: 95, volume: 0.34 })],
  ['s03', 'broken-metal', () => metalScrape('s03', 'broken-metal', { duration: 0.9, delay: 0.35, center: 2100, volume: 0.18 })],
  ['s04', 'sword-demand', () => swordRing('s04', 'sword-demand', { duration: 1.25, delay: 0.22, freq: 690, volume: 0.24 })],
  ['s05', 'stomp-break', () => crackImpact('s05', 'stomp-break', { duration: 0.9, delay: 0.82 })],
  ['s05', 'sword-skid', () => metalScrape('s05', 'sword-skid', { duration: 1.15, delay: 1.18, center: 3300, volume: 0.2 })],
  ['s06', 'verdict-drum', () => boom('s06', 'verdict-drum', { duration: 1.5, delay: 0.12, startFreq: 82, endFreq: 34, volume: 0.36 })],
  ['s07', 'heart-boom', () => boom('s07', 'heart-boom', { duration: 1.15, delay: 0.55, startFreq: 72, endFreq: 32, volume: 0.4 })],
  ['s08', 'blood-awaken-rise', () => energyRise('s08', 'blood-awaken-rise', { duration: 3.25, delay: 0.45, f0: 130, rate: 105, volume: 0.34 })],
  ['s09', 'shock-burst', () => crackImpact('s09', 'shock-burst', { duration: 1.6, delay: 0.18 })],
  ['s09', 'shock-whoosh', () => whoosh('s09', 'shock-whoosh', { duration: 2.1, delay: 0.42, lp: 3200, volume: 0.26 })],
  ['s10', 'ten-thousand-swords', () => metalScrape('s10', 'ten-thousand-swords', { duration: 2.8, delay: 0.25, center: 3600, width: 2400, volume: 0.2 })],
  ['s10', 'sword-resonance', () => swordRing('s10', 'sword-resonance', { duration: 2.4, delay: 0.55, freq: 880, volume: 0.22 })],
  ['s11', 'recoil-whoosh', () => whoosh('s11', 'recoil-whoosh', { duration: 0.9, delay: 0.1, center: 900, volume: 0.22 })],
  ['s12', 'ascension-rise', () => energyRise('s12', 'ascension-rise', { duration: 3.8, delay: 0.35, f0: 170, rate: 120, volume: 0.32 })],
  ['s13', 'slash-whoosh', () => whoosh('s13', 'slash-whoosh', { duration: 1.0, delay: 0.55, center: 1500, lp: 4200, volume: 0.34 })],
  ['s13', 'sword-impact', () => crackImpact('s13', 'sword-impact', { duration: 1.25, delay: 1.28 })],
  ['s14', 'whisk-crack', () => crackImpact('s14', 'whisk-crack', { duration: 0.75, delay: 0.72, volume: 0.3 })],
  ['s15', 'gate-boom', () => boom('s15', 'gate-boom', { duration: 2.6, delay: 0.25, startFreq: 70, endFreq: 28, volume: 0.42 })],
  ['s15', 'gate-shimmer', () => energyRise('s15', 'gate-shimmer', { duration: 3.4, delay: 0.5, f0: 220, rate: 45, volume: 0.22 })],
];

let created = 0;
let skipped = 0;
for (const [shotId, name, make] of cues) {
  if (ONLY.size && !ONLY.has(shotId)) continue;
  if (!shots.has(shotId)) {
    console.warn(`skip unknown shot ${shotId}`);
    continue;
  }
  const file = path.join(SFX_DIR, `${shotId}-${name}.wav`);
  const exists = await fs.stat(file).then((s) => s.size > 10_000).catch(() => false);
  if (exists && !FORCE) {
    skipped += 1;
    console.log(`skip ${path.basename(file)}`);
    continue;
  }
  process.stdout.write(`generate ${shotId}-${name}...`);
  await make();
  created += 1;
  console.log(' done');
}

const report = {
  schema: 'cineforge.proceduralSfx/v1',
  updatedAt: new Date().toISOString(),
  dir: SFX_DIR,
  created,
  skipped,
  note: 'All cues are synthesized locally with ffmpeg; replace with licensed foley when available.',
};
await fs.writeFile(path.join(SFX_DIR, 'procedural-sfx-report.json'), JSON.stringify(report, null, 2));
console.log(`SFX DONE created=${created} skipped=${skipped}`);
