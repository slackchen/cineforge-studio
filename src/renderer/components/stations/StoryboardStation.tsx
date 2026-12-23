import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Film,
  Image as ImageIcon,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  Wand2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getShotDialogueLines, syncShotDialogueFields } from '../../../shared/dialogueSanitizer';
import { alignH3FrameLength, H3_CONTEXT_TRIGGER_FRAMES } from '../../../shared/h3Continuity';
import { ImageLightbox, type ImagePreviewState } from '../ImageLightbox';
import {
  parseShotIdSelection,
  partitionCheckedH3VideoShots,
  pruneShotIdSelection,
} from '../../../shared/batchSelection';
import {
  BEAT_LABELS,
  CAMERA_ANGLE_PRESETS,
  CAMERA_MOVE_PRESETS,
  EMOTION_PRESETS,
  QWEN3_TTS_SPEAKERS,
  SHOT_SIZE_PRESETS,
  TRANSITION_PRESETS,
  normalizeMandarinSpeakerId,
  resolveCharacterLockedVoice,
} from '../../../shared/presets';
import { compileShotPrompt, resolveShotCameraAngle } from '../../../shared/promptCompiler';
import {
  addSceneToActiveEpisode,
  deleteSceneFromActiveEpisode,
  getActiveHierarchy,
  toggleEpisodeLocation,
  updateSceneInActiveEpisode,
} from '../../../shared/projectHierarchy';
import { StoryboardPipelinePanel } from '../PipelinePanels';
import {
  normalizeBeat,
  normalizeCameraAngle,
  normalizeCameraMove,
  normalizeShotSize,
  normalizeTransition,
} from '../../../shared/shotCompatibility';
import {
  collectShotKeyframeGallery,
  promoteKeyframeTake,
  shotTakeBadge,
  shotTakeVersionLabel,
} from '../../../shared/shotTakes';
import type {
  BatchMediaOptions,
  BatchMediaResult,
  BatchVideoScope,
  BeatTag,
  CameraAngle,
  CameraMove,
  DialogueEmotion,
  DramaProject,
  EngineSettings,
  ShotDialogueLine,
  ShotItem,
  ShotSize,
  ShotSubShot,
  TransitionType,
} from '../../../shared/types';

interface StoryboardStationProps {
  project: DramaProject;
  settings: EngineSettings;
  onUpdateProject: (next: DramaProject) => Promise<void>;
  onGenerateShotMedia: (shotId: string, mode: 'animatic' | 'keyframe' | 'video' | 'auto') => Promise<void>;
  onBatchMedia: (
    kind: 'keyframe_or_animatic' | 'video',
    options?: BatchMediaOptions,
  ) => Promise<BatchMediaResult | void>;
  onSynthShotVoice: (shotId: string, lineId?: string) => Promise<void>;
  onBatchVoices: () => Promise<void>;
  onRefineShot: (shotId: string, instruction: string) => Promise<void>;
  onGoNext: () => void;
}

export function StoryboardStation({
  project,
  settings,
  onUpdateProject,
  onGenerateShotMedia,
  onBatchMedia,
  onSynthShotVoice,
  onBatchVoices,
  onRefineShot,
  onGoNext,
}: StoryboardStationProps) {
  const [selectedId, setSelectedId] = useState<string>(project.shots[0]?.id ?? '');
  const [activeSceneFilterId, setActiveSceneFilterId] = useState<'all' | string>('all');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [refineText, setRefineText] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showArchivedTakes, setShowArchivedTakes] = useState(false);
  const [imagePreview, setImagePreview] = useState<ImagePreviewState | null>(null);
  const [cardMediaView, setCardMediaView] = useState<'active' | 'keyframe'>('active');
  const [batchIncludeSubKeyframes, setBatchIncludeSubKeyframes] = useState(false);
  const [videoScope, setVideoScope] = useState<BatchVideoScope>(
    project.pipeline?.kind === 'h3_file_pipeline' ? 'missing_h3_native' : 'missing_video',
  );
  const [startFromSelected, setStartFromSelected] = useState(false);
  const [autoGenerateMusicAfterVideo, setAutoGenerateMusicAfterVideo] = useState<boolean>(
    () => window.localStorage.getItem('cineforge.storyboard.autoGenerateMusicAfterVideo') === '1',
  );
  const batchSelectionStorageKey = `cineforge.storyboard.batchCheckedIds.${project.id}.${
    project.activeSeasonId ?? 'none'
  }.${project.activeEpisodeId ?? 'none'}`;
  const [batchCheckedIds, setBatchCheckedIds] = useState<Set<string>>(() =>
    parseShotIdSelection(
      window.localStorage.getItem(batchSelectionStorageKey),
      new Set(project.shots.map((shot) => shot.id)),
    ),
  );
  const [checkedVideoConfirm, setCheckedVideoConfirm] = useState<{
    checkedShots: ShotItem[];
    existingH3Shots: ShotItem[];
    pendingShots: ShotItem[];
  } | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!checkedVideoConfirm) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCheckedVideoConfirm(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [checkedVideoConfirm]);

  useEffect(() => {
    window.localStorage.setItem(
      batchSelectionStorageKey,
      JSON.stringify(Array.from(batchCheckedIds)),
    );
  }, [batchSelectionStorageKey, batchCheckedIds]);

  useEffect(() => {
    const validIds = new Set(project.shots.map((shot) => shot.id));
    setBatchCheckedIds((current) => pruneShotIdSelection(current, validIds));
  }, [project.shots]);

  const { season: activeSeason, episode: activeEpisode } = useMemo(
    () => getActiveHierarchy(project),
    [project],
  );
  const scenes = activeEpisode.scenes;
  const episodeLocationIds = activeEpisode.locationIds;
  const episodeLocations = useMemo(
    () =>
      episodeLocationIds
        .map((id) => project.locations.find((l) => l.id === id))
        .filter((l): l is NonNullable<typeof l> => Boolean(l)),
    [episodeLocationIds, project.locations],
  );
  const otherGlobalLocations = useMemo(
    () => project.locations.filter((l) => !episodeLocationIds.includes(l.id)),
    [episodeLocationIds, project.locations],
  );

  const selectedShot = useMemo(
    () => project.shots.find((s) => s.id === selectedId) ?? project.shots[0],
    [project.shots, selectedId],
  );
  const selectedShotIdx = useMemo(
    () => (selectedShot ? project.shots.findIndex((s) => s.id === selectedShot.id) : -1),
    [project.shots, selectedShot],
  );

  const inferLocationPlateBadge = (shot: ShotItem): string | null => {
    if (!shot.locationPlatePath) return null;
    const loc = project.locations.find((l) => l.id === shot.locationId);
    const matched = loc?.bibleAssets?.find(
      (a) => a.path.replace(/\\/g, '/') === shot.locationPlatePath!.replace(/\\/g, '/'),
    );
    if (matched?.label) return matched.label.replace(/^[^·]+·\s*/, '');
    const lower = shot.locationPlatePath.toLowerCase();
    if (lower.includes('-north')) return '朝北板';
    if (lower.includes('-south')) return '朝南板';
    if (lower.includes('-east')) return '东侧板';
    if (lower.includes('-west')) return '西侧板';
    if (lower.includes('-establishing')) return '全景板';
    return '指定机位板';
  };

  const formatSubShotTimestamp = (sec: number): string => {
    const clamped = Math.max(0, sec);
    const mins = Math.floor(clamped / 60);
    const rem = clamped - mins * 60;
    return `${String(mins).padStart(2, '0')}:${rem.toFixed(3).padStart(6, '0')}`;
  };

  const compiledPreview = useMemo(
    () => (selectedShot ? compileShotPrompt(project, selectedShot) : null),
    [project, selectedShot],
  );

  const visibleVersionTakes = useMemo(() => {
    if (!selectedShot) return [];
    return selectedShot.takes
      .map((take, originalIndex) => ({ take, originalIndex }))
      .filter(
        ({ take }) =>
          take.kind === 'video' && (showArchivedTakes || take.id === selectedShot.activeTakeId || !take.archived),
      );
  }, [selectedShot, showArchivedTakes]);
  const archivedTakeCount = selectedShot?.takes.filter((take) => take.kind === 'video' && take.archived).length ?? 0;

  const updateShot = async (shotId: string, updater: (s: ShotItem) => ShotItem) => {
    const nextShots = project.shots.map((s) => (s.id === shotId ? updater(s) : s));
    await onUpdateProject({ ...project, shots: nextShots });
  };

  const handleMoveShot = async (shotId: string, dir: -1 | 1) => {
    const idx = project.shots.findIndex((s) => s.id === shotId);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= project.shots.length) return;
    const copy = [...project.shots];
    const [removed] = copy.splice(idx, 1);
    copy.splice(target, 0, removed);
    const reindexed = copy.map((s, i) => ({ ...s, index: i + 1 }));
    await onUpdateProject({ ...project, shots: reindexed });
  };

  const handleAddShot = async (targetSceneId?: string) => {
    const idx = project.shots.length + 1;
    const leadChar = project.characters[0];
    const targetScene = targetSceneId ? scenes.find((sc) => sc.id === targetSceneId) : undefined;
    const fallbackLocId =
      targetScene?.locationId ?? episodeLocations[0]?.id ?? project.locations[0]?.id;
    const newShot: ShotItem = {
      id: `shot_${Date.now().toString(36)}`,
      index: idx,
      sceneId: targetScene?.id,
      beat: 'escalation',
      title: `新增第 ${idx} 镜`,
      durationSec: 3.4,
      shotSize: 'MCU',
      cameraMove: 'push_in',
      transitionIn: 'cut',
      characterIds: leadChar ? [leadChar.id] : [],
      locationId: fallbackLocId,
      visualDescriptionZh: '描述这一镜头发生的戏剧动作或关键反转',
      visualPromptEn: 'cinematic dramatic character reaction shot',
      negativePromptEn: 'deformed face, blurry, watermark',
      dialogue: {
        speakerId: leadChar?.id ?? 'narrator',
        speakerName: leadChar?.name ?? '旁白',
        text: '补充一句推动剧情的台词',
        emotion: 'neutral',
      },
      takes: [],
      status: 'draft',
    };
    await onUpdateProject({ ...project, shots: [...project.shots, newShot] });
    setSelectedId(newShot.id);
  };

  const handleImportTake = async (shotId: string) => {
    const abs = await window.cineforge.pickFile({
      title: '导入本地图片或视频片段作为本镜素材',
      filters: [{ name: '图片或视频', extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'webm', 'mov'] }],
    });
    if (!abs) return;
    const rel = await window.cineforge.importMediaAsset(project.id, 'shots', abs, shotId);
    const isVideo = /\.(mp4|webm|mov)$/i.test(rel);
    const takeId = `take_import_${Date.now().toString(36)}`;
    await updateShot(shotId, (s) => ({
      ...s,
      takes: [
        ...s.takes,
        {
          id: takeId,
          createdAt: new Date().toISOString(),
          kind: isVideo ? 'video' : 'keyframe',
          mediaPath: rel,
          seed: 0,
          engineUsed: 'local_import',
          promptSnapshot: '本地素材导入',
          usage: isVideo ? 'imported' : undefined,
        },
      ],
      activeTakeId: takeId,
      status: 'ready',
    }));
  };

  const handleSyncH3Masters = async () => {
    setBusyAction('sync_h3_masters');
    try {
      const result = await window.cineforge.syncNativeMasters(project.id, { autoAlign: true });
      await onUpdateProject(result.project);
      if (result.warnings.length > 0) {
        const uniqueWarnings = [...new Set(result.warnings)];
        window.alert(
          `接入 ${result.registered} 镜，复用 ${result.reused} 镜，对齐 ${result.aligned} 镜。\n\n${uniqueWarnings
            .slice(0, 5)
            .join('\n\n')}`,
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const hasAiImageEngine = settings.sdLocal.enabled || settings.comfy.enabled;
  const hasAiVideoEngine = settings.videoLocal.enabled || settings.comfy.enabled;
  const hasAnyMultiSubShot = project.shots.some((s) => (s.subShots?.length ?? 0) >= 2);

  const openShotKeyframeGallery = (shot: ShotItem, initialIndex = 0) => {
    const items = collectShotKeyframeGallery(shot);
    if (items.length === 0) return;
    const gallery = items.map((item) => ({
      src: window.cineforge.toMediaUrl(project.id, item.mediaPath),
      title: `镜 #${shot.index} · ${item.label}`,
      filePath: item.mediaPath,
      projectId: project.id,
    }));
    const safeIdx = Math.max(0, Math.min(gallery.length - 1, initialIndex));
    setImagePreview({
      ...gallery[safeIdx],
      gallery,
      initialIndex: safeIdx,
    });
  };

  const handleGenerateSubShotKeyframe = async (shotId: string, subShotIndex: number) => {
    if (busyAction) return;
    setBusyAction(`subkf_${shotId}_${subShotIndex}`);
    try {
      const updated = await window.cineforge.generateSubShotKeyframe(
        project.id,
        shotId,
        subShotIndex,
      );
      await onUpdateProject(updated);
    } catch (error) {
      window.alert(
        `子机位 [Shot ${subShotIndex + 1}] 关键帧生成失败：${error instanceof Error ? error.message : '未知错误'}`,
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleRegenAllSubShotKeyframes = async (shot: ShotItem) => {
    const subCount = shot.subShots?.length ?? 0;
    if (subCount < 2 || busyAction) return;
    setBusyAction(`subkf_all_${shot.id}`);
    let latestProject = project;
    try {
      for (let i = 1; i < subCount; i++) {
        // eslint-disable-next-line no-await-in-loop
        latestProject = await window.cineforge.generateSubShotKeyframe(
          latestProject.id,
          shot.id,
          i,
        );
        // eslint-disable-next-line no-await-in-loop
        await onUpdateProject(latestProject);
      }
    } catch (error) {
      window.alert(
        `批量重绘子关键帧中断：${error instanceof Error ? error.message : '未知错误'}`,
      );
    } finally {
      setBusyAction(null);
    }
  };
  const existingVideoCount = project.shots.filter((s) => {
    const take = s.takes.find((t) => t.id === s.activeTakeId);
    return take?.kind === 'video' && Boolean(take.mediaPath);
  }).length;
  const existingNativeCount = project.shots.filter((s) => {
    const take = s.takes.find((t) => t.id === s.activeTakeId);
    return take?.kind === 'video' && take.nativeAudio === true;
  }).length;
  const pendingVideoCount = project.shots.length - existingVideoCount;
  const pendingH3Count = project.shots.length - existingNativeCount;
  const batchVideoCount =
    videoScope === 'all'
      ? project.shots.length
      : videoScope === 'missing_video'
        ? pendingVideoCount
        : pendingH3Count;
  const batchVideoLabel =
    videoScope === 'all'
      ? `全部重生成视频（${project.shots.length}）`
      : videoScope === 'missing_video'
        ? `补缺失视频（${pendingVideoCount}）`
        : `补 H3 原生视频（${pendingH3Count}）`;
  const checkedBatchShotIds = project.shots
    .map((shot) => shot.id)
    .filter((id) => batchCheckedIds.has(id));

  const toggleBatchShot = (shotId: string) => {
    setBatchCheckedIds((current) => {
      const next = new Set(current);
      if (next.has(shotId)) next.delete(shotId);
      else next.add(shotId);
      return next;
    });
  };

  const invertBatchSelection = () => {
    setBatchCheckedIds((current) => {
      const next = new Set<string>();
      project.shots.forEach((shot) => {
        if (!current.has(shot.id)) next.add(shot.id);
      });
      return next;
    });
  };

  const runCheckedVideoBatch = async (shotIds: string[]) => {
    if (shotIds.length === 0 || busyAction) return;
    setBusyAction('batch_selected_vid');
    try {
      await onBatchMedia('video', {
        shotIds,
        videoScope: 'all',
        autoAlignNativeDialogue: true,
        autoGenerateMusic: autoGenerateMusicAfterVideo,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateCheckedShots = async () => {
    if (checkedBatchShotIds.length === 0 || busyAction) return;
    const partitioned = partitionCheckedH3VideoShots(project.shots, batchCheckedIds);
    if (partitioned.checkedShots.length === 0) return;
    if (partitioned.existingH3Shots.length === 0) {
      await runCheckedVideoBatch(partitioned.checkedShots.map((shot) => shot.id));
      return;
    }
    setCheckedVideoConfirm(partitioned);
  };

  return (
    <div className="storyboard-layout">
      <audio ref={audioRef} hidden />

      {/* Center Filmstrip Grid */}
      <div className="storyboard-main">
        <div className="batch-toolbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              className="pill-badge pill-amber mono"
              title={`当前分镜台数据范围：S${activeSeason.seasonNumber}E${activeEpisode.episodeNumber} ${activeEpisode.title}`}
              style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              S{activeSeason.seasonNumber}E{activeEpisode.episodeNumber} · {project.shots.length} 镜
            </span>
            <button
              type="button"
              className="btn btn-amber btn-sm"
              disabled={Boolean(busyAction) || checkedBatchShotIds.length === 0}
              title={
                checkedBatchShotIds.length === 0
                  ? '请先勾选需要生成的镜头。'
                  : `只生成当前勾选的 ${checkedBatchShotIds.length} 个镜头。`
              }
                onClick={async () => {
                setBusyAction('batch_img');
                try {
                  await onBatchMedia('keyframe_or_animatic', {
                    shotIds: checkedBatchShotIds,
                    includeSubShotKeyframes: hasAnyMultiSubShot ? batchIncludeSubKeyframes : false,
                  });
                } finally {
                  setBusyAction(null);
                }
              }}
            >
              <ImageIcon size={13} />
              {settings.sdLocal.enabled || settings.comfy.enabled
                ? `生成勾选关键帧（${checkedBatchShotIds.length}）`
                : '一键生成概念分镜画板'}
            </button>

            {hasAnyMultiSubShot && (
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  color: '#9aa4ba',
                  whiteSpace: 'nowrap',
                }}
                title="勾选后在重绘首帧关键帧的同时，按顺序用 AI 重绘该镜的子机位关键帧（[Shot 2..N]）"
              >
                <input
                  type="checkbox"
                  checked={batchIncludeSubKeyframes}
                  disabled={Boolean(busyAction)}
                  onChange={(e) => setBatchIncludeSubKeyframes(e.target.checked)}
                />
                含子机位帧
              </label>
            )}

            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: 2,
                borderRadius: 7,
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.08)',
              }}
              title="切换分镜卡片画面显示方式（不改变当前激活的视频版本）"
            >
              <button
                type="button"
                className={`choice-chip ${cardMediaView === 'active' ? 'active' : ''}`}
                style={{ padding: '2px 7px', fontSize: 10.5 }}
                onClick={() => setCardMediaView('active')}
              >
                成片优先
              </button>
              <button
                type="button"
                className={`choice-chip ${cardMediaView === 'keyframe' ? 'active' : ''}`}
                style={{ padding: '2px 7px', fontSize: 10.5 }}
                onClick={() => setCardMediaView('keyframe')}
              >
                仅看关键帧
              </button>
            </div>

            <button
              type="button"
              className="btn btn-sm"
              disabled={Boolean(busyAction)}
              onClick={async () => {
                setBusyAction('batch_tts');
                try {
                  await onBatchVoices();
                } finally {
                  setBusyAction(null);
                }
              }}
            >
              <Volume2 size={13} /> 批量合成角色配音
            </button>

            {hasAiVideoEngine && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <select
                  className="select"
                  aria-label="批量视频生成范围"
                  value={videoScope}
                  disabled={Boolean(busyAction)}
                  onChange={(e) => setVideoScope(e.target.value as BatchVideoScope)}
                  style={{ width: 168, padding: '4px 6px', fontSize: 11.5 }}
                  title="选择批量任务范围；已有符合条件的镜头会跳过，不会重复消耗生成时间。"
                >
                  <option value="missing_h3_native">仅补未生成的 H3 原生镜</option>
                  <option value="missing_video">仅补缺失视频</option>
                  <option value="all">全部重新生成</option>
                </select>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 11,
                    color: '#9aa4ba',
                    whiteSpace: 'nowrap',
                  }}
                  title="勾选后从当前选中的分镜开始；前面的镜头不会处理。"
                >
                  <input
                    type="checkbox"
                    checked={startFromSelected}
                    disabled={Boolean(busyAction)}
                    onChange={(e) => setStartFromSelected(e.target.checked)}
                  />
                  从选中镜
                </label>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 11,
                    color: '#9aa4ba',
                    whiteSpace: 'nowrap',
                  }}
                  title="视频批量任务结束后，按剪辑台配乐计划串行生成本地 Stable Audio 氛围曲；勾选部分镜头时只处理相交氛围段。"
                >
                  <input
                    type="checkbox"
                    checked={autoGenerateMusicAfterVideo}
                    disabled={Boolean(busyAction)}
                    onChange={(e) => {
                      setAutoGenerateMusicAfterVideo(e.target.checked);
                      window.localStorage.setItem(
                        'cineforge.storyboard.autoGenerateMusicAfterVideo',
                        e.target.checked ? '1' : '0',
                      );
                    }}
                  />
                  完成后AI配乐
                </label>
                <button
                  type="button"
                  className={`btn btn-sm ${batchVideoCount > 0 ? 'btn-amber' : ''}`}
                  disabled={Boolean(busyAction) || batchVideoCount === 0}
                  title={
                    batchVideoCount === 0
                      ? '当前范围没有需要生成的镜头；如需重做，请选择“全部重新生成”。'
                      : '按镜头顺序串行生成；H3 原生对白镜完成后会自动对齐字幕。'
                  }
                  onClick={async () => {
                    setBusyAction('batch_vid');
                    try {
                      await onBatchMedia('video', {
                        videoScope,
                        autoAlignNativeDialogue: true,
                        autoGenerateMusic: autoGenerateMusicAfterVideo,
                        startShotId: startFromSelected ? selectedShot.id : undefined,
                      });
                    } finally {
                      setBusyAction(null);
                    }
                  }}
                >
                  <Film size={13} />
                  {busyAction === 'batch_vid' ? '批量生成中…' : batchVideoLabel}
                </button>
              </div>
            )}

            {hasAiVideoEngine && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  paddingLeft: 8,
                  marginLeft: 2,
                  borderLeft: '1px solid rgba(255,255,255,0.10)',
                }}
              >
                <span style={{ fontSize: 11, color: '#9aa4ba', whiteSpace: 'nowrap' }}>
                  勾选 {checkedBatchShotIds.length}/{project.shots.length}
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={Boolean(busyAction)}
                  onClick={() => setBatchCheckedIds(new Set(project.shots.map((shot) => shot.id)))}
                >
                  全选
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={Boolean(busyAction)}
                  onClick={invertBatchSelection}
                >
                  反选
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={Boolean(busyAction) || checkedBatchShotIds.length === 0}
                  onClick={() => setBatchCheckedIds(new Set())}
                >
                  清空
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${checkedBatchShotIds.length > 0 ? 'btn-amber' : ''}`}
                  disabled={Boolean(busyAction) || checkedBatchShotIds.length === 0}
                  title="按镜头顺序串行生成勾选镜头；若勾选镜头中已存在 H3 视频，会先询问是否重新生成或仅补未生成镜头。"
                  onClick={() => void handleGenerateCheckedShots()}
                >
                  <Film size={13} />
                  {busyAction === 'batch_selected_vid'
                    ? '勾选生成中…'
                    : `生成勾选视频（${checkedBatchShotIds.length}）`}
                </button>
              </div>
            )}

            {project.pipeline?.kind === 'h3_file_pipeline' && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={Boolean(busyAction)}
                title="从固定的 h3-media/renders-h3-native-audio/sXX 目录发现正式母带；自动忽略 A/B、低清测试和粗剪文件。"
                onClick={() => void handleSyncH3Masters()}
              >
                <RotateCcw size={13} />
                {busyAction === 'sync_h3_masters' ? '同步母带中…' : '同步 H3 母带'}
              </button>
            )}

            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={Boolean(busyAction)}
              onClick={() =>
                handleAddShot(activeSceneFilterId !== 'all' ? activeSceneFilterId : undefined)
              }
            >
              <Plus size={13} /> 加一镜
            </button>
          </div>

          <button type="button" className="btn btn-amber btn-sm" onClick={onGoNext}>
            去剪辑与导出成片 <ArrowRight size={13} />
          </button>
        </div>

        <div className="storyboard-queue-dock">
          <StoryboardPipelinePanel
            productionDir={project.pipeline?.productionDir}
            projectId={project.id}
            defaultOpen={false}
          />
        </div>

        {/* Episode Location Palette & Scene (场) Strip */}
        <div
          className="card-inner scene-strip-card"
          style={{ marginBottom: 10, padding: '8px 10px', display: 'grid', gap: 7 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className="field-label" style={{ margin: 0, fontSize: 11 }}>
              本集场景列表 (S{activeSeason.seasonNumber}·E{activeEpisode.episodeNumber})：
            </span>
            {episodeLocations.length === 0 ? (
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                暂未固定场景（可从右侧加入全局场景）
              </span>
            ) : (
              episodeLocations.map((loc) => (
                <span
                  key={loc.id}
                  className="pill-badge pill-amber"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11 }}
                >
                  <span>{loc.name}</span>
                  <button
                    type="button"
                    title="从本集常用场景列表移除（保留全局场景与镜头绑定）"
                    onClick={() => onUpdateProject(toggleEpisodeLocation(project, loc.id, false))}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'inherit',
                      cursor: 'pointer',
                      padding: 0,
                      lineHeight: 1,
                      fontWeight: 700,
                    }}
                  >
                    ×
                  </button>
                </span>
              ))
            )}
            {otherGlobalLocations.length > 0 && (
              <select
                className="select"
                style={{ width: 165, padding: '3px 6px', fontSize: 11 }}
                value=""
                onChange={(e) => {
                  if (e.target.value) {
                    onUpdateProject(toggleEpisodeLocation(project, e.target.value, true));
                  }
                }}
              >
                <option value="">+ 加入全局场景到本集...</option>
                {otherGlobalLocations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name} · {loc.timeOfDay}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className="field-label" style={{ margin: 0, fontSize: 11 }}>
              本集场次（场）：
            </span>
            <button
              type="button"
              className={`choice-chip ${activeSceneFilterId === 'all' ? 'active' : ''}`}
              style={{ padding: '3px 8px', fontSize: 11 }}
              onClick={() => setActiveSceneFilterId('all')}
            >
              全部 ({project.shots.length}镜)
            </button>
            {scenes.map((sc) => {
              const cnt = project.shots.filter((sh) => sh.sceneId === sc.id).length;
              return (
                <button
                  key={sc.id}
                  type="button"
                  className={`choice-chip ${activeSceneFilterId === sc.id ? 'active' : ''}`}
                  style={{ padding: '3px 8px', fontSize: 11 }}
                  onClick={() => setActiveSceneFilterId(sc.id)}
                >
                  第{sc.index}场 · {sc.title} ({cnt}镜)
                </button>
              );
            })}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ padding: '3px 8px', fontSize: 11 }}
              onClick={() => {
                const defaultLocId = episodeLocations[0]?.id ?? project.locations[0]?.id;
                const res = addSceneToActiveEpisode(project, { locationId: defaultLocId });
                onUpdateProject(res.project);
                setActiveSceneFilterId(res.scene.id);
              }}
            >
              <Plus size={11} /> 新增一场
            </button>
          </div>

          {(() => {
            const focusedScene =
              activeSceneFilterId !== 'all'
                ? scenes.find((sc) => sc.id === activeSceneFilterId)
                : undefined;
            if (!focusedScene) return null;
            return (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                  paddingTop: 4,
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                <span className="pill-badge pill-amber mono" style={{ fontSize: 10.5 }}>
                  第{focusedScene.index}场设置
                </span>
                <input
                  className="input"
                  style={{ width: 170, padding: '3px 8px', fontSize: 11.5 }}
                  value={focusedScene.title}
                  placeholder="场次名称"
                  onChange={(e) =>
                    onUpdateProject(
                      updateSceneInActiveEpisode(project, focusedScene.id, {
                        title: e.target.value,
                      }),
                    )
                  }
                />
                <select
                  className="select"
                  style={{ width: 195, padding: '3px 6px', fontSize: 11.5 }}
                  value={focusedScene.locationId ?? ''}
                  onChange={(e) =>
                    onUpdateProject(
                      updateSceneInActiveEpisode(project, focusedScene.id, {
                        locationId: e.target.value || undefined,
                      }),
                    )
                  }
                >
                  <option value="">不绑定全局场景</option>
                  {episodeLocations.length > 0 && (
                    <optgroup label="本集场景列表">
                      {episodeLocations.map((loc) => (
                        <option key={loc.id} value={loc.id}>
                          {loc.name} · {loc.timeOfDay}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {otherGlobalLocations.length > 0 && (
                    <optgroup label={episodeLocations.length > 0 ? '其他全局场景' : '全局场景库'}>
                      {otherGlobalLocations.map((loc) => (
                        <option key={loc.id} value={loc.id}>
                          {loc.name} · {loc.timeOfDay}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => handleAddShot(focusedScene.id)}
                >
                  <Plus size={11} /> 在本场加一镜
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  title="删除本场次（保留镜头）"
                  onClick={() => {
                    onUpdateProject(deleteSceneFromActiveEpisode(project, focusedScene.id));
                    setActiveSceneFilterId('all');
                  }}
                >
                  <Trash2 size={11} /> 删除本场
                </button>
              </div>
            );
          })()}
        </div>

        <div className="filmstrip-grid">
          {(() => {
            const renderShotCard = (shot: ShotItem) => {
              const activeTake = shot.takes.find((t) => t.id === shot.activeTakeId);
              const activeTakeBadge = activeTake ? shotTakeBadge(activeTake) : null;
              const beat = BEAT_LABELS[normalizeBeat(shot.beat)] ?? BEAT_LABELS.setup;
              const isSelected = selectedShot?.id === shot.id;
              const matchedScene = shot.sceneId ? scenes.find((sc) => sc.id === shot.sceneId) : undefined;
              return (
                <div
                  key={shot.id}
                  className={`shot-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => setSelectedId(shot.id)}
                >
                  <div
                    className={`shot-thumb ${project.aspectRatio === '9:16' ? 'ratio-9-16' : 'ratio-16-9'}`}
                  >
                    <input
                      type="checkbox"
                      aria-label={`勾选第 ${shot.index} 镜用于批量生成`}
                      title="加入批量生成勾选列表"
                      checked={batchCheckedIds.has(shot.id)}
                      disabled={Boolean(busyAction)}
                      onClick={(event) => event.stopPropagation()}
                      onChange={() => toggleBatchShot(shot.id)}
                      style={{
                        position: 'absolute',
                        top: 8,
                        right: 8,
                        zIndex: 3,
                        width: 16,
                        height: 16,
                        margin: 0,
                        accentColor: '#e5a93c',
                        cursor: 'pointer',
                      }}
                    />
                    <div className="shot-media-fallback">
                      <Clapperboard size={22} color="#e5a93c" style={{ marginBottom: 6 }} />
                      <div style={{ fontSize: 11 }}>
                        {SHOT_SIZE_PRESETS[normalizeShotSize(shot.shotSize)]?.label ?? '中景'}
                      </div>
                      {activeTake?.mediaPath && (
                        <div className="shot-media-missing" title={activeTake.mediaPath}>
                          媒体文件缺失，可重新生成
                        </div>
                      )}
                    </div>
                    {(() => {
                      const keyframeGallery = collectShotKeyframeGallery(shot);
                      const primaryKf = keyframeGallery.find((item) => item.role === 'primary');
                      if (cardMediaView === 'keyframe' && primaryKf) {
                        return (
                          <img
                            key={`kf_${primaryKf.mediaPath}`}
                            src={window.cineforge.toMediaUrl(project.id, primaryKf.mediaPath)}
                            alt={`${shot.title} 关键帧`}
                            loading="lazy"
                            style={{ cursor: 'zoom-in' }}
                            title="点击放大查看本镜全部关键帧（含子机位/尾帧）"
                            onClick={(e) => {
                              e.stopPropagation();
                              openShotKeyframeGallery(shot, 0);
                            }}
                            onError={(event) => {
                              event.currentTarget.style.display = 'none';
                            }}
                          />
                        );
                      }
                      if (activeTake?.mediaPath) {
                        return activeTake.kind === 'video' ? (
                          <video
                            key={activeTake.mediaPath}
                            src={window.cineforge.toMediaUrl(project.id, activeTake.mediaPath)}
                            muted
                            loop
                            autoPlay
                            playsInline
                            onError={(event) => {
                              event.currentTarget.style.display = 'none';
                            }}
                          />
                        ) : (
                          <img
                            key={activeTake.mediaPath}
                            src={window.cineforge.toMediaUrl(project.id, activeTake.mediaPath)}
                            alt=""
                            loading="lazy"
                            onError={(event) => {
                              event.currentTarget.style.display = 'none';
                            }}
                          />
                        );
                      }
                      return null;
                    })()}

                    <div className="shot-overlay-top">
                      <span
                        className="pill-badge mono"
                        style={{ background: 'rgba(11,12,16,0.82)', color: '#f2f4f8' }}
                      >
                        #{String(shot.index).padStart(2, '0')}
                      </span>
                      {matchedScene && (
                        <span
                          className="pill-badge mono"
                          style={{ background: 'rgba(11,12,16,0.85)', color: '#f2bc57' }}
                        >
                          场{matchedScene.index}
                        </span>
                      )}
                      <span
                        className="pill-badge"
                        style={{
                          background: 'rgba(11,12,16,0.85)',
                          color: beat.color,
                          border: `1px solid ${beat.color}66`,
                        }}
                      >
                        {beat.label}
                      </span>
                      <span
                        className="pill-badge"
                        style={{
                          background: 'rgba(11,12,16,0.85)',
                          color: '#cbd5e1',
                        }}
                      >
                        {CAMERA_ANGLE_PRESETS[resolveShotCameraAngle(project, shot)]?.label ??
                          CAMERA_ANGLE_PRESETS.three_quarter.label}
                      </span>
                    </div>

                    {activeTake && activeTakeBadge && (
                      <span
                        className="pill-badge"
                        title={activeTakeBadge.title}
                        style={{
                          position: 'absolute',
                          bottom: 8,
                          right: 8,
                          background: 'rgba(11,12,16,0.85)',
                          color: activeTake.kind === 'video' ? '#6ee7a0' : '#f2bc57',
                        }}
                      >
                        {activeTakeBadge.label}
                      </span>
                    )}
                    {(() => {
                      const subCount = shot.subShots?.length ?? 0;
                      const plateLabel = inferLocationPlateBadge(shot);
                      const hasAny =
                        subCount >= 2 ||
                        Boolean(shot.guideClipFrames) ||
                        Boolean(shot.endFramePath) ||
                        Boolean(plateLabel);
                      if (!hasAny) return null;
                      return (
                        <div
                          style={{
                            position: 'absolute',
                            bottom: 8,
                            left: 8,
                            right: 70,
                            display: 'flex',
                            flexWrap: 'wrap',
                            gap: 3,
                            pointerEvents: 'none',
                          }}
                        >
                          {subCount >= 2 && (
                            <span
                              className="pill-badge"
                              title={(shot.subShots ?? [])
                                .map((sb, idx) => `[Shot ${idx + 1}] @${sb.startSec.toFixed(1)}s`)
                                .join(' · ')}
                              style={{
                                background: 'rgba(16,42,56,0.88)',
                                color: '#7dd3fc',
                                border: '1px solid rgba(125,211,252,0.35)',
                                fontSize: 9.5,
                                padding: '1px 5px',
                              }}
                            >
                              多机位 {subCount}切
                            </span>
                          )}
                          {shot.guideClipFrames && (
                            <span
                              className="pill-badge"
                              style={{
                                background: 'rgba(20,52,38,0.88)',
                                color: '#6ee7a0',
                                border: '1px solid rgba(110,231,160,0.35)',
                                fontSize: 9.5,
                                padding: '1px 5px',
                              }}
                            >
                              续接 {shot.guideClipFrames}f
                            </span>
                          )}
                          {shot.endFramePath && (
                            <span
                              className="pill-badge"
                              style={{
                                background: 'rgba(60,42,16,0.88)',
                                color: '#f2bc57',
                                border: '1px solid rgba(242,188,87,0.35)',
                                fontSize: 9.5,
                                padding: '1px 5px',
                              }}
                            >
                              首尾帧
                            </span>
                          )}
                          {plateLabel && (
                            <span
                              className="pill-badge"
                              style={{
                                background: 'rgba(11,12,16,0.82)',
                                color: '#cbd5e1',
                                fontSize: 9.5,
                                padding: '1px 5px',
                              }}
                            >
                              {plateLabel}
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong
                        style={{
                          minWidth: 0,
                          flex: 1,
                          fontSize: 12.5,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {shot.title}
                      </strong>
                      <span
                        className="mono"
                        style={{ flexShrink: 0, fontSize: 11, color: 'var(--text-secondary)' }}
                      >
                        {shot.durationSec.toFixed(1)}s
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--text-secondary)',
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {shot.dialogue?.text ? `“${shot.dialogue.text}”` : shot.visualDescriptionZh}
                    </div>
                    {shot.lastError && (
                      <div
                        title={shot.lastError}
                        style={{
                          fontSize: 10.5,
                          color: '#fca5a5',
                          background: 'rgba(239,68,68,0.12)',
                          border: '1px solid rgba(239,68,68,0.28)',
                          borderRadius: 4,
                          padding: '2px 5px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        失败：{shot.lastError}
                      </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
                      <span style={{ fontSize: 10.5, color: shot.dialogue?.audioPath ? '#6ee7a0' : 'var(--text-muted)' }}>
                        {shot.dialogue?.audioPath ? '● 已配音' : shot.dialogue?.text ? '○ 待配音' : '无对白'}
                      </span>
                      <div style={{ display: 'flex', gap: 4 }} onClick={(e) => e.stopPropagation()}>
                        {activeTake?.kind === 'video' &&
                          collectShotKeyframeGallery(shot).length > 0 && (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              style={{ padding: '2px 5px' }}
                              title="查看本镜关键帧（含子机位/尾帧）"
                              onClick={() => openShotKeyframeGallery(shot, 0)}
                            >
                              <ImageIcon size={11} />
                            </button>
                          )}
                        {shot.dialogue?.audioPath && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ padding: '2px 5px' }}
                            title="试听本镜已有配音"
                            onClick={() => {
                              if (audioRef.current && shot.dialogue?.audioPath) {
                                audioRef.current.src = window.cineforge.toMediaUrl(
                                  project.id,
                                  shot.dialogue.audioPath,
                                );
                                audioRef.current.play().catch(() => {});
                              }
                            }}
                          >
                            <Play size={11} />
                          </button>
                        )}
                        {shot.dialogue?.text?.trim() && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ padding: '2px 6px' }}
                            disabled={Boolean(busyAction)}
                            title="仅重配这一段台词（秒级完成）"
                            onClick={async () => {
                              setBusyAction(`voice_${shot.id}`);
                              try {
                                await onSynthShotVoice(shot.id);
                              } finally {
                                setBusyAction(null);
                              }
                            }}
                          >
                            <Volume2 size={11} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          style={{ padding: '2px 5px' }}
                          onClick={() => handleMoveShot(shot.id, -1)}
                        >
                          <ArrowLeft size={11} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          style={{ padding: '2px 5px' }}
                          onClick={() => handleMoveShot(shot.id, 1)}
                        >
                          <ArrowRight size={11} />
                        </button>
                        {project.shots.length > 1 && (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            style={{ padding: '2px 5px' }}
                            title="删除该分镜"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rest = project.shots
                                .filter((s) => s.id !== shot.id)
                                .map((s, idx) => ({ ...s, index: idx + 1 }));
                              onUpdateProject({ ...project, shots: rest });
                              if (selectedId === shot.id) {
                                setSelectedId(rest[0]?.id ?? '');
                              }
                            }}
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            };

            if (project.shots.length === 0) {
              return (
                <div
                  className="card-inner"
                  style={{ gridColumn: '1 / -1', textAlign: 'center', padding: 32, color: 'var(--text-secondary)' }}
                >
                  <div style={{ fontWeight: 700, marginBottom: 6 }}>
                    S{activeSeason.seasonNumber}·E{activeEpisode.episodeNumber}《{activeEpisode.title}》暂无分镜
                  </div>
                  <div style={{ fontSize: 12 }}>
                    可前往第 1 站「灵感立项」点击「生成本集」，或点击上方「+ 加一镜」直接添加镜头
                  </div>
                </div>
              );
            }

            if (activeSceneFilterId !== 'all') {
              const filtered = project.shots.filter((sh) => sh.sceneId === activeSceneFilterId);
              if (filtered.length === 0) {
                return (
                  <div
                    className="card-inner"
                    style={{ gridColumn: '1 / -1', textAlign: 'center', padding: 28, color: 'var(--text-muted)' }}
                  >
                    当前场次暂无分镜，可点击上方「在本场加一镜」或切换回「全部」。
                  </div>
                );
              }
              return filtered.map(renderShotCard);
            }

            if (scenes.length === 0) {
              return project.shots.map(renderShotCard);
            }

            const validSceneIds = new Set(scenes.map((sc) => sc.id));
            const unassignedShots = project.shots.filter(
              (sh) => !sh.sceneId || !validSceneIds.has(sh.sceneId),
            );

            return (
              <>
                {scenes.map((sc) => {
                  const scShots = project.shots.filter((sh) => sh.sceneId === sc.id);
                  const scLoc = sc.locationId
                    ? project.locations.find((l) => l.id === sc.locationId)
                    : undefined;
                  return (
                    <div key={`grp_${sc.id}`} style={{ display: 'contents' }}>
                      <div
                        className="card-inner"
                        style={{
                          gridColumn: '1 / -1',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '6px 10px',
                          background: 'rgba(255,255,255,0.025)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className="pill-badge pill-amber mono" style={{ fontSize: 10.5 }}>
                            第 {sc.index} 场
                          </span>
                          <strong style={{ fontSize: 12.5 }}>{sc.title}</strong>
                          {scLoc && (
                            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                              · 场景：{scLoc.name}
                            </span>
                          )}
                          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            ({scShots.length} 镜)
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => handleAddShot(sc.id)}
                        >
                          <Plus size={11} /> 本场加一镜
                        </button>
                      </div>
                      {scShots.map(renderShotCard)}
                    </div>
                  );
                })}
                {unassignedShots.length > 0 && (
                  <div style={{ display: 'contents' }}>
                    <div
                      className="card-inner"
                      style={{
                        gridColumn: '1 / -1',
                        padding: '6px 10px',
                        fontSize: 11.5,
                        color: 'var(--text-muted)',
                      }}
                    >
                      未归属场次 ({unassignedShots.length} 镜)
                    </div>
                    {unassignedShots.map(renderShotCard)}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      </div>

      {/* Right Novice-Friendly Director Inspector */}
      {selectedShot && (
        <aside className="inspector-pane">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <span className="pill-badge pill-amber mono">镜头 #{selectedShot.index}</span>
              <h3 style={{ margin: '4px 0 0', fontSize: 15 }}>{selectedShot.title}</h3>
            </div>
            {project.shots.length > 1 && (
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  const rest = project.shots
                    .filter((s) => s.id !== selectedShot.id)
                    .map((s, i) => ({ ...s, index: i + 1 }));
                  onUpdateProject({ ...project, shots: rest });
                  setSelectedId(rest[0]?.id ?? '');
                }}
              >
                <Trash2 size={12} /> 删除
              </button>
            )}
          </div>

          {/* Non-Destructive Take History & Retake Bar */}
          <div className="card-inner" style={{ display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span className="field-label" style={{ margin: 0 }}>
                H3 母带版本（{visibleVersionTakes.length}
                {archivedTakeCount > 0 && !showArchivedTakes ? `，已隐藏 ${archivedTakeCount} 个旧版` : ''}）
              </span>
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  type="button"
                  className={`btn btn-sm ${selectedShot.endFramePath ? 'btn-amber' : 'btn-ghost'}`}
                  title="导入尾帧参考图，供首尾帧 AI 视频生成使用"
                  onClick={async () => {
                    const abs = await window.cineforge.pickFile({
                      title: '选择尾帧参考图（用于首尾帧生视频）',
                      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
                    });
                    if (!abs) return;
                    const rel = await window.cineforge.importMediaAsset(
                      project.id,
                      'shots',
                      abs,
                      `${selectedShot.id}_end`,
                    );
                    await updateShot(selectedShot.id, (s) => ({ ...s, endFramePath: rel }));
                  }}
                >
                  {selectedShot.endFramePath ? '已设尾帧' : '+ 尾帧'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => handleImportTake(selectedShot.id)}
                >
                  <Upload size={11} /> 本地素材
                </button>
              </div>
            </div>

            {(() => {
              const kfGallery = collectShotKeyframeGallery(selectedShot);
              const primaryItem = kfGallery.find((item) => item.role === 'primary');
              const historyItems = kfGallery.filter((item) => item.role === 'history_keyframe');
              const subSlots = (selectedShot.subShots ?? []).slice(1).map((sub, i) => ({
                sub,
                subShotIndex: i + 1,
              }));
              const hasAnyKeyframeSection =
                kfGallery.length > 0 || subSlots.length > 0;
              if (!hasAnyKeyframeSection) return null;
              return (
                <div
                  style={{
                    display: 'grid',
                    gap: 6,
                    padding: '7px 8px',
                    borderRadius: 8,
                    border: '1px solid rgba(125,211,252,0.22)',
                    background: 'rgba(15,23,36,0.5)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 10.5, fontWeight: 600, color: '#bae6fd' }}>
                      本镜关键帧与机位锚点（{kfGallery.length} 张）
                    </span>
                    {kfGallery.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ padding: '1px 6px', fontSize: 10 }}
                        onClick={() => openShotKeyframeGallery(selectedShot, 0)}
                      >
                        <ImageIcon size={10} /> 大图浏览
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {primaryItem && (
                      <div
                        style={{
                          display: 'grid',
                          gap: 3,
                          width: 96,
                          padding: 3,
                          borderRadius: 6,
                          border: '1px solid rgba(242,188,87,0.35)',
                          background: 'rgba(242,188,87,0.06)',
                        }}
                      >
                        <img
                          src={window.cineforge.toMediaUrl(project.id, primaryItem.mediaPath)}
                          alt={primaryItem.label}
                          title="点击放大查看首帧关键帧"
                          style={{
                            width: '100%',
                            height: 54,
                            objectFit: 'cover',
                            borderRadius: 4,
                            cursor: 'zoom-in',
                          }}
                          onClick={() =>
                            openShotKeyframeGallery(
                              selectedShot,
                              kfGallery.findIndex((x) => x.key === primaryItem.key),
                            )
                          }
                        />
                        <span
                          style={{
                            fontSize: 9.5,
                            color: '#fde68a',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {primaryItem.label}
                        </span>
                      </div>
                    )}

                    {subSlots.map(({ sub, subShotIndex }) => {
                      const subItem = kfGallery.find(
                        (x) => x.role === 'subshot' && x.subShotIndex === subShotIndex,
                      );
                      const isBusySub =
                        busyAction === `subkf_${selectedShot.id}_${subShotIndex}` ||
                        busyAction === `subkf_all_${selectedShot.id}`;
                      return (
                        <div
                          key={`slot_${sub.id}`}
                          style={{
                            display: 'grid',
                            gap: 3,
                            width: 96,
                            padding: 3,
                            borderRadius: 6,
                            border: sub.keyframePath
                              ? '1px solid rgba(110,231,160,0.35)'
                              : '1px dashed rgba(148,163,184,0.35)',
                            background: sub.keyframePath
                              ? 'rgba(20,52,38,0.28)'
                              : 'rgba(255,255,255,0.02)',
                          }}
                        >
                          {sub.keyframePath ? (
                            <img
                              src={window.cineforge.toMediaUrl(project.id, sub.keyframePath)}
                              alt={`Shot ${subShotIndex + 1}`}
                              title="点击放大查看子机位关键帧"
                              style={{
                                width: '100%',
                                height: 54,
                                objectFit: 'cover',
                                borderRadius: 4,
                                cursor: 'zoom-in',
                              }}
                              onClick={() =>
                                openShotKeyframeGallery(
                                  selectedShot,
                                  Math.max(
                                    0,
                                    kfGallery.findIndex((x) => x.key === subItem?.key),
                                  ),
                                )
                              }
                            />
                          ) : (
                            <div
                              style={{
                                width: '100%',
                                height: 54,
                                display: 'grid',
                                placeItems: 'center',
                                fontSize: 9.5,
                                color: 'var(--text-muted)',
                                background: 'rgba(0,0,0,0.22)',
                                borderRadius: 4,
                              }}
                            >
                              未锁帧
                            </div>
                          )}
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
                            <span style={{ fontSize: 9.5, color: '#cbd5e1', whiteSpace: 'nowrap' }}>
                              [Shot {subShotIndex + 1}]
                            </span>
                            {hasAiImageEngine && (
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                disabled={Boolean(busyAction)}
                                style={{ padding: '0 4px', fontSize: 9, lineHeight: '16px' }}
                                title={sub.keyframePath ? '用 AI 重绘此子机位关键帧' : '用 AI 生成此子机位关键帧'}
                                onClick={() =>
                                  void handleGenerateSubShotKeyframe(selectedShot.id, subShotIndex)
                                }
                              >
                                {isBusySub ? '…' : sub.keyframePath ? '重绘' : 'AI'}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}

                    {selectedShot.endFramePath && (
                      <div
                        style={{
                          display: 'grid',
                          gap: 3,
                          width: 96,
                          padding: 3,
                          borderRadius: 6,
                          border: '1px solid rgba(242,188,87,0.3)',
                          background: 'rgba(242,188,87,0.05)',
                        }}
                      >
                        <img
                          src={window.cineforge.toMediaUrl(project.id, selectedShot.endFramePath)}
                          alt="尾帧预览"
                          title="点击放大预览尾帧参考图"
                          style={{
                            width: '100%',
                            height: 54,
                            borderRadius: 4,
                            objectFit: 'cover',
                            cursor: 'zoom-in',
                          }}
                          onClick={() =>
                            openShotKeyframeGallery(
                              selectedShot,
                              Math.max(
                                0,
                                kfGallery.findIndex((x) => x.role === 'end_frame'),
                              ),
                            )
                          }
                        />
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
                          <span style={{ fontSize: 9.5, color: '#f2bc57' }}>尾帧</span>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ padding: '0 4px', fontSize: 9, lineHeight: '16px', color: 'var(--text-muted)' }}
                            onClick={() =>
                              updateShot(selectedShot.id, (s) => ({ ...s, endFramePath: undefined }))
                            }
                          >
                            清除
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {historyItems.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                      <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>历史首帧：</span>
                      {historyItems.map((hItem) => (
                        <div
                          key={hItem.key}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '2px 5px',
                            borderRadius: 5,
                            border: '1px solid rgba(255,255,255,0.1)',
                            background: 'rgba(255,255,255,0.03)',
                          }}
                        >
                          <img
                            src={window.cineforge.toMediaUrl(project.id, hItem.mediaPath)}
                            alt={hItem.label}
                            style={{ width: 28, height: 18, objectFit: 'cover', borderRadius: 2, cursor: 'zoom-in' }}
                            onClick={() =>
                              openShotKeyframeGallery(
                                selectedShot,
                                Math.max(
                                  0,
                                  kfGallery.findIndex((x) => x.key === hItem.key),
                                ),
                              )
                            }
                          />
                          <span style={{ fontSize: 9.5, color: '#9aa4ba' }}>{hItem.label.replace('历史首帧 ', '')}</span>
                          {hItem.takeId && (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              style={{ padding: '0 4px', fontSize: 9, lineHeight: '15px' }}
                              title="将此历史图片设为默认首帧（不改变当前激活的视频）"
                              onClick={() =>
                                updateShot(selectedShot.id, (s) => promoteKeyframeTake(s, hItem.takeId!))
                              }
                            >
                              设为首帧
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {visibleVersionTakes.length > 0 && (
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                {visibleVersionTakes.map(({ take: tk, originalIndex }) => (
                  <button
                    key={tk.id}
                    type="button"
                    className={`choice-chip ${tk.id === selectedShot.activeTakeId ? 'active' : ''}`}
                    style={{ padding: '4px 8px' }}
                    onClick={() =>
                      updateShot(selectedShot.id, (s) => ({ ...s, activeTakeId: tk.id }))
                    }
                  >
                    {shotTakeVersionLabel(tk, originalIndex)}
                  </button>
                ))}
                {archivedTakeCount > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ padding: '3px 7px', fontSize: 11 }}
                    onClick={() => setShowArchivedTakes((value) => !value)}
                  >
                    {showArchivedTakes ? '隐藏旧版' : `显示旧版 ${archivedTakeCount}`}
                  </button>
                )}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm btn-amber"
                disabled={Boolean(busyAction)}
                title="重绘本镜首帧关键帧（历史视频不会丢失，可在上方版本条切回）"
                onClick={async () => {
                  setBusyAction('retake_img');
                  try {
                    await onGenerateShotMedia(
                      selectedShot.id,
                      hasAiImageEngine ? 'keyframe' : 'animatic',
                    );
                  } finally {
                    setBusyAction(null);
                  }
                }}
              >
                <RotateCcw size={12} />
                {hasAiImageEngine ? '重拍首帧关键帧' : '重绘分镜画板'}
              </button>

              <button
                type="button"
                className={`btn btn-sm ${hasAiVideoEngine ? 'btn-amber' : ''}`}
                disabled={Boolean(busyAction) || !hasAiVideoEngine}
                title={hasAiVideoEngine ? '以当前默认首帧及子机位锚点生成本镜新 AI 视频（历史视频不会丢失，可在上方版本条切回）' : '请先在「本地引擎」开启视频生成能力'}
                onClick={async () => {
                  setBusyAction('retake_vid');
                  try {
                    await onGenerateShotMedia(selectedShot.id, 'video');
                  } finally {
                    setBusyAction(null);
                  }
                }}
              >
                <Film size={12} /> {busyAction === 'retake_vid' ? 'AI视频生成中…' : '生成本镜 AI 视频'}
              </button>
            </div>
            {hasAiImageEngine && (selectedShot.subShots?.length ?? 0) >= 2 && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={Boolean(busyAction)}
                title="按顺序用 AI 重绘本镜全部子机位关键帧（[Shot 2..N]），不改变当前激活的视频"
                onClick={() => void handleRegenAllSubShotKeyframes(selectedShot)}
              >
                <Sparkles size={12} />
                {busyAction === `subkf_all_${selectedShot.id}`
                  ? '子关键帧重绘中…'
                  : `AI 重绘全部子关键帧（${(selectedShot.subShots?.length ?? 1) - 1}）`}
              </button>
            )}
          </div>

          {/* Plain-Language Shot Framing & Camera */}
          <div>
            <label className="field-label">景别选择（白话导演卡片）</label>
            <div className="chip-grid">
              {(Object.keys(SHOT_SIZE_PRESETS) as ShotSize[]).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  title={SHOT_SIZE_PRESETS[sz].tip}
                  className={`choice-chip ${normalizeShotSize(selectedShot.shotSize) === sz ? 'active' : ''}`}
                  onClick={() =>
                    updateShot(selectedShot.id, (s) => ({ ...s, shotSize: sz }))
                  }
                >
                  {SHOT_SIZE_PRESETS[sz].label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="field-label">运镜方式（自动驱动剪辑动效与 AI 视频）</label>
            <div className="chip-grid">
              {(Object.keys(CAMERA_MOVE_PRESETS) as CameraMove[]).map((mv) => (
                <button
                  key={mv}
                  type="button"
                  title={CAMERA_MOVE_PRESETS[mv].tip}
                  className={`choice-chip ${normalizeCameraMove(selectedShot.cameraMove) === mv ? 'active' : ''}`}
                  onClick={() =>
                    updateShot(selectedShot.id, (s) => ({ ...s, cameraMove: mv }))
                  }
                >
                  {CAMERA_MOVE_PRESETS[mv].label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <label className="field-label" style={{ margin: 0 }}>
                机位构图与人物朝向（告别千篇一律正面照）
              </label>
              {(!normalizeCameraAngle(selectedShot.cameraAngle) ||
                normalizeCameraAngle(selectedShot.cameraAngle) === 'auto') && (
                <span className="pill-badge pill-amber" style={{ fontSize: 10 }}>
                  自动分配：
                  {CAMERA_ANGLE_PRESETS[resolveShotCameraAngle(project, selectedShot)]?.label ??
                    CAMERA_ANGLE_PRESETS.three_quarter.label}
                </span>
              )}
            </div>
            <div className="chip-grid">
              {(Object.keys(CAMERA_ANGLE_PRESETS) as CameraAngle[]).map((ag) => (
                <button
                  key={ag}
                  type="button"
                  title={CAMERA_ANGLE_PRESETS[ag].tip}
                  className={`choice-chip ${(normalizeCameraAngle(selectedShot.cameraAngle) ?? 'auto') === ag ? 'active' : ''}`}
                  onClick={() =>
                    updateShot(selectedShot.id, (s) => ({ ...s, cameraAngle: ag }))
                  }
                >
                  {CAMERA_ANGLE_PRESETS[ag].label}
                </button>
              ))}
            </div>
          </div>

          {/* Scene & Character Binding for This Shot */}
          <div className="card-inner" style={{ display: 'grid', gap: 8 }}>
            <label className="field-label" style={{ margin: 0 }}>
              本镜所属场次、场景与出镜角色绑定
            </label>
            {scenes.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', flexShrink: 0 }}>
                  所属场次：
                </span>
                <select
                  className="select"
                  style={{ flex: 1, padding: '4px 6px', fontSize: 11.5 }}
                  value={selectedShot.sceneId ?? ''}
                  onChange={(e) => {
                    const nextSceneId = e.target.value || undefined;
                    const scLocId = nextSceneId
                      ? scenes.find((sc) => sc.id === nextSceneId)?.locationId
                      : undefined;
                    updateShot(selectedShot.id, (s) => ({
                      ...s,
                      sceneId: nextSceneId,
                      locationId: scLocId ?? s.locationId,
                    }));
                  }}
                >
                  <option value="">未指定场次</option>
                  {scenes.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      第 {sc.index} 场 · {sc.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <select
                className="select"
                style={{ flex: 1 }}
                value={selectedShot.locationId ?? ''}
                onChange={async (e) => {
                  const nextLocId = e.target.value || undefined;
                  const nextShots = project.shots.map((s) =>
                    s.id === selectedShot.id ? { ...s, locationId: nextLocId } : s,
                  );
                  const nextProj = nextLocId
                    ? toggleEpisodeLocation({ ...project, shots: nextShots }, nextLocId, true)
                    : { ...project, shots: nextShots };
                  await onUpdateProject(nextProj);
                }}
              >
                <option value="">不指定独立场景（仅按分镜画面词）</option>
                {episodeLocations.length > 0 && (
                  <optgroup label="本集场景列表">
                    {episodeLocations.map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        {loc.name} · {loc.timeOfDay}
                      </option>
                    ))}
                  </optgroup>
                )}
                {otherGlobalLocations.length > 0 && (
                  <optgroup label={episodeLocations.length > 0 ? '其他全局场景' : '全局场景库'}>
                    {otherGlobalLocations.map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        {loc.name} · {loc.timeOfDay}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              {(() => {
                const boundLoc = project.locations.find((l) => l.id === selectedShot.locationId);
                if (!boundLoc) return null;
                return boundLoc.referenceImagePath ? (
                  <img
                    src={window.cineforge.toMediaUrl(project.id, boundLoc.referenceImagePath)}
                    alt={boundLoc.name}
                    title={`${boundLoc.name}（${boundLoc.locked ? '已锁定参考' : '未锁定'}）`}
                    style={{
                      width: 48,
                      height: 32,
                      borderRadius: 6,
                      objectFit: 'cover',
                      border: '1px solid var(--border-subtle)',
                      flexShrink: 0,
                    }}
                  />
                ) : (
                  <span className="pill-badge" style={{ fontSize: 10, flexShrink: 0 }}>
                    未生场景图
                  </span>
                );
              })()}
            </div>
            <div>
              <span className="field-label" style={{ fontSize: 10.5 }}>
                出镜角色（最多选 4 人，已选 {selectedShot.characterIds.length}/4
                {selectedShot.characterIds.length >= 3 ? ' · 自动启用群像同框' : ''}）
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {project.characters.map((ch) => {
                  const active = selectedShot.characterIds.includes(ch.id);
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      className={`choice-chip ${active ? 'active' : ''}`}
                      style={{ padding: '3px 8px', fontSize: 11 }}
                      onClick={() =>
                        updateShot(selectedShot.id, (s) => {
                          if (!active && s.characterIds.length >= 4) return s;
                          return {
                            ...s,
                            characterIds: active
                              ? s.characterIds.filter((id) => id !== ch.id)
                              : [...s.characterIds, ch.id],
                          };
                        })
                      }
                    >
                      {ch.name}
                    </button>
                  );
                })}
              </div>
              <div style={{ marginTop: 6 }}>
                <label className="field-label" style={{ fontSize: 10.5 }}>
                  群演 / 背景人物（可选，如围观宾客、护卫、路人）
                </label>
                <input
                  className="input"
                  style={{ padding: '5px 8px', fontSize: 11.5 }}
                  placeholder="例如：宴会厅四周窃窃私语的宾客、端盘路过的侍者"
                  value={selectedShot.extrasDescription ?? ''}
                  onChange={(e) =>
                    updateShot(selectedShot.id, (s) => ({
                      ...s,
                      extrasDescription: e.target.value ? e.target.value : undefined,
                    }))
                  }
                />
              </div>
            </div>
          </div>

          {/* H3 TV-Drama Spatial Axis & Cross-Shot Continuation */}
          {(() => {
            const boundLoc = project.locations.find((l) => l.id === selectedShot.locationId);
            const locPlates = boundLoc?.bibleAssets ?? [];
            const currentPlate = selectedShot.locationPlatePath ?? '';
            const hasCustomPlate =
              Boolean(currentPlate) &&
              !locPlates.some(
                (a) => a.path.replace(/\\/g, '/') === currentPlate.replace(/\\/g, '/'),
              );
            const guideFrames = selectedShot.guideClipFrames;
            const totalBudgetFrames = alignH3FrameLength(
              selectedShot.durationSec + (guideFrames ? guideFrames / 24 : 0),
            );
            const isSinglePass = totalBudgetFrames <= H3_CONTEXT_TRIGGER_FRAMES;
            return (
              <div className="card-inner" style={{ display: 'grid', gap: 9 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <label className="field-label" style={{ margin: 0, color: '#f2bc57' }}>
                    H3 电视剧空间与跨镜续接
                  </label>
                  <span
                    className="pill-badge mono"
                    style={{
                      fontSize: 10,
                      color: isSinglePass ? '#6ee7a0' : '#fca5a5',
                      border: `1px solid ${isSinglePass ? 'rgba(110,231,160,0.35)' : 'rgba(252,165,165,0.4)'}`,
                      background: isSinglePass ? 'rgba(20,52,38,0.5)' : 'rgba(68,24,24,0.5)',
                    }}
                  >
                    总预算 {totalBudgetFrames} / {H3_CONTEXT_TRIGGER_FRAMES} 帧 · {isSinglePass ? '单次直出' : '超上限将拆窗'}
                  </span>
                </div>

                {/* Directional Location Plate */}
                <div style={{ display: 'grid', gap: 4 }}>
                  <span className="field-label" style={{ fontSize: 10.5, margin: 0 }}>
                    朝向实景母板（消除背景纸片感与视角错位）
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <select
                      className="select"
                      style={{ flex: 1, padding: '4px 6px', fontSize: 11.5 }}
                      value={currentPlate}
                      onChange={(e) =>
                        updateShot(selectedShot.id, (s) => ({
                          ...s,
                          locationPlatePath: e.target.value || undefined,
                        }))
                      }
                    >
                      <option value="">默认跟随场景主图</option>
                      {locPlates.map((asset) => (
                        <option key={asset.id} value={asset.path}>
                          {asset.label || asset.path.split('/').pop()}
                        </option>
                      ))}
                      {hasCustomPlate && (
                        <option value={currentPlate}>
                          自定义：{currentPlate.split('/').pop()}
                        </option>
                      )}
                    </select>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      title="导入本镜专用朝向实景空镜图"
                      onClick={async () => {
                        const abs = await window.cineforge.pickFile({
                          title: '选择本镜朝向实景母板图',
                          filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
                        });
                        if (!abs) return;
                        const rel = await window.cineforge.importMediaAsset(
                          project.id,
                          'locations',
                          abs,
                          `${selectedShot.id}_plate`,
                        );
                        await updateShot(selectedShot.id, (s) => ({ ...s, locationPlatePath: rel }));
                      }}
                    >
                      <Upload size={11} /> 导入朝向图
                    </button>
                    {currentPlate && (
                      <img
                        src={window.cineforge.toMediaUrl(project.id, currentPlate)}
                        alt="朝向实景板"
                        title="点击放大查看朝向实景板"
                        style={{
                          width: 56,
                          height: 32,
                          borderRadius: 5,
                          objectFit: 'cover',
                          cursor: 'zoom-in',
                          border: '1px solid var(--border-subtle)',
                          flexShrink: 0,
                        }}
                        onClick={() =>
                          setImagePreview({
                            src: window.cineforge.toMediaUrl(project.id, currentPlate),
                            title: `镜 #${selectedShot.index} · 朝向实景母板`,
                            filePath: currentPlate,
                            projectId: project.id,
                          })
                        }
                      />
                    )}
                  </div>
                </div>

                {/* Anchor Previous Visual For Keyframe */}
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                    fontSize: 11,
                    color: selectedShotIdx === 0 ? 'var(--text-muted)' : '#cbd5e1',
                    cursor: selectedShotIdx === 0 ? 'not-allowed' : 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    disabled={selectedShotIdx === 0}
                    checked={selectedShot.anchorPrevVisualForKeyframe === true}
                    onChange={(e) =>
                      updateShot(selectedShot.id, (s) => ({
                        ...s,
                        anchorPrevVisualForKeyframe: e.target.checked,
                      }))
                    }
                  />
                  <span>
                    重拍关键帧时自动锚定上一镜画面（保持 180° 轴线、光影与服装连贯）
                    {selectedShotIdx === 0 ? '（首镜不可用）' : ''}
                  </span>
                </label>

                {/* Clip Guide AV Tail Continuation */}
                <div style={{ display: 'grid', gap: 5 }}>
                  <span className="field-label" style={{ fontSize: 10.5, margin: 0 }}>
                    跨镜 AddGuide 真实 AV 尾段续接（生成后自动帧级精裁重叠帧，原片存为 .raw.mp4）
                  </span>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {(
                      [
                        { value: undefined, label: '关闭' },
                        { value: 5 as const, label: '5 帧 · 切镜/反打桥接' },
                        { value: 22 as const, label: '22 帧 · 连续运镜/动作续接' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={String(opt.value ?? 'off')}
                        type="button"
                        disabled={selectedShotIdx === 0 && opt.value !== undefined}
                        title={
                          selectedShotIdx === 0 && opt.value !== undefined
                            ? '首镜没有上一镜，无法启用跨镜续接'
                            : undefined
                        }
                        className={`choice-chip ${guideFrames === opt.value ? 'active' : ''}`}
                        style={{ padding: '4px 9px', fontSize: 11 }}
                        onClick={() =>
                          updateShot(selectedShot.id, (s) => ({
                            ...s,
                            guideClipFrames: opt.value,
                          }))
                        }
                      >
                        {opt.label}
                      </button>
                    ))}
                    {guideFrames && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#cbd5e1', marginLeft: 'auto' }}>
                        关键帧切入偏移（帧）
                        <input
                          type="number"
                          className="input mono"
                          min={0}
                          max={48}
                          style={{ width: 58, padding: '3px 6px', fontSize: 11 }}
                          value={selectedShot.guideClipKeyframeOffsetFrames ?? 0}
                          onChange={(e) =>
                            updateShot(selectedShot.id, (s) => ({
                              ...s,
                              guideClipKeyframeOffsetFrames: Math.max(0, Math.min(48, Number(e.target.value) || 0)),
                            }))
                          }
                        />
                      </label>
                    )}
                  </div>
                </div>

                {/* Spatial 180-degree Axis Note */}
                <div style={{ display: 'grid', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="field-label" style={{ fontSize: 10.5, margin: 0 }}>
                      180° 轴线与三层纵深备注（注入关键帧与 H3 提示词）
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      style={{ padding: '2px 7px', fontSize: 10.5 }}
                      onClick={() =>
                        updateShot(selectedShot.id, (s) => ({
                          ...s,
                          spatialAxisNote:
                            'Strict 180-degree screen axis: camera stays on the East semicircle. Protagonist stays screen-left looking right; opposing character stays screen-right looking left. 3-layer foreground-midground-background depth with wet reflective contact shadows.',
                        }))
                      }
                    >
                      填入标准轴线模板
                    </button>
                  </div>
                  <textarea
                    className="textarea"
                    rows={2}
                    style={{ fontSize: 11.5 }}
                    placeholder="描述固定屏幕左右方位、主光源方向与前/中/远三层景深（留空不追加）"
                    value={selectedShot.spatialAxisNote ?? ''}
                    onChange={(e) =>
                      updateShot(selectedShot.id, (s) => ({
                        ...s,
                        spatialAxisNote: e.target.value || undefined,
                      }))
                    }
                  />
                </div>
              </div>
            );
          })()}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
            <div>
              <label className="field-label">剧情节拍</label>
              <select
                className="select"
                value={normalizeBeat(selectedShot.beat)}
                onChange={(e) =>
                  updateShot(selectedShot.id, (s) => ({ ...s, beat: e.target.value as BeatTag }))
                }
              >
                {(Object.keys(BEAT_LABELS) as BeatTag[]).map((b) => (
                  <option key={b} value={b}>
                    {BEAT_LABELS[b].label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label">入场转场</label>
              <select
                className="select"
                value={normalizeTransition(selectedShot.transitionIn)}
                onChange={(e) =>
                  updateShot(selectedShot.id, (s) => ({
                    ...s,
                    transitionIn: e.target.value as TransitionType,
                  }))
                }
              >
                {(Object.keys(TRANSITION_PRESETS) as TransitionType[]).map((tr) => (
                  <option key={tr} value={tr}>
                    {TRANSITION_PRESETS[tr].label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label">时长 ({selectedShot.durationSec.toFixed(1)}s)</label>
              <input
                type="range"
                min={2.0}
                max={15}
                step={0.2}
                value={selectedShot.durationSec}
                onChange={(e) =>
                  updateShot(selectedShot.id, (s) => ({
                    ...s,
                    durationSec: Number(e.target.value),
                  }))
                }
                style={{ width: '100%', accentColor: '#e5a93c' }}
              />
            </div>
          </div>

          {/* Story & Dialogue */}
          <div>
            <label className="field-label">中文画面导演描述</label>
            <textarea
              className="textarea"
              rows={2}
              value={selectedShot.visualDescriptionZh}
              onChange={(e) =>
                updateShot(selectedShot.id, (s) => ({
                  ...s,
                  visualDescriptionZh: e.target.value,
                }))
              }
            />
          </div>

          {/* H3 Multi-SubShot Director Timeline */}
          {(() => {
            const subShots = selectedShot.subShots ?? [];
            const shotLinesForSub = getShotDialogueLines(selectedShot);
            const leadSec = selectedShot.guideClipFrames ? selectedShot.guideClipFrames / 24 : 0;

            const setSubShots = (next: ShotSubShot[]) => {
              updateShot(selectedShot.id, (s) => ({
                ...s,
                subShots: next.length > 0 ? next : undefined,
              }));
            };

            const handleAddSubShot = () => {
              const nextIdx = subShots.length + 1;
              const lastStart = subShots[subShots.length - 1]?.startSec ?? 0;
              const defaultStart =
                subShots.length === 0
                  ? 0
                  : Number(Math.max(0.5, Math.min(selectedShot.durationSec - 0.8, lastStart + 3.5)).toFixed(1));
              setSubShots([
                ...subShots,
                {
                  id: `${selectedShot.id}-sub${nextIdx}_${Date.now().toString(36).slice(-3)}`,
                  startSec: defaultStart,
                  shotSize: 'MCU',
                  cameraAngle: 'three_quarter',
                  cameraMove: 'push_in',
                  visualPromptEn: '',
                  speakerIds: [],
                  dialogueLineIds: [],
                },
              ]);
            };

            const toggleLineBinding = (subIdx: number, line: ShotDialogueLine) => {
              const targetSub = subShots[subIdx];
              const alreadyBound = targetSub.dialogueLineIds?.includes(line.id) ?? false;
              const next = subShots.map((sb, i) => {
                const filteredIds = (sb.dialogueLineIds ?? []).filter((id) => id !== line.id);
                const nextIds =
                  i === subIdx && !alreadyBound ? [...filteredIds, line.id] : filteredIds;
                const nextSpeakers = Array.from(
                  new Set(
                    nextIds
                      .map((id) => shotLinesForSub.find((l) => l.id === id)?.speakerId)
                      .filter((sp): sp is string => Boolean(sp)),
                  ),
                );
                return { ...sb, dialogueLineIds: nextIds, speakerIds: nextSpeakers };
              });
              setSubShots(next);
            };

            return (
              <details open={subShots.length > 0} className="card-inner" style={{ padding: 10 }}>
                <summary
                  style={{
                    cursor: 'pointer',
                    listStyle: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontWeight: 600,
                    fontSize: 12,
                    color: '#7dd3fc',
                  }}
                >
                  <span>H3 镜内多机位时间轴（{subShots.length} 机位）</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ padding: '2px 8px', fontSize: 11 }}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleAddSubShot();
                    }}
                  >
                    <Plus size={11} /> 新增子机位
                  </button>
                </summary>
                <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
                  {subShots.length === 0 && (
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      未配置镜内多机位；可点击右上角「+ 新增子机位」在单个 10~14s H3 镜头内原生完成建立→过肩→反打切换。
                    </div>
                  )}
                  {subShots.length === 1 && (
                    <div style={{ fontSize: 11, color: '#f2bc57' }}>
                      需至少 2 个子机位才触发 H3 原生 [Shot 1] / [Shot 2] 镜内切镜；当前 1 个子机位时按常规单镜生成。
                    </div>
                  )}
                  {subShots.map((sub, idx) => (
                    <div
                      key={sub.id}
                      style={{
                        display: 'grid',
                        gap: 6,
                        padding: 8,
                        borderRadius: 7,
                        border: '1px solid rgba(125,211,252,0.2)',
                        background: 'rgba(125,211,252,0.03)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          className="pill-badge mono"
                          style={{ fontSize: 10.5, color: '#7dd3fc', background: 'rgba(16,42,56,0.85)' }}
                        >
                          [Shot {idx + 1}]
                        </span>
                        {sub.keyframePath && (
                          <span
                            className="pill-badge"
                            style={{ fontSize: 9.5, color: '#6ee7a0', background: 'rgba(20,52,38,0.85)' }}
                          >
                            已锁帧
                          </span>
                        )}
                        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: '#cbd5e1' }}>
                          起始(s)
                          <input
                            type="number"
                            className="input mono"
                            min={0}
                            max={selectedShot.durationSec}
                            step={0.1}
                            disabled={idx === 0}
                            style={{ width: 62, padding: '2px 5px', fontSize: 11 }}
                            value={idx === 0 ? 0 : sub.startSec}
                            onChange={(e) => {
                              const val = Math.max(0, Math.min(selectedShot.durationSec, Number(e.target.value) || 0));
                              setSubShots(
                                subShots.map((sb, i) => (i === idx ? { ...sb, startSec: val } : sb)),
                              );
                            }}
                          />
                        </label>
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {idx === 0
                            ? `00:00.000${leadSec > 0 ? `（续接后 ${formatSubShotTimestamp(leadSec)}）` : ''}`
                            : `At ${formatSubShotTimestamp(sub.startSec + leadSec)}`}
                        </span>
                        <div style={{ marginLeft: 'auto', display: 'flex', gap: 3 }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            disabled={idx === 0}
                            style={{ padding: '2px 5px' }}
                            title="上移子机位"
                            onClick={() => {
                              const copy = [...subShots];
                              [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
                              copy[0] = { ...copy[0], startSec: 0 };
                              setSubShots(copy);
                            }}
                          >
                            <ChevronUp size={11} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            disabled={idx === subShots.length - 1}
                            style={{ padding: '2px 5px' }}
                            title="下移子机位"
                            onClick={() => {
                              const copy = [...subShots];
                              [copy[idx], copy[idx + 1]] = [copy[idx + 1], copy[idx]];
                              copy[0] = { ...copy[0], startSec: 0 };
                              setSubShots(copy);
                            }}
                          >
                            <ChevronDown size={11} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            style={{ padding: '2px 5px' }}
                            title="删除该子机位"
                            onClick={() => {
                              const rest = subShots.filter((_, i) => i !== idx);
                              if (rest[0]) rest[0] = { ...rest[0], startSec: 0 };
                              setSubShots(rest);
                            }}
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
                        <select
                          className="select"
                          style={{ padding: '3px 5px', fontSize: 11 }}
                          value={sub.shotSize ?? 'MCU'}
                          onChange={(e) =>
                            setSubShots(
                              subShots.map((sb, i) =>
                                i === idx ? { ...sb, shotSize: e.target.value as ShotSize } : sb,
                              ),
                            )
                          }
                        >
                          {(Object.keys(SHOT_SIZE_PRESETS) as ShotSize[]).map((sz) => (
                            <option key={sz} value={sz}>
                              {SHOT_SIZE_PRESETS[sz].label}
                            </option>
                          ))}
                        </select>
                        <select
                          className="select"
                          style={{ padding: '3px 5px', fontSize: 11 }}
                          value={normalizeCameraAngle(sub.cameraAngle) ?? 'three_quarter'}
                          onChange={(e) =>
                            setSubShots(
                              subShots.map((sb, i) =>
                                i === idx ? { ...sb, cameraAngle: e.target.value as CameraAngle } : sb,
                              ),
                            )
                          }
                        >
                          {(Object.keys(CAMERA_ANGLE_PRESETS) as CameraAngle[]).map((ag) => (
                            <option key={ag} value={ag}>
                              {CAMERA_ANGLE_PRESETS[ag].label}
                            </option>
                          ))}
                        </select>
                        <select
                          className="select"
                          style={{ padding: '3px 5px', fontSize: 11 }}
                          value={sub.cameraMove ?? 'push_in'}
                          onChange={(e) =>
                            setSubShots(
                              subShots.map((sb, i) =>
                                i === idx ? { ...sb, cameraMove: e.target.value as CameraMove } : sb,
                              ),
                            )
                          }
                        >
                          {(Object.keys(CAMERA_MOVE_PRESETS) as CameraMove[]).map((mv) => (
                            <option key={mv} value={mv}>
                              {CAMERA_MOVE_PRESETS[mv].label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {shotLinesForSub.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                          <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>绑定台词：</span>
                          {shotLinesForSub.map((line, lIdx) => {
                            const bound = sub.dialogueLineIds?.includes(line.id) ?? false;
                            return (
                              <button
                                key={line.id}
                                type="button"
                                className={`choice-chip ${bound ? 'active' : ''}`}
                                style={{ padding: '2px 7px', fontSize: 10.5 }}
                                title={line.text}
                                onClick={() => toggleLineBinding(idx, line)}
                              >
                                #{lIdx + 1} {line.speakerName}：{line.text.slice(0, 8)}
                                {line.text.length > 8 ? '…' : ''}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <textarea
                        className="textarea"
                        rows={2}
                        style={{ fontSize: 11.5 }}
                        placeholder="描述本子机位的前景/中景/远景纵深、角色屏幕左右方位与动作（中英文均可，生成 H3 时中文自动翻译为英文）"
                        value={sub.visualPromptEn}
                        onChange={(e) =>
                          setSubShots(
                            subShots.map((sb, i) =>
                              i === idx ? { ...sb, visualPromptEn: e.target.value } : sb,
                            ),
                          )
                        }
                      />

                      {idx === 0 && (() => {
                        const kfGallery = collectShotKeyframeGallery(selectedShot);
                        const primaryItem = kfGallery.find((item) => item.role === 'primary');
                        return (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            {primaryItem && (
                              <img
                                src={window.cineforge.toMediaUrl(project.id, primaryItem.mediaPath)}
                                alt="Shot 1 首帧"
                                title="点击放大查看首帧关键帧"
                                style={{
                                  width: 52,
                                  height: 30,
                                  borderRadius: 4,
                                  objectFit: 'cover',
                                  cursor: 'zoom-in',
                                  border: '1px solid rgba(242,188,87,0.45)',
                                }}
                                onClick={() => openShotKeyframeGallery(selectedShot, 0)}
                              />
                            )}
                            <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                              首帧由上方『重拍首帧关键帧』生成
                            </span>
                          </div>
                        );
                      })()}

                      {idx >= 1 && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          {hasAiImageEngine && (
                            <button
                              type="button"
                              className="btn btn-sm btn-amber"
                              style={{ padding: '2px 8px', fontSize: 10.5 }}
                              disabled={Boolean(busyAction)}
                              title="使用 Qwen/FLUX 延续 [Shot 1] 胶片实拍质感重绘本子机位关键帧（不修改当前视频）"
                              onClick={() => void handleGenerateSubShotKeyframe(selectedShot.id, idx)}
                            >
                              <Sparkles size={10} />{' '}
                              {busyAction === `subkf_${selectedShot.id}_${idx}` ||
                              busyAction === `subkf_all_${selectedShot.id}`
                                ? '生成中…'
                                : sub.keyframePath
                                  ? 'AI 重绘'
                                  : 'AI 生成'}
                            </button>
                          )}
                          <button
                            type="button"
                            className={`btn btn-sm ${sub.keyframePath ? 'btn-amber' : 'btn-ghost'}`}
                            style={{ padding: '2px 8px', fontSize: 10.5 }}
                            title="为该子机位切入帧绑定真人锁脸/锁服饰关键帧（通过 AddGuide 防止切反打脱脸或 3D 化）"
                            onClick={async () => {
                              const abs = await window.cineforge.pickFile({
                                title: `选择 [Shot ${idx + 1}] 机位锁脸关键帧`,
                                filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
                              });
                              if (!abs) return;
                              const rel = await window.cineforge.importMediaAsset(
                                project.id,
                                'shots',
                                abs,
                                `${selectedShot.id}_sub${idx + 1}`,
                              );
                              setSubShots(
                                subShots.map((sb, i) =>
                                  i === idx ? { ...sb, keyframePath: rel } : sb,
                                ),
                              );
                            }}
                          >
                            <Upload size={10} /> {sub.keyframePath ? '更换锁脸图' : '+ 机位锁脸图'}
                          </button>
                          {sub.keyframePath && (
                            <>
                              <img
                                src={window.cineforge.toMediaUrl(project.id, sub.keyframePath)}
                                alt={`Shot ${idx + 1} 锁脸图`}
                                title="点击放大查看该子机位锁脸关键帧"
                                style={{
                                  width: 52,
                                  height: 30,
                                  borderRadius: 4,
                                  objectFit: 'cover',
                                  cursor: 'zoom-in',
                                  border: '1px solid rgba(110,231,160,0.4)',
                                }}
                                onClick={() =>
                                  setImagePreview({
                                    src: window.cineforge.toMediaUrl(project.id, sub.keyframePath!),
                                    title: `镜 #${selectedShot.index} [Shot ${idx + 1}] 锁脸关键帧`,
                                    filePath: sub.keyframePath,
                                    projectId: project.id,
                                  })
                                }
                              />
                              <span
                                style={{
                                  fontSize: 10.5,
                                  color: 'var(--text-muted)',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  maxWidth: 180,
                                }}
                                title={sub.keyframePath}
                              >
                                {sub.keyframePath.split('/').pop()}
                              </span>
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                style={{ padding: '1px 6px', fontSize: 10, color: '#fca5a5' }}
                                onClick={() =>
                                  setSubShots(
                                    subShots.map((sb, i) =>
                                      i === idx ? { ...sb, keyframePath: undefined } : sb,
                                    ),
                                  )
                                }
                              >
                                清除
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            );
          })()}

          {(() => {
            const shotLines = getShotDialogueLines(selectedShot);
            const hasAnyText = shotLines.some((l) => Boolean(l.text.trim()));
            const applyLines = (nextLines: ShotDialogueLine[]) => {
              updateShot(selectedShot.id, (s) => syncShotDialogueFields(s, nextLines));
            };

            return (
              <div className="card-inner" style={{ display: 'grid', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className="field-label" style={{ margin: 0 }}>
                    同镜多轮台词与情绪配音（{shotLines.length}/3 句）
                  </span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={shotLines.length >= 3}
                      onClick={() => {
                        const prevSid = shotLines[shotLines.length - 1]?.speakerId;
                        const nextChar =
                          project.characters.find((c) => c.id !== prevSid) ?? project.characters[0];
                        const nextLine: ShotDialogueLine = {
                          id: `dl_${Date.now().toString(36)}_${shotLines.length + 1}`,
                          speakerId: nextChar?.id ?? 'narrator',
                          speakerName: nextChar?.name ?? '旁白',
                          text: '',
                          emotion: nextChar?.voice.defaultEmotion ?? 'neutral',
                        };
                        applyLines([...shotLines, nextLine]);
                      }}
                    >
                      <Plus size={12} /> 新增一句对手戏
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-amber"
                      disabled={!hasAnyText || Boolean(busyAction)}
                      onClick={async () => {
                        setBusyAction('synth_all');
                        try {
                          await onSynthShotVoice(selectedShot.id);
                        } finally {
                          setBusyAction(null);
                        }
                      }}
                    >
                      <Volume2 size={12} />{' '}
                      {busyAction === 'synth_all' ? '重配中...' : '重配本镜全部台词'}
                    </button>
                  </div>
                </div>

                {shotLines.length === 0 ? (
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    当前为纯画面空镜（可点击右上「+ 新增一句对手戏」添加 1-3 句角色对白）。
                  </div>
                ) : (
                  shotLines.map((line, lineIdx) => {
                    const spChar = project.characters.find((c) => c.id === line.speakerId);
                    const locked = spChar ? resolveCharacterLockedVoice(spChar) : null;
                    const normId = locked?.speakerId ?? normalizeMandarinSpeakerId('cn_narrator_epic');
                    const spMeta = QWEN3_TTS_SPEAKERS.find((x) => x.id === normId);
                    const genderTag = locked
                      ? locked.gender === 'male'
                        ? '男声锁定'
                        : '女声锁定'
                      : '旁白男声';
                    const offScreen =
                      line.speakerId !== 'narrator' &&
                      selectedShot.characterIds.length > 0 &&
                      !selectedShot.characterIds.includes(line.speakerId);
                    const needsRedub = Boolean(line.text.trim()) && !line.audioPath;

                    return (
                      <div
                        key={line.id}
                        style={{
                          padding: 8,
                          borderRadius: 6,
                          background: 'var(--bg-input)',
                          border: '1px solid var(--border-subtle)',
                          display: 'grid',
                          gap: 6,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                          <span className="pill-badge pill-amber mono" style={{ fontSize: 10 }}>
                            第 {lineIdx + 1} 句
                          </span>
                          <div style={{ display: 'flex', gap: 5 }}>
                            {line.audioPath && (
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                onClick={() => {
                                  if (audioRef.current && line.audioPath) {
                                    audioRef.current.src = window.cineforge.toMediaUrl(
                                      project.id,
                                      line.audioPath,
                                    );
                                    audioRef.current.play();
                                  }
                                }}
                              >
                                <Play size={11} /> 试听
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              disabled={!line.text.trim() || Boolean(busyAction)}
                              onClick={async () => {
                                setBusyAction(`synth_${line.id}`);
                                try {
                                  await onSynthShotVoice(selectedShot.id, line.id);
                                } finally {
                                  setBusyAction(null);
                                }
                              }}
                            >
                              <Volume2 size={11} />{' '}
                              {busyAction === `synth_${line.id}` ? '合成中...' : '仅重配此句'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              title="删除这一句台词"
                              onClick={() => {
                                applyLines(shotLines.filter((l) => l.id !== line.id));
                              }}
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                          <select
                            className="select"
                            value={line.speakerId}
                            onChange={(e) => {
                              const ch = project.characters.find((c) => c.id === e.target.value);
                              applyLines(
                                shotLines.map((l) =>
                                  l.id !== line.id
                                    ? l
                                    : {
                                        ...l,
                                        speakerId: e.target.value,
                                        speakerName: ch?.name ?? '旁白',
                                        audioPath: undefined,
                                        audioDurationSec: undefined,
                                      },
                                ),
                              );
                            }}
                          >
                            {project.characters.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                            <option value="narrator">旁白</option>
                          </select>

                          <select
                            className="select"
                            value={line.emotion}
                            onChange={(e) =>
                              applyLines(
                                shotLines.map((l) =>
                                  l.id !== line.id
                                    ? l
                                    : {
                                        ...l,
                                        emotion: e.target.value as DialogueEmotion,
                                        audioPath: undefined,
                                        audioDurationSec: undefined,
                                      },
                                ),
                              )
                            }
                          >
                            {(Object.keys(EMOTION_PRESETS) as DialogueEmotion[]).map((em) => (
                              <option key={em} value={em}>
                                {EMOTION_PRESETS[em].label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <textarea
                          className="textarea"
                          rows={2}
                          placeholder="输入纯中文对白（严禁括号舞台动作提示）"
                          value={line.text}
                          onChange={(e) =>
                            applyLines(
                              shotLines.map((l) =>
                                l.id !== line.id
                                  ? l
                                  : {
                                      ...l,
                                      text: e.target.value,
                                      audioPath: undefined,
                                      audioDurationSec: undefined,
                                    },
                              ),
                            )
                          }
                        />

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11 }}>
                          <span style={{ color: '#6ee7a0' }}>
                            {spChar?.voice.refAudioPath
                              ? `已锁声线（${genderTag}）：${spChar.name}（参考音克隆）`
                              : `已锁声线（${genderTag}）：${spMeta?.label ?? normId}`}
                          </span>
                          {needsRedub && (
                            <span style={{ color: '#fbbf24' }}>
                              ○ 未配音或台词已改动，请点击「仅重配此句」或顶部批量配音
                            </span>
                          )}
                          {offScreen && (
                            <span style={{ color: '#fbbf24' }}>
                              ⚠ 当前说话角色未出现在出镜角色中（将作为画外音）
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            );
          })()}

          {/* One-sentence AI Director Refine */}
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="input"
              placeholder="一句话指挥导演改这镜（例：改成特写，语气更绝情）"
              value={refineText}
              onChange={(e) => setRefineText(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-sm"
              disabled={!refineText.trim() || Boolean(busyAction)}
              onClick={async () => {
                setBusyAction('refine');
                try {
                  await onRefineShot(selectedShot.id, refineText);
                  setRefineText('');
                } finally {
                  setBusyAction(null);
                }
              }}
            >
              <Sparkles size={12} /> 改镜
            </button>
          </div>

          {/* Collapsible Advanced Prompt Drawer */}
          <div>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ width: '100%', justifyContent: 'space-between' }}
              onClick={() => setShowAdvanced((v) => !v)}
            >
              <span>高级选项：自动编译锁脸提示词</span>
              {showAdvanced ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
            {showAdvanced && compiledPreview && (
              <div className="card-inner" style={{ marginTop: 8, display: 'grid', gap: 8 }}>
                <label className="field-label">单镜动作英文补充</label>
                <textarea
                  className="textarea"
                  rows={2}
                  value={selectedShot.visualPromptEn}
                  onChange={(e) =>
                    updateShot(selectedShot.id, (s) => ({ ...s, visualPromptEn: e.target.value }))
                  }
                />
                <label className="field-label">最终发往 ComfyUI 的编译提示词（含角色锁定锚点）</label>
                <div
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    color: 'var(--text-secondary)',
                    background: 'var(--bg-input)',
                    padding: 8,
                    borderRadius: 6,
                    maxHeight: 110,
                    overflowY: 'auto',
                  }}
                >
                  {compiledPreview.positive}
                </div>
              </div>
            )}
          </div>
        </aside>
      )}

      {checkedVideoConfirm && (() => {
        const { checkedShots, existingH3Shots, pendingShots } = checkedVideoConfirm;
        const previewLabels = existingH3Shots
          .slice(0, 8)
          .map((shot) => `#${String(shot.index).padStart(2, '0')}`)
          .join('、');
        const existingSummary =
          existingH3Shots.length > 8
            ? `${previewLabels} 等共 ${existingH3Shots.length} 镜`
            : previewLabels;
        const allExisting = pendingShots.length === 0;
        return (
          <div
            className="modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-labelledby="checked-video-confirm-title"
            onClick={() => setCheckedVideoConfirm(null)}
          >
            <div
              className="modal-panel"
              style={{ maxWidth: 480 }}
              onClick={(event) => event.stopPropagation()}
            >
              <div
                style={{
                  padding: '16px 20px 12px',
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <h3
                  id="checked-video-confirm-title"
                  style={{ margin: 0, fontSize: 15, fontWeight: 600 }}
                >
                  {allExisting
                    ? '勾选镜头均已生成 H3 视频'
                    : '部分勾选镜头已生成 H3 视频'}
                </h3>
              </div>
              <div
                style={{
                  padding: '16px 20px',
                  fontSize: 13,
                  lineHeight: 1.65,
                  color: 'var(--text-secondary)',
                }}
              >
                {allExisting ? (
                  <>
                    当前勾选的 <strong>{checkedShots.length}</strong> 个镜头（
                    <span className="mono">{existingSummary}</span>
                    ）均已生成 H3 视频。是否全部重新生成？重新生成会保留历史版本并新增 Take。
                  </>
                ) : (
                  <>
                    当前共勾选 <strong>{checkedShots.length}</strong> 个镜头，其中{' '}
                    <strong>{existingH3Shots.length}</strong> 个镜头（
                    <span className="mono">{existingSummary}</span>
                    ）已生成 H3 视频，其余 <strong>{pendingShots.length}</strong> 个镜头尚未生成。
                    是否连同已有镜头一起重新生成？
                  </>
                )}
              </div>
              <div
                style={{
                  padding: '12px 20px 16px',
                  borderTop: '1px solid var(--border-subtle)',
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setCheckedVideoConfirm(null)}
                >
                  取消
                </button>
                {allExisting ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-amber"
                    onClick={() => {
                      const ids = checkedShots.map((shot) => shot.id);
                      setCheckedVideoConfirm(null);
                      void runCheckedVideoBatch(ids);
                    }}
                  >
                    重新生成全部勾选（{checkedShots.length} 镜）
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-amber"
                      onClick={() => {
                        const ids = pendingShots.map((shot) => shot.id);
                        setCheckedVideoConfirm(null);
                        void runCheckedVideoBatch(ids);
                      }}
                    >
                      仅生成未生成（{pendingShots.length} 镜）
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        const ids = checkedShots.map((shot) => shot.id);
                        setCheckedVideoConfirm(null);
                        void runCheckedVideoBatch(ids);
                      }}
                    >
                      全部重新生成（{checkedShots.length} 镜）
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}
      <ImageLightbox image={imagePreview} onClose={() => setImagePreview(null)} />
    </div>
  );
}
