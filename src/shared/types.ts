export type AspectRatio = '9:16' | '16:9';
export type DramaGenre = 'revenge' | 'suspense' | 'romance' | 'xianxia' | 'scifi' | 'custom';
export type VisualStyle =
  | 'cinematic_realism'
  | 'donghua_3d'
  | 'anime_film'
  | 'cyber_noir'
  | 'guofeng_ink';

export type ShotSize = 'ECU' | 'CU' | 'MCU' | 'MS' | 'WS' | 'EWS';
export type CameraMove =
  | 'static'
  | 'push_in'
  | 'pull_out'
  | 'pan_left'
  | 'pan_right'
  | 'whip_zoom'
  | 'handheld';
export type TransitionType = 'cut' | 'coherent' | 'dissolve' | 'fade_black' | 'flash_white';
export type ColorGradePreset =
  | 'none'
  | 'obsidian_gold'
  | 'suspense_cold'
  | 'romance_warm'
  | 'hk_neon'
  | 'guofeng_jade';
export type SubtitleStyle = 'viral_bold' | 'cinema_clean' | 'neon_cyber' | 'none';
export type BeatTag = 'hook' | 'setup' | 'escalation' | 'twist' | 'climax' | 'cliffhanger';
export type CharacterGender = 'male' | 'female';
export type CharacterAgeGroup = 'child' | 'teen' | 'young' | 'middle' | 'elder';
export type CameraAngle =
  | 'auto'
  | 'three_quarter'
  | 'over_shoulder'
  | 'side_profile'
  | 'low_angle'
  | 'high_angle'
  | 'back_view'
  | 'two_shot'
  | 'group_ensemble'
  | 'dutch_angle'
  | 'front_eye_contact';
export type AutoProduceMode = 'script_only' | 'keyframes_and_voice' | 'full_video';
/** 导出编码档位；快速档用于确认剪辑/声画，高质量档用于最终交付。 */
export type ExportQuality = 'preview' | 'standard' | 'high';

/** 批量视频生成范围。 */
export type BatchVideoScope = 'missing_h3_native' | 'missing_video' | 'all';

export interface BatchMediaOptions {
  videoScope?: BatchVideoScope;
  /** 从指定镜头开始（含该镜），用于长任务中断后续跑。 */
  startShotId?: string;
  /** 只生成指定镜头；用于代表性连续镜头试片，避免恢复整批任务。 */
  shotIds?: string[];
  /** H3 原生镜头生成成功后自动 ASR 对齐字幕；默认 true。 */
  autoAlignNativeDialogue?: boolean;
  /** 视频批量阶段结束后，按配乐计划串行生成本地 AI 氛围音乐。 */
  autoGenerateMusic?: boolean;
  /** 只生成指定氛围段；通常由剪辑台或高级批量选项传入。 */
  musicSegmentIds?: string[];
  /** 批量生成关键帧时，是否同时用 AI 重绘各镜头的子机位关键帧（subShots[1..N]）。 */
  includeSubShotKeyframes?: boolean;
}

export interface BatchMediaResult {
  project: DramaProject;
  completed: number;
  failed: number;
  skipped: number;
  aligned: number;
  alignmentFailed: number;
  musicGenerated?: number;
  musicFailed?: number;
  warnings: string[];
}

export interface ImportNativeVideosResult {
  project: DramaProject;
  imported: number;
  aligned: number;
  failed: number;
  warnings: string[];
}

export interface NativeVideoCandidate {
  shotIndex: number;
  absPath: string;
  label: string;
  sizeBytes: number;
  mtimeMs: number;
  score: number;
}

export interface ScanNativeFolderResult {
  dir: string;
  candidates: NativeVideoCandidate[];
  unmatchedFiles: string[];
  videoCount: number;
}

export interface SyncNativeMastersResult {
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
}

export interface SceneItem {
  id: string;
  index: number;
  title: string;
  locationId?: string;
  summary?: string;
  timeOfDay?: string;
}

export interface EpisodeItem {
  id: string;
  episodeNumber: number;
  title: string;
  hookSummary: string;
  cliffhanger: string;
  scriptSummary: string;
  status: 'planned' | 'drafted' | 'produced';
  /** Subset of global project.locations IDs pinned to this episode for quick selection. */
  locationIds: string[];
  /** Ordered scenes (场) inside this episode. */
  scenes: SceneItem[];
  /** Ordered shots (镜) inside this episode. */
  shots: ShotItem[];
  /** 每集独立的多段配乐计划；切换剧集时水合到活动 editConfig。 */
  musicPlan?: EpisodeMusicPlan;
  lastExportPath?: string;
  lastSrtPath?: string;
  lastFcpxmlPath?: string;
}

export interface SeasonItem {
  id: string;
  seasonNumber: number;
  title: string;
  premise?: string;
  episodes: EpisodeItem[];
}

export interface EpisodePlanItem {
  episodeNumber: number;
  title: string;
  hookSummary: string;
  cliffhanger: string;
  status: 'planned' | 'drafted' | 'produced';
  projectId?: string;
}

export interface SeriesMetadata {
  seriesId: string;
  seriesTitle: string;
  seasonNumber: number;
  episodeNumber: number;
  totalEpisodes: number;
  episodePlans: EpisodePlanItem[];
}

export type DialogueEmotion =
  | 'neutral'
  | 'angry'
  | 'sad'
  | 'shocked'
  | 'tender'
  | 'sarcastic'
  | 'whisper';

export type BibleAssetKind =
  | 'portrait'
  | 'turnaround'
  | 'expression_sheet'
  | 'costume_detail'
  | 'prop_view'
  | 'scene_state'
  | 'other';

export interface BibleAssetRef {
  /** Stable slot id, e.g. yunjue-turnaround. */
  id: string;
  kind: BibleAssetKind;
  label: string;
  /** Path relative to the CineForge project directory (may traverse h3-media junction). */
  path: string;
  seed?: number;
  width?: number;
  height?: number;
  updatedAt?: string;
}

export interface PropAsset {
  id: string;
  name: string;
  description?: string;
  referenceImagePath?: string;
  bibleAssets?: BibleAssetRef[];
}

export interface CharacterAsset {
  id: string;
  name: string;
  role: 'protagonist' | 'antagonist' | 'supporting' | 'narrator';
  gender?: CharacterGender;
  ageGroup?: CharacterAgeGroup;
  bio: string;
  /** Immutable visual anchors used across all shots for character consistency */
  visualAnchors: {
    ageAndBuild: string;
    faceAndHair: string;
    outfit: string;
    signatureItem: string;
    compiledPromptEn: string;
  };
  voice: {
    speakerId: string;
    rate: number; // 0.75 - 1.35
    defaultEmotion: DialogueEmotion;
    refAudioPath?: string; // relative to project dir
    previewText?: string; // editable/auto-generated voice audition line
    /** H3 原生生成使用的固定音色/语速/咬字描述；比年龄性别推断更稳定。 */
    timbrePrompt?: string;
  };
  referenceImagePath?: string; // relative to project dir
  bibleAssets?: BibleAssetRef[];
  seed: number;
  locked: boolean;
}

export interface LocationAsset {
  id: string;
  name: string;
  timeOfDay: string;
  atmosphere: string;
  visualPromptEn: string;
  referenceImagePath?: string;
  bibleAssets?: BibleAssetRef[];
  locked: boolean;
}

export interface DialogueAlignmentCue {
  /** 相对当前 take 源媒体起点的秒数。 */
  startSec: number;
  endSec: number;
  /** 识别文本；导出前会尽量用剧本原文校正错字和标点。 */
  text: string;
  speakerName?: string;
  /** 与 ShotDialogueLine.id 对应，用于逐句覆盖配音和字幕。 */
  lineId?: string;
  confidence?: number;
}

export interface ShotDialogueAlignment {
  provider?: 'asr' | 'manual' | 'tts' | 'estimated' | string;
  language?: string;
  alignedAt?: string;
  cues: DialogueAlignmentCue[];
}

export interface ShotTake {
  id: string;
  createdAt: string;
  kind: 'animatic' | 'keyframe' | 'video';
  mediaPath: string; // relative to project dir
  endFramePath?: string;
  seed: number;
  engineUsed: string;
  promptSnapshot: string;
  audioSynced?: boolean;
  audioLeadInSec?: number;
  /** 视频文件是否包含 H3 同次生成的对白、环境声、音效或配乐。 */
  nativeAudio?: boolean;
  /** 生成端质量档；draft 是快速预览源，final 是目标清晰度/步数源。 */
  generationProfile?: 'draft' | 'final';
  /** H3 原生声轨的真实对白时间戳；缺失时导出层才回退到剧本/TTS 估算。 */
  dialogueAlignment?: ShotDialogueAlignment;
  /** 用户在 DAW/外部工具中混好的整镜声轨；存在时替换该 take 的 H3 原生音轨。 */
  audioOverridePath?: string;
  audioOverrideLabel?: string;
  /** H3 生成时实际采用的跨镜声音/长镜头策略，便于排查与重生成。 */
  h3Generation?: H3TakeGenerationMeta;
  /** 单镜素材来源模式：draft/candidate 为本地生成质量档，imported 为外部导入素材。 */
  usage?: 'draft' | 'candidate' | 'imported';
  /** 旧版本/非当前声画路线素材默认从版本条隐藏，但不删除。 */
  archived?: boolean;
}

export type H3ContinuityPreference = 'auto' | 'reference' | 'bridge' | 'independent';

export type H3ContinuityMode =
  | 'independent'
  | 'prompt'
  | 'audio_reference'
  | 'seamless_bridge'
  | 'coherent_transition'
  | 'clip_guide'
  | 'context_window';

export type H3AudioReferenceRelation =
  | 'reference'
  | 'weak_reference'
  | 'partially_copy'
  | 'fully_copy';

export interface H3TakeGenerationMeta {
  engineMode?: 'i2v' | 'r2v' | 'context';
  continuity?: H3ContinuityMode;
  audioReferenceLabel?: string;
  audioRelation?: H3AudioReferenceRelation;
  contextWindows?: boolean;
  guideCount?: number;
  /** 连贯镜头桥接使用的上一镜尾段视频/关键帧参考标签。 */
  bridgeVideoLabel?: string;
  bridgeTailSec?: number;
  /** 连贯转场在首帧（上一镜末帧）与本镜关键帧之间增加的过渡秒数（默认 2 秒）。 */
  coherentTransitionLeadSec?: number;
  /** 连贯转场把本镜关键帧锚定到的 H3 目标帧序号（24fps 下 2 秒 = 48 帧）。 */
  coherentGuideFrameIdx?: number;
  /** 连贯转场首帧来源标签（上一镜末帧提取图或上一镜关键帧）。 */
  coherentFirstFrameLabel?: string;
  /** AddGuide 真实视频尾段锚定帧数（5 或 22 帧）。 */
  guideClipFrames?: number;
  /** AddGuide 尾段参考视频来源标签。 */
  guideClipSourceLabel?: string;
  /** 裁剪前包含重叠引导帧的原始生成母带相对路径。 */
  rawUnclippedPath?: string;
  /** 本次 H3 生成实际启用的声音层，便于判断母带是否含内置 BGM。 */
  audioFlags?: {
    dialogue?: boolean;
    sfx?: boolean;
    music?: boolean;
    ambience?: boolean;
  };
  warnings?: string[];
  generatedAt?: string;
  /** 从固定媒体目录同步已有母带时的来源相对路径。 */
  sourceLabel?: string;
  importedAt?: string;
}

export interface ShotDialogue {
  speakerId: string;
  speakerName: string;
  text: string;
  emotion: DialogueEmotion;
  audioPath?: string; // relative to project dir
  audioDurationSec?: number;
}

export type DialogueVoiceSource = 'h3_native' | 'tts' | 'upload';

export interface ShotDialogueLine {
  id: string;
  speakerId: string;
  speakerName: string;
  text: string;
  emotion: DialogueEmotion;
  pauseAfterSec?: number;
  audioPath?: string; // relative to project dir；TTS 或上传覆盖音频均复用该字段
  audioDurationSec?: number;
  /** 未设置时按工程音频模式和旧 audioPath 兼容推断；h3_native 表示显式保留 H3 原声。 */
  voiceSource?: DialogueVoiceSource;
  /** 覆盖配音相对 ASR 起点的额外偏移（秒）；正数延后。 */
  dubOffsetSec?: number;
  /** 同一句台词或连续声音跨过剪辑点；生成提示词需写入 scenetrans。 */
  continuesAcrossCut?: boolean;
  /** 本镜开头承接上一镜跨切过来的台词/声音。 */
  carriedFromPreviousCut?: boolean;
  /** 标记跨剪辑点的同一声音事件，用于联动相邻镜头和取消配对。 */
  crossCutGroupId?: string;
}

export interface ShotAudioCue {
  /** 工程目录相对路径；H3 文件型工程可通过 h3-media Junction 访问。 */
  path: string;
  /** 相对镜头起点的偏移（秒）。 */
  offsetSec?: number;
  volume?: number;
  kind?: 'sfx' | 'ambience' | 'sting';
  /** auto 为管线扫描/程序生成；imported 为用户在剪辑工作流中显式导入或指定。 */
  source?: 'auto' | 'imported' | 'library' | 'generated';
  label?: string;
}

export interface ShotSubShot {
  id: string;
  /** 本镜时间轴内该子机位起始秒数（首子镜为 0，后续转为官方 [Shot N] At MM:SS.mmm）。 */
  startSec: number;
  shotSize?: ShotSize;
  cameraAngle?: CameraAngle;
  cameraMove?: CameraMove;
  /** 英文（或经本地翻译）的三层纵深与 180° 轴线画面描述。 */
  visualPromptEn: string;
  /** 该子机位内出声的角色 ID 列表。 */
  speakerIds?: string[];
  /** 显式绑定到该子机位的 ShotDialogueLine.id 列表。 */
  dialogueLineIds?: string[];
  /** 该子机位切入时的锁脸/锁服饰关键帧参考路径（通过 MiniMaxH3AddGuide 在子机位起始帧锚定，防止切反打脱脸或 3D 动漫化）。 */
  keyframePath?: string;
}

export interface ShotItem {
  id: string;
  index: number;
  sceneId?: string;
  beat: BeatTag;
  title: string;
  durationSec: number;
  shotSize: ShotSize;
  cameraMove: CameraMove;
  cameraAngle?: CameraAngle;
  transitionIn: TransitionType;
  characterIds: string[];
  locationId?: string;
  extrasDescription?: string;
  visualDescriptionZh: string;
  visualPromptEn: string;
  negativePromptEn: string;
  dialogue?: ShotDialogue;
  dialogueLines?: ShotDialogueLine[];
  /** 与镜头绑定的音效/环境声；按镜头时间轴自动对齐。 */
  audioCues?: ShotAudioCue[];
  takes: ShotTake[];
  activeTakeId?: string;
  endFramePath?: string;
  /** 与上一镜使用尾段视频 + 当前关键帧做视觉桥接，形成近似长镜头的连贯剪辑。 */
  bridgeWithPrevious?: boolean;
  /** 桥接时引用上一镜尾部的秒数；缺省 2 秒。 */
  bridgeTailSec?: number;
  /** 额外的中间/桥接关键帧；缺省使用本镜首帧关键帧。 */
  bridgeKeyframePath?: string;
  /** H3 单次生成镜内多机位导演时间轴（>=2 时按 [Shot 1] / [Shot 2] At ... 原生切镜）。 */
  subShots?: ShotSubShot[];
  /** 显式指定该镜使用的朝向实景空镜板（如 wensword_cliff-north.png）。 */
  locationPlatePath?: string;
  /** 固定 180° 轴线、人物屏幕左右方位与主光照方向备注，注入关键帧与 H3 提示词。 */
  spatialAxisNote?: string;
  /** 生成本镜关键帧时，自动将上一镜尾帧/关键帧作为空间与光影锚点。 */
  anchorPrevVisualForKeyframe?: boolean;
  /** 跨镜启用 MiniMaxH3AddGuide 真实视频尾段 + 同期声音轨锚定的帧数（5 或 22）。 */
  guideClipFrames?: 5 | 22;
  /** 在 guideClipFrames 之后额外偏移多少帧锚定本镜关键帧（缺省 0，即紧接引导尾段帧切入）。 */
  guideClipKeyframeOffsetFrames?: number;
  status: 'draft' | 'rendering' | 'ready' | 'error';
  lastError?: string;
}

export interface EditConfig {
  colorGrade: ColorGradePreset;
  subtitleStyle: SubtitleStyle;
  /** h3_native：优先使用 H3 原生声画；post_mix：使用显式导入的配音/BGM/音效后期混音。 */
  audioMode?: 'h3_native' | 'post_mix';
  /** H3 原生生成时的跨镜音乐/环境声连续性偏好；缺省为自动。 */
  h3Continuity?: H3ContinuityPreference;
  /** 是否让 H3 在同次生成中创作 BGM；新工作流默认关闭，改由后期氛围音乐组统一铺乐。 */
  h3NativeMusic?: boolean;
  /** 导出时自动做镜头间响度统一、防爆音和对白安全淡化；缺省开启。 */
  audioAutoConform?: boolean;
  /** 实验性：对无 BGM 的 H3 原生床启用 CPU 降噪/限幅修复；缺省关闭，避免二次处理损伤原声。 */
  nativeAudioCleanup?: boolean;
  /** 用户在 DAW 中完成的整集混音母带；存在且启用时，导出层用它统一所有镜头声轨。 */
  masterAudioPath?: string;
  masterAudioLabel?: string;
  masterAudioEnabled?: boolean;
  bgmPath?: string;
  bgmSource?: 'auto' | 'imported' | 'generated';
  /** 音乐文件的起始播放位置（秒）；用于跳过曲目开头过长的弱奏。 */
  bgmSourceInSec?: number;
  /** 当前 BGM 配置对应的预览/混音镜头区间；缺省表示整集。 */
  bgmStartShotId?: string;
  bgmEndShotId?: string;
  useProceduralBgm: boolean;
  bgmEnabled?: boolean;
  bgmVolume: number; // 0.0 - 1.0
  bgmAutoDucking: boolean;
  /** 氛围音乐库选曲计划；用户只选情绪组与随机/固定/顺序策略，不直接管理音频文件。 */
  musicPlan?: EpisodeMusicPlan;
  sfxEnabled?: boolean;
  sfxVolume?: number; // 0.0 - 1.0
  fps: 24 | 30;
  letterbox239: boolean;
}

export type MusicSelectionMode = 'random' | 'fixed' | 'sequence';

export type CanonicalMusicMood =
  | 'fate_mystery'
  | 'sect_oppression'
  | 'sorrow_defiance'
  | 'awakening_awe'
  | 'battle_action'
  | 'calm_emotion'
  | 'daily_light'
  | 'custom';

export interface MusicLibraryTrack {
  id: string;
  file: string;
  title: string;
  displayName?: string;
  artist?: string;
  sourceUrl?: string;
  license?: string;
  licenseUrl?: string;
  attribution?: string;
  durationSec?: number;
  bpm?: number | null;
  /** 扫描阶段补全的本机绝对路径；不写入工程 JSON。 */
  absPath?: string;
  moods: string[];
  moodGroups?: string[];
  useFor?: string;
  relativePath?: string;
  generation?: {
    provider?: string;
    model?: string;
    prompt?: string;
    seed?: number;
    durationSec?: number;
    createdAt?: string;
    updatedAt?: string;
    firstCreatedAt?: string;
    generationKey?: string;
    segmentId?: string;
  };
}

export interface MusicMoodGroup {
  id: string;
  label: string;
  canonical?: CanonicalMusicMood;
  trackIds: string[];
}

export interface MusicLibrary {
  schemaVersion?: number;
  id: string;
  name: string;
  root: string;
  manifestPath: string;
  tracks: MusicLibraryTrack[];
  groups: MusicMoodGroup[];
}

export interface MusicSelectionRule {
  moodId: string;
  mode: MusicSelectionMode;
  fixedTrackId?: string;
  /** 随机种子；同一工程/段落保存后可复现选曲。 */
  seed?: number;
  /** 顺序播放游标；由软件在一次整集规划后推进。 */
  cursor?: number;
  volume?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
  ducking?: 'gentle' | 'off' | 'dialogue_sidechain';
}

export interface EpisodeMusicPlan extends MusicSelectionRule {
  enabled: boolean;
  /** 根据镜头 beat、对白密度和时长自动细分氛围段。 */
  autoByBeat?: boolean;
  /** 后续 H3 生成时关闭模型内置 BGM，只保留对白/动作/环境声床。 */
  musicFreeH3Bed?: boolean;
  /** 已混在 H3 母带中的 BGM 无法无损剥离；显式叠加仅用于测试，默认关闭。 */
  allowOverNativeMusic?: boolean;
  /** 按镜头/时间覆盖默认氛围；未配置的区间继承整集规则。 */
  segments?: MusicCueSegment[];
  /** 单镜音乐策略；用于保留旧 H3 母带内置配乐或标记待重生成镜头。 */
  shotPolicies?: Record<string, MusicShotPolicy>;
}

export interface MusicShotPolicy {
  /** 是否允许后期外部音乐总线覆盖该镜头。 */
  externalBed?: boolean;
  /** 是否保留 H3 母带中已经混合的音乐。 */
  keepNativeMusic?: boolean;
  /** 用户在界面中手动指定；手动选择优先于新 Take 的自动音频标记。 */
  manual?: boolean;
  note?: string;
}

export interface MusicCueSegment extends MusicSelectionRule {
  id: string;
  startShotId?: string;
  endShotId?: string;
  startSec?: number;
  endSec?: number;
  /** 曲目源入点（秒），用于跳过过长前奏。 */
  sourceInSec?: number;
  transition?: 'cut' | 'crossfade' | 'silence_then_fade';
  crossfadeSec?: number;
  enabled?: boolean;
}

export interface ResolvedMusicCue {
  segmentId: string;
  moodId: string;
  trackId: string;
  trackFile: string;
  startSec: number;
  endSec: number;
  sourceInSec: number;
  fadeInSec: number;
  fadeOutSec: number;
  volume: number;
  transition: MusicCueSegment['transition'];
  crossfadeSec: number;
  selectionMode: MusicSelectionMode;
}

export interface ScanMusicLibrariesResult {
  libraries: MusicLibrary[];
  groups: MusicMoodGroup[];
  warnings: string[];
}

export interface StableAudioRuntimeStatus {
  reachable: boolean;
  version?: string;
  rootPath: string;
  pythonPath: string;
  modelsDir: string;
  checkpointName: string;
  textEncoderName: string;
  checkpointReady: boolean;
  textEncoderReady: boolean;
  missingModels: string[];
  nodeReady: boolean;
  error?: string;
}

export interface H3RuntimeModelStatus {
  id: string;
  group: 'h3_core' | 'qwen_image_21' | 'stable_audio_3' | 'h3_ref2va';
  label: string;
  relPath: string;
  destPath: string;
  expectedBytes: number;
  currentBytes: number;
  complete: boolean;
  state: 'complete' | 'partial' | 'missing';
  defaultSelected: boolean;
}

export interface H3RuntimeInstallStatus {
  comfyRootPath: string;
  modelsDir: string;
  pythonPath: string;
  sherpaRootPath: string;
  comfyFrameworkReady: boolean;
  pythonExists: boolean;
  torchReady: boolean;
  h3CoreReady: boolean;
  qwenImageReady: boolean;
  stableAudioReady: boolean;
  h3Ref2vaReady: boolean;
  sherpaReady: boolean;
  allRequiredReady: boolean;
  models: H3RuntimeModelStatus[];
}

export interface H3RuntimeInstallOptions {
  mirror?: 'cn_mirror' | 'official';
  includeSherpaAsr?: boolean;
  includeStableAudio?: boolean;
  includeRef2va?: boolean;
}

export interface H3RuntimeInstallResult {
  status: H3RuntimeInstallStatus;
  completed: string[];
  skipped: string[];
  warnings: string[];
}

export interface GenerateMusicTrackRequest {
  projectId: string;
  segmentId?: string;
  moodId?: string;
  prompt?: string;
  durationSec?: number;
  seed?: number;
  bindSegmentId?: string;
  /** 同一稳定键只保留一首 AI 曲目；默认按氛围生成。 */
  generationKey?: string;
  /** 重生成时显式替换的曲目 ID；通常是当前段落 fixedTrackId。 */
  replaceTrackId?: string;
  /** 已有同键曲目时直接复用，不再次调用模型。 */
  ifMissing?: boolean;
  /** 手动生成新版本时保留旧曲目与旧音频文件，不覆盖当前 AI 配乐。 */
  preserveExisting?: boolean;
}

export interface GeneratedMusicTrackResult extends ScanMusicLibrariesResult {
  libraryId: string;
  trackId: string;
  globalTrackId: string;
  title: string;
  absPath: string;
  durationSec?: number;
  prompt: string;
  seed: number;
  reused?: boolean;
}

export interface RemoveMusicTrackOptions {
  /** AI 受管音频可随列表删除；外部导入默认只移除索引并保留媒体文件。 */
  deleteFile?: boolean;
}

export interface RemoveMusicTrackResult extends ScanMusicLibrariesResult {
  removedTrackId: string;
  deletedFile: boolean;
}

export interface DramaProject {
  id: string;
  title: string;
  logline: string;
  genre: DramaGenre;
  aspectRatio: AspectRatio;
  visualStyle: VisualStyle;
  targetDurationSec: number;
  createdAt: string;
  updatedAt: string;
  scriptSummary: string;
  characters: CharacterAsset[];
  locations: LocationAsset[];
  props?: PropAsset[];
  shots: ShotItem[];
  editConfig: EditConfig;
  lastExportPath?: string;
  lastFcpxmlPath?: string;
  lastSrtPath?: string;
  series?: SeriesMetadata;
  seasons?: SeasonItem[];
  activeSeasonId?: string;
  activeEpisodeId?: string;
  /** Active episode's scenes (场), projected & synced with seasons[active]. */
  scenes?: SceneItem[];
  /** 外部文件型制片管线目录；媒体可放在仓库或独立媒体盘，不复制进工程目录。 */
  pipeline?: {
    kind: 'h3_file_pipeline';
    productionDir: string;
    mediaRoot?: string;
  };
  /** 用户指定的工程根目录；缺省位于应用工作区 projects/<id>。 */
  directory?: string;
}

export interface ProjectSummary {
  id: string;
  title: string;
  genre: DramaGenre;
  aspectRatio: AspectRatio;
  visualStyle: VisualStyle;
  shotCount: number;
  updatedAt: string;
  coverPath?: string;
  seriesId?: string;
  seriesTitle?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  totalEpisodes?: number;
  seasonCount?: number;
  episodeCount?: number;
  totalShotCount?: number;
  directory?: string;
  productionDir?: string;
  pipelineKind?: 'h3_file_pipeline';
}

export interface H3ComfySettings {
  profile: 'draft' | 'final';
  timeoutMin: number;
  /** @deprecated 旧后期配音开关；新逻辑使用 audioMode 与 native* 分项。 */
  externalDialogue: boolean;
  audioMode?: 'native' | 'post_dub';
  nativeDialogue?: boolean;
  nativeSfx?: boolean;
  nativeMusic?: boolean;
  nativeAmbience?: boolean;
  /** 引擎级默认连续性策略；工程 editConfig.h3Continuity 可覆盖。 */
  continuityMode?: H3ContinuityPreference;
  /** 作为下一镜声音参考的上一镜尾部长度（秒）。 */
  audioTailSec?: number;
  /** 超过模型舒适时长的连续长镜头允许使用 ContextWindows。 */
  enableContextWindows?: boolean;
  refImageSize: 'match' | 'max';
  diffusionModel?: string;
  refModel?: string;
  textEncoder?: string;
  videoVae?: string;
  audioVae?: string;
  turboLora?: string;
  refTurboLora?: string;
}

export interface EngineSettings {
  workspaceDir: string;
  autoVramHandoff: boolean;
  preferNvenc: boolean;
  llm: {
    mode: 'managed_llama_cpp' | 'external_openai' | 'offline_template';
    llamaServerPath: string;
    modelPath: string;
    port: number;
    gpuLayers: number;
    ctxSize: number;
    externalBaseUrl: string;
    externalModel: string;
    externalApiKey: string;
  };
  sdLocal: {
    enabled: boolean;
    sdCliPath: string;
    diffusionModelPath: string;
    llmEncoderPath: string;
    vaePath: string;
    steps: number;
    cfgScale: number;
    useRefLock: boolean;
    offloadToCpu: boolean;
  };
  videoLocal: {
    enabled: boolean;
    sdCliPath: string;
    diffusionModelPath: string;
    highNoiseModelPath: string;
    loraDir: string;
    highNoiseLoraName: string;
    lowNoiseLoraName: string;
    t5EncoderPath: string;
    vaePath: string;
    preset: 'wan22_i2v_a14b_4step' | 'fastwan_3step' | 'wan22_standard';
    steps: number;
    highNoiseSteps: number;
    cfgScale: number;
    fps: number;
    defaultFrames: number;
    offloadToCpu: boolean;
    s2vEnabled?: boolean;
    s2vModelPath?: string;
    audioEncoderPath?: string;
    s2vLoraName?: string;
    s2vSteps?: number;
    s2vCfgScale?: number;
  };
  comfy: {
    enabled: boolean;
    baseUrl: string;
    imageProfile: 'auto' | 'flux_fp8' | 'z_image_turbo' | 'sdxl' | 'qwen_image21' | 'custom';
    videoProfile:
      | 'auto'
      | 'minimax_h3'
      | 'wan22_ti2v_5b'
      | 'wan22_i2v_fp8'
      | 'ltx2_i2v'
      | 'custom';
    checkpointName: string;
    unetName: string;
    clipName1: string;
    clipName2: string;
    vaeName: string;
    videoModelName: string;
    videoVaeName: string;
    faceLockMode: 'auto' | 'pulid' | 'kontext' | 'ipadapter' | 'anchor_only';
    customImageWorkflowJson: string;
    customVideoWorkflowJson: string;
    rootPath?: string;
    pythonPath?: string;
    autoStart?: boolean;
    stableAudio?: {
      checkpointName?: string;
      textEncoderName?: string;
      steps?: number;
      cfg?: number;
      samplerName?: string;
      scheduler?: string;
      maxDurationSec?: number;
    };
    h3: H3ComfySettings;
  };
  tts: {
    provider: 'qwen3_tts' | 'windows_sapi' | 'sherpa_onnx' | 'http_local';
    qwenPythonPath: string;
    qwenServerScriptPath: string;
    qwenModelDir: string;
    qwenPort: number;
    windowsVoiceName: string;
    sherpaExePath: string;
    sherpaModelPath: string;
    sherpaVoicesPath: string;
    sherpaTokensPath: string;
    sherpaDataDir: string;
    sherpaDictDir: string;
    sherpaLexiconPath: string;
    httpBaseUrl: string;
    httpEngineType: 'openai_compat' | 'indextts' | 'cosyvoice';
    httpDefaultVoice: string;
  };
}

export interface GpuStatus {
  available: boolean;
  name: string;
  vramUsedMB: number;
  vramTotalMB: number;
  utilizationPct: number;
  llamaManagedRunning: boolean;
  llamaManagedModel?: string;
  qwenTtsRunning?: boolean;
}

export interface ComfyCapabilities {
  reachable: boolean;
  url: string;
  error?: string;
  vramTotalMB?: number;
  checkpoints: string[];
  unets: string[];
  clips: string[];
  vaes: string[];
  hasFlux: boolean;
  hasPulid: boolean;
  hasKontext: boolean;
  hasIpAdapter: boolean;
  hasWanVideo: boolean;
  hasLtxVideo: boolean;
  hasMiniMaxH3: boolean;
  hasQwenImage21: boolean;
  h3Models?: {
    fl2va?: string;
    ref2va?: string;
    textEncoder?: string;
    videoVae?: string;
    audioVae?: string;
    turboLora?: string;
    refTurboLora?: string;
    ready: boolean;
    r2vReady?: boolean;
  };
  h3Features?: {
    r2v: boolean;
    addGuide: boolean;
    contextWindows: boolean;
    contextWindowsSequential?: boolean;
    blockSparseAttention?: boolean;
    audioDecode: boolean;
    lastFrame: boolean;
  };
  qwenImageModels?: {
    diffusion?: string;
    textEncoder?: string;
    vae?: string;
    ready: boolean;
  };
  recommendedImageProfile: 'flux_fp8' | 'z_image_turbo' | 'sdxl' | 'qwen_image21';
  recommendedVideoProfile:
    | 'minimax_h3'
    | 'wan22_ti2v_5b'
    | 'wan22_i2v_fp8'
    | 'ltx2_i2v'
    | null;
}

export interface FfmpegStatus {
  available: boolean;
  version: string;
  nvencAvailable: boolean;
  assFilterAvailable: boolean;
}

export interface TaskProgressEvent {
  taskId: string;
  category: 'llm' | 'comfy' | 'tts' | 'render' | 'bible';
  message: string;
  progress: number; // 0 - 100
  startedAt?: number;
  elapsedSec?: number;
  etaSec?: number;
  done?: boolean;
  error?: string;
}

export interface PacingCheckItem {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface PacingReport {
  score: number;
  totalDurationSec: number;
  avgShotDurationSec: number;
  checks: PacingCheckItem[];
  tips: string[];
}

export interface GenerateBlueprintInput {
  projectId: string;
  title: string;
  idea: string;
  genre: DramaGenre;
  aspectRatio: AspectRatio;
  visualStyle: VisualStyle;
  targetDurationSec: number;
}

export interface GenerateCharacterInput {
  brief: string;
  role?: CharacterAsset['role'];
  gender?: CharacterGender | 'auto';
  ageGroup?: CharacterAgeGroup | 'auto';
  existingCharacterId?: string;
  generatePortrait?: boolean;
}

export type PipelineAssetKind =
  | 'character'
  | 'prop'
  | 'scene'
  | 'keyframe'
  | 'video'
  | 'audio'
  | 'subtitle'
  | 'report'
  | 'other';

export interface PipelineAsset {
  id: string;
  label: string;
  group: string;
  kind: PipelineAssetKind;
  absPath: string;
  relPath: string;
  sizeBytes: number;
  modifiedAt: string;
  url?: string;
  meta?: Record<string, string | number | boolean | null>;
}

export interface PipelineShotStatus {
  shotId: string;
  index: number;
  title: string;
  durationSec: number;
  keyframe: PipelineAsset | null;
  video: PipelineAsset | null;
  renderProfile?: string;
  renderSteps?: number;
  renderElapsedSec?: number;
  status: 'rendered' | 'rendering_or_missing_video' | 'keyframe_only' | 'missing_keyframe';
}

export interface PipelineSnapshot {
  schema: 'cineforge.pipelineSnapshot/v1';
  available: boolean;
  productionId: string;
  productionDir: string;
  mediaRoot: string;
  updatedAt: string;
  groups: Record<string, PipelineAsset[]>;
  shots: PipelineShotStatus[];
  counts: {
    bible: number;
    keyframes: number;
    videos: number;
    audio: number;
    subtitles: number;
  };
  reports: Array<{ name: string; absPath: string; url?: string }>;
}

export type BibleCategory = 'characters' | 'props' | 'scenes';

export interface BiblePlanItem {
  id: string;
  category: BibleCategory;
  ownerId: string;
  ownerName: string;
  kind: BibleAssetKind;
  label: string;
  prompt: string;
  width: number;
  height: number;
  dependsOn?: string;
  exists: boolean;
  absPath: string;
  relPath: string;
  sizeBytes?: number;
  modifiedAt?: string;
  seed?: number;
  url?: string;
}

export interface SyncEditTimelineResult {
  changed: boolean;
  project: DramaProject;
  updatedShotIds?: string[];
}

export interface BiblePlan {
  available: boolean;
  productionDir: string;
  mediaRoot: string;
  scriptPath?: string;
  defaults?: {
    steps?: number;
    cfgScale?: number;
    sampler?: string;
    scheduler?: string;
  };
  items: BiblePlanItem[];
  counts: {
    total: number;
    ready: number;
    missing: number;
    characters: number;
    props: number;
    scenes: number;
  };
}

export interface GenerateBibleInput {
  productionDir: string;
  projectId?: string;
  target?: 'all' | 'characters' | 'sheets' | 'portraits' | 'props' | 'scenes';
  onlyId?: string;
  ownerId?: string;
  characterId?: string;
  locationId?: string;
  force?: boolean;
  steps?: number;
  /** 生成前把角色当前导入/选定的定妆照同步为肖像依赖；仅用于“按定妆照补全全套”。 */
  syncReferencePortrait?: boolean;
  /** 强制以当前定妆照为身份参考生成标准肖像，而不是直接复制为最终肖像。 */
  generatePortraitFromReference?: boolean;
  /** 单槽手动重绘时使用新的随机变体种子，避免固定 seed 与 Comfy 缓存返回同图。 */
  varySeed?: boolean;
}

export interface GenerateBibleResult {
  ok: boolean;
  cancelled?: boolean;
  code?: number;
  productionDir: string;
  tail?: string;
  plan?: BiblePlan;
}

export interface RemoveBibleOwnerInput {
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

export interface PreviewMusicBedSpan {
  shotId: string;
  startSec: number;
  durationSec: number;
}

export interface PreviewMusicBedCue {
  id: string;
  segmentId: string;
  trackId: string;
  startSec: number;
  endSec: number;
  sourceInSec: number;
  fadeInSec: number;
  fadeOutSec: number;
}

export interface PreviewMusicBedResult {
  relativePath: string;
  totalDurationSec: number;
  spans: PreviewMusicBedSpan[];
  cues: PreviewMusicBedCue[];
  warnings: string[];
}

export interface CineForgeBridge {
  getAppInfo(): Promise<{ version: string; platform: string; defaultWorkspace: string }>;
  getSettings(): Promise<EngineSettings>;
  saveSettings(settings: EngineSettings): Promise<EngineSettings>;
  pickFile(options: { title: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
  pickFiles(options: { title: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<string[]>;
  pickDirectory(title: string): Promise<string | null>;
  openPathInShell(absOrProjectPath: string, projectId?: string): Promise<void>;
  toMediaUrl(projectId: string, relPath: string): string;
  toLocalPipelineUrl(absPath: string): string;
  getPipelineSnapshot(productionDir?: string): Promise<PipelineSnapshot>;
  scanMusicLibraries(projectId: string): Promise<ScanMusicLibrariesResult>;
  updateMusicTrackGroups(
    projectId: string,
    libraryId: string,
    trackId: string,
    groupIds: string[],
  ): Promise<ScanMusicLibrariesResult>;
  importMusicTracks(
    projectId: string,
    input: { filePaths: string[]; moodId?: string },
  ): Promise<ScanMusicLibrariesResult>;
  removeMusicTrack(
    projectId: string,
    libraryId: string,
    trackId: string,
    options?: RemoveMusicTrackOptions,
  ): Promise<RemoveMusicTrackResult>;
  getStableAudioStatus(): Promise<StableAudioRuntimeStatus>;
  startStableAudioRuntime(): Promise<StableAudioRuntimeStatus>;
  generateMusicTrack(input: GenerateMusicTrackRequest): Promise<GeneratedMusicTrackResult>;
  renderPreviewMusicBed(projectId: string): Promise<PreviewMusicBedResult | null>;
  syncEditTimeline(projectId: string): Promise<SyncEditTimelineResult>;
  getBiblePlan(productionDir: string): Promise<BiblePlan>;
  generateBibleAssets(input: GenerateBibleInput): Promise<GenerateBibleResult>;
  removeBibleOwner(input: RemoveBibleOwnerInput): Promise<RemoveBibleOwnerResult>;
  syncBiblePlanToProject(projectId: string, productionDir: string): Promise<DramaProject>;

  // Projects
  listProjects(): Promise<ProjectSummary[]>;
  createProject(input: {
    title?: string;
    genre: DramaGenre;
    aspectRatio: AspectRatio;
    visualStyle: VisualStyle;
    idea?: string;
    targetDurationSec?: number;
    parentDir?: string;
  }): Promise<DramaProject>;
  openProjectDirectory(projectId: string): Promise<string>;
  importPipelineProject(productionDir?: string): Promise<DramaProject>;
  getProject(projectId: string): Promise<DramaProject>;
  saveProject(project: DramaProject): Promise<DramaProject>;
  selectEpisode(projectId: string, seasonId: string, episodeId: string): Promise<DramaProject>;
  mergeLegacySeries(primaryProjectId: string): Promise<{ project: DramaProject; mergedCount: number }>;
  duplicateProject(projectId: string): Promise<DramaProject>;
  deleteProject(projectId: string): Promise<void>;
  importMediaAsset(
    projectId: string,
    targetDir: 'characters' | 'locations' | 'shots' | 'audio' | 'h3-media',
    sourceAbsPath: string,
    prefix?: string,
  ): Promise<string>;

  // Hardware & Local Engines
  getGpuStatus(): Promise<GpuStatus>;
  getFfmpegStatus(): Promise<FfmpegStatus>;
  listWindowsVoices(): Promise<Array<{ name: string; culture: string; gender: string }>>;
  startLlamaServer(): Promise<{ ok: boolean; message: string }>;
  stopLlamaServer(): Promise<void>;
  testLlmConnection(): Promise<{ ok: boolean; message: string; latencyMs?: number }>;
  inspectComfy(): Promise<ComfyCapabilities>;
  getH3RuntimeStatus(): Promise<H3RuntimeInstallStatus>;
  installH3Runtime(options?: H3RuntimeInstallOptions): Promise<H3RuntimeInstallResult>;
  startComfyRuntime(): Promise<StableAudioRuntimeStatus>;
  testTtsPreview(
    text: string,
    voiceSettings?: Partial<CharacterAsset['voice']> & {
      gender?: CharacterGender;
      ageGroup?: CharacterAgeGroup;
    },
    projectId?: string,
  ): Promise<{ audioDataUrl: string; durationSec: number }>;

  // Workflow Actions
  generateBlueprintAndBible(input: GenerateBlueprintInput): Promise<{
    project: DramaProject;
    modeUsed: 'llm' | 'offline_template';
    warning?: string;
  }>;
  generateStoryboardShots(projectId: string): Promise<{
    project: DramaProject;
    modeUsed: 'llm' | 'offline_template';
    warning?: string;
  }>;
  refineSingleShot(projectId: string, shotId: string, instruction: string): Promise<{
    project: DramaProject;
    modeUsed: 'llm' | 'offline_template';
  }>;
  generateCharacterSheet(projectId: string, characterId: string, engine: 'auto' | 'sd_local' | 'comfy' | 'animatic'): Promise<DramaProject>;
  generateLocationSheet(projectId: string, locationId: string, engine: 'auto' | 'sd_local' | 'comfy' | 'animatic'): Promise<DramaProject>;
  generateAllBibleAssets(projectId: string): Promise<{ project: DramaProject; completed: number; failed: number }>;
  generateShotMedia(
    projectId: string,
    shotId: string,
    mode: 'animatic' | 'keyframe' | 'video' | 'auto',
  ): Promise<DramaProject>;
  generateBatchMedia(
    projectId: string,
    kind: 'keyframe_or_animatic' | 'video',
    options?: BatchMediaOptions,
  ): Promise<BatchMediaResult>;
  importNativeVideos(
    projectId: string,
    filePaths: string[],
    options?: { autoAlign?: boolean },
  ): Promise<ImportNativeVideosResult>;
  scanNativeVideoFolder(dirPath: string): Promise<ScanNativeFolderResult>;
  syncNativeMasters(
    projectId: string,
    options?: { autoAlign?: boolean },
  ): Promise<SyncNativeMastersResult>;
  autoProduceDrama(
    projectId: string,
    blueprintInput?: GenerateBlueprintInput,
    options?: { generateVideo?: boolean },
  ): Promise<{ project: DramaProject; summary: string }>;
  planSeasonOutline(
    projectId: string,
    input: { seasonNumber: number; totalEpisodes: number; premise?: string },
  ): Promise<{
    project: DramaProject;
    modeUsed: 'llm' | 'offline_template';
    warning?: string;
  }>;
  aiEditScript(
    projectId: string,
    instruction: string,
  ): Promise<{
    project: DramaProject;
    modeUsed: 'llm' | 'offline_template';
    warning?: string;
  }>;
  generateEpisode(
    sourceProjectId: string,
    input: {
      seasonNumber: number;
      episodeNumber: number;
      totalEpisodes: number;
      episodeTitle?: string;
      episodeIdea?: string;
      autoProduceMode: AutoProduceMode;
    },
  ): Promise<{ project: DramaProject; summary: string }>;
  batchProduceSeason(
    sourceProjectId: string,
    input: {
      seasonNumber: number;
      startEpisode: number;
      endEpisode: number;
      totalEpisodes: number;
      autoProduceMode: AutoProduceMode;
    },
  ): Promise<{
    completedEpisodes: Array<{ episodeNumber: number; projectId: string; title: string }>;
    failedEpisodes: Array<{ episodeNumber: number; error: string }>;
    latestProject: DramaProject;
  }>;
  deleteEpisode(
    sourceProjectId: string,
    seasonNumber: number,
    episodeNumber: number,
  ): Promise<{ project: DramaProject | null; deletedProjectId?: string; deletedEpisodeId?: string }>;
  deleteSeason(
    sourceProjectId: string,
    seasonNumber: number,
    deleteAllEpisodes?: boolean,
  ): Promise<{ project: DramaProject | null; deletedCount: number }>;
  testSdLocalImage(): Promise<{ imageDataUrl: string; durationMs: number }>;
  generateCharacter(
    projectId: string,
    input: GenerateCharacterInput,
  ): Promise<{
    project: DramaProject;
    character: CharacterAsset;
    modeUsed: 'llm' | 'offline_template';
    warning?: string;
  }>;
  generateVoicePreviewLine(
    projectId: string,
    characterId: string,
  ): Promise<{
    project: DramaProject;
    previewText: string;
    modeUsed: 'llm' | 'offline_template';
  }>;
  synthesizeShotVoice(projectId: string, shotId: string, lineId?: string): Promise<DramaProject>;
  synthesizeBatchVoices(projectId: string): Promise<{ project: DramaProject; completed: number; failed: number }>;
  alignShotDialogue(projectId: string, shotId: string): Promise<{ project: DramaProject; cueCount: number }>;
  generateSubShotKeyframe(
    projectId: string,
    shotId: string,
    subShotIndex: number,
  ): Promise<DramaProject>;
  alignEpisodeDialogues(
    projectId: string,
    options?: { force?: boolean },
  ): Promise<{
    project: DramaProject;
    aligned: number;
    skipped: number;
    failed: number;
    warnings: string[];
  }>;
  renderFinalVideo(projectId: string, quality?: ExportQuality): Promise<{
    project: DramaProject;
    mp4Path: string;
    srtPath: string;
    fcpxmlPath: string;
    encoderUsed: string;
    durationSec: number;
    quality: ExportQuality;
    draftShotCount: number;
    warnings: string[];
  }>;
  exportSubtitlesAndFcpxml(projectId: string): Promise<{
    project: DramaProject;
    srtPath: string;
    assPath: string;
    fcpxmlPath: string;
  }>;
  cancelActiveTask(taskId: string): Promise<void>;
  onTaskProgress(listener: (event: TaskProgressEvent) => void): () => void;
}
