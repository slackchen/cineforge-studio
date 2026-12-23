import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AspectRatio,
  DramaGenre,
  DramaProject,
  EngineSettings,
  GpuStatus,
  ProjectSummary,
  TaskProgressEvent,
  VisualStyle,
} from '../shared/types';
import { ProjectHubModal } from './components/ProjectHubModal';
import { TaskBar } from './components/TaskBar';
import { TopBar, type StudioStation } from './components/TopBar';
import { BibleStation } from './components/stations/BibleStation';
import { ConceptStation } from './components/stations/ConceptStation';
import { EditStation } from './components/stations/EditStation';
import { EnginesStation } from './components/stations/EnginesStation';
import { StoryboardStation } from './components/stations/StoryboardStation';

export function App() {
  const [station, setStation] = useState<StudioStation>('concept');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<DramaProject | null>(null);
  const [settings, setSettings] = useState<EngineSettings | null>(null);
  const [gpuStatus, setGpuStatus] = useState<GpuStatus | null>(null);
  const [showHub, setShowHub] = useState(false);
  const [activeTask, setActiveTask] = useState<TaskProgressEvent | null>(null);
  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingProjectRef = useRef<DramaProject | null>(null);
  const inFlightSaveRef = useRef<Promise<unknown> | null>(null);
  const autoSyncedH3Ref = useRef<Set<string>>(new Set());

  const notify = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
    setTimeout(() => {
      setToast((curr) => (curr?.msg === msg ? null : curr));
    }, 4500);
  }, []);

  const refreshGpu = useCallback(async () => {
    try {
      const status = await window.cineforge.getGpuStatus();
      setGpuStatus(status);
    } catch {
      // ignore
    }
  }, []);

  const refreshProjects = useCallback(async () => {
    const list = await window.cineforge.listProjects();
    setProjects(list);
    return list;
  }, []);

  useEffect(() => {
    let mounted = true;
    const unsub = window.cineforge.onTaskProgress((ev) => {
      if (!mounted) return;
      setActiveTask(ev.done ? null : ev);
      if (ev.done && ev.error) {
        notify(ev.error, true);
      }
    });

    (async () => {
      try {
        const [loadedSettings, list] = await Promise.all([
          window.cineforge.getSettings(),
          window.cineforge.listProjects(),
        ]);
        if (!mounted) return;
        setSettings(loadedSettings);
        setProjects(list);
        await refreshGpu();

        if (list.length > 0) {
          const latest = await window.cineforge.getProject(list[0].id);
          if (mounted) setProject(latest);
        } else {
          // Create an inspiring ready-to-explore starter project on first launch
          const starter = await window.cineforge.createProject({
            genre: 'revenge',
            aspectRatio: '9:16',
            visualStyle: 'cinematic_realism',
          });
          if (mounted) {
            setProject(starter);
            setProjects(await window.cineforge.listProjects());
          }
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : '初始化失败', true);
      }
    })();

    const gpuTimer = setInterval(refreshGpu, 6000);
    return () => {
      mounted = false;
      unsub();
      clearInterval(gpuTimer);
    };
  }, [notify, refreshGpu]);

  const flushPendingSave = useCallback(async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (inFlightSaveRef.current) {
      await inFlightSaveRef.current.catch(() => {});
    }
    const latest = pendingProjectRef.current;
    if (latest) {
      pendingProjectRef.current = null;
      const p = window.cineforge.saveProject(latest);
      inFlightSaveRef.current = p;
      try {
        await p;
      } finally {
        if (inFlightSaveRef.current === p) inFlightSaveRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    if (!project || project.pipeline?.kind !== 'h3_file_pipeline') return;
    const syncScopeKey = `${project.id}:${project.activeSeasonId ?? ''}:${project.activeEpisodeId ?? ''}`;
    if (autoSyncedH3Ref.current.has(syncScopeKey)) return;
    autoSyncedH3Ref.current.add(syncScopeKey);

    let cancelled = false;
    (async () => {
      try {
        await flushPendingSave();
        const result = await window.cineforge.syncNativeMasters(project.id, { autoAlign: false });
        if (cancelled) return;
        setProject(result.project);
        if (result.registered > 0 || result.aligned > 0) {
          notify(
            `已自动整理 ${result.registered} 个固定目录 H3 母带，恢复 ${result.aligned} 镜已有字幕`,
            false,
          );
        }
      } catch (error) {
        if (!cancelled) {
          notify(error instanceof Error ? error.message : 'H3 母带自动同步失败', true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [project?.id, project?.activeSeasonId, project?.activeEpisodeId, project?.pipeline?.kind, flushPendingSave, notify]);

  const handleUpdateProject = useCallback(async (next: DramaProject) => {
    setProject(next);
    pendingProjectRef.current = next;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = setTimeout(async () => {
      const latest = pendingProjectRef.current;
      if (!latest) return;
      pendingProjectRef.current = null;
      const p = window.cineforge.saveProject(latest);
      inFlightSaveRef.current = p;
      try {
        await p;
        refreshProjects();
      } catch (err) {
        notify(err instanceof Error ? err.message : '保存工程失败', true);
      } finally {
        if (inFlightSaveRef.current === p) inFlightSaveRef.current = null;
      }
    }, 250);
  }, [notify, refreshProjects]);

  const handleOpenProject = async (projectId: string) => {
    await flushPendingSave();
    const loaded = await window.cineforge.getProject(projectId);
    setProject(loaded);
    setShowHub(false);
    setStation('concept');
  };

  const handleSelectEpisode = useCallback(
    async (seasonId: string, episodeId: string) => {
      if (!project) return;
      await flushPendingSave();
      const updated = await window.cineforge.selectEpisode(project.id, seasonId, episodeId);
      setProject(updated);
      await refreshProjects();
    },
    [flushPendingSave, project, refreshProjects],
  );

  const handleMergeLegacySeries = async (primaryProjectId: string) => {
    await flushPendingSave();
    const res = await window.cineforge.mergeLegacySeries(primaryProjectId);
    setProject(res.project);
    await refreshProjects();
    notify(`已将 ${res.mergedCount} 个旧分集目录无损合并到《${res.project.title}》`);
  };

  const handleCreateProject = async (input: {
    title?: string;
    genre: DramaGenre;
    aspectRatio: AspectRatio;
    visualStyle: VisualStyle;
    idea?: string;
    parentDir?: string;
  }) => {
    const created = await window.cineforge.createProject(input);
    setProject(created);
    await refreshProjects();
    setShowHub(false);
    setStation('concept');
    notify(`已创建新工程《${created.title}》`);
  };

  const handleDuplicateProject = async (projectId: string) => {
    const cloned = await window.cineforge.duplicateProject(projectId);
    await refreshProjects();
    setProject(cloned);
    notify(`已复制工程《${cloned.title}》`);
  };

  const handleImportPipelineProject = async (productionDir?: string) => {
    await flushPendingSave();
    const imported = await window.cineforge.importPipelineProject(productionDir);
    setProject(imported);
    await refreshProjects();
    setShowHub(false);
    setStation('bible');
    notify(`已导入《${imported.title}》，角色、镜头、声音和媒体入口已统一收纳到工程目录`);
  };

  const handleDeleteProject = async (projectId: string) => {
    await window.cineforge.deleteProject(projectId);
    const list = await refreshProjects();
    if (project?.id === projectId) {
      if (list.length > 0) {
        setProject(await window.cineforge.getProject(list[0].id));
      } else {
        setProject(null);
        setShowHub(true);
      }
    }
    notify('已删除工程');
  };

  const totalDurationSec = useMemo(
    () => project?.shots.reduce((acc, s) => acc + s.durationSec, 0) ?? 0,
    [project],
  );

  return (
    <div className="studio-shell">
      <TopBar
        activeStation={station}
        onSelectStation={setStation}
        project={project}
        gpuStatus={gpuStatus}
        onOpenProjectHub={() => setShowHub(true)}
        onSelectEpisode={handleSelectEpisode}
      />

      <main className="studio-body">
        {station === 'concept' && project && settings && (
          <ConceptStation
            key={`${project.id}:${project.activeSeasonId ?? ''}:${project.activeEpisodeId ?? ''}`}
            project={project}
            settings={settings}
            onUpdateProject={handleUpdateProject}
            onGenerateBlueprint={async (input) => {
              const res = await window.cineforge.generateBlueprintAndBible({
                projectId: project.id,
                ...input,
              });
              setProject(res.project);
              await refreshProjects();
              if (res.warning) {
                notify(res.warning, true);
              } else {
                notify(
                  res.modeUsed === 'llm'
                    ? '本地 Qwen3-4B 剧本与视觉圣经生成完毕！'
                    : '商业剧本与视觉圣经已生成！',
                );
              }
            }}
            onAutoProduce={async (input, options) => {
              const res = await window.cineforge.autoProduceDrama(
                project.id,
                {
                  projectId: project.id,
                  ...input,
                },
                options,
              );
              setProject(res.project);
              await refreshProjects();
              notify(res.summary);
              setStation('storyboard');
            }}
            onPlanSeason={async (input) => {
              await flushPendingSave();
              const res = await window.cineforge.planSeasonOutline(project.id, input);
              setProject(res.project);
              await refreshProjects();
              notify(res.warning || `第 ${input.seasonNumber} 季分集大纲已生成`, Boolean(res.warning));
            }}
            onAiEditScript={async (instruction) => {
              await flushPendingSave();
              const res = await window.cineforge.aiEditScript(project.id, instruction);
              setProject(res.project);
              notify(
                res.warning || '本集剧本与台词已按您的要求更新（已锁定画面保留）',
                Boolean(res.warning),
              );
            }}
            onGenerateEpisode={async (input) => {
              await flushPendingSave();
              const res = await window.cineforge.generateEpisode(project.id, input);
              setProject(res.project);
              await refreshProjects();
              notify(res.summary);
            }}
            onBatchProduceSeason={async (input) => {
              await flushPendingSave();
              const res = await window.cineforge.batchProduceSeason(project.id, input);
              setProject(res.latestProject);
              await refreshProjects();
              notify(
                `第 ${input.seasonNumber} 季批量生成完成：成功 ${res.completedEpisodes.length} 集，失败 ${res.failedEpisodes.length} 集`,
                res.failedEpisodes.length > 0,
              );
            }}
            onSelectEpisode={handleSelectEpisode}
            onSynthShotVoice={async (shotId, lineId) => {
              await flushPendingSave();
              const updated = await window.cineforge.synthesizeShotVoice(project.id, shotId, lineId);
              setProject(updated);
              notify(lineId ? '单句台词已重新配音' : '本镜台词已全部重新合成');
            }}
            onDeleteEpisode={async (seasonNum, episodeNum) => {
              await flushPendingSave();
              const res = await window.cineforge.deleteEpisode(project.id, seasonNum, episodeNum);
              const list = await refreshProjects();
              if (res.project) {
                setProject(res.project);
              } else if (list.length > 0) {
                setProject(await window.cineforge.getProject(list[0].id));
              }
              notify(`已删除第 ${seasonNum} 季第 ${episodeNum} 集`);
            }}
            onDeleteSeason={async (seasonNum, deleteAllEpisodes) => {
              await flushPendingSave();
              const res = await window.cineforge.deleteSeason(
                project.id,
                seasonNum,
                deleteAllEpisodes,
              );
              await refreshProjects();
              if (res.project) {
                setProject(res.project);
              }
              notify(
                deleteAllEpisodes
                  ? `已移除第 ${seasonNum} 季分集（共清理 ${res.deletedCount} 集，保留本工程与全局角色场景）`
                  : `已清理第 ${seasonNum} 季未制作的空白规划（保留已有集与全局角色场景）`,
              );
            }}
            onGoNext={() => setStation('bible')}
          />
        )}

        {station === 'bible' && project && settings && (
          <BibleStation
            project={project}
            settings={settings}
            onUpdateProject={handleUpdateProject}
            onGenerateCharacter={async (input) => {
              await flushPendingSave();
              const res = await window.cineforge.generateCharacter(project.id, input);
              setProject(res.project);
              notify(
                res.warning ||
                  `角色「${res.character.name}」档案${input.generatePortrait ? '及定妆照' : ''}已生成`,
                Boolean(res.warning),
              );
              return { characterId: res.character.id };
            }}
            onGenerateVoicePreviewLine={async (characterId) => {
              await flushPendingSave();
              const res = await window.cineforge.generateVoicePreviewLine(project.id, characterId);
              setProject(res.project);
              notify('已生成新的专属试听台词');
            }}
            onGenerateCharSheet={async (characterId, engine) => {
              await flushPendingSave();
              const updated = await window.cineforge.generateCharacterSheet(
                project.id,
                characterId,
                engine,
              );
              setProject(updated);
              notify('角色定妆图已生成并锁定');
            }}
            onGenerateLocSheet={async (locationId, engine) => {
              await flushPendingSave();
              const updated = await window.cineforge.generateLocationSheet(
                project.id,
                locationId,
                engine,
              );
              setProject(updated);
              notify('场景母图已生成');
            }}
            onGenerateAllBibleAssets={async () => {
              await flushPendingSave();
              const res = await window.cineforge.generateAllBibleAssets(project.id);
              setProject(res.project);
              notify(`视觉圣经生成完成：成功 ${res.completed} 张`, res.failed > 0);
            }}
            onRegenerateStoryboard={async () => {
              await flushPendingSave();
              const res = await window.cineforge.generateStoryboardShots(project.id);
              setProject(res.project);
              notify(res.warning || '分镜已依据锁定圣经重新拆解！', Boolean(res.warning));
            }}
            onFlushPendingSave={flushPendingSave}
            onGoNext={() => setStation('storyboard')}
            activeTaskId={activeTask?.done ? null : activeTask?.taskId ?? null}
            onCancelActiveTask={(taskId) => void window.cineforge.cancelActiveTask(taskId)}
          />
        )}

        {station === 'storyboard' && project && settings && (
          <StoryboardStation
            key={`${project.id}:${project.activeSeasonId ?? ''}:${project.activeEpisodeId ?? ''}`}
            project={project}
            settings={settings}
            onUpdateProject={handleUpdateProject}
            onGenerateShotMedia={async (shotId, mode) => {
              await flushPendingSave();
              const updated = await window.cineforge.generateShotMedia(project.id, shotId, mode);
              setProject(updated);
              notify('单镜 AI 视频已存入版本历史');
            }}
            onBatchMedia={async (kind, options) => {
              try {
                await flushPendingSave();
                const res = await window.cineforge.generateBatchMedia(project.id, kind, options);
                setProject(res.project);
                if (kind === 'video') {
                  notify(
                    `批量 H3 视频完成：生成 ${res.completed} 镜，跳过 ${res.skipped} 镜，失败 ${res.failed} 镜；自动对齐 ${res.aligned} 镜${
                      res.alignmentFailed ? `，${res.alignmentFailed} 镜需手动对齐` : ''
                    }${
                      typeof res.musicGenerated === 'number'
                        ? `；AI 配乐 ${res.musicGenerated} 段成功${res.musicFailed ? `、${res.musicFailed} 段失败` : ''}`
                        : ''
                    }`,
                    res.failed > 0 || res.alignmentFailed > 0 || (res.musicFailed ?? 0) > 0,
                  );
                } else {
                  notify(
                    `批量分镜画面完成：成功 ${res.completed} 镜，失败 ${res.failed} 镜`,
                    res.failed > 0,
                  );
                }
                return res;
              } catch (error) {
                const message = error instanceof Error ? error.message : '未知错误';
                notify(
                  kind === 'video' ? `批量视频任务未能启动：${message}` : `批量画面任务未能启动：${message}`,
                  true,
                );
              }
            }}
            onSynthShotVoice={async (shotId, lineId) => {
              await flushPendingSave();
              const updated = await window.cineforge.synthesizeShotVoice(project.id, shotId, lineId);
              setProject(updated);
              notify(lineId ? '该句配音已单独重新合成' : '本镜配音已全部合成并对齐时长');
            }}
            onBatchVoices={async () => {
              await flushPendingSave();
              const res = await window.cineforge.synthesizeBatchVoices(project.id);
              setProject(res.project);
              notify(`批量配音完成：共 ${res.completed} 条`);
            }}
            onRefineShot={async (shotId, instruction) => {
              await flushPendingSave();
              const res = await window.cineforge.refineSingleShot(project.id, shotId, instruction);
              setProject(res.project);
              notify('已按您的导演要求更新本镜');
            }}
            onGoNext={() => setStation('edit')}
          />
        )}

        {station === 'edit' && project && (
          <EditStation
            key={`${project.id}:${project.activeSeasonId ?? ''}:${project.activeEpisodeId ?? ''}`}
            project={project}
            onUpdateProject={handleUpdateProject}
            onSynthShotVoice={async (shotId, lineId) => {
              await flushPendingSave();
              const updated = await window.cineforge.synthesizeShotVoice(project.id, shotId, lineId);
              setProject(updated);
              notify(lineId ? '单句配音已重新合成并对齐时长' : '本段配音已全部重新合成并对齐时长');
              return updated;
            }}
            onGenerateShotMedia={async (shotId, mode) => {
              await flushPendingSave();
              const updated = await window.cineforge.generateShotMedia(project.id, shotId, mode);
              setProject(updated);
              notify('单镜 AI 视频新版本已更新');

              if (mode === 'video') {
                const generatedShot = updated.shots.find((shot) => shot.id === shotId);
                const generatedTake = generatedShot?.takes.find(
                  (take) => take.id === generatedShot.activeTakeId,
                );
                const hasSpokenText = (generatedShot?.dialogueLines ?? []).some((line) =>
                  line.text?.trim(),
                );
                if (generatedTake?.nativeAudio && hasSpokenText) {
                  try {
                    const aligned = await window.cineforge.alignShotDialogue(updated.id, shotId);
                    setProject(aligned.project);
                    notify(`H3 对白时间轴已对齐（${aligned.cueCount} 段）`);
                    return aligned.project;
                  } catch (alignError) {
                    notify(
                      `视频已生成，但自动字幕对齐失败：${alignError instanceof Error ? alignError.message : '可在剪辑页手动重试'}`,
                      true,
                    );
                  }
                }
              }
              return updated;
            }}
            onRefineShot={async (shotId, instruction) => {
              await flushPendingSave();
              const res = await window.cineforge.refineSingleShot(project.id, shotId, instruction);
              setProject(res.project);
              notify('AI 已完成单镜改稿');
              return res.project;
            }}
            onRenderFinal={async (quality) => {
              await flushPendingSave();
              const res = await window.cineforge.renderFinalVideo(project.id, quality);
              setProject(res.project);
              const qualityLabel =
                res.quality === 'preview' ? '快速预览' : res.quality === 'standard' ? '标准成片' : '高质量成片';
              notify(`${qualityLabel}渲染成功 (${res.encoderUsed} · ${res.durationSec}s)`);
              const uniqueWarnings = [...new Set(res.warnings.filter(Boolean))];
              if (uniqueWarnings.length > 0) {
                notify(
                  `成片已导出，${uniqueWarnings.length} 条制作提示：${uniqueWarnings[0]}`,
                  true,
                );
              }
              return res;
            }}
            onExportSubsFcpxml={async () => {
              await flushPendingSave();
              const res = await window.cineforge.exportSubtitlesAndFcpxml(project.id);
              setProject(res.project);
              notify('已导出 SRT 字幕与 FCPXML 时间线工程');
            }}
          />
        )}

        {station === 'engines' && settings && (
          <EnginesStation
            settings={settings}
            gpuStatus={gpuStatus}
            onSaveSettings={async (next) => {
              const saved = await window.cineforge.saveSettings(next);
              setSettings(saved);
              return saved;
            }}
            onRefreshGpu={refreshGpu}
            onNotify={notify}
          />
        )}
      </main>

      <TaskBar
        activeTask={activeTask}
        shotCount={project?.shots.length ?? 0}
        totalDurationSec={totalDurationSec}
        aspectRatio={project?.aspectRatio}
        onCancel={(taskId) => window.cineforge.cancelActiveTask(taskId)}
      />

      {showHub && (
        <ProjectHubModal
          projects={projects}
          currentProjectId={project?.id}
          canClose={Boolean(project)}
          onClose={() => setShowHub(false)}
          onOpenProject={handleOpenProject}
          onCreateProject={handleCreateProject}
          onDuplicateProject={handleDuplicateProject}
          onDeleteProject={handleDeleteProject}
          onImportPipelineProject={handleImportPipelineProject}
          onMergeLegacySeries={handleMergeLegacySeries}
        />
      )}

      {toast && (
        <div className={`toast-banner ${toast.isError ? 'error' : ''}`}>
          <span style={{ flex: 1 }}>{toast.msg}</span>
        </div>
      )}
    </div>
  );
}
