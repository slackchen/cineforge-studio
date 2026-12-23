import {
  Download,
  FileCode2,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Monitor,
  Music,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  Wand2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getShotDialogueLines, syncShotDialogueFields } from '../../../shared/dialogueSanitizer';
import {
  COLOR_GRADE_PRESETS,
  EMOTION_PRESETS,
  SUBTITLE_STYLE_PRESETS,
  TRANSITION_PRESETS,
  resolveCharacterLockedVoice,
} from '../../../shared/presets';
import { getActiveHierarchy } from '../../../shared/projectHierarchy';
import { buildPipelineAudioMap, type PipelineAudioMap } from '../../../shared/pipelineAudio';
import { resolveProjectAudioMode, takeUsesNativeAudio } from '../../../shared/h3AudioPrompt';
import {
  buildLocalShotSubtitleCues,
  clampAlignmentCues,
  correctAlignmentWithScript,
  type TimedSubtitleCue,
} from '../../../shared/dialogueAlignment';
import {
  countNativeEpisodeVoiceOverrides,
  getShotAudioOverride,
  planNativeBedVoiceOverrides,
  resetPreNativeTtsLines,
  resolveLineVoiceSource,
  voiceSourceLabel,
} from '../../../shared/voiceRouting';
import { normalizeTransition } from '../../../shared/shotCompatibility';
import {
  MUSIC_MOOD_LABELS,
  MUSIC_SELECTION_LABELS,
  canonicalizeMood,
  resolveMusicPlan,
} from '../../../shared/musicLibrary';
import { inferShotMusicMode } from '../../../shared/musicBed';
import {
  computeNativeVideoWatchdogAction,
  computePreviewInitialSafetyMs,
} from '../../../shared/previewPlayback';
import type {
  ColorGradePreset,
  DialogueEmotion,
  DialogueVoiceSource,
  DramaProject,
  EditConfig,
  EpisodeMusicPlan,
  ExportQuality,
  MusicCueSegment,
  MusicSelectionMode,
  MusicSelectionRule,
  ScanMusicLibrariesResult,
  StableAudioRuntimeStatus,
  ShotDialogueLine,
  ShotItem,
  SubtitleStyle,
  TransitionType,
  PreviewMusicBedResult,
} from '../../../shared/types';
import { ProceduralPreviewBgm } from '../../utils/previewBgm';
import { ImageLightbox, type ImagePreviewState } from '../ImageLightbox';
import { PostPipelinePanel } from '../PipelinePanels';
import { collectShotKeyframeGallery } from '../../../shared/shotTakes';

interface EditStationProps {
  project: DramaProject;
  onUpdateProject: (next: DramaProject) => Promise<void>;
  onSynthShotVoice: (shotId: string, lineId?: string) => Promise<DramaProject>;
  onGenerateShotMedia: (shotId: string, mode: 'animatic' | 'keyframe' | 'video' | 'auto') => Promise<DramaProject>;
  onRefineShot: (shotId: string, instruction: string) => Promise<DramaProject>;
  onRenderFinal: (quality: ExportQuality) => Promise<{
    mp4Path: string;
    encoderUsed: string;
    durationSec: number;
    quality: ExportQuality;
    draftShotCount: number;
    warnings: string[];
  }>;
  onExportSubsFcpxml: () => Promise<void>;
}

const TRANSITION_ORDER: TransitionType[] = [
  'cut',
  'coherent',
  'dissolve',
  'fade_black',
  'flash_white',
];

function TimedVideoSubtitle({
  videoRef,
  cues,
  vertical,
}: {
  videoRef: { current: HTMLVideoElement | null };
  cues: TimedSubtitleCue[];
  vertical: boolean;
}) {
  const [activeCue, setActiveCue] = useState<TimedSubtitleCue | null>(null);

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const currentTime = videoRef.current?.currentTime ?? -1;
      const next =
        cues.find((cue) => currentTime >= cue.startSec && currentTime <= cue.endSec) ?? null;
      setActiveCue((previous) => {
        if (
          previous?.lineId === next?.lineId &&
          previous?.startSec === next?.startSec &&
          previous?.endSec === next?.endSec &&
          previous?.text === next?.text
        ) {
          return previous;
        }
        return next;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [cues, videoRef]);

  if (!activeCue) return null;

  return (
    <div
      className="live-subtitle-preview"
      style={{
        bottom: vertical ? '24%' : '10%',
        fontSize: vertical ? 14 : 16,
      }}
    >
      {activeCue.text}
    </div>
  );
}

function isShotInLegacyBgmRange(
  shots: ShotItem[],
  activeShotIdx: number,
  startShotId?: string,
  endShotId?: string,
): boolean {
  if (!startShotId && !endShotId) return true;
  const startIdx = startShotId ? shots.findIndex((s) => s.id === startShotId) : 0;
  const endIdx = endShotId ? shots.findIndex((s) => s.id === endShotId) : shots.length - 1;
  if (startIdx < 0 || endIdx < 0) return false;
  return activeShotIdx >= startIdx && activeShotIdx <= endIdx;
}

export function EditStation({
  project,
  onUpdateProject,
  onSynthShotVoice,
  onGenerateShotMedia,
  onRefineShot,
  onRenderFinal,
  onExportSubsFcpxml,
}: EditStationProps) {
  const [previewMode, setPreviewMode] = useState<'storyboard' | 'rendered'>(
    project.lastExportPath ? 'rendered' : 'storyboard',
  );
  const [showSafeZone, setShowSafeZone] = useState(project.aspectRatio === '9:16');
  const [isPlaying, setIsPlaying] = useState(false);
  const [activeShotIdx, setActiveShotIdx] = useState(0);
  const [activeLineIdx, setActiveLineIdx] = useState(0);
  const [busyRender, setBusyRender] = useState(false);
  const [exportQuality, setExportQuality] = useState<ExportQuality>('high');
  const [clipBusy, setClipBusy] = useState<string | null>(null);
  const [showAiRefine, setShowAiRefine] = useState(false);
  const [aiRefinePrompt, setAiRefinePrompt] = useState('');
  const [isVoiceSpeaking, setIsVoiceSpeaking] = useState(false);
  const [bgmAuditioning, setBgmAuditioning] = useState(false);
  const [previewMusicBed, setPreviewMusicBed] = useState<PreviewMusicBedResult | null>(null);
  const [previewMusicBedBusy, setPreviewMusicBedBusy] = useState(false);
  const [musicLibraryScan, setMusicLibraryScan] = useState<ScanMusicLibrariesResult | null>(null);
  const [musicLibraryBusy, setMusicLibraryBusy] = useState(false);
  const [musicLibraryError, setMusicLibraryError] = useState<string | null>(null);
  const [importMusicMood, setImportMusicMood] = useState('custom');
  const [auditionTrackId, setAuditionTrackId] = useState<string | null>(null);
  const [aiMusicBusySegment, setAiMusicBusySegment] = useState<string | null>(null);
  const [aiMusicBatchProgress, setAiMusicBatchProgress] = useState<string | null>(null);
  const [stableAudioStatus, setStableAudioStatus] = useState<StableAudioRuntimeStatus | null>(null);
  const [stableAudioBusy, setStableAudioBusy] = useState(false);
  const [imagePreview, setImagePreview] = useState<ImagePreviewState | null>(null);
  const [pipelineAudio, setPipelineAudio] = useState<PipelineAudioMap>({
    sfxByShot: {},
    sfxCount: 0,
  });

  const shotAudioRef = useRef<HTMLAudioElement | null>(null);
  const bgmAudioRef = useRef<HTMLAudioElement | null>(null);
  const episodeBedAudioRef = useRef<HTMLAudioElement | null>(null);
  const musicAuditionRef = useRef<HTMLAudioElement | null>(null);
  const bgmManualSeekShotRef = useRef<number | null>(null);
  const sfxPoolRef = useRef<HTMLAudioElement[]>([]);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const procBgmRef = useRef<ProceduralPreviewBgm | null>(null);
  const renderedVideoRef = useRef<HTMLVideoElement | null>(null);
  const timelineSyncKeyRef = useRef<string | null>(null);
  const previewMusicBedRef = useRef<PreviewMusicBedResult | null>(null);
  previewMusicBedRef.current = previewMusicBed;

  const updateEditConfig = async (patch: Partial<EditConfig>) => {
    await onUpdateProject({
      ...project,
      editConfig: { ...project.editConfig, ...patch },
    });
  };

  const updateCurrentShot = async (patch: Partial<ShotItem>) => {
    if (!currentShot) return;
    await onUpdateProject({
      ...project,
      shots: project.shots.map((shot) =>
        shot.id === currentShot.id ? { ...shot, ...patch } : shot,
      ),
    });
  };

  const currentShot = project.shots[activeShotIdx] ?? project.shots[0];
  const episodeMusicPlan = project.editConfig.musicPlan;
  const resolvedMusicPlan = useMemo(() => resolveMusicPlan(episodeMusicPlan), [episodeMusicPlan]);
  const musicTracks = useMemo(
    () =>
      (musicLibraryScan?.libraries ?? []).flatMap((library) =>
        library.tracks.map((track) => ({
          ...track,
          libraryId: library.id,
          libraryName: library.name,
          globalId: `${library.id}:${track.id}`,
        })),
      ),
    [musicLibraryScan],
  );
  const musicMoodOptions = useMemo(() => {
    const canonical = Object.entries(MUSIC_MOOD_LABELS).map(([id, label]) => ({ id, label }));
    const known = new Set(canonical.map((item) => item.id));
    const extra = (musicLibraryScan?.groups ?? [])
      .filter((group) => !known.has(group.id))
      .map((group) => ({ id: group.id, label: group.label }));
    return [...canonical, ...extra];
  }, [musicLibraryScan]);
  const musicPolicyStats = useMemo(() => {
    let external = 0;
    let native = 0;
    let pending = 0;
    for (const shot of project.shots) {
      const policy = episodeMusicPlan?.shotPolicies?.[shot.id];
      const inferred = inferShotMusicMode(shot);
      if (policy?.externalBed === true) {
        external += 1;
      } else if (policy?.keepNativeMusic === true && policy.manual === true) {
        native += 1;
      } else if (inferred === 'external_bed') {
        external += 1;
      } else if (policy?.keepNativeMusic === true || inferred === 'native_music') {
        native += 1;
      } else {
        pending += 1;
      }
    }
    return { external, native, pending };
  }, [episodeMusicPlan, project.shots]);
  const { season: activeSeason, episode: activeEpisode } = useMemo(
    () => getActiveHierarchy(project),
    [project],
  );
  const currentTake = currentShot?.takes.find((t) => t.id === currentShot.activeTakeId);
  const currentShotKeyframeGallery = useMemo(
    () => (currentShot ? collectShotKeyframeGallery(currentShot) : []),
    [currentShot],
  );
  const musicLibrarySignature = useMemo(
    () =>
      JSON.stringify(
        (musicLibraryScan?.libraries ?? []).map((library) => ({
          id: library.id,
          tracks: library.tracks.map((track) => [
            track.id,
            track.file,
            track.moodGroups ?? [],
            track.generation?.updatedAt ?? track.generation?.createdAt ?? null,
          ]),
        })),
      ),
    [musicLibraryScan],
  );
  const musicBedSignature = useMemo(
    () =>
      JSON.stringify({
        activeEpisodeId: project.activeEpisodeId ?? null,
        plan: episodeMusicPlan ?? null,
        volume: project.editConfig.bgmVolume,
        ducking: project.editConfig.bgmAutoDucking,
        library: musicLibrarySignature,
        shots: project.shots.map((s) => [
          s.id,
          s.durationSec,
          s.activeTakeId ?? null,
          s.transitionIn ?? null,
        ]),
      }),
    [
      project.activeEpisodeId,
      project.shots,
      episodeMusicPlan,
      musicLibrarySignature,
      project.editConfig.bgmVolume,
      project.editConfig.bgmAutoDucking,
    ],
  );

  useEffect(() => {
    if (previewMode !== 'storyboard' || !episodeMusicPlan?.enabled) {
      setPreviewMusicBed(null);
      return;
    }
    let cancelled = false;
    setPreviewMusicBedBusy(true);
    window.cineforge
      .renderPreviewMusicBed(project.id)
      .then((result) => {
        if (!cancelled) setPreviewMusicBed(result);
      })
      .catch(() => {
        if (!cancelled) setPreviewMusicBed(null);
      })
      .finally(() => {
        if (!cancelled) setPreviewMusicBedBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [previewMode, project.id, musicBedSignature, episodeMusicPlan?.enabled]);

  useEffect(() => {
    let cancelled = false;
    window.cineforge
      .scanMusicLibraries(project.id)
      .then((result) => {
        if (!cancelled) setMusicLibraryScan(result);
      })
      .catch(() => {
        if (!cancelled) setMusicLibraryScan(null);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id]);

  const refreshStableAudioStatus = async () => {
    try {
      setStableAudioStatus(await window.cineforge.getStableAudioStatus());
    } catch {
      setStableAudioStatus(null);
    }
  };

  const handleStartStableAudioRuntime = async () => {
    setStableAudioBusy(true);
    setMusicLibraryError(null);
    try {
      setStableAudioStatus(await window.cineforge.startStableAudioRuntime());
    } catch (error) {
      setMusicLibraryError(error instanceof Error ? error.message : 'Stable Audio runtime 启动失败');
      await refreshStableAudioStatus();
    } finally {
      setStableAudioBusy(false);
    }
  };

  useEffect(() => {
    void refreshStableAudioStatus();
  }, [project.id]);

  useEffect(() => {
    const bed = episodeBedAudioRef.current;
    if (!bed) return;
    if (!previewMusicBed) {
      bed.pause();
      bed.removeAttribute('src');
      delete bed.dataset.cineforgeBedSrc;
      return;
    }
    const nextSrc = window.cineforge.toMediaUrl(project.id, previewMusicBed.relativePath);
    if (bed.dataset.cineforgeBedSrc !== nextSrc) {
      bed.dataset.cineforgeBedSrc = nextSrc;
      bed.src = nextSrc;
      bed.currentTime = 0;
    }
    bed.volume = Math.max(0.02, Math.min(1, project.editConfig.bgmVolume ?? 0.8));
  }, [previewMusicBed, project.id, project.editConfig.bgmVolume]);

  const bedWasPlayingRef = useRef(false);
  const bedPrevShotIdxRef = useRef(activeShotIdx);

  useEffect(() => {
    const bed = episodeBedAudioRef.current;
    const isSequentialAdvance =
      bedWasPlayingRef.current &&
      isPlaying &&
      bedPrevShotIdxRef.current + 1 === activeShotIdx;
    bedWasPlayingRef.current = isPlaying;
    bedPrevShotIdxRef.current = activeShotIdx;

    if (!bed || !previewMusicBed || bgmAuditioning) return;
    const span = previewMusicBed.spans.find((item) => item.shotId === currentShot?.id);
    if (!isPlaying) {
      bed.pause();
      bed.playbackRate = 1.0;
      return;
    }
    const video = previewVideoRef.current;
    const computeTarget = () =>
      Math.max(
        0,
        (span?.startSec ?? 0) +
          (video && Number.isFinite(video.currentTime) ? video.currentTime : 0),
      );
    const applySeek = () => {
      const target = computeTarget();
      const maxPos =
        Number.isFinite(bed.duration) && bed.duration > 0 ? Math.max(0, bed.duration - 0.1) : target;
      const clamped = Math.min(target, maxPos);
      const drift = Math.abs(bed.currentTime - clamped);
      // 顺序连播跨 xfade 转场时，避免把连续音乐床硬回跳 -0.45s 造成卡顿，交给下方 PLL 平滑收敛。
      if (isSequentialAdvance && !bed.paused && drift < 1.8) {
        return;
      }
      if (drift > 0.15) {
        bed.currentTime = clamped;
        bed.playbackRate = 1.0;
      }
    };
    let onLoaded: (() => void) | null = null;
    if (bed.readyState >= 1) {
      applySeek();
    } else {
      onLoaded = () => {
        applySeek();
        bed.play().catch(() => {});
      };
      bed.addEventListener('loadedmetadata', onLoaded, { once: true });
    }
    bed.play().catch(() => {});
    return () => {
      if (onLoaded) bed.removeEventListener('loadedmetadata', onLoaded);
    };
  }, [isPlaying, previewMusicBed, activeShotIdx, currentShot?.id, bgmAuditioning]);

  useEffect(() => {
    if (!isPlaying || !previewMusicBed || bgmAuditioning) return;
    let frame = 0;
    let lastSync = 0;
    const tick = () => {
      const now = performance.now();
      if (now - lastSync > 260) {
        const bed = episodeBedAudioRef.current;
        const video = previewVideoRef.current;
        const span = previewMusicBed.spans.find((item) => item.shotId === currentShot?.id);
        if (bed && video && span && !video.paused && Number.isFinite(video.currentTime)) {
          const target = span.startSec + video.currentTime;
          const drift = bed.currentTime - target;
          if (Math.abs(drift) > 1.8) {
            bed.currentTime = Math.max(0, target);
            bed.playbackRate = 1.0;
          } else if (Math.abs(drift) > 0.12) {
            const nextRate = drift > 0 ? 0.97 : 1.03;
            if (Math.abs(bed.playbackRate - nextRate) > 0.001) {
              bed.playbackRate = nextRate;
            }
          } else if (Math.abs(drift) <= 0.06 && bed.playbackRate !== 1.0) {
            bed.playbackRate = 1.0;
          }
        }
        lastSync = now;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      if (episodeBedAudioRef.current) {
        episodeBedAudioRef.current.playbackRate = 1.0;
      }
    };
  }, [isPlaying, previewMusicBed, activeShotIdx, currentShot?.id, bgmAuditioning]);

  useEffect(() => {
    if (isPlaying || !previewMusicBed || bgmAuditioning) return;
    const bed = episodeBedAudioRef.current;
    const span = previewMusicBed.spans.find((item) => item.shotId === currentShot?.id);
    if (!bed || !span) return;
    const seek = () => {
      if (Number.isFinite(bed.duration) && bed.duration > 0) {
        bed.currentTime = Math.min(span.startSec, Math.max(0, bed.duration - 0.1));
      } else {
        bed.currentTime = Math.max(0, span.startSec);
      }
    };
    if (bed.readyState >= 1) {
      seek();
      return;
    }
    bed.addEventListener('loadedmetadata', seek, { once: true });
    return () => {
      bed.removeEventListener('loadedmetadata', seek);
    };
  }, [activeShotIdx, isPlaying, previewMusicBed, currentShot?.id, bgmAuditioning]);

  const audioMode = resolveProjectAudioMode(project.editConfig, project.pipeline?.kind);
  const useNativeTrack = takeUsesNativeAudio(
    currentTake,
    project.editConfig,
    project.pipeline?.kind,
  );
  const audioStats = useMemo(() => {
    let native = 0;
    let external = 0;
    let missingVideo = 0;
    for (const shot of project.shots) {
      const take = shot.takes.find((item) => item.id === shot.activeTakeId);
      if (
        take?.kind === 'video' &&
        takeUsesNativeAudio(take, project.editConfig, project.pipeline?.kind)
      ) {
        native++;
      } else if (take?.kind === 'video') {
        external++;
      } else {
        missingVideo++;
      }
    }
    return { native, external, missingVideo };
  }, [project]);
  const episodeMasterActive = Boolean(
    project.editConfig.masterAudioPath && project.editConfig.masterAudioEnabled !== false,
  );
  const continuitySummary = episodeMasterActive
    ? '整集母带统一'
    : project.editConfig.h3Continuity === 'reference'
      ? '生成时参考上一镜'
      : '智能切点保护';
  const nativeVoiceOverrideStats = useMemo(
    () =>
      countNativeEpisodeVoiceOverrides(project.shots, {
        audioMode: project.editConfig.audioMode,
        pipelineKind: project.pipeline?.kind,
      }),
    [project.shots, project.editConfig.audioMode, project.pipeline?.kind],
  );
  const showLegacyPostMixControls =
    audioMode === 'post_mix' || audioStats.external > 0 || audioStats.missingVideo > 0;

  const currentLines = useMemo(
    () => (currentShot ? getShotDialogueLines(currentShot) : []),
    [currentShot],
  );
  const safeLineIdx = Math.min(activeLineIdx, Math.max(0, currentLines.length - 1));
  const activeLine = currentLines[safeLineIdx];
  const fullShotAudioRel = getShotAudioOverride(currentTake);
  const nativeBedActive = useNativeTrack || Boolean(fullShotAudioRel);
  const activeVoiceSource = activeLine
    ? resolveLineVoiceSource(activeLine, {
        audioMode: project.editConfig.audioMode,
        pipelineKind: project.pipeline?.kind,
        nativeTake: currentTake,
        nativeBedActive,
      })
    : 'h3_native';
  const activeLineHasOverride =
    activeVoiceSource !== 'h3_native' && Boolean(activeLine?.audioPath);

  const nativeCueByLineId = useMemo(() => {
    const alignment = currentTake?.dialogueAlignment;
    if (!alignment?.cues?.length || !currentShot) return new Map<string, { startSec: number; endSec: number }>();
    const corrected = clampAlignmentCues(
      correctAlignmentWithScript(alignment.cues, currentLines),
      currentTake ? undefined : undefined,
    );
    return new Map(
      corrected
        .filter((cue) => cue.lineId)
        .map((cue) => [cue.lineId as string, { startSec: cue.startSec, endSec: cue.endSec }]),
    );
  }, [currentTake, currentShot, currentLines]);

  const previewSubtitleCues = useMemo(() => {
    if (!currentShot || currentTake?.kind !== 'video' || currentLines.length === 0) return [];

    const audioSynced = Boolean(
      currentTake?.audioSynced || currentTake?.engineUsed === 'wan22_s2v_14b',
    );
    const leadInSec =
      audioSynced && typeof currentTake?.audioLeadInSec === 'number'
        ? currentTake.audioLeadInSec
        : 0.14;
    const coherentLeadSec =
      nativeBedActive && !audioSynced
        ? (currentTake?.h3Generation?.coherentTransitionLeadSec ??
            (currentShot.transitionIn === 'coherent' ? 2 : 0))
        : 0;
    const subtitleLeadInSec = coherentLeadSec > 0 ? coherentLeadSec + 0.14 : leadInSec;

    // 整轨外部音频替换时，导出层不会再按单句 TTS 覆盖窗口排字幕；
    // 只有单句 TTS/上传配音才构造 override timing。
    let overrides: Parameters<typeof buildLocalShotSubtitleCues>[0]['overrides'];
    if (!fullShotAudioRel) {
      for (const line of currentLines) {
        const voiceSource = resolveLineVoiceSource(line, {
          audioMode: project.editConfig.audioMode,
          pipelineKind: project.pipeline?.kind,
          nativeTake: currentTake,
          nativeBedActive,
        });
        const isOverridden = Boolean(
          line.audioPath &&
            (!nativeBedActive || voiceSource === 'tts' || voiceSource === 'upload'),
        );
        if (!isOverridden) continue;
        overrides ??= {};
        overrides[line.id] = {
          durationSec: line.audioDurationSec,
          dubOffsetSec: line.dubOffsetSec,
        };
      }
    }

    return buildLocalShotSubtitleCues({
      lines: currentLines,
      alignment: currentTake?.dialogueAlignment,
      leadInSec: subtitleLeadInSec,
      overrides,
    });
  }, [
    currentShot,
    currentTake,
    currentLines,
    fullShotAudioRel,
    nativeBedActive,
    project.editConfig.audioMode,
    project.pipeline?.kind,
  ]);

  const totalSec = useMemo(
    () => project.shots.reduce((acc, s) => acc + s.durationSec, 0),
    [project.shots],
  );

  const musicTimelineBlocks = useMemo(() => {
    if (!resolvedMusicPlan.enabled || totalSec <= 0) return [];
    let cursor = 0;
    const starts = new Map<string, number>();
    const ends = new Map<string, number>();
    for (const shot of project.shots) {
      starts.set(shot.id, cursor);
      cursor += Math.max(0.1, shot.durationSec);
      ends.set(shot.id, cursor);
    }
    const moodLabelMap = new Map(musicMoodOptions.map((mood) => [mood.id, mood.label]));
    const colors: Record<string, string> = {
      fate_mystery: 'rgba(107,127,215,0.28)',
      sect_oppression: 'rgba(190,82,82,0.28)',
      sorrow_defiance: 'rgba(132,105,196,0.28)',
      awakening_awe: 'rgba(229,169,60,0.30)',
      battle_action: 'rgba(214,96,77,0.30)',
      calm_emotion: 'rgba(91,178,168,0.26)',
      daily_light: 'rgba(214,178,92,0.26)',
      custom: 'rgba(120,144,180,0.24)',
    };
    return (resolvedMusicPlan.segments ?? [])
      .filter((segment) => segment.enabled !== false)
      .map((segment) => {
        const startSec = Math.max(
          0,
          segment.startSec ??
            (segment.startShotId ? starts.get(segment.startShotId) : undefined) ??
            0,
        );
        const endSec = Math.min(
          totalSec,
          segment.endSec ??
            (segment.endShotId ? ends.get(segment.endShotId) : undefined) ??
            totalSec,
        );
        const leftPct = (startSec / totalSec) * 100;
        const widthPct = Math.max(1.5, ((endSec - startSec) / totalSec) * 100);
        return {
          id: segment.id,
          label: `${segment.startShotId ?? '开头'}–${segment.endShotId ?? '结尾'} · ${moodLabelMap.get(segment.moodId) ?? segment.moodId}`,
          detail:
            segment.mode === 'fixed'
              ? `固定 ${musicTracks.find((t) => t.id === segment.fixedTrackId)?.title ?? segment.fixedTrackId ?? ''}`
              : segment.mode === 'random'
                ? '随机选曲'
                : '顺序轮播',
          leftPct,
          widthPct,
          background: colors[segment.moodId] ?? colors.custom,
        };
      })
      .filter((block) => block.widthPct > 0);
  }, [resolvedMusicPlan, totalSec, project.shots, musicMoodOptions, musicTracks]);

  // H3 外部声音母带生成后，把最终镜头时长/台词时长自动回写到当前工程。
  useEffect(() => {
    if (project.pipeline?.kind !== 'h3_file_pipeline') return;
    const syncKey = `${project.id}:${project.activeEpisodeId ?? 'default'}`;
    if (timelineSyncKeyRef.current === syncKey) return;
    timelineSyncKeyRef.current = syncKey;

    let cancelled = false;
    void window.cineforge
      .syncEditTimeline(project.id)
      .then((result) => {
        if (!cancelled && result.changed) {
          void onUpdateProject(result.project);
        }
      })
      .catch(() => {
        // 时间轴文件尚未生成时保留工程内时长，不阻塞剪辑页操作。
      });

    return () => {
      cancelled = true;
    };
  }, [
    project.id,
    project.activeEpisodeId,
    project.pipeline?.kind,
    onUpdateProject,
  ]);

  // H3 文件型工程的 BGM/SFX 位于统一媒体根；通过管线快照发现，避免要求用户手工导入。
  useEffect(() => {
    const productionDir = project.pipeline?.productionDir;
    if (project.pipeline?.kind !== 'h3_file_pipeline' || !productionDir) {
      setPipelineAudio({ sfxByShot: {}, sfxCount: 0 });
      return;
    }

    let cancelled = false;
    void window.cineforge
      .getPipelineSnapshot(productionDir)
      .then((snapshot) => {
        if (!cancelled) setPipelineAudio(buildPipelineAudioMap(snapshot.groups));
      })
      .catch(() => {
        if (!cancelled) setPipelineAudio({ sfxByShot: {}, sfxCount: 0 });
      });

    return () => {
      cancelled = true;
    };
  }, [project.pipeline?.kind, project.pipeline?.productionDir]);

  // Synced Storyboard Live Preview Player (locks preview video frame 0 + S2V leadIn with sequential dialogue lines)
  useEffect(() => {
    const vidEl = previewVideoRef.current;
    if (!isPlaying || previewMode !== 'storyboard' || !currentShot) {
      setIsVoiceSpeaking(false);
      if (vidEl && !vidEl.paused) vidEl.pause();
      return;
    }

    const lines = getShotDialogueLines(currentShot);
    const playable = useNativeTrack
      ? []
      : lines
          .map((l, idx) => ({ line: l, idx }))
          .filter((item) => Boolean(item.line.audioPath));
    let cancelled = false;
    let leadTimer: ReturnType<typeof setTimeout> | undefined;
    let gapTimer: ReturnType<typeof setTimeout> | undefined;
    let playStartFallback: ReturnType<typeof setTimeout> | undefined;
    let tailTimer: ReturnType<typeof setTimeout> | undefined;
    let safetyTimer: ReturnType<typeof setTimeout> | undefined;
    let frameRaf = 0;
    let handleVideoEnded: (() => void) | undefined;
    let handleMetadataDuration: (() => void) | undefined;
    let applyDialoguePlaybackRate: (() => void) | undefined;
    let advanced = false;
    const audioEl = shotAudioRef.current;
    const sfxTimers: ReturnType<typeof setTimeout>[] = [];

    const stopShotSfx = () => {
      sfxTimers.forEach((timer) => clearTimeout(timer));
      sfxTimers.length = 0;
      sfxPoolRef.current.forEach((sfx) => {
        try {
          sfx.pause();
          sfx.currentTime = 0;
        } catch {
          // 元素可能已经释放。
        }
      });
      sfxPoolRef.current = [];
    };

    const playShotSfx = () => {
      stopShotSfx();
      if (useNativeTrack || project.editConfig.sfxEnabled === false) return;

      const volumeScale = project.editConfig.sfxVolume ?? 0.72;
      const persistedCues = (currentShot.audioCues ?? [])
        .filter((cue) => cue.kind !== 'ambience')
        .map((cue) => ({
          url: window.cineforge.toMediaUrl(project.id, cue.path),
          offsetSec: cue.offsetSec ?? 0,
          volume: Math.max(0.05, Math.min(1, (cue.volume ?? 0.82) * volumeScale)),
        }));
      const discoveredCues = (pipelineAudio.sfxByShot[currentShot.id] ?? []).map((entry) => ({
        url: entry.url ?? window.cineforge.toLocalPipelineUrl(entry.absPath),
        offsetSec: 0,
        volume: 0.82 * volumeScale,
      }));
      const seen = new Set<string>();
      const cues = [...persistedCues, ...discoveredCues].filter((cue) => {
        if (!cue.url || seen.has(cue.url)) return false;
        seen.add(cue.url);
        return true;
      });

      cues.forEach((cue) => {
        const start = () => {
          if (cancelled) return;
          const sfx = new Audio(cue.url);
          sfx.volume = cue.volume;
          sfx.preload = 'auto';
          sfxPoolRef.current.push(sfx);
          void sfx.play().catch(() => {
            // 浏览器自动播放策略或文件缺失时不阻塞剪辑预览。
          });
        };
        if (cue.offsetSec > 0.03) {
          sfxTimers.push(setTimeout(start, Math.round(cue.offsetSec * 1000)));
        } else {
          start();
        }
      });
    };

    const advanceShot = () => {
      if (cancelled || advanced) return;
      advanced = true;
      if (activeShotIdx + 1 < project.shots.length) {
        setActiveLineIdx(0);
        setActiveShotIdx((i) => i + 1);
      } else {
        setIsPlaying(false);
        setActiveShotIdx(0);
        setActiveLineIdx(0);
      }
    };

    const playSeq = (cursor: number) => {
      if (cancelled || !audioEl || cursor >= playable.length) {
        setIsVoiceSpeaking(false);
        return;
      }
      const item = playable[cursor];
      setActiveLineIdx(item.idx);
      setIsVoiceSpeaking(true);
      audioEl.src = window.cineforge.toMediaUrl(project.id, item.line.audioPath!);
      audioEl.onended = () => {
        if (cancelled) return;
        setIsVoiceSpeaking(false);
        if (cursor + 1 < playable.length) {
          gapTimer = setTimeout(() => playSeq(cursor + 1), 220);
        } else {
          // 最后一句说完只保留很短的气口，不再等完整镜头标称时长，避免段尾静止停顿。
          tailTimer = setTimeout(advanceShot, 130);
        }
      };
      audioEl.play().catch(() => setIsVoiceSpeaking(false));
    };

    const leadMs = Math.round(
      ((currentTake?.audioSynced && typeof currentTake.audioLeadInSec === 'number'
        ? currentTake.audioLeadInSec
        : 0.14) *
        1000),
    );
    let started = false;
    const triggerSpeechStart = () => {
      if (cancelled || started) return;
      started = true;
      if (playStartFallback) clearTimeout(playStartFallback);
      leadTimer = setTimeout(() => playSeq(0), leadMs);
    };

    playShotSfx();

    if (vidEl) {
      vidEl.currentTime = 0;
      vidEl.playbackRate = 1.0;
      vidEl.muted = !useNativeTrack || Boolean(fullShotAudioRel);
      vidEl.volume = 1;
      if (playable.length > 0) {
        vidEl.addEventListener('playing', triggerSpeechStart, { once: true });
        playStartFallback = setTimeout(triggerSpeechStart, 350);
      }
      vidEl.play().catch(() => {
        if (playable.length > 0) triggerSpeechStart();
      });
      if (playable.length > 0 && !vidEl.paused && vidEl.readyState >= 3) {
        triggerSpeechStart();
      }
    } else if (playable.length > 0) {
      triggerSpeechStart();
    }

    if (playable.length === 0) {
      setActiveLineIdx(0);
      setIsVoiceSpeaking(false);
    }

    const nominalDurationSec = Math.max(0.1, currentShot.durationSec || 0);

    if (playable.length === 0) {
      // 无外部逐句对白驱动：原生/整轨镜头必须完整播完源片，不再在元数据加载前按旧标称时长提前截断。
      const useFullNativeVideo = nativeBedActive;
      handleVideoEnded = () => advanceShot();
      const checkVideoCutPoint = () => {
        if (cancelled || advanced) return;
        const video = previewVideoRef.current;
        const sourceEnded =
          video &&
          video.readyState >= 1 &&
          Number.isFinite(video.duration) &&
          video.duration > 0 &&
          (video.ended || video.currentTime >= video.duration - 1 / 30);
        const reachedNominalCut =
          !useFullNativeVideo &&
          video &&
          video.readyState >= 2 &&
          video.currentTime >= nominalDurationSec;

        if (sourceEnded || reachedNominalCut) {
          try {
            video?.pause();
          } catch {
            // 元素可能已随镜头切换卸载。
          }
          advanceShot();
          return;
        }
        frameRaf = requestAnimationFrame(checkVideoCutPoint);
      };

      vidEl?.addEventListener('ended', handleVideoEnded);
      frameRaf = requestAnimationFrame(checkVideoCutPoint);

      if (useFullNativeVideo && vidEl) {
        let lastWatchdogTime = -1;
        let stallCount = 0;
        const scheduleNativeWatchdog = (delayMs: number) => {
          if (safetyTimer) clearTimeout(safetyTimer);
          safetyTimer = setTimeout(() => {
            if (cancelled || advanced) return;
            const video = previewVideoRef.current;
            if (!video) {
              advanceShot();
              return;
            }
            const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
            const decision = computeNativeVideoWatchdogAction({
              currentTime,
              duration: video.duration,
              paused: video.paused,
              ended: video.ended,
              readyState: video.readyState,
              lastObservedTime: lastWatchdogTime,
              stallCount,
            });
            lastWatchdogTime = currentTime;
            if (decision.action === 'reschedule') {
              stallCount = decision.nextStallCount;
              scheduleNativeWatchdog(decision.delayMs);
            } else {
              advanceShot();
            }
          }, delayMs);
        };

        handleMetadataDuration = () => {
          if (cancelled || advanced) return;
          const video = previewVideoRef.current;
          if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
          const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
          scheduleNativeWatchdog(
            Math.max(1200, Math.round(Math.max(0, video.duration - currentTime) * 1000 + 2500)),
          );
        };
        vidEl.addEventListener('loadedmetadata', handleMetadataDuration);
        vidEl.addEventListener('durationchange', handleMetadataDuration);

        const initialSafetyMs = computePreviewInitialSafetyMs({
          hasVideo: true,
          useNativeBed: true,
          nominalDurationSec,
          mediaDurationSec:
            Number.isFinite(vidEl.duration) && vidEl.duration > 0 ? vidEl.duration : undefined,
          spanDurationSec: previewMusicBedRef.current?.spans.find(
            (item) => item.shotId === currentShot.id,
          )?.durationSec,
          coherentLeadSec:
            currentTake?.h3Generation?.coherentTransitionLeadSec ??
            (currentShot.transitionIn === 'coherent' ? 2 : 0),
        });
        scheduleNativeWatchdog(initialSafetyMs);
      } else {
        safetyTimer = setTimeout(
          advanceShot,
          computePreviewInitialSafetyMs({
            hasVideo: Boolean(vidEl),
            useNativeBed: false,
            nominalDurationSec,
          }),
        );
      }
    } else {
      // 对白镜头由最后一句音频的 onended + 短气口驱动。H3 源片通常短于旁白：
      // 先轻微放慢源片覆盖台词窗口；若仍不够，再用末帧极缓慢推近兜底，避免硬停。
      const speechWindowSec =
        leadMs / 1000 +
        playable.reduce((acc, item) => acc + (item.line.audioDurationSec ?? 2), 0) +
        Math.max(0, playable.length - 1) * 0.22 +
        0.13;
      applyDialoguePlaybackRate = () => {
        const video = previewVideoRef.current;
        if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
        if (speechWindowSec > video.duration * 1.05) {
          video.playbackRate = Math.max(0.55, video.duration / speechWindowSec);
        }
      };
      vidEl?.addEventListener('loadedmetadata', applyDialoguePlaybackRate);
      applyDialoguePlaybackRate();

      let padStartedAt = 0;
      const updateDialogueVideoPad = () => {
        if (cancelled || advanced) return;
        const video = previewVideoRef.current;
        if (
          video &&
          Number.isFinite(video.duration) &&
          video.duration > 0 &&
          (video.ended || video.currentTime >= video.duration - 1 / 30)
        ) {
          if (!padStartedAt) padStartedAt = performance.now();
          const elapsed = (performance.now() - padStartedAt) / 1000;
          const scale = 1 + Math.min(0.075, elapsed * 0.028);
          const driftX = -0.45 * Math.min(1, elapsed / 3.2);
          video.style.transformOrigin = '50% 46%';
          video.style.transform = `scale(${scale.toFixed(4)}) translate3d(${driftX.toFixed(3)}%, 0, 0)`;
        }
        frameRaf = requestAnimationFrame(updateDialogueVideoPad);
      };
      frameRaf = requestAnimationFrame(updateDialogueVideoPad);

      // 异常兜底，避免音频加载失败时播放器一直停在该镜。
      const speechEstimateMs =
        leadMs +
        playable.reduce((acc, item) => acc + (item.line.audioDurationSec ?? 2) * 1000, 0) +
        Math.max(0, playable.length - 1) * 220 +
        1200;
      safetyTimer = setTimeout(
        advanceShot,
        Math.max(nominalDurationSec * 1000 + 500, speechEstimateMs),
      );
    }

    return () => {
      cancelled = true;
      setIsVoiceSpeaking(false);
      if (tailTimer) clearTimeout(tailTimer);
      if (safetyTimer) clearTimeout(safetyTimer);
      cancelAnimationFrame(frameRaf);
      if (leadTimer) clearTimeout(leadTimer);
      if (gapTimer) clearTimeout(gapTimer);
      if (playStartFallback) clearTimeout(playStartFallback);
      if (vidEl) {
        vidEl.removeEventListener('playing', triggerSpeechStart);
        if (applyDialoguePlaybackRate) {
          vidEl.removeEventListener('loadedmetadata', applyDialoguePlaybackRate);
        }
        if (handleVideoEnded) vidEl.removeEventListener('ended', handleVideoEnded);
        if (handleMetadataDuration) {
          vidEl.removeEventListener('loadedmetadata', handleMetadataDuration);
          vidEl.removeEventListener('durationchange', handleMetadataDuration);
        }
        if (!vidEl.paused) vidEl.pause();
        vidEl.playbackRate = 1;
        vidEl.style.transform = '';
      }
      if (audioEl) {
        audioEl.onended = null;
        audioEl.pause();
      }
      stopShotSfx();
    };
  }, [
    isPlaying,
    previewMode,
    activeShotIdx,
    currentShot,
    currentTake,
    useNativeTrack,
    nativeBedActive,
    fullShotAudioRel,
    project.id,
    project.shots.length,
    project.editConfig.sfxEnabled,
    project.editConfig.sfxVolume,
    pipelineAudio,
  ]);

  // H3 原生预览中的后期覆盖层：整轨替换或按真实 ASR 时间点贴入 TTS/上传配音。
  useEffect(() => {
    const video = previewVideoRef.current;
    if (
      !video ||
      !isPlaying ||
      previewMode !== 'storyboard' ||
      !nativeBedActive ||
      !currentShot
    ) {
      return;
    }

    let cancelled = false;
    let activeOverrides = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const clips: HTMLAudioElement[] = [];

    const restoreBedIfIdle = () => {
      if (activeOverrides <= 0 && video) video.volume = 1;
    };

    const playOverride = (url: string) => {
      if (cancelled) return;
      activeOverrides += 1;
      video.volume = 0.16;
      const audio = new Audio(url);
      clips.push(audio);
      const done = () => {
        activeOverrides = Math.max(0, activeOverrides - 1);
        restoreBedIfIdle();
      };
      audio.onended = done;
      audio.onerror = done;
      void audio.play().catch(done);
    };

    const start = () => {
      if (cancelled) return;
      if (fullShotAudioRel) {
        video.volume = 1;
        playOverride(window.cineforge.toMediaUrl(project.id, fullShotAudioRel));
        return;
      }

      const leadInSec =
        currentTake?.audioSynced && typeof currentTake.audioLeadInSec === 'number'
          ? currentTake.audioLeadInSec
          : 0.14;
      const overrides = planNativeBedVoiceOverrides({
        lines: currentLines,
        routingContext: {
          audioMode: project.editConfig.audioMode,
          pipelineKind: project.pipeline?.kind,
          nativeTake: currentTake,
          nativeBedActive,
        },
        cueByLineId: nativeCueByLineId,
        leadInSec,
      });
      for (const item of overrides) {
        const delayMs = Math.max(0, Math.round(item.startSec * 1000));
        timers.push(
          setTimeout(() => {
            playOverride(window.cineforge.toMediaUrl(project.id, item.audioPath));
          }, delayMs),
        );
      }
    };

    if (!video.paused && video.readyState >= 2) start();
    else video.addEventListener('playing', start, { once: true });

    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
      clips.forEach((audio) => {
        audio.pause();
        audio.onended = null;
        audio.onerror = null;
      });
      video.volume = 1;
    };
  }, [
    isPlaying,
    previewMode,
    nativeBedActive,
    fullShotAudioRel,
    currentShot,
    currentLines,
    currentTake,
    nativeCueByLineId,
    project.id,
    project.editConfig.audioMode,
    project.pipeline?.kind,
  ]);

  // 手动切镜且处于暂停状态时，把音乐定位到当前预览段的配置入点；
  // 播放中跨镜不 seek，保证同一音乐段在剪辑点之间连续推进。
  useEffect(() => {
    const bgmEl = bgmAudioRef.current;
    if (
      !bgmEl ||
      episodeMusicPlan?.enabled ||
      previewMusicBed ||
      isPlaying ||
      bgmAuditioning ||
      bgmManualSeekShotRef.current === activeShotIdx
    ) {
      return;
    }
    bgmManualSeekShotRef.current = activeShotIdx;
    const { bgmPath, bgmEnabled, bgmSourceInSec, bgmStartShotId, bgmEndShotId } = project.editConfig;
    if (!bgmPath || bgmEnabled === false) return;

    const inRange = isShotInLegacyBgmRange(
      project.shots,
      activeShotIdx,
      bgmStartShotId,
      bgmEndShotId,
    );
    if (!inRange) return;

    const sourceInSec = Math.max(0, Number(bgmSourceInSec) || 0);
    if (Number.isFinite(bgmEl.duration) && bgmEl.duration > 0) {
      bgmEl.currentTime = Math.min(sourceInSec, Math.max(0, bgmEl.duration - 0.1));
    } else {
      const seekOnMetadata = () => {
        bgmEl.currentTime = Math.min(sourceInSec, Math.max(0, bgmEl.duration - 0.1));
      };
      bgmEl.addEventListener('loadedmetadata', seekOnMetadata, { once: true });
    }
  }, [
    activeShotIdx,
    isPlaying,
    bgmAuditioning,
    episodeMusicPlan?.enabled,
    previewMusicBed,
    project.shots,
    project.editConfig.bgmPath,
    project.editConfig.bgmEnabled,
    project.editConfig.bgmSourceInSec,
    project.editConfig.bgmStartShotId,
    project.editConfig.bgmEndShotId,
  ]);

  // Real-time BGM Preview + optional Speaking Auto-Ducking.
  // H3 原生声床也允许叠加后期音乐总线；默认不闪避，避免连续环境声误触发。
  useEffect(() => {
    const {
      bgmPath,
      useProceduralBgm,
      bgmEnabled,
      bgmVolume,
      bgmAutoDucking,
      bgmSourceInSec,
      bgmStartShotId,
      bgmEndShotId,
    } = project.editConfig;
    const musicEnabled = bgmEnabled !== false;
    const sourceInSec = Math.max(0, Number(bgmSourceInSec) || 0);
    const inBgmRange = isShotInLegacyBgmRange(
      project.shots,
      activeShotIdx,
      bgmStartShotId,
      bgmEndShotId,
    );
    if ((episodeMusicPlan?.enabled || previewMusicBed) && !bgmAuditioning) {
      if (bgmAudioRef.current && !bgmAudioRef.current.paused) bgmAudioRef.current.pause();
      procBgmRef.current?.stop();
      procBgmRef.current = null;
      return;
    }

    const nativeExternalMusicAllowed = useNativeTrack && Boolean(bgmPath);
    const shouldPlayBgm =
      musicEnabled &&
      (bgmAuditioning ||
        (isPlaying &&
          previewMode === 'storyboard' &&
          inBgmRange &&
          (!useNativeTrack || nativeExternalMusicAllowed)));
    const ducked = bgmAutoDucking === true && isVoiceSpeaking;
    const effectiveVol = Math.max(
      0.01,
      Math.min(1, (bgmVolume ?? 0.25) * (ducked ? 0.30 : 1.0)),
    );
    const bgmEl = bgmAudioRef.current;
    const pipelineBgm = pipelineAudio.bgm;
    const pipelineBgmUrl = pipelineBgm
      ? (pipelineBgm.url ?? window.cineforge.toLocalPipelineUrl(pipelineBgm.absPath))
      : undefined;

    if (!shouldPlayBgm) {
      if (bgmEl && !bgmEl.paused) bgmEl.pause();
      procBgmRef.current?.stop();
      procBgmRef.current = null;
      return;
    }

    const persistedBgmUrl = bgmPath
      ? window.cineforge.toMediaUrl(project.id, bgmPath)
      : undefined;
    const proceduralBgmUrl = useProceduralBgm ? pipelineBgmUrl : undefined;
    const fileBgmUrl = persistedBgmUrl ?? proceduralBgmUrl;

    if (fileBgmUrl) {
      procBgmRef.current?.stop();
      procBgmRef.current = null;
      if (bgmEl) {
        const urlChanged = bgmEl.dataset.cineforgeBgmUrl !== fileBgmUrl;
        if (urlChanged) {
          bgmEl.dataset.cineforgeBgmUrl = fileBgmUrl;
          bgmEl.src = fileBgmUrl;
          bgmEl.currentTime = sourceInSec;
        } else if (
          !bgmAuditioning &&
          inBgmRange &&
          bgmEl.currentTime < sourceInSec - 0.25
        ) {
          bgmEl.currentTime = sourceInSec;
        }
        bgmEl.volume = effectiveVol;
        if (bgmEl.paused) bgmEl.play().catch(() => {});
      }
      return;
    }

    if (bgmEl && !bgmEl.paused) bgmEl.pause();
    if (useProceduralBgm) {
      if (!procBgmRef.current) {
        procBgmRef.current = new ProceduralPreviewBgm();
      }
      procBgmRef.current.start(project.genre, bgmVolume ?? 0.25, ducked);
    } else {
      procBgmRef.current?.stop();
      procBgmRef.current = null;
    }
  }, [
    isPlaying,
    previewMode,
    bgmAuditioning,
    useNativeTrack,
    activeShotIdx,
    project.id,
    project.genre,
    project.shots,
    project.editConfig.bgmPath,
    project.editConfig.useProceduralBgm,
    project.editConfig.bgmEnabled,
    project.editConfig.bgmVolume,
    project.editConfig.bgmAutoDucking,
    project.editConfig.bgmSourceInSec,
    project.editConfig.bgmStartShotId,
    project.editConfig.bgmEndShotId,
    isVoiceSpeaking,
    pipelineAudio,
    episodeMusicPlan?.enabled,
    previewMusicBed,
  ]);

  useEffect(() => {
    const bgmEl = bgmAudioRef.current;
    return () => {
      procBgmRef.current?.stop();
      procBgmRef.current = null;
      sfxPoolRef.current.forEach((sfx) => sfx.pause());
      sfxPoolRef.current = [];
      if (bgmEl && !bgmEl.paused) bgmEl.pause();
      if (musicAuditionRef.current && !musicAuditionRef.current.paused) {
        musicAuditionRef.current.pause();
      }
    };
  }, []);

  const handleCycleTransition = async (shotId: string) => {
    const nextShots = project.shots.map((s) => {
      if (s.id !== shotId) return s;
      const current = normalizeTransition(s.transitionIn);
      const idx = TRANSITION_ORDER.indexOf(current);
      const next = TRANSITION_ORDER[(idx + 1) % TRANSITION_ORDER.length];
      return { ...s, transitionIn: next };
    });
    await onUpdateProject({ ...project, shots: nextShots });
  };

  const handleImportBgm = async () => {
    const abs = await window.cineforge.pickFile({
      title: '选择背景音乐 MP3 / WAV',
      filters: [{ name: '音频', extensions: ['mp3', 'wav', 'm4a', 'aac'] }],
    });
    if (!abs) return;
    const rel = await window.cineforge.importMediaAsset(project.id, 'audio', abs, 'bgm');
    await updateEditConfig({
      audioMode: 'post_mix',
      bgmPath: rel,
      bgmSource: 'imported',
      useProceduralBgm: false,
      bgmEnabled: true,
    });
  };

  const updateMusicPlan = async (patch: Partial<EpisodeMusicPlan>) => {
    const base = resolveMusicPlan(project.editConfig.musicPlan);
    await updateEditConfig({ musicPlan: { ...base, ...patch } });
  };

  const updateMusicSegment = (segmentId: string, patch: Partial<MusicCueSegment>) => {
    const base = resolveMusicPlan(project.editConfig.musicPlan);
    const shotIndex = (shotId?: string) =>
      Math.max(0, project.shots.findIndex((shot) => shot.id === shotId));

    let normalizedPatch = patch;
    if (patch.startShotId || patch.endShotId) {
      const current = base.segments?.find((segment) => segment.id === segmentId);
      let startShotId = patch.startShotId ?? current?.startShotId;
      let endShotId = patch.endShotId ?? current?.endShotId;
      if (startShotId && endShotId && shotIndex(startShotId) > shotIndex(endShotId)) {
        if (patch.startShotId) endShotId = startShotId;
        if (patch.endShotId) startShotId = endShotId;
      }
      normalizedPatch = { ...patch, startShotId, endShotId };
    }

    const segments = (base.segments ?? []).map((segment) =>
      segment.id === segmentId ? { ...segment, ...normalizedPatch } : segment,
    );
    void updateMusicPlan({ segments });
  };

  const addMusicSegment = () => {
    const base = resolveMusicPlan(project.editConfig.musicPlan);
    const enabledSegments = base.segments ?? [];
    const lastEndIndex = enabledSegments.reduce((maxIndex, segment) => {
      const endIndex = project.shots.findIndex((shot) => shot.id === segment.endShotId);
      return Math.max(maxIndex, endIndex);
    }, -1);
    const nextIndex = Math.min(
      project.shots.length - 1,
      Math.max(activeShotIdx, lastEndIndex + 1),
    );
    const shot = project.shots[Math.max(0, nextIndex)];
    if (!shot) return;

    const segment: MusicCueSegment = {
      id: `music-seg-${Date.now()}`,
      startShotId: shot.id,
      endShotId: shot.id,
      moodId: base.moodId,
      mode: base.mode,
      fixedTrackId: base.fixedTrackId,
      volume: base.volume,
      fadeInSec: base.fadeInSec,
      fadeOutSec: base.fadeOutSec,
      crossfadeSec: 2.5,
      sourceInSec: 0,
      transition: 'crossfade',
      enabled: true,
    };
    void updateMusicPlan({ segments: [...enabledSegments, segment] });
  };

  const removeMusicSegment = (segmentId: string) => {
    const base = resolveMusicPlan(project.editConfig.musicPlan);
    void updateMusicPlan({
      segments: (base.segments ?? []).filter((segment) => segment.id !== segmentId),
    });
  };

  const setShotMusicOverride = (shotId: string, value: 'auto' | 'external' | 'native') => {
    const base = resolveMusicPlan(project.editConfig.musicPlan);
    const shotPolicies = { ...(base.shotPolicies ?? {}) };
    if (value === 'auto') {
      delete shotPolicies[shotId];
    } else if (value === 'external') {
      shotPolicies[shotId] = { externalBed: true, manual: true };
    } else {
      shotPolicies[shotId] = { keepNativeMusic: true, manual: true };
    }
    void updateMusicPlan({ shotPolicies });
  };

  const getShotMusicOverride = (shot: ShotItem): 'auto' | 'external' | 'native' => {
    const policy = resolvedMusicPlan.shotPolicies?.[shot.id];
    if (policy?.manual && policy.externalBed === true) return 'external';
    if (policy?.manual && policy.keepNativeMusic === true) return 'native';
    return 'auto';
  };

  const tracksForMusicMood = (moodId: string) =>
    musicTracks.filter((track) => {
      if (track.moodGroups?.includes(moodId)) return true;
      return track.moods.some((mood) => canonicalizeMood(mood) === moodId);
    });

  const effectiveTrackMoodIds = (track: (typeof musicTracks)[number]) =>
    Array.from(
      new Set(
        [
          ...(track.moodGroups ?? []),
          ...track.moods.map((mood) => canonicalizeMood(mood)).filter(Boolean),
        ] as string[],
      ),
    );

  const musicTrackPreviewUrl = (track: (typeof musicTracks)[number]) =>
    track.absPath
      ? window.cineforge.toLocalPipelineUrl(track.absPath)
      : window.cineforge.toMediaUrl(project.id, track.relativePath ?? track.file);

  const toggleMusicAudition = (
    track: (typeof musicTracks)[number],
    sourceInSec = 0,
    volume = 0.8,
  ) => {
    let audio = musicAuditionRef.current;
    if (!audio) {
      audio = new Audio();
      musicAuditionRef.current = audio;
      audio.onended = () => setAuditionTrackId(null);
      audio.onerror = () => {
        setAuditionTrackId(null);
        setMusicLibraryError(`无法试听：${track.title}`);
      };
    }

    if (auditionTrackId === track.id && !audio.paused) {
      audio.pause();
      setAuditionTrackId(null);
      return;
    }

    audio.pause();
    audio.src = musicTrackPreviewUrl(track);
    audio.volume = Math.max(0.05, Math.min(1, volume));
    const seekToSource = () => {
      if (Number.isFinite(sourceInSec) && sourceInSec > 0) {
        audio.currentTime = Math.min(sourceInSec, Math.max(0, (audio?.duration || sourceInSec + 1) - 0.2));
      }
    };
    audio.onloadedmetadata = seekToSource;
    seekToSource();
    void audio.play().catch(() => {
      setAuditionTrackId(null);
      setMusicLibraryError(`浏览器未能播放：${track.title}`);
    });
    setAuditionTrackId(track.id);
  };

  const toggleTrackMood = async (
    track: (typeof musicTracks)[number],
    moodId: string,
  ) => {
    const current = effectiveTrackMoodIds(track);
    const next = current.includes(moodId)
      ? current.filter((id) => id !== moodId)
      : [...current, moodId];
    setMusicLibraryBusy(true);
    setMusicLibraryError(null);
    try {
      const result = await window.cineforge.updateMusicTrackGroups(
        project.id,
        track.libraryId,
        track.id,
        next,
      );
      setMusicLibraryScan(result);
    } catch (error) {
      setMusicLibraryError(error instanceof Error ? error.message : '保存氛围标签失败');
    } finally {
      setMusicLibraryBusy(false);
    }
  };

  const handleImportMusicFiles = async () => {
    const filePaths = await window.cineforge.pickFiles({
      title: '选择要导入音乐库的音频',
      filters: [{ name: '音频', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'] }],
    });
    if (filePaths.length === 0) return;
    setMusicLibraryBusy(true);
    setMusicLibraryError(null);
    try {
      const result = await window.cineforge.importMusicTracks(project.id, {
        filePaths,
        moodId: importMusicMood,
      });
      setMusicLibraryScan(result);
    } catch (error) {
      setMusicLibraryError(error instanceof Error ? error.message : '导入音乐失败');
    } finally {
      setMusicLibraryBusy(false);
    }
  };

  const handleRemoveMusicTrack = async (track: (typeof musicTracks)[number]) => {
    const isManagedAi =
      track.libraryId === 'ai-generated-atmosphere' ||
      track.generation?.provider === 'stable_audio_3';
    const confirmed = window.confirm(
      isManagedAi
        ? `删除 AI 曲目《${track.title}》？\n\n会同时删除音乐库中的生成文件；正在固定使用它的氛围段会恢复为按情绪自动选曲。`
        : `从音乐列表移除《${track.title}》？\n\n只会移除软件中的曲目索引，不会删除原始音频文件。`,
    );
    if (!confirmed) return;

    setMusicLibraryBusy(true);
    setMusicLibraryError(null);
    try {
      const result = await window.cineforge.removeMusicTrack(
        project.id,
        track.libraryId,
        track.id,
        { deleteFile: isManagedAi },
      );
      setMusicLibraryScan(result);

      const refs = new Set([track.id, track.globalId]);
      const base = resolveMusicPlan(project.editConfig.musicPlan);
      const clearFixedSelection = <T extends MusicSelectionRule>(rule: T): T =>
        rule.fixedTrackId && refs.has(rule.fixedTrackId)
          ? { ...rule, mode: 'random', fixedTrackId: undefined }
          : rule;

      const topRule = clearFixedSelection(base);
      let segmentsChanged = false;
      const segments = (base.segments ?? []).map((segment) => {
        const next = clearFixedSelection(segment);
        if (next !== segment) segmentsChanged = true;
        return next;
      });
      const topChanged = topRule !== base;

      if (topChanged || segmentsChanged) {
        await updateMusicPlan({ ...topRule, segments });
      }
    } catch (error) {
      setMusicLibraryError(error instanceof Error ? error.message : '删除音乐条目失败');
    } finally {
      setMusicLibraryBusy(false);
    }
  };

  const estimateSegmentMusicDuration = (startShotId?: string, endShotId?: string) => {
    const startIndex = Math.max(0, project.shots.findIndex((shot) => shot.id === startShotId));
    const endIndex = Math.max(
      startIndex,
      project.shots.findIndex((shot) => shot.id === endShotId),
    );
    const span = project.shots
      .slice(startIndex, endIndex + 1)
      .reduce((sum, shot) => sum + Number(shot.durationSec || 0), 0);
    return Math.min(60, Math.max(20, Math.ceil(span + 8)));
  };

  const handleGenerateSegmentMusic = async (segment: MusicCueSegment) => {
    setAiMusicBusySegment(segment.id);
    setMusicLibraryError(null);
    try {
      const result = await window.cineforge.generateMusicTrack({
        projectId: project.id,
        segmentId: segment.id,
        moodId: segment.moodId,
        durationSec: estimateSegmentMusicDuration(segment.startShotId, segment.endShotId),
        preserveExisting: true,
      });
      setMusicLibraryScan(result);
      updateMusicSegment(segment.id, {
        mode: 'fixed',
        fixedTrackId: result.trackId,
        sourceInSec: 0,
      });
    } catch (error) {
      setMusicLibraryError(error instanceof Error ? error.message : 'Stable Audio 配乐生成失败');
    } finally {
      setAiMusicBusySegment(null);
    }
  };

  const handleGenerateAllSegmentMusic = async () => {
    const segments = (resolvedMusicPlan.segments ?? []).filter((segment) => segment.enabled !== false);
    if (segments.length === 0 || aiMusicBatchProgress) return;

    // 同一种氛围只生成一首；若该氛围跨多个区间，用最长区间估算时长。
    const representativeByMood = new Map<string, MusicCueSegment>();
    for (const segment of segments) {
      const previous = representativeByMood.get(segment.moodId);
      if (
        !previous ||
        estimateSegmentMusicDuration(segment.startShotId, segment.endShotId) >
          estimateSegmentMusicDuration(previous.startShotId, previous.endShotId)
      ) {
        representativeByMood.set(segment.moodId, segment);
      }
    }
    const generationSegments = Array.from(representativeByMood.values()).filter((segment) => {
      const hasCurrentTrack = resolvedMusicPlan.segments?.some(
        (item) =>
          item.enabled !== false &&
          item.moodId === segment.moodId &&
          item.mode === 'fixed' &&
          Boolean(item.fixedTrackId),
      );
      return !hasCurrentTrack;
    });
    const trackByMood = new Map<string, string>();
    const failures: string[] = [];
    setMusicLibraryError(null);

    try {
      for (let index = 0; index < generationSegments.length; index += 1) {
        const segment = generationSegments[index];
        const moodLabel = MUSIC_MOOD_LABELS[segment.moodId as keyof typeof MUSIC_MOOD_LABELS] ?? segment.moodId;
        setAiMusicBatchProgress(`正在生成 ${index + 1}/${generationSegments.length} · ${moodLabel}`);
        setAiMusicBusySegment(segment.id);
        try {
          const result = await window.cineforge.generateMusicTrack({
            projectId: project.id,
            segmentId: segment.id,
            moodId: segment.moodId,
            durationSec: estimateSegmentMusicDuration(segment.startShotId, segment.endShotId),
            ifMissing: true,
          });
          setMusicLibraryScan(result);
          trackByMood.set(segment.moodId, result.trackId);
        } catch (error) {
          failures.push(
            `${moodLabel}：${error instanceof Error ? error.message : '生成失败'}`,
          );
        }
      }

      if (trackByMood.size > 0) {
        const base = resolveMusicPlan(project.editConfig.musicPlan);
        const nextSegments = (base.segments ?? []).map((segment) => {
          if (segment.mode === 'fixed' && segment.fixedTrackId) return segment;
          const trackId =
            segment.enabled === false ? undefined : trackByMood.get(segment.moodId);
          return trackId
            ? {
                ...segment,
                mode: 'fixed' as const,
                fixedTrackId: trackId,
                sourceInSec: 0,
              }
            : segment;
        });
        await updateMusicPlan({ segments: nextSegments });
      }

      if (failures.length > 0) {
        setMusicLibraryError(`部分氛围未生成成功：${failures.join('；')}`);
      }
    } finally {
      setAiMusicBusySegment(null);
      setAiMusicBatchProgress(null);
    }
  };

  const updateCurrentLines = async (
    updater: (lines: ShotDialogueLine[]) => ShotDialogueLine[],
  ) => {
    if (!currentShot) return;
    const nextShots = project.shots.map((shot) => {
      if (shot.id !== currentShot.id) return shot;
      return syncShotDialogueFields(shot, updater(getShotDialogueLines(shot)));
    });
    await onUpdateProject({ ...project, shots: nextShots });
  };

  const handleToggleLineAcrossCut = async (lineId: string, continues: boolean) => {
    if (!currentShot) return;
    const currentIndex = project.shots.findIndex((shot) => shot.id === currentShot.id);
    const nextShot = currentIndex >= 0 ? project.shots[currentIndex + 1] : undefined;
    const nextFirstLineId = nextShot ? getShotDialogueLines(nextShot)[0]?.id : undefined;
    const groupId = `cross-cut-${currentShot.id}-${lineId}`;

    const nextShots = project.shots.map((shot) => {
      if (shot.id === currentShot.id) {
        return syncShotDialogueFields(
          shot,
          getShotDialogueLines(shot).map((line) =>
            line.id === lineId
              ? {
                  ...line,
                  continuesAcrossCut: continues,
                  crossCutGroupId: continues ? groupId : undefined,
                }
              : line,
          ),
        );
      }

      if (nextShot && shot.id === nextShot.id && nextFirstLineId) {
        return syncShotDialogueFields(
          shot,
          getShotDialogueLines(shot).map((line) => {
            if (line.id !== nextFirstLineId) return line;
            if (continues) {
              return {
                ...line,
                carriedFromPreviousCut: true,
                crossCutGroupId: groupId,
              };
            }
            if (line.crossCutGroupId === groupId) {
              return {
                ...line,
                carriedFromPreviousCut: false,
                crossCutGroupId: undefined,
              };
            }
            return line;
          }),
        );
      }

      return shot;
    });

    await onUpdateProject({ ...project, shots: nextShots });
  };

  const probeImportedAudioDuration = (relPath: string): Promise<number | undefined> =>
    new Promise((resolveDuration) => {
      const audio = new Audio(window.cineforge.toMediaUrl(project.id, relPath));
      audio.preload = 'metadata';
      audio.onloadedmetadata = () =>
        resolveDuration(Number.isFinite(audio.duration) ? audio.duration : undefined);
      audio.onerror = () => resolveDuration(undefined);
    });

  const handleVoiceSourceChange = async (source: DialogueVoiceSource) => {
    if (!activeLine) return;
    await updateCurrentLines((lines) =>
      lines.map((line, idx) =>
        idx === safeLineIdx
          ? {
              ...line,
              voiceSource: source,
              ...(source === 'h3_native' ? {} : { audioPath: line.audioPath }),
            }
          : line,
      ),
    );
    if (source === 'tts' && !activeLine.audioPath) {
      setClipBusy('voice');
      try {
        await onSynthShotVoice(currentShot.id, activeLine.id);
      } finally {
        setClipBusy(null);
      }
    }
  };

  const handleUploadLineAudio = async () => {
    if (!activeLine) return;
    const abs = await window.cineforge.pickFile({
      title: '选择这句的配音音频',
      filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'aac', 'flac'] }],
    });
    if (!abs) return;
    setClipBusy('voice_upload');
    try {
      const rel = await window.cineforge.importMediaAsset(project.id, 'audio', abs, 'voice-override');
      const duration = await probeImportedAudioDuration(rel);
      await updateCurrentLines((lines) =>
        lines.map((line, idx) =>
          idx === safeLineIdx
            ? {
                ...line,
                voiceSource: 'upload',
                audioPath: rel,
                audioDurationSec: duration ?? line.audioDurationSec,
              }
            : line,
        ),
      );
    } finally {
      setClipBusy(null);
    }
  };

  const handleImportShotAudioBed = async () => {
    if (!currentShot || !currentTake) return;
    const abs = await window.cineforge.pickFile({
      title: '选择本镜完整混音（对白/音乐/音效已混合）',
      filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'aac', 'flac'] }],
    });
    if (!abs) return;
    const rel = await window.cineforge.importMediaAsset(project.id, 'audio', abs, 'shot-audio-bed');
    const nextShots = project.shots.map((shot) => {
      if (shot.id !== currentShot.id) return shot;
      return {
        ...shot,
        takes: shot.takes.map((take) =>
          take.id === currentTake.id
            ? { ...take, audioOverridePath: rel, audioOverrideLabel: abs.split(/[\\/]/).pop() }
            : take,
        ),
      };
    });
    await onUpdateProject({ ...project, shots: nextShots });
  };

  const handleClearShotAudioBed = async () => {
    if (!currentShot || !currentTake) return;
    const nextShots = project.shots.map((shot) => {
      if (shot.id !== currentShot.id) return shot;
      return {
        ...shot,
        takes: shot.takes.map((take) =>
          take.id === currentTake.id
            ? { ...take, audioOverridePath: undefined, audioOverrideLabel: undefined }
            : take,
        ),
      };
    });
    await onUpdateProject({ ...project, shots: nextShots });
  };

  const handleImportEpisodeMaster = async () => {
    const abs = await window.cineforge.pickFile({
      title: '选择整集混音母带（DAW 导出）',
      filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'aac', 'flac'] }],
    });
    if (!abs) return;
    const rel = await window.cineforge.importMediaAsset(project.id, 'audio', abs, 'episode-master');
    await updateEditConfig({
      masterAudioPath: rel,
      masterAudioLabel: abs.split(/[\\/]/).pop(),
      masterAudioEnabled: true,
    });
  };

  const handleToggleEpisodeMaster = async (enabled: boolean) => {
    await updateEditConfig({ masterAudioEnabled: enabled });
  };

  const handleClearEpisodeMaster = async () => {
    await updateEditConfig({
      masterAudioPath: undefined,
      masterAudioLabel: undefined,
      masterAudioEnabled: false,
    });
  };

  const handleResetAllNativeOverrides = async () => {
    const nextShots = project.shots.map((shot) => {
      const take = shot.takes.find((item) => item.id === shot.activeTakeId);
      if (
        !take ||
        getShotAudioOverride(take) ||
        !takeUsesNativeAudio(take, project.editConfig, project.pipeline?.kind)
      ) {
        return shot;
      }
      const lines = getShotDialogueLines(shot);
      const changed = lines.some(
        (line) =>
          Boolean(line.audioPath) &&
          resolveLineVoiceSource(line, {
            audioMode: project.editConfig.audioMode,
            pipelineKind: project.pipeline?.kind,
            nativeTake: take,
            nativeBedActive: true,
          }) !== 'h3_native',
      );
      if (!changed) return shot;
      const nextLines = lines.map((line) =>
        line.voiceSource === 'tts' || line.voiceSource === 'upload'
          ? { ...line, voiceSource: 'h3_native' as const }
          : line,
      );
      return syncShotDialogueFields(shot, nextLines);
    });
    await onUpdateProject({ ...project, shots: nextShots });
  };

  const handleImportH3VideoTake = async () => {
    if (!currentShot) return;
    const abs = await window.cineforge.pickFile({
      title: '选择已有 H3 原生声画视频',
      filters: [{ name: '视频', extensions: ['mp4', 'mov', 'webm', 'mkv'] }],
    });
    if (!abs) return;

    setClipBusy('h3_import');
    try {
      const rel = await window.cineforge.importMediaAsset(
        project.id,
        'h3-media',
        abs,
        `${currentShot.id}-h3-native`,
      );
      const takeId = `take_h3_import_${Date.now().toString(36)}`;
      const fileName = abs.split(/[\\/]/).pop() ?? rel;
      const nextShots = project.shots.map((shot) => {
        if (shot.id !== currentShot.id) return shot;
        const updatedShot = {
          ...shot,
          status: 'ready' as const,
          takes: [
            ...shot.takes,
            {
              id: takeId,
              createdAt: new Date().toISOString(),
              kind: 'video' as const,
              mediaPath: rel,
              seed: 0,
              engineUsed: 'local_h3_native_import',
              promptSnapshot: `导入 H3 原生声画文件：${fileName}`,
              nativeAudio: true,
              usage: 'imported' as const,
            },
          ],
          activeTakeId: takeId,
        };
        return audioMode === 'h3_native' ? resetPreNativeTtsLines(updatedShot) : updatedShot;
      });
      const nextProject = { ...project, shots: nextShots };
      await onUpdateProject(nextProject);

      if (currentLines.some((line) => Boolean(line.text.trim()))) {
        try {
          const aligned = await window.cineforge.alignShotDialogue(project.id, currentShot.id);
          await onUpdateProject(aligned.project);
        } catch {
          window.alert('H3 视频已导入。自动字幕对齐未成功，可稍后点击“对齐字幕”重试。');
        }
      }
    } finally {
      setClipBusy(null);
    }
  };

  const handleAlignDialogue = async () => {
    if (!currentShot || !currentTake) return;
    setClipBusy('align');
    try {
      await onUpdateProject(project);
      const result = await window.cineforge.alignShotDialogue(project.id, currentShot.id);
      await onUpdateProject(result.project);
    } finally {
      setClipBusy(null);
    }
  };

  const subtitleAlignmentStats = useMemo(() => {
    let total = 0;
    let aligned = 0;
    for (const shot of project.shots) {
      const take = shot.takes.find((item) => item.id === shot.activeTakeId);
      const hasDialogue = getShotDialogueLines(shot).some((line) => line.text.trim());
      if (!take?.nativeAudio || !take.mediaPath || !hasDialogue) continue;
      total += 1;
      if (take.dialogueAlignment?.cues?.length) aligned += 1;
    }
    return { total, aligned, missing: Math.max(0, total - aligned) };
  }, [project.shots]);

  const handleAlignEpisodeDialogues = async (force = false) => {
    setClipBusy('align_episode');
    try {
      const result = await window.cineforge.alignEpisodeDialogues(project.id, { force });
      await onUpdateProject(result.project);
      if (result.warnings.length > 0) {
        window.alert(
          `字幕对齐完成：已对齐 ${result.aligned} 镜，跳过 ${result.skipped} 镜，失败 ${result.failed} 镜。\n${result.warnings.slice(0, 5).join('\n')}`,
        );
      }
    } finally {
      setClipBusy(null);
    }
  };

  const handleRender = async () => {
    setBusyRender(true);
    setIsPlaying(false);
    try {
      await onRenderFinal(exportQuality);
      setPreviewMode('rendered');
    } finally {
      setBusyRender(false);
    }
  };

  return (
    <div className="edit-layout">
      <audio ref={shotAudioRef} hidden />
      <audio ref={bgmAudioRef} loop={!project.editConfig.bgmEndShotId} hidden />
      <audio ref={episodeBedAudioRef} hidden preload="auto" />

      <div className="edit-top">
        {/* Cinema Preview Monitor */}
        <div className="monitor-stage">
          <div
            style={{
              width: '100%',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 8,
            }}
          >
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span className="pill-badge pill-amber mono" style={{ fontSize: 10.5 }}>
                S{activeSeason.seasonNumber}·E{activeEpisode.episodeNumber} {activeEpisode.title}
              </span>
              <button
                type="button"
                className={`choice-chip ${previewMode === 'storyboard' ? 'active' : ''}`}
                style={{ padding: '4px 10px' }}
                onClick={() => setPreviewMode('storyboard')}
              >
                分镜实时预演
              </button>
              <button
                type="button"
                disabled={!project.lastExportPath}
                className={`choice-chip ${previewMode === 'rendered' ? 'active' : ''}`}
                style={{ padding: '4px 10px' }}
                onClick={() => setPreviewMode('rendered')}
              >
                导出成片回放
              </button>
              {currentShot && currentShotKeyframeGallery.length > 0 && (
                <button
                  type="button"
                  className="choice-chip"
                  style={{ padding: '4px 10px' }}
                  title="在不切换或中断视频的情况下，浏览当前镜头的全部关键帧（首帧 / 子机位帧 / 尾帧 / 历史首帧）"
                  onClick={() => {
                    const gallery = currentShotKeyframeGallery.map((item) => ({
                      src: window.cineforge.toMediaUrl(project.id, item.mediaPath),
                      title: `镜 #${currentShot.index} · ${item.label}`,
                      filePath: item.mediaPath,
                      projectId: project.id,
                    }));
                    setImagePreview({ ...gallery[0], gallery, initialIndex: 0 });
                  }}
                >
                  <ImageIcon size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
                  看关键帧{currentShotKeyframeGallery.length > 1 ? ` (${currentShotKeyframeGallery.length})` : ''}
                </button>
              )}
            </div>

            <div style={{ display: 'flex', gap: 6 }}>
              {project.aspectRatio === '9:16' && (
                <button
                  type="button"
                  className={`choice-chip ${showSafeZone ? 'active' : ''}`}
                  style={{ padding: '4px 10px' }}
                  onClick={() => setShowSafeZone((v) => !v)}
                >
                  <ShieldCheck size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
                  抖音安全区遮罩
                </button>
              )}
              {project.aspectRatio === '16:9' && (
                <button
                  type="button"
                  className={`choice-chip ${project.editConfig.letterbox239 ? 'active' : ''}`}
                  style={{ padding: '4px 10px' }}
                  onClick={() =>
                    updateEditConfig({ letterbox239: !project.editConfig.letterbox239 })
                  }
                >
                  <Monitor size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
                  2.39:1 宽银幕
                </button>
              )}
            </div>
          </div>

          <div
            className={`monitor-frame ${project.aspectRatio === '9:16' ? 'vertical' : 'horizontal'}`}
          >
            {previewMode === 'rendered' && project.lastExportPath ? (
              <video
                ref={renderedVideoRef}
                src={window.cineforge.toMediaUrl(project.id, project.lastExportPath)}
                controls
                playsInline
              />
            ) : currentShot ? (
              <>
                {currentTake ? (
                  currentTake.kind === 'video' ? (
                    <video
                      key={`${currentShot.id}_${currentTake.id}`}
                      ref={previewVideoRef}
                      src={window.cineforge.toMediaUrl(project.id, currentTake.mediaPath)}
                      loop={false}
                      muted={!useNativeTrack}
                      playsInline
                      preload="auto"
                    />
                  ) : (
                    <img
                      src={window.cineforge.toMediaUrl(project.id, currentTake.mediaPath)}
                      alt={currentShot.title}
                    />
                  )
                ) : (
                  <div style={{ textAlign: 'center', padding: 20, color: 'var(--text-secondary)' }}>
                    <Sparkles size={28} color="#e5a93c" style={{ marginBottom: 8 }} />
                    <div style={{ fontWeight: 700 }}>{currentShot.title}</div>
                    <div style={{ fontSize: 11.5, marginTop: 6 }}>{currentShot.visualDescriptionZh}</div>
                  </div>
                )}

                {project.aspectRatio === '16:9' && project.editConfig.letterbox239 && (
                  <>
                    <div className="letterbox-bar-top" />
                    <div className="letterbox-bar-bottom" />
                  </>
                )}

                {project.editConfig.subtitleStyle !== 'none' &&
                  currentTake?.kind === 'video' &&
                  previewSubtitleCues.length > 0 && (
                    <TimedVideoSubtitle
                      videoRef={previewVideoRef}
                      cues={previewSubtitleCues}
                      vertical={project.aspectRatio === '9:16'}
                    />
                  )}

                {project.editConfig.subtitleStyle !== 'none' &&
                  currentTake?.kind !== 'video' &&
                  (activeLine?.text || currentShot.dialogue?.text) && (
                    <div
                      className="live-subtitle-preview"
                      style={{
                        bottom: project.aspectRatio === '9:16' ? '24%' : '10%',
                        fontSize: project.aspectRatio === '9:16' ? 14 : 16,
                      }}
                    >
                      {activeLine?.text || currentShot.dialogue?.text}
                    </div>
                  )}

                {project.aspectRatio === '9:16' && showSafeZone && (
                  <div className="safezone-overlay">
                    <div className="safezone-bottom">平台底部文案/按钮遮挡区（字幕已自动避让）</div>
                    <div className="safezone-right" />
                  </div>
                )}
              </>
            ) : (
              <div style={{ textAlign: 'center', padding: 24, color: 'var(--text-secondary)' }}>
                <Sparkles size={24} color="#e5a93c" style={{ marginBottom: 8 }} />
                <div style={{ fontWeight: 700, marginBottom: 4 }}>
                  S{activeSeason.seasonNumber}·E{activeEpisode.episodeNumber}《{activeEpisode.title}》暂无可剪辑分镜
                </div>
                <div style={{ fontSize: 12 }}>
                  请先在第 1 站「灵感立项」生成本集剧本，或第 3 站「导演分镜」添加镜头
                </div>
              </div>
            )}
          </div>

          {previewMode === 'storyboard' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-sm btn-amber"
                disabled={project.shots.length === 0}
                onClick={() => setIsPlaying((p) => !p)}
              >
                {isPlaying ? <Pause size={12} /> : <Play size={12} />}
                {isPlaying ? '暂停预演' : '同步音画预演'}
              </button>
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                镜 {project.shots.length > 0 ? activeShotIdx + 1 : 0}/{project.shots.length} · 全片约 {totalSec.toFixed(1)}s
              </span>
            </div>
          )}
        </div>

        {/* Right Grade, Subtitles, Audio & Export Deck */}
        <div
          className="edit-inspector edit-side-panel"
          style={{
            borderLeft: '1px solid var(--border-subtle)',
            padding: 14,
            gap: 12,
          }}
        >
          <div>
            <label className="field-label">电影调色预设（一键统一片色调）</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
              {(Object.keys(COLOR_GRADE_PRESETS) as ColorGradePreset[]).map((key) => {
                const g = COLOR_GRADE_PRESETS[key];
                return (
                  <button
                    key={key}
                    type="button"
                    className={`choice-chip ${project.editConfig.colorGrade === key ? 'active' : ''}`}
                    onClick={() => updateEditConfig({ colorGrade: key })}
                    style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-start' }}
                  >
                    <span
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: '50%',
                        background: g.swatch,
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ fontSize: 11 }}>{g.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="field-label">商业字幕样式</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {(Object.keys(SUBTITLE_STYLE_PRESETS) as SubtitleStyle[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  title={SUBTITLE_STYLE_PRESETS[st].tip}
                  className={`choice-chip ${project.editConfig.subtitleStyle === st ? 'active' : ''}`}
                  onClick={() => updateEditConfig({ subtitleStyle: st })}
                >
                  {SUBTITLE_STYLE_PRESETS[st].label}
                </button>
              ))}
            </div>
            {subtitleAlignmentStats.total > 0 && (
              <div
                style={{
                  marginTop: 8,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '7px 9px',
                  borderRadius: 8,
                  border:
                    subtitleAlignmentStats.missing > 0
                      ? '1px solid rgba(245,158,11,0.38)'
                      : '1px solid rgba(52,211,153,0.28)',
                  background:
                    subtitleAlignmentStats.missing > 0
                      ? 'rgba(245,158,11,0.1)'
                      : 'rgba(16,185,129,0.08)',
                  fontSize: 11,
                  color: subtitleAlignmentStats.missing > 0 ? '#fde68a' : '#a7f3d0',
                }}
              >
                <span>
                  字幕时机对齐：{subtitleAlignmentStats.aligned} / {subtitleAlignmentStats.total} 镜
                </span>
                <button
                  type="button"
                  className={subtitleAlignmentStats.missing > 0 ? 'btn btn-sm btn-amber' : 'btn btn-sm btn-ghost'}
                  disabled={Boolean(clipBusy)}
                  onClick={() =>
                    void handleAlignEpisodeDialogues(subtitleAlignmentStats.missing === 0)
                  }
                >
                  <Wand2 size={11} />
                  {clipBusy === 'align_episode'
                    ? '对齐中…'
                    : subtitleAlignmentStats.missing > 0
                      ? '对齐本集字幕'
                      : '重新对齐字幕'}
                </button>
              </div>
            )}
          </div>

          <div className="card-inner audio-deck">
            <div className="audio-auto-card">
              <div className="audio-auto-head">
                <ShieldCheck size={14} />
                <strong>自动声音衔接</strong>
                <span>{continuitySummary}</span>
              </div>
              <p>
                导出时自动统一各镜响度、消除切点爆音，并在对白附近使用短淡化避免吞字。不同 H3
                片段若生成了不同旋律，切点处理不能替代统一配乐；强连续需声音参考重生成或整集母带。
              </p>
              <div className="audio-stat-row">
                <span className="is-ok">H3 原生 {audioStats.native}</span>
                {audioStats.external > 0 && <span>外部/旧声轨 {audioStats.external}</span>}
                {audioStats.missingVideo > 0 && (
                  <span className="is-warn">待生成 {audioStats.missingVideo}</span>
                )}
              </div>
              {episodeMasterActive && (
                <div className="audio-master-on">
                  最终导出使用整集母带：
                  {project.editConfig.masterAudioLabel ?? project.editConfig.masterAudioPath}
                </div>
              )}
            </div>

            <div
              className="card-inner"
              style={{ display: 'grid', gap: 9, padding: 12, minWidth: 0 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Music size={15} />
                <strong style={{ fontSize: 13 }}>多段氛围配乐</strong>
                <label
                  style={{
                    marginLeft: 'auto',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11.5,
                    color: 'var(--text-secondary)',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={resolvedMusicPlan.enabled}
                    onChange={(e) => void updateMusicPlan({ enabled: e.target.checked })}
                  />
                  启用
                </label>
              </div>

              <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                按连续镜头区间配置情绪；同曲相邻段自动合并，不同氛围按交叉淡化转换。保留镜头内置音乐的片段会自然断开音乐床。
              </div>

              <div className="audio-stat-row">
                <span className="is-ok">可铺床 {musicPolicyStats.external}</span>
                <span>保留原生 {musicPolicyStats.native}</span>
                {musicPolicyStats.pending > 0 && (
                  <span className="is-warn">待新母带确认 {musicPolicyStats.pending}</span>
                )}
              </div>

              {resolvedMusicPlan.enabled && (resolvedMusicPlan.segments?.length ?? 0) > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={Boolean(aiMusicBatchProgress) || Boolean(aiMusicBusySegment && !aiMusicBatchProgress)}
                    onClick={() => void handleGenerateAllSegmentMusic()}
                    title="按当前氛围段顺序串行生成本地 Stable Audio 配乐；成功的段落会自动切换为固定曲目"
                    style={{ height: 28, padding: '0 10px', fontSize: 11, gap: 5, flex: '0 0 auto' }}
                  >
                    <Sparkles size={13} />
                    {aiMusicBatchProgress ? aiMusicBatchProgress : '一键生成全部氛围配乐'}
                  </button>
                  {aiMusicBatchProgress && (
                    <span style={{ fontSize: 10.5, color: 'var(--text-secondary)', minWidth: 0 }}>
                      本地模型串行生成，期间可继续查看工程，但不要关闭应用。
                    </span>
                  )}
                </div>
              )}

              {musicLibraryError && (
                <div style={{ fontSize: 10.5, color: '#ff9c9c', lineHeight: 1.45 }}>
                  {musicLibraryError}
                </div>
              )}

              {resolvedMusicPlan.enabled && (
                <>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, .85fr)',
                      gap: 7,
                    }}
                  >
                    <label style={{ display: 'grid', gap: 4, minWidth: 0 }}>
                      <span className="field-label" style={{ margin: 0 }}>
                        新段落默认选曲
                      </span>
                      <select
                        className="input"
                        value={resolvedMusicPlan.mode}
                        onChange={(e) =>
                          void updateMusicPlan({
                            mode: e.target.value as MusicSelectionMode,
                          })
                        }
                      >
                        {(Object.keys(MUSIC_SELECTION_LABELS) as MusicSelectionMode[]).map(
                          (mode) => (
                            <option key={mode} value={mode}>
                              {MUSIC_SELECTION_LABELS[mode]}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                    <label style={{ display: 'grid', gap: 4, minWidth: 0 }}>
                      <span className="field-label" style={{ margin: 0 }}>
                        总线音量 {Math.round((resolvedMusicPlan.volume ?? 0.8) * 100)}%
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={resolvedMusicPlan.volume ?? 0.8}
                        onChange={(e) =>
                          void updateMusicPlan({ volume: Number(e.target.value) })
                        }
                      />
                    </label>
                  </div>

                  <div style={{ display: 'grid', gap: 8 }}>
                    {(resolvedMusicPlan.segments ?? []).length === 0 && (
                      <div
                        style={{
                          border: '1px dashed var(--border-subtle)',
                          borderRadius: 8,
                          padding: '9px 10px',
                          fontSize: 11,
                          color: 'var(--text-secondary)',
                        }}
                      >
                        还没有氛围段。添加后可指定从哪一镜到哪一镜使用同一种情绪。
                      </div>
                    )}

                    {(resolvedMusicPlan.segments ?? []).map((segment, segmentIndex) => {
                      const moodTracks = tracksForMusicMood(segment.moodId);
                      const selectedTrackId = segment.fixedTrackId ?? '';
                      const trackMatchesSelection = (track: { id: string; globalId: string }) =>
                        track.globalId === selectedTrackId || track.id === selectedTrackId;
                      const selectedTrackMissing =
                        segment.mode === 'fixed' &&
                        Boolean(selectedTrackId) &&
                        !moodTracks.some(trackMatchesSelection);
                      const fallbackTrack = selectedTrackMissing
                        ? musicTracks.find(trackMatchesSelection)
                        : undefined;
                      const selectedAuditionTrack =
                        fallbackTrack ??
                        moodTracks.find(trackMatchesSelection) ??
                        musicTracks.find(trackMatchesSelection);
                      const segmentHasAiTrack =
                        selectedAuditionTrack?.generation?.provider === 'stable_audio_3';

                      return (
                        <div
                          key={segment.id}
                          style={{
                            border: '1px solid var(--border-subtle)',
                            borderRadius: 9,
                            padding: 8,
                            display: 'grid',
                            gap: 7,
                            minWidth: 0,
                            opacity: segment.enabled === false ? 0.58 : 1,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                            <strong style={{ fontSize: 11.5 }}>
                              氛围段 {segmentIndex + 1}
                            </strong>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              title={
                                segmentHasAiTrack
                                  ? '生成新的 AI 版本并切换到新版本；旧曲目和音频文件会保留，可在音乐库切回'
                                  : '按当前情绪和镜头描述生成一段 Stable Audio 配乐；已有配乐不会被批量生成覆盖'
                              }
                              disabled={aiMusicBusySegment === segment.id}
                              onClick={() => void handleGenerateSegmentMusic(segment)}
                              style={{ marginLeft: 'auto', height: 26, padding: '0 8px', fontSize: 10.5, gap: 4 }}
                            >
                              <Sparkles size={12} />
                              {aiMusicBusySegment === segment.id
                                ? '生成中'
                                : segmentHasAiTrack
                                  ? '生成新版'
                                  : 'AI配乐'}
                            </button>
                            <label
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontSize: 10.5,
                                color: 'var(--text-secondary)',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={segment.enabled !== false}
                                onChange={(e) =>
                                  updateMusicSegment(segment.id, {
                                    enabled: e.target.checked,
                                  })
                                }
                              />
                              启用
                            </label>
                            <button
                              type="button"
                              className="icon-btn"
                              title="删除该氛围段"
                              onClick={() => removeMusicSegment(segment.id)}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>

                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)',
                              gap: 6,
                            }}
                          >
                            <label style={{ display: 'grid', gap: 3, minWidth: 0 }}>
                              <span className="field-label" style={{ margin: 0 }}>
                                起始镜
                              </span>
                              <select
                                className="input"
                                value={segment.startShotId ?? ''}
                                onChange={(e) =>
                                  updateMusicSegment(segment.id, {
                                    startShotId: e.target.value,
                                  })
                                }
                              >
                                {project.shots.map((shot) => (
                                  <option key={shot.id} value={shot.id}>
                                    {shot.id}
                                    {shot.title ? ` · ${shot.title}` : ''}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label style={{ display: 'grid', gap: 3, minWidth: 0 }}>
                              <span className="field-label" style={{ margin: 0 }}>
                                结束镜
                              </span>
                              <select
                                className="input"
                                value={segment.endShotId ?? ''}
                                onChange={(e) =>
                                  updateMusicSegment(segment.id, {
                                    endShotId: e.target.value,
                                  })
                                }
                              >
                                {project.shots.map((shot) => (
                                  <option key={shot.id} value={shot.id}>
                                    {shot.id}
                                    {shot.title ? ` · ${shot.title}` : ''}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>

                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)',
                              gap: 6,
                            }}
                          >
                            <label style={{ display: 'grid', gap: 3, minWidth: 0 }}>
                              <span className="field-label" style={{ margin: 0 }}>
                                情绪氛围
                              </span>
                              <select
                                className="input"
                                value={segment.moodId}
                                onChange={(e) =>
                                  updateMusicSegment(segment.id, { moodId: e.target.value })
                                }
                              >
                                {musicMoodOptions.map((mood) => (
                                  <option key={mood.id} value={mood.id}>
                                    {mood.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label style={{ display: 'grid', gap: 3, minWidth: 0 }}>
                              <span className="field-label" style={{ margin: 0 }}>
                                选曲方式
                              </span>
                              <select
                                className="input"
                                value={segment.mode}
                                onChange={(e) =>
                                  updateMusicSegment(segment.id, {
                                    mode: e.target.value as MusicSelectionMode,
                                  })
                                }
                              >
                                {(Object.keys(MUSIC_SELECTION_LABELS) as MusicSelectionMode[]).map(
                                  (mode) => (
                                    <option key={mode} value={mode}>
                                      {MUSIC_SELECTION_LABELS[mode]}
                                    </option>
                                  ),
                                )}
                              </select>
                            </label>
                          </div>

                          {segment.mode === 'fixed' && (
                            <div
                              style={{
                                display: 'grid',
                                gridTemplateColumns: 'minmax(0,1fr) 34px',
                                gap: 6,
                                alignItems: 'end',
                              }}
                            >
                              <label style={{ display: 'grid', gap: 3, minWidth: 0 }}>
                                <span className="field-label" style={{ margin: 0 }}>
                                  固定曲目
                                </span>
                                <select
                                  className="input"
                                  value={selectedTrackId}
                                  onChange={(e) =>
                                    updateMusicSegment(segment.id, {
                                      fixedTrackId: e.target.value,
                                    })
                                  }
                                >
                                  {fallbackTrack && (
                                    <option value={fallbackTrack.id}>
                                      {fallbackTrack.title}（当前选择）
                                    </option>
                                  )}
                                  {moodTracks.length === 0 && !fallbackTrack && (
                                    <option value="">该情绪暂无曲目，可在下方导入/标记</option>
                                  )}
                                  {moodTracks.map((track) => (
                                    <option key={track.globalId} value={track.id}>
                                      {track.title}
                                      {track.artist ? ` · ${track.artist}` : ''}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                title={
                                  auditionTrackId === selectedAuditionTrack?.id
                                    ? '停止试听'
                                    : `从入点 ${Number(segment.sourceInSec ?? 0)}s 试听`
                                }
                                disabled={!selectedAuditionTrack}
                                onClick={() =>
                                  selectedAuditionTrack &&
                                  toggleMusicAudition(
                                    selectedAuditionTrack,
                                    Number(segment.sourceInSec ?? 0),
                                    Number(segment.volume ?? resolvedMusicPlan.volume ?? 0.8),
                                  )
                                }
                                style={{ height: 32, padding: 0, justifyContent: 'center' }}
                              >
                                {auditionTrackId === selectedAuditionTrack?.id ? (
                                  <Pause size={13} />
                                ) : (
                                  <Play size={13} />
                                )}
                              </button>
                            </div>
                          )}

                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'repeat(3, minmax(0,1fr))',
                              gap: 6,
                            }}
                          >
                            <label style={{ display: 'grid', gap: 3, minWidth: 0 }}>
                              <span className="field-label" style={{ margin: 0 }}>
                                入点(s)
                              </span>
                              <input
                                className="input"
                                type="number"
                                min={0}
                                step={0.1}
                                value={Number(segment.sourceInSec ?? 0)}
                                onChange={(e) =>
                                  updateMusicSegment(segment.id, {
                                    sourceInSec: Math.max(0, Number(e.target.value) || 0),
                                  })
                                }
                              />
                            </label>
                            <label style={{ display: 'grid', gap: 3, minWidth: 0 }}>
                              <span className="field-label" style={{ margin: 0 }}>
                                交叉(s)
                              </span>
                              <input
                                className="input"
                                type="number"
                                min={0}
                                max={8}
                                step={0.1}
                                value={Number(segment.crossfadeSec ?? 2.5)}
                                onChange={(e) =>
                                  updateMusicSegment(segment.id, {
                                    crossfadeSec: Math.max(0, Number(e.target.value) || 0),
                                  })
                                }
                              />
                            </label>
                            <label style={{ display: 'grid', gap: 3, minWidth: 0 }}>
                              <span className="field-label" style={{ margin: 0 }}>
                                音量%
                              </span>
                              <input
                                className="input"
                                type="number"
                                min={0}
                                max={100}
                                step={1}
                                value={Math.round(
                                  (segment.volume ?? resolvedMusicPlan.volume ?? 0.8) * 100,
                                )}
                                onChange={(e) =>
                                  updateMusicSegment(segment.id, {
                                    volume: Math.min(
                                      1,
                                      Math.max(0, (Number(e.target.value) || 0) / 100),
                                    ),
                                  })
                                }
                              />
                            </label>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={addMusicSegment}
                    disabled={project.shots.length === 0}
                    style={{ justifyContent: 'center' }}
                  >
                    <Plus size={13} />
                    添加跨镜氛围段
                  </button>

                  <details>
                    <summary
                      style={{
                        cursor: 'pointer',
                        fontSize: 11,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      曲目库与氛围标签（{musicTracks.length}）
                    </summary>
                    <div style={{ marginTop: 7, display: 'grid', gap: 7 }}>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'minmax(0,1fr) auto',
                          gap: 6,
                        }}
                      >
                        <select
                          className="input"
                          value={importMusicMood}
                          onChange={(e) => setImportMusicMood(e.target.value)}
                          title="导入音频的默认氛围"
                        >
                          {Object.entries(MUSIC_MOOD_LABELS).map(([id, label]) => (
                            <option key={id} value={id}>
                              {label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={musicLibraryBusy}
                          onClick={() => void handleImportMusicFiles()}
                          style={{ whiteSpace: 'nowrap' }}
                        >
                          <Upload size={12} />
                          导入音频
                        </button>
                      </div>

                      {stableAudioStatus && (
                        <div
                          title={`${stableAudioStatus.rootPath}\n${stableAudioStatus.modelsDir}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            justifyContent: 'space-between',
                            border: '1px solid var(--border-subtle)',
                            borderRadius: 8,
                            padding: '6px 8px',
                            background: 'var(--surface-raised)',
                          }}
                        >
                          <span
                            style={{
                              flex: '1 1 auto',
                              minWidth: 0,
                              fontSize: 10.5,
                              lineHeight: 1.45,
                              overflowWrap: 'anywhere',
                              color:
                                stableAudioStatus.reachable &&
                                stableAudioStatus.nodeReady &&
                                stableAudioStatus.missingModels.length === 0
                                  ? '#8ee6b4'
                                  : 'var(--text-secondary)',
                            }}
                          >
                            {stableAudioStatus.reachable &&
                            stableAudioStatus.nodeReady &&
                            stableAudioStatus.missingModels.length === 0
                              ? `Stable Audio 就绪${stableAudioStatus.version ? ` · ${stableAudioStatus.version}` : ''}`
                              : stableAudioStatus.missingModels.length > 0
                                ? `模型未就绪：${stableAudioStatus.missingModels.join('、')}`
                                : stableAudioStatus.error || 'Stable Audio 未启动'}
                          </span>
                          {!(
                            stableAudioStatus.reachable &&
                            stableAudioStatus.nodeReady &&
                            stableAudioStatus.missingModels.length === 0
                          ) && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={stableAudioBusy}
                              onClick={() => void handleStartStableAudioRuntime()}
                              style={{ flex: '0 0 auto', height: 24, padding: '0 8px', fontSize: 10.5 }}
                            >
                              {stableAudioBusy ? '启动中' : '启动/检测'}
                            </button>
                          )}
                        </div>
                      )}

                      {musicLibraryError && (
                        <div style={{ fontSize: 10.5, color: '#ff9c9c', lineHeight: 1.45 }}>
                          {musicLibraryError}
                        </div>
                      )}

                      {musicTracks.length === 0 && (
                        <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                          尚未扫描到音乐库；可导入本地 MP3/WAV/M4A，或放入工程
                          h3-media/music-library 后重启扫描。
                        </div>
                      )}

                      <div
                        style={{
                          display: 'grid',
                          gap: 6,
                          maxHeight: 260,
                          overflowY: 'auto',
                          overflowX: 'hidden',
                          scrollbarGutter: 'stable',
                        }}
                      >
                        {musicTracks.map((track) => {
                          const activeMoods = effectiveTrackMoodIds(track);
                          return (
                            <div
                              key={track.globalId}
                              style={{
                                border: '1px solid var(--border-subtle)',
                                borderRadius: 8,
                                padding: 7,
                                display: 'grid',
                                gap: 6,
                                minWidth: 0,
                              }}
                            >
                              <div
                                style={{
                                  display: 'grid',
                                  gridTemplateColumns: '28px minmax(0, 1fr) 28px',
                                  gap: 6,
                                  alignItems: 'center',
                                }}
                              >
                                <button
                                  type="button"
                                  className="icon-btn"
                                  style={{ flex: '0 0 auto' }}
                                  title={auditionTrackId === track.id ? '停止试听' : '从头试听'}
                                  onClick={() => toggleMusicAudition(track, 0, 0.8)}
                                >
                                  {auditionTrackId === track.id ? (
                                    <Pause size={12} />
                                  ) : (
                                    <Play size={12} />
                                  )}
                                </button>
                                <div style={{ minWidth: 0, display: 'grid', gap: 1 }}>
                                  <div
                                    style={{
                                      minWidth: 0,
                                      fontSize: 11,
                                      lineHeight: 1.35,
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                    }}
                                    title={track.title}
                                  >
                                    {track.title}
                                  </div>
                                  {track.artist && (
                                    <div
                                      style={{
                                        minWidth: 0,
                                        fontSize: 9.5,
                                        lineHeight: 1.3,
                                        color: 'var(--text-secondary)',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                      }}
                                      title={track.artist}
                                    >
                                      {track.artist}
                                    </div>
                                  )}
                                </div>
                                {(track.libraryId === 'user-imported-atmosphere' ||
                                  track.libraryId === 'ai-generated-atmosphere') && (
                                  <button
                                    type="button"
                                    className="icon-btn"
                                    style={{ flex: '0 0 auto' }}
                                    disabled={musicLibraryBusy}
                                    title={
                                      track.libraryId === 'ai-generated-atmosphere'
                                        ? '删除这首 AI 音乐及其生成文件'
                                        : '从列表移除；保留已导入的音频文件'
                                    }
                                    onClick={() => void handleRemoveMusicTrack(track)}
                                  >
                                    <Trash2 size={12} />
                                  </button>
                                )}
                              </div>
                              <div
                                style={{
                                  display: 'flex',
                                  flexWrap: 'wrap',
                                  gap: 4,
                                  minWidth: 0,
                                  maxWidth: '100%',
                                }}
                              >
                                {Object.entries(MUSIC_MOOD_LABELS)
                                  .filter(([id]) => id !== 'custom')
                                  .map(([moodId, label]) => {
                                    const active = activeMoods.includes(moodId);
                                    return (
                                      <button
                                        key={moodId}
                                        type="button"
                                        disabled={musicLibraryBusy}
                                        onClick={() => void toggleTrackMood(track, moodId)}
                                        className={`choice-chip ${active ? 'active' : ''}`}
                                        style={{
                                          fontSize: 10,
                                          padding: '2px 6px',
                                          opacity: musicLibraryBusy ? 0.6 : 1,
                                        }}
                                      >
                                        {label}
                                      </button>
                                    );
                                  })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </details>

                  <details>
                    <summary
                      style={{
                        cursor: 'pointer',
                        fontSize: 11,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      单镜例外（默认按 H3 音频标记自动）
                    </summary>
                    <div
                      style={{
                        marginTop: 7,
                        maxHeight: 170,
                        overflowY: 'auto',
                        display: 'grid',
                        gap: 4,
                        paddingRight: 3,
                      }}
                    >
                      {project.shots.map((shot) => (
                        <div
                          key={shot.id}
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '52px minmax(0,1fr)',
                            gap: 6,
                            alignItems: 'center',
                          }}
                        >
                          <span className="mono" style={{ fontSize: 10.5 }}>
                            {shot.id}
                          </span>
                          <select
                            className="input"
                            style={{ fontSize: 10.5, paddingTop: 4, paddingBottom: 4 }}
                            value={getShotMusicOverride(shot)}
                            onChange={(e) =>
                              setShotMusicOverride(
                                shot.id,
                                e.target.value as 'auto' | 'external' | 'native',
                              )
                            }
                          >
                            <option value="auto">自动：无BGM铺床 / 有BGM保留</option>
                            <option value="external">强制铺外部音乐床</option>
                            <option value="native">强制保留镜头原生音乐</option>
                          </select>
                        </div>
                      ))}
                    </div>
                  </details>

                  <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    {previewMusicBedBusy
                      ? '正在按最新配置生成预览音乐床…'
                      : previewMusicBed
                        ? `预览床已更新：${previewMusicBed.cues.length} 个连续音乐区间 / ${previewMusicBed.totalDurationSec.toFixed(1)}s；导出共用同一调度结果。`
                        : '修改后自动生成预览音乐床；默认不做对白闪避。'}
                  </div>
                </>
              )}
            </div>

            {audioMode === 'h3_native' && nativeVoiceOverrideStats.lineCount > 0 && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  padding: '8px 10px',
                  borderRadius: 9,
                  border: '1px solid rgba(245,158,11,0.38)',
                  background: 'rgba(245,158,11,0.12)',
                  fontSize: 11,
                  color: '#fde68a',
                  lineHeight: 1.45,
                }}
              >
                <span style={{ minWidth: 0, flex: '1 1 180px' }}>
                  当前集有 {nativeVoiceOverrideStats.shotCount} 镜 / {nativeVoiceOverrideStats.lineCount} 句启用外部配音覆盖（预览与导出将压低 H3 原声并叠加外部配音）
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-amber"
                  style={{ flexShrink: 0 }}
                  onClick={() => void handleResetAllNativeOverrides()}
                >
                  全部恢复 H3 原声
                </button>
              </div>
            )}

            <details className="audio-advanced" open={showLegacyPostMixControls ? true : undefined}>
              <summary>高级：配音覆盖 / 整集母带 / 手动导入</summary>
              <div className="audio-advanced-body">
                <div style={{ display: 'grid', gap: 5 }}>
                  <span className="field-label" style={{ margin: 0 }}>
                    声音制作方式
                  </span>
                  <select
                    className="input"
                    value={audioMode}
                    onChange={(e) => updateEditConfig({ audioMode: e.target.value as EditConfig['audioMode'] })}
                  >
                    <option value="h3_native">H3 原生对白 / 动作音效 / 环境声（默认无BGM）</option>
                    <option value="post_mix">后期导入混音（TTS / BGM / 音效）</option>
                  </select>
                  <div style={{ fontSize: 10.5, color: '#7f8698', lineHeight: 1.45 }}>
                    {audioMode === 'h3_native'
                      ? useNativeTrack
                        ? project.editConfig.bgmEnabled !== false && project.editConfig.bgmPath
                          ? '当前播放 H3 原生对白、动作声和环境声，并叠加已配置的后期氛围音乐床；默认不自动闪避。'
                          : '当前镜头播放 H3 同次生成的原生声轨；未配置后期音乐床。'
                        : '新 H3 默认生成对白、动作音效和环境声，不生成非剧情 BGM；旧镜头仍兼容后期音频。'
                      : '使用 TTS、导入 BGM/SFX；新生成 H3 镜头时会避免再生成一套重叠人声与配乐。'}
                  </div>
                </div>

            {audioMode === 'h3_native' && (
              <div style={{ display: 'grid', gap: 5 }}>
                <span className="field-label" style={{ margin: 0 }}>
                  跨镜音乐与环境声
                </span>
                <select
                  className="input"
                  value={project.editConfig.h3Continuity ?? 'auto'}
                  onChange={(e) =>
                    updateEditConfig({
                      h3Continuity: e.target.value as EditConfig['h3Continuity'],
                    })
                  }
                >
                  <option value="auto">智能承接（推荐）</option>
                  <option value="bridge">连贯长镜衔接（尾段视频 + 关键帧）</option>
                  <option value="reference">优先参考上一镜原声</option>
                  <option value="independent">每镜独立生成</option>
                </select>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 7,
                    fontSize: 11,
                    color: '#b8c0d4',
                    lineHeight: 1.45,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    style={{ marginTop: 2 }}
                    checked={currentShot?.bridgeWithPrevious === true}
                    onChange={(e) =>
                      updateCurrentShot({ bridgeWithPrevious: e.target.checked })
                    }
                  />
                  <span>仅当前镜头与上一镜启用尾段视频桥接（默认约 2 秒，优先于全局策略）</span>
                </label>
                <div style={{ display: 'grid', gap: 5 }}>
                  <div style={{ fontSize: 11, color: '#b8c0d4' }}>
                    AddGuide 尾段 AV 续接（本地 `fl2va` 原生支持，生成后自动精裁重叠帧）
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {(
                      [
                        { value: undefined, label: '关闭' },
                        { value: 5 as const, label: '5 帧反打桥接' },
                        { value: 22 as const, label: '22 帧动作续接' },
                      ] as const
                    ).map((opt) => {
                      const active = currentShot?.guideClipFrames === opt.value;
                      return (
                        <button
                          key={String(opt.value ?? 'off')}
                          type="button"
                          disabled={activeShotIdx === 0 && opt.value !== undefined}
                          title={
                            activeShotIdx === 0 && opt.value !== undefined
                              ? '首镜没有上一镜，无法启用尾段续接'
                              : undefined
                          }
                          className={`choice-chip ${active ? 'active' : ''}`}
                          style={{ padding: '4px 9px', fontSize: 11 }}
                          onClick={() => updateCurrentShot({ guideClipFrames: opt.value })}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div style={{ fontSize: 10.5, color: '#7f8698', lineHeight: 1.45 }}>
                  {currentTake?.h3Generation?.continuity === 'clip_guide'
                    ? `本镜已启用 H3 AddGuide ${currentTake.h3Generation.guideClipFrames ?? 22} 帧真实 AV 尾段续接（已帧级精裁重叠段，原片留存于 .raw.mp4）。`
                    : currentShot?.guideClipFrames
                      ? `本镜已设置 AddGuide ${currentShot.guideClipFrames} 帧真实 AV 尾段续接，将在下次生成 H3 视频时生效并自动精裁前导重叠帧。`
                    : currentTake?.h3Generation?.continuity === 'coherent_transition'
                    ? `本镜已启用 H3 多帧参考连贯转场（上一镜末帧为首帧 +${currentTake.h3Generation.coherentTransitionLeadSec ?? 2}s 过渡，第 ${currentTake.h3Generation.coherentGuideFrameIdx ?? 48} 帧锚定本镜关键帧，共 2 个关键帧）。`
                    : currentTake?.h3Generation?.continuity === 'seamless_bridge'
                      ? `本镜已使用上一镜尾段${currentTake.h3Generation.bridgeTailSec ?? 2}秒视频和关键帧做视觉桥接。`
                    : currentTake?.h3Generation?.continuity === 'audio_reference'
                      ? '本镜已把上一镜尾部声音作为 H3 参考；若要求旋律和节拍完全一致，可导入统一音乐母带或使用整轨后期声。'
                      : '同场景硬切会自动延续环境声与动作声；连贯长镜需要 Ref2VA 视频参考模型，缺少时会降级为声音/提示词承接，不阻塞出片。'}
                </div>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 7,
                    fontSize: 11,
                    color: '#b8c0d4',
                    lineHeight: 1.45,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    style={{ marginTop: 2 }}
                    checked={project.editConfig.h3NativeMusic === true}
                    onChange={(e) => updateEditConfig({ h3NativeMusic: e.target.checked })}
                  />
                  <span>
                    允许 H3 同次生成 BGM（默认关闭）。关闭后仍生成对白、动作音效和环境声；当前保留 H3 原始声床，不额外做 CPU 二次降噪，后续再铺统一氛围音乐床。
                  </span>
                </label>
                {currentTake?.h3Generation?.audioFlags?.music === false && (
                  <div className="audio-master-on">当前活动母带：无内置 BGM 声床</div>
                )}
              </div>
            )}

            {audioMode === 'h3_native' && (
              <div
                style={{
                  display: 'grid',
                  gap: 7,
                  padding: '9px 10px',
                  borderRadius: 9,
                  border: '1px solid rgba(255,255,255,0.08)',
                  background: 'rgba(255,255,255,0.035)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ display: 'block', fontSize: 11.5, color: '#e8edf8' }}>
                      整集连续母带
                    </strong>
                    <div
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        fontSize: 10.5,
                        color: '#7f8698',
                      }}
                    >
                      {project.editConfig.masterAudioPath
                        ? project.editConfig.masterAudioLabel ?? project.editConfig.masterAudioPath
                        : '可选：导入 DAW 混好的整集音频，彻底统一音乐与转场'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                    <button className="btn btn-ghost btn-sm" onClick={handleImportEpisodeMaster}>
                      {project.editConfig.masterAudioPath ? '更换' : '导入'}
                    </button>
                    {project.editConfig.masterAudioPath && (
                      <button className="btn btn-ghost btn-sm" onClick={handleClearEpisodeMaster}>
                        移除
                      </button>
                    )}
                  </div>
                </div>
                {project.editConfig.masterAudioPath && (
                  <>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#b8c0d4' }}>
                      <input
                        type="checkbox"
                        checked={project.editConfig.masterAudioEnabled !== false}
                        onChange={(e) => handleToggleEpisodeMaster(e.target.checked)}
                      />
                      最终导出使用该母带（跳过逐镜 H3 声床、配音覆盖和音效）
                    </label>
                    <div style={{ fontSize: 10.5, color: '#7f8698', lineHeight: 1.45 }}>
                      字幕仍按各镜 ASR 对齐生成；单镜预览仍播放 H3 原声，整集效果以最终导出为准。
                    </div>
                  </>
                )}
              </div>
            )}

            {audioMode === 'h3_native' && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  padding: '8px 10px',
                  borderRadius: 9,
                  border: '1px solid rgba(255,255,255,0.08)',
                  background: 'rgba(255,255,255,0.035)',
                }}
              >
                <div style={{ minWidth: 0, fontSize: 10.5, color: '#7f8698', lineHeight: 1.45 }}>
                  <strong style={{ display: 'block', fontSize: 11.5, color: '#e8edf8' }}>
                    已有 H3 成片文件
                  </strong>
                  导入本机 MP4 作为本镜 H3 原生母带；有台词时会自动对齐字幕。
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-amber"
                  onClick={() => void handleImportH3VideoTake()}
                  disabled={Boolean(clipBusy)}
                  title="文件会复制到工程的 h3-media/imported-native 目录，并创建新的活动 take。"
                >
                  <Film size={11} />
                  {clipBusy === 'h3_import'
                    ? '导入并对齐中…'
                    : currentTake?.nativeAudio
                      ? '追加导入 H3 文件'
                      : '导入 H3 视频'}
                </button>
              </div>
            )}

            {currentTake?.kind === 'video' && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  padding: '7px 8px',
                  borderRadius: 6,
                  background: 'rgba(124,199,255,0.07)',
                  border: '1px solid rgba(124,199,255,0.16)',
                }}
              >
                <div style={{ minWidth: 0, fontSize: 10.5, color: '#aeb7cc', lineHeight: 1.4 }}>
                  <strong style={{ color: '#e8edf8' }}>整镜后期声轨</strong>
                  <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {fullShotAudioRel
                      ? `已替换：${currentTake?.audioOverrideLabel ?? fullShotAudioRel}`
                      : '画面锁定后，可导入 DAW 混好的整条音频'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                  {currentTake?.nativeAudio && currentLines.some((line) => line.text.trim()) && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => void handleAlignDialogue()}
                      disabled={Boolean(clipBusy)}
                      title="重新识别 H3 人声时间戳，并用当前剧本校正字幕"
                    >
                      <Wand2 size={11} /> {clipBusy === 'align' ? '识别中…' : '对齐字幕'}
                    </button>
                  )}
                  <button type="button" className="btn btn-sm btn-ghost" onClick={handleImportShotAudioBed}>
                    <Upload size={11} /> 整轨
                  </button>
                  {fullShotAudioRel && (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={handleClearShotAudioBed}>
                      恢复 H3
                    </button>
                  )}
                </div>
              </div>
            )}
              </div>
            </details>

            {showLegacyPostMixControls && (
              <>
            {!resolvedMusicPlan.enabled && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className="field-label" style={{ margin: 0 }}>
                <Music size={12} style={{ verticalAlign: -2, marginRight: 5 }} />
                后期背景音乐与人声闪避
              </span>
              <div className="edit-button-row" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`btn btn-sm ${bgmAuditioning ? 'btn-amber' : 'btn-ghost'}`}
                  disabled={
                    project.editConfig.bgmEnabled === false ||
                    (!project.editConfig.bgmPath &&
                      !project.editConfig.useProceduralBgm &&
                      !pipelineAudio.bgm)
                  }
                  onClick={() => setBgmAuditioning((v) => !v)}
                >
                  {bgmAuditioning ? <Pause size={11} /> : <Play size={11} />}
                  {bgmAuditioning ? '停止配乐' : '试听配乐'}
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={handleImportBgm}>
                  导入 MP3/WAV
                </button>
              </div>
            </div>
            )}

            <div className="edit-checkbox-row" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 11.5 }}>
              {!resolvedMusicPlan.enabled && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={project.editConfig.bgmEnabled !== false}
                    onChange={(e) => updateEditConfig({ bgmEnabled: e.target.checked })}
                  />
                  背景音乐
                </label>
              )}

              <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={project.editConfig.sfxEnabled !== false}
                  onChange={(e) => updateEditConfig({ sfxEnabled: e.target.checked })}
                />
                镜头音效
              </label>

              {!resolvedMusicPlan.enabled && (
                <label title="默认关闭：H3 环境声和动作声较密，自动闪避容易被误触发；需要时可手动开启。" style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={project.editConfig.bgmAutoDucking === true}
                    onChange={(e) => updateEditConfig({ bgmAutoDucking: e.target.checked })}
                  />
                  人声闪避（默认关）
                </label>
              )}
            </div>

            <div
              className="edit-slider-grid"
              style={{
                display: 'grid',
                gridTemplateColumns: resolvedMusicPlan.enabled
                  ? 'minmax(0, 1fr)'
                  : 'minmax(0, 1fr) minmax(0, 1fr)',
                gap: 12,
              }}
            >
              {!resolvedMusicPlan.enabled && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>音乐</span>
                  <input
                    type="range"
                    min={0.05}
                    max={0.8}
                    step={0.05}
                    value={project.editConfig.bgmVolume}
                    onChange={(e) => updateEditConfig({ bgmVolume: Number(e.target.value) })}
                    style={{ flex: 1, accentColor: '#e5a93c' }}
                  />
                  <span className="mono" style={{ fontSize: 11, width: 34, textAlign: 'right' }}>
                    {Math.round(project.editConfig.bgmVolume * 100)}%
                  </span>
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>音效</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={project.editConfig.sfxVolume ?? 0.72}
                  onChange={(e) => updateEditConfig({ sfxVolume: Number(e.target.value) })}
                  style={{ flex: 1, accentColor: '#7cc7ff' }}
                />
                <span className="mono" style={{ fontSize: 11, width: 34, textAlign: 'right' }}>
                  {Math.round((project.editConfig.sfxVolume ?? 0.72) * 100)}%
                </span>
              </div>
            </div>
            {!resolvedMusicPlan.enabled && (
              <div style={{ fontSize: 10.5, color: '#7f8698', lineHeight: 1.45 }}>
                {pipelineAudio.bgm
                  ? `已挂载工程 BGM：${pipelineAudio.bgm.name}`
                  : '未发现工程 BGM 时使用内置实时氛围合成。'}
                {pipelineAudio.sfxCount > 0 ? `；已识别 ${pipelineAudio.sfxCount} 个按镜号命名的音效。` : ''}
              </div>
            )}
              </>
            )}
          </div>

          <div style={{ marginTop: 'auto', display: 'grid', gap: 8 }}>
            <label style={{ display: 'grid', gap: 5, fontSize: 11, color: 'var(--text-secondary)' }}>
              导出质量
              <select
                className="select"
                value={exportQuality}
                disabled={busyRender}
                onChange={(e) => setExportQuality(e.target.value as ExportQuality)}
              >
                <option value="preview">快速预览：720P / 低码率，先检查剪辑、字幕和声音</option>
                <option value="standard">标准成片：1080P / 均衡码率</option>
                <option value="high">高质量成片：1080P / 高码率与音频码率（默认）</option>
              </select>
            </label>
            <button
              type="button"
              className="btn btn-amber"
              disabled={busyRender}
              onClick={handleRender}
              style={{ padding: '11px 16px' }}
            >
              <Download size={15} />
              {busyRender
                ? 'FFmpeg 合成中...'
                : exportQuality === 'preview'
                  ? '快速导出预览版 (MP4)'
                  : exportQuality === 'standard'
                    ? '导出标准 1080P 成片 (MP4)'
                    : '导出高质量 1080P 成片 (MP4)'}
            </button>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button type="button" className="btn btn-sm" onClick={onExportSubsFcpxml}>
                <FileCode2 size={13} /> 导出 SRT & FCPXML
              </button>
              <button
                type="button"
                className="btn btn-sm"
                title="打开当前工程的 exports 导出目录；渲染完成后会自动定位最新成片。"
                onClick={() =>
                  window.cineforge.openPathInShell(
                    project.lastExportPath || project.lastFcpxmlPath || 'exports',
                    project.id,
                  )
                }
              >
                <FolderOpen size={13} /> 打开导出目录
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Multi-Track Visual Timeline */}
      <div className="timeline-dock">
        {currentShot && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '6px 10px',
              borderRadius: 6,
              background: 'var(--bg-card)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className="pill-badge pill-amber mono" style={{ fontSize: 10.5 }}>
                #{currentShot.index} {currentShot.title}
              </span>
              {currentLines.length > 1 &&
                currentLines.map((line, lIdx) => (
                  <button
                    key={line.id}
                    type="button"
                    className={`choice-chip ${safeLineIdx === lIdx ? 'active' : ''}`}
                    style={{ padding: '2px 8px', fontSize: 11 }}
                    onClick={() => setActiveLineIdx(lIdx)}
                  >
                    第{lIdx + 1}句 · {line.speakerName}
                  </button>
                ))}
              <select
                className="select"
                style={{ width: 120, padding: '3px 6px', fontSize: 11.5 }}
                value={activeLine?.speakerId ?? project.characters[0]?.id ?? 'narrator'}
                onChange={(e) => {
                  const ch = project.characters.find((c) => c.id === e.target.value);
                  const nextShots = project.shots.map((s) => {
                    if (s.id !== currentShot.id) return s;
                    const lines = getShotDialogueLines(s);
                    const updated: ShotDialogueLine[] =
                      lines.length > 0
                        ? lines.map((l, idx) =>
                            idx !== safeLineIdx
                              ? l
                              : {
                                  ...l,
                                  speakerId: e.target.value,
                                  speakerName: ch?.name ?? '旁白',
                                  audioPath: undefined,
                                  audioDurationSec: undefined,
                                },
                          )
                        : [
                            {
                              id: 'line_1',
                              speakerId: e.target.value,
                              speakerName: ch?.name ?? '旁白',
                              text: '',
                              emotion: 'neutral',
                            },
                          ];
                    return syncShotDialogueFields(s, updated);
                  });
                  onUpdateProject({ ...project, shots: nextShots });
                }}
              >
                {project.characters.map((c) => {
                  const locked = resolveCharacterLockedVoice(c);
                  return (
                    <option key={c.id} value={c.id}>
                      {c.name} ({locked.gender === 'male' ? '男声' : '女声'})
                    </option>
                  );
                })}
                <option value="narrator">旁白 (男声)</option>
              </select>
              <select
                className="select"
                style={{ width: 92, padding: '3px 6px', fontSize: 11.5 }}
                value={activeLine?.emotion ?? 'neutral'}
                onChange={(e) => {
                  const nextShots = project.shots.map((s) => {
                    if (s.id !== currentShot.id) return s;
                    const lines = getShotDialogueLines(s);
                    const fallbackCh = project.characters[0];
                    const updated: ShotDialogueLine[] =
                      lines.length > 0
                        ? lines.map((l, idx) =>
                            idx !== safeLineIdx
                              ? l
                              : {
                                  ...l,
                                  emotion: e.target.value as DialogueEmotion,
                                  audioPath: undefined,
                                  audioDurationSec: undefined,
                                },
                          )
                        : [
                            {
                              id: 'line_1',
                              speakerId: fallbackCh?.id ?? 'narrator',
                              speakerName: fallbackCh?.name ?? '旁白',
                              text: '',
                              emotion: e.target.value as DialogueEmotion,
                            },
                          ];
                    return syncShotDialogueFields(s, updated);
                  });
                  onUpdateProject({ ...project, shots: nextShots });
                }}
              >
                {(Object.keys(EMOTION_PRESETS) as DialogueEmotion[]).map((em) => (
                  <option key={em} value={em}>
                    {EMOTION_PRESETS[em].label}
                  </option>
                ))}
              </select>
              <input
                className="input"
                style={{ flex: 1, minWidth: 160, padding: '3px 8px', fontSize: 11.5 }}
                placeholder="修改台词后，可 H3 整镜重配，或切换 TTS / 上传配音覆盖..."
                value={activeLine?.text ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  const nextShots = project.shots.map((s) => {
                    if (s.id !== currentShot.id) return s;
                    const lines = getShotDialogueLines(s);
                    const fallbackCh = project.characters[0];
                    const updated: ShotDialogueLine[] =
                      lines.length > 0
                        ? lines.map((l, idx) =>
                            idx !== safeLineIdx
                              ? l
                              : {
                                  ...l,
                                  text: val,
                                  audioPath: undefined,
                                  audioDurationSec: undefined,
                                },
                          )
                        : [
                            {
                              id: 'line_1',
                              speakerId: fallbackCh?.id ?? 'narrator',
                              speakerName: fallbackCh?.name ?? '旁白',
                              text: val,
                              emotion: 'neutral',
                            },
                          ];
                    return syncShotDialogueFields(s, updated);
                  });
                  onUpdateProject({ ...project, shots: nextShots });
                }}
              />
              <select
                className="select"
                style={{ width: 96, padding: '3px 6px', fontSize: 11.5 }}
                value={activeVoiceSource}
                disabled={!activeLine || Boolean(clipBusy)}
                onChange={(e) => void handleVoiceSourceChange(e.target.value as DialogueVoiceSource)}
                title={`当前：${voiceSourceLabel(activeVoiceSource)}。切换后可单独重配或恢复 H3 原声。`}
              >
                <option value="h3_native">H3 原声</option>
                <option value="tts">TTS 覆盖</option>
                <option value="upload">上传覆盖</option>
              </select>
              {activeLineHasOverride && activeLine?.audioPath && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ padding: '3px 8px' }}
                  onClick={() => {
                    if (shotAudioRef.current && activeLine.audioPath) {
                      shotAudioRef.current.src = window.cineforge.toMediaUrl(
                        project.id,
                        activeLine.audioPath,
                      );
                      shotAudioRef.current.play().catch(() => {});
                    }
                  }}
                >
                  <Play size={11} /> 试听
                </button>
              )}
              {activeVoiceSource === 'h3_native' && nativeBedActive ? (
                <button
                  type="button"
                  className="btn btn-sm btn-amber"
                  style={{ padding: '3px 9px' }}
                  disabled={!activeLine?.text?.trim() || Boolean(clipBusy)}
                  title="H3 的人声、口型、音乐和音效在同一次生成中完成；修改台词或音色后会重生成整条镜头。"
                  onClick={async () => {
                    setClipBusy('video');
                    try {
                      await onGenerateShotMedia(currentShot.id, 'video');
                      setPreviewMode('storyboard');
                    } finally {
                      setClipBusy(null);
                    }
                  }}
                >
                  <Film size={11} /> {clipBusy === 'video' ? 'H3 重生成中…' : 'H3 整镜重配'}
                </button>
              ) : activeVoiceSource === 'upload' ? (
                <button
                  type="button"
                  className="btn btn-sm btn-amber"
                  style={{ padding: '3px 9px' }}
                  disabled={!activeLine?.text?.trim() || Boolean(clipBusy)}
                  onClick={() => void handleUploadLineAudio()}
                >
                  <Upload size={11} /> {clipBusy === 'voice_upload' ? '导入中…' : activeLine?.audioPath ? '重新上传' : '上传配音'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm btn-amber"
                  style={{ padding: '3px 9px' }}
                  disabled={!activeLine?.text?.trim() || Boolean(clipBusy)}
                  onClick={async () => {
                    if (!activeLine) return;
                    setClipBusy('voice');
                    try {
                      const updated = await onSynthShotVoice(currentShot.id, activeLine.id);
                      const refreshed = updated.shots.find((s) => s.id === currentShot.id);
                      const refreshedLine = refreshed
                        ? getShotDialogueLines(refreshed)[safeLineIdx]
                        : undefined;
                      if (shotAudioRef.current && refreshedLine?.audioPath) {
                        shotAudioRef.current.src = window.cineforge.toMediaUrl(
                          updated.id,
                          refreshedLine.audioPath,
                        );
                        shotAudioRef.current.play().catch(() => {});
                      }
                    } finally {
                      setClipBusy(null);
                    }
                  }}
                >
                  <Volume2 size={11} /> {clipBusy === 'voice' ? '合成中...' : activeLine?.audioPath ? '重新 TTS' : '生成 TTS'}
                </button>
              )}
              {activeLineHasOverride && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ padding: '3px 8px' }}
                  disabled={Boolean(clipBusy)}
                  onClick={() => void handleVoiceSourceChange('h3_native')}
                >
                  恢复 H3
                </button>
              )}
              {!nativeBedActive && currentLines.length > 1 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ padding: '3px 8px' }}
                  disabled={!currentLines.some((l) => Boolean(l.text.trim())) || Boolean(clipBusy)}
                  onClick={async () => {
                    setClipBusy('voice_all');
                    try {
                      await onSynthShotVoice(currentShot.id);
                    } finally {
                      setClipBusy(null);
                    }
                  }}
                >
                  <Volume2 size={11} /> 重配全镜({currentLines.length}句)
                </button>
              )}
              <button
                type="button"
                className={`btn btn-sm ${showAiRefine ? 'btn-amber' : 'btn-ghost'}`}
                style={{ padding: '3px 8px' }}
                onClick={() => setShowAiRefine((v) => !v)}
              >
                <Sparkles size={11} /> AI改本镜
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ padding: '3px 8px' }}
                disabled={Boolean(clipBusy)}
                onClick={async () => {
                  setClipBusy('keyframe');
                  try {
                    await onGenerateShotMedia(currentShot.id, 'keyframe');
                    setPreviewMode('storyboard');
                  } finally {
                    setClipBusy(null);
                  }
                }}
              >
                <ImageIcon size={11} /> 重绘画面
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ padding: '3px 8px' }}
                disabled={Boolean(clipBusy)}
                onClick={async () => {
                  setClipBusy('video');
                  try {
                    await onGenerateShotMedia(currentShot.id, 'video');
                    setPreviewMode('storyboard');
                  } finally {
                    setClipBusy(null);
                  }
                }}
              >
                <Film size={11} /> {clipBusy === 'video' ? 'AI视频生成中…' : '重生 AI 视频'}
              </button>
              {project.shots.length > 1 && (
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  style={{ padding: '3px 8px' }}
                  title="从时间轴删除当前分镜"
                  onClick={() => {
                    const rest = project.shots
                      .filter((s) => s.id !== currentShot.id)
                      .map((s, idx) => ({ ...s, index: idx + 1 }));
                    onUpdateProject({ ...project, shots: rest });
                    setActiveShotIdx((prev) => Math.max(0, Math.min(prev, rest.length - 1)));
                  }}
                >
                  <Trash2 size={11} /> 删本镜
                </button>
              )}
            </div>
            {activeLine && (activeShotIdx < project.shots.length - 1 || activeLine.carriedFromPreviousCut) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {activeShotIdx < project.shots.length - 1 && (
                  <label
                    title="仅用于同一句台词、喊声、歌声或连续动作声跨过剪辑点；不同角色的新台词、普通 BGM 续接不要勾选。"
                    style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10.5, color: '#9aa4ba' }}
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(activeLine.continuesAcrossCut)}
                      onChange={(e) =>
                        void handleToggleLineAcrossCut(activeLine.id, e.target.checked)
                      }
                    />
                    同一句声音跨切到下一镜
                  </label>
                )}
                {activeLine.carriedFromPreviousCut && (
                  <span style={{ fontSize: 10.5, color: '#72d6c9' }}>
                    已标记承接上一镜未说完的声音
                  </span>
                )}
              </div>
            )}
            {showAiRefine && (
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  style={{ flex: 1, padding: '4px 8px', fontSize: 11.5 }}
                  placeholder="输入 AI 修改本镜指令（如：把台词改得更霸气，语气改成冷笑嘲讽，或换成特写镜头）"
                  value={aiRefinePrompt}
                  onChange={(e) => setAiRefinePrompt(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-amber"
                  disabled={!aiRefinePrompt.trim() || Boolean(clipBusy)}
                  onClick={async () => {
                    setClipBusy('refine');
                    try {
                      await onRefineShot(currentShot.id, aiRefinePrompt);
                      setAiRefinePrompt('');
                      setShowAiRefine(false);
                    } finally {
                      setClipBusy(null);
                    }
                  }}
                >
                  <Wand2 size={11} /> 执行 AI 改镜
                </button>
              </div>
            )}
          </div>
        )}
        <div className="track-row">
          <span className="track-label">画面分镜轨</span>
          <div className="track-lane">
            {project.shots.map((shot, i) => (
              <div key={shot.id} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                {i > 0 && (() => {
                  const normalizedTransition = normalizeTransition(shot.transitionIn);
                  const isCoherent = normalizedTransition === 'coherent';
                  return (
                    <button
                      type="button"
                      className={`tl-trans-dot ${isCoherent ? 'is-coherent' : ''}`}
                      title={
                        isCoherent
                          ? 'H3 多帧参考连贯转场：上一镜末帧为首帧 + 2s + 本镜关键帧（点击切换）'
                          : '点击切换转场效果'
                      }
                      onClick={() => handleCycleTransition(shot.id)}
                    >
                      {TRANSITION_PRESETS[normalizedTransition]?.label ??
                        TRANSITION_PRESETS.cut.label}
                    </button>
                  );
                })()}
                <div
                  className={`tl-clip ${activeShotIdx === i ? 'active' : ''}`}
                  style={{ minWidth: Math.max(88, Math.round(shot.durationSec * 32)) }}
                  onClick={() => {
                    setPreviewMode('storyboard');
                    setActiveShotIdx(i);
                    setActiveLineIdx(0);
                  }}
                >
                  <strong>
                    #{shot.index} {shot.title}
                  </strong>
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                    {shot.durationSec.toFixed(1)}s
                    {(shot.subShots?.length ?? 0) >= 2 ? ` · ${shot.subShots!.length}机位` : ''}
                    {shot.guideClipFrames ? ` · ${shot.guideClipFrames}f续接` : ''}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="track-row">
          <span className="track-label">对白与字幕</span>
          <div className="track-lane">
            {project.shots.map((shot, i) => {
              const lines = getShotDialogueLines(shot);
              const allDubbed = lines.length > 0 && lines.every((l) => Boolean(l.audioPath));
              return (
                <div
                  key={shot.id}
                  className="tl-clip"
                  style={{
                    minWidth: Math.max(92, Math.round(shot.durationSec * 32)),
                    borderColor: allDubbed ? 'rgba(46,204,113,0.4)' : undefined,
                  }}
                  onClick={() => {
                    setActiveShotIdx(i);
                    setActiveLineIdx(0);
                  }}
                >
                  <span style={{ color: lines.length > 0 ? '#f2f4f8' : 'var(--text-muted)' }}>
                    {lines.length > 1
                      ? `${lines.length}句·${lines.map((l) => l.speakerName).join('/')}`
                      : lines[0]?.text
                        ? `${lines[0].speakerName}：${lines[0].text.slice(0, 12)}`
                        : '（纯画面空镜）'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="track-row">
          <span className="track-label">配乐总轨</span>
          <div className="track-lane" style={{ position: 'relative', minHeight: 38 }}>
            {resolvedMusicPlan.enabled ? (
              musicTimelineBlocks.length > 0 ? (
                musicTimelineBlocks.map((block) => (
                  <div
                    key={block.id}
                    className="tl-clip"
                    title={`${block.label}｜${block.detail}`}
                    style={{
                      position: 'absolute',
                      left: `${block.leftPct}%`,
                      width: `calc(${block.widthPct}% - 4px)`,
                      top: 3,
                      bottom: 3,
                      borderColor: 'rgba(229,169,60,0.38)',
                      background: block.background,
                      overflow: 'hidden',
                    }}
                  >
                    <span
                      style={{
                        display: 'block',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        fontSize: 10.5,
                      }}
                    >
                      {block.label}
                    </span>
                  </div>
                ))
              ) : (
                <div className="tl-clip" style={{ width: '100%' }}>
                  <span>氛围配乐已启用，但当前没有可播放的音乐段；请在右侧添加跨镜氛围段。</span>
                </div>
              )
            ) : (
              <div
                className="tl-clip"
                style={{
                  width: '100%',
                  borderColor: 'rgba(77,166,255,0.35)',
                  background: 'rgba(77,166,255,0.09)',
                }}
              >
                <span>
                  {project.editConfig.bgmPath
                    ? `单曲配乐：${project.editConfig.bgmPath}`
                    : project.editConfig.useProceduralBgm
                      ? '内置电影氛围铺底音乐（自动对齐全片长度）'
                      : '未启用背景音乐；可在右侧“多段氛围配乐”中按镜头区间配置。'}
                  {project.editConfig.bgmAutoDucking ? ' · 已开启说话自动闪避' : ''}
                </span>
              </div>
            )}
          </div>
        </div>

        <PostPipelinePanel
          productionDir={project.pipeline?.productionDir}
          projectId={project.id}
        />
      </div>
      <ImageLightbox image={imagePreview} onClose={() => setImagePreview(null)} />
    </div>
  );
}
