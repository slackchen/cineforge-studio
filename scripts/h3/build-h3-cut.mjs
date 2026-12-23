// CineForge H3 成片粗剪/定稿合成器。
// 只使用 renders-h3-qwen 中的 H3 视频作为画面；音频使用 build-soundmix 的 TTS/BGM/SFX 母带。
// 不会回退到旧 Ken Burns 故事板或旧 Wan/LTX 渲染。
//
// Usage:
//   node scripts/h3/build-h3-cut.mjs
//   node scripts/h3/build-h3-cut.mjs --profile=draft --take=01
//   node scripts/h3/build-h3-cut.mjs --allow-missing
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const PROD_DIR = path.join(ROOT, 'productions', 'duanjian-h3-ep01');
const PRODUCTION = JSON.parse(await fs.readFile(path.join(PROD_DIR, 'production.json'), 'utf8'));

const ARGS = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [key, ...rest] = a.replace(/^--/, '').split('=');
  return [key, rest.length ? rest.join('=') : true];
}));

const MEDIA = PRODUCTION.project.mediaRoot.replace(/\//g, path.sep);
const TIMELINE_PATH = path.join(MEDIA, 'edit-timeline.json');
const RENDER_DIR = path.join(MEDIA, ARGS.renderDir || 'renders-h3-qwen');
const REPORT_PATH = path.join(RENDER_DIR, 'render-report.json');
const ANIM_DIR = path.join(MEDIA, 'animatic');
const AUDIO_CANDIDATES = [
  path.join(ANIM_DIR, process.env.H3_AUDIO || 'animatic-soundmix-sfx-v3.mp4'),
  path.join(ANIM_DIR, 'animatic-soundmix.mp4'),
];
const ASS_PATH = path.join(ANIM_DIR, 'subtitles.ass');
const OUT_DIR = path.join(MEDIA, 'cuts-h3');
const PARTS_DIR = path.join(OUT_DIR, 'parts');
const PROFILE = ARGS.profile || process.env.H3_PROFILE || 'draft';
const TAKE = ARGS.take || '01';
const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 24;
const OUTPUT = path.join(OUT_DIR, ARGS.output || `ep01-h3-${PROFILE}-cut.mp4`);
const ALLOW_MISSING = Boolean(ARGS.allowMissing);

await fs.mkdir(PARTS_DIR, { recursive: true });

const timeline = JSON.parse(await fs.readFile(TIMELINE_PATH, 'utf8'));
let renderReport = { renders: {} };
try {
  renderReport = JSON.parse(await fs.readFile(REPORT_PATH, 'utf8'));
} catch {
  if (!ALLOW_MISSING) throw new Error(`缺少 H3 渲染报告: ${REPORT_PATH}`);
}

async function exists(file) {
  return fs.stat(file).then((s) => s.isFile() && s.size > 50_000).catch(() => false);
}

async function run(cmd, args) {
  await execFileP(cmd, args, { maxBuffer: 1024 * 1024 * 16 });
}

function pickRender(shotId) {
  const exact = renderReport.renders?.[`${shotId}:${TAKE}:${PROFILE}`];
  if (exact?.file) return exact.file;
  const candidates = Object.values(renderReport.renders || {})
    .filter((r) => r.shotId === shotId && r.profile === PROFILE && r.file)
    .sort((a, b) => String(b.renderedAt || '').localeCompare(String(a.renderedAt || '')));
  return candidates[0]?.file || null;
}

function subtitleFilter() {
  if (ARGS.noSubtitles) return null;
  const escaped = ASS_PATH.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
  return `subtitles='${escaped}'`;
}

async function normalizeClip(shot, index) {
  const duration = Number(shot.duration);
  const partPath = path.join(PARTS_DIR, `${String(index + 1).padStart(2, '0')}-${shot.shotId}.mp4`);
  const source = pickRender(shot.shotId);

  if (source && !(await exists(source))) {
    throw new Error(`${shot.shotId} 报告中的视频不存在: ${source}`);
  }

  if (!source && !ALLOW_MISSING) {
    throw new Error(`${shot.shotId} 缺少 ${PROFILE}/${TAKE} H3 渲染；可先运行 h3-render.mjs`);
  }

  const durationArg = duration.toFixed(3);
  const videoFilters = [
    `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${WIDTH}:${HEIGHT}`,
    `fps=${FPS}`,
    'setsar=1',
    // 轻微锐化和电影感对比；H3 草稿分辨率较低，避免过度锐化产生白边。
    'unsharp=5:5:0.28:5:5:0.0',
    'eq=contrast=1.045:saturation=0.94:brightness=-0.008:gamma=0.985',
    // 先截到目标时长；源片不足时克隆最后一帧，禁止循环回放造成段尾跳变。
    `trim=duration=${durationArg}`,
    'setpts=PTS-STARTPTS',
    `tpad=stop_mode=clone:stop_duration=${durationArg}`,
    `trim=duration=${durationArg}`,
    'setpts=PTS-STARTPTS',
    'format=yuv420p',
  ].join(',');

  const args = ['-y'];
  if (source) {
    args.push('-i', source);
  } else {
    args.push(
      '-f', 'lavfi',
      '-i', `color=c=0x08090d:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${duration.toFixed(3)}`,
    );
  }
  args.push(
    '-an',
    '-vf', videoFilters,
    '-c:v', 'libx264',
    '-preset', PROFILE === 'final' ? 'medium' : 'veryfast',
    '-crf', PROFILE === 'final' ? '17' : '20',
    '-r', String(FPS),
    '-frames:v', String(Math.round(duration * FPS)),
    '-movflags', '+faststart',
    partPath,
  );

  await run('ffmpeg', args);
  return { shotId: shot.shotId, source: source || null, partPath, duration, placeholder: !source };
}

console.log(`normalize ${timeline.shots.length} H3 clips -> ${WIDTH}x${HEIGHT}/${FPS}fps`);
const parts = [];
for (let i = 0; i < timeline.shots.length; i += 1) {
  const shot = timeline.shots[i];
  process.stdout.write(`  ${shot.shotId}...`);
  // eslint-disable-next-line no-await-in-loop
  const part = await normalizeClip(shot, i);
  parts.push(part);
  console.log(part.placeholder ? ' placeholder' : ' done');
}

const concatTxt = path.join(PARTS_DIR, 'concat.txt');
const concatContent = parts
  .map((p) => `file '${p.partPath.replace(/\\/g, '/').replace(/'/g, "\\'")}'`)
  .join('\n');
await fs.writeFile(concatTxt, concatContent, 'utf8');

let audioSource = null;
for (const candidate of AUDIO_CANDIDATES) {
  if (await exists(candidate)) {
    audioSource = candidate;
    break;
  }
}
if (!audioSource) throw new Error('缺少声音母带；请先运行 sfx:procedural 和 sound:mix');
const subtitleExists = await fs.stat(ASS_PATH).then((s) => s.isFile()).catch(() => false);
if (!subtitleExists && !ARGS.noSubtitles) {
  throw new Error(`缺少字幕文件: ${ASS_PATH}`);
}

const finalFilters = [];
const sub = subtitleFilter();
if (sub) finalFilters.push(`[0:v]${sub}[vout]`);
else finalFilters.push('[0:v]null[vout]');

const ffmpegArgs = [
  '-y',
  '-f', 'concat', '-safe', '0', '-i', concatTxt,
  '-i', audioSource,
  '-filter_complex', finalFilters.join(';'),
  '-map', '[vout]',
  '-map', '1:a:0',
  '-c:v', 'libx264',
  '-preset', PROFILE === 'final' ? 'medium' : 'veryfast',
  '-crf', PROFILE === 'final' ? '17' : '20',
  '-pix_fmt', 'yuv420p',
  '-r', String(FPS),
  '-c:a', 'aac',
  '-b:a', '256k',
  '-shortest',
  '-movflags', '+faststart',
  OUTPUT,
];

console.log(`mux audio ${path.basename(audioSource)}${sub ? ' + ASS subtitles' : ''}`);
await run('ffmpeg', ffmpegArgs);

const probeJson = await execFileP('ffprobe', [
  '-v', 'error',
  '-show_entries', 'format=duration,size',
  '-show_entries', 'stream=codec_name,width,height,r_frame_rate,nb_frames',
  '-of', 'json',
  OUTPUT,
]);
const probe = JSON.parse(probeJson.stdout);

const cutReport = {
  schema: 'cineforge.h3Cut/v1',
  updatedAt: new Date().toISOString(),
  output: OUTPUT,
  profile: PROFILE,
  take: TAKE,
  timelineDuration: timeline.total,
  audioSource,
  subtitles: ARGS.noSubtitles ? null : ASS_PATH,
  clips: parts,
  missing: parts.filter((p) => p.placeholder).map((p) => p.shotId),
  probe,
};
await fs.writeFile(path.join(OUT_DIR, 'cut-report.json'), JSON.stringify(cutReport, null, 2));
console.log('H3 CUT DONE:', OUTPUT);
