import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  PipelineAsset,
  PipelineAssetKind,
  PipelineShotStatus,
  PipelineSnapshot,
} from '../../shared/types';

interface ProductionShot {
  id: string;
  index?: number;
  title?: string;
  durationSec?: number;
}

interface ProductionFile {
  project?: { mediaRoot?: string };
  shots?: ProductionShot[];
}

interface RenderRecord {
  shotId?: string;
  profile?: string;
  take?: string;
  file?: string;
  steps?: number;
  elapsedSec?: number;
  renderedAt?: string;
}

interface RenderReport {
  renders?: Record<string, RenderRecord>;
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv']);
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.m4a', '.flac', '.aac']);
const SUBTITLE_EXTS = new Set(['.srt', '.ass', '.vtt']);

const CHARACTER_NAMES: Record<string, string> = {
  yunjue: '云绝',
  luli: '陆离',
  taixu: '太虚长老',
};

const SHEET_CATEGORIES: Array<[string, string]> = [
  ['portrait', '定妆肖像'],
  ['turnaround', '三视图'],
  ['expressions', '表情页'],
  ['costume', '服化细节'],
];

const PROP_SCENE_LABELS: Array<[string, string]> = [
  ['sword-broken', '云绝残剑'],
  ['sword-awakened', '觉醒剑气法相'],
  ['sword-token', '宗门剑令'],
  ['luli-sword', '陆离佩剑'],
  ['taixu-whisk', '太虚拂尘'],
  ['wensword-cliff-empty', '问剑崖空镜'],
  ['wensword-cliff-awakened', '觉醒剑台'],
  ['golden-gate', '云海天门'],
];

function labelFor(file: string): string {
  const stem = path.basename(file, path.extname(file));

  for (const [prefix, name] of Object.entries(CHARACTER_NAMES)) {
    if (stem.startsWith(prefix)) {
      const category = SHEET_CATEGORIES.find(([key]) => stem.includes(key))?.[1];
      return category ? `${name} · ${category}` : name;
    }
  }

  const known = PROP_SCENE_LABELS.find(([key]) => stem.includes(key));
  if (known) return known[1];

  return stem;
}

async function exists(file: string): Promise<boolean> {
  return fs.stat(file).then((s) => s.isFile()).catch(() => false);
}

async function safeReadJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function listFiles(
  dir: string,
  exts: Set<string>,
  recursive = false,
  filter?: (file: string) => boolean,
): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory() && recursive) {
        files.push(...(await listFiles(abs, exts, true, filter)));
      } else if (
        entry.isFile() &&
        exts.has(path.extname(entry.name).toLowerCase()) &&
        (!filter || filter(abs))
      ) {
        files.push(abs);
      }
    }
    return files.sort((a, b) => a.localeCompare(b, 'zh-CN'));
  } catch {
    return [];
  }
}

function kindFor(file: string, group: string): PipelineAssetKind {
  const ext = path.extname(file).toLowerCase();
  if (IMAGE_EXTS.has(ext)) {
    if (group.includes('关键帧')) return 'keyframe';
    if (group.includes('角色')) return 'character';
    if (group.includes('道具')) return 'prop';
    if (group.includes('场景')) return 'scene';
    return 'other';
  }
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (SUBTITLE_EXTS.has(ext)) return 'subtitle';
  if (ext === '.json') return 'report';
  return 'other';
}

export interface PipelineInspectResult extends PipelineSnapshot {
  allowedRoots: string[];
}

export async function inspectPipeline(
  repoRoot: string,
  preferredProductionDir?: string,
): Promise<PipelineInspectResult> {
  const productionsRoot = path.join(repoRoot, 'productions');
  const productionDir = preferredProductionDir
    ? path.resolve(preferredProductionDir)
    : path.join(productionsRoot, 'duanjian-h3-ep01');

  const productionFile = path.join(productionDir, 'production.json');
  const productionExists = await exists(productionFile);
  const production = (await safeReadJson<ProductionFile>(productionFile)) || {};
  const mediaRoot = production.project?.mediaRoot
    ? path.resolve(productionDir, production.project.mediaRoot.replace(/\//g, path.sep))
    : path.resolve('D:', 'CineForge-H3-Media', path.basename(productionDir));

  const updatedAt = new Date().toISOString();
  const groups: Record<string, PipelineAsset[]> = {};
  const allowedRoots = [productionDir, mediaRoot];

  const makeAsset = async (
    absPath: string,
    group: string,
    options: { idPrefix?: string; label?: string; kind?: PipelineAssetKind } = {},
  ): Promise<PipelineAsset> => {
    const stat = await fs.stat(absPath);
    const relPath = path.relative(mediaRoot, absPath).replace(/\\/g, '/');
    const id = `${options.idPrefix || group}:${Buffer.from(absPath).toString('base64url')}`;
    return {
      id,
      label: options.label || labelFor(absPath),
      group,
      kind: options.kind || kindFor(absPath, group),
      absPath,
      relPath,
      sizeBytes: stat.size,
      modifiedAt: stat.mtime.toISOString(),
    };
  };

  const addDirectory = async (
    groupName: string,
    dir: string,
    exts: Set<string>,
    options: { recursive?: boolean; limit?: number; filter?: (file: string) => boolean } = {},
  ) => {
    const files = await listFiles(dir, exts, options.recursive, options.filter);
    const limited = options.limit ? files.slice(0, options.limit) : files;
    groups[groupName] = [];
    for (const file of limited) {
      // 联系表单独标注，不与原始设定混淆。
      const label = path.basename(file).startsWith('contact-')
        ? `联系表 · ${labelFor(file)}`
        : undefined;
      // eslint-disable-next-line no-await-in-loop
      groups[groupName].push(await makeAsset(file, groupName, { label }));
    }
  };

  await addDirectory('角色设定', path.join(mediaRoot, 'bible-local', 'characters'), IMAGE_EXTS);
  await addDirectory('独立道具', path.join(mediaRoot, 'bible-local', 'props'), IMAGE_EXTS);
  await addDirectory('场景状态', path.join(mediaRoot, 'bible-local', 'scenes'), IMAGE_EXTS);
  await addDirectory('Qwen 关键帧', path.join(mediaRoot, 'keyframes-qwen'), IMAGE_EXTS);
  await addDirectory('AI视频', path.join(mediaRoot, 'renders-h3-qwen'), VIDEO_EXTS, { recursive: true });
  await addDirectory('声音文件', path.join(mediaRoot, 'audio'), AUDIO_EXTS, { recursive: true, limit: 120 });
  await addDirectory('字幕', path.join(mediaRoot, 'animatic'), SUBTITLE_EXTS);
  await addDirectory('声音母带', path.join(mediaRoot, 'animatic'), VIDEO_EXTS, {
    filter: (file) => path.basename(file).includes('soundmix'),
  });
  await addDirectory('剪辑输出', path.join(mediaRoot, 'cuts-h3'), VIDEO_EXTS, { recursive: true });

  const keyframeDir = path.join(mediaRoot, 'keyframes-qwen');
  const renderDir = path.join(mediaRoot, 'renders-h3-qwen');
  const renderReport = await safeReadJson<RenderReport>(path.join(renderDir, 'render-report.json'));
  const renderRecords = Object.values(renderReport?.renders || {});

  const shots: PipelineShotStatus[] = [];
  for (const [index, shot] of (production.shots || []).entries()) {
    const shotId = shot.id;
    const keyframePath = path.join(keyframeDir, `${shotId}.png`);
    const keyframe = (await exists(keyframePath))
      ? await makeAsset(keyframePath, 'Qwen 关键帧')
      : null;

    const shotVideoDir = path.join(renderDir, shotId);
    const videoFiles = await listFiles(shotVideoDir, VIDEO_EXTS);
    const preferredVideo =
      videoFiles.find((f) => /01-final\.mp4$/i.test(f)) ||
      videoFiles.find((f) => /01-draft\.mp4$/i.test(f)) ||
      videoFiles.sort((a, b) => b.localeCompare(a))[0] ||
      null;
    const video = preferredVideo ? await makeAsset(preferredVideo, 'AI视频') : null;

    const record = renderRecords
      .filter((r) => r.shotId === shotId && r.file)
      .sort((a, b) => String(b.renderedAt || '').localeCompare(String(a.renderedAt || '')))[0];

    shots.push({
      shotId,
      index: shot.index ?? index + 1,
      title: shot.title || shotId,
      durationSec: shot.durationSec || 0,
      keyframe,
      video,
      renderProfile: record?.profile,
      renderSteps: record?.steps,
      renderElapsedSec: record?.elapsedSec,
      status: video
        ? 'rendered'
        : keyframe
          ? 'keyframe_only'
          : 'missing_keyframe',
    });
  }

  const reportFiles = [
    path.join(mediaRoot, 'bible-local', 'bible-manifest.json'),
    path.join(keyframeDir, 'keyframe-manifest.json'),
    path.join(renderDir, 'render-report.json'),
    path.join(mediaRoot, 'audio', 'tts-manifest.json'),
    path.join(mediaRoot, 'audio', 'soundmix-report.json'),
    path.join(mediaRoot, 'audio', 'sfx', 'procedural-sfx-report.json'),
    path.join(mediaRoot, 'cuts-h3', 'cut-report.json'),
    path.join(mediaRoot, 'edit-timeline.json'),
    path.join(productionDir, 'production.json'),
  ];
  const reports: PipelineSnapshot['reports'] = [];
  for (const file of reportFiles) {
    if (await exists(file)) {
      const relativeName = path.relative(productionDir, file).replace(/\\/g, '/');
      const name = path.isAbsolute(relativeName) || relativeName.startsWith('../')
        ? path.basename(file)
        : relativeName;
      reports.push({ name, absPath: file });
    }
  }

  const count = (name: string) => groups[name]?.length || 0;
  return {
    schema: 'cineforge.pipelineSnapshot/v1',
    available: productionExists,
    productionId: path.basename(productionDir),
    productionDir,
    mediaRoot,
    updatedAt,
    groups,
    shots,
    counts: {
      bible: count('角色设定') + count('独立道具') + count('场景状态'),
      keyframes: count('Qwen 关键帧'),
      videos: count('AI视频'),
      audio: count('声音文件'),
      subtitles: count('字幕'),
    },
    reports,
    allowedRoots,
  };
}
