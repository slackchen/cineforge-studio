import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeMusicLibrary } from '../../shared/musicLibrary';
import type {
  MusicLibrary,
  MusicLibraryTrack,
  ScanMusicLibrariesResult,
} from '../../shared/types';

const USER_LIBRARY_ID = 'user-imported-atmosphere';
const USER_LIBRARY_DIR = 'user-imported-atmosphere';
const AI_LIBRARY_ID = 'ai-generated-atmosphere';
const AI_LIBRARY_DIR = 'ai-generated-atmosphere';

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function scanLibraryManifest(libraryDir: string): Promise<MusicLibrary | null> {
  const manifestPath = path.join(libraryDir, 'library.json');
  if (!(await pathExists(manifestPath))) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(manifestPath, 'utf-8'));
  } catch {
    return null;
  }
  const library = normalizeMusicLibrary(libraryDir, (raw ?? {}) as Record<string, unknown>, manifestPath);
  for (const track of library.tracks) {
    track.absPath = path.resolve(libraryDir, track.file);
  }
  return library;
}

/**
 * 固定发现音乐包：
 * - <媒体根>/music-library/<包>/library.json
 * - <工程>/h3-media/music-library/<包>/library.json（Junction 时与媒体根指向同一处）
 * - <工程>/music-library/<包>/library.json
 */
export async function scanMusicLibraries(roots: Array<string | undefined | null>): Promise<ScanMusicLibrariesResult> {
  const warnings: string[] = [];
  const libraryRoots = Array.from(
    new Set(
      roots
        .filter((root): root is string => Boolean(root && root.trim()))
        .map((root) => path.resolve(root as string)),
    ),
  );

  const packageDirs = new Map<string, string>();
  for (const root of libraryRoots) {
    if (!(await pathExists(root))) continue;
    let entries: import('node:fs').Dirent[] = [];
    try {
      entries = await fs.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }

    // root 本身可能就是一个音乐包。
    if (await pathExists(path.join(root, 'library.json'))) {
      packageDirs.set(path.resolve(root).toLowerCase(), root);
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      if (await pathExists(path.join(dir, 'library.json'))) {
        let real = dir;
        try {
          real = await fs.realpath(dir);
        } catch {
          // Junction 不可解析时仍使用原路径。
        }
        packageDirs.set(real.toLowerCase(), dir);
      }
    }
  }

  const libraries: MusicLibrary[] = [];
  for (const dir of packageDirs.values()) {
    const library = await scanLibraryManifest(dir);
    if (!library) {
      warnings.push(`音乐清单无法读取：${dir}`);
      continue;
    }
    const missing: string[] = [];
    for (const track of library.tracks) {
      if (!track.absPath || !(await pathExists(track.absPath))) missing.push(track.title);
    }
    if (missing.length > 0) {
      warnings.push(`《${library.name}》有 ${missing.length} 首音频文件缺失：${missing.slice(0, 3).join('、')}`);
    }
    libraries.push(library);
  }

  libraries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const groupMap = new Map<string, import('../../shared/types').MusicMoodGroup>();
  for (const library of libraries) {
    for (const group of library.groups) {
      const globalGroupId = group.id;
      const merged = groupMap.get(globalGroupId) ?? { ...group, trackIds: [] };
      for (const trackId of group.trackIds) {
        const globalTrackId = `${library.id}:${trackId}`;
        if (!merged.trackIds.includes(globalTrackId)) merged.trackIds.push(globalTrackId);
      }
      groupMap.set(globalGroupId, merged);
    }
  }

  return {
    libraries,
    groups: Array.from(groupMap.values()).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN')),
    warnings,
  };
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tempPath, JSON.stringify(value, null, 2), 'utf-8');
  await fs.rename(tempPath, filePath);
}

function normalizeTrackId(value: string): string {
  const cleaned = value
    .replace(/\.[^.]+$/, '')
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 72);
  return cleaned || `track-${Date.now()}`;
}

async function uniqueFileName(dir: string, originalName: string): Promise<string> {
  const ext = path.extname(originalName).toLowerCase();
  const base = normalizeTrackId(path.basename(originalName, ext));
  let candidate = `${base}${ext}`;
  let counter = 1;
  while (await pathExists(path.join(dir, candidate))) {
    candidate = `${base}-${counter}${ext}`;
    counter += 1;
  }
  return candidate;
}

export async function updateMusicTrackGroups(
  manifestPath: string,
  trackId: string,
  groupIds: string[],
): Promise<void> {
  const raw = JSON.parse(await fs.readFile(manifestPath, 'utf-8')) as Record<string, unknown>;
  const tracks = Array.isArray(raw.tracks) ? raw.tracks : [];
  const track = tracks.find((item) => {
    const record = (item ?? {}) as Record<string, unknown>;
    return String(record.id ?? '') === trackId;
  }) as Record<string, unknown> | undefined;
  if (!track) throw new Error(`音乐清单中未找到曲目：${trackId}`);

  const normalizedGroups = Array.from(
    new Set(groupIds.map((id) => String(id).trim()).filter(Boolean)),
  );
  track.moodGroups = normalizedGroups;
  // 编辑后以显式氛围标签为准，避免旧关键词把已移除的情绪重新推断回来。
  track.moods = [...normalizedGroups];
  await writeJsonAtomic(manifestPath, raw);
}

export async function importMusicFiles(
  libraryDir: string,
  filePaths: string[],
  moodId = 'custom',
): Promise<number> {
  await fs.mkdir(libraryDir, { recursive: true });
  const manifestPath = path.join(libraryDir, 'library.json');
  let raw: Record<string, unknown> = {};
  if (await pathExists(manifestPath)) {
    try {
      raw = JSON.parse(await fs.readFile(manifestPath, 'utf-8')) as Record<string, unknown>;
    } catch {
      raw = {};
    }
  }

  const tracks = Array.isArray(raw.tracks) ? [...raw.tracks] : [];
  const usedIds = new Set(
    tracks.map((item) => String((item as Record<string, unknown>).id ?? '')).filter(Boolean),
  );
  let imported = 0;

  for (const sourcePath of filePaths) {
    if (!(await pathExists(sourcePath))) continue;
    const originalName = path.basename(sourcePath);
    const ext = path.extname(originalName).toLowerCase();
    if (!['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg'].includes(ext)) continue;

    const fileName = await uniqueFileName(libraryDir, originalName);
    await fs.copyFile(sourcePath, path.join(libraryDir, fileName));

    let trackId = normalizeTrackId(fileName);
    let suffix = 1;
    while (usedIds.has(trackId)) {
      trackId = `${normalizeTrackId(fileName)}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(trackId);

    tracks.push({
      id: trackId,
      file: fileName,
      title: path.basename(originalName, ext),
      artist: '本地导入',
      moods: [moodId],
      moodGroups: [moodId],
      license: '本地导入音频；公开发布前请确认授权',
      importedAt: new Date().toISOString(),
    });
    imported += 1;
  }

  raw.schemaVersion = 1;
  raw.id = String(raw.id ?? USER_LIBRARY_ID);
  raw.name = String(raw.name ?? '本地导入氛围音乐');
  raw.createdAt = String(raw.createdAt ?? new Date().toISOString());
  raw.tracks = tracks;
  await writeJsonAtomic(manifestPath, raw);
  return imported;
}

export interface AddGeneratedMusicTrackOptions {
  sourcePath: string;
  title: string;
  moodIds: string[];
  prompt: string;
  seed: number;
  durationSec?: number;
  model?: string;
  generationKey?: string;
  segmentId?: string;
  replaceTrackId?: string;
  /** 显式保留旧版本：不复用同 generationKey 的清单条目，也不覆盖旧音频文件。 */
  createVersion?: boolean;
}

export interface FindGeneratedMusicTrackOptions {
  generationKey?: string;
  moodId?: string;
  replaceTrackId?: string;
}

function trackMoodIds(track: MusicLibraryTrack | Record<string, unknown>): string[] {
  const groups = Array.isArray(track.moodGroups) ? track.moodGroups.map(String) : [];
  const moods = Array.isArray(track.moods) ? track.moods.map(String) : [];
  return Array.from(new Set([...groups, ...moods]));
}

function generationTime(track: MusicLibraryTrack): number {
  const value = track.generation?.updatedAt ?? track.generation?.createdAt;
  const time = value ? Date.parse(value) : 0;
  return Number.isFinite(time) ? time : 0;
}

/** 找到同一氛围的受管 AI 曲目；旧数据没有 generationKey 时按 mood + provider 兼容归并。 */
export function findGeneratedMusicTrack(
  tracks: MusicLibraryTrack[],
  criteria: FindGeneratedMusicTrackOptions,
): MusicLibraryTrack | undefined {
  if (criteria.replaceTrackId) {
    const explicit = tracks.find((track) => track.id === criteria.replaceTrackId);
    if (explicit) return explicit;
  }

  if (criteria.generationKey) {
    const sameKey = tracks
      .filter((track) => track.generation?.generationKey === criteria.generationKey)
      .sort((a, b) => generationTime(b) - generationTime(a));
    if (sameKey[0]) return sameKey[0];
  }

  if (criteria.moodId) {
    const legacy = tracks
      .filter(
        (track) =>
          track.generation?.provider === 'stable_audio_3' &&
          trackMoodIds(track).includes(criteria.moodId as string),
      )
      .sort((a, b) => generationTime(b) - generationTime(a));
    if (legacy[0]) return legacy[0];
  }

  return undefined;
}

function isInsideLibrary(libraryDir: string, relativeFile: string): boolean {
  if (!relativeFile || path.isAbsolute(relativeFile) || relativeFile.includes('..')) return false;
  const root = path.resolve(libraryDir);
  const target = path.resolve(root, relativeFile);
  return target.startsWith(`${root}${path.sep}`);
}

export async function addGeneratedMusicTrack(
  libraryDir: string,
  options: AddGeneratedMusicTrackOptions,
): Promise<MusicLibraryTrack> {
  await fs.mkdir(libraryDir, { recursive: true });
  const manifestPath = path.join(libraryDir, 'library.json');
  let raw: Record<string, unknown> = {};
  if (await pathExists(manifestPath)) {
    try {
      raw = JSON.parse(await fs.readFile(manifestPath, 'utf-8')) as Record<string, unknown>;
    } catch {
      raw = {};
    }
  }

  const tracks: Array<Record<string, unknown>> = Array.isArray(raw.tracks)
    ? raw.tracks.map((item) => ({ ...((item ?? {}) as Record<string, unknown>) }))
    : [];
  const usedIds = new Set(
    tracks.map((item) => String(item.id ?? '')).filter(Boolean),
  );
  const moodIds = Array.from(new Set(options.moodIds.filter(Boolean)));
  const generationKey =
    options.generationKey ?? (moodIds[0] ? `mood:${moodIds[0]}` : undefined);

  let existingIndex = -1;
  if (!options.createVersion) {
    if (options.replaceTrackId) {
      existingIndex = tracks.findIndex((item) => String(item.id ?? '') === options.replaceTrackId);
    }
    if (existingIndex < 0 && generationKey) {
      existingIndex = tracks.findIndex(
        (item) =>
          (item.generation as Record<string, unknown> | undefined)?.generationKey === generationKey,
      );
    }
    if (existingIndex < 0 && moodIds[0]) {
      existingIndex = tracks.findIndex((item) => {
        const generation = item.generation as Record<string, unknown> | undefined;
        return (
          generation?.provider === 'stable_audio_3' &&
          trackMoodIds(item as unknown as MusicLibraryTrack).includes(moodIds[0])
        );
      });
    }
  }

  const existing = existingIndex >= 0 ? tracks[existingIndex] : undefined;
  const existingGeneration = (existing?.generation ?? {}) as Record<string, unknown>;
  const sourceExt = path.extname(options.sourcePath).toLowerCase();
  const ext = ['.mp3', '.wav', '.flac', '.m4a', '.ogg'].includes(sourceExt) ? sourceExt : '.mp3';
  const oldFile = typeof existing?.file === 'string' ? existing.file : '';
  const canOverwriteOldFile =
    Boolean(oldFile) &&
    path.extname(oldFile).toLowerCase() === ext &&
    isInsideLibrary(libraryDir, oldFile);
  const fileName = canOverwriteOldFile
    ? oldFile
    : await uniqueFileName(
        libraryDir,
        `${normalizeTrackId(generationKey ? `ai-${generationKey}` : options.title)}${ext}`,
      );
  await fs.copyFile(options.sourcePath, path.join(libraryDir, fileName));

  let trackId = existing ? String(existing.id ?? '') : '';
  if (!trackId) {
    trackId = normalizeTrackId(fileName);
    let suffix = 1;
    while (usedIds.has(trackId)) {
      trackId = `${normalizeTrackId(fileName)}-${suffix}`;
      suffix += 1;
    }
  }

  const previousMoods = trackMoodIds((existing ?? {}) as unknown as MusicLibraryTrack);
  const mergedMoodIds = Array.from(new Set([...previousMoods, ...moodIds]));
  const nowIso = new Date().toISOString();
  const firstCreatedAt =
    String(existingGeneration.firstCreatedAt ?? existingGeneration.createdAt ?? '') || nowIso;

  const trackRecord: Record<string, unknown> = {
    ...(existing ?? {}),
    id: trackId,
    file: fileName,
    title: options.title,
    artist: 'Stable Audio 3 · 本地生成',
    moods: mergedMoodIds,
    moodGroups: mergedMoodIds,
    license: '本地模型生成；公开发布前请核对所用模型与输出许可',
    durationSec: options.durationSec,
    generation: {
      ...existingGeneration,
      provider: 'stable_audio_3',
      model: options.model ?? 'stable_audio_3_medium',
      prompt: options.prompt,
      seed: options.seed,
      durationSec: options.durationSec,
      createdAt: nowIso,
      updatedAt: nowIso,
      firstCreatedAt,
      generationKey,
      segmentId: options.segmentId,
    },
  };

  if (existingIndex >= 0) {
    tracks[existingIndex] = trackRecord;
  } else {
    tracks.push(trackRecord);
  }

  // 扩展名变化时清理上一版受管文件；同扩展名直接覆盖，避免一首氛围累积多个音频。
  if (
    existing &&
    oldFile &&
    oldFile !== fileName &&
    isInsideLibrary(libraryDir, oldFile)
  ) {
    await fs.rm(path.resolve(libraryDir, oldFile), { force: true }).catch(() => undefined);
  }

  raw.schemaVersion = 1;
  raw.id = String(raw.id ?? AI_LIBRARY_ID);
  raw.name = String(raw.name ?? 'AI 生成氛围音乐（Stable Audio 3）');
  raw.createdAt = String(raw.createdAt ?? nowIso);
  raw.tracks = tracks;
  await writeJsonAtomic(manifestPath, raw);
  return { ...(trackRecord as unknown as MusicLibraryTrack), absPath: path.join(libraryDir, fileName) };
}

/**
 * 从音乐库清单移除条目。
 * deleteFile=false 时只改 library.json；外部导入音频默认保留源文件/已复制媒体。
 */
export async function removeMusicTrack(
  libraryDir: string,
  trackId: string,
  options: { deleteFile?: boolean } = {},
): Promise<{ removedTrack: MusicLibraryTrack; deletedFile: boolean }> {
  const manifestPath = path.join(libraryDir, 'library.json');
  const raw = JSON.parse(await fs.readFile(manifestPath, 'utf-8')) as Record<string, unknown>;
  const tracks = Array.isArray(raw.tracks) ? raw.tracks : [];
  const index = tracks.findIndex(
    (item) => String((item as Record<string, unknown>).id ?? '') === trackId,
  );
  if (index < 0) throw new Error(`音乐清单中未找到曲目：${trackId}`);

  const removedTrack = {
    ...((tracks[index] ?? {}) as Record<string, unknown>),
  } as unknown as MusicLibraryTrack;
  raw.tracks = tracks.filter((_, itemIndex) => itemIndex !== index);

  if (Array.isArray(raw.groups)) {
    raw.groups = raw.groups.map((group) => {
      const record = (group ?? {}) as Record<string, unknown>;
      const groupTrackIds = Array.isArray(record.trackIds) ? record.trackIds : [];
      return {
        ...record,
        trackIds: groupTrackIds.filter((id) => String(id) !== trackId),
      };
    });
  }
  await writeJsonAtomic(manifestPath, raw);

  let deletedFile = false;
  if (options.deleteFile && isInsideLibrary(libraryDir, removedTrack.file)) {
    await fs.rm(path.resolve(libraryDir, removedTrack.file), { force: true });
    deletedFile = true;
  }

  return { removedTrack, deletedFile };
}

export function userMusicLibraryDir(projectDir: string): string {
  return path.join(projectDir, 'h3-media', 'music-library', USER_LIBRARY_DIR);
}

export function aiGeneratedMusicLibraryDir(projectDir: string): string {
  return path.join(projectDir, 'h3-media', 'music-library', AI_LIBRARY_DIR);
}
