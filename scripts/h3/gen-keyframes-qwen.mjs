// CineForge EP1 Qwen-Image 2.1 本地关键帧生成器
// 使用 bible-local 中的角色/场景/独立道具作为多参考，生成 9:16 H3 首帧。
// 不读取旧云端图，也不覆盖旧 keyframes 目录。
//
// Usage:
//   node gen-keyframes-qwen.mjs check
//   node gen-keyframes-qwen.mjs all
//   node gen-keyframes-qwen.mjs all --only=s07 --force
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const PROD_DIR = path.join(ROOT, 'productions', 'duanjian-h3-ep01');
const PRODUCTION = JSON.parse(await fs.readFile(path.join(PROD_DIR, 'production.json'), 'utf8'));

const settingsPath =
  process.env.CINEFORGE_SETTINGS ||
  path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'cineforge-studio', 'settings.json');
let settings = {};
try { settings = JSON.parse(await fs.readFile(settingsPath, 'utf8')); } catch { /* optional */ }

const MEDIA = PRODUCTION.project.mediaRoot.replace(/\//g, path.sep);
const BIBLE_DIR = process.env.BIBLE_DIR || path.join(MEDIA, 'bible-local');
const OUT_DIR = process.env.KEYFRAME_QWEN_DIR || path.join(MEDIA, 'keyframes-qwen');
const REPO_OUT_DIR = path.join(PROD_DIR, 'keyframes-qwen');
const COMFY_URL = (process.env.COMFY_URL || settings.comfy?.baseUrl || 'http://127.0.0.1:8188').replace(/\/$/, '');
const TIMEOUT_MS = Number(process.env.COMFY_TIMEOUT_MS || 1_800_000);
const WIDTH = Number(process.env.QWEN_KEYFRAME_WIDTH || 896);
const HEIGHT = Number(process.env.QWEN_KEYFRAME_HEIGHT || 1536);
const STEPS = Number(process.env.QWEN_KEYFRAME_STEPS || 25);

const MODEL_ROOT = process.env.COMFY_MODELS_DIR || path.join(ROOT, 'runtime', 'comfyui', 'models');
const MODELS = {
  diffusion: process.env.QWEN_IMAGE_MODEL || path.join(MODEL_ROOT, 'diffusion_models', 'qwen_image_2.1_int8_convrot.safetensors'),
  textEncoder: process.env.QWEN_IMAGE_TE || path.join(MODEL_ROOT, 'text_encoders', 'qwen3vl_8b_int8_convrot.safetensors'),
  vae: process.env.QWEN_IMAGE_VAE || path.join(MODEL_ROOT, 'vae', 'qwen_image_2.1_vae_bf16.safetensors'),
};

const mode = process.argv[2] || 'all';
const onlyId = process.argv.find((a) => a.startsWith('--only='))?.split('=')[1];
const force = process.argv.includes('--force');
const seedSalt = process.argv.find((a) => a.startsWith('--salt='))?.split('=')[1] || '';

await fs.mkdir(OUT_DIR, { recursive: true });
await fs.mkdir(REPO_OUT_DIR, { recursive: true });

function seedFor(id) {
  return crypto.createHash('sha1').update(`duanjian-qwen-keyframe:${id}`).digest().readUInt32BE(0) % 2147483647;
}

async function exists(p) {
  return fs.stat(p).then((s) => s.isFile() && s.size > 30_000).catch(() => false);
}

async function checkReady() {
  const missing = [];
  for (const [key, file] of Object.entries(MODELS)) {
    if (!(await exists(file))) missing.push(`${key}: ${file}`);
  }
  try {
    const [stats, objectRes] = await Promise.all([
      fetch(`${COMFY_URL}/system_stats`, { signal: AbortSignal.timeout(4000) }),
      fetch(`${COMFY_URL}/object_info`, { signal: AbortSignal.timeout(8000) }),
    ]);
    if (!stats.ok || !objectRes.ok) missing.push(`ComfyUI HTTP ${stats.status}/${objectRes.status}`);
    const info = await objectRes.json();
    for (const node of ['UNETLoader', 'CLIPLoader', 'VAELoader', 'QwenImage21Cache', 'TextEncodeQwenImage21', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage']) {
      if (!info[node]) missing.push(`缺少 Comfy 节点 ${node}`);
    }
  } catch (err) {
    missing.push(`无法连接 ComfyUI ${COMFY_URL}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return missing;
}

async function uploadImage(file) {
  const bytes = await fs.readFile(file);
  const form = new FormData();
  form.append('image', new Blob([bytes]), path.basename(file));
  form.append('overwrite', 'true');
  const res = await fetch(`${COMFY_URL}/upload/image`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`上传参考图失败 ${res.status}: ${await res.text().catch(() => '')}`);
  const data = await res.json();
  if (!data.name) throw new Error('上传接口未返回文件名');
  return data.name;
}

function cleanMotionPrompt(text) {
  return String(text)
    .replace(/<Picture\s*\d+>[\s\S]*?[。！？]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function referencePlan(shot) {
  const refs = [];
  const keyframeConfig = shot.keyframe || {};
  const postAwakening = shot.index >= 8;
  const charName = { yunjue: '云绝', luli: '陆离', taixu: '太虚长老' };
  const characterIds = keyframeConfig.characterIds ?? shot.characterIds ?? [];

  for (const cid of characterIds) {
    const file = path.join(BIBLE_DIR, 'characters', `${cid}-portrait.png`);
    refs.push({
      kind: 'character',
      name: charName[cid] || cid,
      file,
      guide: `是角色${charName[cid] || cid}的唯一脸部、发型与服装身份参考；只提取人物身份和服装，不复制肖像摆拍构图、纯色背景或半身裁切。`,
    });
  }

  if (keyframeConfig.scene !== false) {
    if (shot.locationId === 'wensword_cliff') {
      refs.push({
        kind: 'scene',
        name: postAwakening ? '问剑崖觉醒状态' : '问剑崖',
        file: path.join(BIBLE_DIR, 'scenes', postAwakening ? 'wensword-cliff-awakened.png' : 'wensword-cliff-empty.png'),
        guide: postAwakening
          ? '是问剑崖在星魂觉醒后的空间结构、青石剑台、云海与金青灵光参考；保持场景布局一致。'
          : '是问剑崖青石剑台、插地古剑、云海雷云与冷青光影参考；保持场景布局一致。',
      });
    } else if (shot.locationId === 'golden_gate') {
      refs.push({
        kind: 'scene',
        name: '云海天门',
        file: path.join(BIBLE_DIR, 'scenes', 'golden-gate.png'),
        guide: '是云海天门的建筑结构、抽象浮雕、金色光柱与空间尺度参考；不得添加匾额、汉字或现代塔碑结构。',
      });
    }
  }

  const propMap = {
    s03: ['sword-broken'],
    s04: ['luli-sword'],
    s05: ['sword-broken', 'luli-sword'],
    s06: ['taixu-whisk'],
    s08: ['sword-awakened'],
    s11: ['luli-sword'],
    s13: ['sword-awakened', 'luli-sword'],
    s14: ['taixu-whisk'],
  };
  const propIds = keyframeConfig.props ?? propMap[shot.id] ?? [];
  for (const pid of propIds) {
    refs.push({
      kind: 'prop',
      name: pid,
      file: path.join(BIBLE_DIR, 'props', `${pid}.png`),
      guide: '是独立道具结构、材质和配色参考；只提取道具本身，不复制设定页的多格排版、标签或背景。',
    });
  }

  return refs.slice(0, keyframeConfig.maxRefs ?? 5);
}

function buildPrompt(shot, refs) {
  const lines = [
    `生成一张竖屏 9:16 的超写实电影关键帧首帧，不是海报、分镜表、漫画或多格拼图。`,
    `镜头：${shot.shotSize || '电影中景'}，${shot.cameraAngle || '自然机位'}，${shot.cameraMove || '克制运镜'}；当前凝固瞬间：${shot.title}。`,
  ];

  refs.forEach((ref, i) => {
    lines.push(`<image${i + 1}> ${ref.name}${ref.guide}`);
  });

  const keyframeConfig = shot.keyframe || {};
  lines.push(keyframeConfig.prompt ? keyframeConfig.prompt : cleanMotionPrompt(shot.h3Prompt));
  if (keyframeConfig.constraints) lines.push(keyframeConfig.constraints);
  lines.push('构图必须为单一完整电影画面，人物手部、武器数量、剑的结构和空间关系准确；无字幕、无标题、无水印、无文字、无箭头、无分镜边框。');
  return lines.join('\n');
}

async function renderShot(shot) {
  const outPath = path.join(OUT_DIR, `${shot.id}.png`);
  const repoPath = path.join(REPO_OUT_DIR, `${shot.id}.png`);
  if ((await exists(outPath)) && !force) {
    console.log(`skip ${shot.id}`);
    return { shotId: shot.id, status: 'skipped', path: outPath };
  }

  const refs = referencePlan(shot);
  for (const ref of refs) {
    if (!(await exists(ref.file))) throw new Error(`${shot.id} 缺少参考资产: ${ref.file}`);
  }

  const uploaded = [];
  for (const ref of refs) {
    // eslint-disable-next-line no-await-in-loop
    uploaded.push(await uploadImage(ref.file));
  }

  const prompt = buildPrompt(shot, refs);
  const keyframeConfig = shot.keyframe || {};
  const negative = [
    '卡通，动漫，插画，3D塑料感，游戏低模，过度磨皮，网红脸，西式面孔，现代服饰，现代建筑，',
    '字幕，标题，汉字，字母，水印，logo，分镜格，多格拼图，边框，箭头，',
    '多余手指，多臂，多头，多脸，重复人物，肢体畸形，五官漂移，武器数量错误，多余的剑，道具与人物错误融合',
    keyframeConfig.negative || '',
  ].join('');
  const steps = Number(keyframeConfig.steps || STEPS);
  const seed = seedFor(
    `${shot.id}${seedSalt ? `:salt=${seedSalt}` : ''}${keyframeConfig.seedTag ? `:${keyframeConfig.seedTag}` : ''}`,
  );

  const imageInputs = {};
  uploaded.forEach((name, i) => {
    imageInputs[`images.image_${i + 1}`] = [`${20 + i}`, 0];
  });

  const graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: path.basename(MODELS.diffusion), weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: path.basename(MODELS.textEncoder), type: 'qwen_image' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: path.basename(MODELS.vae) } },
    // 多参考图场景下 ComfyUI 0.49 Dynamic VRAM 的 KVCacheModel (device='auto') 在显存不足时会损坏前缀 K/V；
    // 含参考图时默认走 CPU 锁定内存前缀缓存。
    '4': { class_type: 'QwenImage21Cache', inputs: { model: ['1', 0], device: uploaded.length > 0 ? 'cpu' : 'auto', dtype: 'default' } },
    '6': {
      class_type: 'TextEncodeQwenImage21',
      inputs: {
        clip: ['2', 0],
        prompt,
        negative_prompt: negative,
        resolution: 1024,
        vae: ['3', 0],
        ...imageInputs,
      },
    },
    '7': { class_type: 'EmptyLatentImage', inputs: { width: WIDTH, height: HEIGHT, batch_size: 1 } },
    '8': {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['6', 1],
        latent_image: ['7', 0],
        seed,
        steps,
        cfg: 1,
        sampler_name: 'euler',
        scheduler: 'simple',
        denoise: 1,
      },
    },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
    '99': {
      class_type: 'SaveImage',
      inputs: { images: ['9', 0], filename_prefix: `cineforge_keyframes_qwen/${shot.id}` },
    },
  };
  uploaded.forEach((name, i) => {
    graph[String(20 + i)] = { class_type: 'LoadImage', inputs: { image: name } };
  });

  console.log(`[qwen-keyframe] ${shot.id} ${WIDTH}x${HEIGHT} refs=${uploaded.length} seed=${seed} steps=${steps}`);
  const submit = await fetch(`${COMFY_URL}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: crypto.randomUUID() }),
  });
  if (!submit.ok) throw new Error(`提交失败 ${submit.status}: ${(await submit.text()).slice(0, 2000)}`);
  const submitted = await submit.json();
  const promptId = submitted.prompt_id;
  if (!promptId) throw new Error('未返回 prompt_id');

  const deadline = Date.now() + TIMEOUT_MS;
  let lastLog = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2500));
    const res = await fetch(`${COMFY_URL}/history/${promptId}`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!res?.ok) continue;
    const history = await res.json();
    const entry = history[promptId];
    if (!entry) {
      if (Date.now() - lastLog > 20_000) {
        console.log(`  rendering... ${Math.round((TIMEOUT_MS - (deadline - Date.now())) / 1000)}s left`);
        lastLog = Date.now();
      }
      continue;
    }

    if (entry.status?.status_str === 'error') {
      const execError = (entry.status.messages || []).find((m) => m?.[0] === 'execution_error')?.[1];
      throw new Error(
        `Comfy 执行失败 ${shot.id}: ${execError?.node_type || ''} ${execError?.exception_message || JSON.stringify(entry.status.messages).slice(-1200)}`,
      );
    }

    const image = Object.values(entry.outputs || {}).flatMap((o) => o.images || []).find((img) => /\.(png|jpg|jpeg|webp)$/i.test(img.filename));
    if (!image) continue;
    const view = new URL(`${COMFY_URL}/view`);
    view.searchParams.set('filename', image.filename);
    if (image.subfolder) view.searchParams.set('subfolder', image.subfolder);
    view.searchParams.set('type', image.type || 'output');
    const imgRes = await fetch(view, { signal: AbortSignal.timeout(120_000) });
    if (!imgRes.ok) throw new Error(`下载失败 ${imgRes.status}`);
    const buf = Buffer.from(await imgRes.arrayBuffer());
    if (buf.length < 30_000) throw new Error(`图片过小 ${buf.length}`);
    await fs.writeFile(outPath, buf);
    await fs.copyFile(outPath, repoPath);
    return { shotId: shot.id, status: 'done', path: outPath, repoPath, refs: refs.map((r) => r.file) };
  }
  throw new Error(`渲染超时: ${shot.id}`);
}

const missing = await checkReady();
if (mode === 'check') {
  if (missing.length) {
    console.error('MISSING:\n' + missing.join('\n'));
    process.exit(2);
  }
  console.log('Qwen keyframe pipeline ready:', { COMFY_URL, WIDTH, HEIGHT, STEPS, BIBLE_DIR, OUT_DIR });
  process.exit(0);
}
if (missing.length) {
  console.error('Qwen 关键帧管线未就绪:\n' + missing.join('\n'));
  process.exit(2);
}

let shots = PRODUCTION.shots;
if (onlyId) shots = shots.filter((s) => s.id === onlyId || s.index === Number(onlyId.replace(/^s?0*/, '')));
else if (process.argv.find((a) => a.startsWith('--shots='))) {
  const ids = process.argv.find((a) => a.startsWith('--shots=')).split('=')[1].split(',').map((s) => s.trim());
  shots = shots.filter((s) => ids.includes(s.id));
}

const manifestPath = path.join(OUT_DIR, 'keyframe-manifest.json');
let manifest = { schema: 'cineforge.qwenKeyframes/v1', updatedAt: null, items: {} };
try { manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')); } catch { /* first run */ }

for (const shot of shots) {
  // 串行执行，避免 16GB 显存并发导致 OOM。
  // eslint-disable-next-line no-await-in-loop
  const result = await renderShot(shot);
  manifest.items[shot.id] = {
    ...result,
    width: WIDTH,
    height: HEIGHT,
    seed: seedFor(shot.id),
    updatedAt: new Date().toISOString(),
  };
  manifest.updatedAt = new Date().toISOString();
  // eslint-disable-next-line no-await-in-loop
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
}
console.log('KEYFRAMES DONE', OUT_DIR);
