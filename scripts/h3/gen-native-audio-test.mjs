// MiniMax H3 原生声画验证片：同一次生成画面、中文对白、环境声、音效与配乐。
// 用法：node scripts/h3/gen-native-audio-test.mjs --shot=s04
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'esbuild';

const execFileP = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');
const PROD_DIR = path.join(ROOT, 'productions', 'duanjian-h3-ep01');
const PRODUCTION = JSON.parse(
  await fs.readFile(path.join(PROD_DIR, 'production.json'), 'utf8'),
);

const ARGS = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    return [key, rest.length ? rest.join('=') : true];
  }),
);

if (ARGS.all) {
  const outName = ARGS.out || 'native-normal-v1.mp4';
  const onlyIds = typeof ARGS.all === 'string' && ARGS.all !== true
    ? ARGS.all.split(',').map((id) => id.trim()).filter(Boolean)
    : null;
  const shots = PRODUCTION.shots.filter((shot) => !onlyIds || onlyIds.includes(shot.id));
  const failures = [];

  for (const [index, shot] of shots.entries()) {
    const mediaRoot = (
      process.env.H3_MEDIA_ROOT ||
      PRODUCTION.project?.mediaRoot ||
      'D:/CineForge-H3-Media/duanjian-ep01'
    ).replace(/\//g, path.sep);
    const destination = path.join(
      mediaRoot,
      'renders-h3-native-audio',
      shot.id,
      outName,
    );

    if (!ARGS.overwrite && await fs.access(destination).then(() => true).catch(() => false)) {
      console.log(`[batch ${index + 1}/${shots.length}] skip existing ${shot.id}: ${destination}`);
      continue;
    }

    console.log(`\n[batch ${index + 1}/${shots.length}] render ${shot.id} ${shot.title}`);
    const passthrough = [
      `--shot=${shot.id}`,
      `--out=${outName}`,
      `--server=${ARGS.server || process.env.COMFY_URL || 'http://127.0.0.1:8188'}`,
    ];
    for (const key of ['width', 'height', 'length', 'steps', 'seed']) {
      if (ARGS[key] !== undefined) passthrough.push(`--${key}=${ARGS[key]}`);
    }

    const result = spawnSync(process.execPath, [__filename, ...passthrough], {
      stdio: 'inherit',
      env: process.env,
    });
    if (result.status !== 0) {
      failures.push({ shotId: shot.id, status: result.status });
      if (!ARGS.keepGoing) break;
    }
  }

  if (failures.length) {
    console.error('批量生成存在失败镜头:', failures);
    process.exit(1);
  }
  console.log('批量生成完成。');
  process.exit(0);
}

const SHOT_ID = ARGS.shot || 's04';
const SERVER = ARGS.server || process.env.COMFY_URL || 'http://127.0.0.1:8188';
const CLIENT_ID = crypto.randomUUID();
const MEDIA_ROOT = (
  process.env.H3_MEDIA_ROOT ||
  PRODUCTION.project?.mediaRoot ||
  'D:/CineForge-H3-Media/duanjian-ep01'
).replace(/\//g, path.sep);
const OUT_DIR = ARGS.outDir || ARGS['out-dir']
  ? path.resolve(ARGS.outDir || ARGS['out-dir'])
  : path.join(MEDIA_ROOT, 'renders-h3-native-audio', SHOT_ID);
const OUT_MP4 = path.join(OUT_DIR, ARGS.out || '01-native-audio-test.mp4');
const musicEnabled = ARGS.music === true || ARGS.music === 'true';

const MODELS = {
  diffusion: 'minimax_h3_fl2va_pruned_w6a8.safetensors',
  textEncoder: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
  videoVae: 'minimax_h3_video_vae_int8_convrot.safetensors',
  audioVae: 'minimax_h3_audio_vae_fp32.safetensors',
  turboLora: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
};

const shot = PRODUCTION.shots.find((item) => item.id === SHOT_ID);
if (!shot) throw new Error(`未找到镜头 ${SHOT_ID}`);
const keyframePath = path.join(MEDIA_ROOT, 'keyframes-qwen', `${SHOT_ID}.png`);
await fs.access(keyframePath);

function seedFor(shotId) {
  if (ARGS.seed) return Number(ARGS.seed);
  return crypto.createHash('sha1').update(`h3-native-audio:${shotId}`).digest().readUInt32BE(0) % 2147483647;
}

async function api(urlPath, options = {}) {
  const res = await fetch(`${SERVER}${urlPath}`, options);
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new Error(`Comfy API ${urlPath} ${res.status}: ${JSON.stringify(data).slice(0, 5000)}`);
  }
  return data;
}

async function uploadImage(filePath) {
  const buffer = await fs.readFile(filePath);
  const form = new FormData();
  form.append('image', new Blob([buffer], { type: 'image/png' }), path.basename(filePath));
  form.append('overwrite', 'true');
  form.append('type', 'input');
  const data = await api('/upload/image', { method: 'POST', body: form });
  if (!data?.name) throw new Error(`图片上传失败: ${JSON.stringify(data)}`);
  return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
}

const SPEAKER_NAMES = {
  narrator: '旁白',
  yunjue: '云绝',
  luli: '陆离',
  taixu: '太虚长老',
};

function dialogueLines() {
  return Array.isArray(shot.dialogueLines) && shot.dialogueLines.length
    ? shot.dialogueLines
    : Array.isArray(shot.dialogue)
      ? shot.dialogue
      : [];
}

function hasOnScreenDialogue(lines) {
  return lines.some((line) => {
    const speakerId = line.speakerId || '';
    if (!String(line.text || '').trim() || speakerId === 'narrator' || line.speakerName === '旁白') {
      return false;
    }
    return !speakerId || !Array.isArray(shot.characterIds) || !shot.characterIds.length || shot.characterIds.includes(speakerId);
  });
}

function stripLegacyAudioDirection(text, removeSilentLipDirections) {
  let output = String(text || '')
    .replace(/<Picture\s*\d+>[^；。]*(?:[；。]|$)/g, '');

  output = output.replace(
    /[^。；;\n]*(?:对白|台词|旁白|声音|配音|口型)[^。；;\n]*(?:后期合成|后期配音|后期混音|后期制作|后期统一|外部TTS|TTS合成|post[- ]?dub|dubbed later)[^。；;\n]*[。；;]?/gi,
    '',
  );

  if (removeSilentLipDirections) {
    output = output.replace(
      /[^。；;\n]*(?:不做|不要|无需|没有|避免)[^。；;\n]*(?:说话口型|对白口型|口型同步|说话动作|开口说话)[^。；;\n]*[。；;]?/gi,
      '',
    );
    output = output.replace(
      /[^。；;\n]*(?:人物|角色|嘴唇)?[^。；;\n]*(?:不说话|无口型|不做说话|嘴唇(?:仅|保持)?(?:紧闭|闭合|不动|不张开)|keep lips closed|no lip sync|no talking)[^。；;\n]*[。；;]?/gi,
      '',
    );
  }

  return output.replace(/[，,；;]\s*[。.]/g, '。').replace(/\s+/g, ' ').trim();
}

function musicDirection(lines) {
  const text = `${shot.title || ''} ${shot.h3Prompt || ''} ${shot.beat || ''}`;
  const index = PRODUCTION.shots.findIndex((item) => item.id === shot.id);
  const climax = index >= PRODUCTION.shots.length - 3 || /觉醒|爆发|万剑|挥|碎|飞升|天门|重铸|反击/.test(text);
  const sad = /跪|血|断剑|屈辱|不服|死|泪/.test(text);
  const tense = /逼|踩|宣判|对峙|轻蔑|惊恐|震惊|质问|怒/.test(text);

  if (climax) {
    return '国产仙侠剧高潮配乐：低沉战鼓、快速弦乐、铜管、古筝与琵琶轮指层层推进，动作落点有有力但不刺耳的重音；即使出现对白或惊呼，音乐仍保持正常剧集音量和英雄感。';
  }
  if (sad) {
    return '克制悲伤的仙侠管弦乐：箫、古筝单音与温暖弦乐铺底；对白时保持可感知旋律与正常配乐电平，通过配器留白和频段分离保证台词清晰，不整体压低音乐。';
  }
  if (tense || lines.length) {
    return '国产仙侠剧对峙配乐：低频弦乐、稀疏战鼓、古筝泛音营造压迫感；即使人物说话，音乐也保持可感知的旋律、鼓点和正常动态，不自动压低成背景弱音。';
  }
  return '电影感国产仙侠配乐：古筝、箫、二胡与交响弦乐自然融合，低频克制，旋律服务镜头情绪，保持正常剧集音量；不要人声演唱，不要现代电子舞曲。';
}

const SPEAKER_TIMBRES = {
  narrator: '成熟沉稳的中文旁白声线，气息稳定，有史诗感但不夸张朗诵',
  luli: '青年男性，声线清冷傲慢、咬字锋利，带高位压迫感',
  taixu: '老年男性，声线威严冷峻、气息深厚，吐字缓慢有力',
  yunjue: '青年男性，声线隐忍沙哑，压抑中带倔强爆发力',
};

let audioPromptModulePromise;
async function loadAudioPromptModule() {
  if (!audioPromptModulePromise) {
    audioPromptModulePromise = (async () => {
      const result = await build({
        entryPoints: [path.join(ROOT, 'src/shared/h3AudioPrompt.ts')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        write: false,
        logLevel: 'silent',
      });
      const code = result.outputFiles[0].text;
      const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
      return import(dataUrl);
    })();
  }
  return audioPromptModulePromise;
}

function normalizeDialogueLines(sourceShot) {
  const raw = Array.isArray(sourceShot.dialogueLines) && sourceShot.dialogueLines.length
    ? sourceShot.dialogueLines
    : Array.isArray(sourceShot.dialogue)
      ? sourceShot.dialogue
      : [];
  return raw
    .filter((line) => String(line?.text || '').trim())
    .map((line, index) => {
      const speakerId = line.speakerId || (line.speakerName === '旁白' ? 'narrator' : `speaker_${index}`);
      return {
        id: line.id || `${sourceShot.id}_line_${index}`,
        speakerId,
        speakerName: line.speakerName || SPEAKER_NAMES[speakerId] || '角色',
        text: line.text,
        emotion: line.emotion,
        pauseAfterSec: line.pauseAfterSec,
        continuesAcrossCut: line.continuesAcrossCut,
        carriedFromPreviousCut: line.carriedFromPreviousCut,
      };
    });
}

async function buildPrompt() {
  const { buildH3AudioPrompt } = await loadAudioPromptModule();
  const lines = dialogueLines();
  const onScreenDialogue = hasOnScreenDialogue(lines);
  const cleanedVisual = stripLegacyAudioDirection(
    shot.h3Prompt || shot.visualDescriptionZh,
    onScreenDialogue,
  );
  const visualPrompt = [
    '国产高质量真人仙侠短剧，9:16 竖屏，电视剧摄影质感。',
    cleanedVisual,
    '表演要求：人物动作克制真实，面部与口型自然，镜头运动平滑，保持首帧角色身份、发型、服装、武器结构和场景布局稳定；不要字幕、水印、文字、多余手臂或武器变形。',
  ].filter(Boolean).join('\n');

  const projectLike = {
    id: PRODUCTION.id || 'duanjian-h3-ep01',
    title: PRODUCTION.title || '断剑重铸',
    genre: 'xianxia',
    characters: Object.entries(SPEAKER_TIMBRES).map(([id, timbrePrompt]) => ({
      id,
      name: SPEAKER_NAMES[id],
      voice: { timbrePrompt },
    })),
    shots: PRODUCTION.shots.map((item) => ({
      ...item,
      dialogueLines: normalizeDialogueLines(item),
      audioCues: Array.isArray(item.sfx)
        ? item.sfx.map((label) => ({ label: String(label) }))
        : item.audioCues,
    })),
    editConfig: {
      colorGrade: 'guofeng_jade',
      subtitleStyle: 'cinema_clean',
      useProceduralBgm: false,
      bgmVolume: 0.28,
      bgmAutoDucking: false,
      fps: 24,
      letterbox239: false,
      audioMode: 'h3_native',
    },
  };
  const currentShot = projectLike.shots.find((item) => item.id === SHOT_ID);

  return buildH3AudioPrompt(projectLike, currentShot, {
    mode: 'native',
    dialogue: ARGS.dialogue !== 'false',
    sfx: ARGS.sfx !== 'false',
    music: musicEnabled,
    ambience: ARGS.ambience !== 'false',
    visualPrompt,
  });
}

function buildGraph(imageName, prompt) {
  const width = Number(ARGS.width || 480);
  const height = Number(ARGS.height || 864);
  const length = Number(ARGS.length || 124);
  const steps = Number(ARGS.steps || 8);
  const seed = seedFor(SHOT_ID);

  return {
    10: { class_type: 'UNETLoader', inputs: { unet_name: MODELS.diffusion, weight_dtype: 'default' } },
    11: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['10', 0], lora_name: MODELS.turboLora, strength_model: 1 } },
    12: { class_type: 'CLIPLoader', inputs: { clip_name: MODELS.textEncoder, type: 'minimax' } },
    13: { class_type: 'VAELoader', inputs: { vae_name: MODELS.videoVae } },
    14: { class_type: 'VAELoader', inputs: { vae_name: MODELS.audioVae } },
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
    42: { class_type: 'BasicScheduler', inputs: { model: ['11', 0], scheduler: 'simple', steps, denoise: 1 } },
    43: { class_type: 'BasicGuider', inputs: { model: ['11', 0], conditioning: ['30', 0] } },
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
    51: { class_type: 'VAEDecodeAudio', inputs: { samples: ['44', 0], vae: ['14', 0] } },
    60: {
      class_type: 'CreateVideo',
      inputs: { images: ['50', 0], audio: ['51', 0], fps: 24 },
    },
    70: {
      class_type: 'SaveVideo',
      inputs: {
        video: ['60', 0],
        filename_prefix: `cineforge-native-audio/${SHOT_ID}`,
        format: 'auto',
        codec: 'auto',
      },
    },
  };
}

async function waitForHistory(promptId) {
  const started = Date.now();
  while (Date.now() - started < 60 * 60 * 1000) {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    const history = await api(`/history/${promptId}`).catch(() => null);
    const item = history?.[promptId];
    if (item) {
      if (item.status?.status_str === 'error' || item.status?.completed === false) {
        throw new Error(`渲染失败: ${JSON.stringify(item.status).slice(0, 5000)}`);
      }
      if (item.outputs && Object.keys(item.outputs).length) return item;
    }
    const queue = await api('/queue').catch(() => null);
    console.log(
      `[${SHOT_ID}] elapsed=${Math.round((Date.now() - started) / 1000)}s running=${queue?.queue_running?.length ?? 0} pending=${queue?.queue_pending?.length ?? 0}`,
    );
  }
  throw new Error('渲染超时');
}

function extractVideo(historyItem) {
  for (const output of Object.values(historyItem.outputs || {})) {
    for (const key of ['videos', 'gifs', 'images']) {
      const file = (output[key] || []).find((f) => /\.(mp4|mov|webm|mkv)$/i.test(f.filename || ''));
      if (file) return file;
    }
  }
  throw new Error('历史记录中没有视频文件');
}

async function download(file, destination) {
  const query = new URLSearchParams({
    filename: file.filename,
    subfolder: file.subfolder || '',
    type: file.type || 'output',
  });
  const res = await fetch(`${SERVER}/view?${query}`);
  if (!res.ok) throw new Error(`下载失败 ${res.status}`);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, Buffer.from(await res.arrayBuffer()));
}

async function probe(file) {
  const { stdout } = await execFileP('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=index,codec_type,codec_name,width,height,sample_rate,channels,duration',
    '-show_entries', 'format=duration,size',
    '-of', 'json', file,
  ]);
  return JSON.parse(stdout);
}

let promptId = ARGS.attach ? String(ARGS.attach) : '';
let prompt = '';

if (promptId) {
  console.log(`[${SHOT_ID}] attach existing prompt_id=${promptId}`);
} else {
  prompt = await buildPrompt();
  console.log(`[${SHOT_ID}] keyframe=${keyframePath}`);
  console.log(`[${SHOT_ID}] prompt:\n${prompt}\n`);
  if (ARGS.dryRun || ARGS['dry-run']) process.exit(0);
  const imageName = await uploadImage(keyframePath);
  const graph = buildGraph(imageName, prompt);
  const submitted = await api('/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: CLIENT_ID }),
  });
  promptId = submitted.prompt_id;
  console.log(`[${SHOT_ID}] queued prompt_id=${promptId}`);
}

const historyItem = await waitForHistory(promptId);
if (!prompt) {
  const graph = historyItem.prompt?.[2] || {};
  prompt = Object.values(graph)
    .find((node) => node.class_type === 'MiniMaxH3ImageToVideo')
    ?.inputs?.prompt || '';
}
const outputFile = extractVideo(historyItem);
await download(outputFile, OUT_MP4);
const info = await probe(OUT_MP4);
await fs.writeFile(
  path.join(OUT_DIR, `${path.basename(OUT_MP4, '.mp4')}-report.json`),
  JSON.stringify({ shotId: SHOT_ID, promptId, seed: seedFor(SHOT_ID), prompt, output: OUT_MP4, probe: info }, null, 2),
  'utf8',
);
console.log(`[${SHOT_ID}] DONE ${OUT_MP4}`);
console.log(JSON.stringify(info, null, 2));
