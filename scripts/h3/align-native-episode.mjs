// 使用 ASR 得到 H3 原生镜头的真实对白时间，再用工程剧本校正文字，写入 take 对齐文件。
// 对齐文件随后由 register-native-episode.mjs 注册到 ShotTake.dialogueAlignment。
//
// 用法：
//   node scripts/h3/align-native-episode.mjs
//   node scripts/h3/align-native-episode.mjs --shots=s04,s07 --force
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';

const execFileP = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');

const ARGS = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    return [key, rest.length ? rest.join('=') : true];
  }),
);

const projectDir = path.resolve(
  ARGS['project-dir'] ||
    process.env.CINEFORGE_PROJECT_DIR ||
    path.join(os.homedir(), 'Documents', 'CineForgeStudio', 'projects', 'h3_duanjian-h3-ep01'),
);
const mediaFileName = ARGS.file || 'native-normal-v1.mp4';
const onlyShots = ARGS.shots ? String(ARGS.shots).split(',').map((s) => s.trim()).filter(Boolean) : null;

async function exists(p) {
  return fs.access(p).then(() => true).catch(() => false);
}

function parseJsonLoose(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error(`CLI 未返回 JSON: ${text.slice(0, 500)}`);
  return JSON.parse(text.slice(start, end + 1));
}

async function runJson(file, args, options = {}) {
  const { stdout, stderr } = await execFileP(file, args, {
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
    timeout: 10 * 60 * 1000,
    ...options,
  });
  try {
    return parseJsonLoose(stdout);
  } catch (error) {
    throw new Error(`${error.message}\nSTDOUT: ${stdout.slice(-1000)}\nSTDERR: ${stderr.slice(-1000)}`);
  }
}

async function probeAudio(file) {
  const { stdout } = await execFileP('ffprobe', [
    '-v', 'error',
    '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_name,duration',
    '-show_entries', 'format=duration',
    '-of', 'json', file,
  ], { windowsHide: true });
  const info = JSON.parse(stdout);
  const duration = Number(info.format?.duration || info.streams?.[0]?.duration || 0);
  return { hasAudio: Boolean(info.streams?.length), duration };
}

function findSubtitles(value, depth = 0) {
  if (depth > 8 || value == null) return null;
  if (Array.isArray(value)) {
    const valid = value.filter((item) =>
      item && typeof item === 'object' &&
      (typeof item.subtitle_text === 'string' || typeof item.text === 'string') &&
      (typeof item.start_time === 'number' || typeof item.startSec === 'number'),
    );
    if (valid.length) return valid;
    for (const item of value) {
      const found = findSubtitles(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === 'string' && (child.trim().startsWith('{') || child.trim().startsWith('['))) {
        try {
          const found = findSubtitles(JSON.parse(child), depth + 1);
          if (found) return found;
        } catch {
          // 忽略非 JSON 字符串。
        }
      }
      const found = findSubtitles(child, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

async function recognize(file) {
  const submitted = await runJson('mediakit-cli', [
    'video', 'asr-subtitles',
    '--video-url', file,
    '--language', 'cmn-Hans-CN',
    '--enable-confidence=true',
  ]);
  const taskId = submitted.task_id || submitted.taskId || submitted.task?.id;
  let finalResult = submitted;

  if (taskId && !findSubtitles(finalResult)) {
    finalResult = await runJson('mediakit-cli', [
      'shared', 'query-task',
      '--task-id', String(taskId),
      '--poll-complete',
    ], { timeout: 15 * 60 * 1000 });
  }

  const raw = findSubtitles(finalResult) || [];
  return { taskId, raw, finalResult };
}

async function loadAlignmentLogic() {
  const result = await build({
    entryPoints: [path.join(ROOT, 'src/shared/dialogueAlignment.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  return import(dataUrl);
}

const { correctAlignmentWithScript, clampAlignmentCues } = await loadAlignmentLogic();
const project = JSON.parse(await fs.readFile(path.join(projectDir, 'project.json'), 'utf8'));
const results = [];

for (const shot of project.shots || []) {
  if (onlyShots && !onlyShots.includes(shot.id)) continue;
  const scriptLines = (shot.dialogueLines || []).filter((line) => String(line.text || '').trim());
  if (!scriptLines.length) continue;

  const mediaAbs = path.join(
    projectDir,
    'h3-media',
    'renders-h3-native-audio',
    shot.id,
    mediaFileName,
  );
  if (!(await exists(mediaAbs))) {
    console.warn(`[${shot.id}] 跳过：缺少 ${mediaFileName}`);
    continue;
  }

  const alignmentPath = path.join(
    path.dirname(mediaAbs),
    `${path.basename(mediaFileName, '.mp4')}.alignment.json`,
  );
  if (!ARGS.force && await exists(alignmentPath)) {
    console.log(`[${shot.id}] 已有对齐文件，跳过`);
    continue;
  }

  const audio = await probeAudio(mediaAbs);
  if (!audio.hasAudio) {
    console.warn(`[${shot.id}] 无音轨，跳过 ASR`);
    continue;
  }

  console.log(`[${shot.id}] ASR 对齐中…`);
  const recognition = await recognize(mediaAbs);
  const asrCues = recognition.raw.map((item) => ({
    startSec: Number(item.start_time ?? item.startSec ?? 0),
    endSec: Number(item.end_time ?? item.endSec ?? 0),
    text: String(item.subtitle_text ?? item.text ?? '').trim(),
    confidence: typeof item.confidence === 'number' ? item.confidence : undefined,
  }));

  const corrected = correctAlignmentWithScript(asrCues, scriptLines);
  const cues = clampAlignmentCues(corrected, audio.duration);
  const alignment = {
    provider: 'mediakit-asr',
    language: 'cmn-Hans-CN',
    alignedAt: new Date().toISOString(),
    durationSec: Number(audio.duration.toFixed(3)),
    taskId: recognition.taskId,
    rawSubtitles: recognition.raw,
    cues,
  };

  await fs.writeFile(alignmentPath, `${JSON.stringify(alignment, null, 2)}\n`, 'utf8');
  results.push({ shot: shot.id, asr: asrCues.length, cues: cues.length });
  console.log(`[${shot.id}] 完成：${cues.length} 条对齐字幕 -> ${alignmentPath}`);
}

console.table(results);
