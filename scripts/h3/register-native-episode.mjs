// 将批量生成的 H3 原生声画镜头注册进标准 CineForge 工程。
// 用法：
//   node scripts/h3/register-native-episode.mjs
//   node scripts/h3/register-native-episode.mjs --file=native-normal-v1.mp4 --require
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');

const ARGS = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    return [key, rest.length ? rest.join('=') : true];
  }),
);

const sourceDir = path.resolve(
  ARGS['source-dir'] ||
    ARGS['project-dir'] ||
    process.env.CINEFORGE_PROJECT_DIR ||
    path.join(os.homedir(), 'Documents', 'CineForgeStudio', 'projects', 'h3_duanjian-h3-ep01'),
);
// 渲染暂存目录可与正在打开的桌面工程隔离；最终再把 take 注册回真实工程。
const projectDir = path.resolve(ARGS['target-dir'] || ARGS['project-dir'] || sourceDir);
const staging = path.resolve(projectDir) !== path.resolve(sourceDir);
const mediaFileName = ARGS.file || 'native-normal-v1.mp4';
const takeIdPrefix = ARGS['take-prefix'] || 'h3_native_normal';
const requireAll = Boolean(ARGS.require);
const onlyShotIds = ARGS.shots
  ? String(ARGS.shots).split(',').map((id) => id.trim()).filter(Boolean)
  : null;
const productionPath = path.join(
  ROOT,
  'productions',
  'duanjian-h3-ep01',
  'production.json',
);

function toRel(p) {
  return path.relative(projectDir, p).replace(/\\/g, '/');
}

async function exists(p) {
  return fs.access(p).then(() => true).catch(() => false);
}

async function readJson(p) {
  return JSON.parse(await fs.readFile(p, 'utf8'));
}

const sourceProjectPath = path.join(sourceDir, 'project.json');
const projectPath = path.join(projectDir, 'project.json');
const project = await readJson(sourceProjectPath);
const production = await readJson(productionPath).catch(() => ({ shots: [] }));
const productionShots = new Map((production.shots || []).map((shot) => [shot.id, shot]));

await fs.mkdir(projectDir, { recursive: true });
if (staging) {
  const sourceMediaLink = path.join(sourceDir, 'h3-media');
  const targetMediaLink = path.join(projectDir, 'h3-media');
  if (!(await exists(targetMediaLink))) {
    let mediaRoot = 'D:/CineForge-H3-Media/duanjian-ep01';
    try {
      const stat = await fs.lstat(sourceMediaLink);
      if (stat.isSymbolicLink()) mediaRoot = await fs.readlink(sourceMediaLink);
    } catch {
      // 使用默认媒体根。
    }
    await fs.symlink(path.resolve(mediaRoot), targetMediaLink, 'junction');
  }
}

let backupPath = null;
if (!staging) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  backupPath = path.join(projectDir, `project.backup-before-native-${stamp}.json`);
  await fs.copyFile(projectPath, backupPath);
}

const registered = [];
const missing = [];

for (const shot of project.shots || []) {
  if (onlyShotIds && !onlyShotIds.includes(shot.id)) continue;
  const mediaAbs = path.join(
    projectDir,
    'h3-media',
    'renders-h3-native-audio',
    shot.id,
    mediaFileName,
  );

  if (!(await exists(mediaAbs))) {
    missing.push(shot.id);
    if (requireAll) throw new Error(`缺少镜头文件: ${mediaAbs}`);
    continue;
  }

  const mediaRel = toRel(mediaAbs);
  const reportPath = path.join(
    path.dirname(mediaAbs),
    `${path.basename(mediaFileName, '.mp4')}-report.json`,
  );
  const alignmentPath = path.join(
    path.dirname(mediaAbs),
    `${path.basename(mediaFileName, '.mp4')}.alignment.json`,
  );

  const report = (await readJson(reportPath).catch(() => null));
  const alignment = (await readJson(alignmentPath).catch(() => null));
  const productionShot = productionShots.get(shot.id);
  const promptSnapshot =
    report?.prompt ||
    [shot.visualPromptEn, productionShot?.h3Prompt].filter(Boolean).join('\n\n');

  const takeId = `${shot.id}_${takeIdPrefix}_${path.basename(mediaFileName, '.mp4')}`;
  const take = {
    id: takeId,
    createdAt: new Date().toISOString(),
    kind: 'video',
    mediaPath: mediaRel,
    seed: report?.seed ?? 0,
    engineUsed: 'minimax_h3_i2v',
    promptSnapshot,
    nativeAudio: true,
    generationProfile: 'draft',
    usage: 'candidate',
    ...(alignment?.cues?.length ? { dialogueAlignment: alignment } : {}),
  };

  const takes = Array.isArray(shot.takes) ? shot.takes : [];
  const existingIndex = takes.findIndex((item) => item.id === takeId);
  if (existingIndex >= 0) takes[existingIndex] = take;
  else takes.push(take);

  shot.takes = takes;
  shot.activeTakeId = takeId;
  shot.status = 'ready';
  shot.lastError = undefined;
  registered.push({
    id: shot.id,
    mediaPath: mediaRel,
    alignedCues: alignment?.cues?.length ?? 0,
  });
}

// 仅暂存渲染工程需要裁剪镜头；注册回主工程时必须保留全部镜头，只更新命中的 take。
if (onlyShotIds && staging) {
  project.shots = project.shots.filter((shot) => onlyShotIds.includes(shot.id));
}

project.editConfig = {
  ...(project.editConfig || {}),
  audioMode: 'h3_native',
  // 全片使用 H3 同次生成的音乐/音效；显式后期混音时用户可在剪辑页切回。
  bgmEnabled: false,
  useProceduralBgm: false,
};
project.updatedAt = new Date().toISOString();

await fs.writeFile(projectPath, `${JSON.stringify(project, null, 2)}\n`, 'utf8');

if (backupPath) console.log(`备份: ${backupPath}`);
else console.log(`暂存工程: ${projectPath}`);
console.table(registered);
if (missing.length) console.warn('未注册（文件缺失）:', missing.join(', '));
console.log(`已注册 ${registered.length} 个 H3 原生镜头，工程音频模式=h3_native。`);
