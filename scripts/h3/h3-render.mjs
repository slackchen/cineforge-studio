// CineForge MiniMax H3 本地渲染器（ComfyUI HTTP API）
// 当前实现：FL2VA I2V 首帧驱动；草稿默认 480x864 / 124 帧 / 8 step turbo。
// 对白全部后期 Qwen3-TTS，因此不接 audio_vae，输出无声画面，避免 H3 乱语。
//
// Usage:
//   node h3-render.mjs check
//   node h3-render.mjs render --shot=s03 --profile=draft
//   node h3-render.mjs all --profile=draft --limit=3
//   node h3-render.mjs render --shot=s07 --profile=final --steps=20
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const PROD_DIR = path.join(ROOT, 'productions', 'duanjian-h3-ep01');
const PRODUCTION = JSON.parse(await fs.readFile(path.join(PROD_DIR, 'production.json'), 'utf8'));
const ARGS = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, ...v] = a.replace(/^--/, '').split('=');
  return [k, v.length ? v.join('=') : true];
}));
const MEDIA = PRODUCTION.project.mediaRoot.replace(/\//g, path.sep);
const KEY_DIR = ARGS.keyDir
  ? path.resolve(ARGS.keyDir)
  : process.env.H3_KEY_DIR
    ? path.resolve(process.env.H3_KEY_DIR)
    : path.join(MEDIA, 'keyframes-qwen');
const RENDER_ROOT = path.join(
  MEDIA,
  ARGS.renderDir || process.env.H3_RENDER_DIR || 'renders-h3-qwen',
);
const REPORT_PATH = path.join(RENDER_ROOT, 'render-report.json');

const SERVER = ARGS.server || process.env.COMFY_URL || 'http://127.0.0.1:8188';
const CLIENT_ID = crypto.randomUUID();

const MODELS = {
  diffusion: ARGS.dit || 'minimax_h3_fl2va_pruned_w6a8.safetensors',
  textEncoder: ARGS.te || 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
  videoVae: 'minimax_h3_video_vae_int8_convrot.safetensors',
  audioVae: 'minimax_h3_audio_vae_fp32.safetensors',
  turboLora: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
};

const PROFILES = {
  draft: { width: 480, height: 864, length: 124, steps: 8, turbo: true },
  final: { width: 768, height: 1344, length: 124, steps: 20, turbo: false },
};

function seedFor(shotId, take = '01') {
  if (ARGS.seed) return Number(ARGS.seed);
  return crypto.createHash('sha1').update(`h3:${shotId}:${take}`).digest().readUInt32BE(0) % 2147483647;
}

// H3 帧网格：24fps，17k+5；5 秒请求向上取到 124 帧。
function frameGrid(seconds) {
  const rounded = Math.max(5, Math.round(seconds * 24));
  return rounded + ((5 - (rounded % 17)) % 17);
}

async function api(pathname, options = {}) {
  const res = await fetch(`${SERVER}${pathname}`, options);
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const detail = typeof data === 'object' ? JSON.stringify(data, null, 2).slice(0, 4000) : String(data).slice(0, 2000);
    throw new Error(`Comfy API ${pathname} ${res.status}: ${detail}`);
  }
  return data;
}

async function check() {
  const [stats, objectInfo, diffusion, encoders, vaes, loras] = await Promise.all([
    api('/system_stats'),
    api('/object_info'),
    api('/models/diffusion_models'),
    api('/models/text_encoders'),
    api('/models/vae'),
    api('/models/loras'),
  ]);
  const requiredNodes = ['MiniMaxH3ImageToVideo', 'CreateVideo', 'SaveVideo', 'VAEDecode', 'BasicScheduler'];
  const missingNodes = requiredNodes.filter((n) => !objectInfo[n]);
  const need = [
    ['diffusion_models', MODELS.diffusion, diffusion],
    ['text_encoders', MODELS.textEncoder, encoders],
    ['vae', MODELS.videoVae, vaes],
    ['loras', MODELS.turboLora, loras],
  ];
  const missingFiles = need.filter(([, file, list]) => !list.includes(file)).map(([folder, file]) => `${folder}/${file}`);
  const result = {
    server: SERVER,
    version: stats.system?.comfyui_version,
    gpu: stats.devices?.[0]?.name,
    vramFreeBytes: stats.devices?.[0]?.vram_free,
    missingNodes,
    missingFiles,
    ready: missingNodes.length === 0 && missingFiles.length === 0,
  };
  console.log(JSON.stringify(result, null, 2));
  return result;
}

async function uploadImage(filePath) {
  const buf = await fs.readFile(filePath);
  const form = new FormData();
  form.append('image', new Blob([buf], { type: 'image/png' }), path.basename(filePath));
  form.append('overwrite', 'true');
  form.append('type', 'input');
  const data = await api('/upload/image', { method: 'POST', body: form });
  if (!data?.name) throw new Error(`upload failed: ${JSON.stringify(data)}`);
  return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
}

function buildI2VGraph({ prompt, imageName, width, height, length, steps, seed, turbo }) {
  const modelSource = turbo ? '11' : '10';
  const graph = {
    10: { class_type: 'UNETLoader', inputs: { unet_name: MODELS.diffusion, weight_dtype: 'default' } },
    12: { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.textEncoder, type: 'minimax', device: 'default' } },
    13: { class_type: 'VAELoader', inputs: { vae_name: MODELS.videoVae } },
    20: { class_type: 'LoadImage', inputs: { image: imageName } },
    30: {
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: {
        clip: ['12', 0],
        vae: ['13', 0],
        prompt,
        width,
        height,
        length,
        first_frame: ['20', 0],
      },
    },
    40: { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    41: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'res_multistep' } },
    42: { class_type: 'BasicScheduler', inputs: { model: [modelSource, 0], scheduler: 'simple', steps, denoise: 1 } },
    43: { class_type: 'BasicGuider', inputs: { model: [modelSource, 0], conditioning: ['30', 0] } },
    44: {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['40', 0],
        guider: ['43', 0],
        sampler: ['41', 0],
        sigmas: ['42', 0],
        latent_image: ['30', 1],
      },
    },
    50: { class_type: 'VAEDecode', inputs: { samples: ['44', 0], vae: ['13', 0] } },
    60: { class_type: 'CreateVideo', inputs: { images: ['50', 0], fps: PRODUCTION.project.fps || 24 } },
    70: {
      class_type: 'SaveVideo',
      inputs: {
        video: ['60', 0],
        filename_prefix: `cineforge/${path.basename(RENDER_ROOT)}`,
        format: 'auto',
        codec: 'auto',
      },
    },
  };
  if (turbo) {
    graph[11] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: ['10', 0], lora_name: MODELS.turboLora, strength_model: 1.0 },
    };
  }
  return graph;
}

function finalPrompt(shot) {
  const motionPrompt = shot.keyframe?.h3Prompt || shot.h3Prompt;
  return [
    motionPrompt,
    '本镜头只生成画面与自然环境动态；无对白、无歌唱、无清晰人声、无口型特写说话，不生成字幕、文字、标识或水印。',
    '竖屏9:16，写实电影摄影，动作幅度克制且符合物理，主体身份、武器结构和场景布局保持稳定；镜头运动平滑，避免手持过冲、突然变焦、画面闪烁、物体瞬移、融化变形、液体变成武器、多余手臂、多把武器和画面文字。',
  ].join('\n');
}

async function waitForPrompt(promptId, timeoutMs = 60 * 60 * 1000, onTick) {
  const start = Date.now();
  let lastStatus = '';
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 5000));
    const history = await api(`/history/${promptId}`).catch(() => null);
    if (history?.[promptId]) {
      const item = history[promptId];
      if (item.status?.completed || item.outputs) return item;
      if (item.status?.status_str === 'error') {
        throw new Error(`Comfy execution error: ${JSON.stringify(item.status).slice(0, 3000)}`);
      }
    }
    const queue = await api('/queue').catch(() => null);
    const running = queue?.queue_running?.length || 0;
    const pending = queue?.queue_pending?.length || 0;
    const status = `running=${running} pending=${pending} elapsed=${Math.round((Date.now() - start) / 1000)}s`;
    if (status !== lastStatus) {
      console.log(`  ${status}`);
      lastStatus = status;
    }
    onTick?.();
  }
  throw new Error(`timeout after ${timeoutMs}ms: ${promptId}`);
}

function extractVideoFiles(historyItem) {
  const files = [];
  for (const nodeOutput of Object.values(historyItem.outputs || {})) {
    for (const key of ['videos', 'gifs', 'images']) {
      for (const f of nodeOutput[key] || []) {
        if (/\.(mp4|webm|mov|mkv)$/i.test(f.filename || '')) files.push(f);
      }
    }
  }
  return files;
}

async function downloadOutput(file, dest) {
  const qs = new URLSearchParams({
    filename: file.filename,
    subfolder: file.subfolder || '',
    type: file.type || 'output',
  });
  const res = await fetch(`${SERVER}/view?${qs}`);
  if (!res.ok) throw new Error(`download failed ${res.status} ${file.filename}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, buf);
  return dest;
}

async function ffprobe(file) {
  const { stdout } = await execFileP('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,r_frame_rate,nb_frames,duration',
    '-show_entries', 'format=duration,size',
    '-of', 'json', file,
  ]);
  return JSON.parse(stdout);
}

async function loadReport() {
  try { return JSON.parse(await fs.readFile(REPORT_PATH, 'utf8')); }
  catch { return { schema: 'cineforge.h3render/v1', server: SERVER, models: MODELS, renders: {} }; }
}
async function saveReport(report) {
  await fs.mkdir(RENDER_ROOT, { recursive: true });
  report.updatedAt = new Date().toISOString();
  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2));
}

async function renderShot(shot, profileName, take) {
  const profile = { ...PROFILES[profileName], ...(ARGS.steps ? { steps: Number(ARGS.steps) } : {}) };
  const keyframe = path.join(KEY_DIR, `${shot.id}.png`);
  await fs.access(keyframe).catch(() => {
    throw new Error(`缺少 Qwen 关键帧: ${keyframe}；请先运行 gen-keyframes-qwen.mjs all`);
  });
  const outDir = path.join(RENDER_ROOT, shot.id);
  const outFile = path.join(outDir, `${take}-${profileName}.mp4`);
  if (!ARGS.force && await fs.stat(outFile).then((s) => s.size > 100000).catch(() => false)) {
    console.log(`skip existing ${outFile}`);
    return { shotId: shot.id, file: outFile, skipped: true };
  }

  const seed = seedFor(shot.id, take);
  const imageName = await uploadImage(keyframe);
  const length = ARGS.frames ? Number(ARGS.frames) : frameGrid(shot.durationSec);
  const graph = buildI2VGraph({
    prompt: finalPrompt(shot),
    imageName,
    width: ARGS.width ? Number(ARGS.width) : profile.width,
    height: ARGS.height ? Number(ARGS.height) : profile.height,
    length,
    steps: profile.steps,
    seed,
    turbo: profile.turbo && !ARGS.noTurbo,
  });

  console.log(`[H3] ${shot.id} ${shot.title} ${profileName} ${graph[30].inputs.width}x${graph[30].inputs.height} frames=${length} steps=${profile.steps} seed=${seed}`);
  const started = Date.now();
  const submitted = await api('/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: CLIENT_ID }),
  });
  const promptId = submitted.prompt_id;
  console.log(`  prompt_id=${promptId}`);
  const history = await waitForPrompt(promptId);
  const files = extractVideoFiles(history);
  if (!files.length) throw new Error(`no video output for ${promptId}`);
  await downloadOutput(files[0], outFile);
  const probe = await ffprobe(outFile);
  const elapsedSec = Math.round((Date.now() - started) / 1000);
  const record = {
    shotId: shot.id,
    take,
    profile: profileName,
    file: outFile,
    keyframe,
    keyframePipeline: KEY_DIR.includes('keyframes-qwen') ? 'qwen-image-2.1' : 'custom',
    seed,
    promptId,
    elapsedSec,
    width: graph[30].inputs.width,
    height: graph[30].inputs.height,
    length,
    steps: profile.steps,
    turbo: profile.turbo,
    probe,
    sourceOutput: files[0],
    renderedAt: new Date().toISOString(),
  };
  const report = await loadReport();
  report.renders[`${shot.id}:${take}:${profileName}`] = record;
  await saveReport(report);
  console.log(`  DONE ${outFile} (${elapsedSec}s)`);
  return record;
}

async function main() {
  const command = ARGS._?.[0] || process.argv[2];
  if (command === 'check') {
    const result = await check();
    process.exit(result.ready ? 0 : 2);
  }
  await fs.mkdir(RENDER_ROOT, { recursive: true });
  const status = await check();
  if (!status.ready) {
    console.error('H3 环境未就绪：', JSON.stringify(status, null, 2));
    process.exit(2);
  }

  const profileName = ARGS.profile || 'draft';
  const take = ARGS.take || '01';
  let shots = PRODUCTION.shots;
  if (ARGS.shot) shots = shots.filter((s) => s.id === ARGS.shot);
  if (ARGS.limit) shots = shots.slice(0, Number(ARGS.limit));
  if (!shots.length) throw new Error(`no shots selected (shot=${ARGS.shot})`);

  const report = await loadReport();
  for (const shot of shots) {
    try {
      await renderShot(shot, profileName, take);
    } catch (err) {
      console.error(`[FAIL] ${shot.id}: ${err.message}`);
      report.failures = report.failures || [];
      report.failures.push({ shotId: shot.id, profile: profileName, at: new Date().toISOString(), error: err.message });
      await saveReport(report);
      if (!ARGS.continueOnError) process.exitCode = 1;
      if (!ARGS.continueOnError) break;
    }
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
