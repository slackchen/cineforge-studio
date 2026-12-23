import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron';
import { getShotDialogueLines, syncShotDialogueFields } from '../shared/dialogueSanitizer';
import { orderKeyframeTakeCandidates, planSubShotKeyframeReferences } from '../shared/shotTakes';
import { safeBibleOwnerId } from '../shared/biblePromptBuilder';
import { inferCharacterGender, resolveCharacterLockedVoice, TRANSITION_PRESETS } from '../shared/presets';
import {
  buildH3AudioPrompt,
  buildH3WindowAudioPrompts,
  hasOnScreenSpokenDialogue,
  resolveH3AudioSwitches,
  resolveH3GenerationAudioMode,
  stripLegacyPostDubDirections,
  takeUsesNativeAudio,
} from '../shared/h3AudioPrompt';
import { getShotAudioOverride, resolveSynthesizedVoiceSource } from '../shared/voiceRouting';
import { translateShotVisualForH3 } from './services/h3PromptTranslator';
import {
  alignH3FrameLength,
  computeH3ContextWindows,
  estimateH3ContextWindowCount,
  planH3Continuity,
  resolveH3ContextWindowPlanForFrames,
} from '../shared/h3Continuity';
import {
  H3_MANAGED_MASTER_DIR,
  H3_NATIVE_RENDER_DIR,
  alignmentSidecarPaths,
  batchVideoSkipReason,
  chooseNativeVideoCandidates,
  h3EpisodeScopeKey,
  h3ScopedMediaPath,
  h3ShotFolderName,
  isEligibleH3MasterCandidate,
  matchShotIndexFromMediaPath,
  shouldActivateDiscoveredH3Take,
} from '../shared/batchGeneration';
import {
  applyActiveEpisodeContent,
  getActiveHierarchy,
  pruneDanglingAssetRefs,
  upsertSeasonOutline,
} from '../shared/projectHierarchy';
import {
  compileCharacterSheetPrompt,
  compileLocationPrompt,
  compileShotPrompt,
  compileVideoMotionPrompt,
  getSdLocalDimensions,
  getSdVideoDimensions,
} from '../shared/promptCompiler';
import type {
  AutoProduceMode,
  BiblePlan,
  CharacterAsset,
  ComfyCapabilities,
  DramaProject,
  EngineSettings,
  EpisodePlanItem,
  ExportQuality,
  GenerateBibleInput,
  GenerateBlueprintInput,
  PipelineSnapshot,
  GenerateCharacterInput,
  H3RuntimeInstallOptions,
  RemoveBibleOwnerInput,
  ShotDialogueLine,
  ShotTake,
  TaskProgressEvent,
} from '../shared/types';
import {
  buildCharacterAnimaticInput,
  buildLocationAnimaticInput,
  buildShotAnimaticInput,
  renderAnimaticCardPng,
} from './services/animaticRenderer';
import {
  executeComfyWorkflow,
  inspectComfyCapabilities,
  isComfyAlive,
  uploadAudioToComfy,
  uploadImageToComfy,
  uploadVideoToComfy,
} from './services/comfyEngine';
import {
  extractAudioTail,
  extractLastFrame,
  extractVideoTail,
  extractVideoTailFrames,
  trimLeadingFrames,
} from './services/h3MediaReference';
import {
  checkFfmpegCapabilities,
  exportSubtitlesAndFcpxmlOnly,
  probeMediaDuration,
  renderProjectVideo,
} from './services/ffmpegRenderer';
import {
  MediaKitCliUnavailableError,
  recognizeDialogueAlignment,
} from './services/dialogueAsrService';
import {
  aiEditProjectScript,
  generateBlueprintAndBible,
  generateCharacterPreviewLine,
  generateCharacterProfile,
  generateEpisodeStoryboardFromSeries,
  generateStoryboardFromLockedBible,
  planSeasonEpisodes,
  refineSingleShotWithDirector,
  testLlmConnection,
} from './services/llmDirector';
import {
  loadBiblePlan,
  prepareBibleGeneration,
  readPipelineStyleSource,
  removeBibleOwner,
  resolveBibleScript,
  runBibleGeneration,
} from './services/bibleStudio';
import { inspectPipeline } from './services/pipelineInspector';
import {
  importMusicFiles,
  removeMusicTrack,
  scanMusicLibraries,
  updateMusicTrackGroups,
  userMusicLibraryDir,
} from './services/musicLibraryScanner';
import { renderEpisodeMusicBed } from './services/musicBedRenderer';
import {
  ensureComfyRuntime,
  getStableAudioRuntimeStatus,
  isLoopbackComfyUrl,
} from './services/comfyRuntime';
import {
  getH3RuntimeInstallStatus,
  installH3Runtime,
} from './services/h3RuntimeInstaller';
import { generateProjectMusicTrack } from './services/stableAudioGeneration';
import { generateEpisodeMusicPlan } from './services/episodeMusicGeneration';
import { ProjectStore, type CreateProjectInput } from './services/projectStore';
import { applyBiblePlanToProject } from '../shared/bibleAssets';
import { applyEditTimelineToProject, type H3EditTimeline } from '../shared/editTimeline';
import {
  buildShotDrivingAudioTrack,
  buildTimedDrivingWav,
  clampValidWanFrameCount,
  generateAudioDrivenVideoWithSdCli,
  generateImageWithSdCli,
  generateVideoWithSdCli,
  planS2vSpeakerTurns,
  type S2vDialogueAudioItem,
  type SdLocalS2VTurnSpec,
} from './services/sdEngine';
import { SettingsStore } from './services/settingsStore';
import { listWindowsVoices, synthesizeSpeech } from './services/ttsEngine';
import { VramCoordinator } from './services/vramCoordinator';
import {
  buildConsistentKeyframeWorkflow,
  buildT2IWorkflow,
  buildVideoWorkflow,
} from './workflows/templates';
import type { H3GuideFrame } from './workflows/h3Templates';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'cineforge',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

if (process.platform === 'win32') {
  const existingDisabled = app.commandLine.getSwitchValue('disable-features');
  const features = existingDisabled
    ? existingDisabled
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  if (!features.includes('CalculateNativeWinOcclusion')) {
    features.push('CalculateNativeWinOcclusion');
    app.commandLine.appendSwitch('disable-features', features.join(','));
  }
}

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.srt': 'text/plain; charset=utf-8',
  '.ass': 'text/plain; charset=utf-8',
  '.fcpxml': 'application/xml; charset=utf-8',
};

let mainWindow: BrowserWindow | null = null;
let settingsStore: SettingsStore;
let projectStore: ProjectStore;
const vramCoordinator = new VramCoordinator();
const activeTasks = new Map<string, AbortController>();
const taskTiming = new Map<string, { startedAt: number; lastProgress: number }>();
let cachedComfyCaps: ComfyCapabilities | null = null;
const pipelineAllowedRoots = new Set<string>();

function isWithinRoot(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function streamLocalFileResponse(absFile: string, request: Request): Promise<Response> {
  const stat = await fs.stat(absFile);
  const ext = path.extname(absFile).toLowerCase();
  const contentType = MIME_MAP[ext] || 'application/octet-stream';
  const rangeHeader = request.headers.get('range');

  if (rangeHeader) {
    const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
    if (match) {
      const start = Number.parseInt(match[1], 10);
      const end = match[2] ? Math.min(stat.size - 1, Number.parseInt(match[2], 10)) : stat.size - 1;
      if (start >= stat.size || start > end) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
      }
      return new Response(Readable.toWeb(createReadStream(absFile, { start, end })) as ReadableStream, {
        status: 206,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
        },
      });
    }
  }

  return new Response(Readable.toWeb(createReadStream(absFile)) as ReadableStream, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(stat.size),
      'Accept-Ranges': 'bytes',
    },
  });
}

function emitProgress(event: TaskProgressEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    const timing = taskTiming.get(event.taskId);
    const enriched: TaskProgressEvent = { ...event };
    if (timing && !event.done) {
      const now = Date.now();
      const elapsedSec = Math.max(0, (now - timing.startedAt) / 1000);
      if (event.progress > timing.lastProgress) timing.lastProgress = event.progress;
      const progressForEta = Math.max(0, Math.min(99, timing.lastProgress || event.progress));
      enriched.startedAt = timing.startedAt;
      enriched.elapsedSec = Number(elapsedSec.toFixed(1));
      // 早期 3% 多为排队/模型加载，线性 ETA 会严重失真；有稳定进度后再给估算。
      if (progressForEta >= 8 && progressForEta <= 95) {
        enriched.etaSec = Number(
          Math.max(0, (elapsedSec * (100 - progressForEta)) / progressForEta).toFixed(0),
        );
      }
    }
    if (event.done) taskTiming.delete(event.taskId);
    mainWindow.webContents.send('task:progress', enriched);
  }
}

function registerTask(
  category: TaskProgressEvent['category'],
  initialMessage: string,
): { taskId: string; controller: AbortController } {
  const taskId = `task_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
  const controller = new AbortController();
  activeTasks.set(taskId, controller);
  taskTiming.set(taskId, { startedAt: Date.now(), lastProgress: 3 });
  emitProgress({ taskId, category, message: initialMessage, progress: 3 });
  return { taskId, controller };
}

function finishTask(
  taskId: string,
  category: TaskProgressEvent['category'],
  message: string,
  error?: string,
): void {
  activeTasks.delete(taskId);
  emitProgress({
    taskId,
    category,
    message,
    progress: error ? 0 : 100,
    done: true,
    error,
  });
  taskTiming.delete(taskId);
}

async function ensureComfyCaps(
  settings: EngineSettings,
  options: { autoStart?: boolean; throwIfUnreachable?: boolean } = {},
): Promise<ComfyCapabilities | null> {
  if (!settings.comfy.enabled) return null;
  const normalizedUrl = settings.comfy.baseUrl.replace(/\/$/, '');
  if (cachedComfyCaps?.reachable && cachedComfyCaps.url === normalizedUrl) {
    if (options.autoStart || options.throwIfUnreachable) {
      const alive = await isComfyAlive(normalizedUrl);
      if (alive) return cachedComfyCaps;
      cachedComfyCaps = null;
    } else {
      return cachedComfyCaps;
    }
  }

  let caps = await inspectComfyCapabilities(settings.comfy.baseUrl);
  if (
    !caps.reachable &&
    options.autoStart &&
    isLoopbackComfyUrl(settings.comfy.baseUrl)
  ) {
    const repoRoot = await resolvePipelineRepoRoot();
    await ensureComfyRuntime(repoRoot, settings);
    caps = await inspectComfyCapabilities(settings.comfy.baseUrl);
  }

  cachedComfyCaps = caps;
  if (options.throwIfUnreachable && !caps.reachable) {
    throw new Error(
      caps.error
        ? `ComfyUI 未就绪：${caps.error}`
        : `无法连接 ComfyUI（${normalizedUrl}），请先在「本地引擎」页启动服务或检查端口。`,
    );
  }
  return caps;
}

function createMainWindow(): void {
  const win = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1180,
    minHeight: 740,
    backgroundColor: '#0B0C10',
    show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0B0C10',
      symbolColor: '#D6D9E0',
      height: 40,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow = win;

  let revealed = false;
  let loadRevealTimer: ReturnType<typeof setTimeout> | null = null;
  let fallbackRevealTimer: ReturnType<typeof setTimeout> | null = null;

  const clearRevealTimers = (): void => {
    if (loadRevealTimer) {
      clearTimeout(loadRevealTimer);
      loadRevealTimer = null;
    }
    if (fallbackRevealTimer) {
      clearTimeout(fallbackRevealTimer);
      fallbackRevealTimer = null;
    }
  };

  const revealWindow = (): void => {
    clearRevealTimers();
    if (revealed || win.isDestroyed()) return;
    revealed = true;
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    win.focus();
  };

  win.once('ready-to-show', revealWindow);
  win.webContents.once('did-finish-load', () => {
    if (!revealed && !win.isDestroyed()) {
      loadRevealTimer = setTimeout(revealWindow, 250);
    }
  });
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error('[CineForge] Main window failed to load:', errorCode, errorDescription, validatedURL);
    revealWindow();
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[CineForge] Renderer process gone:', details);
  });
  fallbackRevealTimer = setTimeout(revealWindow, 1500);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    win.loadURL(devUrl);
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  win.on('closed', () => {
    clearRevealTimers();
    if (mainWindow === win) {
      mainWindow = null;
    }
  });
}

function registerMediaProtocol(): void {
  protocol.handle('cineforge', async (request) => {
    try {
      const parsed = new URL(request.url);
      if (parsed.hostname === 'pipeline') {
        const absFile = parsed.searchParams.get('path');
        const allowed =
          absFile &&
          [...pipelineAllowedRoots].some((root) => isWithinRoot(root, absFile)) &&
          ['.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.webm', '.wav', '.mp3', '.m4a', '.srt', '.ass', '.json'].includes(
            path.extname(absFile).toLowerCase(),
          );
        if (!allowed || !absFile) return new Response('Forbidden', { status: 403 });
        return await streamLocalFileResponse(path.resolve(absFile), request);
      }
      if (parsed.hostname !== 'media') {
        return new Response('Not Found', { status: 404 });
      }
      const segments = parsed.pathname
        .split('/')
        .filter(Boolean)
        .map((s) => decodeURIComponent(s));
      if (segments.length < 2) {
        return new Response('Bad Request', { status: 400 });
      }
      const [projectId, ...rest] = segments;
      const absFile = projectStore.resolveProjectAsset(projectId, rest.join('/'));
      return await streamLocalFileResponse(absFile, request);
    } catch {
      return new Response('Media Not Found', { status: 404 });
    }
  });
}

function pipelineFileUrl(absPath: string, version?: string | number): string {
  const base = `cineforge://pipeline?path=${encodeURIComponent(path.resolve(absPath))}`;
  return version === undefined || version === '' ? base : `${base}&v=${encodeURIComponent(String(version))}`;
}

function withPipelineUrls(snapshot: PipelineSnapshot): PipelineSnapshot {
  for (const assets of Object.values(snapshot.groups)) {
    for (const asset of assets) asset.url = pipelineFileUrl(asset.absPath);
  }
  for (const shot of snapshot.shots) {
    if (shot.keyframe) shot.keyframe.url = pipelineFileUrl(shot.keyframe.absPath);
    if (shot.video) shot.video.url = pipelineFileUrl(shot.video.absPath);
  }
  for (const report of snapshot.reports) report.url = pipelineFileUrl(report.absPath);
  return snapshot;
}

function withBibleUrls(plan: BiblePlan): BiblePlan {
  for (const item of plan.items) {
    if (item.exists) {
      const modifiedMs = item.modifiedAt ? Date.parse(item.modifiedAt) : NaN;
      const version = Number.isFinite(modifiedMs) ? modifiedMs : item.sizeBytes;
      item.url = pipelineFileUrl(item.absPath, version);
    }
  }
  return plan;
}

async function resolvePipelineRepoRoot(): Promise<string> {
  const candidates = [
    process.env.CINEFORGE_REPO_ROOT,
    app.getAppPath(),
    'E:\\project\\AI\\cineforge-studio',
  ].filter((item): item is string => Boolean(item));

  for (const candidate of candidates) {
    const scriptExists = await fs
      .access(path.join(candidate, 'scripts', 'h3', 'gen-bible-qwen.mjs'))
      .then(() => true)
      .catch(() => false);
    if (scriptExists) return candidate;

    const manifest = path.join(candidate, 'productions', 'duanjian-h3-ep01', 'production.json');
    const manifestExists = await fs
      .access(manifest)
      .then(() => true)
      .catch(() => false);
    if (manifestExists) return candidate;
  }
  return candidates[0];
}

function getProjectMusicLibraryRoots(
  project: Awaited<ReturnType<ProjectStore['getProject']>>,
  projectDir: string,
): string[] {
  const mediaRoot = project.pipeline?.mediaRoot
    ? path.isAbsolute(project.pipeline.mediaRoot)
      ? project.pipeline.mediaRoot
      : project.pipeline.productionDir
        ? path.resolve(project.pipeline.productionDir, project.pipeline.mediaRoot)
        : undefined
    : undefined;
  return [
    path.join(projectDir, 'h3-media', 'music-library'),
    path.join(projectDir, 'music-library'),
    mediaRoot ? path.join(mediaRoot, 'music-library') : undefined,
    project.pipeline?.productionDir
      ? path.join(project.pipeline.productionDir, 'music-library')
      : undefined,
  ].filter((item): item is string => Boolean(item));
}

function registerIpcHandlers(defaultWorkspace: string): void {
  ipcMain.handle('pipeline:snapshot', async (_event, productionDir?: string) => {
    const repoRoot = await resolvePipelineRepoRoot();
    const snapshot = await inspectPipeline(repoRoot, productionDir);
    for (const root of snapshot.allowedRoots) pipelineAllowedRoots.add(path.resolve(root));
    return withPipelineUrls(snapshot);
  });

  ipcMain.handle('music:scanLibraries', async (_event, projectId: string) => {
    const current = await projectStore.getProject(projectId);
    const projectDir = projectStore.getProjectDir(projectId);
    const mediaRoot = current.pipeline?.mediaRoot
      ? path.isAbsolute(current.pipeline.mediaRoot)
        ? current.pipeline.mediaRoot
        : path.resolve(current.pipeline.productionDir, current.pipeline.mediaRoot)
      : undefined;
    return scanMusicLibraries([
      path.join(projectDir, 'h3-media', 'music-library'),
      path.join(projectDir, 'music-library'),
      mediaRoot ? path.join(mediaRoot, 'music-library') : undefined,
      current.pipeline?.productionDir
        ? path.join(current.pipeline.productionDir, 'music-library')
        : undefined,
    ]);
  });

  ipcMain.handle(
    'music:updateTrackGroups',
    async (
      _event,
      projectId: string,
      libraryId: string,
      trackId: string,
      groupIds: string[],
    ) => {
      const current = await projectStore.getProject(projectId);
      const projectDir = projectStore.getProjectDir(projectId);
      const mediaRoot = current.pipeline?.mediaRoot
        ? path.isAbsolute(current.pipeline.mediaRoot)
          ? current.pipeline.mediaRoot
          : path.resolve(current.pipeline.productionDir, current.pipeline.mediaRoot)
        : undefined;
      const roots = [
        path.join(projectDir, 'h3-media', 'music-library'),
        path.join(projectDir, 'music-library'),
        mediaRoot ? path.join(mediaRoot, 'music-library') : undefined,
        current.pipeline?.productionDir
          ? path.join(current.pipeline.productionDir, 'music-library')
          : undefined,
      ];
      const before = await scanMusicLibraries(roots);
      const library = before.libraries.find((item) => item.id === libraryId);
      if (!library) throw new Error(`未找到音乐库：${libraryId}`);
      await updateMusicTrackGroups(library.manifestPath, trackId, groupIds);
      return scanMusicLibraries(roots);
    },
  );

  ipcMain.handle(
    'music:importTracks',
    async (
      _event,
      projectId: string,
      input: { filePaths: string[]; moodId?: string },
    ) => {
      const current = await projectStore.getProject(projectId);
      const projectDir = projectStore.getProjectDir(projectId);
      const mediaRoot = current.pipeline?.mediaRoot
        ? path.isAbsolute(current.pipeline.mediaRoot)
          ? current.pipeline.mediaRoot
          : path.resolve(current.pipeline.productionDir, current.pipeline.mediaRoot)
        : undefined;
      const roots = [
        path.join(projectDir, 'h3-media', 'music-library'),
        path.join(projectDir, 'music-library'),
        mediaRoot ? path.join(mediaRoot, 'music-library') : undefined,
        current.pipeline?.productionDir
          ? path.join(current.pipeline.productionDir, 'music-library')
          : undefined,
      ];
      const importedCount = await importMusicFiles(
        userMusicLibraryDir(projectDir),
        input.filePaths ?? [],
        input.moodId ?? 'custom',
      );
      if (importedCount === 0) throw new Error('没有可导入的音频文件');
      return scanMusicLibraries(roots);
    },
  );

  ipcMain.handle(
    'music:removeTrack',
    async (
      _event,
      projectId: string,
      libraryId: string,
      trackId: string,
      options?: { deleteFile?: boolean },
    ) => {
      const current = await projectStore.getProject(projectId);
      const projectDir = projectStore.getProjectDir(projectId);
      const roots = getProjectMusicLibraryRoots(current, projectDir);
      const before = await scanMusicLibraries(roots);
      const library = before.libraries.find((item) => item.id === libraryId);
      if (!library) throw new Error(`未找到音乐库：${libraryId}`);

      const writableLibraries = new Set([
        'user-imported-atmosphere',
        'ai-generated-atmosphere',
      ]);
      if (!writableLibraries.has(library.id)) {
        throw new Error('内置音乐包不支持从工作站删除，请在源音乐包目录管理。');
      }

      // 用户导入媒体只移除清单索引；即使调用方误传 deleteFile，也不删除导入文件。
      const deleteFile =
        library.id === 'ai-generated-atmosphere' && options?.deleteFile === true;
      const removal = await removeMusicTrack(library.root, trackId, { deleteFile });
      const scan = await scanMusicLibraries(roots);
      return {
        ...scan,
        removedTrackId: trackId,
        deletedFile: removal.deletedFile,
      };
    },
  );

  ipcMain.handle('music:stableAudioStatus', async () => {
    const [repoRoot, settings] = await Promise.all([resolvePipelineRepoRoot(), settingsStore.load()]);
    return getStableAudioRuntimeStatus(repoRoot, settings);
  });

  ipcMain.handle('music:startStableAudioRuntime', async () => {
    const [repoRoot, settings] = await Promise.all([resolvePipelineRepoRoot(), settingsStore.load()]);
    return ensureComfyRuntime(repoRoot, settings);
  });

  ipcMain.handle(
    'music:generateTrack',
    async (
      _event,
      request: {
        projectId: string;
        segmentId?: string;
        moodId?: string;
        prompt?: string;
        durationSec?: number;
        seed?: number;
        generationKey?: string;
        replaceTrackId?: string;
        ifMissing?: boolean;
        preserveExisting?: boolean;
      },
    ) => {
      if (!request?.projectId) throw new Error('缺少 projectId');
      const [repoRoot, settings] = await Promise.all([resolvePipelineRepoRoot(), settingsStore.load()]);
      const current = await projectStore.getProject(request.projectId);
      const projectDir = projectStore.getProjectDir(request.projectId);
      const roots = getProjectMusicLibraryRoots(current, projectDir);

      const segments = current.editConfig?.musicPlan?.segments ?? [];
      const segment = request.segmentId
        ? segments.find((item) => item.id === request.segmentId)
        : undefined;
      const contextShots = (() => {
        if (!segment?.startShotId || !segment.endShotId) return '';
        const startIndex = current.shots.findIndex((shot) => shot.id === segment.startShotId);
        const endIndex = current.shots.findIndex((shot) => shot.id === segment.endShotId);
        if (startIndex < 0 || endIndex < 0) return '';
        return current.shots
          .slice(Math.min(startIndex, endIndex), Math.max(startIndex, endIndex) + 1)
          .map((shot) => `${shot.id} ${shot.title} ${shot.visualDescriptionZh}`.trim())
          .join('；');
      })();

      return generateProjectMusicTrack({
        repoRoot,
        project: current,
        projectDir,
        libraryRoots: roots,
        baseUrl: settings.comfy.baseUrl,
        checkpointName: settings.comfy.stableAudio?.checkpointName,
        textEncoderName: settings.comfy.stableAudio?.textEncoderName,
        steps: settings.comfy.stableAudio?.steps,
        cfg: settings.comfy.stableAudio?.cfg,
        maxDurationSec: settings.comfy.stableAudio?.maxDurationSec,
        request: {
          ...request,
          moodId: request.moodId ?? segment?.moodId,
          context: contextShots ? `对应分镜：${contextShots.slice(0, 900)}` : undefined,
        },
      });
    },
  );

  ipcMain.handle('music:renderPreviewBed', async (_event, projectId: string) => {
    const current = await projectStore.getProject(projectId);
    const projectDir = projectStore.getProjectDir(projectId);
    if (!current.editConfig?.musicPlan?.enabled) return null;

    const xfadeDur = 0.45;
    const spans: Array<{ shotId: string; startSec: number; durationSec: number }> = [];
    const fingerprintShots: Array<{
      id: string;
      activeTakeId?: string;
      kind?: string;
      mediaPath?: string;
      nativeAudio: boolean;
      h3Music?: boolean;
      shotDurationSec: number;
      effDur: number;
      transitionIn?: string;
    }> = [];
    let cursorSec = 0;

    for (let i = 0; i < current.shots.length; i += 1) {
      const shot = current.shots[i];
      const take = shot.takes.find((item) => item.id === shot.activeTakeId);
      const isVideo = take?.kind === 'video' || Boolean(take?.mediaPath && /\.(mp4|webm|mov|mkv|avi)$/i.test(take.mediaPath));
      const mediaAbs = take?.mediaPath ? projectStore.resolveProjectAsset(projectId, take.mediaPath) : '';
      const sourceDuration = isVideo && mediaAbs
        ? await probeMediaDuration(mediaAbs).catch(() => 0)
        : 0;
      const usesNativeBed = Boolean(
        take && takeUsesNativeAudio(take, current.editConfig, current.pipeline?.kind) && sourceDuration > 0,
      );
      const lines = getShotDialogueLines(shot);
      const lineGapSec = 0.28;
      const speechSpan =
        lines.reduce(
          (sum, line) =>
            sum +
            (line.audioDurationSec && line.audioDurationSec > 0
              ? line.audioDurationSec
              : Math.max(1.8, line.text.length / 4.2)),
          0,
        ) + Math.max(0, lines.length - 1) * lineGapSec;
      const effDur = Number(
        Math.max(
          shot.durationSec,
          usesNativeBed ? sourceDuration : 0,
          !usesNativeBed && lines.length > 0 ? 0.14 + speechSpan + 0.35 : 0,
          1.8,
        ).toFixed(3),
      );
      const transitionOffset =
        i > 0 && TRANSITION_PRESETS[shot.transitionIn]?.xfadeName
          ? Math.min(xfadeDur, Math.min(spans[i - 1]?.durationSec ?? effDur, effDur) * 0.4)
          : 0;
      const startSec = Math.max(0, cursorSec - transitionOffset);
      spans.push({ shotId: shot.id, startSec, durationSec: effDur });
      fingerprintShots.push({
        id: shot.id,
        activeTakeId: shot.activeTakeId,
        kind: take?.kind,
        mediaPath: take?.mediaPath,
        nativeAudio: take?.nativeAudio === true,
        h3Music: take?.h3Generation?.audioFlags?.music,
        shotDurationSec: shot.durationSec,
        effDur,
        transitionIn: shot.transitionIn,
      });
      cursorSec = startSec + effDur;
    }

    const totalDurationSec = Math.max(1, cursorSec);
    const musicLibraryRoots = getProjectMusicLibraryRoots(current, projectDir);
    const musicScan = await scanMusicLibraries(musicLibraryRoots);
    const musicFileSignatures = await Promise.all(
      musicScan.libraries.flatMap((library) =>
        library.tracks.map(async (track) => {
          let size = 0;
          let mtimeMs = 0;
          try {
            const stat = await fs.stat(track.absPath ?? path.join(library.root, track.file));
            size = stat.size;
            mtimeMs = stat.mtimeMs;
          } catch {
            // 缺失文件由音乐床渲染器记录警告；指纹中保留缺失状态。
          }
          return [
            `${library.id}:${track.id}`,
            track.file,
            track.moodGroups,
            track.generation?.updatedAt ?? track.generation?.createdAt,
            size,
            Math.round(mtimeMs),
          ] as const;
        }),
      ),
    );
    const fingerprint = crypto
      .createHash('sha1')
      .update(JSON.stringify({
        version: 3,
        activeEpisodeId: current.activeEpisodeId ?? null,
        plan: current.editConfig.musicPlan,
        bgmVolume: current.editConfig.bgmVolume,
        bgmAutoDucking: current.editConfig.bgmAutoDucking,
        shots: fingerprintShots,
        musicFiles: musicFileSignatures,
      }))
      .digest('hex')
      .slice(0, 16);
    const relativePath = path.join(
      'h3-media',
      'music-library',
      '.preview-beds',
      `episode-music-bed-${fingerprint}.wav`,
    );
    const outputPath = path.join(projectDir, relativePath);
    const metaPath = outputPath.replace(/\.wav$/i, '.json');

    let cues: Array<{
      id: string;
      segmentId: string;
      trackId: string;
      startSec: number;
      endSec: number;
      sourceInSec: number;
      fadeInSec: number;
      fadeOutSec: number;
    }> = [];
    const warnings: string[] = [];

    let cacheHit = false;
    try {
      await fs.access(outputPath);
      const rawMeta = JSON.parse(await fs.readFile(metaPath, 'utf-8')) as {
        cues?: typeof cues;
        warnings?: string[];
      };
      if (Array.isArray(rawMeta.cues) && rawMeta.cues.length > 0) {
        cues = rawMeta.cues;
        if (Array.isArray(rawMeta.warnings)) warnings.push(...rawMeta.warnings);
        cacheHit = true;
      }
    } catch {
      cacheHit = false;
    }

    if (!cacheHit) {
      const result = await renderEpisodeMusicBed({
        project: current,
        projectDir,
        spans,
        totalDurationSec,
        outputPath,
      });
      if (!result || result.cues.length === 0) return null;
      cues = result.cues.map((cue) => ({
        id: cue.id,
        segmentId: cue.segmentId,
        trackId: cue.trackId,
        startSec: cue.startSec,
        endSec: cue.endSec,
        sourceInSec: cue.sourceInSec,
        fadeInSec: cue.fadeInSec,
        fadeOutSec: cue.fadeOutSec,
      }));
      warnings.push(...result.warnings);
      await fs.writeFile(metaPath, JSON.stringify({ cues, warnings }), 'utf-8').catch(() => {});
    }

    return {
      relativePath: relativePath.replace(/\\/g, '/'),
      totalDurationSec,
      spans,
      cues,
      warnings,
    };
  });

  ipcMain.handle('pipeline:syncEditTimeline', async (_event, projectId: string) => {
    const current = await projectStore.getProject(projectId);
    const productionDir = current.pipeline?.productionDir;
    if (!productionDir || current.pipeline?.kind !== 'h3_file_pipeline') {
      return { changed: false, project: current };
    }

    const timelinePaths: string[] = [];
    const configuredMediaRoot = current.pipeline.mediaRoot;
    if (configuredMediaRoot) {
      const resolvedMediaRoot = path.isAbsolute(configuredMediaRoot)
        ? configuredMediaRoot
        : path.resolve(productionDir, configuredMediaRoot);
      timelinePaths.push(path.join(resolvedMediaRoot, 'edit-timeline.json'));
    }
    timelinePaths.push(path.join(productionDir, 'edit-timeline.json'));

    let timeline: H3EditTimeline | null = null;
    for (const timelinePath of timelinePaths) {
      try {
        timeline = JSON.parse(await fs.readFile(timelinePath, 'utf8')) as H3EditTimeline;
        break;
      } catch {
        // Try the next conventional media location.
      }
    }

    if (!timeline) {
      try {
        const production = JSON.parse(
          await fs.readFile(path.join(productionDir, 'production.json'), 'utf8'),
        ) as { project?: { mediaRoot?: string } };
        const mediaRoot = production.project?.mediaRoot;
        if (mediaRoot) {
          const resolved = mediaRoot.replace(/\//g, path.sep);
          const absMediaRoot = path.isAbsolute(resolved)
            ? resolved
            : path.resolve(productionDir, resolved);
          timeline = JSON.parse(
            await fs.readFile(path.join(absMediaRoot, 'edit-timeline.json'), 'utf8'),
          ) as H3EditTimeline;
        }
      } catch {
        timeline = null;
      }
    }

    const result = applyEditTimelineToProject(current, timeline);
    if (!result.changed) return { changed: false, project: current };
    const saved = await projectStore.saveProject(result.project);
    return { changed: true, project: saved, updatedShotIds: result.updatedShotIds };
  });

  ipcMain.handle('bible:plan', async (_event, productionDir: string) => {
    if (!productionDir) throw new Error('缺少 H3 制作目录');
    const repoRoot = await resolvePipelineRepoRoot();
    const plan = await loadBiblePlan(productionDir, resolveBibleScript(repoRoot));
    pipelineAllowedRoots.add(path.resolve(plan.productionDir));
    pipelineAllowedRoots.add(path.resolve(plan.mediaRoot));
    return withBibleUrls(plan);
  });

  ipcMain.handle('bible:generate', async (_event, input: GenerateBibleInput) => {
    if (!input?.productionDir) throw new Error('缺少 H3 制作目录');
    const repoRoot = await resolvePipelineRepoRoot();
    const scriptPath = resolveBibleScript(repoRoot);
    const settings = await settingsStore.load();
    const { taskId, controller } = registerTask('bible', '正在生成本地 Qwen 美术设定…');
    const interruptComfy = () => {
      const baseUrl = (settings.comfy?.baseUrl || 'http://127.0.0.1:8188').replace(/\/$/, '');
      void fetch(`${baseUrl}/interrupt`, { method: 'POST' }).catch(() => undefined);
      void fetch(`${baseUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear: true }),
      }).catch(() => undefined);
    };
    controller.signal.addEventListener('abort', interruptComfy, { once: true });
    try {
      const project = input.projectId ? await projectStore.getProject(input.projectId) : null;
      const useReferenceImage =
        Boolean(input.syncReferencePortrait) || Boolean(input.generatePortraitFromReference);
      let referenceImageAbsPath: string | undefined;
      if (useReferenceImage && input.characterId && project) {
        const character = project.characters.find((item) => item.id === input.characterId);
        if (!character?.referenceImagePath) {
          throw new Error('请先导入或生成一张定妆照，再同步标准肖像或补全全套设定。');
        }
        referenceImageAbsPath = path.isAbsolute(character.referenceImagePath)
          ? character.referenceImagePath
          : projectStore.resolveProjectAsset(project.id, character.referenceImagePath);
        const referenceStat = await fs.stat(referenceImageAbsPath).catch(() => null);
        if (!referenceStat?.isFile()) {
          throw new Error(`当前定妆照文件不存在：${character.referenceImagePath}`);
        }
      }
      const prepared = await prepareBibleGeneration({
        productionDir: input.productionDir,
        project,
        characterId: input.characterId,
        locationId: input.locationId,
        ownerId: input.ownerId,
        syncReferencePortrait: input.syncReferencePortrait,
        referenceImageAbsPath,
      });
      if (input.generatePortraitFromReference && !prepared.portraitItemId) {
        throw new Error('当前角色缺少标准肖像槽位，无法同步。');
      }
      const result = await runBibleGeneration({
        ...input,
        ownerId: prepared.ownerId ?? input.ownerId,
        onlyId: input.generatePortraitFromReference
          ? prepared.portraitItemId
          : input.onlyId,
        target: input.generatePortraitFromReference ? 'portraits' : input.target,
        force: input.generatePortraitFromReference ? true : input.force,
        referenceImagePath: input.generatePortraitFromReference
          ? referenceImageAbsPath
          : undefined,
        styleContext: prepared.styleContext,
        scriptPath,
        signal: controller.signal,
        onProgress: (message, progress) =>
          emitProgress({ taskId, category: 'bible', message, progress: progress ?? 50 }),
      });
      const plan = await loadBiblePlan(input.productionDir, scriptPath);
      pipelineAllowedRoots.add(path.resolve(plan.productionDir));
      pipelineAllowedRoots.add(path.resolve(plan.mediaRoot));
      finishTask(taskId, 'bible', 'Qwen 美术设定生成完成');
      return { ok: true, ...result, plan: withBibleUrls(plan) };
    } catch (error) {
      controller.signal.removeEventListener('abort', interruptComfy);
      if (controller.signal.aborted) {
        const plan = await loadBiblePlan(input.productionDir, scriptPath)
          .then(withBibleUrls)
          .catch(() => null);
        finishTask(taskId, 'bible', 'Qwen 美术设定已取消');
        return {
          ok: false,
          cancelled: true,
          code: 130,
          productionDir: input.productionDir,
          tail: '',
          ...(plan ? { plan } : {}),
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      finishTask(taskId, 'bible', 'Qwen 美术设定生成失败', message);
      throw error;
    } finally {
      controller.signal.removeEventListener('abort', interruptComfy);
    }
  });

  ipcMain.handle('bible:removeOwner', async (_event, input: RemoveBibleOwnerInput) => {
    if (!input?.productionDir || !input.category || !input.ownerId) {
      throw new Error('缺少要清理的美术分组参数');
    }
    const result = await removeBibleOwner(input);
    pipelineAllowedRoots.add(path.resolve(result.plan.productionDir));
    pipelineAllowedRoots.add(path.resolve(result.plan.mediaRoot));
    return { ...result, plan: withBibleUrls(result.plan) };
  });

  ipcMain.handle(
    'bible:syncProject',
    async (_event, projectId: string, productionDir: string) => {
      if (!projectId || !productionDir) throw new Error('缺少工程或制作目录');
      const [project, plan] = await Promise.all([
        projectStore.getProject(projectId),
        loadBiblePlan(productionDir),
      ]);
      await projectStore.linkPipelineMedia(projectId, plan.mediaRoot);
      const synced = applyBiblePlanToProject(project, plan.items);
      return projectStore.saveProject(synced);
    },
  );

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    defaultWorkspace,
  }));

  ipcMain.handle('settings:get', () => settingsStore.load());
  ipcMain.handle('settings:save', async (_ev, next: EngineSettings) => {
    const saved = await settingsStore.save(next);
    projectStore.setWorkspaceDir(saved.workspaceDir || defaultWorkspace);
    cachedComfyCaps = null;
    return saved;
  });

  ipcMain.handle('dialog:pickFile', async (_ev, options: { title: string; filters?: Electron.FileFilter[] }) => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: options.title,
      properties: ['openFile'],
      filters: options.filters,
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });

  ipcMain.handle('dialog:pickFiles', async (_ev, options: { title: string; filters?: Electron.FileFilter[] }) => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: options.title,
      properties: ['openFile', 'multiSelections'],
      filters: options.filters,
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:pickDir', async (_ev, title: string) => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title,
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });

  ipcMain.handle('media:scanNativeFolder', async (_ev, rootDir: string) => {
    const root = path.resolve(rootDir);
    const files: Array<{ absPath: string; sizeBytes: number; mtimeMs: number }> = [];
    const videoExt = /\.(mp4|mov|webm|mkv)$/i;

    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > 6) return;
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!['_work', 'node_modules', '.git'].includes(entry.name)) {
            await walk(fullPath, depth + 1);
          }
        } else if (entry.isFile() && videoExt.test(entry.name)) {
          const stat = await fs.stat(fullPath);
          files.push({ absPath: fullPath, sizeBytes: stat.size, mtimeMs: stat.mtimeMs });
        }
      }
    }

    await walk(root, 0);
    const selected = chooseNativeVideoCandidates(files);
    return {
      dir: root,
      videoCount: files.length,
      candidates: selected.candidates.map((candidate) => ({
        ...candidate,
        label: path.relative(root, candidate.absPath),
      })),
      unmatchedFiles: selected.unmatchedFiles.map((file) => path.relative(root, file)),
    };
  });

  ipcMain.handle('shell:openPath', async (_ev, target: string, projectId?: string) => {
    const resolved = path.normalize(
      projectId ? projectStore.resolveProjectAsset(projectId, target) : target,
    );
    const stat = await fs.stat(resolved).catch(() => null);
    if (stat?.isFile()) {
      const realFile = await fs.realpath(resolved).catch(() => resolved);
      shell.showItemInFolder(path.normalize(realFile));
    } else if (stat?.isDirectory()) {
      await shell.openPath(resolved);
    } else if (/\.[a-z0-9]{1,8}$/i.test(path.basename(resolved))) {
      const parentDir = path.dirname(resolved);
      await fs.mkdir(parentDir, { recursive: true });
      await shell.openPath(parentDir);
    } else {
      await fs.mkdir(resolved, { recursive: true });
      await shell.openPath(resolved);
    }
  });

  // Project CRUD
  ipcMain.handle('projects:list', () => projectStore.listProjects());
  ipcMain.handle('projects:create', (_ev, input: CreateProjectInput) => projectStore.createProject(input));
  ipcMain.handle('projects:get', (_ev, projectId: string) => projectStore.getProject(projectId));
  ipcMain.handle('projects:save', (_ev, project: DramaProject) => projectStore.saveProject(project));
  ipcMain.handle('projects:selectEpisode', (_ev, projectId: string, seasonId: string, episodeId: string) =>
    projectStore.selectEpisode(projectId, seasonId, episodeId),
  );
  ipcMain.handle('projects:mergeLegacySeries', (_ev, primaryProjectId: string) =>
    projectStore.mergeLegacySeriesProjects(primaryProjectId),
  );
  ipcMain.handle('projects:duplicate', (_ev, projectId: string) => projectStore.duplicateProject(projectId));
  ipcMain.handle('projects:delete', (_ev, projectId: string) => projectStore.deleteProject(projectId));
  ipcMain.handle('projects:openDirectory', async (_ev, projectId: string) => {
    const dir = await projectStore.getOpenDirectory(projectId);
    await shell.openPath(dir);
    return dir;
  });
  ipcMain.handle('projects:importPipeline', async (_ev, productionDir?: string) => {
    const target =
      productionDir ||
      path.join(await resolvePipelineRepoRoot(), 'productions', 'duanjian-h3-ep01');
    return projectStore.importPipelineProject(target);
  });
  ipcMain.handle(
    'projects:importAsset',
    (
      _ev,
      projectId: string,
      targetDir: 'characters' | 'locations' | 'shots' | 'audio' | 'h3-media',
      src: string,
      prefix?: string,
    ) => projectStore.importFileToProject(projectId, targetDir, src, prefix),
  );

  // Engines & Hardware
  ipcMain.handle('engines:gpuStatus', () => vramCoordinator.getGpuStatus());
  ipcMain.handle('engines:ffmpegStatus', () => checkFfmpegCapabilities());
  ipcMain.handle('engines:windowsVoices', () => listWindowsVoices());
  ipcMain.handle('engines:startLlama', async () => {
    const settings = await settingsStore.load();
    return vramCoordinator.startLlamaServer(settings);
  });
  ipcMain.handle('engines:stopLlama', () => vramCoordinator.stopLlamaServer());
  ipcMain.handle('engines:testLlm', async () => {
    const settings = await settingsStore.load();
    return testLlmConnection(settings, vramCoordinator);
  });
  ipcMain.handle('engines:inspectComfy', async () => {
    const settings = await settingsStore.load();
    const caps = await inspectComfyCapabilities(settings.comfy.baseUrl);
    cachedComfyCaps = caps;
    return caps;
  });
  ipcMain.handle('engines:getH3RuntimeStatus', async () => {
    const [repoRoot, settings] = await Promise.all([
      resolvePipelineRepoRoot(),
      settingsStore.load(),
    ]);
    return getH3RuntimeInstallStatus(repoRoot, settings);
  });
  ipcMain.handle(
    'engines:installH3Runtime',
    async (_ev, options: H3RuntimeInstallOptions = {}) => {
      const { taskId, controller } = registerTask(
        'comfy',
        '正在初始化 MiniMax H3 + Qwen-Image 2.1 一键环境部署...',
      );
      try {
        const [repoRoot, settings] = await Promise.all([
          resolvePipelineRepoRoot(),
          settingsStore.load(),
        ]);
        const result = await installH3Runtime({
          repoRoot,
          settings,
          options,
          signal: controller.signal,
          onProgress: (progress, message) => {
            emitProgress({ taskId, category: 'comfy', message, progress });
          },
        });
        if (result.status.comfyFrameworkReady) {
          await settingsStore.save({
            ...settings,
            comfy: {
              ...settings.comfy,
              enabled: true,
              imageProfile: 'qwen_image21',
              videoProfile: 'minimax_h3',
              rootPath: result.status.comfyRootPath,
            },
          });
        }
        finishTask(
          taskId,
          'comfy',
          result.status.allRequiredReady
            ? 'MiniMax H3 + Qwen-Image 2.1 运行环境部署完成！'
            : '部署已结束，请查看仍待补齐的模型状态',
        );
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        finishTask(taskId, 'comfy', '部署未完成', msg);
        throw err;
      }
    },
  );
  ipcMain.handle('engines:startComfy', async () => {
    const [repoRoot, settings] = await Promise.all([
      resolvePipelineRepoRoot(),
      settingsStore.load(),
    ]);
    const st = await ensureComfyRuntime(repoRoot, settings);
    cachedComfyCaps = await inspectComfyCapabilities(settings.comfy.baseUrl);
    return st;
  });
  ipcMain.handle('engines:testSdLocal', async () => {
    const settings = await settingsStore.load();
    const tmpPng = path.join(app.getPath('temp'), `cineforge_sd_test_${Date.now()}.png`);
    const started = Date.now();
    try {
      await generateImageWithSdCli(settings, vramCoordinator, {
        prompt:
          'Chinese cinema casting portrait photo of a handsome 28-year-old Chinese man, authentic Chinese facial features, neat black hair, dark eyes, tailored charcoal wool trench coat, warm golden rim light, shallow depth of field, 35mm film grain',
        width: 512,
        height: 640,
        seed: 42,
        outputPngPath: tmpPng,
      });
      const bytes = await fs.readFile(tmpPng);
      return {
        imageDataUrl: `data:image/png;base64,${bytes.toString('base64')}`,
        durationMs: Date.now() - started,
      };
    } finally {
      await fs.rm(tmpPng, { force: true }).catch(() => {});
    }
  });
  ipcMain.handle(
    'engines:testTts',
    async (
      _ev,
      text: string,
      voiceSettings?: Partial<CharacterAsset['voice']> & {
        gender?: CharacterAsset['gender'];
        ageGroup?: CharacterAsset['ageGroup'];
      },
      projectId?: string,
    ) => {
      const settings = await settingsStore.load();
      const tmpWav = path.join(app.getPath('temp'), `cineforge_tts_preview_${Date.now()}.wav`);
      const refAudioAbsPath =
        projectId && voiceSettings?.refAudioPath
          ? projectStore.resolveProjectAsset(projectId, voiceSettings.refAudioPath)
          : undefined;
      try {
        const res = await synthesizeSpeech(
          settings,
          {
            text: text || '你好，欢迎使用影铸工坊，本地标准普通话配音引擎测试成功！',
            speakerId: voiceSettings?.speakerId,
            gender: voiceSettings?.gender,
            ageGroup: voiceSettings?.ageGroup,
            rate: voiceSettings?.rate,
            emotion: (voiceSettings?.defaultEmotion as CharacterAsset['voice']['defaultEmotion']) ?? 'neutral',
            refAudioAbsPath,
          },
          tmpWav,
          vramCoordinator,
        );
        const bytes = await fs.readFile(tmpWav);
        return {
          audioDataUrl: `data:audio/wav;base64,${bytes.toString('base64')}`,
          durationSec: res.durationSec,
        };
      } finally {
        await fs.rm(tmpWav, { force: true }).catch(() => {});
      }
    },
  );

  // Workflow: LLM Blueprint & Shots
  ipcMain.handle('workflow:generateBlueprint', async (_ev, input: GenerateBlueprintInput) => {
    const settings = await settingsStore.load();
    const project = await projectStore.getProject(input.projectId);
    const { taskId, controller } = registerTask('llm', 'AI 导演正在构思商业剧本与角色视觉圣经...');
    try {
      const result = await generateBlueprintAndBible(
        settings,
        project,
        input,
        vramCoordinator,
        controller.signal,
      );
      const synced = applyActiveEpisodeContent(pruneDanglingAssetRefs(result.project), {
        scriptSummary: result.project.scriptSummary,
        shots: result.project.shots,
      });
      const saved = await projectStore.saveProject(synced);
      finishTask(taskId, 'llm', '剧本与视觉圣经生成完毕');
      return { project: saved, modeUsed: result.modeUsed, warning: result.warning };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成剧本失败';
      finishTask(taskId, 'llm', msg, msg);
      throw err;
    }
  });

  ipcMain.handle('workflow:generateStoryboard', async (_ev, projectId: string) => {
    const settings = await settingsStore.load();
    const project = await projectStore.getProject(projectId);
    const { taskId, controller } = registerTask('llm', '正在依据锁定视觉圣经拆解分镜...');
    try {
      const res = await generateStoryboardFromLockedBible(
        settings,
        project,
        vramCoordinator,
        controller.signal,
      );
      const synced = applyActiveEpisodeContent(res.project, {
        shots: res.project.shots,
      });
      const saved = await projectStore.saveProject(synced);
      finishTask(taskId, 'llm', '全套结构化分镜已更新');
      return { project: saved, modeUsed: res.modeUsed, warning: res.warning };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成分镜失败';
      finishTask(taskId, 'llm', msg, msg);
      throw err;
    }
  });

  ipcMain.handle(
    'workflow:refineShot',
    async (_ev, projectId: string, shotId: string, instruction: string) => {
      const settings = await settingsStore.load();
      const project = await projectStore.getProject(projectId);
      const { taskId, controller } = registerTask('llm', '导演正在微调单镜设计...');
      try {
        const res = await refineSingleShotWithDirector(
          settings,
          project,
          shotId,
          instruction,
          vramCoordinator,
          controller.signal,
        );
        const synced = applyActiveEpisodeContent(res.project, {
        shots: res.project.shots,
      });
      const saved = await projectStore.saveProject(synced);
        finishTask(taskId, 'llm', '单镜调整完成');
        return { project: saved, modeUsed: res.modeUsed };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '单镜微调失败';
        finishTask(taskId, 'llm', msg, msg);
        throw err;
      }
    },
  );

  function resolveImageEngine(
    requested: 'auto' | 'sd_local' | 'comfy' | 'animatic',
    settings: EngineSettings,
  ): 'sd_local' | 'comfy' | 'animatic' {
    if (requested !== 'auto') return requested;
    if (settings.sdLocal.enabled) return 'sd_local';
    if (settings.comfy.enabled) return 'comfy';
    return 'animatic';
  }

  async function generateCharSheetInternal(
    project: DramaProject,
    characterId: string,
    engine: 'auto' | 'sd_local' | 'comfy' | 'animatic',
    settings: EngineSettings,
    taskId: string,
    signal: AbortSignal,
  ): Promise<DramaProject> {
    const char = project.characters.find((c) => c.id === characterId);
    if (!char) throw new Error('找不到角色');

    const resolved = resolveImageEngine(engine, settings);
    const outDir = projectStore.resolveProjectAsset(project.id, 'assets/characters');
    const baseName = `${char.id}_${Date.now().toString(36)}`;
    const nextSeed =
      char.referenceImagePath || !char.locked
        ? 100000 + Math.floor(Math.random() * 890000)
        : char.seed;
    let absOut: string;

    if (resolved === 'sd_local') {
      const compiled = compileCharacterSheetPrompt(project, char);
      const dims = getSdLocalDimensions(project.aspectRatio, true);
      absOut = await generateImageWithSdCli(
        settings,
        vramCoordinator,
        {
          prompt: compiled.positive,
          negativePrompt: compiled.negative,
          width: dims.width,
          height: dims.height,
          seed: nextSeed,
          outputPngPath: path.join(outDir, `${baseName}.png`),
        },
        (pct, msg) => emitProgress({ taskId, category: 'comfy', progress: pct, message: `[定妆 ${char.name}] ${msg}` }),
        signal,
      );
    } else if (resolved === 'comfy') {
      await vramCoordinator.acquireForComfy(settings);
      const caps = await ensureComfyCaps(settings);
      const compiled = compileCharacterSheetPrompt(project, char);
      const wf = buildT2IWorkflow({
        prompt: compiled.positive,
        negativePrompt: compiled.negative,
        width: compiled.aspectDimensions.width,
        height: compiled.aspectDimensions.height,
        seed: nextSeed,
        filenamePrefix: `cf_${char.id}`,
        comfySettings: settings.comfy,
        capabilities: caps,
      });
      const res = await executeComfyWorkflow(
        settings.comfy.baseUrl,
        wf,
        outDir,
        baseName,
        (pct, msg) => emitProgress({ taskId, category: 'comfy', progress: pct, message: msg }),
        signal,
      );
      absOut = res.absPath;
    } else {
      absOut = await renderAnimaticCardPng(
        buildCharacterAnimaticInput(project, char),
        path.join(outDir, `${baseName}.png`),
      );
    }

    const relPath = path
      .relative(projectStore.getProjectDir(project.id), absOut)
      .replace(/\\/g, '/');
    const nextProject: DramaProject = {
      ...project,
      characters: project.characters.map((c) =>
        c.id === characterId ? { ...c, referenceImagePath: relPath, seed: nextSeed, locked: true } : c,
      ),
    };
    return projectStore.saveProject(nextProject);
  }

  async function generateLocSheetInternal(
    project: DramaProject,
    locationId: string,
    engine: 'auto' | 'sd_local' | 'comfy' | 'animatic',
    settings: EngineSettings,
    taskId: string,
    signal: AbortSignal,
  ): Promise<DramaProject> {
    const loc = project.locations.find((l) => l.id === locationId);
    if (!loc) throw new Error('找不到场景');

    const resolved = resolveImageEngine(engine, settings);
    const outDir = projectStore.resolveProjectAsset(project.id, 'assets/locations');
    const baseName = `${loc.id}_${Date.now().toString(36)}`;
    let absOut: string;

    if (resolved === 'sd_local') {
      const compiled = compileLocationPrompt(project, loc);
      const dims = getSdLocalDimensions(project.aspectRatio, false);
      absOut = await generateImageWithSdCli(
        settings,
        vramCoordinator,
        {
          prompt: compiled.positive,
          negativePrompt: compiled.negative,
          width: dims.width,
          height: dims.height,
          seed: 100000 + Math.floor(Math.random() * 890000),
          outputPngPath: path.join(outDir, `${baseName}.png`),
        },
        (pct, msg) => emitProgress({ taskId, category: 'comfy', progress: pct, message: `[场景 ${loc.name}] ${msg}` }),
        signal,
      );
    } else if (resolved === 'comfy') {
      await vramCoordinator.acquireForComfy(settings);
      const caps = await ensureComfyCaps(settings);
      const compiled = compileLocationPrompt(project, loc);
      const wf = buildT2IWorkflow({
        prompt: compiled.positive,
        negativePrompt: compiled.negative,
        width: compiled.aspectDimensions.width,
        height: compiled.aspectDimensions.height,
        seed: Math.floor(Math.random() * 900000) + 10000,
        filenamePrefix: `cf_${loc.id}`,
        comfySettings: settings.comfy,
        capabilities: caps,
      });
      const res = await executeComfyWorkflow(
        settings.comfy.baseUrl,
        wf,
        outDir,
        baseName,
        (pct, msg) => emitProgress({ taskId, category: 'comfy', progress: pct, message: msg }),
        signal,
      );
      absOut = res.absPath;
    } else {
      absOut = await renderAnimaticCardPng(
        buildLocationAnimaticInput(project, loc),
        path.join(outDir, `${baseName}.png`),
      );
    }

    const relPath = path
      .relative(projectStore.getProjectDir(project.id), absOut)
      .replace(/\\/g, '/');
    const nextProject: DramaProject = {
      ...project,
      locations: project.locations.map((l) =>
        l.id === locationId ? { ...l, referenceImagePath: relPath, locked: true } : l,
      ),
    };
    return projectStore.saveProject(nextProject);
  }

  // Workflow: Character & Location Reference Sheets
  ipcMain.handle(
    'workflow:generateCharSheet',
    async (
      _ev,
      projectId: string,
      characterId: string,
      engine: 'auto' | 'sd_local' | 'comfy' | 'animatic',
    ) => {
      const settings = await settingsStore.load();
      const project = await projectStore.getProject(projectId);
      const char = project.characters.find((c) => c.id === characterId);
      if (!char) throw new Error('找不到角色');
      const resolved = resolveImageEngine(engine, settings);
      const { taskId, controller } = registerTask(
        'comfy',
        resolved === 'animatic'
          ? `生成角色设定概念卡：${char.name}`
          : `AI 正在生成角色定妆照：${char.name}`,
      );
      try {
        const saved = await generateCharSheetInternal(
          project,
          characterId,
          engine,
          settings,
          taskId,
          controller.signal,
        );
        finishTask(taskId, 'comfy', `角色定妆照已生成：${char.name}`);
        return saved;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '生成定妆照失败';
        finishTask(taskId, 'comfy', msg, msg);
        throw err;
      }
    },
  );

  ipcMain.handle(
    'workflow:generateLocSheet',
    async (
      _ev,
      projectId: string,
      locationId: string,
      engine: 'auto' | 'sd_local' | 'comfy' | 'animatic',
    ) => {
      const settings = await settingsStore.load();
      const project = await projectStore.getProject(projectId);
      const loc = project.locations.find((l) => l.id === locationId);
      if (!loc) throw new Error('找不到场景');
      const resolved = resolveImageEngine(engine, settings);
      const { taskId, controller } = registerTask(
        'comfy',
        resolved === 'animatic'
          ? `生成场景概念图：${loc.name}`
          : `AI 正在生成场景照：${loc.name}`,
      );
      try {
        const saved = await generateLocSheetInternal(
          project,
          locationId,
          engine,
          settings,
          taskId,
          controller.signal,
        );
        finishTask(taskId, 'comfy', `场景照已生成：${loc.name}`);
        return saved;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '生成场景照失败';
        finishTask(taskId, 'comfy', msg, msg);
        throw err;
      }
    },
  );

  ipcMain.handle('workflow:generateAllBibleAssets', async (_ev, projectId: string) => {
    const settings = await settingsStore.load();
    let project = await projectStore.getProject(projectId);
    const total = project.characters.length + project.locations.length;
    const { taskId, controller } = registerTask('comfy', '正在批量生成全剧角色定妆照与场景照...');
    let completed = 0;
    let failed = 0;

    try {
      let step = 0;
      for (const ch of project.characters) {
        if (controller.signal.aborted) break;
        emitProgress({
          taskId,
          category: 'comfy',
          progress: Math.round((step / Math.max(1, total)) * 100),
          message: `生成角色定妆照 (${step + 1}/${total})：${ch.name}`,
        });
        try {
          project = await generateCharSheetInternal(
            project,
            ch.id,
            'auto',
            settings,
            taskId,
            controller.signal,
          );
          completed++;
        } catch {
          failed++;
        }
        step++;
      }

      for (const loc of project.locations) {
        if (controller.signal.aborted) break;
        emitProgress({
          taskId,
          category: 'comfy',
          progress: Math.round((step / Math.max(1, total)) * 100),
          message: `生成场景照 (${step + 1}/${total})：${loc.name}`,
        });
        try {
          project = await generateLocSheetInternal(
            project,
            loc.id,
            'auto',
            settings,
            taskId,
            controller.signal,
          );
          completed++;
        } catch {
          failed++;
        }
        step++;
      }

      finishTask(taskId, 'comfy', `视觉圣经资产生成完毕：成功 ${completed} 项`);
      return { project, completed, failed };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '批量生成资产失败';
      finishTask(taskId, 'comfy', msg, msg);
      throw err;
    }
  });

  async function renderOneShotInternal(
    project: DramaProject,
    shotId: string,
    mode: 'animatic' | 'keyframe' | 'video' | 'auto',
    settings: EngineSettings,
    taskId: string,
    signal: AbortSignal,
  ): Promise<DramaProject> {
    const shotIdx = project.shots.findIndex((s) => s.id === shotId);
    const shot = shotIdx >= 0 ? project.shots[shotIdx] : undefined;
    if (!shot) throw new Error('找不到目标分镜');
    const prevShot = shotIdx > 0 ? project.shots[shotIdx - 1] : undefined;

    const resolvedMode: 'animatic' | 'keyframe' | 'video' =
      mode === 'auto'
        ? settings.sdLocal.enabled || settings.comfy.enabled
          ? 'keyframe'
          : 'animatic'
        : mode;

    let outDir = projectStore.resolveProjectAsset(project.id, 'shots');
    let baseName = `${shot.id}_${resolvedMode}_${Date.now().toString(36)}`;
    const compiled = compileShotPrompt(project, shot, prevShot);
    const leadChar = project.characters.find((c) => shot.characterIds.includes(c.id));
    const seed = (leadChar?.seed ?? 100000) + shot.index * 37 + shot.takes.length * 7919;

    let absOut: string;
    let kind: ShotTake['kind'] = 'animatic';
    let engineUsed = 'animatic';
    let takeAudioSynced = false;
    let takeAudioLeadInSec: number | undefined;
    let takeNativeAudio = false;
    let takeGenerationProfile: ShotTake['generationProfile'];
    let takeUsage: ShotTake['usage'];
    let takeH3Generation: ShotTake['h3Generation'];
    let promptSnapshot = compiled.positive;

    if (resolvedMode === 'animatic') {
      absOut = await renderAnimaticCardPng(
        buildShotAnimaticInput(project, shot),
        path.join(outDir, `${baseName}.png`),
      );
    } else if (resolvedMode === 'keyframe') {
      const isH3BiblePipeline = project.pipeline?.kind === 'h3_file_pipeline';
      let qwenBibleCaps: ComfyCapabilities | null = null;
      if (isH3BiblePipeline && settings.comfy.enabled) {
        await vramCoordinator.acquireForComfy(settings);
        qwenBibleCaps = await ensureComfyCaps(settings, {
          autoStart: true,
          throwIfUnreachable: true,
        }).catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          emitProgress({
            taskId,
            category: 'comfy',
            progress: 8,
            message: `Qwen 圣经关键帧链路不可用，回退本地 FLUX：${message}`,
          });
          return null;
        });
      }
      const useQwenBibleKeyframe = Boolean(qwenBibleCaps?.qwenImageModels?.ready);

      if (useQwenBibleKeyframe && qwenBibleCaps) {
        const speakingIds = new Set(
          getShotDialogueLines(shot)
            .map((line) => line.speakerId)
            .filter((id) => id && id !== 'narrator'),
        );
        const prioritizedCharIds = [
          ...shot.characterIds.filter((id) => speakingIds.has(id)),
          ...shot.characterIds.filter((id) => !speakingIds.has(id)),
        ];
        const bibleRoots = [project.pipeline?.mediaRoot, project.pipeline?.productionDir]
          .filter((root): root is string => Boolean(root))
          .map((root) => path.join(path.resolve(root), 'bible-local'));

        const findExistingFile = async (candidates: string[]) => {
          for (const candidate of candidates) {
            try {
              const stat = await fs.stat(candidate);
              if (stat.isFile() && stat.size > 30_000) return candidate;
            } catch {
              // Try next bible location.
            }
          }
          return undefined;
        };

        type BibleReferenceInput = { absPath: string; guide: string };
        const plannedReferences: BibleReferenceInput[] = [];
        const includeCostumeRef = prioritizedCharIds.length <= 2;

        for (const cid of prioritizedCharIds.slice(0, 4)) {
          const character = project.characters.find((item) => item.id === cid);
          if (!character) continue;
          const candidates = bibleRoots.map((root) =>
            path.join(root, 'characters', `${cid}-portrait.png`),
          );
          if (character.referenceImagePath) {
            candidates.push(projectStore.resolveProjectAsset(project.id, character.referenceImagePath));
          }
          const absPath = await findExistingFile(candidates);
          if (absPath && plannedReferences.length < 5) {
            plannedReferences.push({
              absPath,
              guide: `是角色「${character.name}」的标准圣经肖像，也是五官比例、年龄感、发型、妆造、服装层级、材质与配色的最高优先级身份参考；只提取人物身份与服装，不复制肖像摆拍动作、纯色背景或半身裁切。`,
            });
          }
          if (includeCostumeRef && plannedReferences.length < 4) {
            const bibleCostumePaths = (character.bibleAssets ?? [])
              .filter(
                (asset) =>
                  Boolean(asset?.path) &&
                  (asset.kind === 'costume_detail' || asset.kind === 'turnaround'),
              )
              .map((asset) => projectStore.resolveProjectAsset(project.id, asset.path));
            const costumeCandidates = [
              ...bibleCostumePaths,
              ...bibleRoots.flatMap((root) => [
                path.join(root, 'characters', `${cid}-costume.png`),
                path.join(root, 'characters', `${cid}-turnaround.png`),
              ]),
            ];
            const costumeAbs = await findExistingFile(costumeCandidates);
            if (costumeAbs && costumeAbs !== absPath) {
              plannedReferences.push({
                absPath: costumeAbs,
                guide: `是角色「${character.name}」的全身服装与配饰设定参考；严格锁定该角色的衣袍版型、颜色纹样、鞋履与兵器道具，绝不与其他角色服装串色或混穿。`,
              });
            }
          }
        }

        const boundLocation = project.locations.find((item) => item.id === shot.locationId);
        if (plannedReferences.length < 5 && (shot.locationPlatePath || boundLocation)) {
          const locationCandidates: string[] = [];
          if (shot.locationPlatePath) {
            locationCandidates.push(
              projectStore.resolveProjectAsset(project.id, shot.locationPlatePath),
            );
          }
          if (boundLocation?.referenceImagePath) {
            locationCandidates.push(
              projectStore.resolveProjectAsset(project.id, boundLocation.referenceImagePath),
            );
          }
          if (boundLocation) {
            for (const root of bibleRoots) {
              locationCandidates.push(
                path.join(root, 'scenes', `${safeBibleOwnerId(boundLocation.id)}-state.png`),
              );
            }
          }
          const locationPath = await findExistingFile(locationCandidates);
          if (locationPath) {
            const locLabel = boundLocation?.name ?? shot.title;
            plannedReferences.push({
              absPath: locationPath,
              guide: `是场景「${locLabel}」当前机位朝向的圣经三维实景参考，只提取真实地面空间几何、建筑透视、材质、主光线方向与冷暖色温；不复制设定页排版、标签或多格边框，严禁将背景贴成平面纸片或迷你石墩。`,
            });
          }
        }

        if (shot.anchorPrevVisualForKeyframe && plannedReferences.length < 5) {
          const shotIdx = project.shots.findIndex((item) => item.id === shot.id);
          const prevShot = shotIdx > 0 ? project.shots[shotIdx - 1] : undefined;
          if (prevShot) {
            let prevVisualAbs: string | undefined;
            const prevActiveVideo =
              prevShot.takes.find((t) => t.id === prevShot.activeTakeId && t.kind === 'video') ??
              [...prevShot.takes].reverse().find((t) => t.kind === 'video');
            if (prevActiveVideo?.mediaPath) {
              const prevVideoAbs = projectStore.resolveProjectAsset(
                project.id,
                prevActiveVideo.mediaPath,
              );
              const extractedLast = path.join(outDir, `${baseName}.prev-anchor.png`);
              try {
                await extractLastFrame(prevVideoAbs, extractedLast);
                prevVisualAbs = extractedLast;
              } catch {
                prevVisualAbs = undefined;
              }
            }
            if (!prevVisualAbs) {
              for (const candidate of orderKeyframeTakeCandidates(prevShot)) {
                const candidateAbs = projectStore.resolveProjectAsset(
                  project.id,
                  candidate.mediaPath,
                );
                if (await findExistingFile([candidateAbs])) {
                  prevVisualAbs = candidateAbs;
                  break;
                }
              }
            }
            if (prevVisualAbs) {
              plannedReferences.push({
                absPath: prevVisualAbs,
                guide: '是上一镜的实拍空间/光影/180°轴线锚点，严格延续其中的人物屏幕左右方位、光照色温方向、服饰破损状态与场景建筑几何连贯性；按当前镜头的新机位与景别自然切镜，不复制旧构图。',
              });
            }
          }
        }

        const referenceNames: string[] = [];
        const referenceGuides: string[] = [];
        for (const reference of plannedReferences) {
          // Upload sequentially to avoid ComfyUI /upload/image races on large PNG files.
          // eslint-disable-next-line no-await-in-loop
          const uploadedName = await uploadImageToComfy(
            settings.comfy.baseUrl,
            reference.absPath,
          ).catch(() => undefined);
          if (!uploadedName) continue;
          const imageTag = `<image${referenceNames.length + 1}>`;
          referenceNames.push(uploadedName);
          referenceGuides.push(`${imageTag} ${reference.guide}`);
        }

        const isPortraitCanvas = compiled.aspectDimensions.height >= compiled.aspectDimensions.width;
        const aspectLabel = isPortraitCanvas ? '竖屏 9:16' : '横屏 16:9 宽银幕电影';
        const qwenWidth = isPortraitCanvas ? 896 : 1536;
        const qwenHeight = isPortraitCanvas ? 1536 : 896;
        const qwenPrompt = [
          referenceGuides.join('\n'),
          `生成一张${aspectLabel}的超写实电影关键帧首帧。当前镜头：${shot.shotSize || '电影中景'}，${shot.cameraAngle || '自然机位'}，${shot.cameraMove || '克制运镜'}；凝固瞬间：${shot.title}。`,
          shot.spatialAxisNote ? `空间轴线与机位约束：${shot.spatialAxisNote}` : '',
          compiled.positive,
          '电影级真实三维空间纵深：必须具备清晰的前景虚化遮挡层次（如古剑柄/雨丝/过肩肩背/青石檐角）、中景人物与环境的真实物理接触阴影和湿地面倒影、远景空气透视层次；人物完全融入实景环境光与轮廓逆光，严禁影棚纯色抠像贴纸感、严禁背景像平面纸片、严禁人物正面站排摆拍。',
          '所有参考图只用于锁定角色身份、服装和场景空间；最终必须是单一完整电影画面，不得复制参考图背景、设定页排版、文字标签或多格拼图。人物手部、武器数量、服装结构和空间关系准确，无字幕、标题、水印、箭头或分镜边框。',
        ]
          .filter(Boolean)
          .join('\n');
        const qwenNegative = [
          compiled.negative,
          '分镜格，多格拼图，设定页排版，文字标签，字幕，水印，多余手指，多臂，多头，重复人物，肢体畸形，五官漂移，武器数量错误',
        ]
          .filter(Boolean)
          .join('，');

        emitProgress({
          taskId,
          category: 'comfy',
          progress: 18,
          message: `[镜 ${shot.index}] Qwen 圣经关键帧生成中，参考图 ${referenceNames.length} 张`,
        });

        const qwenWorkflow = buildConsistentKeyframeWorkflow({
          prompt: qwenPrompt,
          negativePrompt: qwenNegative,
          width: qwenWidth,
          height: qwenHeight,
          seed,
          steps: 25,
          filenamePrefix: `cf_qwen_${shot.id}`,
          comfySettings: { ...settings.comfy, imageProfile: 'qwen_image21' },
          capabilities: qwenBibleCaps,
          referenceImageNames: referenceNames,
        });
        const qwenResult = await executeComfyWorkflow(
          settings.comfy.baseUrl,
          qwenWorkflow,
          outDir,
          baseName,
          (pct, msg) =>
            emitProgress({
              taskId,
              category: 'comfy',
              progress: pct,
              message: `[镜 ${shot.index}] ${msg}`,
            }),
          signal,
        );
        absOut = qwenResult.absPath;
        kind = 'keyframe';
        engineUsed = referenceNames.length > 0 ? 'qwen21_bible_multi_ref' : 'qwen21_t2i';
        promptSnapshot = qwenPrompt;
      } else if (settings.sdLocal.enabled) {
        // Multi-character ensemble refs (up to 4 total `-r` inputs):
        // prioritize speaking characters first, then silent on-screen characters, plus locked location ref.
        const speakingIds = new Set(
          getShotDialogueLines(shot)
            .map((l) => l.speakerId)
            .filter((id) => id && id !== 'narrator'),
        );
        const prioritizedCharIds = [
          ...shot.characterIds.filter((id) => speakingIds.has(id)),
          ...shot.characterIds.filter((id) => !speakingIds.has(id)),
        ];
        const charRefPaths: string[] = [];
        for (const cid of prioritizedCharIds) {
          const ch = project.characters.find((c) => c.id === cid);
          if (ch?.locked && ch.referenceImagePath) {
            const abs = projectStore.resolveProjectAsset(project.id, ch.referenceImagePath);
            if (!charRefPaths.includes(abs)) charRefPaths.push(abs);
          }
        }
        const boundLoc = project.locations.find((l) => l.id === shot.locationId);
        const locRefPath =
          boundLoc?.locked && boundLoc.referenceImagePath
            ? projectStore.resolveProjectAsset(project.id, boundLoc.referenceImagePath)
            : undefined;
        const maxCharsBeforeLoc = locRefPath ? 3 : 4;
        const refImageAbsPaths: string[] = charRefPaths.slice(0, maxCharsBeforeLoc);
        if (locRefPath && refImageAbsPaths.length < 4 && !refImageAbsPaths.includes(locRefPath)) {
          refImageAbsPaths.push(locRefPath);
        }
        for (const extraCharRef of charRefPaths.slice(maxCharsBeforeLoc)) {
          if (refImageAbsPaths.length >= 4) break;
          if (!refImageAbsPaths.includes(extraCharRef)) {
            refImageAbsPaths.push(extraCharRef);
          }
        }

        const dims = getSdLocalDimensions(project.aspectRatio, false);
        absOut = await generateImageWithSdCli(
          settings,
          vramCoordinator,
          {
            prompt: compiled.positive,
            negativePrompt: compiled.negative,
            width: dims.width,
            height: dims.height,
            seed,
            outputPngPath: path.join(outDir, `${baseName}.png`),
            refImageAbsPaths,
          },
          (pct, msg) =>
            emitProgress({
              taskId,
              category: 'comfy',
              progress: pct,
              message: `[镜 ${shot.index}] ${msg}`,
            }),
          signal,
        );
        kind = 'keyframe';
        engineUsed = refImageAbsPaths.length > 0 ? 'flux2_klein_ref_lock' : 'flux2_klein_t2i';
      } else if (settings.comfy.enabled) {
        await vramCoordinator.acquireForComfy(settings);
        const caps = await ensureComfyCaps(settings, {
          autoStart: true,
          throwIfUnreachable: true,
        });
        let refImageName: string | undefined;
        if (leadChar?.referenceImagePath) {
          const refAbs = projectStore.resolveProjectAsset(project.id, leadChar.referenceImagePath);
          refImageName = await uploadImageToComfy(settings.comfy.baseUrl, refAbs).catch(() => undefined);
        }
        const wf = buildConsistentKeyframeWorkflow({
          prompt: compiled.positive,
          negativePrompt: compiled.negative,
          width: compiled.aspectDimensions.width,
          height: compiled.aspectDimensions.height,
          seed,
          filenamePrefix: `cf_${shot.id}`,
          comfySettings: settings.comfy,
          capabilities: caps,
          refImageName,
        });
        const res = await executeComfyWorkflow(
          settings.comfy.baseUrl,
          wf,
          outDir,
          baseName,
          (pct, msg) =>
            emitProgress({
              taskId,
              category: 'comfy',
              progress: pct,
              message: `[镜 ${shot.index}] ${msg}`,
            }),
          signal,
        );
        absOut = res.absPath;
        kind = 'keyframe';
        engineUsed = refImageName ? 'comfy_locked_ref' : 'comfy_t2i';
      } else {
        throw new Error('请先在「本地引擎」页开启内置生图 (FLUX.2-klein) 或 ComfyUI');
      }
    } else {
      if (!settings.videoLocal.enabled && !settings.comfy.enabled) {
        throw new Error('升级为 AI 剧集动画需开启内置 FastWan2.2 5B 视频引擎或连接 ComfyUI (Wan 2.2 / LTX-2)');
      }

      // Ensure we have an AI-locked start keyframe image first
      let workingProject = project;
      let workingShot = shot;
      let startAbs = '';
      for (const candidate of orderKeyframeTakeCandidates(workingShot)) {
        const candidateAbs = projectStore.resolveProjectAsset(
          workingProject.id,
          candidate.mediaPath,
        );
        const exists = await fs
          .access(candidateAbs)
          .then(() => true)
          .catch(() => false);
        if (exists) {
          startAbs = candidateAbs;
          break;
        }
      }
      if (!startAbs && (settings.sdLocal.enabled || settings.comfy.enabled)) {
        workingProject = await renderOneShotInternal(
          workingProject,
          shotId,
          'keyframe',
          settings,
          taskId,
          signal,
        );
        workingShot = workingProject.shots.find((s) => s.id === shotId) ?? workingShot;
        for (const candidate of orderKeyframeTakeCandidates(workingShot)) {
          const candidateAbs = projectStore.resolveProjectAsset(
            workingProject.id,
            candidate.mediaPath,
          );
          const exists = await fs
            .access(candidateAbs)
            .then(() => true)
            .catch(() => false);
          if (exists) {
            startAbs = candidateAbs;
            break;
          }
        }
      }

      if (!startAbs) {
        startAbs = await renderAnimaticCardPng(
          buildShotAnimaticInput(workingProject, workingShot),
          path.join(outDir, `${workingShot.id}_start_${Date.now().toString(36)}.png`),
        );
      }

      const isH3PipelineProject = workingProject.pipeline?.kind === 'h3_file_pipeline';
      const shouldAutoStartComfyForRouting =
        isH3PipelineProject || settings.comfy.videoProfile === 'minimax_h3';
      const routingCaps = settings.comfy.enabled
        ? await ensureComfyCaps(
            settings,
            shouldAutoStartComfyForRouting
              ? { autoStart: true, throwIfUnreachable: true }
              : undefined,
          )
        : null;
      const preferComfyVideo =
        settings.comfy.enabled &&
        settings.comfy.videoProfile !== 'custom' &&
        (settings.comfy.videoProfile === 'minimax_h3' ||
          ((settings.comfy.videoProfile === 'auto' || isH3PipelineProject) &&
            (isH3PipelineProject || routingCaps?.recommendedVideoProfile === 'minimax_h3')));
      const videoWorkflowSettings: EngineSettings =
        isH3PipelineProject && settings.comfy.videoProfile !== 'custom'
          ? {
              ...settings,
              comfy: { ...settings.comfy, videoProfile: 'minimax_h3' },
            }
          : settings;

      if (settings.videoLocal.enabled && !preferComfyVideo) {
        let speakingLines = getShotDialogueLines(workingShot).filter((l) => Boolean(l.text.trim()));
        if (speakingLines.length > 0 && speakingLines.some((l) => !l.audioPath)) {
          workingProject = await synthShotVoiceInternal(workingProject, shotId, settings);
          workingShot = workingProject.shots.find((s) => s.id === shotId) ?? workingShot;
          speakingLines = getShotDialogueLines(workingShot).filter((l) => Boolean(l.text.trim()));
        }

        const audioItems: S2vDialogueAudioItem[] = [];
        for (const l of speakingLines) {
          if (!l.audioPath) continue;
          const absWavPath = projectStore.resolveProjectAsset(workingProject.id, l.audioPath);
          const ok = await fs.access(absWavPath).then(() => true).catch(() => false);
          if (ok) {
            const probed = await probeMediaDuration(absWavPath);
            audioItems.push({
              speakerId: l.speakerId || 'narrator',
              emotion: l.emotion,
              absWavPath,
              durationSec: probed > 0 ? probed : (l.audioDurationSec ?? 1.8),
            });
          }
        }

        const useS2V =
          Boolean(
            settings.videoLocal.s2vEnabled &&
              settings.videoLocal.s2vModelPath &&
              settings.videoLocal.audioEncoderPath,
          ) && audioItems.length > 0;

        const dims = getSdVideoDimensions(workingProject.aspectRatio);
        const vidOut = path.join(outDir, `${baseName}.mp4`);

        if (useS2V) {
          const leadInSec = 0.14;
          const plannedTurns = planS2vSpeakerTurns(audioItems, {
            fps: 16,
            leadInSec,
            gapSec: 0.28,
            tailSec: 0.20,
          });
          const buildTurnNegative = (speakerId: string): string => {
            const extraSilentNegs = workingShot.characterIds
              .filter((cid) => cid !== speakerId)
              .map((cid) => workingProject.characters.find((c) => c.id === cid))
              .filter((c): c is CharacterAsset => Boolean(c))
              .map((c) =>
                inferCharacterGender(c) === 'female'
                  ? 'Chinese woman talking, Chinese woman opening mouth'
                  : 'Chinese man talking, Chinese man opening mouth',
              );
            return [
              compiled.negative,
              'closed frozen mouth while speaking, wrong person talking',
              ...extraSilentNegs,
            ]
              .filter(Boolean)
              .join(', ');
          };

          if (plannedTurns.length <= 1) {
            const onlyTurn = plannedTurns[0];
            const motionPrompt = compileVideoMotionPrompt(workingProject, workingShot, {
              audioDriven: true,
              activeSpeakerId: onlyTurn?.speakerId,
              activeEmotion: onlyTurn?.emotion,
            });
            promptSnapshot = motionPrompt;
            const driveWavAbs = projectStore.resolveProjectAsset(
              workingProject.id,
              `audio/${workingShot.id}_s2v_drive_${Date.now().toString(36)}.wav`,
            );
            const driveTrack = await buildShotDrivingAudioTrack(audioItems, driveWavAbs, {
              leadInSec,
              gapSec: 0.28,
              tailSec: 0.20,
            });

            try {
              const s2vRes = await generateAudioDrivenVideoWithSdCli(
                settings,
                vramCoordinator,
                {
                  prompt: motionPrompt,
                  negativePrompt: buildTurnNegative(onlyTurn?.speakerId ?? ''),
                  startImageAbsPath: startAbs,
                  drivingAudioAbsPath: driveTrack.wavPath,
                  drivingAudioDurationSec: driveTrack.durationSec,
                  width: dims.width,
                  height: dims.height,
                  seed,
                  outputMp4Path: vidOut,
                },
                (pct, msg) =>
                  emitProgress({
                    taskId,
                    category: 'comfy',
                    progress: pct,
                    message: `[音画对口型 镜${workingShot.index}] ${msg}`,
                  }),
                signal,
              );
              absOut = s2vRes.mp4Path;
              kind = 'video';
              engineUsed = 'wan22_s2v_14b';
              takeUsage = 'draft';
              takeAudioSynced = true;
              takeAudioLeadInSec = leadInSec;
              project = {
                ...workingProject,
                shots: workingProject.shots.map((s) =>
                  s.id !== workingShot.id
                    ? s
                    : {
                        ...s,
                        durationSec: Math.max(
                          s.durationSec,
                          Number(s2vRes.durationSec.toFixed(1)),
                        ),
                      },
                ),
              };
            } finally {
              await fs.rm(driveWavAbs, { force: true }).catch(() => {});
            }
          } else {
            const turnWavPaths: string[] = [];
            try {
              const turnSpecs: SdLocalS2VTurnSpec[] = [];
              const uniqSuffix = Date.now().toString(36);
              for (let ti = 0; ti < plannedTurns.length; ti++) {
                const t = plannedTurns[ti];
                const trimLead = t.trimLeadingFrames;
                const desiredFrames = t.exactOutputFrames
                  ? trimLead + t.exactOutputFrames
                  : Math.ceil(Math.max(1.6, t.wavContentEndSec) * 16);
                const genDurSec = clampValidWanFrameCount(desiredFrames) / 16;
                const turnWavAbs = projectStore.resolveProjectAsset(
                  workingProject.id,
                  `audio/${workingShot.id}_s2v_turn${ti}_${uniqSuffix}.wav`,
                );
                turnWavPaths.push(turnWavAbs);
                await buildTimedDrivingWav(t.items, turnWavAbs, genDurSec, signal);
                const turnPrompt = compileVideoMotionPrompt(workingProject, workingShot, {
                  audioDriven: true,
                  activeSpeakerId: t.speakerId,
                  activeEmotion: t.emotion,
                });
                const speakerLabel =
                  workingProject.characters.find((c) => c.id === t.speakerId)?.name ??
                  (t.speakerId === 'narrator' ? '旁白' : '角色');
                turnSpecs.push({
                  prompt: turnPrompt,
                  negativePrompt: buildTurnNegative(t.speakerId),
                  drivingAudioAbsPath: turnWavAbs,
                  drivingAudioDurationSec: t.wavContentEndSec,
                  trimLeadingFrames: t.trimLeadingFrames,
                  exactOutputFrames: t.exactOutputFrames,
                  label: speakerLabel,
                });
              }

              promptSnapshot = turnSpecs
                .map((ts, idx) => `[Turn ${idx + 1} · ${ts.label}] ${ts.prompt}`)
                .join('\n');
              const lastTurn = plannedTurns[plannedTurns.length - 1];
              const totalDur = Math.max(
                1.8,
                lastTurn.wavWindowStartSec + lastTurn.wavContentEndSec,
              );
              const s2vRes = await generateAudioDrivenVideoWithSdCli(
                settings,
                vramCoordinator,
                {
                  prompt: turnSpecs[0].prompt,
                  negativePrompt: turnSpecs[0].negativePrompt,
                  startImageAbsPath: startAbs,
                  drivingAudioAbsPath: turnSpecs[0].drivingAudioAbsPath,
                  drivingAudioDurationSec: totalDur,
                  width: dims.width,
                  height: dims.height,
                  seed,
                  outputMp4Path: vidOut,
                  turns: turnSpecs,
                },
                (pct, msg) =>
                  emitProgress({
                    taskId,
                    category: 'comfy',
                    progress: pct,
                    message: `[音画对口型 镜${workingShot.index}] ${msg}`,
                  }),
                signal,
              );
              absOut = s2vRes.mp4Path;
              kind = 'video';
              engineUsed = 'wan22_s2v_14b';
              takeUsage = 'draft';
              takeAudioSynced = true;
              takeAudioLeadInSec = leadInSec;
              project = {
                ...workingProject,
                shots: workingProject.shots.map((s) =>
                  s.id !== workingShot.id
                    ? s
                    : {
                        ...s,
                        durationSec: Math.max(
                          s.durationSec,
                          Number(s2vRes.durationSec.toFixed(1)),
                        ),
                      },
                ),
              };
            } finally {
              await Promise.all(
                turnWavPaths.map((wp) => fs.rm(wp, { force: true }).catch(() => {})),
              );
            }
          }
        } else {
          const motionPrompt = compileVideoMotionPrompt(workingProject, workingShot);
          promptSnapshot = motionPrompt;
          const vidRes = await generateVideoWithSdCli(
            settings,
            vramCoordinator,
            {
              prompt: motionPrompt,
              negativePrompt: compiled.negative,
              startImageAbsPath: startAbs,
              width: dims.width,
              height: dims.height,
              seed,
              outputMp4Path: vidOut,
              targetDurationSec: workingShot.durationSec,
            },
            (pct, msg) =>
              emitProgress({
                taskId,
                category: 'comfy',
                progress: pct,
                message: `[AI视频 镜${workingShot.index}] ${msg}`,
              }),
            signal,
          );
          absOut = vidRes.mp4Path;
          kind = 'video';
          engineUsed =
            settings.videoLocal.preset === 'wan22_i2v_a14b_4step'
              ? 'wan22_i2v_a14b_4step'
              : settings.videoLocal.preset === 'fastwan_3step'
                ? 'fastwan22_5b_i2v'
                : 'wan22_5b_i2v';
          takeUsage = 'draft';
          project = workingProject;
        }
      } else {
        await vramCoordinator.acquireForComfy(videoWorkflowSettings);
        const caps = await ensureComfyCaps(videoWorkflowSettings, {
          autoStart: true,
          throwIfUnreachable: true,
        });
        const startImageName = await uploadImageToComfy(videoWorkflowSettings.comfy.baseUrl, startAbs);
        let endImageName: string | undefined;
        if (workingShot.endFramePath) {
          const endAbs = projectStore.resolveProjectAsset(workingProject.id, workingShot.endFramePath);
          endImageName = await uploadImageToComfy(videoWorkflowSettings.comfy.baseUrl, endAbs).catch(() => undefined);
        }

        const isH3Video =
          videoWorkflowSettings.comfy.videoProfile === 'minimax_h3' ||
          (videoWorkflowSettings.comfy.videoProfile === 'auto' &&
            (caps?.recommendedVideoProfile === 'minimax_h3' || isH3PipelineProject));
        const h3AudioMode = resolveH3GenerationAudioMode(
          workingProject.editConfig,
          videoWorkflowSettings.comfy.h3,
        );
        const h3AudioSwitches = resolveH3AudioSwitches(
          workingProject.editConfig,
          videoWorkflowSettings.comfy.h3,
        );
        let h3TranslatedVisual: string | undefined;
        let h3SubShotVisualOverrides: Record<string, string> | undefined;
        if (
          isH3Video &&
          h3AudioMode === 'native' &&
          /[一-龥]/.test(workingShot.visualPromptEn || workingShot.visualDescriptionZh || '')
        ) {
          emitProgress({
            taskId,
            category: 'comfy',
            progress: 3,
            message: `[AI视频 镜${workingShot.index}] 将画面描述转为英文以防止 H3 误念描述…`,
          });
          h3TranslatedVisual = await translateShotVisualForH3(
            workingProject,
            workingShot,
            videoWorkflowSettings,
            signal,
          );
        }
        if (isH3Video && h3AudioMode === 'native' && workingShot.subShots?.length) {
          for (const sub of workingShot.subShots) {
            if (/[一-龥]/.test(sub.visualPromptEn || '')) {
              const translatedSub = await translateShotVisualForH3(
                workingProject,
                { ...workingShot, visualPromptEn: sub.visualPromptEn, visualDescriptionZh: sub.visualPromptEn },
                videoWorkflowSettings,
                signal,
              );
              if (translatedSub) {
                h3SubShotVisualOverrides = h3SubShotVisualOverrides ?? {};
                h3SubShotVisualOverrides[sub.id] = translatedSub;
              }
            }
          }
        }
        const rawMotionPrompt = compileVideoMotionPrompt(
          workingProject,
          workingShot,
          isH3Video && h3AudioMode === 'native'
            ? { h3Native: true, visualPromptOverride: h3TranslatedVisual }
            : undefined,
        );
        const h3MotionPrompt =
          isH3Video && h3AudioMode === 'native'
            ? stripLegacyPostDubDirections(rawMotionPrompt, {
                removeSilentLipDirections:
                  videoWorkflowSettings.comfy.h3.nativeDialogue !== false &&
                  hasOnScreenSpokenDialogue(workingShot),
              })
            : rawMotionPrompt;

        const h3ShotIndex = workingProject.shots.findIndex((s) => s.id === workingShot.id);
        const h3PreviousShot = h3ShotIndex > 0 ? workingProject.shots[h3ShotIndex - 1] : undefined;
        const h3PreviousActiveTake = h3PreviousShot?.takes.find(
          (t) => t.id === h3PreviousShot.activeTakeId && t.kind === 'video',
        );
        const h3PreviousTake =
          h3PreviousActiveTake ??
          [...(h3PreviousShot?.takes ?? [])].reverse().find((t) => t.kind === 'video');
        let h3PreviousKeyframeTake: ShotTake | undefined;
        let previousMediaAvailable = false;
        let previousVideoAvailable = false;
        let previousVisualAvailable = false;
        if (h3PreviousTake?.mediaPath) {
          const previousAbs = projectStore.resolveProjectAsset(
            workingProject.id,
            h3PreviousTake.audioOverridePath ?? h3PreviousTake.mediaPath,
          );
          previousMediaAvailable = await fs
            .access(previousAbs)
            .then(() => true)
            .catch(() => false);
          const previousVideoAbs = projectStore.resolveProjectAsset(
            workingProject.id,
            h3PreviousTake.mediaPath,
          );
          previousVideoAvailable = await fs
            .access(previousVideoAbs)
            .then(() => true)
            .catch(() => false);
        }
        if (h3PreviousShot) {
          for (const candidate of orderKeyframeTakeCandidates(h3PreviousShot)) {
            const candidateAbs = projectStore.resolveProjectAsset(
              workingProject.id,
              candidate.mediaPath,
            );
            const exists = await fs
              .access(candidateAbs)
              .then(() => true)
              .catch(() => false);
            if (exists) {
              h3PreviousKeyframeTake = candidate;
              previousVisualAvailable = true;
              break;
            }
          }
        }

        if (isH3Video) {
          const h3FileProfile =
            videoWorkflowSettings.comfy.h3.profile === 'final' ? 'final' : 'preview';
          const h3Version = workingShot.takes.filter((take) => take.kind === 'video').length + 1;
          const h3Hierarchy = getActiveHierarchy(workingProject);
          const h3ScopeKey = h3EpisodeScopeKey({
            seasonNumber: h3Hierarchy.season.seasonNumber,
            episodeNumber: h3Hierarchy.episode.episodeNumber,
            episodeId: h3Hierarchy.episode.id,
          });
          const renderRelativeDir = h3ScopedMediaPath(
            `h3-media/${H3_NATIVE_RENDER_DIR}`,
            h3ScopeKey,
            h3ShotFolderName(workingShot.index),
          );
          outDir = projectStore.resolveProjectAsset(workingProject.id, renderRelativeDir);
          baseName = `h3-native-${h3FileProfile}-v${h3Version}`;
          await fs.mkdir(outDir, { recursive: true });
        }

        let continuityPlan = isH3Video
          ? planH3Continuity({
              project: workingProject,
              shotIndex: Math.max(0, h3ShotIndex),
              generationAudioMode: h3AudioMode,
              preference: workingProject.editConfig.h3Continuity,
              engineContinuityMode: videoWorkflowSettings.comfy.h3.continuityMode,
              audioTailSec: videoWorkflowSettings.comfy.h3.audioTailSec,
              enableContextWindows: videoWorkflowSettings.comfy.h3.enableContextWindows,
              capabilities: caps,
              previousTake: h3PreviousTake,
              previousMediaAvailable,
              previousVideoAvailable,
              previousVisualAvailable,
              previousKeyframeRelPath: h3PreviousKeyframeTake?.mediaPath,
              durationSec: workingShot.durationSec,
            })
          : undefined;

        let effectiveStartImageName = startImageName;
        let effectiveGuideFrames: H3GuideFrame[] | undefined;
        let guideClipVideoName: string | undefined;
        let guideClipSourceLabel: string | undefined;
        let rawUnclippedAbs: string | undefined;
        let effectiveDurationSec = workingShot.durationSec;
        let coherentFirstFrameLabel: string | undefined;
        if (
          continuityPlan?.mode === 'clip_guide' &&
          continuityPlan.previousVideoRelPath &&
          h3PreviousTake?.mediaPath
        ) {
          try {
            const leadFrames = continuityPlan.guideClipFrames ?? 22;
            const guideKeyframeIdx = continuityPlan.guideClipKeyframeIdx ?? leadFrames;
            const prevVideoAbs = projectStore.resolveProjectAsset(
              workingProject.id,
              h3PreviousTake.mediaPath,
            );
            const tailClipAbs = path.join(outDir, `${baseName}.h3-guide-${leadFrames}f.mp4`);
            emitProgress({
              taskId,
              category: 'comfy',
              progress: 4,
              message: `[AI视频 镜${workingShot.index}] 提取上一镜尾段 ${leadFrames} 帧 AV 参考做 H3 AddGuide 无缝续接…`,
            });
            await extractVideoTailFrames(prevVideoAbs, tailClipAbs, leadFrames);
            guideClipVideoName = await uploadVideoToComfy(
              videoWorkflowSettings.comfy.baseUrl,
              tailClipAbs,
            );
            guideClipSourceLabel = path.basename(tailClipAbs);
            effectiveGuideFrames = [{ imageName: startImageName, frameIdx: guideKeyframeIdx }];
            effectiveDurationSec = workingShot.durationSec + leadFrames / 24;
          } catch (err) {
            if (signal.aborted) throw err;
            const message = err instanceof Error ? err.message : '尾段 AV 引导准备失败';
            const fallbackMode = h3AudioMode === 'post_dub' ? 'independent' : 'prompt';
            continuityPlan = {
              ...continuityPlan,
              mode: fallbackMode,
              guideClipFrames: undefined,
              guideClipKeyframeIdx: undefined,
              warnings: [...continuityPlan.warnings, `${message}；已降级为常规单关键帧生成。`],
              meta: {
                ...continuityPlan.meta,
                engineMode: 'i2v',
                continuity: fallbackMode,
                guideClipFrames: undefined,
                guideCount: undefined,
              },
            };
            guideClipVideoName = undefined;
            guideClipSourceLabel = undefined;
            effectiveGuideFrames = undefined;
            effectiveDurationSec = workingShot.durationSec;
          }
        }
        if (continuityPlan?.mode === 'coherent_transition') {
          try {
            let uploadedPrevFrameName: string | undefined;
            if (continuityPlan.previousVideoRelPath && h3PreviousTake?.mediaPath) {
              const prevVideoAbs = projectStore.resolveProjectAsset(
                workingProject.id,
                h3PreviousTake.mediaPath,
              );
              const lastFrameAbs = path.join(outDir, `${baseName}.h3-prev-lastframe.png`);
              emitProgress({
                taskId,
                category: 'comfy',
                progress: 4,
                message: `[AI视频 镜${workingShot.index}] 提取上一镜末帧并构建 H3 多帧连贯转场（+2s）…`,
              });
              await extractLastFrame(prevVideoAbs, lastFrameAbs);
              uploadedPrevFrameName = await uploadImageToComfy(
                videoWorkflowSettings.comfy.baseUrl,
                lastFrameAbs,
              );
              coherentFirstFrameLabel = path.basename(lastFrameAbs);
            } else if (continuityPlan.previousKeyframeRelPath) {
              const prevKfAbs = projectStore.resolveProjectAsset(
                workingProject.id,
                continuityPlan.previousKeyframeRelPath,
              );
              emitProgress({
                taskId,
                category: 'comfy',
                progress: 4,
                message: `[AI视频 镜${workingShot.index}] 上传上一镜关键帧构建 H3 多帧连贯转场（+2s）…`,
              });
              uploadedPrevFrameName = await uploadImageToComfy(
                videoWorkflowSettings.comfy.baseUrl,
                prevKfAbs,
              );
              coherentFirstFrameLabel = path.basename(prevKfAbs);
            }
            if (!uploadedPrevFrameName) {
              throw new Error('未能准备上一镜首帧参考图');
            }
            const leadSec = continuityPlan.coherentTransitionLeadSec ?? 2;
            const guideFrameIdx = continuityPlan.coherentGuideFrameIdx ?? 48;
            effectiveStartImageName = uploadedPrevFrameName;
            effectiveGuideFrames = [{ imageName: startImageName, frameIdx: guideFrameIdx }];
            effectiveDurationSec = workingShot.durationSec + leadSec;
          } catch (err) {
            if (signal.aborted) throw err;
            const message = err instanceof Error ? err.message : '连贯转场首帧准备失败';
            const fallbackMode = h3AudioMode === 'post_dub' ? 'independent' : 'prompt';
            continuityPlan = {
              ...continuityPlan,
              mode: fallbackMode,
              useR2V: false,
              useContextWindows: false,
              contextWindows: undefined,
              coherentTransitionLeadSec: undefined,
              coherentGuideFrameIdx: undefined,
              warnings: [...continuityPlan.warnings, `${message}；已降级为常规单关键帧生成。`],
              meta: {
                ...continuityPlan.meta,
                engineMode: 'i2v',
                continuity: fallbackMode,
                guideCount: undefined,
                coherentTransitionLeadSec: undefined,
                coherentGuideFrameIdx: undefined,
                contextWindows: undefined,
              },
            };
            effectiveStartImageName = startImageName;
            effectiveGuideFrames = undefined;
            effectiveDurationSec = workingShot.durationSec;
            coherentFirstFrameLabel = undefined;
          }
        }

        let referenceAudioName: string | undefined;
        let referenceVideoName: string | undefined;
        if (
          continuityPlan?.mode === 'seamless_bridge' &&
          continuityPlan.previousVideoRelPath &&
          h3PreviousTake?.mediaPath
        ) {
          const bridgeSourceAbs = projectStore.resolveProjectAsset(
            workingProject.id,
            h3PreviousTake.mediaPath,
          );
          const tailVideoAbs = path.join(outDir, `${baseName}.h3-bridge-tail.mp4`);
          try {
            emitProgress({
              taskId,
              category: 'comfy',
              progress: 4,
              message: `[AI视频 镜${workingShot.index}] 提取上一镜 ${continuityPlan.bridgeTailSec?.toFixed(1) ?? 2} 秒尾段做连贯衔接…`,
            });
            await extractVideoTail(
              bridgeSourceAbs,
              tailVideoAbs,
              continuityPlan.bridgeTailSec ?? 2,
            );
            referenceVideoName = await uploadVideoToComfy(
              videoWorkflowSettings.comfy.baseUrl,
              tailVideoAbs,
            );
          } catch (err) {
            if (signal.aborted) throw err;
            const message = err instanceof Error ? err.message : '视频桥接参考准备失败';
            continuityPlan = {
              ...continuityPlan,
              mode: 'audio_reference',
              useR2V: true,
              bridgeTailSec: undefined,
              warnings: [
                ...continuityPlan.warnings,
                `${message}；已降级为上一镜声音参考。`,
              ],
              meta: {
                ...continuityPlan.meta,
                engineMode: 'r2v',
                continuity: 'audio_reference',
                bridgeVideoLabel: undefined,
              },
            };
          }
        }

        if (
          continuityPlan?.mode === 'audio_reference' &&
          continuityPlan.previousMediaRelPath &&
          h3PreviousTake
        ) {
          const sourceAbs = projectStore.resolveProjectAsset(
            workingProject.id,
            continuityPlan.previousMediaRelPath,
          );
          const tailWavAbs = path.join(outDir, `${baseName}.h3-ref-tail.wav`);
          try {
            emitProgress({
              taskId,
              category: 'comfy',
              progress: 4,
              message: `[AI视频 镜${workingShot.index}] 提取上一镜声音参考…`,
            });
            await extractAudioTail(sourceAbs, tailWavAbs, continuityPlan.tailSec);
            referenceAudioName = await uploadAudioToComfy(
              videoWorkflowSettings.comfy.baseUrl,
              tailWavAbs,
            );
          } catch (err) {
            if (signal.aborted) throw err;
            const message = err instanceof Error ? err.message : '音频参考准备失败';
            continuityPlan = {
              ...continuityPlan,
              mode: 'prompt',
              useR2V: false,
              useContextWindows: false,
              warnings: [...continuityPlan.warnings, `${message}；已降级为提示词连续性。`],
              meta: {
                ...continuityPlan.meta,
                engineMode: 'i2v',
                continuity: 'prompt',
                audioReferenceLabel: undefined,
              },
            };
          }
        }

        const h3AudioOptions = isH3Video
          ? {
              mode: h3AudioMode,
              dialogue: h3AudioSwitches.dialogue,
              sfx: h3AudioSwitches.sfx,
              music: h3AudioSwitches.music,
              ambience: h3AudioSwitches.ambience,
              visualPrompt: h3MotionPrompt,
              subShotVisualOverrides: h3SubShotVisualOverrides,
              continuity: continuityPlan
                ? {
                    mode: continuityPlan.mode,
                    relation: continuityPlan.relation,
                    tailSec: continuityPlan.tailSec,
                    bridgeTailSec: continuityPlan.bridgeTailSec,
                    coherentTransitionLeadSec: continuityPlan.coherentTransitionLeadSec,
                    coherentGuideFrameIdx: continuityPlan.coherentGuideFrameIdx,
                    guideClipFrames: continuityPlan.guideClipFrames,
                    audioTag:
                      continuityPlan.mode === 'audio_reference' && referenceAudioName
                        ? '<Audio 1>'
                        : undefined,
                    videoTag:
                      continuityPlan.mode === 'seamless_bridge' && referenceVideoName
                        ? '<Video 1>'
                        : undefined,
                    keyframeTag: '<Picture 1>',
                  }
                : undefined,
            }
          : undefined;
        const h3FrameCount = alignH3FrameLength(effectiveDurationSec);

        // Attach per-subShot keyframe guides ([Shot 2], [Shot 3], ...) via MiniMaxH3AddGuide
        // so reverse cuts keep locked live-action actor faces and costumes instead of drifting to 3D CGI.
        if (isH3Video && !continuityPlan?.useR2V && (workingShot.subShots?.length ?? 0) >= 2) {
          const subShotLeadSec =
            continuityPlan?.mode === 'clip_guide'
              ? (continuityPlan.guideClipFrames ?? 0) / 24
              : continuityPlan?.mode === 'coherent_transition'
                ? (continuityPlan.coherentTransitionLeadSec ?? 2)
                : 0;
          const existingFrameIdxSet = new Set(
            (effectiveGuideFrames ?? []).map((g) => Math.round(g.frameIdx)),
          );
          if (continuityPlan?.mode === 'clip_guide') {
            for (let f = 0; f < (continuityPlan.guideClipFrames ?? 0); f++) {
              existingFrameIdxSet.add(f);
            }
          } else {
            existingFrameIdxSet.add(0);
          }
          if (endImageName) {
            existingFrameIdxSet.add(h3FrameCount - 1);
          }
          for (const sub of (workingShot.subShots ?? []).slice(1)) {
            if (!sub.keyframePath) continue;
            const subKfAbs = projectStore.resolveProjectAsset(workingProject.id, sub.keyframePath);
            const exists = await fs
              .access(subKfAbs)
              .then(() => true)
              .catch(() => false);
            if (!exists) continue;
            const uploadedSubName = await uploadImageToComfy(
              videoWorkflowSettings.comfy.baseUrl,
              subKfAbs,
            ).catch(() => undefined);
            if (!uploadedSubName) continue;
            const targetIdx = Math.max(
              1,
              Math.min(h3FrameCount - 2, Math.round((sub.startSec + subShotLeadSec) * 24)),
            );
            if (existingFrameIdxSet.has(targetIdx)) continue;
            existingFrameIdxSet.add(targetIdx);
            effectiveGuideFrames = [
              ...(effectiveGuideFrames ?? []),
              { imageName: uploadedSubName, frameIdx: targetIdx },
            ];
          }
          if (effectiveGuideFrames && effectiveGuideFrames.length > 1) {
            effectiveGuideFrames = [...effectiveGuideFrames].sort((a, b) => a.frameIdx - b.frameIdx);
          }
        }

        const resolvedH3ContextWindows =
          isH3Video && continuityPlan?.useContextWindows && continuityPlan.contextWindows
            ? resolveH3ContextWindowPlanForFrames(continuityPlan.contextWindows, h3FrameCount)
            : continuityPlan?.contextWindows;
        const h3ContextSlices =
          isH3Video && resolvedH3ContextWindows
            ? computeH3ContextWindows(h3FrameCount, resolvedH3ContextWindows)
            : [];
        const h3WindowPrompts =
          isH3Video &&
          !continuityPlan?.useR2V &&
          h3AudioMode === 'native' &&
          h3AudioOptions &&
          h3ContextSlices.length > 1
            ? buildH3WindowAudioPrompts(workingProject, workingShot, h3AudioOptions, h3ContextSlices)
            : undefined;
        const h3AudioPrompt =
          isH3Video && h3AudioOptions
            ? buildH3AudioPrompt(workingProject, workingShot, h3AudioOptions)
            : undefined;
        const h3Prompt = isH3Video ? h3AudioPrompt ?? h3MotionPrompt : compiled.positive;
        if (isH3Video) {
          promptSnapshot =
            h3WindowPrompts && h3WindowPrompts.length > 1
              ? h3WindowPrompts
                  .map((p, i) =>
                    i === 0 ? p : `--- [Window ${i + 1}/${h3WindowPrompts.length}] ---\n${p}`,
                  )
                  .join('\n\n')
              : h3Prompt;
        }

        if (continuityPlan?.warnings.length) {
          for (const warning of continuityPlan.warnings) {
            emitProgress({
              taskId,
              category: 'comfy',
              progress: 6,
              message: `[镜${workingShot.index}] ${warning}`,
            });
          }
        }

        const wf = buildVideoWorkflow({
          prompt: h3Prompt,
          negativePrompt: compiled.negative,
          startImageName: effectiveStartImageName,
          endImageName,
          width: compiled.aspectDimensions.width,
          height: compiled.aspectDimensions.height,
          seed,
          durationSec: effectiveDurationSec,
          filenamePrefix: `cf_vid_${workingShot.id}`,
          comfySettings: videoWorkflowSettings.comfy,
          capabilities: caps,
          audioPrompt: h3Prompt,
          nativeAudio: isH3Video && h3AudioMode === 'native',
          engineMode: continuityPlan?.useR2V ? 'r2v' : 'i2v',
          referenceAudioNames: referenceAudioName ? [referenceAudioName] : undefined,
          referenceVideoNames: referenceVideoName ? [referenceVideoName] : undefined,
          audioRelation: continuityPlan?.relation,
          contextWindows: resolvedH3ContextWindows,
          guideFrames: effectiveGuideFrames,
          guideClipVideoName,
          windowPrompts: h3WindowPrompts,
        });
        const h3WindowCount = isH3Video
          ? Math.max(
              1,
              h3ContextSlices.length ||
                estimateH3ContextWindowCount(h3FrameCount, resolvedH3ContextWindows),
            )
          : 1;
        const h3TimeoutMs = isH3Video
          ? videoWorkflowSettings.comfy.h3.timeoutMin * 60_000 * Math.max(1, h3WindowCount)
          : undefined;
        const res = await executeComfyWorkflow(
          videoWorkflowSettings.comfy.baseUrl,
          wf,
          outDir,
          baseName,
          (pct, msg) =>
            emitProgress({
              taskId,
              category: 'comfy',
              progress: pct,
              message: `[AI视频 镜${workingShot.index}] ${msg}`,
            }),
          signal,
          h3TimeoutMs,
        );
        absOut = res.absPath;
        if (
          isH3Video &&
          continuityPlan?.mode === 'clip_guide' &&
          continuityPlan.guideClipFrames &&
          continuityPlan.guideClipFrames > 0
        ) {
          const leadFrames = continuityPlan.guideClipFrames;
          const rawBackupAbs = path.join(outDir, `${baseName}.raw.mp4`);
          const trimmedAbs = path.join(outDir, `${baseName}.mp4`);
          try {
            await fs.copyFile(absOut, rawBackupAbs);
            await trimLeadingFrames(rawBackupAbs, trimmedAbs, leadFrames);
            absOut = trimmedAbs;
            rawUnclippedAbs = rawBackupAbs;
          } catch (trimErr) {
            const msg = trimErr instanceof Error ? trimErr.message : String(trimErr);
            continuityPlan.warnings.push(`前导 ${leadFrames} 帧自动精裁失败（已保留未裁切原片）：${msg}`);
          }
        }
        kind = 'video';
        engineUsed = isH3Video
          ? continuityPlan?.mode === 'clip_guide'
            ? 'minimax_h3_clip_guide'
            : continuityPlan?.mode === 'coherent_transition'
              ? 'minimax_h3_coherent_transition'
              : continuityPlan?.useR2V
                ? continuityPlan.mode === 'seamless_bridge'
                  ? 'minimax_h3_r2v_video_bridge'
                  : 'minimax_h3_r2v_audio_ref'
                : continuityPlan?.useContextWindows
                  ? 'minimax_h3_context'
                  : 'minimax_h3_i2v'
          : 'comfy_video';
        takeGenerationProfile =
          videoWorkflowSettings.comfy.h3.profile === 'final' ? 'final' : 'draft';
        takeUsage = isH3Video && takeGenerationProfile === 'final' ? 'candidate' : 'draft';
        takeNativeAudio = isH3Video && h3AudioMode === 'native';
        takeH3Generation = continuityPlan
          ? {
              ...continuityPlan.meta,
              audioReferenceLabel: referenceAudioName,
              bridgeVideoLabel: referenceVideoName,
              bridgeTailSec: continuityPlan.bridgeTailSec,
              coherentTransitionLeadSec: continuityPlan.coherentTransitionLeadSec,
              coherentGuideFrameIdx: continuityPlan.coherentGuideFrameIdx,
              coherentFirstFrameLabel,
              guideClipFrames: continuityPlan.guideClipFrames,
              guideClipSourceLabel,
              rawUnclippedPath: rawUnclippedAbs
                ? path.relative(projectStore.getProjectDir(workingProject.id), rawUnclippedAbs).replace(/\\/g, '/')
                : undefined,
              contextWindows: continuityPlan.useContextWindows,
              guideCount: effectiveGuideFrames?.length
                ? 1 + effectiveGuideFrames.length
                : continuityPlan.useR2V
                  ? 1
                  : undefined,
              audioFlags: h3AudioSwitches,
              warnings: continuityPlan.warnings,
              generatedAt: new Date().toISOString(),
            }
          : undefined;
        project = workingProject;
      }
    }

    const relMedia = path
      .relative(projectStore.getProjectDir(project.id), absOut)
      .replace(/\\/g, '/');
    const take: ShotTake = {
      id: `take_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      createdAt: new Date().toISOString(),
      kind,
      mediaPath: relMedia,
      endFramePath: shot.endFramePath,
      seed,
      engineUsed,
      promptSnapshot,
      audioSynced: takeAudioSynced || undefined,
      audioLeadInSec: takeAudioLeadInSec,
      nativeAudio: takeNativeAudio || undefined,
      generationProfile: kind === 'video' ? takeGenerationProfile ?? 'draft' : undefined,
      h3Generation: kind === 'video' ? takeH3Generation : undefined,
      usage: kind === 'video' ? (takeUsage ?? 'draft') : undefined,
    };

    const next = projectStore.addShotTake(project, shotId, take);
    return projectStore.saveProject(next);
  }

  async function alignShotInternal(
    sourceProject: DramaProject,
    shotId: string,
  ): Promise<{ project: DramaProject; cueCount: number }> {
    let project = sourceProject;
    const shot = project.shots.find((item) => item.id === shotId);
    if (!shot) throw new Error('镜头不存在');
    const take = shot.takes.find((item) => item.id === shot.activeTakeId) ?? shot.takes.at(-1);
    if (!take?.mediaPath) throw new Error('当前镜头没有可识别的视频或音频');

    const alignmentMediaRel = take.audioOverridePath || take.mediaPath;
    const mediaAbs = projectStore.resolveProjectAsset(project.id, alignmentMediaRel);
    await fs.access(mediaAbs);
    const durationSec = await probeMediaDuration(mediaAbs).catch(() => 0);
    const scriptLines = getShotDialogueLines(shot);

    const alignment = await recognizeDialogueAlignment({
      mediaAbsPath: mediaAbs,
      scriptLines,
      mediaDurationSec: durationSec,
    });

    project = {
      ...project,
      shots: project.shots.map((item) => {
        if (item.id !== shotId) return item;
        return {
          ...item,
          takes: item.takes.map((candidate) =>
            candidate.id === take.id ? { ...candidate, dialogueAlignment: alignment } : candidate,
          ),
        };
      }),
    };
    const alignmentOutputPath = alignmentSidecarPaths(mediaAbs)[0];
    await fs
      .writeFile(alignmentOutputPath, `${JSON.stringify(alignment, null, 2)}\n`, 'utf8')
      .catch(() => undefined);

    project = await projectStore.saveProject(project);
    return { project, cueCount: alignment.cues.length };
  }

  async function recordShotError(
    sourceProject: DramaProject,
    shotId: string,
    message: string,
  ): Promise<DramaProject> {
    const next: DramaProject = {
      ...sourceProject,
      shots: sourceProject.shots.map((item) => {
        if (item.id !== shotId) return item;
        return {
          ...item,
          status: item.activeTakeId ? item.status : 'error',
          lastError: message,
        };
      }),
    };
    return projectStore.saveProject(next);
  }

  async function renderSubShotKeyframeInternal(
    project: DramaProject,
    shotId: string,
    subShotIndex: number,
    settings: EngineSettings,
    taskId: string,
    signal: AbortSignal,
  ): Promise<DramaProject> {
    const shotIdx = project.shots.findIndex((s) => s.id === shotId);
    const shot = shotIdx >= 0 ? project.shots[shotIdx] : undefined;
    if (!shot) throw new Error('找不到目标分镜');
    const subShots = shot.subShots ?? [];
    const sub = subShots[subShotIndex];
    if (!sub || subShotIndex < 1) {
      throw new Error('仅支持为第 2 个及以后的子机位（[Shot 2..N]）独立生成关键帧');
    }

    const outDir = projectStore.resolveProjectAsset(project.id, 'shots');
    await fs.mkdir(outDir, { recursive: true });
    const baseName = `${shot.id}_sub${subShotIndex + 1}_${Date.now().toString(36)}`;
    const prevShot = shotIdx > 0 ? project.shots[shotIdx - 1] : undefined;
    const compiled = compileShotPrompt(project, shot, prevShot);
    const leadChar = project.characters.find((c) => shot.characterIds.includes(c.id));
    const seed =
      (leadChar?.seed ?? 100000) +
      shot.index * 53 +
      (subShotIndex + 1) * 197 +
      Math.floor(Date.now() % 10000);

    // 根据子机位景别、说话人与文案规划最小干净参考图，防止微距/单人特写被全人像与广角全景污染。
    const shotLines = getShotDialogueLines(shot);
    const subPromptText = sub.visualPromptEn || '';
    const refPlan = planSubShotKeyframeReferences({
      shot,
      subShot: sub,
      characters: project.characters,
      shotLines,
    });
    const prioritizedCharIds = refPlan.characterIds;

    const findExistingFile = async (candidates: string[]) => {
      for (const candidate of candidates) {
        try {
          const stat = await fs.stat(candidate);
          if (stat.isFile() && stat.size > 30_000) return candidate;
        } catch {
          // Try next candidate.
        }
      }
      return undefined;
    };

    const bibleRoots = [project.pipeline?.mediaRoot, project.pipeline?.productionDir]
      .filter((root): root is string => Boolean(root))
      .map((root) => path.join(path.resolve(root), 'bible-local'));

    const isH3BiblePipeline = project.pipeline?.kind === 'h3_file_pipeline';
    let qwenBibleCaps: ComfyCapabilities | null = null;
    if (isH3BiblePipeline && settings.comfy.enabled) {
      await vramCoordinator.acquireForComfy(settings);
      qwenBibleCaps = await ensureComfyCaps(settings, {
        autoStart: true,
        throwIfUnreachable: true,
      }).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        emitProgress({
          taskId,
          category: 'comfy',
          progress: 8,
          message: `Qwen 子关键帧链路不可用，回退本地 FLUX：${message}`,
        });
        return null;
      });
    }
    const useQwenBibleKeyframe = Boolean(qwenBibleCaps?.qwenImageModels?.ready);

    // 读取本镜当前首帧 [Shot 1] 作为兜底锚点；若生成 [Shot 3+] 且紧邻上一子机位已有关键帧，
    // 优先衔接紧邻上一子机位，保证角色空间高度、位置与背景状态连续推进不倒退。
    let primaryKeyframeAbs: string | undefined;
    for (const candidate of orderKeyframeTakeCandidates(shot)) {
      const candidateAbs = projectStore.resolveProjectAsset(project.id, candidate.mediaPath);
      if (await findExistingFile([candidateAbs])) {
        primaryKeyframeAbs = candidateAbs;
        break;
      }
    }
    let prevAnchorAbs = primaryKeyframeAbs;
    let prevAnchorLabel = '[Shot 1]';
    if (subShotIndex >= 2) {
      const prevSubKeyframe = subShots[subShotIndex - 1]?.keyframePath;
      if (prevSubKeyframe) {
        const prevSubAbs = projectStore.resolveProjectAsset(project.id, prevSubKeyframe);
        if (await findExistingFile([prevSubAbs])) {
          prevAnchorAbs = prevSubAbs;
          prevAnchorLabel = `[Shot ${subShotIndex}]`;
        }
      }
    }

    let absOut: string;
    if (useQwenBibleKeyframe && qwenBibleCaps) {
      type BibleReferenceInput = { absPath: string; guide: string };
      const plannedReferences: BibleReferenceInput[] = [];
      // 若上一锚点帧存在，为其预留 1 个槽位，绝不被角色/场景参考图挤掉。
      const nonPrimaryLimit = prevAnchorAbs ? 4 : 5;

      if (!refPlan.isDetailInsert) {
        const includeCostumeRef = refPlan.includeCostumeSheets;

        for (const cid of prioritizedCharIds.slice(0, 3)) {
          const character = project.characters.find((item) => item.id === cid);
          if (!character) continue;
          const candidates = bibleRoots.map((root) =>
            path.join(root, 'characters', `${cid}-portrait.png`),
          );
          if (character.referenceImagePath) {
            candidates.push(projectStore.resolveProjectAsset(project.id, character.referenceImagePath));
          }
          const absPath = await findExistingFile(candidates);
          if (absPath && plannedReferences.length < nonPrimaryLimit) {
            plannedReferences.push({
              absPath,
              guide: `是角色「${character.name}」的标准圣经肖像，严格锁定其五官、年龄感、发型、服装与配色的最高优先级身份参考；不复制纯色背景或半身裁切。`,
            });
          }
          if (includeCostumeRef && plannedReferences.length < nonPrimaryLimit) {
            const bibleCostumePaths = (character.bibleAssets ?? [])
              .filter(
                (asset) =>
                  Boolean(asset?.path) &&
                  (asset.kind === 'costume_detail' || asset.kind === 'turnaround'),
              )
              .map((asset) => projectStore.resolveProjectAsset(project.id, asset.path));
            const costumeCandidates = [
              ...bibleCostumePaths,
              ...bibleRoots.flatMap((root) => [
                path.join(root, 'characters', `${cid}-costume.png`),
                path.join(root, 'characters', `${cid}-turnaround.png`),
              ]),
            ];
            const costumeAbs = await findExistingFile(costumeCandidates);
            if (costumeAbs && costumeAbs !== absPath) {
              plannedReferences.push({
                absPath: costumeAbs,
                guide: `是角色「${character.name}」的全身服装与配饰设定参考；严格锁定衣袍版型、颜色纹样与武器道具，绝不串色或混穿。`,
              });
            }
          }
        }

        const boundLocation = project.locations.find((item) => item.id === shot.locationId);
        if (
          refPlan.includeLocationPlate &&
          plannedReferences.length < nonPrimaryLimit &&
          (shot.locationPlatePath || boundLocation)
        ) {
          const locationCandidates: string[] = [];
          if (shot.locationPlatePath) {
            locationCandidates.push(
              projectStore.resolveProjectAsset(project.id, shot.locationPlatePath),
            );
          }
          if (boundLocation?.referenceImagePath) {
            locationCandidates.push(
              projectStore.resolveProjectAsset(project.id, boundLocation.referenceImagePath),
            );
          }
          if (boundLocation) {
            for (const root of bibleRoots) {
              locationCandidates.push(
                path.join(root, 'scenes', `${safeBibleOwnerId(boundLocation.id)}-state.png`),
              );
            }
          }
          const locationPath = await findExistingFile(locationCandidates);
          if (locationPath) {
            plannedReferences.push({
              absPath: locationPath,
              guide: `是场景「${boundLocation?.name ?? shot.title}」的圣经三维实景参考，只提取真实空间几何、建筑透视、材质与光线方向。`,
            });
          }
        }
      }

      if (prevAnchorAbs && plannedReferences.length < 5) {
        plannedReferences.push({
          absPath: prevAnchorAbs,
          guide: refPlan.isDetailInsert
            ? `是同一镜头的紧邻上一帧 ${prevAnchorLabel}；只延续其中的衣袖布料、皮靴材质、兵器细节、环境质感与冷暖光影，重构为局部极近微距特写，画面内绝对不出现任何人脸、头部或全身人物。`
            : `是同一镜头的紧邻上一帧 ${prevAnchorLabel} 关键帧；必须严格延续其中的角色空间高度、所处方位、背景环境状态、35mm 电影胶片真人实拍光影、真实皮肤纹理、发丝质感、色温与服装材质，严禁 3D 动画或 CG 塑料感；仅按当前子机位要求重构景别、机位角度与人物动作。`,
        });
      }

      const referenceNames: string[] = [];
      const referenceGuides: string[] = [];
      for (const reference of plannedReferences) {
        // eslint-disable-next-line no-await-in-loop
        const uploadedName = await uploadImageToComfy(
          settings.comfy.baseUrl,
          reference.absPath,
        ).catch(() => undefined);
        if (!uploadedName) continue;
        referenceNames.push(uploadedName);
        referenceGuides.push(`<image${referenceNames.length}> ${reference.guide}`);
      }

      const isPortraitCanvas = compiled.aspectDimensions.height >= compiled.aspectDimensions.width;
      const aspectLabel = isPortraitCanvas ? '竖屏 9:16' : '横屏 16:9 宽银幕电影';
      const qwenWidth = isPortraitCanvas ? 896 : 1536;
      const qwenHeight = isPortraitCanvas ? 1536 : 896;
      const qwenPrompt = refPlan.isDetailInsert
        ? [
            referenceGuides.join('\n'),
            `生成一张${aspectLabel}的电影级局部极近微距特写（镜 #${shot.index} 的 [Shot ${subShotIndex + 1}]，切入时间 ${sub.startSec.toFixed(1)}s）。机位：低角度极近微距，浅景深。`,
            subPromptText ? `局部微距画面描述：${subPromptText}` : compiled.positive,
            `唯一主体数量准确、解剖结构严格正确（单手仅五根手指，无双掌重叠、无断肢嫁接、无多余手脚）。绝对不出现任何人脸、头部、全身人物或远处大殿建筑。延续 ${prevAnchorLabel} 的 35mm 胶片实拍质感、环境反光与真实布料皮革细节，严禁 3D 动画/CG 质感。无字幕、无水印、无边框。`,
          ]
            .filter(Boolean)
            .join('\n')
        : [
            referenceGuides.join('\n'),
            `生成一张${aspectLabel}的超写实电影子机位关键帧（镜 #${shot.index} 的 [Shot ${subShotIndex + 1}]，切入时间 ${sub.startSec.toFixed(1)}s）。景别：${sub.shotSize || shot.shotSize || 'MCU'}，机位：${sub.cameraAngle || 'natural'}，运镜：${sub.cameraMove || 'static'}。`,
            refPlan.includeSpatialAxisNote && shot.spatialAxisNote
              ? `空间轴线约束：${shot.spatialAxisNote}`
              : '',
            subPromptText ? `本子机位画面描述：${subPromptText}` : compiled.positive,
            `延续 ${prevAnchorLabel} 的角色空间高度与方位、背景环境状态、35mm 电影胶片真人实拍光影、真实毛孔皮肤纹理、自然发丝与织物褶皱，具备前中远三层真实空间景深；严禁 3D 动画/CG/国漫渲染质感、严禁纸片背景。无字幕、无水印、无边框、无多余肢体。`,
          ]
            .filter(Boolean)
            .join('\n');
      const qwenNegative = refPlan.isDetailInsert
        ? [
            compiled.negative,
            '人脸，头部，全身，远处大殿，多只手，双掌重叠，多余手指，肢体嫁接，脚长手，错位四肢，3D动画，CG渲染，国漫风，塑料皮肤，拼图，字幕，水印',
          ]
            .filter(Boolean)
            .join('，')
        : [
            compiled.negative,
            '3D动画，CG渲染，国漫风，塑料皮肤，磨皮网红脸，分镜格，拼图，文字标签，字幕，水印，多余手指，五官漂移',
          ]
            .filter(Boolean)
            .join('，');

      emitProgress({
        taskId,
        category: 'comfy',
        progress: 18,
        message: `[镜 ${shot.index} · Shot ${subShotIndex + 1}] Qwen ${refPlan.isDetailInsert ? '微距特写' : '子机位锁脸'}关键帧生成中，参考图 ${referenceNames.length} 张`,
      });

      const qwenWorkflow = buildConsistentKeyframeWorkflow({
        prompt: qwenPrompt,
        negativePrompt: qwenNegative,
        width: qwenWidth,
        height: qwenHeight,
        seed,
        steps: 25,
        filenamePrefix: `cf_qwen_${shot.id}_sub${subShotIndex + 1}`,
        comfySettings: { ...settings.comfy, imageProfile: 'qwen_image21' },
        capabilities: qwenBibleCaps,
        referenceImageNames: referenceNames,
      });
      const qwenResult = await executeComfyWorkflow(
        settings.comfy.baseUrl,
        qwenWorkflow,
        outDir,
        baseName,
        (pct, msg) =>
          emitProgress({
            taskId,
            category: 'comfy',
            progress: pct,
            message: `[镜 ${shot.index} · Shot ${subShotIndex + 1}] ${msg}`,
          }),
        signal,
      );
      absOut = qwenResult.absPath;
    } else if (settings.sdLocal.enabled) {
      const refImageAbsPaths: string[] = [];
      if (!refPlan.isDetailInsert) {
        for (const cid of prioritizedCharIds.slice(0, 3)) {
          const ch = project.characters.find((c) => c.id === cid);
          if (ch?.referenceImagePath) {
            const abs = projectStore.resolveProjectAsset(project.id, ch.referenceImagePath);
            if (!refImageAbsPaths.includes(abs)) refImageAbsPaths.push(abs);
          }
        }
      }
      if (prevAnchorAbs && refImageAbsPaths.length < 4 && !refImageAbsPaths.includes(prevAnchorAbs)) {
        refImageAbsPaths.push(prevAnchorAbs);
      }
      const dims = getSdLocalDimensions(project.aspectRatio, false);
      absOut = await generateImageWithSdCli(
        settings,
        vramCoordinator,
        {
          prompt: refPlan.isDetailInsert
            ? `${subPromptText || compiled.positive}, extreme close-up macro insert shot, no face, no head, no full body, exact anatomy, single hand with five fingers, live-action 35mm film still`
            : `${subPromptText || compiled.positive}, live-action 35mm film still, matching ${prevAnchorLabel} spatial position, lighting, and costume`,
          negativePrompt: refPlan.isDetailInsert
            ? `${compiled.negative}, face, head, full body, extra hands, extra fingers, overlapping hands, merged limbs, 3d render, cgi, donghua`
            : `${compiled.negative}, 3d render, cgi, donghua, anime, plastic skin`,
          width: dims.width,
          height: dims.height,
          seed,
          outputPngPath: path.join(outDir, `${baseName}.png`),
          refImageAbsPaths,
        },
        (pct, msg) =>
          emitProgress({
            taskId,
            category: 'comfy',
            progress: pct,
            message: `[镜 ${shot.index} · Shot ${subShotIndex + 1}] ${msg}`,
          }),
        signal,
      );
    } else if (settings.comfy.enabled) {
      await vramCoordinator.acquireForComfy(settings);
      const caps = await ensureComfyCaps(settings, {
        autoStart: true,
        throwIfUnreachable: true,
      });
      let refImageName: string | undefined;
      if (prevAnchorAbs) {
        refImageName = await uploadImageToComfy(settings.comfy.baseUrl, prevAnchorAbs).catch(
          () => undefined,
        );
      }
      const wf = buildConsistentKeyframeWorkflow({
        prompt: `${subPromptText || compiled.positive}, live-action 35mm film still`,
        negativePrompt: `${compiled.negative}, 3d render, cgi, donghua, plastic skin`,
        width: compiled.aspectDimensions.width,
        height: compiled.aspectDimensions.height,
        seed,
        filenamePrefix: `cf_${shot.id}_sub${subShotIndex + 1}`,
        comfySettings: settings.comfy,
        capabilities: caps,
        refImageName,
      });
      const res = await executeComfyWorkflow(
        settings.comfy.baseUrl,
        wf,
        outDir,
        baseName,
        (pct, msg) =>
          emitProgress({
            taskId,
            category: 'comfy',
            progress: pct,
            message: `[镜 ${shot.index} · Shot ${subShotIndex + 1}] ${msg}`,
          }),
        signal,
      );
      absOut = res.absPath;
    } else {
      throw new Error('请先在「本地引擎」页开启内置生图 (FLUX.2-klein) 或 ComfyUI');
    }

    const relMedia = path
      .relative(projectStore.getProjectDir(project.id), absOut)
      .replace(/\\/g, '/');
    const nextShots = project.shots.map((item) => {
      if (item.id !== shotId) return item;
      const nextSubShots = (item.subShots ?? []).map((sb, idx) =>
        idx === subShotIndex ? { ...sb, keyframePath: relMedia } : sb,
      );
      return {
        ...item,
        subShots: nextSubShots,
        lastError: undefined,
      };
    });
    // 仅更新子机位 keyframePath，不修改 shot.activeTakeId（已有视频保持激活）。
    return projectStore.saveProject({ ...project, shots: nextShots });
  }

  ipcMain.handle(
    'workflow:generateShotMedia',
    async (_ev, projectId: string, shotId: string, mode: 'animatic' | 'keyframe' | 'video' | 'auto') => {
      const settings = await settingsStore.load();
      const project = await projectStore.getProject(projectId);
      const initialMessage =
        mode === 'video'
          ? '正在生成 AI 视频…'
          : mode === 'keyframe'
            ? '正在生成关键帧…'
            : '正在生成动态故事板…';
      const { taskId, controller } = registerTask('comfy', initialMessage);
      try {
        const saved = await renderOneShotInternal(
          project,
          shotId,
          mode,
          settings,
          taskId,
          controller.signal,
        );
        finishTask(taskId, 'comfy', '单镜新 Take 已保存');
        return saved;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '生成单镜失败';
        if (!controller.signal.aborted) {
          if (settings.comfy.enabled) cachedComfyCaps = null;
          await recordShotError(project, shotId, msg).catch(() => undefined);
        }
        finishTask(taskId, 'comfy', msg, msg);
        throw err;
      }
    },
  );

  ipcMain.handle(
    'workflow:generateSubShotKeyframe',
    async (_ev, projectId: string, shotId: string, subShotIndex: number) => {
      const settings = await settingsStore.load();
      const project = await projectStore.getProject(projectId);
      const { taskId, controller } = registerTask(
        'comfy',
        `正在生成子机位 [Shot ${subShotIndex + 1}] 锁脸关键帧…`,
      );
      try {
        const saved = await renderSubShotKeyframeInternal(
          project,
          shotId,
          subShotIndex,
          settings,
          taskId,
          controller.signal,
        );
        finishTask(taskId, 'comfy', `子机位 [Shot ${subShotIndex + 1}] 关键帧已更新`);
        return saved;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '生成子机位关键帧失败';
        finishTask(taskId, 'comfy', msg, msg);
        throw err;
      }
    },
  );

  ipcMain.handle(
    'workflow:generateBatchMedia',
    async (
      _ev,
      projectId: string,
      kind: 'keyframe_or_animatic' | 'video',
      options?: {
        videoScope?: 'missing_h3_native' | 'missing_video' | 'all';
        startShotId?: string;
        shotIds?: string[];
        autoAlignNativeDialogue?: boolean;
        autoGenerateMusic?: boolean;
        musicSegmentIds?: string[];
        includeSubShotKeyframes?: boolean;
      },
    ) => {
      const settings = await settingsStore.load();
      let project = await projectStore.getProject(projectId);
      const { taskId, controller } = registerTask(
        'comfy',
        kind === 'video' ? '正在批量生成 H3 视频…' : '正在批量生成分镜画面…',
      );
      let completed = 0;
      let failed = 0;
      let skipped = 0;
      let aligned = 0;
      let alignmentFailed = 0;
      let musicGenerated = 0;
      let musicFailed = 0;
      const warnings: string[] = [];
      const requestedStartIndex = options?.startShotId
        ? project.shots.findIndex((shot) => shot.id === options.startShotId)
        : -1;
      const startIndex = Math.max(0, requestedStartIndex);
      const onlyShotIds = options?.shotIds?.length ? new Set(options.shotIds) : undefined;
      const total = onlyShotIds
        ? project.shots.filter((shot, index) => index >= startIndex && onlyShotIds.has(shot.id)).length
        : Math.max(0, project.shots.length - startIndex);
      const scope = options?.videoScope ?? 'missing_h3_native';
      const generatedShotIds = new Set<string>();
      let processed = 0;
      const needsManagedComfyForVideo =
        kind === 'video' &&
        settings.comfy.enabled &&
        settings.comfy.videoProfile !== 'custom' &&
        (settings.comfy.videoProfile === 'minimax_h3' ||
          (settings.comfy.videoProfile === 'auto' &&
            project.pipeline?.kind === 'h3_file_pipeline'));

      try {
        if (needsManagedComfyForVideo) {
          emitProgress({
            taskId,
            category: 'comfy',
            progress: 1,
            message: '检查并启动本地 ComfyUI 运行时…',
          });
          const comfyCaps = await ensureComfyCaps(settings, {
            autoStart: true,
            throwIfUnreachable: true,
          });
          if (
            project.pipeline?.kind === 'h3_file_pipeline' &&
            settings.comfy.videoProfile !== 'custom' &&
            !comfyCaps?.h3Models?.ready
          ) {
            throw new Error(
              'ComfyUI 已连接，但未识别到完整的 MiniMax H3 节点/模型（FL2VA、Qwen3-VL 文本编码器或视频 VAE）。请在本地引擎页核对 runtime/comfyui 模型清单。',
            );
          }
        }

        for (let i = startIndex; i < project.shots.length; i++) {
          if (controller.signal.aborted) break;
          const shot = project.shots[i];
          if (onlyShotIds && !onlyShotIds.has(shot.id)) continue;
          processed += 1;
          const progress = Math.round(((processed - 1) / Math.max(1, total)) * 100);
          emitProgress({
            taskId,
            category: 'comfy',
            progress,
            message: `处理分镜 ${processed}/${total}：${shot.title}`,
          });

          if (kind === 'video') {
            const activeTake = shot.takes.find((take) => take.id === shot.activeTakeId);
            const mediaAbs = activeTake?.mediaPath
              ? projectStore.resolveProjectAsset(project.id, activeTake.mediaPath)
              : '';
            const fileExists = mediaAbs
              ? await fs.access(mediaAbs).then(() => true).catch(() => false)
              : false;
            const skipReason = batchVideoSkipReason(scope, activeTake, fileExists);
            if (skipReason) {
              skipped++;
              emitProgress({
                taskId,
                category: 'comfy',
                progress,
                message: `镜 ${shot.index} 已跳过：${skipReason}`,
              });
              continue;
            }
          }

          try {
            const targetMode =
              kind === 'video'
                ? 'video'
                : settings.sdLocal.enabled || settings.comfy.enabled
                  ? 'keyframe'
                  : 'animatic';
            project = await renderOneShotInternal(
              project,
              shot.id,
              targetMode,
              settings,
              taskId,
              controller.signal,
            );
            completed++;
            generatedShotIds.add(shot.id);

            if (
              kind === 'keyframe_or_animatic' &&
              targetMode === 'keyframe' &&
              options?.includeSubShotKeyframes === true &&
              !controller.signal.aborted
            ) {
              const latestShot = project.shots.find((item) => item.id === shot.id);
              const subCount = latestShot?.subShots?.length ?? 0;
              for (let subIdx = 1; subIdx < subCount; subIdx++) {
                if (controller.signal.aborted) break;
                try {
                  project = await renderSubShotKeyframeInternal(
                    project,
                    shot.id,
                    subIdx,
                    settings,
                    taskId,
                    controller.signal,
                  );
                } catch (subErr) {
                  const subMsg = subErr instanceof Error ? subErr.message : '未知错误';
                  warnings.push(`镜 ${shot.index} [Shot ${subIdx + 1}] 子关键帧失败：${subMsg}`);
                }
              }
            }

            if (kind === 'video' && options?.autoAlignNativeDialogue !== false) {
              const generatedShot = project.shots.find((item) => item.id === shot.id);
              const generatedTake = generatedShot?.takes.find(
                (take) => take.id === generatedShot.activeTakeId,
              );
              const hasSpokenLines = generatedShot
                ? getShotDialogueLines(generatedShot).some((line) => Boolean(line.text.trim()))
                : false;

              if (generatedTake?.nativeAudio && hasSpokenLines) {
                try {
                  const alignmentResult = await alignShotInternal(project, shot.id);
                  project = alignmentResult.project;
                  aligned++;
                  emitProgress({
                    taskId,
                    category: 'comfy',
                    progress,
                    message: `镜 ${shot.index} 已生成并对齐 ${alignmentResult.cueCount} 段字幕`,
                  });
                } catch (alignError) {
                  alignmentFailed++;
                  const warning = `镜 ${shot.index} 已生成，但自动字幕对齐失败：${
                    alignError instanceof Error ? alignError.message : '未知错误'
                  }`;
                  warnings.push(warning);
                  emitProgress({
                    taskId,
                    category: 'comfy',
                    progress,
                    message: warning,
                  });
                }
              }
            }
          } catch (err) {
            if (controller.signal.aborted) break;
            failed++;
            const message = err instanceof Error ? err.message : '未知错误';
            if (settings.comfy.enabled) cachedComfyCaps = null;
            project = await recordShotError(project, shot.id, message).catch(() => project);
            warnings.push(`镜 ${shot.index} 生成失败：${message}`);
            emitProgress({
              taskId,
              category: 'comfy',
              progress,
              message: `镜 ${shot.index} 失败：${message}`,
            });
          }
        }

        if (
          kind === 'video' &&
          options?.autoGenerateMusic &&
          !controller.signal.aborted
        ) {
          emitProgress({
            taskId,
            category: 'render',
            progress: 99,
            message: '视频阶段完成，开始按氛围计划生成本地配乐…',
          });
          try {
            const [repoRoot] = await Promise.all([resolvePipelineRepoRoot()]);
            const projectDir = projectStore.getProjectDir(projectId);
            const musicResult = await generateEpisodeMusicPlan({
              repoRoot,
              project,
              projectDir,
              libraryRoots: getProjectMusicLibraryRoots(project, projectDir),
              baseUrl: settings.comfy.baseUrl,
              checkpointName: settings.comfy.stableAudio?.checkpointName,
              textEncoderName: settings.comfy.stableAudio?.textEncoderName,
              steps: settings.comfy.stableAudio?.steps,
              cfg: settings.comfy.stableAudio?.cfg,
              maxDurationSec: settings.comfy.stableAudio?.maxDurationSec,
              segmentIds: options.musicSegmentIds,
              shotIdsFilter: onlyShotIds ?? (startIndex > 0 ? generatedShotIds : undefined),
              signal: controller.signal,
              saveProject: async (nextProject) => {
                project = await projectStore.saveProject(nextProject);
                return project;
              },
              emit: (message, progress) =>
                emitProgress({
                  taskId,
                  category: 'render',
                  progress: Math.max(0, Math.min(100, progress ?? 0)),
                  message,
                }),
            });
            project = musicResult.project;
            musicGenerated = musicResult.generated;
            musicFailed = musicResult.failed;
            warnings.push(...musicResult.warnings);
          } catch (musicError) {
            musicFailed += 1;
            warnings.push(
              `视频已完成，但自动配乐阶段失败：${
                musicError instanceof Error ? musicError.message : '未知错误'
              }`,
            );
          }
        }

        const summary =
          kind === 'video'
            ? `批量 H3 视频完成：生成 ${completed} 镜，跳过 ${skipped} 镜，失败 ${failed} 镜；字幕对齐 ${aligned} 镜${
                alignmentFailed ? `，${alignmentFailed} 镜待手动对齐` : ''
              }${
                options?.autoGenerateMusic
                  ? `；AI 配乐成功 ${musicGenerated} 段${musicFailed ? `，失败 ${musicFailed} 段` : ''}`
                  : ''
              }`
            : `批量画面完成：成功 ${completed} 镜，失败 ${failed} 镜`;
        finishTask(taskId, 'comfy', summary);
        return {
          project,
          completed,
          failed,
          skipped,
          aligned,
          alignmentFailed,
          musicGenerated,
          musicFailed,
          warnings,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '批量生成失败';
        finishTask(taskId, 'comfy', msg, msg);
        throw err;
      }
    },
  );

  ipcMain.handle(
    'workflow:importNativeVideos',
    async (
      _event,
      projectId: string,
      filePaths: string[],
      options?: { autoAlign?: boolean },
    ) => {
      let project = await projectStore.getProject(projectId);
      const { taskId } = registerTask('comfy', '正在批量导入 H3 原生视频…');
      let imported = 0;
      let aligned = 0;
      let failed = 0;
      const warnings: string[] = [];

      try {
        for (let fileIndex = 0; fileIndex < filePaths.length; fileIndex++) {
          const sourcePath = filePaths[fileIndex];
          const fileName = path.basename(sourcePath);
          emitProgress({
            taskId,
            category: 'comfy',
            progress: Math.round((fileIndex / Math.max(1, filePaths.length)) * 100),
            message: `导入 ${fileIndex + 1}/${filePaths.length}：${fileName}`,
          });

          try {
            if (!/\.(mp4|mov|webm|mkv)$/i.test(sourcePath)) {
              throw new Error('不是支持的视频文件');
            }
            const shotIndex = matchShotIndexFromMediaPath(sourcePath);
            if (!shotIndex) {
              throw new Error('无法从 sXX 目录名或文件名识别镜号');
            }
            const shot = project.shots.find((item) => item.index === shotIndex);
            if (!shot) {
              throw new Error(`工程中不存在第 ${shotIndex} 镜`);
            }

            const relMedia = await projectStore.importFileToProject(
              projectId,
              'h3-media',
              sourcePath,
              `${shot.id}-h3-native`,
            );
            const take: ShotTake = {
              id: `take_h3_import_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
              createdAt: new Date().toISOString(),
              kind: 'video',
              mediaPath: relMedia,
              seed: 0,
              engineUsed: 'local_h3_native_batch_import',
              promptSnapshot: `批量导入 H3 原生声画文件：${fileName}`,
              nativeAudio: true,
              usage: 'imported',
            };
            project = await projectStore.saveProject(projectStore.addShotTake(project, shot.id, take));
            imported++;

            if (options?.autoAlign !== false && getShotDialogueLines(shot).some((line) => line.text.trim())) {
              try {
                const alignmentResult = await alignShotInternal(project, shot.id);
                project = alignmentResult.project;
                aligned++;
              } catch (alignError) {
                warnings.push(
                  `镜 ${shot.index} 已导入，但自动对齐失败：${
                    alignError instanceof Error ? alignError.message : '未知错误'
                  }`,
                );
              }
            }
          } catch (error) {
            failed++;
            const message = error instanceof Error ? error.message : '未知错误';
            warnings.push(`${fileName} 导入失败：${message}`);
          }
        }

        finishTask(
          taskId,
          'comfy',
          `H3 文件导入完成：${imported} 个，字幕对齐 ${aligned} 个，失败 ${failed} 个`,
        );
        return { project, imported, aligned, failed, warnings };
      } catch (error) {
        const message = error instanceof Error ? error.message : '批量导入失败';
        finishTask(taskId, 'comfy', message, message);
        throw error;
      }
    },
  );

  ipcMain.handle(
    'workflow:syncNativeMasters',
    async (
      _event,
      projectId: string,
      options?: { autoAlign?: boolean },
    ): Promise<{
      project: DramaProject;
      rootDir: string;
      videoCount: number;
      matched: number;
      registered: number;
      reused: number;
      aligned: number;
      alignmentFailed: number;
      archived: number;
      warnings: string[];
      shots: Array<{
        shotIndex: number;
        shotId: string;
        status: 'registered' | 'reused' | 'aligned' | 'skipped';
        mediaLabel: string;
        cueCount?: number;
      }>;
    }> => {
      const autoAlign = options?.autoAlign !== false;
      let project = await projectStore.getProject(projectId);
      const { taskId } = registerTask('comfy', '正在同步固定目录中的 H3 母带…');
      const warnings: string[] = [];
      const syncedShots: Array<{
        shotIndex: number;
        shotId: string;
        status: 'registered' | 'reused' | 'aligned' | 'skipped';
        mediaLabel: string;
        cueCount?: number;
      }> = [];

      let registered = 0;
      let reused = 0;
      let aligned = 0;
      let alignmentFailed = 0;
      let alignmentUnavailable = 0;
      let archivedCount = 0;
      let videoCount = 0;
      let matched = 0;

      const mediaRoot = project.pipeline?.mediaRoot
        ? path.resolve(project.pipeline.mediaRoot)
        : projectStore.resolveProjectAsset(projectId, 'h3-media');
      const syncHierarchy = getActiveHierarchy(project);
      const episodeScopeKey = h3EpisodeScopeKey({
        seasonNumber: syncHierarchy.season.seasonNumber,
        episodeNumber: syncHierarchy.episode.episodeNumber,
        episodeId: syncHierarchy.episode.id,
      });
      const renderRelativeRoot = h3ScopedMediaPath(
        `h3-media/${H3_NATIVE_RENDER_DIR}`,
        episodeScopeKey,
      );
      const candidateRoots = episodeScopeKey
        ? [
            path.join(mediaRoot, H3_NATIVE_RENDER_DIR, episodeScopeKey),
            projectStore.resolveProjectAsset(projectId, renderRelativeRoot),
          ].filter((value, index, all) => all.indexOf(value) === index)
        : [
            path.join(mediaRoot, H3_NATIVE_RENDER_DIR),
            projectStore.resolveProjectAsset(projectId, `h3-media/${H3_NATIVE_RENDER_DIR}`),
          ].filter((value, index, all) => all.indexOf(value) === index);

      let rootDir = candidateRoots[0] ?? mediaRoot;
      for (const candidateRoot of candidateRoots) {
        const stat = await fs.stat(candidateRoot).catch(() => null);
        if (stat?.isDirectory()) {
          rootDir = candidateRoot;
          break;
        }
      }

      async function listVideos(dir: string, depth: number): Promise<Array<{
        absPath: string;
        sizeBytes: number;
        mtimeMs: number;
      }>> {
        if (depth > 6) return [];
        const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
        const files: Array<{ absPath: string; sizeBytes: number; mtimeMs: number }> = [];
        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (!['_work', 'node_modules', '.git', H3_MANAGED_MASTER_DIR].includes(entry.name)) {
              files.push(...(await listVideos(fullPath, depth + 1)));
            }
          } else if (entry.isFile() && /\.(mp4|mov|webm|mkv)$/i.test(entry.name)) {
            const stat = await fs.stat(fullPath);
            files.push({ absPath: fullPath, sizeBytes: stat.size, mtimeMs: stat.mtimeMs });
          }
        }
        return files;
      }

      async function readAlignment(filePath: string): Promise<
        | {
            provider?: string;
            language?: string;
            alignedAt?: string;
            durationSec?: number;
            cues?: ShotTake['dialogueAlignment'] extends infer T
              ? T extends { cues: infer C }
                ? C
                : never
              : never;
          }
        | undefined
      > {
        try {
          const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
          if (Array.isArray(parsed?.cues) && parsed.cues.length > 0) return parsed;
        } catch {
          // 无有效 sidecar 时走 ASR。
        }
        return undefined;
      }

      function activateTake(
        current: DramaProject,
        shotId: string,
        takeId: string,
      ): { project: DramaProject; archived: number } {
        let archived = 0;
        const next: DramaProject = {
          ...current,
          shots: current.shots.map((shot) => {
            if (shot.id !== shotId) return shot;
            return {
              ...shot,
              status: 'ready' as const,
              lastError: undefined,
              activeTakeId: takeId,
              takes: shot.takes.map((take) => {
                if (take.id === takeId) return { ...take, archived: false };
                if (take.kind !== 'video' || take.archived) return take;
                archived++;
                return { ...take, archived: true };
              }),
            };
          }),
        };
        return { project: next, archived };
      }

      async function sameRealFile(a: string, b: string): Promise<boolean> {
        const realA = await fs.realpath(a).catch(() => path.resolve(a));
        const realB = await fs.realpath(b).catch(() => path.resolve(b));
        return realA.toLowerCase() === realB.toLowerCase();
      }

      try {
        const rootStat = await fs.stat(rootDir).catch(() => null);
        if (!rootStat?.isDirectory()) {
          finishTask(taskId, 'comfy', '未发现固定 H3 母带目录');
          return {
            project,
            rootDir,
            videoCount,
            matched,
            registered,
            reused,
            aligned,
            alignmentFailed,
            archived: archivedCount,
            warnings: [`固定目录不存在：${rootDir}`],
            shots: [],
          };
        }

        const files = await listVideos(rootDir, 0);
        videoCount = files.length;
        const selection = chooseNativeVideoCandidates(files);
        const candidates = selection.candidates.filter(
          (candidate) =>
            isEligibleH3MasterCandidate(candidate) &&
            candidate.shotIndex <= project.shots.length,
        );
        matched = candidates.length;

        for (let i = 0; i < candidates.length; i++) {
          const candidate = candidates[i];
          const shot = project.shots.find((item) => item.index === candidate.shotIndex);
          if (!shot) continue;
          const label = path.relative(rootDir, candidate.absPath).replace(/\\/g, '/');
          emitProgress({
            taskId,
            category: 'comfy',
            progress: Math.round((i / Math.max(1, candidates.length)) * 100),
            message: `同步镜 ${shot.index}：${label}`,
          });

          try {
            let sourceAlignmentPath = alignmentSidecarPaths(candidate.absPath)[0];
            let sourceAlignment:
              | Awaited<ReturnType<typeof readAlignment>>
              | undefined;
            for (const sidecarPath of alignmentSidecarPaths(candidate.absPath)) {
              const parsed = await readAlignment(sidecarPath);
              if (parsed) {
                sourceAlignment = parsed;
                sourceAlignmentPath = sidecarPath;
                break;
              }
            }
            const reportPath = candidate.absPath.replace(/\.[^.]+$/, '-report.json');
            const report = JSON.parse(await fs.readFile(reportPath, 'utf8').catch(() => 'null')) as
              | { seed?: number; prompt?: string }
              | null;

            let targetTakeId: string | undefined;
            let mode: 'registered' | 'reused' = 'registered';
            let mediaLabel = label;
            let initialCueCount = sourceAlignment?.cues?.length ?? 0;

            // 已注册且指向同一源文件：幂等复用，不产生重复版本。
            for (const take of shot.takes) {
              if (take.kind !== 'video' || !take.mediaPath) continue;
              const takeAbs = projectStore.resolveProjectAsset(projectId, take.mediaPath);
              if (await sameRealFile(takeAbs, candidate.absPath)) {
                targetTakeId = take.id;
                mode = 'reused';
                mediaLabel = take.mediaPath;
                initialCueCount = take.dialogueAlignment?.cues.length ?? initialCueCount;
                break;
              }
            }

            const managedRelativeDir = h3ScopedMediaPath(
              `h3-media/${H3_MANAGED_MASTER_DIR}`,
              episodeScopeKey,
              h3ShotFolderName(shot.index),
            );
            const targetDir = projectStore.resolveProjectAsset(projectId, managedRelativeDir);
            await fs.mkdir(targetDir, { recursive: true });

            let version = 1;
            let targetAbs = '';
            if (!targetTakeId) {
              while (version < 1000) {
                const versionedPath = path.join(targetDir, `h3-native-v${version}.mp4`);
                const stat = await fs.stat(versionedPath).catch(() => null);
                if (!stat) {
                  targetAbs = versionedPath;
                  break;
                }
                if (stat.size === candidate.sizeBytes) {
                  targetAbs = versionedPath;
                  break;
                }
                version++;
              }

              const targetRel = path
                .relative(projectStore.getProjectDir(projectId), targetAbs)
                .replace(/\\/g, '/');
              const existingManagedTake = shot.takes.find(
                (take) => take.kind === 'video' && take.mediaPath === targetRel,
              );

              if (existingManagedTake) {
                targetTakeId = existingManagedTake.id;
                mode = 'reused';
                mediaLabel = targetRel;
                initialCueCount =
                  existingManagedTake.dialogueAlignment?.cues.length ?? initialCueCount;
              } else {
                const targetExists = await fs
                  .access(targetAbs)
                  .then(() => true)
                  .catch(() => false);
                if (!targetExists) {
                  try {
                    await fs.link(candidate.absPath, targetAbs);
                  } catch {
                    await fs.copyFile(candidate.absPath, targetAbs);
                  }
                }

                const targetAlignmentPath = alignmentSidecarPaths(targetAbs)[0];
                let targetAlignment:
                  | Awaited<ReturnType<typeof readAlignment>>
                  | undefined;
                for (const sidecarPath of alignmentSidecarPaths(targetAbs)) {
                  const parsed = await readAlignment(sidecarPath);
                  if (parsed) {
                    targetAlignment = parsed;
                    break;
                  }
                }
                if (!targetAlignment && sourceAlignment) {
                  await fs
                    .copyFile(sourceAlignmentPath, targetAlignmentPath)
                    .catch(() => undefined);
                }
                const alignment = targetAlignment ?? sourceAlignment;
                const isFinal = /final|768\s*[x×]\s*1344|20steps?/i.test(candidate.absPath);
                const relMedia = path
                  .relative(projectStore.getProjectDir(projectId), targetAbs)
                  .replace(/\\/g, '/');

                const take: ShotTake = {
                  id: `take_h3_master_s${shot.index}_v${version}_${crypto
                    .randomBytes(2)
                    .toString('hex')}`,
                  createdAt: new Date().toISOString(),
                  kind: 'video',
                  mediaPath: relMedia,
                  seed: report?.seed ?? 0,
                  engineUsed: 'local_h3_native_master_sync',
                  promptSnapshot: report?.prompt || `固定 H3 母带目录同步：${label}`,
                  nativeAudio: true,
                  generationProfile: isFinal ? 'final' : 'draft',
                  usage: 'candidate',
                  dialogueAlignment: alignment?.cues?.length
                    ? (alignment as ShotTake['dialogueAlignment'])
                    : undefined,
                  h3Generation: {
                    sourceLabel: label,
                    importedAt: new Date().toISOString(),
                    warnings: [],
                  },
                };

                project = projectStore.addShotTake(project, shot.id, take);
                targetTakeId = take.id;
                mediaLabel = relMedia;
                initialCueCount = alignment?.cues?.length ?? 0;
                registered++;
              }
            }

            if (!targetTakeId) throw new Error('母带 take 创建失败');
            if (mode === 'reused') reused++;

            const currentShotBeforeActivation = project.shots.find((item) => item.id === shot.id);
            const currentVideoTake = currentShotBeforeActivation?.takes.find(
              (take) =>
                take.id === currentShotBeforeActivation.activeTakeId &&
                take.kind === 'video' &&
                Boolean(take.mediaPath),
            );
            let currentMtimeMs: number | undefined;
            let currentSizeBytes: number | undefined;
            let currentFileExists: boolean | undefined;
            let currentAbs = '';
            if (currentVideoTake?.mediaPath) {
              currentAbs = projectStore.resolveProjectAsset(
                projectId,
                currentVideoTake.mediaPath,
              );
              const currentStat = await fs.stat(currentAbs).catch(() => null);
              currentFileExists = Boolean(currentStat);
              currentMtimeMs = currentStat?.mtimeMs;
              currentSizeBytes = currentStat?.size;
            }

            const shouldActivateTarget =
              !currentVideoTake ||
              targetTakeId === currentVideoTake.id ||
              shouldActivateDiscoveredH3Take({
                candidateLabel: label,
                candidateSizeBytes: candidate.sizeBytes,
                candidateMtimeMs: candidate.mtimeMs,
                candidateHasAlignment: initialCueCount > 0,
                currentLabel:
                  currentVideoTake.h3Generation?.sourceLabel ?? currentVideoTake.mediaPath,
                currentSizeBytes,
                currentMtimeMs,
                currentHasAlignment:
                  (currentVideoTake.dialogueAlignment?.cues.length ?? 0) > 0,
                currentFileExists,
              });

            if (!shouldActivateTarget && currentVideoTake) {
              let retainedAlignment: ShotTake['dialogueAlignment'] | undefined =
                currentVideoTake.dialogueAlignment?.cues.length
                  ? currentVideoTake.dialogueAlignment
                  : undefined;
              if (!retainedAlignment && currentAbs) {
                for (const sidecarPath of alignmentSidecarPaths(currentAbs)) {
                  const parsed = await readAlignment(sidecarPath);
                  if (parsed?.cues?.length) {
                    retainedAlignment = parsed as ShotTake['dialogueAlignment'];
                    break;
                  }
                }
              }

              project = await projectStore.saveProject({
                ...project,
                shots: project.shots.map((item) => {
                  if (item.id !== shot.id) return item;
                  return {
                    ...item,
                    status: 'ready' as const,
                    lastError: undefined,
                    activeTakeId: currentVideoTake.id,
                    takes: item.takes.map((take) => {
                      if (take.id === targetTakeId) {
                        return { ...take, archived: true, usage: 'candidate' as const };
                      }
                      if (take.id === currentVideoTake.id) {
                        return {
                          ...take,
                          archived: false,
                          ...(retainedAlignment ? { dialogueAlignment: retainedAlignment } : {}),
                        };
                      }
                      return take;
                    }),
                  };
                }),
              });
              syncedShots.push({
                shotIndex: shot.index,
                shotId: shot.id,
                status: 'skipped',
                mediaLabel: `${mediaLabel}（保留当前活动版本）`,
                cueCount: currentVideoTake.dialogueAlignment?.cues.length ?? 0,
              });
              continue;
            }

            const activated = activateTake(project, shot.id, targetTakeId);
            project = await projectStore.saveProject(activated.project);
            archivedCount += activated.archived;

            let cueCount = initialCueCount;
            const hasDialogue = getShotDialogueLines(shot).some((line) => line.text.trim());
            const activeShot = project.shots.find((item) => item.id === shot.id);
            const activeTake = activeShot?.takes.find(
              (take) => take.id === activeShot?.activeTakeId,
            );

            // 复用已接入 take 时，也要把源文件同名 sidecar 补到托管媒体旁并写回工程，
            // 否则第二次同步会把已有 ASR 结果误判为“未对齐”并重新请求云端识别。
            if (activeTake && cueCount === 0) {
              const takeMediaAbs = activeTake.mediaPath
                ? projectStore.resolveProjectAsset(projectId, activeTake.mediaPath)
                : targetAbs;
              const takeAlignmentCandidates = takeMediaAbs
                ? alignmentSidecarPaths(takeMediaAbs)
                : [];
              const takeAlignmentPath = takeAlignmentCandidates[0] ?? '';

              let persistedAlignment:
                | Awaited<ReturnType<typeof readAlignment>>
                | undefined;
              for (const sidecarPath of takeAlignmentCandidates) {
                const parsed = await readAlignment(sidecarPath);
                if (parsed) {
                  persistedAlignment = parsed;
                  break;
                }
              }

              if (takeAlignmentPath && sourceAlignment && !persistedAlignment) {
                await fs.copyFile(sourceAlignmentPath, takeAlignmentPath).catch(() => undefined);
                persistedAlignment = await readAlignment(takeAlignmentPath);
              }
              const reusableAlignment: ShotTake['dialogueAlignment'] | undefined =
                activeTake.dialogueAlignment?.cues.length
                  ? activeTake.dialogueAlignment
                  : persistedAlignment && persistedAlignment.cues?.length
                    ? (persistedAlignment as ShotTake['dialogueAlignment'])
                    : sourceAlignment && sourceAlignment.cues?.length
                      ? (sourceAlignment as ShotTake['dialogueAlignment'])
                      : undefined;

              if (reusableAlignment?.cues.length) {
                project = await projectStore.saveProject({
                  ...project,
                  shots: project.shots.map((item) => {
                    if (item.id !== shot.id) return item;
                    return {
                      ...item,
                      takes: item.takes.map((take) =>
                        take.id === targetTakeId
                          ? { ...take, dialogueAlignment: reusableAlignment }
                          : take,
                      ),
                    };
                  }),
                });
                cueCount = reusableAlignment.cues.length;
              }
            }

            if (cueCount > 0) {
              aligned++;
              syncedShots.push({
                shotIndex: shot.index,
                shotId: shot.id,
                status: 'aligned',
                mediaLabel,
                cueCount,
              });
            } else if (autoAlign && hasDialogue && activeTake?.nativeAudio) {
              try {
                const alignmentResult = await alignShotInternal(project, shot.id);
                project = alignmentResult.project;
                cueCount = alignmentResult.cueCount;
                aligned++;
                syncedShots.push({
                  shotIndex: shot.index,
                  shotId: shot.id,
                  status: 'aligned',
                  mediaLabel,
                  cueCount,
                });
              } catch (alignError) {
                alignmentFailed++;
                if (alignError instanceof MediaKitCliUnavailableError) {
                  alignmentUnavailable++;
                } else {
                  const message = alignError instanceof Error ? alignError.message : '未知错误';
                  warnings.push(`镜 ${shot.index} 字幕对齐失败：${message}`);
                }
                syncedShots.push({
                  shotIndex: shot.index,
                  shotId: shot.id,
                  status: mode,
                  mediaLabel,
                });
              }
            } else {
              syncedShots.push({
                shotIndex: shot.index,
                shotId: shot.id,
                status: 'skipped',
                mediaLabel,
                cueCount: 0,
              });
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : '未知错误';
            warnings.push(`镜 ${candidate.shotIndex} 同步失败：${message}`);
          }
        }

        if (alignmentUnavailable > 0) {
          warnings.unshift(
            `字幕自动对齐组件暂不可用，${alignmentUnavailable} 个已接入母带可稍后在“声画剪辑”页手动对齐；不影响视频接入和无字幕粗剪。`,
          );
        }

        finishTask(
          taskId,
          'comfy',
          `H3 母带同步完成：接入 ${registered} 镜，复用 ${reused} 镜，字幕 ${aligned} 镜`,
        );
        return {
          project,
          rootDir,
          videoCount,
          matched,
          registered,
          reused,
          aligned,
          alignmentFailed,
          archived: archivedCount,
          warnings,
          shots: syncedShots,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'H3 母带同步失败';
        finishTask(taskId, 'comfy', message, message);
        throw error;
      }
    },
  );

  async function synthShotVoiceInternal(
    project: DramaProject,
    shotId: string,
    settings: EngineSettings,
    targetLineId?: string,
    abortSignal?: AbortSignal,
  ): Promise<DramaProject> {
    abortSignal?.throwIfAborted();
    const shot = project.shots.find((s) => s.id === shotId);
    if (!shot) return project;
    const lines = getShotDialogueLines(shot);
    if (lines.length === 0) return project;
    const activeTake = shot.takes.find((t) => t.id === shot.activeTakeId);
    const hasActiveNativeBed = Boolean(
      activeTake &&
        (getShotAudioOverride(activeTake) ||
          takeUsesNativeAudio(activeTake, project.editConfig, project.pipeline?.kind)),
    );
    const nextVoiceSource = resolveSynthesizedVoiceSource(hasActiveNativeBed);

    const updatedLines: ShotDialogueLine[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.text.trim() || (targetLineId && line.id !== targetLineId)) {
        updatedLines.push(line);
        continue;
      }

      abortSignal?.throwIfAborted();
      const char = project.characters.find(
        (c) => c.id === line.speakerId || c.name === line.speakerName,
      );
      const lockedVoice = char ? resolveCharacterLockedVoice(char) : null;
      const outRel = `audio/${shot.id}_${line.id}_${Date.now().toString(36)}.wav`;
      const outAbs = projectStore.resolveProjectAsset(project.id, outRel);
      const refAudioAbsPath = char?.voice.refAudioPath
        ? projectStore.resolveProjectAsset(project.id, char.voice.refAudioPath)
        : undefined;

      const res = await synthesizeSpeech(
        settings,
        {
          text: line.text,
          speakerId: lockedVoice
            ? lockedVoice.speakerId
            : line.speakerId === 'narrator'
              ? 'cn_narrator_epic'
              : line.speakerId,
          gender: lockedVoice ? lockedVoice.gender : 'male',
          ageGroup: lockedVoice ? lockedVoice.ageGroup : undefined,
          rate: char?.voice.rate ?? 1.0,
          emotion: line.emotion ?? char?.voice.defaultEmotion ?? 'neutral',
          refAudioAbsPath,
        },
        outAbs,
        vramCoordinator,
        abortSignal,
      );

      updatedLines.push({
        ...line,
        voiceSource: nextVoiceSource,
        audioPath: outRel,
        audioDurationSec: Number(res.durationSec.toFixed(2)),
      });
    }

    const speechTotalSec =
      updatedLines.reduce(
        (acc, l) => acc + (l.audioDurationSec ?? Math.max(1.8, l.text.length / 4.2)),
        0,
      ) +
      Math.max(0, updatedLines.length - 1) * 0.28 +
      0.5;

    const nextShots = project.shots.map((s) =>
      s.id !== shotId
        ? s
        : syncShotDialogueFields(
            {
              ...s,
              durationSec: Math.max(s.durationSec, Number(speechTotalSec.toFixed(1))),
            },
            updatedLines,
          ),
    );

    return projectStore.saveProject({ ...project, shots: nextShots });
  }

  ipcMain.handle(
    'workflow:synthShotVoice',
    async (_ev, projectId: string, shotId: string, lineId?: string) => {
      const settings = await settingsStore.load();
      const project = await projectStore.getProject(projectId);
      const { taskId, controller } = registerTask(
        'tts',
        lineId ? '正在重配单句台词...' : '正在合成单镜角色配音...',
      );
      try {
        const saved = await synthShotVoiceInternal(
          project,
          shotId,
          settings,
          lineId,
          controller.signal,
        );
        finishTask(taskId, 'tts', '配音合成完成并已对齐时长');
        return saved;
      } catch (err) {
        if (controller.signal.aborted) {
          finishTask(taskId, 'tts', '配音合成已取消');
          throw new Error('配音合成已取消');
        }
        const msg = err instanceof Error ? err.message : '配音失败';
        finishTask(taskId, 'tts', msg, msg);
        throw err;
      }
    },
  );

  ipcMain.handle('workflow:synthBatchVoices', async (_ev, projectId: string) => {
    const settings = await settingsStore.load();
    let project = await projectStore.getProject(projectId);
    const { taskId, controller } = registerTask('tts', '批量合成全剧角色配音...');
    let completed = 0;
    let failed = 0;
    try {
      const speakingShots = project.shots.filter((s) => getShotDialogueLines(s).some((l) => Boolean(l.text.trim())));
      for (let i = 0; i < speakingShots.length; i++) {
        if (controller.signal.aborted) break;
        const shot = speakingShots[i];
        emitProgress({
          taskId,
          category: 'tts',
          progress: Math.round((i / Math.max(1, speakingShots.length)) * 100),
          message: `配音合成 (${i + 1}/${speakingShots.length})：${shot.dialogue?.speakerName}`,
        });
        try {
          project = await synthShotVoiceInternal(
            project,
            shot.id,
            settings,
            undefined,
            controller.signal,
          );
          completed++;
        } catch (err) {
          if (controller.signal.aborted) {
            finishTask(taskId, 'tts', `批量配音已取消：已完成 ${completed} 镜`);
            return { project, completed, failed, cancelled: true };
          }
          failed++;
        }
      }
      finishTask(taskId, 'tts', `批量配音完成：成功 ${completed} 条`);
      return { project, completed, failed };
    } catch (err) {
      if (controller.signal.aborted) {
        finishTask(taskId, 'tts', '批量配音已取消');
        throw new Error('批量配音已取消');
      }
      const msg = err instanceof Error ? err.message : '批量配音失败';
      finishTask(taskId, 'tts', msg, msg);
      throw err;
    }
  });

  ipcMain.handle(
    'workflow:autoProduceDrama',
    async (
      _ev,
      projectId: string,
      blueprintInput?: GenerateBlueprintInput,
      options?: { generateVideo?: boolean },
    ) => {
      const settings = await settingsStore.load();
      let project = await projectStore.getProject(projectId);
      const shouldGenVideo =
        (options?.generateVideo ?? settings.videoLocal.enabled) &&
        (settings.videoLocal.enabled || settings.comfy.enabled);
      const totalStages = shouldGenVideo ? 5 : 4;
      const { taskId, controller } = registerTask(
        'comfy',
        shouldGenVideo
          ? '启动全自动制片流水线（剧本 → 定妆照 → 锁脸分镜 → 配音定长 → AI剧集动画）...'
          : '启动全自动制片流水线（剧本 → 定妆照 → 场景照 → 锁脸分镜 → 配音）...',
      );

      try {
        // 1. Optional LLM Blueprint generation
        if (blueprintInput) {
          emitProgress({
            taskId,
            category: 'llm',
            progress: 5,
            message: `1/${totalStages} AI 导演正在撰写商业剧本与分镜...`,
          });
          const bp = await generateBlueprintAndBible(
            settings,
            project,
            blueprintInput,
            vramCoordinator,
            controller.signal,
          );
          const syncedBp = applyActiveEpisodeContent(pruneDanglingAssetRefs(bp.project), {
            scriptSummary: bp.project.scriptSummary,
            shots: bp.project.shots,
          });
          project = await projectStore.saveProject(syncedBp);
        }

        // 2. Generate all character portraits & location reference sheets
        const bibleTotal = project.characters.length + project.locations.length;
        let bibleDone = 0;
        for (const ch of project.characters) {
          if (controller.signal.aborted) break;
          emitProgress({
            taskId,
            category: 'comfy',
            progress: 12 + Math.round((bibleDone / Math.max(1, bibleTotal)) * 18),
            message: `2/${totalStages} 生成角色定妆照：${ch.name}`,
          });
          project = await generateCharSheetInternal(
            project,
            ch.id,
            'auto',
            settings,
            taskId,
            controller.signal,
          );
          bibleDone++;
        }
        for (const loc of project.locations) {
          if (controller.signal.aborted) break;
          emitProgress({
            taskId,
            category: 'comfy',
            progress: 12 + Math.round((bibleDone / Math.max(1, bibleTotal)) * 18),
            message: `2/${totalStages} 生成场景母图：${loc.name}`,
          });
          project = await generateLocSheetInternal(
            project,
            loc.id,
            'auto',
            settings,
            taskId,
            controller.signal,
          );
          bibleDone++;
        }

        // 3. Generate all reference-locked storyboard keyframes
        for (let i = 0; i < project.shots.length; i++) {
          if (controller.signal.aborted) break;
          const shot = project.shots[i];
          emitProgress({
            taskId,
            category: 'comfy',
            progress: 30 + Math.round((i / Math.max(1, project.shots.length)) * (shouldGenVideo ? 22 : 50)),
            message: `3/${totalStages} 生成锁脸分镜图 (${i + 1}/${project.shots.length})：${shot.title}`,
          });
          project = await renderOneShotInternal(
            project,
            shot.id,
            'auto',
            settings,
            taskId,
            controller.signal,
          );
        }

        // 4. Synthesize dialogue voices BEFORE video generation so each shot's video length matches real speech duration
        const speakingShots = project.shots.filter((s) => getShotDialogueLines(s).some((l) => Boolean(l.text.trim())));
        for (let i = 0; i < speakingShots.length; i++) {
          if (controller.signal.aborted) break;
          const shot = speakingShots[i];
          emitProgress({
            taskId,
            category: 'tts',
            progress: (shouldGenVideo ? 52 : 80) + Math.round((i / Math.max(1, speakingShots.length)) * 16),
            message: `4/${totalStages} 合成角色配音 (${i + 1}/${speakingShots.length})：${shot.dialogue?.speakerName}`,
          });
          project = await synthShotVoiceInternal(project, shot.id, settings);
        }
        if (shouldGenVideo) {
          await vramCoordinator.stopQwenTtsServer();
        }

        // 5. Optional Stage: Upgrade every keyframe into real Wan2.2-I2V-A14B animated drama video
        let videoCount = 0;
        if (shouldGenVideo) {
          for (let i = 0; i < project.shots.length; i++) {
            if (controller.signal.aborted) break;
            const shot = project.shots[i];
            emitProgress({
              taskId,
              category: 'comfy',
              progress: 68 + Math.round((i / Math.max(1, project.shots.length)) * 31),
              message: `5/${totalStages} AI 剧集动画生成 (${i + 1}/${project.shots.length})：${shot.title}`,
            });
            project = await renderOneShotInternal(
              project,
              shot.id,
              'video',
              settings,
              taskId,
              controller.signal,
            );
            videoCount++;
          }
        }

        const summary = shouldGenVideo
          ? `全自动制片完成！已生成 ${project.characters.length} 张定妆照、${project.locations.length} 张场景照、${videoCount} 段 AI 动画分镜与 ${speakingShots.length} 段配音。`
          : `全自动制片完成！已生成 ${project.characters.length} 张定妆照、${project.locations.length} 张场景照、${project.shots.length} 镜画面与 ${speakingShots.length} 段配音。`;
        finishTask(taskId, 'comfy', summary);
        return { project, summary };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '全自动制片失败';
        finishTask(taskId, 'comfy', msg, msg);
        throw err;
      }
    },
  );

  async function produceSingleEpisodeInternal(
    sourceProjectId: string,
    input: {
      seasonNumber: number;
      episodeNumber: number;
      totalEpisodes: number;
      episodeTitle?: string;
      episodeIdea?: string;
      autoProduceMode: AutoProduceMode;
    },
    settings: EngineSettings,
    taskId: string,
    signal: AbortSignal,
    progressBase = 0,
    progressSpan = 96,
  ): Promise<{ project: DramaProject; summary: string }> {
    const source = await projectStore.getProject(sourceProjectId);
    const targetSeason = source.seasons?.find((s) => s.seasonNumber === input.seasonNumber);
    const targetPlan =
      targetSeason?.episodes.find((p) => p.episodeNumber === input.episodeNumber) ??
      source.series?.episodePlans.find((p) => p.episodeNumber === input.episodeNumber);
    const prevPlan =
      targetSeason?.episodes.find((p) => p.episodeNumber === input.episodeNumber - 1) ??
      source.series?.episodePlans.find((p) => p.episodeNumber === input.episodeNumber - 1);
    const epTitle = input.episodeTitle?.trim() || targetPlan?.title || `第${input.episodeNumber}集`;
    const epIdea =
      input.episodeIdea?.trim() || targetPlan?.hookSummary || source.logline || source.scriptSummary;

    const stepPct = (offset: number) => Math.min(99, Math.round(progressBase + offset * progressSpan));

    let epProject = await projectStore.upsertEpisodeInProject(sourceProjectId, {
      seasonNumber: input.seasonNumber,
      episodeNumber: input.episodeNumber,
      totalEpisodes: input.totalEpisodes,
      episodeTitle: epTitle,
      episodeIdea: epIdea,
      switchTo: true,
    });
    const activeLocIds = getActiveHierarchy(epProject).episode.locationIds;

    emitProgress({
      taskId,
      category: 'llm',
      progress: stepPct(0.05),
      message: `S${input.seasonNumber}E${input.episodeNumber}《${epTitle}》：编排分镜剧本...`,
    });
    const sbRes = await generateEpisodeStoryboardFromSeries(
      settings,
      epProject,
      {
        seasonNumber: input.seasonNumber,
        episodeNumber: input.episodeNumber,
        totalEpisodes: input.totalEpisodes,
        episodeTitle: epTitle,
        episodeIdea: epIdea,
        prevCliffhanger: prevPlan?.cliffhanger,
        preferredLocationIds: activeLocIds,
      },
      vramCoordinator,
      signal,
    );
    epProject = await projectStore.saveProject(
      applyActiveEpisodeContent(sbRes.project, {
        scriptSummary: sbRes.project.scriptSummary,
        shots: sbRes.project.shots,
        status: 'drafted',
      }),
    );

    const runKeyframesAndVoice =
      input.autoProduceMode === 'keyframes_and_voice' || input.autoProduceMode === 'full_video';
    const runFullVideo =
      input.autoProduceMode === 'full_video' &&
      (settings.videoLocal.enabled || settings.comfy.enabled);

    if (runKeyframesAndVoice) {
      for (let i = 0; i < epProject.shots.length; i++) {
        if (signal.aborted) break;
        const shot = epProject.shots[i];
        emitProgress({
          taskId,
          category: 'comfy',
          progress: stepPct(0.15 + (i / Math.max(1, epProject.shots.length)) * 0.28),
          message: `S${input.seasonNumber}E${input.episodeNumber} 锁脸生图 (${i + 1}/${epProject.shots.length})`,
        });
        epProject = await renderOneShotInternal(epProject, shot.id, 'auto', settings, taskId, signal);
      }

      const speakingShots = epProject.shots.filter((s) => getShotDialogueLines(s).some((l) => Boolean(l.text.trim())));
      for (let i = 0; i < speakingShots.length; i++) {
        if (signal.aborted) break;
        const shot = speakingShots[i];
        emitProgress({
          taskId,
          category: 'tts',
          progress: stepPct(0.45 + (i / Math.max(1, speakingShots.length)) * 0.16),
          message: `S${input.seasonNumber}E${input.episodeNumber} 标准普通话锁角配音 (${i + 1}/${speakingShots.length})`,
        });
        epProject = await synthShotVoiceInternal(epProject, shot.id, settings);
      }
      if (runFullVideo) {
        await vramCoordinator.stopQwenTtsServer();
      }
    }

    if (runFullVideo && !signal.aborted) {
      for (let i = 0; i < epProject.shots.length; i++) {
        if (signal.aborted) break;
        const shot = epProject.shots[i];
        emitProgress({
          taskId,
          category: 'comfy',
          progress: stepPct(0.62 + (i / Math.max(1, epProject.shots.length)) * 0.28),
          message: `S${input.seasonNumber}E${input.episodeNumber} 生成 14B 动画 (${i + 1}/${epProject.shots.length})`,
        });
        epProject = await renderOneShotInternal(epProject, shot.id, 'video', settings, taskId, signal);
      }
      emitProgress({
        taskId,
        category: 'render',
        progress: stepPct(0.92),
        message: `S${input.seasonNumber}E${input.episodeNumber} 封装 1080P 成片...`,
      });
      const epDir = projectStore.getProjectDir(epProject.id);
      const rendered = await renderProjectVideo(epProject, epDir, settings, {
        abortSignal: signal,
      });
      epProject = await projectStore.saveProject({
        ...epProject,
        lastExportPath: path.relative(epDir, rendered.mp4Path).replace(/\\/g, '/'),
        lastSrtPath: path.relative(epDir, rendered.srtPath).replace(/\\/g, '/'),
        lastFcpxmlPath: path.relative(epDir, rendered.fcpxmlPath).replace(/\\/g, '/'),
      });
    }

    // Mark active episode status inside the single project
    const nextStatus: EpisodePlanItem['status'] =
      runFullVideo || runKeyframesAndVoice ? 'produced' : 'drafted';
    epProject = await projectStore.saveProject(
      applyActiveEpisodeContent(epProject, {
        scriptSummary: epProject.scriptSummary,
        shots: epProject.shots,
        status: nextStatus,
      }),
    );

    const summary = `S${input.seasonNumber}E${input.episodeNumber}《${epTitle}》${
      runFullVideo
        ? '动画与成片已产出'
        : runKeyframesAndVoice
          ? '分镜图与普通话配音已产出'
          : '分镜剧本已生成'
    }`;
    return { project: epProject, summary };
  }

  ipcMain.handle(
    'workflow:planSeasonOutline',
    async (
      _ev,
      projectId: string,
      input: { seasonNumber: number; totalEpisodes: number; premise?: string },
    ) => {
      const settings = await settingsStore.load();
      let project = await projectStore.getProject(projectId);
      const seasonNumber = Math.max(1, Math.round(input.seasonNumber || 1));
      const totalEpisodes = Math.max(1, Math.min(30, Math.round(input.totalEpisodes || 6)));
      const { taskId, controller } = registerTask(
        'llm',
        `AI 正在规划第 ${seasonNumber} 季（共 ${totalEpisodes} 集）分集大纲...`,
      );
      try {
        const res = await planSeasonEpisodes(
          settings,
          project,
          { seasonNumber, totalEpisodes, premise: input.premise },
          vramCoordinator,
          controller.signal,
        );
        project = await projectStore.saveProject(
          upsertSeasonOutline(project, {
            seasonNumber,
            premise: input.premise,
            episodePlans: res.episodePlans,
          }),
        );
        finishTask(taskId, 'llm', `第 ${seasonNumber} 季 ${totalEpisodes} 集大纲已生成`);
        return { project, modeUsed: res.modeUsed, warning: res.warning };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '规划分集大纲失败';
        finishTask(taskId, 'llm', msg, msg);
        throw err;
      }
    },
  );

  ipcMain.handle('workflow:aiEditScript', async (_ev, projectId: string, instruction: string) => {
    const settings = await settingsStore.load();
    const project = await projectStore.getProject(projectId);
    const { taskId, controller } = registerTask('llm', 'AI 导演正在按您的要求精修本集剧本与台词...');
    try {
      const res = await aiEditProjectScript(
        settings,
        project,
        instruction,
        vramCoordinator,
        controller.signal,
      );
      const synced = applyActiveEpisodeContent(res.project, {
        shots: res.project.shots,
      });
      const saved = await projectStore.saveProject(synced);
      finishTask(taskId, 'llm', '本集剧本与台词修改完成（已有分镜画面完整保留）');
      return { project: saved, modeUsed: res.modeUsed, warning: res.warning };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 修改剧本失败';
      finishTask(taskId, 'llm', msg, msg);
      throw err;
    }
  });

  ipcMain.handle(
    'workflow:generateEpisode',
    async (
      _ev,
      sourceProjectId: string,
      input: {
        seasonNumber: number;
        episodeNumber: number;
        totalEpisodes: number;
        episodeTitle?: string;
        episodeIdea?: string;
        autoProduceMode: AutoProduceMode;
      },
    ) => {
      const settings = await settingsStore.load();
      const { taskId, controller } = registerTask(
        'comfy',
        `准备生成第 ${input.seasonNumber} 季 第 ${input.episodeNumber} 集...`,
      );
      try {
        const res = await produceSingleEpisodeInternal(
          sourceProjectId,
          input,
          settings,
          taskId,
          controller.signal,
        );
        finishTask(taskId, 'comfy', res.summary);
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '生成单集失败';
        finishTask(taskId, 'comfy', msg, msg);
        throw err;
      }
    },
  );

  ipcMain.handle(
    'workflow:batchProduceSeason',
    async (
      _ev,
      sourceProjectId: string,
      input: {
        seasonNumber: number;
        startEpisode: number;
        endEpisode: number;
        totalEpisodes: number;
        autoProduceMode: AutoProduceMode;
      },
    ) => {
      const settings = await settingsStore.load();
      const startEp = Math.max(1, input.startEpisode);
      const endEp = Math.max(startEp, Math.min(input.totalEpisodes, input.endEpisode));
      const count = endEp - startEp + 1;
      const { taskId, controller } = registerTask(
        'comfy',
        `启动第 ${input.seasonNumber} 季批量制片（第 ${startEp}–${endEp} 集，共 ${count} 集）...`,
      );
      const completedEpisodes: Array<{ episodeNumber: number; projectId: string; title: string }> = [];
      const failedEpisodes: Array<{ episodeNumber: number; error: string }> = [];
      let latestProject = await projectStore.getProject(sourceProjectId);

      try {
        for (let ep = startEp; ep <= endEp; ep++) {
          if (controller.signal.aborted) break;
          const idx = ep - startEp;
          const base = (idx / count) * 95;
          const span = 95 / count;
          try {
            const res = await produceSingleEpisodeInternal(
              latestProject.id,
              {
                seasonNumber: input.seasonNumber,
                episodeNumber: ep,
                totalEpisodes: input.totalEpisodes,
                autoProduceMode: input.autoProduceMode,
              },
              settings,
              taskId,
              controller.signal,
              base,
              span,
            );
            latestProject = res.project;
            completedEpisodes.push({
              episodeNumber: ep,
              projectId: res.project.id,
              title: res.project.title,
            });
          } catch (err) {
            failedEpisodes.push({
              episodeNumber: ep,
              error: err instanceof Error ? err.message : '未知错误',
            });
          }
        }
        finishTask(
          taskId,
          'comfy',
          `第 ${input.seasonNumber} 季批量制片完成：成功 ${completedEpisodes.length} 集，失败 ${failedEpisodes.length} 集`,
        );
        return { completedEpisodes, failedEpisodes, latestProject };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '批量季产失败';
        finishTask(taskId, 'comfy', msg, msg);
        throw err;
      }
    },
  );

  ipcMain.handle(
    'workflow:deleteEpisode',
    async (_ev, sourceProjectId: string, seasonNumber: number, episodeNumber: number) => {
      return projectStore.deleteEpisodeFromSeries(sourceProjectId, seasonNumber, episodeNumber);
    },
  );

  ipcMain.handle(
    'workflow:deleteSeason',
    async (_ev, sourceProjectId: string, seasonNumber: number, deleteAllEpisodes = false) => {
      return projectStore.deleteSeasonFromSeries(sourceProjectId, seasonNumber, deleteAllEpisodes);
    },
  );

  const previewVariantCounters = new Map<string, number>();

  ipcMain.handle(
    'workflow:generateCharacter',
    async (_ev, projectId: string, input: GenerateCharacterInput) => {
      const settings = await settingsStore.load();
      const project = await projectStore.getProject(projectId);
      const { taskId, controller } = registerTask('llm', 'AI 正在构建角色档案与音色匹配...');
      try {
        const pipelineStyleSource = project.pipeline?.productionDir
          ? await readPipelineStyleSource(project.pipeline.productionDir)
          : undefined;
        const res = await generateCharacterProfile(
          settings,
          project,
          input,
          vramCoordinator,
          controller.signal,
          pipelineStyleSource,
        );
        let saved = await projectStore.saveProject(res.project);
        let finalChar = res.character;

        if (input.generatePortrait && !controller.signal.aborted) {
          emitProgress({
            taskId,
            category: 'comfy',
            progress: 55,
            message: `正在生成定妆照：${res.character.name}...`,
          });
          saved = await generateCharSheetInternal(
            saved,
            res.character.id,
            'auto',
            settings,
            taskId,
            controller.signal,
          );
          finalChar = saved.characters.find((c) => c.id === res.character.id) ?? finalChar;
        }

        finishTask(taskId, 'llm', `角色已生成：${finalChar.name}`);
        return {
          project: saved,
          character: finalChar,
          modeUsed: res.modeUsed,
          warning: res.warning,
        };
      } catch (err) {
        if (controller.signal.aborted) {
          finishTask(taskId, 'llm', '角色生成已取消');
          throw new Error('角色生成已取消');
        }
        const msg = err instanceof Error ? err.message : '生成角色失败';
        finishTask(taskId, 'llm', msg, msg);
        throw err;
      }
    },
  );

  ipcMain.handle(
    'workflow:generateVoicePreviewLine',
    async (_ev, projectId: string, characterId: string) => {
      const settings = await settingsStore.load();
      const project = await projectStore.getProject(projectId);
      const char = project.characters.find((c) => c.id === characterId);
      if (!char) throw new Error('找不到角色');
      const nextCount = (previewVariantCounters.get(characterId) ?? 0) + 1;
      previewVariantCounters.set(characterId, nextCount);

      const res = await generateCharacterPreviewLine(
        settings,
        project,
        char,
        vramCoordinator,
        nextCount,
      );
      const synced = applyActiveEpisodeContent(res.project, {
        shots: res.project.shots,
      });
      const saved = await projectStore.saveProject(synced);
      return {
        project: saved,
        previewText: res.previewText,
        modeUsed: res.modeUsed,
      };
    },
  );

  ipcMain.handle(
    'workflow:alignShotDialogue',
    async (_event, projectId: string, shotId: string) => {
      const project = await projectStore.getProject(projectId);
      return alignShotInternal(project, shotId);
    },
  );

  ipcMain.handle(
    'workflow:alignEpisodeDialogues',
    async (_event, projectId: string, options?: { force?: boolean }) => {
      let project = await projectStore.getProject(projectId);
      const { taskId, controller } = registerTask('render', '准备对齐本集字幕时间轴...');
      const warnings: string[] = [];
      let aligned = 0;
      let skipped = 0;
      let failed = 0;

      try {
        const candidates = project.shots.filter((shot) => {
          const take = shot.takes.find((item) => item.id === shot.activeTakeId);
          const hasDialogue = getShotDialogueLines(shot).some((line) => line.text.trim());
          return Boolean(take?.nativeAudio && take.mediaPath && hasDialogue);
        });
        const allAligned =
          candidates.length > 0 &&
          candidates.every((shot) => {
            const take = shot.takes.find((item) => item.id === shot.activeTakeId);
            return Boolean(take?.dialogueAlignment?.cues?.length);
          });
        const forceAlign = options?.force === true || allAligned;

        for (let i = 0; i < candidates.length; i++) {
          if (controller.signal.aborted) break;
          const shot = candidates[i];
          const activeTake = shot.takes.find((item) => item.id === shot.activeTakeId);
          const hasCues = Boolean(activeTake?.dialogueAlignment?.cues?.length);
          if (hasCues && !forceAlign) {
            skipped += 1;
            continue;
          }
          emitProgress({
            taskId,
            category: 'render',
            progress: Math.round((i / Math.max(1, candidates.length)) * 100),
            message: `正在对齐镜 ${shot.index} 字幕 (${i + 1}/${candidates.length})…`,
          });
          try {
            const result = await alignShotInternal(project, shot.id);
            project = result.project;
            aligned += 1;
          } catch (alignError) {
            failed += 1;
            const message = alignError instanceof Error ? alignError.message : '未知错误';
            warnings.push(`镜 ${shot.index} 对齐失败：${message}`);
            if (alignError instanceof MediaKitCliUnavailableError) {
              break;
            }
          }
        }

        if (controller.signal.aborted) {
          finishTask(taskId, 'render', `字幕对齐已取消：完成 ${aligned} 镜`);
        } else {
          finishTask(
            taskId,
            'render',
            `本集字幕对齐完成：已对齐 ${aligned} 镜，跳过 ${skipped} 镜，失败 ${failed} 镜`,
            failed > 0 ? warnings[0] : undefined,
          );
        }
        return { project, aligned, skipped, failed, warnings };
      } catch (err) {
        const message = err instanceof Error ? err.message : '本集字幕对齐失败';
        finishTask(taskId, 'render', message, message);
        throw err;
      }
    },
  );

  ipcMain.handle(
    'workflow:renderFinal',
    async (_ev, projectId: string, quality: ExportQuality = 'high') => {
    const settings = await settingsStore.load();
    const project = await projectStore.getProject(projectId);
    const projectDir = projectStore.getProjectDir(projectId);
    const qualityLabel = quality === 'preview' ? '快速预览' : quality === 'standard' ? '标准 1080P' : '高质量 1080P';
    const { taskId, controller } = registerTask('render', `准备渲染${qualityLabel}成片...`);
    try {
      let renderInputProject = project;
      const preRenderWarnings: string[] = [];
      let alignmentUnavailable = false;

      // 导出前只补做“缺失的 H3 字幕对齐”；失败不阻断画面/声音导出，也不重复尝试已有 cue。
      for (const shot of renderInputProject.shots) {
        const activeTake = shot.takes.find((take) => take.id === shot.activeTakeId);
        const hasDialogue = getShotDialogueLines(shot).some((line) => line.text.trim());
        const hasCues = Boolean(activeTake?.dialogueAlignment?.cues?.length);
        if (!activeTake?.nativeAudio || !hasDialogue || hasCues) continue;

        emitProgress({
          taskId,
          category: 'render',
          progress: 2,
          message: `导出前自动对齐镜 ${shot.index} 字幕…`,
        });
        try {
          const aligned = await alignShotInternal(renderInputProject, shot.id);
          renderInputProject = aligned.project;
        } catch (alignError) {
          if (alignError instanceof MediaKitCliUnavailableError) {
            alignmentUnavailable = true;
            break;
          }
          const message = alignError instanceof Error ? alignError.message : '未知错误';
          preRenderWarnings.push(`镜 ${shot.index} 字幕未对齐，本次导出使用估算/无字幕：${message}`);
        }
      }

      if (alignmentUnavailable) {
        preRenderWarnings.push('字幕识别组件不可用，本次不会阻断导出；可稍后在声画剪辑页手动对齐。');
      }

      const res = await renderProjectVideo(renderInputProject, projectDir, settings, {
        quality,
        abortSignal: controller.signal,
        onProgress: (progress, message) =>
          emitProgress({ taskId, category: 'render', progress, message }),
        onProjectMutated: async (mutated) => {
          await projectStore.saveProject(mutated);
        },
      });
      const relMp4 = path.relative(projectDir, res.mp4Path).replace(/\\/g, '/');
      const relSrt = path.relative(projectDir, res.srtPath).replace(/\\/g, '/');
      const relFcpxml = path.relative(projectDir, res.fcpxmlPath).replace(/\\/g, '/');
      const latest = await projectStore.getProject(projectId);
      const saved =
        !project.activeEpisodeId || latest.activeEpisodeId === project.activeEpisodeId
          ? await projectStore.saveProject({
              ...latest,
              lastExportPath: relMp4,
              lastSrtPath: relSrt,
              lastFcpxmlPath: relFcpxml,
            })
          : await projectStore.saveProject({
              ...latest,
              seasons: latest.seasons?.map((s) =>
                s.id !== project.activeSeasonId
                  ? s
                  : {
                      ...s,
                      episodes: s.episodes.map((ep) =>
                        ep.id !== project.activeEpisodeId
                          ? ep
                          : {
                              ...ep,
                              status: 'produced' as const,
                              lastExportPath: relMp4,
                              lastSrtPath: relSrt,
                              lastFcpxmlPath: relFcpxml,
                            },
                      ),
                    },
              ),
            });
      finishTask(taskId, 'render', `商业成片已导出 (${res.encoderUsed})`);
      return {
        project: saved,
        mp4Path: res.mp4Path,
        srtPath: res.srtPath,
        fcpxmlPath: res.fcpxmlPath,
        encoderUsed: res.encoderUsed,
        durationSec: res.durationSec,
        quality: res.quality,
        draftShotCount: res.draftShotCount,
        warnings: [...preRenderWarnings, ...res.warnings],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '渲染成片失败';
      finishTask(taskId, 'render', msg, msg);
      throw err;
    }
  });

  ipcMain.handle('workflow:exportSubsFcpxml', async (_ev, projectId: string) => {
    const project = await projectStore.getProject(projectId);
    const projectDir = projectStore.getProjectDir(projectId);
    const res = await exportSubtitlesAndFcpxmlOnly(project, projectDir);
    const saved = await projectStore.saveProject({
      ...project,
      lastSrtPath: path.relative(projectDir, res.srtPath).replace(/\\/g, '/'),
      lastFcpxmlPath: path.relative(projectDir, res.fcpxmlPath).replace(/\\/g, '/'),
    });
    return { project: saved, ...res };
  });

  ipcMain.handle('tasks:cancel', (_ev, taskId: string) => {
    const ctrl = activeTasks.get(taskId);
    ctrl?.abort();
  });
}

const portableHome = process.env.CINEFORGE_HOME
  ? path.resolve(process.env.CINEFORGE_HOME)
  : '';
if (portableHome) {
  const portableUserData = path.join(portableHome, 'userData');
  mkdirSync(portableUserData, { recursive: true });
  app.setPath('userData', portableUserData);
}

const bundledRuntimeBin = process.env.CINEFORGE_RUNTIME_ROOT
  ? path.join(process.env.CINEFORGE_RUNTIME_ROOT, 'bin')
  : process.resourcesPath
    ? path.join(process.resourcesPath, 'runtime', 'bin')
    : '';
if (bundledRuntimeBin && existsSync(path.join(bundledRuntimeBin, 'ffmpeg.exe'))) {
  process.env.PATH = `${bundledRuntimeBin}${path.delimiter}${process.env.PATH ?? ''}`;
}

app
  .whenReady()
  .then(async () => {
    const userDataDir = app.getPath('userData');
    const defaultWorkspace = process.env.CINEFORGE_WORKSPACE
      ? path.resolve(process.env.CINEFORGE_WORKSPACE)
      : portableHome
        ? path.join(portableHome, 'projects')
        : path.join(app.getPath('documents'), 'CineForgeStudio');
    mkdirSync(defaultWorkspace, { recursive: true });
    settingsStore = new SettingsStore(userDataDir, defaultWorkspace);
    const settings = await settingsStore.load();
    projectStore = new ProjectStore(settings.workspaceDir || defaultWorkspace);

    registerMediaProtocol();
    registerIpcHandlers(defaultWorkspace);
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  })
  .catch((err) => {
    console.error('[CineForge] Startup failed:', err);
    dialog.showErrorBox(
      'CineForge Studio 启动失败',
      err instanceof Error ? err.stack || err.message : String(err),
    );
    app.quit();
  });

app.on('before-quit', async () => {
  for (const ctrl of activeTasks.values()) {
    ctrl.abort();
  }
  await Promise.all([
    vramCoordinator.stopLlamaServer(),
    vramCoordinator.stopQwenTtsServer(),
  ]);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
