import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GENRE_TEMPLATES } from '../../shared/presets';
import {
  commitActiveEpisodeToSeasons,
  getActiveHierarchy,
  normalizeProjectOnLoad,
  removeEpisodeFromProject,
  removeSeasonFromProject,
  stripEpisodeTitleSuffix,
  switchActiveEpisode,
  upsertSeasonAndEpisode,
} from '../../shared/projectHierarchy';
import { applyEditTimelineToProject, type H3EditTimeline } from '../../shared/editTimeline';
import { alignmentSidecarPaths } from '../../shared/batchGeneration';
import { resolveProjectAudioMode } from '../../shared/h3AudioPrompt';
import { shotIdFromAudioName } from '../../shared/pipelineAudio';
import { resetPreNativeTtsLines } from '../../shared/voiceRouting';
import type {
  AspectRatio,
  BeatTag,
  CameraAngle,
  CameraMove,
  DialogueEmotion,
  DramaGenre,
  DramaProject,
  EpisodeItem,
  EpisodePlanItem,
  ProjectSummary,
  SeasonItem,
  ShotAudioCue,
  ShotDialogueAlignment,
  ShotItem,
  ShotSize,
  ShotTake,
  TransitionType,
  VisualStyle,
} from '../../shared/types';

export interface CreateProjectInput {
  title?: string;
  genre: DramaGenre;
  aspectRatio: AspectRatio;
  visualStyle: VisualStyle;
  idea?: string;
  targetDurationSec?: number;
  parentDir?: string;
}

interface ProjectDirectoryRegistry {
  version: 1;
  directories: Record<string, string>;
}

interface ExternalProductionShot {
  id: string;
  index?: number;
  title?: string;
  durationSec?: number;
  beat?: string;
  shotSize?: string;
  cameraMove?: string;
  cameraAngle?: string;
  transitionIn?: string;
  characterIds?: string[];
  locationId?: string;
  h3Prompt?: string;
  dialogue?: Array<{ speakerId?: string; text?: string; emotion?: string }>;
}

interface ExternalTtsLine {
  shotId?: string;
  index?: number;
  file?: string;
  durationSec?: number;
}

interface ExternalTtsManifest {
  lines?: ExternalTtsLine[];
}

interface ExternalRenderRecord {
  shotId?: string;
  file?: string;
  seed?: number;
  steps?: number;
}

interface ExternalRenderReport {
  renders?: Record<string, ExternalRenderRecord>;
}

interface ExternalProduction {
  schema?: string;
  project?: { title?: string; aspectRatio?: AspectRatio; mediaRoot?: string };
  characters?: Array<{
    id: string;
    name: string;
    role?: 'protagonist' | 'antagonist' | 'supporting' | 'narrator';
    sheetPrompt?: string;
    voice?: { speakerId?: string; rate?: number };
  }>;
  locations?: Array<{ id: string; name: string; platePrompt?: string }>;
  shots?: ExternalProductionShot[];
}

const PROJECT_SUBDIRS = [
  'assets/characters',
  'assets/locations',
  'shots',
  'audio',
  'exports',
] as const;

export class ProjectStore {
  private workspaceDir: string;
  private directoryOverrides = new Map<string, string>();
  private registryLoaded = false;
  private alignmentSidecarCache = new Map<
    string,
    { mtimeMs: number; alignment: ShotDialogueAlignment | null }
  >();

  constructor(workspaceDir: string) {
    this.workspaceDir = workspaceDir;
  }

  setWorkspaceDir(nextDir: string): void {
    this.workspaceDir = nextDir;
    this.registryLoaded = false;
  }

  getProjectsRoot(): string {
    return path.join(this.workspaceDir, 'projects');
  }

  private get registryPath(): string {
    return path.join(this.workspaceDir, 'project-directories.json');
  }

  private async ensureRegistryLoaded(): Promise<void> {
    if (this.registryLoaded) return;
    this.registryLoaded = true;
    try {
      const raw = JSON.parse(await fs.readFile(this.registryPath, 'utf-8')) as ProjectDirectoryRegistry;
      this.directoryOverrides = new Map(Object.entries(raw.directories || {}));
    } catch {
      this.directoryOverrides = new Map();
    }
  }

  private async saveRegistry(): Promise<void> {
    await fs.mkdir(this.workspaceDir, { recursive: true });
    const data: ProjectDirectoryRegistry = {
      version: 1,
      directories: Object.fromEntries(this.directoryOverrides),
    };
    const tmp = `${this.registryPath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8');
    await fs.rename(tmp, this.registryPath);
  }

  private async rememberDirectory(projectId: string, dir: string): Promise<void> {
    await this.ensureRegistryLoaded();
    const resolved = path.resolve(dir);
    if (this.directoryOverrides.get(projectId) !== resolved) {
      this.directoryOverrides.set(projectId, resolved);
      await this.saveRegistry();
    }
  }

  getProjectDir(projectId: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(projectId)) {
      throw new Error(`Invalid project ID: ${projectId}`);
    }
    const override = this.directoryOverrides.get(projectId);
    if (override) return override;
    return path.join(this.getProjectsRoot(), projectId);
  }

  private async resolveProjectDir(projectId: string): Promise<string> {
    await this.ensureRegistryLoaded();
    return this.getProjectDir(projectId);
  }

  async getOpenDirectory(projectId: string): Promise<string> {
    await this.getProject(projectId);
    return this.resolveProjectDir(projectId);
  }

  /**
   * Resolves a relative asset path inside a project directory while blocking path traversal.
   */
  resolveProjectAsset(projectId: string, relPath: string): string {
    const projectDir = path.resolve(this.getProjectDir(projectId));
    const normalizedRel = relPath.replace(/^[/\\]+/, '');
    const resolved = path.resolve(projectDir, normalizedRel);
    const relative = path.relative(projectDir, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`Unsafe asset path rejected: ${relPath}`);
    }
    return resolved;
  }

  async ensureProjectDirs(projectId: string): Promise<string> {
    await this.ensureRegistryLoaded();
    const dir = this.getProjectDir(projectId);
    await fs.mkdir(dir, { recursive: true });
    await Promise.all(
      PROJECT_SUBDIRS.map((sub) => fs.mkdir(path.join(dir, sub), { recursive: true })),
    );
    return dir;
  }

  private async pathExists(target: string): Promise<boolean> {
    return fs.stat(target).then(() => true).catch(() => false);
  }

  private safeMediaRelative(rel: string, prefix = 'h3-media'): string | null {
    const clean = rel.replace(/^[/\\]+/, '').replace(/\\/g, '/');
    if (!clean || clean.startsWith('../') || clean.includes('/../')) return null;
    const normalizedPrefix = prefix.replace(/^[/\\]+/, '').replace(/\\/g, '/').replace(/\/$/, '');
    return normalizedPrefix ? `${normalizedPrefix}/${clean}` : clean;
  }

  async linkPipelineMedia(projectId: string, mediaRoot: string): Promise<string> {
    const projectDir = await this.ensureProjectDirs(projectId);
    const resolvedRoot = path.resolve(mediaRoot);
    const mediaLink = path.join(projectDir, 'h3-media');
    if (!(await this.pathExists(mediaLink))) {
      await fs.symlink(
        resolvedRoot,
        mediaLink,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    }
    return mediaLink;
  }

  async createProject(input: CreateProjectInput): Promise<DramaProject> {
    const template =
      GENRE_TEMPLATES.find((t) => t.id === input.genre) ?? GENRE_TEMPLATES[0];
    const id = `drama_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const now = new Date().toISOString();
    const title = input.title?.trim() || template.sampleTitle;
    const idea = input.idea?.trim() || template.sampleIdea;
    const targetDurationSec = input.targetDurationSec ?? 60;
    const blueprint = template.buildBlueprint(title, idea, targetDurationSec);

    const project: DramaProject = normalizeProjectOnLoad({
      id,
      title,
      logline: idea.slice(0, 140),
      genre: input.genre,
      aspectRatio: input.aspectRatio,
      visualStyle: input.visualStyle,
      targetDurationSec,
      createdAt: now,
      updatedAt: now,
      scriptSummary: blueprint.scriptSummary,
      characters: blueprint.characters,
      locations: blueprint.locations,
      shots: blueprint.shots,
      editConfig: {
        colorGrade:
          input.genre === 'suspense'
            ? 'suspense_cold'
            : input.genre === 'romance'
              ? 'romance_warm'
              : input.genre === 'xianxia'
                ? 'guofeng_jade'
                : 'obsidian_gold',
        subtitleStyle: input.aspectRatio === '9:16' ? 'viral_bold' : 'cinema_clean',
        audioMode: 'h3_native',
        h3Continuity: 'auto',
        h3NativeMusic: false,
        audioAutoConform: true,
        useProceduralBgm: true,
        bgmVolume: 0.28,
        bgmAutoDucking: false,
        fps: 24,
        letterbox239: input.aspectRatio === '16:9',
      },
    });

    let targetDir: string | undefined;
    if (input.parentDir?.trim()) {
      const safeFolderTitle = title
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .replace(/\s+/g, '_')
        .slice(0, 48)
        .replace(/^_+|_+$/g, '');
      targetDir = path.resolve(
        input.parentDir,
        `${safeFolderTitle || 'cineforge-project'}_${id.slice(-6)}`,
      );
      await fs.mkdir(targetDir, { recursive: true });
      await this.rememberDirectory(id, targetDir);
    }

    const projectWithDirectory: DramaProject = targetDir
      ? { ...project, directory: targetDir }
      : project;

    await this.ensureProjectDirs(id);
    return this.saveProject(projectWithDirectory);
  }

  async importPipelineProject(productionDirInput: string): Promise<DramaProject> {
    await this.ensureRegistryLoaded();
    const productionDir = path.resolve(productionDirInput);
    const productionFile = path.join(productionDir, 'production.json');
    const raw = await fs.readFile(productionFile, 'utf-8');
    const production = JSON.parse(raw) as ExternalProduction;
    if (!production.project?.title || !Array.isArray(production.shots)) {
      throw new Error('该目录不是有效的 CineForge H3 制作目录（缺少 project.title 或 shots）');
    }

    const baseId = `h3_${path.basename(productionDir).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    let id = baseId;
    let suffix = 2;
    let existingProject: DramaProject | null = null;
    while (true) {
      try {
        const existing = await this.getProject(id);
        if (existing.pipeline?.productionDir === productionDir) {
          existingProject = existing;
          break;
        }
        id = `${baseId}_${suffix++}`;
      } catch {
        break;
      }
    }
    if (existingProject) id = existingProject.id;

    const now = new Date().toISOString();
    const mediaRoot = production.project.mediaRoot
      ? path.resolve(productionDir, production.project.mediaRoot.replace(/\//g, path.sep))
      : productionDir;
    const projectDirForMedia = existingProject?.directory
      ? path.resolve(existingProject.directory)
      : this.getProjectDir(id);
    const relativeMediaRoot = path.relative(projectDirForMedia, mediaRoot);
    const mediaInsideProject =
      relativeMediaRoot === '' ||
      (!relativeMediaRoot.startsWith('..') && !path.isAbsolute(relativeMediaRoot));
    const mediaPrefix = mediaInsideProject
      ? relativeMediaRoot.split(path.sep).join('/')
      : 'h3-media';
    const speakerNames: Record<string, string> = {
      yunjue: '云绝',
      luli: '陆离',
      taixu: '太虚长老',
      narrator: '旁白',
    };
    const speakerIds: Record<string, string> = {
      yunjue: 'cn_hero_young',
      luli: 'cn_rival_cold',
      taixu: 'cn_elder_male',
      narrator: 'cn_narrator_epic',
    };
    const characterPortraits: Record<string, string> = {
      yunjue: 'yunjue-portrait.png',
      luli: 'luli-portrait.png',
      taixu: 'taixu-portrait.png',
    };
    const locationPlates: Record<string, string> = {
      wensword_cliff: 'wensword-cliff-empty.png',
      golden_gate: 'golden-gate.png',
    };

    const ttsManifestPath = path.join(mediaRoot, 'audio', 'tts-manifest.json');
    const ttsManifest = (await fs.readFile(ttsManifestPath, 'utf-8')
      .then((raw) => JSON.parse(raw) as ExternalTtsManifest)
      .catch(() => null));
    const ttsByShot = new Map<string, ExternalTtsLine[]>();
    for (const line of ttsManifest?.lines ?? []) {
      if (!line.shotId) continue;
      ttsByShot.set(line.shotId, [...(ttsByShot.get(line.shotId) ?? []), line]);
    }

    const renderReportPath = path.join(mediaRoot, 'renders-h3-qwen', 'render-report.json');
    const renderReport = (await fs.readFile(renderReportPath, 'utf-8')
      .then((raw) => JSON.parse(raw) as ExternalRenderReport)
      .catch(() => null));

    const editTimeline = (await fs.readFile(path.join(mediaRoot, 'edit-timeline.json'), 'utf-8')
      .then((raw) => JSON.parse(raw) as H3EditTimeline)
      .catch(() => null));
    const timelineShots = new Map(
      (editTimeline?.shots ?? []).map((shot) => [shot.shotId, shot]),
    );

    const sfxByShot = new Map<string, ShotAudioCue[]>();
    const sfxDir = path.join(mediaRoot, 'audio', 'sfx');
    const sfxNames = await fs.readdir(sfxDir).catch(() => []);
    for (const name of sfxNames) {
      if (!/\.(wav|mp3|m4a|flac|aac|ogg)$/i.test(name)) continue;
      const shotId = shotIdFromAudioName(name);
      if (!shotId) continue;
      const rel = this.safeMediaRelative(`audio/sfx/${name}`, mediaPrefix);
      if (!rel) continue;
      sfxByShot.set(shotId, [
        ...(sfxByShot.get(shotId) ?? []),
        { path: rel, offsetSec: 0, volume: 0.82, kind: 'sfx' as const },
      ]);
    }

    let generatedBgmRel: string | undefined;
    for (const bgmName of [
      'procedural-xianxia-pad.wav',
      'procedural-bgm.wav',
      'bgm.wav',
      'bgm.mp3',
    ]) {
      const bgmRel = `audio/bgm/${bgmName}`;
      if (await this.pathExists(path.join(mediaRoot, bgmRel))) {
        generatedBgmRel = this.safeMediaRelative(bgmRel, mediaPrefix) ?? undefined;
        if (generatedBgmRel) break;
      }
    }

    const characters = [];
    for (const c of production.characters ?? []) {
      const portraitRel = `bible-local/characters/${characterPortraits[c.id] ?? `${c.id}-portrait.png`}`;
      const referenceImagePath =
        (await this.pathExists(path.join(mediaRoot, portraitRel)))
          ? this.safeMediaRelative(portraitRel, mediaPrefix) ?? undefined
          : undefined;
      characters.push({
        id: c.id,
        name: c.name,
        role: c.role ?? ('supporting' as const),
        bio: c.sheetPrompt ?? '',
        visualAnchors: {
          ageAndBuild: c.sheetPrompt ?? '',
          faceAndHair: '',
          outfit: '',
          signatureItem: '',
          compiledPromptEn: c.sheetPrompt ?? '',
        },
        voice: {
          speakerId: c.voice?.speakerId ?? speakerIds[c.id] ?? 'cn_narrator_epic',
          rate: c.voice?.rate ?? 1,
          defaultEmotion: 'neutral' as DialogueEmotion,
        },
        seed: 0,
        locked: true,
        referenceImagePath,
      });
    }

    const locations = [];
    for (const l of production.locations ?? []) {
      const plateRel = `bible-local/scenes/${locationPlates[l.id] ?? `${l.id}.png`}`;
      const referenceImagePath =
        (await this.pathExists(path.join(mediaRoot, plateRel)))
          ? this.safeMediaRelative(plateRel, mediaPrefix) ?? undefined
          : undefined;
      locations.push({
        id: l.id,
        name: l.name,
        timeOfDay: '电影级光影',
        atmosphere: l.platePrompt ?? '',
        visualPromptEn: l.platePrompt ?? '',
        locked: true,
        referenceImagePath,
      });
    }

    const shots: ShotItem[] = [];
    for (const [index, shot] of (production.shots ?? []).entries()) {
      const timelineShot = timelineShots.get(shot.id);
      const keyframeRel = `keyframes-qwen/${shot.id}.png`;
      const keyframeAbs = path.join(mediaRoot, keyframeRel);
      const hasKeyframe = await this.pathExists(keyframeAbs);

      const shotVideoDir = path.join(mediaRoot, 'renders-h3-qwen', shot.id);
      let videoAbs: string | null = null;
      for (const candidate of ['01-final.mp4', '01-draft.mp4']) {
        const candidateAbs = path.join(shotVideoDir, candidate);
        if (await this.pathExists(candidateAbs)) {
          videoAbs = candidateAbs;
          break;
        }
      }
      if (!videoAbs && (await this.pathExists(shotVideoDir))) {
        const videos = (await fs.readdir(shotVideoDir).catch(() => []))
          .filter((name) => name.toLowerCase().endsWith('.mp4') && !name.startsWith('00-'))
          .sort();
        if (videos.length) videoAbs = path.join(shotVideoDir, videos[videos.length - 1]);
      }

      const ttsLines = ttsByShot.get(shot.id) ?? [];
      const dialogueLines = (shot.dialogue ?? []).map((line, lineIndex) => {
        const tts = ttsLines.find((item) => item.index === lineIndex) ?? ttsLines[lineIndex];
        const audioPath = tts?.file
          ? this.safeMediaRelative(tts.file, mediaPrefix) ?? undefined
          : undefined;
        return {
          id: `${shot.id}-line-${lineIndex + 1}`,
          speakerId: line.speakerId ?? 'narrator',
          speakerName: speakerNames[line.speakerId ?? 'narrator'] ?? line.speakerId ?? '旁白',
          text: line.text ?? '',
          emotion: (line.emotion as DialogueEmotion | undefined) ?? ('neutral' as DialogueEmotion),
          audioPath,
          audioDurationSec: tts?.durationSec,
        };
      });

      const takes: ShotTake[] = [];
      if (hasKeyframe) {
        const stat = await fs.stat(keyframeAbs);
        takes.push({
          id: `${shot.id}_qwen_keyframe`,
          createdAt: stat.mtime.toISOString(),
          kind: 'keyframe',
          mediaPath: this.safeMediaRelative(keyframeRel, mediaPrefix)!,
          seed: 0,
          engineUsed: 'qwen_image_2.1',
          promptSnapshot: shot.h3Prompt ?? shot.title ?? shot.id,
        });
      }
      if (videoAbs) {
        const videoRel = path.relative(mediaRoot, videoAbs).replace(/\\/g, '/');
        const stat = await fs.stat(videoAbs);
        const renderRecord = Object.values(renderReport?.renders ?? {}).find(
          (record) => record.file && path.resolve(record.file) === path.resolve(videoAbs!),
        );
        takes.push({
          id: `${shot.id}_h3_${path.basename(videoAbs, '.mp4')}`,
          createdAt: stat.mtime.toISOString(),
          kind: 'video',
          mediaPath: this.safeMediaRelative(videoRel, mediaPrefix)!,
          seed: renderRecord?.seed ?? 0,
          engineUsed: 'minimax_h3_fl2va',
          promptSnapshot: shot.h3Prompt ?? shot.title ?? shot.id,
          usage: /(^|[-_])final([-_.]|$)/i.test(path.basename(videoAbs))
            ? 'candidate'
            : 'draft',
        });
      }

      shots.push({
        id: shot.id,
        index: shot.index ?? index + 1,
        beat: (shot.beat ?? 'setup') as BeatTag,
        title: shot.title ?? shot.id,
        durationSec: timelineShot?.duration ?? shot.durationSec ?? 4,
        shotSize: (shot.shotSize ?? 'MS') as ShotSize,
        cameraMove: (shot.cameraMove ?? 'slow_push_in') as CameraMove,
        cameraAngle: shot.cameraAngle as CameraAngle | undefined,
        transitionIn: (shot.transitionIn ?? 'cut') as TransitionType,
        characterIds: shot.characterIds ?? [],
        locationId: shot.locationId,
        visualDescriptionZh: shot.title ?? shot.id,
        visualPromptEn: shot.h3Prompt ?? '',
        negativePromptEn: '多肢、多脸、武器融合、闪烁、抖动、水印、文字',
        dialogueLines,
        audioCues: sfxByShot.get(shot.id) ?? [],
        takes,
        activeTakeId: takes[takes.length - 1]?.id,
        status: videoAbs ? 'ready' : hasKeyframe ? 'draft' : 'draft',
      });
    }

    let project: DramaProject = normalizeProjectOnLoad({
      id,
      title: production.project.title,
      logline: '本地 MiniMax H3 + Qwen-Image 2.1 专业短剧生产工程',
      genre: 'xianxia',
      aspectRatio: production.project.aspectRatio ?? '9:16',
      visualStyle: 'cinematic_realism',
      targetDurationSec: shots.reduce((acc, s) => acc + s.durationSec, 0),
      createdAt: now,
      updatedAt: now,
      scriptSummary: production.project.title,
      characters,
      locations,
      shots,
      editConfig: {
        colorGrade: 'guofeng_jade',
        subtitleStyle: 'viral_bold',
        audioMode: 'h3_native',
        h3Continuity: 'auto',
        h3NativeMusic: false,
        audioAutoConform: true,
        bgmPath: generatedBgmRel,
        bgmSource: 'generated',
        useProceduralBgm: true,
        bgmEnabled: true,
        bgmVolume: 0.24,
        bgmAutoDucking: false,
        sfxEnabled: true,
        sfxVolume: 0.72,
        fps: 24,
        letterbox239: false,
      },
      pipeline: {
        kind: 'h3_file_pipeline',
        productionDir,
        mediaRoot,
      },
    } as DramaProject);

    project = applyEditTimelineToProject(project, editTimeline).project;

    if (existingProject) {
      project.id = existingProject.id;
      project.createdAt = existingProject.createdAt;
      project.directory = existingProject.directory;
    }

    const projectDir = await this.ensureProjectDirs(id);
    if (mediaInsideProject) {
      await fs.mkdir(path.join(projectDir, relativeMediaRoot), { recursive: true });
    } else if (await this.pathExists(mediaRoot)) {
      await this.linkPipelineMedia(id, mediaRoot);
    }
    return this.saveProject(project);
  }

  async saveProject(project: DramaProject): Promise<DramaProject> {
    if (project.directory) {
      await this.rememberDirectory(project.id, path.resolve(project.directory));
    }
    const dir = await this.ensureProjectDirs(project.id);
    const committed = commitActiveEpisodeToSeasons(project);
    const updated: DramaProject = {
      ...committed,
      updatedAt: new Date().toISOString(),
    };
    const jsonPath = path.join(dir, 'project.json');
    const tmpPath = `${jsonPath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(updated, null, 2), 'utf-8');
    await fs.rename(tmpPath, jsonPath);
    return updated;
  }

  private async readAlignmentSidecar(
    filePath: string,
  ): Promise<ShotDialogueAlignment | null> {
    const stat = await fs.stat(filePath).catch(() => null);
    if (!stat?.isFile()) return null;

    const cached = this.alignmentSidecarCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.alignment;

    let alignment: ShotDialogueAlignment | null = null;
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, 'utf-8')) as ShotDialogueAlignment;
      if (parsed && Array.isArray(parsed.cues) && parsed.cues.length > 0) {
        alignment = parsed;
      }
    } catch {
      alignment = null;
    }

    this.alignmentSidecarCache.set(filePath, { mtimeMs: stat.mtimeMs, alignment });
    return alignment;
  }

  /**
   * 固定母带同步/外部 ASR 可能先把 .alignment.json 写到媒体旁，但工程 JSON 尚未回写。
   * 读取工程时按活动 Take 自动补齐内存对象，让剪辑预览、导出和导出前自动对齐共用结果。
   * 这里不立即写盘，避免与正在运行的渲染/保存流程竞争；后续常规 update 会自然持久化。
   */
  private async hydrateAlignmentSidecars(project: DramaProject): Promise<DramaProject> {
    let changed = false;
    const shots = await Promise.all(
      project.shots.map(async (shot) => {
        const activeTake =
          shot.takes.find((take) => take.id === shot.activeTakeId) ?? shot.takes.at(-1);
        if (!activeTake?.mediaPath || activeTake.dialogueAlignment?.cues?.length) return shot;

        try {
          const mediaAbs = this.resolveProjectAsset(project.id, activeTake.mediaPath);
          for (const sidecarPath of alignmentSidecarPaths(mediaAbs)) {
            const alignment = await this.readAlignmentSidecar(sidecarPath);
            if (!alignment?.cues?.length) continue;

            changed = true;
            return {
              ...shot,
              takes: shot.takes.map((take) =>
                take.id === activeTake.id ? { ...take, dialogueAlignment: alignment } : take,
              ),
            };
          }
        } catch {
          // 非法路径或 Junction 暂时不可用时不阻断工程加载。
        }
        return shot;
      }),
    );

    return changed ? { ...project, shots } : project;
  }

  async getProject(projectId: string): Promise<DramaProject> {
    await this.ensureRegistryLoaded();
    const jsonPath = path.join(this.getProjectDir(projectId), 'project.json');
    const raw = await fs.readFile(jsonPath, 'utf-8');
    const normalized = normalizeProjectOnLoad(JSON.parse(raw) as DramaProject);
    return this.hydrateAlignmentSidecars(normalized);
  }

  private buildSummary(p: DramaProject, jsonPath: string): ProjectSummary {
    const firstReady = p.shots.find((s) => s.activeTakeId);
    const activeTake = firstReady?.takes.find((t) => t.id === firstReady.activeTakeId);
    let fallbackCover = activeTake?.kind !== 'video' ? activeTake?.mediaPath : undefined;
    if (!fallbackCover && p.seasons) {
      outer: for (const s of p.seasons) {
        for (const ep of s.episodes) {
          const sh = ep.shots.find((item) => item.activeTakeId);
          const tk = sh?.takes.find((t) => t.id === sh.activeTakeId);
          if (tk && tk.kind !== 'video') {
            fallbackCover = tk.mediaPath;
            break outer;
          }
        }
      }
    }
    if (!fallbackCover) {
      fallbackCover = p.characters.find((c) => c.referenceImagePath)?.referenceImagePath;
    }
    const seasons = p.seasons ?? [];
    const seasonCount = Math.max(1, seasons.length);
    const episodeCount = Math.max(1, seasons.reduce((acc, s) => acc + s.episodes.length, 0));
    const totalShotCount = seasons.reduce(
      (acc, s) => acc + s.episodes.reduce((eAcc, ep) => eAcc + ep.shots.length, 0),
      0,
    );
    return {
      id: p.id,
      title: p.title,
      genre: p.genre,
      aspectRatio: p.aspectRatio,
      visualStyle: p.visualStyle,
      shotCount: p.shots.length,
      updatedAt: p.updatedAt,
      coverPath: fallbackCover,
      seriesId: p.series?.seriesId,
      seriesTitle: p.series?.seriesTitle,
      seasonNumber: p.series?.seasonNumber,
      episodeNumber: p.series?.episodeNumber,
      totalEpisodes: p.series?.totalEpisodes,
      seasonCount,
      episodeCount,
      totalShotCount,
      directory: path.dirname(jsonPath),
      productionDir: p.pipeline?.productionDir,
      pipelineKind: p.pipeline?.kind,
    };
  }

  async listProjects(): Promise<ProjectSummary[]> {
    await this.ensureRegistryLoaded();
    const root = this.getProjectsRoot();
    await fs.mkdir(root, { recursive: true });
    const entries = await fs.readdir(root, { withFileTypes: true });
    const summaries: ProjectSummary[] = [];
    const seen = new Set<string>();

    const readSummary = async (dir: string) => {
      const jsonPath = path.join(dir, 'project.json');
      const raw = await fs.readFile(jsonPath, 'utf-8');
      const p = normalizeProjectOnLoad(JSON.parse(raw) as DramaProject);
      if (seen.has(p.id)) return;
      seen.add(p.id);
      summaries.push(this.buildSummary(p, jsonPath));
    };

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        await readSummary(path.join(root, entry.name));
      } catch {
        // Ignore broken/incomplete folders
      }
    }

    for (const dir of this.directoryOverrides.values()) {
      try {
        await readSummary(dir);
      } catch {
        // A custom directory may be on an offline drive or contain a removed project.
      }
    }

    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async duplicateProject(projectId: string): Promise<DramaProject> {
    const sourceDir = this.getProjectDir(projectId);
    const source = await this.getProject(projectId);
    const newId = `drama_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const targetDir = this.getProjectDir(newId);
    await fs.cp(sourceDir, targetDir, { recursive: true });

    const clonedTitle = `${source.title} (副本)`;
    const cloned: DramaProject = {
      ...source,
      id: newId,
      directory: undefined,
      title: clonedTitle,
      series: source.series
        ? {
            ...source.series,
            seriesId: `series_${newId.replace(/^drama_/, '')}`,
            seriesTitle: clonedTitle,
            episodePlans: source.series.episodePlans.map((ep) => ({
              ...ep,
              projectId: newId,
            })),
          }
        : undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    return this.saveProject(cloned);
  }

  async selectEpisode(projectId: string, seasonId: string, episodeId: string): Promise<DramaProject> {
    const project = await this.getProject(projectId);
    const switched = switchActiveEpisode(project, seasonId, episodeId);
    return this.saveProject(switched);
  }

  async upsertEpisodeInProject(
    projectId: string,
    opts: {
      seasonNumber: number;
      episodeNumber: number;
      totalEpisodes?: number;
      episodeTitle?: string;
      episodeIdea?: string;
      switchTo?: boolean;
    },
  ): Promise<DramaProject> {
    const project = await this.getProject(projectId);
    const updated = upsertSeasonAndEpisode(project, {
      seasonNumber: opts.seasonNumber,
      episodeNumber: opts.episodeNumber,
      episodeTitle: opts.episodeTitle,
      episodeIdea: opts.episodeIdea,
      switchTo: opts.switchTo ?? true,
    });
    return this.saveProject(updated);
  }

  async syncSeriesMetadata(
    _seriesId: string,
    _seasonNumber: number,
    _totalEpisodes: number,
    _episodePlans: EpisodePlanItem[],
    _seriesTitle?: string,
  ): Promise<void> {
    // Series metadata lives inside the single DramaProject JSON now; no cross-folder sync needed.
  }

  async createEpisodeFromSeries(
    sourceProjectId: string,
    opts: {
      seasonNumber: number;
      episodeNumber: number;
      totalEpisodes: number;
      episodeTitle?: string;
      episodeIdea?: string;
    },
  ): Promise<DramaProject> {
    // Kept as compatibility alias that mutates in-place inside the same project (never creates new drama_* folders).
    return this.upsertEpisodeInProject(sourceProjectId, {
      ...opts,
      switchTo: true,
    });
  }

  async deleteProject(projectId: string): Promise<void> {
    await this.ensureRegistryLoaded();
    const dir = this.getProjectDir(projectId);
    await fs.rm(dir, { recursive: true, force: true });
    if (this.directoryOverrides.delete(projectId)) await this.saveRegistry();
  }

  async deleteEpisodeFromSeries(
    sourceProjectId: string,
    seasonNumber: number,
    episodeNumber: number,
  ): Promise<{ project: DramaProject | null; deletedProjectId?: string; deletedEpisodeId?: string }> {
    const source = await this.getProject(sourceProjectId);
    const res = removeEpisodeFromProject(source, seasonNumber, episodeNumber);
    const saved = await this.saveProject(res.project);
    return { project: saved, deletedEpisodeId: res.deletedEpisodeId };
  }

  async deleteSeasonFromSeries(
    sourceProjectId: string,
    seasonNumber: number,
    deleteAllEpisodes = false,
  ): Promise<{ project: DramaProject | null; deletedCount: number }> {
    const source = await this.getProject(sourceProjectId);
    const res = removeSeasonFromProject(source, seasonNumber, deleteAllEpisodes);
    const saved = await this.saveProject(res.project);
    return { project: saved, deletedCount: res.deletedCount };
  }

  async mergeLegacySeriesProjects(
    primaryProjectId: string,
  ): Promise<{ project: DramaProject; mergedCount: number }> {
    const primaryRawPath = path.join(this.getProjectDir(primaryProjectId), 'project.json');
    const primaryRaw = JSON.parse(await fs.readFile(primaryRawPath, 'utf-8')) as DramaProject;
    const seriesId = primaryRaw.series?.seriesId;
    let primary = normalizeProjectOnLoad(primaryRaw);
    primary = {
      ...primary,
      title: stripEpisodeTitleSuffix(primary.series?.seriesTitle || primary.title),
    };

    if (!seriesId) {
      const saved = await this.saveProject(primary);
      return { project: saved, mergedCount: 0 };
    }

    const root = this.getProjectsRoot();
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    const siblings: Array<{ id: string; raw: DramaProject; seasonNumber: number; episodeNumber: number }> = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === primaryProjectId) continue;
      const sibJsonPath = path.join(root, entry.name, 'project.json');
      try {
        const sibRaw = JSON.parse(await fs.readFile(sibJsonPath, 'utf-8')) as DramaProject;
        if (sibRaw.series?.seriesId !== seriesId) continue;
        siblings.push({
          id: entry.name,
          raw: sibRaw,
          seasonNumber: sibRaw.series?.seasonNumber ?? 1,
          episodeNumber: sibRaw.series?.episodeNumber ?? 1,
        });
      } catch {
        // Ignore broken sibling folders
      }
    }

    if (siblings.length === 0) {
      const saved = await this.saveProject(primary);
      return { project: saved, mergedCount: 0 };
    }

    siblings.sort((a, b) =>
      a.seasonNumber !== b.seasonNumber ? a.seasonNumber - b.seasonNumber : a.episodeNumber - b.episodeNumber,
    );

    const copySiblingAsset = async (
      sibId: string,
      relPath: string | undefined,
      prefixTag: string,
    ): Promise<string | undefined> => {
      if (!relPath) return undefined;
      try {
        const srcAbs = this.resolveProjectAsset(sibId, relPath);
        await fs.access(srcAbs);
        const normRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
        const dirName = path.posix.dirname(normRel);
        const baseName = path.posix.basename(normRel);
        const targetRel =
          dirName === '.' ? `${prefixTag}_${baseName}` : `${dirName}/${prefixTag}_${baseName}`;
        const dstAbs = this.resolveProjectAsset(primaryProjectId, targetRel);
        await fs.mkdir(path.dirname(dstAbs), { recursive: true });
        await fs.copyFile(srcAbs, dstAbs);
        return targetRel;
      } catch {
        return relPath;
      }
    };

    const nextChars = [...primary.characters];
    const nextLocs = [...primary.locations];
    const nextSeasons: SeasonItem[] = getActiveHierarchy(primary).seasons.map((s) => ({
      ...s,
      episodes: s.episodes.map((ep) => ({ ...ep })),
    }));
    const mergedIds: string[] = [];

    for (const sib of siblings) {
      const tag = `legacy_${sib.id.slice(-6)}`;
      const sibNorm = normalizeProjectOnLoad(sib.raw);

      for (const ch of sibNorm.characters) {
        const existingIdx = nextChars.findIndex((c) => c.id === ch.id);
        if (existingIdx < 0) {
          const refImg = await copySiblingAsset(sib.id, ch.referenceImagePath, tag);
          const refAud = await copySiblingAsset(sib.id, ch.voice.refAudioPath, tag);
          nextChars.push({
            ...ch,
            referenceImagePath: refImg,
            voice: { ...ch.voice, refAudioPath: refAud },
          });
        } else {
          const cur = nextChars[existingIdx];
          const refImg =
            !cur.referenceImagePath && ch.referenceImagePath
              ? await copySiblingAsset(sib.id, ch.referenceImagePath, tag)
              : cur.referenceImagePath;
          const refAud =
            !cur.voice.refAudioPath && ch.voice.refAudioPath
              ? await copySiblingAsset(sib.id, ch.voice.refAudioPath, tag)
              : cur.voice.refAudioPath;
          nextChars[existingIdx] = {
            ...cur,
            referenceImagePath: refImg,
            voice: { ...cur.voice, refAudioPath: refAud },
          };
        }
      }

      for (const loc of sibNorm.locations) {
        const existingIdx = nextLocs.findIndex((l) => l.id === loc.id);
        if (existingIdx < 0) {
          const refImg = await copySiblingAsset(sib.id, loc.referenceImagePath, tag);
          nextLocs.push({ ...loc, referenceImagePath: refImg });
        } else if (!nextLocs[existingIdx].referenceImagePath && loc.referenceImagePath) {
          const refImg = await copySiblingAsset(sib.id, loc.referenceImagePath, tag);
          nextLocs[existingIdx] = { ...nextLocs[existingIdx], referenceImagePath: refImg };
        }
      }

      for (const sibSeason of sibNorm.seasons ?? []) {
        let targetSeason = nextSeasons.find((s) => s.seasonNumber === sibSeason.seasonNumber);
        if (!targetSeason) {
          targetSeason = {
            id: sibSeason.id,
            seasonNumber: sibSeason.seasonNumber,
            title: sibSeason.title,
            premise: sibSeason.premise,
            episodes: [],
          };
          nextSeasons.push(targetSeason);
        }

        for (const sibEp of sibSeason.episodes) {
          const isSibNonEmpty =
            sibEp.shots.length > 0 || Boolean(sibEp.lastExportPath) || sibEp.status !== 'planned';
          const existingEpIdx = targetSeason.episodes.findIndex(
            (e) => e.episodeNumber === sibEp.episodeNumber,
          );
          if (existingEpIdx >= 0 && !isSibNonEmpty) {
            continue;
          }

          const rewrittenShots = await Promise.all(
            sibEp.shots.map(async (sh) => {
              const rewrittenTakes = await Promise.all(
                sh.takes.map(async (tk) => ({
                  ...tk,
                  mediaPath: (await copySiblingAsset(sib.id, tk.mediaPath, tag)) ?? tk.mediaPath,
                  endFramePath: await copySiblingAsset(sib.id, tk.endFramePath, tag),
                })),
              );
              const rewrittenLines = sh.dialogueLines
                ? await Promise.all(
                    sh.dialogueLines.map(async (dl) => ({
                      ...dl,
                      audioPath: await copySiblingAsset(sib.id, dl.audioPath, tag),
                    })),
                  )
                : undefined;
              const rewrittenDialogue = sh.dialogue
                ? {
                    ...sh.dialogue,
                    audioPath: await copySiblingAsset(sib.id, sh.dialogue.audioPath, tag),
                  }
                : undefined;
              return {
                ...sh,
                endFramePath: await copySiblingAsset(sib.id, sh.endFramePath, tag),
                takes: rewrittenTakes,
                dialogueLines: rewrittenLines,
                dialogue: rewrittenDialogue,
              };
            }),
          );

          const clonedEp: EpisodeItem = {
            ...sibEp,
            id: `ep_s${sibSeason.seasonNumber}_e${sibEp.episodeNumber}_${tag}`,
            shots: rewrittenShots,
            lastExportPath: await copySiblingAsset(sib.id, sibEp.lastExportPath, tag),
            lastSrtPath: await copySiblingAsset(sib.id, sibEp.lastSrtPath, tag),
            lastFcpxmlPath: await copySiblingAsset(sib.id, sibEp.lastFcpxmlPath, tag),
          };

          if (existingEpIdx >= 0) {
            const existingEp = targetSeason.episodes[existingEpIdx];
            const existingEmpty = existingEp.shots.length === 0 && !existingEp.lastExportPath;
            if (existingEmpty) {
              targetSeason.episodes[existingEpIdx] = clonedEp;
            } else {
              const nextNum =
                targetSeason.episodes.reduce((m, e) => Math.max(m, e.episodeNumber), 0) + 1;
              targetSeason.episodes.push({ ...clonedEp, episodeNumber: nextNum });
            }
          } else {
            targetSeason.episodes.push(clonedEp);
          }
          targetSeason.episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
        }
      }
      mergedIds.push(sib.id);
    }

    nextSeasons.sort((a, b) => a.seasonNumber - b.seasonNumber);
    const mergedProject: DramaProject = normalizeProjectOnLoad({
      ...primary,
      characters: nextChars,
      locations: nextLocs,
      seasons: nextSeasons,
      series: primary.series
        ? {
            ...primary.series,
            seriesTitle: stripEpisodeTitleSuffix(primary.series.seriesTitle || primary.title),
          }
        : undefined,
    });
    const saved = await this.saveProject(mergedProject);
    for (const delId of mergedIds) {
      await this.deleteProject(delId).catch(() => {});
    }
    return { project: saved, mergedCount: mergedIds.length };
  }

  async importFileToProject(
    projectId: string,
    targetDir: 'characters' | 'locations' | 'shots' | 'audio' | 'h3-media',
    sourceAbsPath: string,
    prefix = 'asset',
  ): Promise<string> {
    await this.ensureProjectDirs(projectId);
    const ext = path.extname(sourceAbsPath) || '.bin';
    const fileName = `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}${ext}`;
    const relFolder =
      targetDir === 'characters'
        ? 'assets/characters'
        : targetDir === 'locations'
          ? 'assets/locations'
          : targetDir === 'h3-media'
            ? 'h3-media/imported-native'
            : targetDir;
    const relPath = `${relFolder}/${fileName}`;
    const destAbs = this.resolveProjectAsset(projectId, relPath);
    await fs.mkdir(path.dirname(destAbs), { recursive: true });
    await fs.copyFile(sourceAbsPath, destAbs);
    return relPath;
  }

  addShotTake(project: DramaProject, shotId: string, take: ShotTake): DramaProject {
    const shouldResetPreNativeTts =
      take.kind === 'video' &&
      take.nativeAudio === true &&
      resolveProjectAudioMode(project.editConfig, project.pipeline?.kind) === 'h3_native';
    const shots = project.shots.map((shot) => {
      if (shot.id !== shotId) return shot;
      const updatedShot: ShotItem = {
        ...shot,
        takes: [...shot.takes, take],
        activeTakeId: take.id,
        status: 'ready' as const,
        lastError: undefined,
      };
      return shouldResetPreNativeTts ? resetPreNativeTtsLines(updatedShot) : updatedShot;
    });
    return { ...project, shots };
  }

  setActiveTake(project: DramaProject, shotId: string, takeId: string): DramaProject {
    const shots = project.shots.map((shot) => {
      if (shot.id !== shotId) return shot;
      const exists = shot.takes.some((t) => t.id === takeId);
      if (!exists) return shot;
      return { ...shot, activeTakeId: takeId };
    });
    return { ...project, shots };
  }
}
