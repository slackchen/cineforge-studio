import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { nativeImage } from 'electron';
import { isBibleCharacterMatch, isBibleLocationMatch } from '../../shared/bibleAssets';
import {
  buildCharacterIdentity,
  buildCharacterBibleItems,
  buildSceneBibleItem,
  safeBibleOwnerId,
} from '../../shared/biblePromptBuilder';
import { buildDramaStyleProfile } from '../../shared/dramaStyleProfile';
import type {
  BibleCategory,
  BiblePlan,
  BiblePlanItem,
  DramaProject,
  GenerateBibleInput,
} from '../../shared/types';

interface BibleManifestItem {
  id: string;
  kind?: string;
  width?: number;
  height?: number;
  dependsOn?: string;
  prompt?: string;
}

interface BibleManifest {
  defaults?: BiblePlan['defaults'];
  directories?: Partial<Record<BibleCategory, string>>;
  characters?: Array<{ id: string; name: string; identity?: string; items: BibleManifestItem[] }>;
  props?: Array<BibleManifestItem & { name?: string }>;
  scenes?: Array<BibleManifestItem & { name?: string }>;
}

interface ProductionFile {
  project?: { mediaRoot?: string };
}

interface OutputManifest {
  items?: Record<string, { seed?: number; width?: number; height?: number; updatedAt?: string }>;
}

const KIND_LABELS: Record<string, string> = {
  portrait: '定妆肖像',
  turnaround: '三视图',
  expression_sheet: '表情设定',
  costume_detail: '服化细节',
  prop_view: '独立道具',
  scene_state: '场景状态',
  other: '设定图',
};

async function exists(file: string): Promise<boolean> {
  return fs.stat(file).then((s) => s.isFile()).catch(() => false);
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function kindFor(category: BibleCategory, rawKind?: string): BiblePlanItem['kind'] {
  if (category === 'props') return 'prop_view';
  if (category === 'scenes') return 'scene_state';
  if (
    rawKind === 'portrait' ||
    rawKind === 'turnaround' ||
    rawKind === 'expression_sheet' ||
    rawKind === 'costume_detail'
  ) {
    return rawKind;
  }
  return 'other';
}

function labelFor(category: BibleCategory, rawKind: string | undefined, ownerName: string): string {
  if (category === 'props' || category === 'scenes') return ownerName;
  return `${ownerName} · ${KIND_LABELS[rawKind ?? ''] ?? '设定图'}`;
}

export function resolveBibleScript(repoRoot: string): string {
  return path.join(repoRoot, 'scripts', 'h3', 'gen-bible-qwen.mjs');
}

export async function loadBiblePlan(
  productionDirInput: string,
  scriptPath?: string,
): Promise<BiblePlan> {
  const productionDir = path.resolve(productionDirInput);
  const production = await readJson<ProductionFile>(path.join(productionDir, 'production.json'));
  const manifest = await readJson<BibleManifest>(path.join(productionDir, 'bible-manifest.json'));
  const available = Boolean(production && manifest);

  const mediaRoot = production?.project?.mediaRoot
    ? path.resolve(productionDir, production.project.mediaRoot.replace(/\//g, path.sep))
    : path.resolve('D:', 'CineForge-H3-Media', path.basename(productionDir));

  const outputManifest = await readJson<OutputManifest>(
    path.join(mediaRoot, 'bible-local', 'bible-manifest.json'),
  );

  const items: BiblePlanItem[] = [];
  const addItem = async (args: {
    category: BibleCategory;
    ownerId: string;
    ownerName: string;
    item: BibleManifestItem;
  }) => {
    const { category, ownerId, ownerName, item } = args;
    const directory =
      manifest?.directories?.[category] ?? path.join('bible-local', category);
    const relPath = path.join(directory, `${item.id}.png`).replace(/\\/g, '/');
    const absPath = path.join(mediaRoot, relPath);
    const stat = await fs.stat(absPath).catch(() => null);
    const meta = outputManifest?.items?.[item.id];
    const kind = kindFor(category, item.kind);
    items.push({
      id: item.id,
      category,
      ownerId,
      ownerName,
      kind,
      label: labelFor(category, item.kind, ownerName),
      prompt: item.prompt ?? '',
      width: item.width ?? (category === 'characters' ? 896 : 1600),
      height: item.height ?? (category === 'characters' ? 1152 : 928),
      dependsOn: item.dependsOn,
      exists: Boolean(stat?.isFile() && stat.size > 30_000),
      absPath,
      relPath,
      sizeBytes: stat?.size,
      modifiedAt: stat?.mtime.toISOString() ?? meta?.updatedAt,
      seed: meta?.seed,
    });
  };

  for (const character of manifest?.characters ?? []) {
    for (const item of character.items ?? []) {
      // eslint-disable-next-line no-await-in-loop
      await addItem({
        category: 'characters',
        ownerId: character.id,
        ownerName: character.name,
        item,
      });
    }
  }
  for (const item of manifest?.props ?? []) {
    // eslint-disable-next-line no-await-in-loop
    await addItem({ category: 'props', ownerId: item.id, ownerName: item.name ?? item.id, item });
  }
  for (const item of manifest?.scenes ?? []) {
    // eslint-disable-next-line no-await-in-loop
    await addItem({ category: 'scenes', ownerId: item.id, ownerName: item.name ?? item.id, item });
  }

  const counts = {
    total: items.length,
    ready: items.filter((item) => item.exists).length,
    missing: items.filter((item) => !item.exists).length,
    characters: items.filter((item) => item.category === 'characters').length,
    props: items.filter((item) => item.category === 'props').length,
    scenes: items.filter((item) => item.category === 'scenes').length,
  };

  return {
    available,
    productionDir,
    mediaRoot,
    scriptPath,
    defaults: manifest?.defaults,
    items,
    counts,
  };
}

export interface PreparedBibleGeneration {
  ownerId?: string;
  portraitItemId?: string;
  styleContext?: ReturnType<typeof buildDramaStyleProfile>;
}

export async function readPipelineStyleSource(productionDir: string) {
  const production = await readJson<{ project?: import('../../shared/dramaStyleProfile').PipelineStyleSource }>(
    path.join(productionDir, 'production.json'),
  );
  return production?.project;
}

function emptyBibleManifest(styleNegative?: string): BibleManifest & {
  schema: string;
  version: number;
  generatedBy: string;
  globalNegative: string;
} {
  return {
    schema: 'cineforge.bible/v2',
    version: 2,
    generatedBy: 'cineforge-studio',
    globalNegative:
      styleNegative ??
      '卡通，动漫，插画，3D塑料感，游戏低模，过度磨皮，网红脸，现代服饰，文字，水印，logo，多余手指，多臂，多头，肢体畸形',
    defaults: { steps: 25, cfgScale: 1, sampler: 'euler', scheduler: 'simple' },
    directories: {
      characters: 'bible-local/characters',
      props: 'bible-local/props',
      scenes: 'bible-local/scenes',
    },
    characters: [],
    props: [],
    scenes: [],
  };
}

export async function ensureCharacterBibleManifest(
  productionDirInput: string,
  project: DramaProject,
  characterId: string,
): Promise<string> {
  const productionDir = path.resolve(productionDirInput);
  const character = project.characters.find((item) => item.id === characterId);
  if (!character) throw new Error(`找不到角色：${characterId}`);

  const manifestPath = path.join(productionDir, 'bible-manifest.json');
  const manifest =
    (await readJson<BibleManifest & {
      schema?: string;
      version?: number;
      generatedBy?: string;
      globalNegative?: string;
    }>(manifestPath)) ?? emptyBibleManifest();
  manifest.characters ??= [];

  const styleSource = await readPipelineStyleSource(productionDir);
  const style = buildDramaStyleProfile(project, styleSource);
  const identity = buildCharacterIdentity(character, style);
  const items = buildCharacterBibleItems(character, style);

  let group = manifest.characters.find((entry) =>
    isBibleCharacterMatch({ ownerId: entry.id, ownerName: entry.name }, character),
  );
  if (!group) {
    group = { id: safeBibleOwnerId(character.id), name: character.name, identity, items: [] };
    manifest.characters.push(group);
  }
  group.name = character.name;
  group.identity = identity;
  group.items ??= [];

  for (const item of items) {
    if (!group.items.some((existing) => existing.id === item.id)) {
      group.items.push(item);
    }
  }

  await fs.mkdir(productionDir, { recursive: true });
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return group.id;
}

export async function ensureLocationBibleManifest(
  productionDirInput: string,
  project: DramaProject,
  locationId: string,
): Promise<string> {
  const productionDir = path.resolve(productionDirInput);
  const location = project.locations.find((item) => item.id === locationId);
  if (!location) throw new Error(`找不到场景：${locationId}`);

  const manifestPath = path.join(productionDir, 'bible-manifest.json');
  const manifest =
    (await readJson<BibleManifest & {
      schema?: string;
      version?: number;
      generatedBy?: string;
      globalNegative?: string;
    }>(manifestPath)) ?? emptyBibleManifest();
  manifest.scenes ??= [];

  const styleSource = await readPipelineStyleSource(productionDir);
  const style = buildDramaStyleProfile(project, styleSource);
  const item = buildSceneBibleItem(location, style);

  const existing = manifest.scenes.find((entry) =>
    isBibleLocationMatch(
      { ownerId: entry.id, ownerName: entry.name ?? entry.id },
      location,
    ),
  );
  if (existing) return existing.id;

  manifest.scenes.push({ ...item, name: location.name });
  await fs.mkdir(productionDir, { recursive: true });
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return item.id;
}

export interface RemoveBibleOwnerArgs {
  productionDir: string;
  category: BibleCategory;
  ownerId: string;
  archiveFiles?: boolean;
}

export interface RemoveBibleOwnerResult {
  removedItemIds: string[];
  archivedFiles: string[];
  plan: BiblePlan;
}

async function moveToArchive(source: string, archiveRoot: string): Promise<string | null> {
  try {
    const stat = await fs.stat(source);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }

  const relativeName = path.basename(source);
  const destination = path.join(archiveRoot, relativeName);
  await fs.mkdir(archiveRoot, { recursive: true });
  try {
    await fs.rename(source, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    await fs.copyFile(source, destination);
    await fs.unlink(source);
  }
  return destination;
}

export async function removeBibleOwner(
  args: RemoveBibleOwnerArgs,
): Promise<RemoveBibleOwnerResult> {
  const productionDir = path.resolve(args.productionDir);
  const manifestPath = path.join(productionDir, 'bible-manifest.json');
  const manifest = (await readJson<BibleManifest>(manifestPath)) ?? emptyBibleManifest();
  const production = await readJson<ProductionFile>(path.join(productionDir, 'production.json'));
  const mediaRoot = production?.project?.mediaRoot
    ? path.resolve(productionDir, production.project.mediaRoot.replace(/\//g, path.sep))
    : path.resolve('D:', 'CineForge-H3-Media', path.basename(productionDir));

  const removedItemIds: string[] = [];
  const filesToArchive: string[] = [];
  const directory =
    manifest.directories?.[args.category] ?? path.join('bible-local', args.category);

  if (args.category === 'characters') {
    const groups = manifest.characters ?? [];
    const target = groups.find((group) => group.id === args.ownerId);
    if (target) {
      for (const item of target.items ?? []) {
        removedItemIds.push(item.id);
        filesToArchive.push(path.join(mediaRoot, directory, `${item.id}.png`));
      }
      manifest.characters = groups.filter((group) => group.id !== args.ownerId);
    }
  } else {
    const key = args.category === 'props' ? 'props' : 'scenes';
    const entries = manifest[key] ?? [];
    const targets = entries.filter((item) => item.id === args.ownerId);
    for (const item of targets) {
      removedItemIds.push(item.id);
      filesToArchive.push(path.join(mediaRoot, directory, `${item.id}.png`));
    }
    manifest[key] = entries.filter((item) => item.id !== args.ownerId);
  }

  const archiveRoot = path.join(
    mediaRoot,
    'bible-local',
    'removed',
    new Date().toISOString().replace(/[:.]/g, '-'),
    args.category,
  );
  const archivedFiles: string[] = [];
  if (args.archiveFiles !== false) {
    for (const file of filesToArchive) {
      const archived = await moveToArchive(file, archiveRoot);
      if (archived) archivedFiles.push(archived);
    }
  }

  const outputManifestPath = path.join(mediaRoot, 'bible-local', 'bible-manifest.json');
  const outputManifest = await readJson<OutputManifest>(outputManifestPath);
  if (outputManifest?.items) {
    let changed = false;
    for (const id of removedItemIds) {
      if (outputManifest.items[id]) {
        delete outputManifest.items[id];
        changed = true;
      }
    }
    if (changed) {
      await fs.writeFile(outputManifestPath, JSON.stringify(outputManifest, null, 2), 'utf8');
    }
  }

  await fs.mkdir(productionDir, { recursive: true });
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  const plan = await loadBiblePlan(productionDir);
  return { removedItemIds, archivedFiles, plan };
}

function resolveBibleMediaRoot(productionDir: string, production: ProductionFile | null): string {
  return production?.project?.mediaRoot
    ? path.resolve(productionDir, production.project.mediaRoot.replace(/\//g, path.sep))
    : path.resolve('D:', 'CineForge-H3-Media', path.basename(productionDir));
}

async function stageCharacterReferencePortrait(args: {
  productionDir: string;
  mediaRoot: string;
  project: DramaProject;
  characterId: string;
  sourcePath: string;
}): Promise<string> {
  const { productionDir, mediaRoot, project, characterId, sourcePath } = args;
  const character = project.characters.find((item) => item.id === characterId);
  if (!character) throw new Error(`找不到角色：${characterId}`);
  if (!(await exists(sourcePath))) {
    throw new Error(`定妆照文件不存在：${sourcePath}`);
  }

  const manifestPath = path.join(productionDir, 'bible-manifest.json');
  const manifest = (await readJson<BibleManifest>(manifestPath)) ?? emptyBibleManifest();
  const group = manifest.characters?.find((entry) =>
    isBibleCharacterMatch({ ownerId: entry.id, ownerName: entry.name }, character),
  );
  const portraitItem =
    group?.items?.find((item) => item.kind === 'portrait') ??
    buildCharacterBibleItems(character, buildDramaStyleProfile(project)).find(
      (item) => item.kind === 'portrait',
    );
  if (!portraitItem?.id) throw new Error('当前角色缺少肖像槽位，无法作为全套设定参考。');

  const categoryDir = manifest.directories?.characters ?? path.join('bible-local', 'characters');
  const targetPath = path.join(mediaRoot, categoryDir, `${portraitItem.id}.png`);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });

  const [realSource, realTarget] = await Promise.all([
    fs.realpath(sourcePath).catch(() => path.resolve(sourcePath)),
    fs.realpath(targetPath).catch(() => path.resolve(targetPath)),
  ]);

  if (realSource.toLowerCase() !== realTarget.toLowerCase() && (await exists(targetPath))) {
    const backupDir = path.join(mediaRoot, 'bible-local', 'versions', 'characters');
    await fs.mkdir(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fs.copyFile(
      targetPath,
      path.join(backupDir, `${portraitItem.id}.reference-sync-${stamp}.png`),
    );
  }

  if (realSource.toLowerCase() === realTarget.toLowerCase()) {
    return targetPath;
  }

  const image = nativeImage.createFromPath(sourcePath);
  if (!image.isEmpty()) {
    await fs.writeFile(targetPath, image.toPNG());
  } else {
    await fs.copyFile(sourcePath, targetPath);
  }

  // 脚本正常生成后会同步一份到制作目录；外部定妆照直接就位时也保持镜像一致。
  const repoMirrorPath = path.join(productionDir, categoryDir, `${portraitItem.id}.png`);
  await fs.mkdir(path.dirname(repoMirrorPath), { recursive: true });
  await fs.copyFile(targetPath, repoMirrorPath).catch(() => undefined);

  return targetPath;
}

export async function prepareBibleGeneration(args: {
  productionDir: string;
  project?: DramaProject | null;
  characterId?: string;
  locationId?: string;
  ownerId?: string;
  syncReferencePortrait?: boolean;
  referenceImageAbsPath?: string;
}): Promise<PreparedBibleGeneration> {
  const [production, styleSource] = await Promise.all([
    readJson<ProductionFile>(path.join(args.productionDir, 'production.json')),
    readPipelineStyleSource(args.productionDir),
  ]);
  const styleContext = args.project
    ? buildDramaStyleProfile(args.project, styleSource)
    : undefined;

  let ownerId = args.ownerId;
  let portraitItemId: string | undefined;
  if (args.project && args.characterId) {
    ownerId = await ensureCharacterBibleManifest(
      args.productionDir,
      args.project,
      args.characterId,
    );

    const character = args.project.characters.find((item) => item.id === args.characterId);
    if (character && styleContext) {
      portraitItemId = buildCharacterBibleItems(character, styleContext).find(
        (item) => item.kind === 'portrait',
      )?.id;
    }

    if (args.syncReferencePortrait) {
      if (!args.referenceImageAbsPath) {
        throw new Error('请先导入或生成一张定妆照，再补全三视图、表情和服化。');
      }
      await stageCharacterReferencePortrait({
        productionDir: args.productionDir,
        mediaRoot: resolveBibleMediaRoot(args.productionDir, production),
        project: args.project,
        characterId: args.characterId,
        sourcePath: args.referenceImageAbsPath,
      });
    }
  } else if (args.project && args.locationId) {
    ownerId = await ensureLocationBibleManifest(
      args.productionDir,
      args.project,
      args.locationId,
    );
  }
  return { ownerId, portraitItemId, styleContext };
}

export interface RunBibleOptions extends GenerateBibleInput {
  scriptPath: string;
  ownerId?: string;
  referenceImagePath?: string;
  styleContext?: ReturnType<typeof buildDramaStyleProfile>;
  signal?: AbortSignal;
  onProgress?: (line: string, progress?: number) => void;
}

function killProcessTree(child: ReturnType<typeof spawn>): void {
  if (!child.pid) {
    try {
      child.kill('SIGKILL');
    } catch {
      // 进程可能已经退出。
    }
    return;
  }

  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
    return;
  }

  try {
    child.kill('SIGTERM');
  } catch {
    // 进程可能已经退出。
  }
}

export async function runBibleGeneration(options: RunBibleOptions): Promise<{ code: number; tail: string }> {
  const scriptExists = await exists(options.scriptPath);
  if (!scriptExists) throw new Error(`找不到 Qwen 美术生成脚本：${options.scriptPath}`);

  const target = options.target ?? 'all';
  const allowedTargets = new Set(['all', 'characters', 'sheets', 'portraits', 'props', 'scenes']);
  if (!allowedTargets.has(target)) throw new Error(`不支持的生成范围：${target}`);

  const args = [options.scriptPath, target, `--production=${options.productionDir}`];
  if (options.onlyId) args.push(`--only=${options.onlyId}`);
  if (options.ownerId) args.push(`--owner=${options.ownerId}`);
  if (options.referenceImagePath) args.push(`--reference-image=${options.referenceImagePath}`);
  if (options.varySeed) args.push('--vary-seed');
  if (options.force) args.push('--force');
  if (options.steps && Number.isFinite(options.steps)) args.push(`--steps=${Math.round(options.steps)}`);

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: path.dirname(options.scriptPath),
      windowsHide: true,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        CINEFORGE_PRODUCTION_DIR: options.productionDir,
        CINEFORGE_STYLE_CONTEXT: options.styleContext
          ? JSON.stringify(options.styleContext)
          : '',
      },
    });

    let tail = '';
    let stepProgress = 8;
    const append = (chunk: Buffer) => {
      const text = chunk.toString();
      tail = `${tail}${text}`.slice(-12_000);
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const step = line.match(/step\s+(\d+)\s*\/\s*(\d+)/i);
        if (step) {
          const current = Number(step[1]);
          const total = Number(step[2]);
          if (total > 0) stepProgress = Math.max(8, Math.min(96, 8 + (current / total) * 88));
        } else if (/^\[(qwen21-comfy|qwen21-bible|flux2-bible)\]/.test(line)) {
          stepProgress = Math.min(96, stepProgress + 2);
        }
        options.onProgress?.(line.slice(-500), stepProgress);
      }
    };

    let settled = false;
    const handleAbort = () => {
      options.onProgress?.('正在取消 Qwen 生成任务…', stepProgress);
      killProcessTree(child);
    };

    if (options.signal) {
      if (options.signal.aborted) handleAbort();
      else options.signal.addEventListener('abort', handleAbort, { once: true });
    }

    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', handleAbort);
      reject(error);
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', handleAbort);
      if (options.signal?.aborted) {
        const error = new Error('Qwen 美术生成已取消');
        error.name = 'AbortError';
        reject(error);
        return;
      }
      if (code === 0) {
        options.onProgress?.('Qwen 美术资产生成完成', 100);
        resolve({ code: 0, tail });
      } else {
        reject(new Error(`Qwen 美术生成失败（exit ${code}）：\n${tail.slice(-1800)}`));
      }
    });
  });
}
