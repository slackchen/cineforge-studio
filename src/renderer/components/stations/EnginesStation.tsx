import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  Volume2,
  Zap,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatBytesGiB } from '../../../shared/h3RuntimeCatalog';
import { QWEN3_TTS_SPEAKERS, RECOMMENDED_16GB_MODELS } from '../../../shared/presets';
import type {
  ComfyCapabilities,
  EngineSettings,
  FfmpegStatus,
  GpuStatus,
  H3RuntimeInstallStatus,
} from '../../../shared/types';

interface EnginesStationProps {
  settings: EngineSettings;
  gpuStatus: GpuStatus | null;
  onSaveSettings: (next: EngineSettings) => Promise<EngineSettings>;
  onRefreshGpu: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function EnginesStation({
  settings,
  gpuStatus,
  onSaveSettings,
  onRefreshGpu,
  onNotify,
}: EnginesStationProps) {
  const [draft, setDraft] = useState<EngineSettings>(settings);
  const [ffmpegStatus, setFfmpegStatus] = useState<FfmpegStatus | null>(null);
  const [comfyCaps, setComfyCaps] = useState<ComfyCapabilities | null>(null);
  const [h3Status, setH3Status] = useState<H3RuntimeInstallStatus | null>(null);
  const [h3Mirror, setH3Mirror] = useState<'cn_mirror' | 'official'>('cn_mirror');
  const [includeSherpaAsr, setIncludeSherpaAsr] = useState(true);
  const [includeStableAudio, setIncludeStableAudio] = useState(false);
  const [includeRef2va, setIncludeRef2va] = useState(false);
  const [showH3ModelList, setShowH3ModelList] = useState(false);
  const [winVoices, setWinVoices] = useState<Array<{ name: string; culture: string; gender: string }>>([]);
  const [testSpeaker, setTestSpeaker] = useState<string>('cn_hero_young');
  const [sdPreviewUrl, setSdPreviewUrl] = useState<string>('');
  const [busy, setBusy] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const refreshH3Status = async () => {
    try {
      const status = await window.cineforge.getH3RuntimeStatus();
      setH3Status(status);
    } catch {
      // ignore initial probe error
    }
  };

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    window.cineforge.getFfmpegStatus().then(setFfmpegStatus).catch(() => {});
    window.cineforge.listWindowsVoices().then(setWinVoices).catch(() => {});
    refreshH3Status();
  }, []);

  const handleInstallH3Runtime = async () => {
    setBusy('h3_install');
    try {
      await persist(draft);
      const res = await window.cineforge.installH3Runtime({
        mirror: h3Mirror,
        includeSherpaAsr,
        includeStableAudio,
        includeRef2va,
      });
      setH3Status(res.status);
      const refreshedSettings = await window.cineforge.getSettings();
      setDraft(refreshedSettings);
      await onSaveSettings(refreshedSettings);
      const summary = `新装 ${res.completed.length} 项，跳过已就绪 ${res.skipped.length} 项`;
      if (res.warnings.length > 0) {
        onNotify(`部署完成（${summary}），警告：${res.warnings[0]}`, true);
      } else {
        onNotify(`H3 + Qwen-Image 2.1 部署完成！${summary}`);
      }
    } catch (err) {
      await refreshH3Status();
      onNotify(err instanceof Error ? err.message : '一键部署未完成', true);
    } finally {
      setBusy(null);
    }
  };

  const handleStartComfyAndCheck = async () => {
    setBusy('comfy_start');
    try {
      await persist(draft);
      const st = await window.cineforge.startComfyRuntime();
      const caps = await window.cineforge.inspectComfy();
      setComfyCaps(caps);
      await refreshH3Status();
      if (st.reachable || caps.reachable) {
        onNotify(`ComfyUI 已启动并连通（${caps.url}）`);
      } else {
        onNotify(st.error || caps.error || 'ComfyUI 启动失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '启动 ComfyUI 失败', true);
    } finally {
      setBusy(null);
    }
  };

  const persist = async (next: EngineSettings) => {
    setDraft(next);
    await onSaveSettings(next);
  };

  const updateH3 = (patch: Partial<EngineSettings['comfy']['h3']>) =>
    persist({
      ...draft,
      comfy: { ...draft.comfy, h3: { ...draft.comfy.h3, ...patch } },
    });

  const handleInspectComfy = async () => {
    setBusy('comfy');
    try {
      await persist(draft);
      const caps = await window.cineforge.inspectComfy();
      setComfyCaps(caps);
      if (caps.reachable) {
        onNotify(
          `ComfyUI 已连通！检测到 ${caps.checkpoints.length} 个主模型、${caps.unets.length} 个 UNET`,
        );
      } else {
        onNotify(`未能连接 ComfyUI：${caps.error || '请确认已启动 ComfyUI'}`, true);
      }
    } finally {
      setBusy(null);
    }
  };

  const handleTestTts = async () => {
    setBusy('tts');
    try {
      await persist(draft);
      const res = await window.cineforge.testTtsPreview(
        '从现在起，周氏的百亿项目，全线撤资！',
        { speakerId: testSpeaker, rate: 1.0, defaultEmotion: 'angry' },
      );
      if (audioRef.current) {
        audioRef.current.src = res.audioDataUrl;
        await audioRef.current.play();
      }
      onNotify(`试听成功（时长 ${res.durationSec.toFixed(1)}s）`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'TTS 测试失败', true);
    } finally {
      setBusy(null);
    }
  };

  const vramPct =
    gpuStatus?.available && gpuStatus.vramTotalMB > 0
      ? Math.round((gpuStatus.vramUsedMB / gpuStatus.vramTotalMB) * 100)
      : 0;

  return (
    <div className="station-scroll">
      <audio ref={audioRef} hidden />

      <div className="section-header">
        <div>
          <h2 className="section-title">第 5 站 · 本地开源推理引擎指挥中心</h2>
          <p className="section-sub">
            整合 2026 最精简纯本地桌面开源组合：llama.cpp 编剧 + ComfyUI 锁脸生图视频 + Sherpa-ONNX / IndexTTS 配音 + FFmpeg NVENC
          </p>
        </div>
        <button type="button" className="btn" onClick={onRefreshGpu}>
          <RefreshCw size={14} /> 刷新硬件状态
        </button>
      </div>

      {/* GPU & VRAM Handoff Telemetry */}
      <div className="card" style={{ marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 18 }}>
        <div style={{ flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Cpu size={18} color="#e5a93c" />
            <strong style={{ fontSize: 14 }}>
              {gpuStatus?.available ? gpuStatus.name : '未检测到 NVIDIA GPU'}
            </strong>
            {gpuStatus?.available && (
              <span className="pill-badge pill-green mono">
                {gpuStatus.vramUsedMB} / {gpuStatus.vramTotalMB} MB ({vramPct}%)
              </span>
            )}
          </div>
          <div className="progress-track" style={{ width: '100%', maxWidth: 460, marginTop: 10 }}>
            <div className="progress-fill" style={{ width: `${Math.max(3, vramPct)}%` }} />
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={draft.autoVramHandoff}
              onChange={(e) => persist({ ...draft, autoVramHandoff: e.target.checked })}
            />
            <span>
              <strong>16GB 自动显存接力防爆</strong>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                跑分镜生图/视频前自动释放 LLM 显存
              </div>
            </span>
          </label>

          <button
            type="button"
            className="btn btn-sm"
            onClick={async () => {
              const dir = await window.cineforge.pickDirectory('选择工程存储根目录');
              if (dir) await persist({ ...draft, workspaceDir: dir });
            }}
          >
            <FolderOpen size={13} /> 工程目录
          </button>
        </div>
      </div>

      {/* One-Click H3 + Qwen-Image 2.1 + ComfyUI Runtime Installer */}
      <div
        className="card"
        style={{
          marginBottom: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          borderColor: 'rgba(229, 169, 60, 0.35)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Download size={16} color="#e5a93c" />
              <strong style={{ fontSize: 14.5 }}>
                MiniMax H3 + Qwen-Image 2.1 一键环境部署（推荐新流程）
              </strong>
              <span
                className={`pill-badge ${h3Status?.allRequiredReady ? 'pill-green' : 'pill-amber'}`}
              >
                {h3Status?.allRequiredReady ? '核心环境就绪' : '待部署 / 可断点续传'}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
              自动下载 ComfyUI 框架、隔离 Python 3.12 + PyTorch CUDA 12.8、MiniMax H3 与 Qwen-Image 2.1 权重到默认目录（不含旧版 FLUX / Wan）。
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                if (h3Status?.comfyRootPath) {
                  window.cineforge.openPathInShell(h3Status.comfyRootPath);
                }
              }}
              disabled={!h3Status?.comfyRootPath}
            >
              <FolderOpen size={13} /> 打开默认目录
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy === 'h3_install'}
              onClick={refreshH3Status}
            >
              <RefreshCw size={13} /> 刷新状态
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
          <span style={{ color: 'var(--text-secondary)' }}>默认部署位置：</span>
          <code className="mono" style={{ fontSize: 11.5 }}>
            {h3Status?.comfyRootPath || 'runtime/comfyui'}
          </code>
        </div>

        {/* 5 Status Pills */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <span className={`pill-badge ${h3Status?.comfyFrameworkReady && h3Status?.torchReady ? 'pill-green' : 'pill-amber'}`}>
            ComfyUI + PyTorch {h3Status?.comfyFrameworkReady && h3Status?.torchReady ? '✓' : '未就绪'}
          </span>
          <span className={`pill-badge ${h3Status?.h3CoreReady ? 'pill-green' : 'pill-amber'}`}>
            MiniMax H3 核心 (5) {h3Status?.h3CoreReady ? '✓' : '待下载'}
          </span>
          <span className={`pill-badge ${h3Status?.qwenImageReady ? 'pill-green' : 'pill-amber'}`}>
            Qwen-Image 2.1 (3) {h3Status?.qwenImageReady ? '✓' : '待下载'}
          </span>
          <span className={`pill-badge ${h3Status?.sherpaReady ? 'pill-green' : ''}`}>
            SenseVoice 字幕对齐 {h3Status?.sherpaReady ? '✓' : '可选'}
          </span>
          <span className={`pill-badge ${h3Status?.stableAudioReady ? 'pill-green' : ''}`}>
            Stable Audio 3 配乐 {h3Status?.stableAudioReady ? '✓' : '可选'}
          </span>
          <span className={`pill-badge ${h3Status?.h3Ref2vaReady ? 'pill-green' : ''}`}>
            H3 Ref2VA 多参考 {h3Status?.h3Ref2vaReady ? '✓' : '可选'}
          </span>
        </div>

        {/* Controls */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            paddingTop: 4,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: 'var(--text-secondary)' }}>下载源</span>
              <select
                className="select"
                style={{ width: 175, padding: '4px 8px' }}
                value={h3Mirror}
                onChange={(e) => setH3Mirror(e.target.value as 'cn_mirror' | 'official')}
              >
                <option value="cn_mirror">国内加速（ModelScope 优先）</option>
                <option value="official">官方直连（HuggingFace）</option>
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeSherpaAsr}
                onChange={(e) => setIncludeSherpaAsr(e.target.checked)}
              />
              <span>SenseVoice 字幕对齐（~180MB）</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeStableAudio}
                onChange={(e) => setIncludeStableAudio(e.target.checked)}
              />
              <span>Stable Audio 3 配乐（~10GB）</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeRef2va}
                onChange={(e) => setIncludeRef2va(e.target.checked)}
              />
              <span>H3 Ref2VA 多参考（~15GB）</span>
            </label>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy === 'comfy_start' || busy === 'h3_install'}
              onClick={handleStartComfyAndCheck}
            >
              <Play size={13} /> {busy === 'comfy_start' ? '启动检测中...' : '启动 / 检测 ComfyUI'}
            </button>
            <button
              type="button"
              className="btn btn-amber"
              disabled={busy === 'h3_install'}
              onClick={handleInstallH3Runtime}
            >
              <Download size={14} />{' '}
              {busy === 'h3_install' ? '正在部署（可底部取消）...' : '一键下载并部署 H3 / Qwen / ComfyUI'}
            </button>
          </div>
        </div>

        {/* Collapsible per-model list */}
        <div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ paddingLeft: 0 }}
            onClick={() => setShowH3ModelList((v) => !v)}
          >
            {showH3ModelList ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            查看模型文件明细（{h3Status ? `${h3Status.models.filter((m) => m.complete).length}/${h3Status.models.length}` : '0/11'} 已就绪）
          </button>

          {showH3ModelList && h3Status && (
            <div className="card-inner" style={{ marginTop: 8, padding: 10, display: 'grid', gap: 6 }}>
              {h3Status.models.map((m) => (
                <div
                  key={m.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 140px 80px',
                    gap: 10,
                    alignItems: 'center',
                    fontSize: 12,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 500 }}>{m.label}</div>
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                      models/{m.relPath}
                    </div>
                  </div>
                  <div className="mono" style={{ fontSize: 11, textAlign: 'right', color: 'var(--text-secondary)' }}>
                    {formatBytesGiB(m.currentBytes)} / {formatBytesGiB(m.expectedBytes)}
                  </div>
                  <span
                    className={`pill-badge ${
                      m.state === 'complete' ? 'pill-green' : m.state === 'partial' ? 'pill-amber' : ''
                    }`}
                    style={{ justifySelf: 'end' }}
                  >
                    {m.state === 'complete' ? '已完成' : m.state === 'partial' ? '续传中' : '未下载'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="engines-grid" style={{ marginBottom: 18 }}>
        {/* Card 1: llama.cpp / OpenAI-compat */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 14 }}>1. 编剧与导演引擎（llama.cpp / 本地 OpenAI 接口）</strong>
            <span className={`pill-badge ${gpuStatus?.llamaManagedRunning ? 'pill-green' : 'pill-amber'}`}>
              {draft.llm.mode === 'offline_template'
                ? '内置商业模板'
                : gpuStatus?.llamaManagedRunning
                  ? 'llama-server 运行中'
                  : '待命'}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
            {[
              { id: 'offline_template', label: '内置商业模板（零配置）' },
              { id: 'managed_llama_cpp', label: '托管 llama-server' },
              { id: 'external_openai', label: '外部地址 (LM Studio等)' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                className={`choice-chip ${draft.llm.mode === m.id ? 'active' : ''}`}
                onClick={() =>
                  persist({
                    ...draft,
                    llm: { ...draft.llm, mode: m.id as EngineSettings['llm']['mode'] },
                  })
                }
              >
                {m.label}
              </button>
            ))}
          </div>

          {draft.llm.mode === 'managed_llama_cpp' && (
            <div style={{ display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  placeholder="llama-server.exe 路径"
                  value={draft.llm.llamaServerPath}
                  onChange={(e) =>
                    setDraft({ ...draft, llm: { ...draft.llm, llamaServerPath: e.target.value } })
                  }
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    const p = await window.cineforge.pickFile({
                      title: '选择 llama-server.exe',
                      filters: [{ name: '可执行文件', extensions: ['exe'] }],
                    });
                    if (p) await persist({ ...draft, llm: { ...draft.llm, llamaServerPath: p } });
                  }}
                >
                  浏览
                </button>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  placeholder="本地 .gguf 模型路径（推荐 Qwen3-8B/14B-Q4_K_M）"
                  value={draft.llm.modelPath}
                  onChange={(e) =>
                    setDraft({ ...draft, llm: { ...draft.llm, modelPath: e.target.value } })
                  }
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    const p = await window.cineforge.pickFile({
                      title: '选择 GGUF 模型文件',
                      filters: [{ name: 'GGUF 模型', extensions: ['gguf'] }],
                    });
                    if (p) await persist({ ...draft, llm: { ...draft.llm, modelPath: p } });
                  }}
                >
                  浏览
                </button>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm btn-amber"
                  disabled={busy === 'llama'}
                  onClick={async () => {
                    setBusy('llama');
                    try {
                      await persist(draft);
                      const res = await window.cineforge.startLlamaServer();
                      onNotify(res.message, !res.ok);
                      await onRefreshGpu();
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  <Play size={12} /> 启动 llama-server
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={async () => {
                    await window.cineforge.stopLlamaServer();
                    await onRefreshGpu();
                    onNotify('已停止 llama-server 并释放显存');
                  }}
                >
                  <Square size={12} /> 停止释放显存
                </button>
              </div>
            </div>
          )}

          {draft.llm.mode === 'external_openai' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 150px', gap: 8 }}>
              <input
                className="input"
                placeholder="http://127.0.0.1:18080/v1"
                value={draft.llm.externalBaseUrl}
                onChange={(e) =>
                  setDraft({ ...draft, llm: { ...draft.llm, externalBaseUrl: e.target.value } })
                }
              />
              <input
                className="input"
                placeholder="模型名"
                value={draft.llm.externalModel}
                onChange={(e) =>
                  setDraft({ ...draft, llm: { ...draft.llm, externalModel: e.target.value } })
                }
              />
            </div>
          )}

          <div style={{ marginTop: 'auto', display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy === 'test_llm'}
              onClick={async () => {
                setBusy('test_llm');
                try {
                  await persist(draft);
                  const res = await window.cineforge.testLlmConnection();
                  onNotify(res.message, !res.ok);
                } finally {
                  setBusy(null);
                }
              }}
            >
              <Zap size={12} /> 保存并测试 JSON 约束连通性
            </button>
          </div>
        </div>

        {/* Card 2: Built-in sd.cpp FLUX.2-klein Local Visual Engine */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 14 }}>2. 内置 AI 实景生图与锁脸引擎（sd.cpp · FLUX.2-klein 4B）</strong>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={draft.sdLocal.enabled}
                onChange={(e) =>
                  persist({ ...draft, sdLocal: { ...draft.sdLocal, enabled: e.target.checked } })
                }
              />
              <span className={`pill-badge ${draft.sdLocal.enabled ? 'pill-green' : ''}`}>
                {draft.sdLocal.enabled ? '已就绪 (推荐默认)' : '已关闭'}
              </span>
            </label>
          </div>

          <div style={{ display: 'grid', gap: 6 }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="input"
                placeholder="sd-cli.exe 路径"
                value={draft.sdLocal.sdCliPath}
                onChange={(e) =>
                  setDraft({ ...draft, sdLocal: { ...draft.sdLocal, sdCliPath: e.target.value } })
                }
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  const p = await window.cineforge.pickFile({
                    title: '选择 sd-cli.exe',
                    filters: [{ name: '可执行文件', extensions: ['exe'] }],
                  });
                  if (p) await persist({ ...draft, sdLocal: { ...draft.sdLocal, sdCliPath: p } });
                }}
              >
                浏览
              </button>
            </div>
            <input
              className="input"
              placeholder="flux-2-klein-4b-Q4_0.gguf 模型路径"
              value={draft.sdLocal.diffusionModelPath}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  sdLocal: { ...draft.sdLocal, diffusionModelPath: e.target.value },
                })
              }
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <input
                className="input"
                placeholder="Qwen3-4B 文本编码器 .gguf"
                value={draft.sdLocal.llmEncoderPath}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    sdLocal: { ...draft.sdLocal, llmEncoderPath: e.target.value },
                  })
                }
              />
              <input
                className="input"
                placeholder="flux2-vae.safetensors 路径"
                value={draft.sdLocal.vaePath}
                onChange={(e) =>
                  setDraft({ ...draft, sdLocal: { ...draft.sdLocal, vaePath: e.target.value } })
                }
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12 }}>
              <input
                type="checkbox"
                checked={draft.sdLocal.useRefLock}
                onChange={(e) =>
                  persist({ ...draft, sdLocal: { ...draft.sdLocal, useRefLock: e.target.checked } })
                }
              />
              启用原生参考图锁脸 (-r 角色定妆照/场景照)
            </label>

            <button
              type="button"
              className="btn btn-sm btn-amber"
              disabled={busy === 'sd_test'}
              onClick={async () => {
                setBusy('sd_test');
                try {
                  await persist(draft);
                  const res = await window.cineforge.testSdLocalImage();
                  setSdPreviewUrl(res.imageDataUrl);
                  onNotify(`FLUX.2 真实 AI 测试生图成功（耗时 ${(res.durationMs / 1000).toFixed(1)}s）`);
                } catch (err) {
                  onNotify(err instanceof Error ? err.message : 'AI 生图测试失败', true);
                } finally {
                  setBusy(null);
                }
              }}
            >
              <Sparkles size={12} /> {busy === 'sd_test' ? '出图中...' : '一键生成测试人像'}
            </button>
          </div>

          {sdPreviewUrl && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <img
                src={sdPreviewUrl}
                alt="FLUX.2 测试出图"
                style={{ width: 64, height: 80, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--amber-border)' }}
              />
              <span style={{ fontSize: 11.5, color: '#6ee7a0' }}>
                ✓ 本地 GPU AI 生图管线验证通过！可前往立项室或视觉圣经批量出图。
              </span>
            </div>
          )}
        </div>

        {/* Card 3: Built-in sd.cpp Wan2.2-I2V Local Video Engine */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 14 }}>3. 内置 AI 剧集动画引擎（sd.cpp · Wan2.2-I2V-A14B 图生视频）</strong>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={draft.videoLocal.enabled}
                onChange={(e) =>
                  persist({
                    ...draft,
                    videoLocal: { ...draft.videoLocal, enabled: e.target.checked },
                  })
                }
              />
              <span className={`pill-badge ${draft.videoLocal.enabled ? 'pill-green' : ''}`}>
                {draft.videoLocal.enabled ? '已就绪 (推荐默认)' : '已关闭'}
              </span>
            </label>
          </div>

          <div style={{ display: 'grid', gap: 6 }}>
            <input
              className="input"
              placeholder="LowNoise 视频模型路径 (Wan2.2-I2V-A14B-LowNoise-Q4_K_S.gguf)"
              value={draft.videoLocal.diffusionModelPath}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  videoLocal: { ...draft.videoLocal, diffusionModelPath: e.target.value },
                })
              }
            />
            <input
              className="input"
              placeholder="HighNoise 双专家模型路径 (Wan2.2-I2V-A14B-HighNoise-Q4_K_S.gguf)"
              value={draft.videoLocal.highNoiseModelPath}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  videoLocal: { ...draft.videoLocal, highNoiseModelPath: e.target.value },
                })
              }
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <input
                className="input"
                placeholder="umt5-xxl-encoder-Q4_K_M.gguf 文本编码器"
                value={draft.videoLocal.t5EncoderPath}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    videoLocal: { ...draft.videoLocal, t5EncoderPath: e.target.value },
                  })
                }
              />
              <input
                className="input"
                placeholder="wan_2.1_vae.safetensors 路径"
                value={draft.videoLocal.vaePath}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    videoLocal: { ...draft.videoLocal, vaePath: e.target.value },
                  })
                }
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label className="field-label">视频采样档位</label>
              <select
                className="select"
                value={draft.videoLocal.preset}
                onChange={(e) => {
                  const preset = e.target.value as EngineSettings['videoLocal']['preset'];
                  persist({
                    ...draft,
                    videoLocal: {
                      ...draft.videoLocal,
                      preset,
                      steps: preset === 'wan22_i2v_a14b_4step' ? 4 : preset === 'fastwan_3step' ? 3 : 20,
                      highNoiseSteps: preset === 'wan22_i2v_a14b_4step' ? 2 : 0,
                      cfgScale: preset === 'wan22_standard' ? 5.0 : 1.0,
                    },
                  });
                }}
              >
                <option value="wan22_i2v_a14b_4step">Wan2.2-I2V-A14B 双专家 4步高质 (推荐)</option>
                <option value="fastwan_3step">FastWan2.2 5B 极速预览</option>
                <option value="wan22_standard">Wan2.2 标准 20 步</option>
              </select>
            </div>
            <div>
              <label className="field-label">单镜默认动态帧数</label>
              <select
                className="select"
                value={draft.videoLocal.defaultFrames}
                onChange={(e) =>
                  persist({
                    ...draft,
                    videoLocal: {
                      ...draft.videoLocal,
                      defaultFrames: Number.parseInt(e.target.value, 10) || 65,
                    },
                  })
                }
              >
                <option value={49}>49 帧 (约 3.1s · 较快)</option>
                <option value={65}>65 帧 (约 4.1s · 推荐)</option>
                <option value={81}>81 帧 (约 5.1s · 完整动作)</option>
              </select>
            </div>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12 }}>
            <input
              type="checkbox"
              checked={draft.videoLocal.offloadToCpu}
              onChange={(e) =>
                persist({
                  ...draft,
                  videoLocal: { ...draft.videoLocal, offloadToCpu: e.target.checked },
                })
              }
            />
            启用 CPU 权重自动换页与 VAE 分块（16GB 显存稳跑 14B MoE 电影级视频）
          </label>

          <div
            className="card-inner"
            style={{
              display: 'grid',
              gap: 6,
              padding: 10,
              border: '1px solid rgba(229,169,60,0.28)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12.5, fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={Boolean(draft.videoLocal.s2vEnabled)}
                  onChange={(e) =>
                    persist({
                      ...draft,
                      videoLocal: { ...draft.videoLocal, s2vEnabled: e.target.checked },
                    })
                  }
                />
                音画对口型驱动（Wan2.2-S2V-14B · 有台词分镜自动同步嘴型与表情）
              </label>
              <span
                className={`pill-badge ${
                  draft.videoLocal.s2vEnabled &&
                  draft.videoLocal.s2vModelPath &&
                  draft.videoLocal.audioEncoderPath
                    ? 'pill-green'
                    : ''
                }`}
              >
                {draft.videoLocal.s2vModelPath && draft.videoLocal.audioEncoderPath ? '已就绪' : '待下载模型'}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <input
                className="input"
                style={{ fontSize: 11 }}
                placeholder="Wan2.2-S2V-14B-Q4_K_S.gguf 模型路径"
                value={draft.videoLocal.s2vModelPath ?? ''}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    videoLocal: { ...draft.videoLocal, s2vModelPath: e.target.value },
                  })
                }
              />
              <input
                className="input"
                style={{ fontSize: 11 }}
                placeholder="wav2vec2 音频编码器 .safetensors 路径"
                value={draft.videoLocal.audioEncoderPath ?? ''}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    videoLocal: { ...draft.videoLocal, audioEncoderPath: e.target.value },
                  })
                }
              />
            </div>
          </div>
        </div>

        {/* Card 4: ComfyUI Advanced Video / Custom Workflow */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 14 }}>核心视频与图像引擎（ComfyUI · MiniMax H3 / Qwen-Image 2.1）</strong>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={draft.comfy.enabled}
                onChange={(e) =>
                  persist({ ...draft, comfy: { ...draft.comfy, enabled: e.target.checked } })
                }
              />
              <span style={{ color: draft.comfy.enabled ? '#6ee7a0' : 'var(--text-secondary)' }}>
                {draft.comfy.enabled ? '已启用' : '未启用（使用概念画板）'}
              </span>
            </label>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="input"
              value={draft.comfy.baseUrl}
              onChange={(e) =>
                setDraft({ ...draft, comfy: { ...draft.comfy, baseUrl: e.target.value } })
              }
              placeholder="http://127.0.0.1:8188"
            />
            <button
              type="button"
              className="btn btn-sm btn-amber"
              disabled={busy === 'comfy'}
              onClick={handleInspectComfy}
            >
              <RefreshCw size={12} /> 自动扫描模型与节点
            </button>
          </div>

          {comfyCaps && (
            <div className="card-inner" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', padding: 9 }}>
              <span className={`pill-badge ${comfyCaps.reachable ? 'pill-green' : 'pill-amber'}`}>
                {comfyCaps.reachable ? '连接正常' : '未连接'}
              </span>
              <span className={`pill-badge ${comfyCaps.hasFlux ? 'pill-green' : ''}`}>
                FLUX FP8 {comfyCaps.hasFlux ? '✓' : '—'}
              </span>
              <span className={`pill-badge ${comfyCaps.hasPulid || comfyCaps.hasKontext ? 'pill-green' : ''}`}>
                PuLID/Kontext 锁脸 {comfyCaps.hasPulid || comfyCaps.hasKontext ? '✓' : '—'}
              </span>
              <span className={`pill-badge ${comfyCaps.hasMiniMaxH3 ? 'pill-green' : ''}`}>
                MiniMax H3 {comfyCaps.hasMiniMaxH3 ? '✓' : '—'}
              </span>
              <span className={`pill-badge ${comfyCaps.hasQwenImage21 ? 'pill-green' : ''}`}>
                Qwen2.1 设定图 {comfyCaps.hasQwenImage21 ? '✓' : '—'}
              </span>
              <span className={`pill-badge ${comfyCaps.hasWanVideo || comfyCaps.hasLtxVideo ? 'pill-green' : ''}`}>
                Wan2.2/LTX 视频 {comfyCaps.hasWanVideo || comfyCaps.hasLtxVideo ? '✓' : '—'}
              </span>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label className="field-label">生图工作流档位</label>
              <select
                className="select"
                value={draft.comfy.imageProfile}
                onChange={(e) =>
                  persist({
                    ...draft,
                    comfy: {
                      ...draft.comfy,
                      imageProfile: e.target.value as EngineSettings['comfy']['imageProfile'],
                    },
                  })
                }
              >
                <option value="auto">自动匹配 (Qwen2.1 / FLUX / Z-Image / SDXL)</option>
                <option value="qwen_image21">Qwen-Image 2.1 专业设定/编辑</option>
                <option value="flux_fp8">FLUX.1/2 FP8 电影生图</option>
                <option value="z_image_turbo">Z-Image-Turbo 极速生图</option>
                <option value="sdxl">SDXL 通用大模型</option>
                <option value="custom">自定义 API JSON 工作流</option>
              </select>
            </div>
            <div>
              <label className="field-label">视频工作流档位</label>
              <select
                className="select"
                value={draft.comfy.videoProfile}
                onChange={(e) =>
                  persist({
                    ...draft,
                    comfy: {
                      ...draft.comfy,
                      videoProfile: e.target.value as EngineSettings['comfy']['videoProfile'],
                    },
                  })
                }
              >
                <option value="auto">自动匹配 (MiniMax H3 / Wan 2.2 / LTX-2)</option>
                <option value="minimax_h3">MiniMax H3 I2V/R2V（短剧新工作流）</option>
                <option value="wan22_ti2v_5b">Wan 2.2 TI2V-5B (16G 备选)</option>
                <option value="wan22_i2v_fp8">Wan 2.2 I2V-14B FP8</option>
                <option value="ltx2_i2v">LTX-2 / LTX-2.5 I2V</option>
                <option value="custom">自定义视频 API JSON</option>
              </select>
            </div>
          </div>

          <div className="card-inner" style={{ display: 'grid', gap: 9, padding: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 650, fontSize: 13 }}>MiniMax H3 本地视频模型</div>
              <span className={`pill-badge ${comfyCaps?.hasMiniMaxH3 ? 'pill-green' : 'pill-amber'}`}>
                {!comfyCaps
                  ? '等待扫描 ComfyUI 能力'
                  : comfyCaps.hasMiniMaxH3
                    ? '节点与核心模型就绪'
                    : '未完整识别，可手动指定模型'}
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 150px', gap: 8 }}>
              <select
                className="select"
                value={draft.comfy.h3.profile}
                onChange={(e) =>
                  updateH3({ profile: e.target.value as EngineSettings['comfy']['h3']['profile'] })
                }
              >
                <option value="draft">快速模式：480×864 / 124帧 / 8步</option>
                <option value="final">高质量模式：768×1344 / 20步</option>
              </select>
              <select
                className="select"
                value={draft.comfy.h3.audioMode ?? 'native'}
                onChange={(e) =>
                  updateH3({
                    audioMode: e.target.value as EngineSettings['comfy']['h3']['audioMode'],
                    externalDialogue: e.target.value === 'post_dub',
                  })
                }
                title="H3 声音生成方式"
              >
                <option value="native">原生声画：对白/音乐/音效</option>
                <option value="post_dub">后期配音混音：抑制 H3 人声配乐</option>
              </select>
              <label className="field-label" style={{ margin: 0 }}>
                超时（分钟）
                <input
                  className="input"
                  type="number"
                  min={5}
                  max={240}
                  value={draft.comfy.h3.timeoutMin}
                  onChange={(e) => updateH3({ timeoutMin: Number(e.target.value) || 45 })}
                />
              </label>
            </div>

            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12 }}>
              {(
                [
                  { key: 'nativeDialogue' as const, label: '角色对白' },
                  { key: 'nativeSfx' as const, label: '动作音效' },
                  { key: 'nativeAmbience' as const, label: '环境声' },
                  { key: 'nativeMusic' as const, label: '剧集配乐' },
                ]
              ).map((item) => (
                <label key={item.key} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={draft.comfy.h3[item.key] !== false}
                    disabled={(draft.comfy.h3.audioMode ?? 'native') === 'post_dub'}
                    onChange={(e) =>
                      updateH3({
                        [item.key]: e.target.checked,
                      } as Partial<EngineSettings['comfy']['h3']>)
                    }
                  />
                  {item.label}
                </label>
              ))}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {[
                { key: 'diffusionModel' as const, label: 'H3 FL2VA 主模型', placeholder: comfyCaps?.h3Models?.fl2va ?? 'minimax_h3_fl2va...safetensors', list: 'h3-unet-list', options: comfyCaps?.unets ?? [] },
                { key: 'textEncoder' as const, label: 'Qwen3-VL 文本编码器', placeholder: comfyCaps?.h3Models?.textEncoder ?? 'qwen3vl...minimax-h3...safetensors', list: 'h3-clip-list', options: comfyCaps?.clips ?? [] },
                { key: 'videoVae' as const, label: 'H3 视频 VAE', placeholder: comfyCaps?.h3Models?.videoVae ?? 'minimax_h3_video_vae...safetensors', list: 'h3-vae-list', options: comfyCaps?.vaes ?? [] },
                { key: 'audioVae' as const, label: 'H3 音频 VAE（可选）', placeholder: comfyCaps?.h3Models?.audioVae ?? 'minimax_h3_audio_vae...safetensors', list: 'h3-vae-list', options: comfyCaps?.vaes ?? [] },
                { key: 'turboLora' as const, label: '8 步加速 LoRA（可选）', placeholder: comfyCaps?.h3Models?.turboLora ?? 'minimax_h3_fl2v_turbo...safetensors' },
                { key: 'refModel' as const, label: 'R2V/参考模型（可选）', placeholder: comfyCaps?.h3Models?.ref2va ?? '多参考角色一致性模型' },
              ].map((field) => (
                <label key={field.key} className="field-label" style={{ margin: 0 }}>
                  {field.label}
                  <input
                    className="input mono"
                    list={field.list}
                    value={draft.comfy.h3[field.key] ?? ''}
                    placeholder={field.placeholder}
                    onChange={(e) => updateH3({ [field.key]: e.target.value })}
                  />
                </label>
              ))}
            </div>

            <datalist id="h3-unet-list">
              {(comfyCaps?.unets ?? []).map((name) => <option key={name} value={name} />)}
            </datalist>
            <datalist id="h3-clip-list">
              {(comfyCaps?.clips ?? []).map((name) => <option key={name} value={name} />)}
            </datalist>
            <datalist id="h3-vae-list">
              {(comfyCaps?.vaes ?? []).map((name) => <option key={name} value={name} />)}
            </datalist>

            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              新工程默认使用 H3；自动模式仅在能力扫描通过时路由到 H3，旧工程仍保留执行兼容。H3 单镜按 17k+5 帧网格生成，16GB 显存建议先用快速模式确认表演与镜头，再对选中镜头高质量重渲。
            </div>
          </div>

          {comfyCaps && comfyCaps.reachable && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <select
                className="select"
                value={draft.comfy.unetName}
                onChange={(e) =>
                  persist({ ...draft, comfy: { ...draft.comfy, unetName: e.target.value } })
                }
              >
                <option value="">自动选择 UNET 模型</option>
                {comfyCaps.unets.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
              <select
                className="select"
                value={draft.comfy.checkpointName}
                onChange={(e) =>
                  persist({ ...draft, comfy: { ...draft.comfy, checkpointName: e.target.value } })
                }
              >
                <option value="">自动选择 Checkpoint</option>
                {comfyCaps.checkpoints.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Card 4: Local Voice / TTS */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 14 }}>4. 电影情感配音引擎</strong>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <select
                className="select"
                style={{ width: 170, padding: '4px 6px' }}
                value={testSpeaker}
                onChange={(e) => setTestSpeaker(e.target.value)}
              >
                {QWEN3_TTS_SPEAKERS.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-sm btn-amber"
                disabled={busy === 'tts'}
                onClick={handleTestTts}
              >
                <Volume2 size={12} /> {busy === 'tts' ? '合成中...' : '试听台词'}
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
            {[
              { id: 'qwen3_tts', label: 'Qwen3-TTS 1.7B (电影推荐)' },
              { id: 'sherpa_onnx', label: 'Kokoro (零显存备选)' },
              { id: 'windows_sapi', label: 'Windows 离线' },
              { id: 'http_local', label: 'IndexTTS / CosyVoice' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                className={`choice-chip ${draft.tts.provider === p.id ? 'active' : ''}`}
                onClick={() =>
                  persist({
                    ...draft,
                    tts: { ...draft.tts, provider: p.id as EngineSettings['tts']['provider'] },
                  })
                }
              >
                {p.label}
              </button>
            ))}
          </div>

          {draft.tts.provider === 'qwen3_tts' && (
            <div style={{ display: 'grid', gap: 6 }}>
              <div className="card-inner" style={{ padding: 8, fontSize: 11.5, color: '#6ee7a0' }}>
                ✓ Qwen3-TTS-12Hz-1.7B-Base · 100% 标准普通话零样本声纹锁角（支持角色自定义参考音克隆）
              </div>
              <input
                className="input"
                placeholder="Qwen3-TTS 模型目录"
                value={draft.tts.qwenModelDir}
                onChange={(e) =>
                  setDraft({ ...draft, tts: { ...draft.tts, qwenModelDir: e.target.value } })
                }
              />
            </div>
          )}

          {draft.tts.provider === 'windows_sapi' && (
            <div style={{ display: 'grid', gap: 6 }}>
              <div className="card-inner" style={{ padding: 8, fontSize: 11.5, color: '#fbbf24' }}>
                ⚠ 注意：本机 Windows 自带中文语音通常仅含女声（Microsoft Huihui），男女角色都会偏女声。强烈建议切换上方「Qwen3-TTS 1.7B」或「Kokoro」以按角色性别锁定标准普通话声纹！
              </div>
              <select
                className="select"
                value={draft.tts.windowsVoiceName}
                onChange={(e) =>
                  persist({ ...draft, tts: { ...draft.tts, windowsVoiceName: e.target.value } })
                }
              >
                <option value="">自动选用中文语音 ({winVoices[0]?.name || '系统默认'})</option>
                {winVoices.map((v) => (
                  <option key={v.name} value={v.name}>
                    {v.name} ({v.culture})
                  </option>
                ))}
              </select>
            </div>
          )}

          {draft.tts.provider === 'sherpa_onnx' && (
            <div style={{ display: 'grid', gap: 6 }}>
              <input
                className="input"
                placeholder="sherpa-onnx-offline-tts.exe 路径"
                value={draft.tts.sherpaExePath}
                onChange={(e) =>
                  setDraft({ ...draft, tts: { ...draft.tts, sherpaExePath: e.target.value } })
                }
              />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <input
                  className="input"
                  placeholder="kokoro model.onnx 路径"
                  value={draft.tts.sherpaModelPath}
                  onChange={(e) =>
                    setDraft({ ...draft, tts: { ...draft.tts, sherpaModelPath: e.target.value } })
                  }
                />
                <input
                  className="input"
                  placeholder="tokens.txt 路径"
                  value={draft.tts.sherpaTokensPath}
                  onChange={(e) =>
                    setDraft({ ...draft, tts: { ...draft.tts, sherpaTokensPath: e.target.value } })
                  }
                />
              </div>
            </div>
          )}

          {draft.tts.provider === 'http_local' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 130px', gap: 8 }}>
              <input
                className="input"
                placeholder="http://127.0.0.1:9880"
                value={draft.tts.httpBaseUrl}
                onChange={(e) =>
                  setDraft({ ...draft, tts: { ...draft.tts, httpBaseUrl: e.target.value } })
                }
              />
              <select
                className="select"
                value={draft.tts.httpEngineType}
                onChange={(e) =>
                  persist({
                    ...draft,
                    tts: {
                      ...draft.tts,
                      httpEngineType: e.target.value as EngineSettings['tts']['httpEngineType'],
                    },
                  })
                }
              >
                <option value="indextts">IndexTTS 2/2.5</option>
                <option value="cosyvoice">CosyVoice 2/3</option>
                <option value="openai_compat">OpenAI TTS 接口</option>
              </select>
            </div>
          )}
        </div>

        {/* Card 4: FFmpeg Render & Hardware */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 14 }}>4. 电影剪辑合成引擎（FFmpeg NVENC）</strong>
            <span className={`pill-badge ${ffmpegStatus?.available ? 'pill-green' : 'pill-amber'}`}>
              {ffmpegStatus?.available ? '已就绪' : '未就绪'}
            </span>
          </div>

          <div className="card-inner" style={{ display: 'grid', gap: 6, fontSize: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {ffmpegStatus?.nvencAvailable ? (
                <CheckCircle2 size={14} color="#2ecc71" />
              ) : (
                <ShieldAlert size={14} color="#e5a93c" />
              )}
              <span>
                硬件编码器 h264_nvenc：{ffmpegStatus?.nvencAvailable ? '可用（GPU 极速渲染）' : '未检测到，使用 libx264'}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <CheckCircle2 size={14} color="#2ecc71" />
              <span>字幕滤镜 libass & 自动闪避混音：已集成</span>
            </div>
            <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              {ffmpegStatus?.version}
            </div>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={draft.preferNvenc}
              onChange={(e) => persist({ ...draft, preferNvenc: e.target.checked })}
            />
            <span>优先使用 RTX GPU NVENC 硬件加速导出 MP4</span>
          </label>
        </div>
      </div>

      {/* Curated 16GB RTX 5060 Ti Open-Source Model Guide */}
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
          <Sparkles size={15} color="#e5a93c" />
          <strong style={{ fontSize: 14 }}>16GB 显存（RTX 5060 Ti）最佳轻量开源模型推荐清单</strong>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
          {RECOMMENDED_16GB_MODELS.map((item) => (
            <div key={item.role} className="card-inner" style={{ display: 'grid', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong>{item.role}</strong>
                <span className="pill-badge pill-blue mono">{item.vram}</span>
              </div>
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--amber-400)' }}>
                <HardDrive size={11} style={{ verticalAlign: -1, marginRight: 5 }} />
                {item.model}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                框架：{item.engine} · {item.note}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
