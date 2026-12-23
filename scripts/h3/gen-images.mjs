// CineForge H3  EP1 图像资产生成器（复用本地 sd-cli / FLUX2-klein）
// Usage:
//   node gen-images.mjs assets     仅角色定妆 + 场景图
//   node gen-images.mjs keyframes  仅 I2V 镜头关键帧
//   node gen-images.mjs all
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..', '..');
const PROD_DIR = path.join(ROOT, 'productions', 'duanjian-h3-ep01');
const PROD_JSON = path.join(PROD_DIR, 'production.json');

const settingsPath =
  process.env.CINEFORGE_SETTINGS ||
  path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'cineforge-studio', 'settings.json');

const production = JSON.parse(await fs.readFile(PROD_JSON, 'utf8'));
const settings = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
const sd = settings.sdLocal;

const MEDIA_ROOT = production.project.mediaRoot.replace(/\//g, path.sep);
const DIR_CHAR = path.join(MEDIA_ROOT, 'assets', 'characters');
const DIR_LOC = path.join(MEDIA_ROOT, 'assets', 'locations');
const DIR_KEY = path.join(MEDIA_ROOT, 'keyframes');
for (const d of [DIR_CHAR, DIR_LOC, DIR_KEY]) await fs.mkdir(d, { recursive: true });

const COMMON_NEG =
  '卡通,动漫,插画,3D渲染感,塑料皮肤,过度磨皮,网红脸,西式面孔,现代物品,字幕,文字,水印,logo,多余手指,肢体畸形,脸部崩坏,五官漂移,低清,过曝死白';

function seedFor(id) {
  const h = crypto.createHash('sha1').update(`duanjian-h3:${id}`).digest();
  return h.readUInt32BE(0) % 2147483647;
}

function runSdCli({ prompt, negative, outPath, refs = [], width = 768, height = 1344, seed, retryOffload = true }) {
  return new Promise((resolve, reject) => {
    const baseArgs = [
      '--diffusion-model', sd.diffusionModelPath,
      '--llm', sd.llmEncoderPath,
      '--vae', sd.vaePath,
      '-p', prompt,
      '-n', negative || COMMON_NEG,
      '-W', String(width),
      '-H', String(height),
      '--steps', String(sd.steps ?? 4),
      '--cfg-scale', String(sd.cfgScale ?? 1),
      '-s', String(seed),
      '--rng', 'cpu',
      '--attn-type', 'off,diffusion=flash',
      '-o', outPath,
    ];
    for (const r of refs.slice(0, 4)) baseArgs.push('-r', r);

    const attempt = (offload) => {
      const args = [...baseArgs];
      if (offload) args.push('--offload-to-cpu', '--vae-tiling');
      console.log(`[sd-cli] ${path.basename(outPath)}${offload ? ' (CPU offload retry)' : ''}`);
      const proc = spawn(sd.sdCliPath, args, { cwd: path.dirname(sd.sdCliPath), windowsHide: true });
      let tail = '';
      proc.stdout.on('data', (c) => {
        const t = c.toString();
        tail = (tail + t).slice(-4000);
        const m = t.match(/(\d+)\s*\/\s*(\d+)/);
        if (m) process.stdout.write(`\r  step ${m[1]}/${m[2]}   `);
      });
      proc.stderr.on('data', (c) => {
        const t = c.toString();
        tail = (tail + t).slice(-4000);
        const m = t.match(/(\d+)\s*\/\s*(\d+)/);
        if (m) process.stdout.write(`\r  step ${m[1]}/${m[2]}   `);
      });
      proc.on('error', reject);
      proc.on('exit', async (code) => {
        process.stdout.write('\n');
        const ok = code === 0 && (await fs.stat(outPath).then((s) => s.size > 20000).catch(() => false));
        if (ok) return resolve(outPath);
        if (!offload && retryOffload) {
          console.warn(`[retry] ${path.basename(outPath)} code=${code} tail=${tail.slice(-200)}`);
          return attempt(true);
        }
        reject(new Error(`sd-cli failed for ${outPath} code=${code}: ${tail.slice(-500)}`));
      });
    };
    attempt(Boolean(sd.offloadToCpu));
  });
}

function resolveRef(refToken, paths) {
  const [kind, id] = refToken.split(':');
  if (kind === 'char') return paths.characters[id];
  if (kind === 'loc') return paths.locations[id];
  return undefined;
}

const paths = { characters: {}, locations: {}, keyframes: {} };
const manifestPath = path.join(MEDIA_ROOT, 'image-manifest.json');
try {
  Object.assign(paths, JSON.parse(await fs.readFile(manifestPath, 'utf8')));
} catch { /* first run */ }

const mode = process.argv[2] || 'all';

if (mode === 'assets' || mode === 'all') {
  for (const c of production.characters) {
    const out = path.join(DIR_CHAR, `${c.id}.png`);
    paths.characters[c.id] = out;
    const exists = await fs.stat(out).then((s) => s.size > 20000).catch(() => false);
    if (exists) { console.log(`skip ${c.id}`); continue; }
    console.log(`=== character ${c.id} (seed ${seedFor(c.id)}) ===`);
    await runSdCli({ prompt: c.sheetPrompt, negative: c.negative, outPath: out, seed: seedFor(c.id) });
    await fs.writeFile(manifestPath, JSON.stringify(paths, null, 2));
  }
  for (const l of production.locations) {
    const out = path.join(DIR_LOC, `${l.id}.png`);
    paths.locations[l.id] = out;
    const exists = await fs.stat(out).then((s) => s.size > 20000).catch(() => false);
    if (exists) { console.log(`skip ${l.id}`); continue; }
    console.log(`=== location ${l.id} (seed ${seedFor(l.id)}) ===`);
    await runSdCli({ prompt: l.platePrompt, negative: l.negative, outPath: out, seed: seedFor(l.id) });
    await fs.writeFile(manifestPath, JSON.stringify(paths, null, 2));
  }
}

if (mode === 'keyframes' || mode === 'all' || mode === 'stills') {
  for (const shot of production.shots) {
    // 'stills' 模式为 R2V 镜头也生成故事板静态帧（仅用于 animatic，不作为 H3 首帧）
    if (shot.mode === 'r2v' && mode !== 'stills') continue;
    const suffix = mode === 'stills' && shot.mode === 'r2v' ? '（故事板构图参考）' : '';
    const out = path.join(DIR_KEY, `${shot.id}.png`);
    paths.keyframes[shot.id] = out;
    const exists = await fs.stat(out).then((s) => s.size > 20000).catch(() => false);
    if (exists) { console.log(`skip ${shot.id}`); continue; }

    const refs = (shot.refs || []).map((r) => resolveRef(r, paths)).filter(Boolean);
    const prompt =
      `${shot.h3Prompt}\n` +
      '以上内容的静态电影关键帧定格画面，构图完整，动态瞬间清晰，无运动拖影。' +
      '9:16竖屏，超写实电影摄影，自然皮肤质感，体积光，浅景深，胶片颗粒，无字幕无水印。';
    console.log(`=== keyframe ${shot.id} ${shot.title} (refs=${refs.length}, seed ${seedFor(shot.id)}) ===`);
    await runSdCli({ prompt, outPath: out, refs, seed: seedFor(shot.id) });
    await fs.writeFile(manifestPath, JSON.stringify(paths, null, 2));
  }
}

await fs.writeFile(manifestPath, JSON.stringify(paths, null, 2));
console.log('IMAGE MANIFEST DONE', manifestPath);
