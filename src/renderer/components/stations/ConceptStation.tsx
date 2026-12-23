import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Flame,
  Layers,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Volume2,
  Wand2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getShotDialogueLines,
  repairCollapsedSpeakersAcrossShots,
  syncShotDialogueFields,
} from '../../../shared/dialogueSanitizer';
import {
  GENRE_TEMPLATES,
  VISUAL_STYLE_PRESETS,
  analyzeCommercialPacing,
  resolveCharacterLockedVoice,
} from '../../../shared/presets';
import {
  addEpisodeToSeason,
  addSeasonToProject,
  getActiveHierarchy,
} from '../../../shared/projectHierarchy';
import type {
  AspectRatio,
  AutoProduceMode,
  DramaGenre,
  DramaProject,
  EngineSettings,
  ShotDialogueLine,
  VisualStyle,
} from '../../../shared/types';

interface ConceptStationProps {
  project: DramaProject;
  settings: EngineSettings;
  onUpdateProject: (next: DramaProject) => Promise<void>;
  onGenerateBlueprint: (input: {
    title: string;
    idea: string;
    genre: DramaGenre;
    aspectRatio: AspectRatio;
    visualStyle: VisualStyle;
    targetDurationSec: number;
  }) => Promise<void>;
  onAutoProduce: (
    input: {
      title: string;
      idea: string;
      genre: DramaGenre;
      aspectRatio: AspectRatio;
      visualStyle: VisualStyle;
      targetDurationSec: number;
    },
    options?: { generateVideo?: boolean },
  ) => Promise<void>;
  onPlanSeason: (input: { seasonNumber: number; totalEpisodes: number; premise?: string }) => Promise<void>;
  onAiEditScript: (instruction: string) => Promise<void>;
  onGenerateEpisode: (input: {
    seasonNumber: number;
    episodeNumber: number;
    totalEpisodes: number;
    episodeTitle?: string;
    episodeIdea?: string;
    autoProduceMode: AutoProduceMode;
  }) => Promise<void>;
  onBatchProduceSeason: (input: {
    seasonNumber: number;
    startEpisode: number;
    endEpisode: number;
    totalEpisodes: number;
    autoProduceMode: AutoProduceMode;
  }) => Promise<void>;
  onSelectEpisode: (seasonId: string, episodeId: string) => Promise<void>;
  onSynthShotVoice: (shotId: string, lineId?: string) => Promise<void>;
  onDeleteEpisode: (seasonNumber: number, episodeNumber: number) => Promise<void>;
  onDeleteSeason: (seasonNumber: number, deleteAllEpisodes: boolean) => Promise<void>;
  onGoNext: () => void;
}

export function ConceptStation({
  project,
  settings,
  onUpdateProject,
  onGenerateBlueprint,
  onAutoProduce,
  onPlanSeason,
  onAiEditScript,
  onGenerateEpisode,
  onBatchProduceSeason,
  onSelectEpisode,
  onSynthShotVoice,
  onDeleteEpisode,
  onDeleteSeason,
  onGoNext,
}: ConceptStationProps) {
  const { seasons, season: activeSeason, episode: activeEpisode } = useMemo(
    () => getActiveHierarchy(project),
    [project],
  );
  const [title, setTitle] = useState(project.title);
  const [idea, setIdea] = useState(project.logline || '');
  const [genre, setGenre] = useState<DramaGenre>(project.genre);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(project.aspectRatio);
  const [visualStyle, setVisualStyle] = useState<VisualStyle>(project.visualStyle);
  const [targetDurationSec, setTargetDurationSec] = useState<number>(project.targetDurationSec || 60);
  const [generateVideo, setGenerateVideo] = useState<boolean>(
    settings.videoLocal.enabled || settings.comfy.enabled,
  );
  const [seasonNumber, setSeasonNumber] = useState<number>(activeSeason.seasonNumber);
  const [totalEpisodes, setTotalEpisodes] = useState<number>(Math.max(1, activeSeason.episodes.length));
  const [batchMode, setBatchMode] = useState<AutoProduceMode>('keyframes_and_voice');
  const [scriptEditInput, setScriptEditInput] = useState('');
  const [showQuickScript, setShowQuickScript] = useState(false);
  const [confirmDeleteSeason, setConfirmDeleteSeason] = useState(false);
  const [repairNotice, setRepairNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    setTitle(project.title);
    setSeasonNumber(activeSeason.seasonNumber);
    setTotalEpisodes(Math.max(1, activeSeason.episodes.length));
  }, [project.id, project.title, activeSeason.seasonNumber, activeSeason.episodes.length, activeEpisode.id]);

  const pacing = useMemo(() => analyzeCommercialPacing(project.shots), [project.shots]);

  const handleSelectGenre = (nextGenre: DramaGenre) => {
    setGenre(nextGenre);
    const tpl = GENRE_TEMPLATES.find((g) => g.id === nextGenre);
    if (tpl) {
      setAspectRatio(tpl.recommendedAspect);
      setVisualStyle(tpl.recommendedStyle);
      if (!idea.trim() || GENRE_TEMPLATES.some((g) => g.sampleIdea === idea)) {
        setTitle(tpl.sampleTitle);
        setIdea(tpl.sampleIdea);
      }
    }
  };

  const handleGenerate = async () => {
    setBusy(true);
    try {
      await onGenerateBlueprint({
        title: title.trim() || project.title,
        idea: idea.trim() || GENRE_TEMPLATES.find((g) => g.id === genre)?.sampleIdea || '',
        genre,
        aspectRatio,
        visualStyle,
        targetDurationSec,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAutoProduce = async () => {
    setBusy(true);
    try {
      await onAutoProduce(
        {
          title: title.trim() || project.title,
          idea: idea.trim() || GENRE_TEMPLATES.find((g) => g.id === genre)?.sampleIdea || '',
          genre,
          aspectRatio,
          visualStyle,
          targetDurationSec,
        },
        { generateVideo },
      );
    } finally {
      setBusy(false);
    }
  };

  const handleAspectQuickSwitch = async (nextAspect: AspectRatio) => {
    setAspectRatio(nextAspect);
    await onUpdateProject({
      ...project,
      aspectRatio: nextAspect,
      editConfig: {
        ...project.editConfig,
        subtitleStyle: nextAspect === '9:16' ? 'viral_bold' : 'cinema_clean',
        letterbox239: nextAspect === '16:9',
      },
    });
  };

  const llmBadge = [
    settings.llm.mode === 'offline_template'
      ? '商业模板导演'
      : settings.llm.mode === 'managed_llama_cpp'
        ? 'Qwen3-4B 本地编剧'
        : `外部 LLM`,
    settings.sdLocal.enabled || settings.comfy.enabled ? '本地电影级生图' : '概念画板',
    settings.videoLocal.enabled || settings.comfy.enabled ? '本地 AI 视频生成' : '',
    settings.tts.provider === 'qwen3_tts'
      ? 'Qwen3-TTS 1.7B 情感配音'
      : settings.tts.provider === 'sherpa_onnx'
        ? 'Kokoro 中文配音'
        : 'Windows 离线语音',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="station-scroll">
      <div className="section-header">
        <div>
          <h2 className="section-title">第 1 站 · 灵感立项与商业题材导演</h2>
          <p className="section-sub">
            挑一个爆款题材或粘贴小说/创意，AI 导演自动拆解「黄金3秒钩子 + 视觉圣经 + 结构化分镜」
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="pill-badge pill-amber">{llmBadge}</span>
          <button type="button" className="btn btn-amber" onClick={onGoNext}>
            进入视觉圣经与定妆 <ArrowRight size={14} />
          </button>
        </div>
      </div>

      <div className="concept-grid">
        {/* Left: Genre Templates */}
        <div className="card">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 12,
            }}
          >
            <span style={{ fontWeight: 700, fontSize: 14 }}>
              <Flame size={15} color="#e5a93c" style={{ verticalAlign: -2, marginRight: 6 }} />
              商业爆款题材模板库
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>点击模板自动填充爆款结构</span>
          </div>

          <div className="genre-grid">
            {GENRE_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className={`genre-card ${genre === tpl.id ? 'selected' : ''}`}
                onClick={() => handleSelectGenre(tpl.id)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <strong style={{ fontSize: 13 }}>{tpl.name}</strong>
                  <span className="pill-badge pill-amber" style={{ fontSize: 10 }}>
                    {tpl.recommendedAspect} · {tpl.badge}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 6 }}>
                  {tpl.description}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Right: Story Input & Style Controls */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 220px', gap: 12 }}>
            <div>
              <label className="field-label">短剧 / 影片名称</label>
              <input
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：《隐龙归来：天价拍卖会》"
              />
            </div>

            <div>
              <label className="field-label">成片画幅（随时可切）</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <button
                  type="button"
                  className={`choice-chip ${aspectRatio === '9:16' ? 'active' : ''}`}
                  onClick={() => handleAspectQuickSwitch('9:16')}
                >
                  9:16 竖屏短剧
                </button>
                <button
                  type="button"
                  className={`choice-chip ${aspectRatio === '16:9' ? 'active' : ''}`}
                  onClick={() => handleAspectQuickSwitch('16:9')}
                >
                  16:9 横屏影视
                </button>
              </div>
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label className="field-label">故事灵感 / 小说片段（越具体越精彩）</label>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  const tpl = GENRE_TEMPLATES.find((g) => g.id === genre);
                  if (tpl) {
                    setTitle(tpl.sampleTitle);
                    setIdea(tpl.sampleIdea);
                  }
                }}
              >
                填入示例创意
              </button>
            </div>
            <textarea
              className="textarea"
              rows={3}
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
              placeholder="用一两句话描述主角是谁、遭遇什么危机/羞辱、如何极限反转……"
            />
          </div>

          <div>
            <label className="field-label">全剧视觉画风（全片统一锁定，防止画面割裂）</label>
            <div className="style-strip">
              {(Object.keys(VISUAL_STYLE_PRESETS) as VisualStyle[]).map((key) => {
                const st = VISUAL_STYLE_PRESETS[key];
                return (
                  <button
                    key={key}
                    type="button"
                    className={`style-chip ${visualStyle === key ? 'selected' : ''}`}
                    onClick={() => setVisualStyle(key)}
                  >
                    <div
                      style={{
                        width: 18,
                        height: 4,
                        borderRadius: 99,
                        background: st.accentColor,
                        marginBottom: 6,
                      }}
                    />
                    <div style={{ fontWeight: 700, fontSize: 11.5 }}>{st.name}</div>
                    <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>{st.tag}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="field-label" style={{ margin: 0 }}>目标节奏时长：</span>
              {[25, 45, 60, 120].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  className={`choice-chip ${targetDurationSec === sec ? 'active' : ''}`}
                  style={{ padding: '4px 10px' }}
                  onClick={() => setTargetDurationSec(sec)}
                >
                  {sec}s
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 }}>
              {(settings.videoLocal.enabled || settings.comfy.enabled) && (
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12,
                    color: generateVideo ? '#6ee7a0' : 'var(--text-secondary)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={generateVideo}
                    onChange={(e) => setGenerateVideo(e.target.checked)}
                  />
                  生成 AI 视频（可逐镜重生成并进入剪辑合成）
                </label>
              )}
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={handleGenerate}
                >
                  <Wand2 size={14} />
                  {busy ? '生成中...' : '生成剧本与圣经'}
                </button>
                <button
                  type="button"
                  className="btn btn-amber"
                  disabled={busy}
                  onClick={handleAutoProduce}
                  style={{ padding: '10px 16px' }}
                >
                  <Sparkles size={15} />
                  {busy
                    ? '全自动制片中...'
                    : generateVideo
                      ? '一键全自动出片（定妆+分镜+动画视频+配音）'
                      : '一键全自动出片（定妆+静态分镜+配音）'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom: Commercial Pacing Radar */}
      <div className="card" style={{ marginBottom: 16 }}>
        <audio ref={audioRef} hidden />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Sparkles size={16} color="#e5a93c" />
            <div>
              <strong style={{ fontSize: 14 }}>商业爆款节奏体检</strong>
              <span style={{ marginLeft: 10, color: 'var(--text-secondary)', fontSize: 12 }}>
                {project.scriptSummary}
              </span>
            </div>
          </div>
          <span className={`pill-badge ${pacing.score >= 80 ? 'pill-green' : 'pill-amber'}`}>
            商业评分 {pacing.score}/100 · {project.shots.length} 镜 · 总长 {pacing.totalDurationSec}s
          </span>
        </div>

        <div className="pacing-bar">
          {pacing.checks.map((c) => (
            <div key={c.id} className={`pacing-cell ${c.passed ? 'ok' : ''}`}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 12 }}>
                {c.passed ? (
                  <CheckCircle2 size={13} color="#2ecc71" />
                ) : (
                  <AlertCircle size={13} color="#e5a93c" />
                )}
                <span>{c.label}</span>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 5 }}>{c.detail}</div>
            </div>
          ))}
        </div>
      </div>

      {/* AI Script Doctor & Single-Line Quick Edit */}
      <div className="card" style={{ marginBottom: 16, display: 'grid', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Wand2 size={15} color="#e5a93c" />
            <strong style={{ fontSize: 14 }}>AI 剧本 / 台词高效介入修改（保留已有定妆与视频）</strong>
            <span className="pill-badge pill-amber mono" style={{ fontSize: 10.5 }}>
              S{activeSeason.seasonNumber}·E{activeEpisode.episodeNumber} {activeEpisode.title}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {repairNotice && (
              <span className="pill-badge pill-green" style={{ fontSize: 11 }}>
                {repairNotice}
              </span>
            )}
            <button
              type="button"
              className="btn btn-sm"
              title="自动修正多人对话错配到同一角色的问题，并清除台词中残留的（低声）/(震惊)等括号提示"
              onClick={async () => {
                const res = repairCollapsedSpeakersAcrossShots(project.shots, project.characters);
                if (res.fixedCount > 0) {
                  await onUpdateProject({ ...project, shots: res.shots });
                  setShowQuickScript(true);
                  setRepairNotice(`已自动校正 ${res.fixedCount} 处说话人/括号提示`);
                } else {
                  setRepairNotice('当前各镜说话人与台词无异常');
                }
              }}
            >
              <Sparkles size={12} /> 一键校正说话人与去括号
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setShowQuickScript((v) => !v)}
            >
              {showQuickScript ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              {showQuickScript ? '收起逐镜台词快编表' : `展开逐镜台词快编表 (${project.shots.length})`}
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="input"
            placeholder="用一句话让 AI 修改本集剧本或台词（例：把第2镜和第5镜台词改得更狠戾、第3镜由主角自己说出）"
            value={scriptEditInput}
            onChange={(e) => setScriptEditInput(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-amber"
            disabled={!scriptEditInput.trim() || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onAiEditScript(scriptEditInput);
                setScriptEditInput('');
                setShowQuickScript(true);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Sparkles size={13} /> AI 改写剧本与台词
          </button>
        </div>

        {showQuickScript && (
          <div style={{ display: 'grid', gap: 8 }}>
            {project.shots.map((shot) => {
              const lines = getShotDialogueLines(shot);
              const applyLines = (nextLines: ShotDialogueLine[]) => {
                onUpdateProject({
                  ...project,
                  shots: project.shots.map((s) =>
                    s.id !== shot.id ? s : syncShotDialogueFields(s, nextLines),
                  ),
                });
              };
              return (
                <div
                  key={shot.id}
                  className="card-inner"
                  style={{ display: 'grid', gap: 6, padding: '8px 10px' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="mono pill-badge pill-amber" style={{ fontSize: 10.5 }}>
                        #{shot.index} · {shot.durationSec.toFixed(1)}s
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>{shot.title}</span>
                      {shot.extrasDescription && (
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          · 群演：{shot.extrasDescription}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={lines.length >= 3}
                        onClick={() => {
                          const prevSid = lines[lines.length - 1]?.speakerId;
                          const nextCh =
                            project.characters.find((c) => c.id !== prevSid) ??
                            project.characters[0];
                          applyLines([
                            ...lines,
                            {
                              id: `dl_${Date.now().toString(36)}_${lines.length + 1}`,
                              speakerId: nextCh?.id ?? 'narrator',
                              speakerName: nextCh?.name ?? '旁白',
                              text: '',
                              emotion: nextCh?.voice.defaultEmotion ?? 'neutral',
                            },
                          ]);
                        }}
                      >
                        <Plus size={11} /> 加一句 ({lines.length}/3)
                      </button>
                      {project.shots.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          title="删除本条分镜与台词"
                          onClick={() => {
                            const rest = project.shots
                              .filter((s) => s.id !== shot.id)
                              .map((s, idx) => ({ ...s, index: idx + 1 }));
                            onUpdateProject({ ...project, shots: rest });
                          }}
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  </div>

                  {lines.length === 0 ? (
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      纯画面空镜（可点右上「+ 加一句」插入对白）
                    </div>
                  ) : (
                    lines.map((line, lIdx) => (
                      <div
                        key={line.id}
                        style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                      >
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', width: 32 }}>
                          L{lIdx + 1}
                        </span>
                        <select
                          className="select"
                          style={{ width: 124, padding: '4px 6px', fontSize: 11.5 }}
                          value={line.speakerId}
                          onChange={(e) => {
                            const ch = project.characters.find((c) => c.id === e.target.value);
                            applyLines(
                              lines.map((l) =>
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
                          {project.characters.map((c) => {
                            const lk = resolveCharacterLockedVoice(c);
                            return (
                              <option key={c.id} value={c.id}>
                                {c.name} ({lk.gender === 'male' ? '男' : '女'})
                              </option>
                            );
                          })}
                          <option value="narrator">旁白</option>
                        </select>
                        <input
                          className="input"
                          style={{ flex: 1, padding: '4px 8px', fontSize: 12 }}
                          placeholder="输入纯中文台词（修改后可点右侧重配此句）"
                          value={line.text}
                          onChange={(e) =>
                            applyLines(
                              lines.map((l) =>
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
                                audioRef.current.play().catch(() => {});
                              }
                            }}
                          >
                            <Play size={11} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!line.text.trim() || busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await onSynthShotVoice(shot.id, line.id);
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          <Volume2 size={11} /> 重配本句
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          title="移除这一句台词"
                          onClick={() => applyLines(lines.filter((l) => l.id !== line.id))}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Season & Episode Automated Studio */}
      <div className="card" style={{ display: 'grid', gap: 12 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Layers size={16} color="#e5a93c" />
            <div>
              <strong style={{ fontSize: 14 }}>全剧季 / 集自动化工厂（一部工程统管多季多集 · 全剧共享角色与场景）</strong>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                按「第几季 × 多少集」在当前工程内直接规划与切换，不再产生重复分集工程，全局角色与场景跨季跨集共享
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
              第
              <input
                type="number"
                min={1}
                max={20}
                className="input mono"
                style={{ width: 54, padding: '4px 6px', textAlign: 'center' }}
                value={seasonNumber}
                onChange={(e) => setSeasonNumber(Math.max(1, Number(e.target.value) || 1))}
              />
              季
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
              共
              <input
                type="number"
                min={1}
                max={30}
                className="input mono"
                style={{ width: 58, padding: '4px 6px', textAlign: 'center' }}
                value={totalEpisodes}
                onChange={(e) =>
                  setTotalEpisodes(Math.max(1, Math.min(30, Number(e.target.value) || 6)))
                }
              />
              集
            </label>
            {[3, 6, 10, 20].map((cnt) => (
              <button
                key={cnt}
                type="button"
                className={`choice-chip ${totalEpisodes === cnt ? 'active' : ''}`}
                style={{ padding: '4px 8px' }}
                onClick={() => setTotalEpisodes(cnt)}
              >
                {cnt}集
              </button>
            ))}
            <button
              type="button"
              className="btn btn-sm btn-amber"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onPlanSeason({ seasonNumber, totalEpisodes, premise: idea });
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Sparkles size={12} /> AI 规划第 {seasonNumber} 季 ({totalEpisodes} 集)
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={busy}
              onClick={() => onUpdateProject(addEpisodeToSeason(project, activeSeason.id))}
            >
              <Plus size={12} /> 手动加一集
            </button>
            {!confirmDeleteSeason && (
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={busy}
                title="清理本季空白规划或移除本季分集（保留当前剧集工程与全局角色场景）"
                onClick={() => setConfirmDeleteSeason(true)}
              >
                <Trash2 size={12} /> 删除第 {activeSeason.seasonNumber} 季
              </button>
            )}
          </div>
        </div>

        {/* Season Tabs inside Single Project */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span className="field-label" style={{ margin: 0 }}>全剧季列表：</span>
          {seasons.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`choice-chip ${s.id === activeSeason.id ? 'active' : ''}`}
              style={{ padding: '4px 10px' }}
              disabled={busy}
              onClick={() => {
                if (s.id !== activeSeason.id && s.episodes[0]) {
                  onSelectEpisode(s.id, s.episodes[0].id);
                }
              }}
            >
              第 {s.seasonNumber} 季 ({s.episodes.length}集)
            </button>
          ))}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            onClick={() => onUpdateProject(addSeasonToProject(project))}
          >
            <Plus size={12} /> 新增第 {seasons.reduce((m, s) => Math.max(m, s.seasonNumber), 0) + 1} 季
          </button>
        </div>

        {confirmDeleteSeason && (
          <div
            className="card-inner"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              borderColor: 'var(--danger-border, #7f1d1d)',
            }}
          >
            <span style={{ fontSize: 12, color: '#fca5a5' }}>
              确认处理「第 {activeSeason.seasonNumber} 季」？（共 {activeSeason.episodes.length} 集，不会删除本剧工程及全局角色/场景）
            </span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onDeleteSeason(activeSeason.seasonNumber, false);
                    setConfirmDeleteSeason(false);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                仅清理未制作空白规划（保留已有集）
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onDeleteSeason(activeSeason.seasonNumber, true);
                    setConfirmDeleteSeason(false);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Trash2 size={12} /> 删除本季全部分集（保留全局角色场景）
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setConfirmDeleteSeason(false)}
              >
                取消
              </button>
            </div>
          </div>
        )}

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
            paddingTop: 4,
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="field-label" style={{ margin: 0 }}>批量制片档位：</span>
            {[
              { id: 'script_only' as const, label: '仅规划各集分镜剧本' },
              { id: 'keyframes_and_voice' as const, label: '剧本 + 锁脸分镜图 + 普通话配音' },
              { id: 'full_video' as const, label: '全自动含 14B 动画视频 + 成片' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                className={`choice-chip ${batchMode === m.id ? 'active' : ''}`}
                style={{ padding: '4px 10px' }}
                onClick={() => setBatchMode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onBatchProduceSeason({
                  seasonNumber,
                  startEpisode: 1,
                  endEpisode: totalEpisodes,
                  totalEpisodes,
                  autoProduceMode: batchMode,
                });
              } finally {
                setBusy(false);
              }
            }}
          >
            <Wand2 size={12} /> 一键批量生成第 {seasonNumber} 季（第 1–{totalEpisodes} 集）
          </button>
        </div>

        {activeSeason.episodes.length > 0 && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
              gap: 10,
            }}
          >
            {activeSeason.episodes.map((ep) => {
              const isActiveEp = ep.id === activeEpisode.id;
              return (
                <div
                  key={ep.id}
                  className="card-inner"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    borderColor: isActiveEp ? 'var(--amber-border)' : undefined,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <strong style={{ fontSize: 12.5 }}>
                      S{activeSeason.seasonNumber}·E{ep.episodeNumber} {ep.title}
                    </strong>
                    <span
                      className={`pill-badge ${ep.status === 'produced' ? 'pill-green' : ep.status === 'drafted' ? 'pill-amber' : ''}`}
                      style={{ fontSize: 10 }}
                    >
                      {ep.status === 'produced' ? '已出片' : ep.status === 'drafted' ? '已立项' : '待生成'}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {ep.scenes.length} 场 · {ep.shots.length} 镜 · {ep.locationIds.length} 场景
                  </div>
                  {ep.hookSummary && (
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{ep.hookSummary}</div>
                  )}
                  {ep.cliffhanger && (
                    <div style={{ fontSize: 11, color: '#f2bc57' }}>集尾悬念：{ep.cliffhanger}</div>
                  )}
                  <div style={{ display: 'flex', gap: 6, marginTop: 'auto', paddingTop: 4 }}>
                    <button
                      type="button"
                      className={`btn btn-sm ${isActiveEp ? 'btn-amber' : ''}`}
                      disabled={busy}
                      onClick={() => onSelectEpisode(activeSeason.id, ep.id)}
                    >
                      {isActiveEp ? '当前正在编辑' : '切换到本集'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await onGenerateEpisode({
                            seasonNumber: activeSeason.seasonNumber,
                            episodeNumber: ep.episodeNumber,
                            totalEpisodes: Math.max(totalEpisodes, activeSeason.episodes.length),
                            episodeTitle: ep.title,
                            episodeIdea: ep.hookSummary,
                            autoProduceMode: batchMode,
                          });
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <Sparkles size={11} /> {ep.shots.length > 0 ? '重算本集' : '生成本集'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={busy}
                      title="删除本集"
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await onDeleteEpisode(activeSeason.seasonNumber, ep.episodeNumber);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <Trash2 size={11} /> 删除
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
