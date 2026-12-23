// CineForge 本地专业美术设定生成器（Qwen-Image 2.1 INT8 + sd-cli）
// 产出：角色肖像/三视图/表情/服化、独立道具多视图、场景状态图。
// Usage:
//   node gen-bible-qwen.mjs check
//   node gen-bible-qwen.mjs portraits
//   node gen-bible-qwen.mjs sheets
//   node gen-bible-qwen.mjs props
//   node gen-bible-qwen.mjs scenes
//   node gen-bible-qwen.mjs all
//   node gen-bible-qwen.mjs all --only=yunjue-turnaround --force
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const cliProductionDir = process.argv.find((a) => a.startsWith('--production='))?.split('=')[1];
const PROD_DIR = path.resolve(
  cliProductionDir ||
    process.env.CINEFORGE_PRODUCTION_DIR ||
    path.join(ROOT, 'productions', 'duanjian-h3-ep01'),
);
const PRODUCTION = JSON.parse(await fs.readFile(path.join(PROD_DIR, 'production.json'), 'utf8'));
const BIBLE = JSON.parse(await fs.readFile(path.join(PROD_DIR, 'bible-manifest.json'), 'utf8'));

let STYLE_CONTEXT = null;
try {
  STYLE_CONTEXT = process.env.CINEFORGE_STYLE_CONTEXT
    ? JSON.parse(process.env.CINEFORGE_STYLE_CONTEXT)
    : null;
} catch {
  STYLE_CONTEXT = null;
}

if (!STYLE_CONTEXT && PRODUCTION.project) {
  const p = PRODUCTION.project;
  STYLE_CONTEXT = {
    imageDirectiveZh: [
      p.style ? `统一影像风格：${p.style}。` : '',
      p.palette ? `统一色彩与光影：${p.palette}。` : '',
      '角色、场景和道具必须符合同一部剧集的题材、时代、色彩和电影质感。',
    ].filter(Boolean).join(''),
    negativeZh: '',
  };
}

if (STYLE_CONTEXT?.imageDirectiveZh) {
  const basePrefix = STYLE_CONTEXT.imageDirectiveZh;
  for (const group of BIBLE.characters ?? []) {
    for (const item of group.items ?? []) {
      if (!item.prompt) continue;
      let prefix = basePrefix;
      // 服化页是无人静物板；通用风格里的“定妆照/人物”指令会诱导模型生成全身角色。
      if (item.kind === 'costume_detail') {
        prefix = prefix.replace(/[^。；]*(?:定妆照|肖像)[^。；]*以人物[^。；]*。?/g, '');
      }
      if (prefix && !item.prompt.includes(prefix)) item.prompt = `${prefix}${item.prompt}`;
    }
  }
  for (const group of [...(BIBLE.props ?? []), ...(BIBLE.scenes ?? [])]) {
    if (group.prompt && !group.prompt.includes(basePrefix)) {
      group.prompt = `${basePrefix}${group.prompt}`;
    }
  }
}
if (STYLE_CONTEXT?.negativeZh) {
  BIBLE.globalNegative = `${BIBLE.globalNegative ?? ''},${STYLE_CONTEXT.negativeZh}`;
}

const settingsPath =
  process.env.CINEFORGE_SETTINGS ||
  path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'cineforge-studio', 'settings.json');
let settings = {};
try { settings = JSON.parse(await fs.readFile(settingsPath, 'utf8')); } catch { /* optional */ }

const MEDIA = PRODUCTION.project.mediaRoot.replace(/\//g, path.sep);
const MODEL_ROOT = process.env.COMFY_MODELS_DIR || path.join(ROOT, 'runtime', 'comfyui', 'models');
const MODELS = {
  diffusion: process.env.QWEN_IMAGE_MODEL || path.join(MODEL_ROOT, 'diffusion_models', 'qwen_image_2.1_int8_convrot.safetensors'),
  textEncoder: process.env.QWEN_IMAGE_TE || path.join(MODEL_ROOT, 'text_encoders', 'qwen3vl_8b_int8_convrot.safetensors'),
  vae: process.env.QWEN_IMAGE_VAE || path.join(MODEL_ROOT, 'vae', 'qwen_image_2.1_vae_bf16.safetensors'),
};
const modelKind =
  process.env.BIBLE_BACKEND || (/qwen_image/i.test(MODELS.diffusion) ? 'qwen21' : 'flux2');
const outputDirName =
  process.env.BIBLE_DIR || (modelKind === 'qwen21' ? 'bible-local' : `bible-${modelKind}`);
const OUT_ROOT = path.join(MEDIA, outputDirName);
const REPO_ROOT = path.join(PROD_DIR, outputDirName);
const SD_CLI = settings.sdLocal?.sdCliPath || path.join(ROOT, 'runtime', 'sd', 'sd-cli.exe');
const ENGINE = process.env.BIBLE_ENGINE || (modelKind === 'qwen21' ? 'comfy' : 'sdcli');
const COMFY_URL = (process.env.COMFY_URL || settings.comfy?.baseUrl || 'http://127.0.0.1:8188').replace(/\/$/, '');
const COMFY_TIMEOUT_MS = Number(process.env.COMFY_TIMEOUT_MS || 1_800_000);
const EXPECTED_BYTES = {
  'qwen_image_2.1_int8_convrot.safetensors': 7_256_783_064,
  'qwen3vl_8b_int8_convrot.safetensors': 9_350_798_360,
  'qwen_image_2.1_vae_bf16.safetensors': 675_509_688,
};

for (const d of ['characters', 'props', 'scenes']) {
  await fs.mkdir(path.join(OUT_ROOT, d), { recursive: true });
}

const mode = process.argv[2] || 'all';
const onlyId = process.argv.find((a) => a.startsWith('--only='))?.split('=')[1];
const ownerId = process.argv.find((a) => a.startsWith('--owner='))?.split('=')[1];
const force = process.argv.includes('--force');
const varySeed = process.argv.includes('--vary-seed');
const referenceImageArg = process.argv
  .find((a) => a.startsWith('--reference-image='))
  ?.slice('--reference-image='.length);
const cliSteps = Number(process.argv.find((a) => a.startsWith('--steps='))?.split('=')[1]);
if (Number.isFinite(cliSteps) && cliSteps > 0) process.env.BIBLE_STEPS = String(Math.round(cliSteps));

function seedFor(id) {
  return crypto.createHash('sha1').update(`duanjian-qwen-bible:${id}`).digest().readUInt32BE(0) % 2147483647;
}

function variationSeedFor(id) {
  const nonce = crypto.randomBytes(8).toString('hex');
  return crypto.createHash('sha1').update(`duanjian-qwen-bible-variation:${id}:${nonce}`).digest().readUInt32BE(0) % 2147483647;
}

const KIND_NEGATIVE_PROMPTS = {
  costume_detail:
    '人物, 人像, 人脸, 头部, 头发, 脖颈, 手, 手指, 人体, 身体, 模特, 人台, 穿着衣服的人, 站立角色, 全身角色, 武器, 剑, 长刀, 匕首, 法器, 长柄物体, people, person, human, face, head, hair, neck, hands, fingers, body, mannequin, model wearing clothes, standing character, full-body character, sword, weapon, dagger, staff',
  scene_state:
    '人物, 人像, 人脸, 人影, 角色, 主角, 修士, 人群, 动物, 站立的人, 战斗中的人, people, person, human, face, silhouette, character, crowd, animal',
};

async function checkModels() {
  const required = ENGINE === 'comfy' ? { ...MODELS } : { sdCli: SD_CLI, ...MODELS };
  const missing = [];
  for (const [k, p] of Object.entries(required)) {
    // eslint-disable-next-line no-await-in-loop
    const stat = await fs.stat(p).catch(() => null);
    const minBytes = k === 'sdCli' ? 10 * 1024 : 1024 * 1024;
    const expected = EXPECTED_BYTES[path.basename(p)];
    const ok =
      stat?.isFile() &&
      stat.size > minBytes &&
      (!expected || stat.size === expected);
    if (!ok) {
      missing.push(
        `${k}: ${p}${stat && expected ? ` (${stat.size}/${expected} bytes)` : ''}`,
      );
    }
  }
  return missing;
}

async function checkComfy() {
  if (ENGINE !== 'comfy') return [];
  try {
    const [statsRes, objectRes] = await Promise.all([
      fetch(`${COMFY_URL}/system_stats`, { signal: AbortSignal.timeout(4000) }),
      fetch(`${COMFY_URL}/object_info`, { signal: AbortSignal.timeout(8000) }),
    ]);
    if (!statsRes.ok || !objectRes.ok) return [`ComfyUI HTTP ${statsRes.status}/${objectRes.status}`];
    const info = await objectRes.json();
    const requiredNodes = [
      'UNETLoader',
      'CLIPLoader',
      'VAELoader',
      'TextEncodeQwenImage21',
      'QwenImage21Cache',
      'EmptyLatentImage',
      'KSampler',
      'VAEDecode',
      'SaveImage',
    ];
    return requiredNodes.filter((name) => !info[name]).map((name) => `ComfyUI 缺少节点 ${name}`);
  } catch (err) {
    return [`无法连接 ComfyUI ${COMFY_URL}: ${err instanceof Error ? err.message : String(err)}`];
  }
}

async function uploadComfyImage(absPath) {
  const bytes = await fs.readFile(absPath);
  const form = new FormData();
  form.append('image', new Blob([bytes]), path.basename(absPath));
  form.append('overwrite', 'true');
  const res = await fetch(`${COMFY_URL}/upload/image`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`上传参考图失败 ${res.status}: ${await res.text().catch(() => '')}`);
  const data = await res.json();
  if (!data.name) throw new Error('ComfyUI 未返回上传图片名');
  return data.name;
}

async function runComfy({
  prompt,
  negative,
  outPath,
  width,
  height,
  seed,
  referenceImage,
  referenceMode,
}) {
  const steps = Number(process.env.BIBLE_STEPS || BIBLE.defaults.steps || 25);
  const cfg = Number(process.env.BIBLE_CFG || BIBLE.defaults.cfgScale || 1);
  const imageName = referenceImage ? await uploadComfyImage(referenceImage) : null;
  const identityPrefix = !imageName
    ? ''
    : referenceMode === 'portrait-sync'
      ? `参考图 <image1> 是该角色已确认的定妆原照。请进行高保真肖像标准化扩图，输出 ${width}×${height} 竖版角色定妆肖像：严格保留原照的五官比例、年龄感、表情、发型、妆造、服装结构、材质、配色与所有可见身份特征；不要换脸、不要改变人物身份。完整保留头部并自然延展被裁切的发饰、肩颈、服装和背景，补齐为干净的电影级半身/七分身构图；扩展区域必须与原照的光线、透视、服装纹样和材质连续，不添加无关人物、文字、水印或现代物品。\n\n`
      : `参考图 <image1> 是该角色已确认的定妆/身份参考。严格保持同一人物的五官比例、年龄、发型、妆造、服装结构、材质与配色；只生成当前设定页，不改变世界观和人物身份。\n\n`;
  const finalPrompt = imageName ? `${identityPrefix}${prompt}` : prompt;

  const graph = {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: path.basename(MODELS.diffusion), weight_dtype: 'default' },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: path.basename(MODELS.textEncoder), type: 'qwen_image' },
    },
    '3': {
      class_type: 'VAELoader',
      inputs: { vae_name: path.basename(MODELS.vae) },
    },
    '4': {
      class_type: 'QwenImage21Cache',
      // 含参考图时默认走 CPU 锁定内存前缀缓存，避免 ComfyUI 0.49 Dynamic VRAM 换出导致花图。
      inputs: { model: ['1', 0], device: imageName ? 'cpu' : 'auto', dtype: 'default' },
    },
    '6': {
      class_type: 'TextEncodeQwenImage21',
      inputs: {
        clip: ['2', 0],
        prompt: finalPrompt,
        negative_prompt: negative,
        resolution: 1024,
        ...(imageName
          ? { vae: ['3', 0], 'images.image_1': ['10', 0] }
          : {}),
      },
    },
    '7': {
      class_type: 'EmptyLatentImage',
      inputs: { width, height, batch_size: 1 },
    },
    '8': {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['6', 1],
        latent_image: ['7', 0],
        seed,
        steps,
        cfg,
        sampler_name: BIBLE.defaults.sampler || 'euler',
        scheduler: BIBLE.defaults.scheduler || 'simple',
        denoise: 1,
      },
    },
    '9': {
      class_type: 'VAEDecode',
      inputs: { samples: ['8', 0], vae: ['3', 0] },
    },
    '11': {
      class_type: 'SaveImage',
      inputs: { images: ['9', 0], filename_prefix: `cineforge_bible/${path.basename(outPath, '.png')}` },
    },
  };
  if (imageName) {
    graph['10'] = { class_type: 'LoadImage', inputs: { image: imageName } };
  }

  console.log(
    `[qwen21-comfy] ${path.basename(outPath)} ${width}x${height} steps=${steps} cfg=${cfg} seed=${seed}${imageName ? ' ref=<image1>' : ' t2i'}`,
  );

  const submitRes = await fetch(`${COMFY_URL}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: crypto.randomUUID() }),
  });
  if (!submitRes.ok) {
    const text = await submitRes.text().catch(() => submitRes.statusText);
    throw new Error(`ComfyUI 提交失败 ${submitRes.status}: ${text.slice(0, 1800)}`);
  }
  const submitted = await submitRes.json();
  const promptId = submitted.prompt_id;
  if (!promptId) throw new Error('ComfyUI 未返回 prompt_id');

  const deadline = Date.now() + COMFY_TIMEOUT_MS;
  let lastLog = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    const histRes = await fetch(`${COMFY_URL}/history/${promptId}`, {
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    if (!histRes?.ok) continue;
    const history = await histRes.json();
    const entry = history[promptId];
    if (!entry) {
      if (Date.now() - lastLog > 15000) {
        console.log(`  rendering... ${Math.round((COMFY_TIMEOUT_MS - (deadline - Date.now())) / 1000)}s`);
        lastLog = Date.now();
      }
      continue;
    }
    if (entry.status?.status_str === 'error') {
      throw new Error(`ComfyUI 执行失败: ${JSON.stringify(entry.status?.messages || []).slice(-1800)}`);
    }
    const images = Object.values(entry.outputs || {}).flatMap((o) => o.images || []);
    const picked = images.find((img) => /\.(png|jpg|jpeg|webp)$/i.test(img.filename));
    if (!picked) continue;

    const viewUrl = new URL(`${COMFY_URL}/view`);
    viewUrl.searchParams.set('filename', picked.filename);
    if (picked.subfolder) viewUrl.searchParams.set('subfolder', picked.subfolder);
    viewUrl.searchParams.set('type', picked.type || 'output');
    const fileRes = await fetch(viewUrl, { signal: AbortSignal.timeout(60_000) });
    if (!fileRes.ok) throw new Error(`下载生成图失败 ${fileRes.status}`);
    const buf = Buffer.from(await fileRes.arrayBuffer());
    await fs.writeFile(outPath, buf);
    if (buf.length < 30_000) throw new Error(`生成文件过小: ${buf.length} bytes`);
    return outPath;
  }
  throw new Error(`ComfyUI 渲染超时 (${COMFY_TIMEOUT_MS / 60000}min): ${path.basename(outPath)}`);
}

function runSd(params) {
  if (ENGINE === 'comfy') return runComfy(params);
  const { prompt, negative, outPath, width, height, seed, referenceImage, editStrength = 0.88 } = params;
  return new Promise((resolve, reject) => {
    const steps = Number(process.env.BIBLE_STEPS || BIBLE.defaults.steps || 25);
    const args = [
      '--diffusion-model', MODELS.diffusion,
      '--llm', MODELS.textEncoder,
      '--vae', MODELS.vae,
      '-p', prompt,
      '-n', negative,
      '-W', String(width),
      '-H', String(height),
      '--steps', String(steps),
      '--cfg-scale', String(BIBLE.defaults.cfgScale ?? 1),
      '-s', String(seed),
      '--rng', 'cpu',
      '--attn-type', 'off,diffusion=flash',
      '-o', outPath,
    ];
    if (referenceImage && modelKind === 'qwen21') {
      args.push('--init-img', referenceImage, '--strength', String(editStrength), '--img-cfg-scale', '1.0');
    } else if (referenceImage) {
      args.push('-r', referenceImage, '--img-cfg-scale', '1.0');
    }

    const attempt = (offload) => {
      const finalArgs = [...args];
      if (offload) finalArgs.push('--offload-to-cpu', '--vae-tiling');
      const refLabel = referenceImage ? (modelKind === 'qwen21' ? ' edit=identity' : ' ref=identity') : ' t2i';
      console.log(`[${modelKind}-bible] ${path.basename(outPath)} ${width}x${height} steps=${steps} seed=${seed}${refLabel}${offload ? ' cpu-offload' : ''}`);
      const proc = spawn(SD_CLI, finalArgs, { cwd: path.dirname(SD_CLI), windowsHide: true });
      let tail = '';
      const onData = (buf) => {
        const text = buf.toString();
        tail = (tail + text).slice(-6000);
        const m = text.match(/(\d+)\s*\/\s*(\d+)/);
        if (m) process.stdout.write(`\r  step ${m[1]}/${m[2]}   `);
      };
      proc.stdout.on('data', onData);
      proc.stderr.on('data', onData);
      proc.on('error', reject);
      proc.on('exit', async (code) => {
        process.stdout.write('\n');
        const ok = code === 0 && (await fs.stat(outPath).then((s) => s.size > 30000).catch(() => false));
        if (ok) return resolve(outPath);
        if (!offload) {
          console.warn(`[retry-offload] code=${code}; tail=${tail.slice(-300).replace(/\s+/g, ' ')}`);
          return attempt(true);
        }
        reject(new Error(`sd-cli failed ${path.basename(outPath)} code=${code}: ${tail.slice(-900)}`));
      });
    };
    attempt(Boolean(BIBLE.defaults.offloadToCpu));
  });
}

function costumePromptFor(item, identity = '') {
  // Qwen CFG=1 时负向词权重很弱，反复写“人物/剑/禁止武器”反而会激活这些概念。
  // 服化页只保留视觉风格、服装材质和明确的垂直俯拍静物构图。
  const visualPrefix = (STYLE_CONTEXT?.imageDirectiveZh || '')
    .split(/剧情基调与叙事语境|所有角色、服装、道具和场景/)
    .map((part) => part.trim())
    .find(Boolean);

  const clothingSegments = identity
    .split(/[。；，,\n]/)
    .map((segment) => segment.replace(/^.*?服装材质：/, '').trim())
    .filter(Boolean)
    .filter((segment) =>
      /(袍|衣|裙|衫|服装|面料|布料|刺绣|腰带|丝绦|鞋|靴|丝绸|纱|锦|缎|材质|配色|领口|袖口)/.test(segment),
    )
    .filter((segment) => !/(剑|刀|枪|武器|法器|兵器|长柄|手持)/.test(segment));

  return [
    visualPrefix,
    '90度正上方垂直俯拍的影视服装静物设定板，相机位于桌面正上方，所有服饰均折叠或平整铺在中性灰桌面上，布料与桌面贴合，柔和均匀棚拍光。',
    ...clothingSegments,
    '长袍、裙衫、面料样片、腰带、鞋履、发饰、玉佩和首饰按服装资料板整齐平铺陈列；陈列内容仅限纺织品、鞋履和可穿戴饰品，材质、配色和纹样与本剧统一。',
  ]
    .filter(Boolean)
    .join('。');
}

function scenePromptFor(item) {
  // 场景页只保留影像技术风格和空间描述；剧情摘要、角色导演指令和对白节奏会诱导 Qwen 画出人物。
  const visualPrefix = (STYLE_CONTEXT?.imageDirectiveZh || '')
    .split(/剧情基调与叙事语境|所有角色、服装、道具和场景/)
    .map((part) => part.trim())
    .find(Boolean);

  const marker = '专业影视场景状态设定图';
  let sceneBody = item.prompt.includes(marker)
    ? item.prompt.slice(item.prompt.indexOf(marker))
    : item.prompt;

  sceneBody = sceneBody
    .replace(/默认无人物或仅保留不清晰远景剪影/g, '完全无人物的纯场景空镜')
    .replace(/(?:默认)?无人物(?:或仅保留不清晰远景剪影)?/g, '完全无人物、无人影、无角色');

  return [
    visualPrefix,
    sceneBody,
    '本图只表现建筑、地形、植被、陈设、天气、光影和氛围；画面中绝对没有人物、人脸、人影、角色、动物或正在战斗的生命体，不出现文字、水印和现代穿帮元素。',
  ]
    .filter(Boolean)
    .join('。');
}

const allItems = [];
for (const c of BIBLE.characters) {
  for (const item of c.items) {
    const resolvedPrompt = item.kind === 'costume_detail'
      ? costumePromptFor(item, c.identity)
      : item.prompt.replaceAll('{identity}', c.identity);
    allItems.push({
      ...item,
      category: 'characters',
      prompt: resolvedPrompt,
      characterId: c.id,
    });
  }
}
for (const item of BIBLE.props ?? []) {
  allItems.push({ ...item, category: 'props', ownerId: item.id });
}
for (const item of BIBLE.scenes ?? []) {
  allItems.push({
    ...item,
    category: 'scenes',
    ownerId: item.id,
    prompt: item.kind === 'scene_state' ? scenePromptFor(item) : item.prompt,
  });
}

const byId = new Map(allItems.map((i) => [i.id, i]));
const manifestPath = path.join(OUT_ROOT, 'bible-manifest.json');
let manifest = { schema: 'cineforge.localBible/v2', updatedAt: null, items: {} };
try { manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')); } catch { /* first run */ }
manifest.schema = 'cineforge.localBible/v2';
manifest.backend = modelKind;
manifest.engine = ENGINE;
manifest.comfyUrl = ENGINE === 'comfy' ? COMFY_URL : undefined;
manifest.localOnly = true;
manifest.models = MODELS;

function selected(item) {
  if (onlyId) {
    if (item.id === onlyId) return true;
    // 单独补设定页时允许带上缺失的肖像依赖；快速重绘肖像本身不触发后续全套。
    return mode !== 'portraits' && item.dependsOn === onlyId;
  }

  const ownerMatch = ownerId
    ? item.characterId === ownerId || item.ownerId === ownerId
    : true;

  let modeMatch = true;
  if (mode === 'all') modeMatch = true;
  else if (mode === 'characters') modeMatch = item.category === 'characters';
  else if (mode === 'sheets') {
    modeMatch = item.category === 'characters' && item.kind !== 'portrait';
  } else if (mode === 'portraits') modeMatch = item.kind === 'portrait';
  else if (mode === 'props') modeMatch = item.category === 'props';
  else if (mode === 'scenes') modeMatch = item.category === 'scenes';
  else modeMatch = false;

  return ownerMatch && modeMatch;
}

async function ensureItem(id, forceRegen = false, seedOverride = null) {
  const item = byId.get(id);
  if (!item) throw new Error(`unknown bible item ${id}`);
  const outPath = path.join(OUT_ROOT, item.category, `${item.id}.png`);
  const repoPath = path.join(REPO_ROOT, item.category, `${item.id}.png`);
  const exists = await fs.stat(outPath).then((s) => s.size > 30000).catch(() => false);

  if (exists && !forceRegen) {
    console.log(`[bible-item] skip ${item.id}`);
    manifest.items[id] = { ...manifest.items[id], path: outPath, status: 'skipped' };
    return outPath;
  }

  if (exists && forceRegen) {
    const versionDir = path.join(OUT_ROOT, 'versions', item.category);
    await fs.mkdir(versionDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(versionDir, `${item.id}.${stamp}.png`);
    await fs.copyFile(outPath, backupPath);
    console.log(`[bible-item] backup ${item.id} -> ${backupPath}`);
  }

  console.log(`[bible-item] start ${item.id} ${item.width}x${item.height}`);

  const externalReferenceImage =
    referenceImageArg && onlyId === item.id && item.kind === 'portrait'
      ? path.resolve(referenceImageArg)
      : null;
  if (externalReferenceImage) {
    const stat = await fs.stat(externalReferenceImage).catch(() => null);
    if (!stat?.isFile()) {
      throw new Error(`--reference-image 文件不存在：${externalReferenceImage}`);
    }
  }

  let referenceImage = externalReferenceImage ?? undefined;
  if (!referenceImage && item.dependsOn && item.useIdentityReference !== false) {
    referenceImage = await ensureItem(item.dependsOn, false);
  }

  const seed = seedOverride ?? seedFor(item.id);
  const prompt = item.prompt;
  const negative = [
    BIBLE.globalNegative,
    item.negativePrompt,
    KIND_NEGATIVE_PROMPTS[item.kind],
  ].filter(Boolean).join(',');

  await runSd({
    prompt,
    negative,
    outPath,
    width: item.width,
    height: item.height,
    seed,
    referenceImage,
    referenceMode: externalReferenceImage ? 'portrait-sync' : undefined,
    editStrength: externalReferenceImage
      ? 0.72
      : item.kind === 'turnaround'
        ? 0.9
        : 0.86,
  });

  await fs.mkdir(path.dirname(repoPath), { recursive: true });
  await fs.copyFile(outPath, repoPath);
  manifest.items[id] = {
    status: 'done',
    path: outPath,
    repoPath,
    width: item.width,
    height: item.height,
    seed,
    seedMode: seedOverride ? 'manual-variation' : 'fixed',
    dependsOn: item.dependsOn || null,
    updatedAt: new Date().toISOString(),
  };
  manifest.updatedAt = new Date().toISOString();
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  console.log(`[bible-item] done ${item.id}`);
  return outPath;
}

if (mode === 'check') {
  const missing = [...(await checkModels()), ...(await checkComfy())];
  if (missing.length) {
    console.error('MISSING:\n' + missing.join('\n'));
    process.exit(2);
  }
  console.log(`Qwen bible ready via ${ENGINE}:`, JSON.stringify(MODELS, null, 2));
  process.exit(0);
}

const missing = [...(await checkModels()), ...(await checkComfy())];
if (missing.length) {
  console.error('本地 Qwen 工作流未就绪：\n' + missing.join('\n') + '\n请先运行 scripts/h3/download-image-models.ps1，并确认 ComfyUI 已启动。');
  process.exit(2);
}

// 肖像优先，其次其他设定；道具/场景互不依赖。
const ordered = allItems
  .filter(selected)
  .sort((a, b) => Number(a.kind !== 'portrait') - Number(b.kind !== 'portrait'));

console.log(
  `Qwen bible mode=${mode} items=${ordered.length}${onlyId ? ` only=${onlyId}` : ''}${ownerId ? ` owner=${ownerId}` : ''}`,
);
for (const item of ordered) {
  const seedOverride =
    varySeed && onlyId && item.id === onlyId ? variationSeedFor(item.id) : null;
  await ensureItem(item.id, force, seedOverride);
}
manifest.updatedAt = new Date().toISOString();
await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
console.log('BIBLE DONE', OUT_ROOT);
