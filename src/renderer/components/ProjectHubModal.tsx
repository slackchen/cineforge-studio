import { Copy, Film, FolderOpen, Import, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { GENRE_TEMPLATES, VISUAL_STYLE_PRESETS } from '../../shared/presets';
import type { AspectRatio, DramaGenre, ProjectSummary, VisualStyle } from '../../shared/types';

interface ProjectHubModalProps {
  projects: ProjectSummary[];
  currentProjectId?: string;
  canClose: boolean;
  onClose: () => void;
  onOpenProject: (projectId: string) => void;
  onCreateProject: (input: {
    title?: string;
    genre: DramaGenre;
    aspectRatio: AspectRatio;
    visualStyle: VisualStyle;
    idea?: string;
    parentDir?: string;
  }) => void;
  onDuplicateProject: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onImportPipelineProject: (productionDir?: string) => Promise<void>;
  onMergeLegacySeries?: (primaryProjectId: string) => Promise<void> | void;
}

export function ProjectHubModal({
  projects,
  currentProjectId,
  canClose,
  onClose,
  onOpenProject,
  onCreateProject,
  onDuplicateProject,
  onDeleteProject,
  onImportPipelineProject,
  onMergeLegacySeries,
}: ProjectHubModalProps) {
  const [selectedGenre, setSelectedGenre] = useState<DramaGenre>('revenge');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const [title, setTitle] = useState('');
  const [parentDir, setParentDir] = useState('');
  const [mergingId, setMergingId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const tpl = GENRE_TEMPLATES.find((g) => g.id === selectedGenre) ?? GENRE_TEMPLATES[0];

  const seriesCounts = new Map<string, number>();
  const primaryMergeTargetBySeries = new Map<string, string>();
  for (const item of projects) {
    if (!item.seriesId) continue;
    seriesCounts.set(item.seriesId, (seriesCounts.get(item.seriesId) ?? 0) + 1);
    const curBest = primaryMergeTargetBySeries.get(item.seriesId);
    if (!curBest || item.episodeNumber === 1) {
      primaryMergeTargetBySeries.set(item.seriesId, item.id);
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal-panel">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Film size={18} color="#e5a93c" />
            <div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>短剧与影视工程中心</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                一部片子 = 一个工程，内含多季、多集、场与镜，角色与场景全剧共享
              </div>
            </div>
          </div>
          {canClose && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
              <X size={15} />
            </button>
          )}
        </div>

        <div style={{ padding: 18, overflowY: 'auto', display: 'grid', gap: 16 }}>
          {/* Quick New Project */}
          <div className="card-inner">
            <div style={{ fontWeight: 700, marginBottom: 10, color: 'var(--amber-400)' }}>
              快速新建商业短剧 / 影视工程
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 170px 140px', gap: 10 }}>
              <input
                className="input"
                placeholder={`剧名（留空将使用：${tpl.sampleTitle}）`}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <select
                className="select"
                value={selectedGenre}
                onChange={(e) => {
                  const next = e.target.value as DramaGenre;
                  setSelectedGenre(next);
                  const found = GENRE_TEMPLATES.find((g) => g.id === next);
                  if (found) setAspectRatio(found.recommendedAspect);
                }}
              >
                {GENRE_TEMPLATES.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <select
                className="select"
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
              >
                <option value="9:16">9:16 竖屏短剧</option>
                <option value="16:9">16:9 横屏影视</option>
              </select>
            </div>
            <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                className="input"
                style={{ flex: 1, fontSize: 12 }}
                placeholder="保存位置（留空使用 CineForge 默认工程目录；将在所选目录下新建独立工程文件夹）"
                value={parentDir}
                onChange={(e) => setParentDir(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  const dir = await window.cineforge.pickDirectory('选择新工程的保存位置');
                  if (dir) setParentDir(dir);
                }}
              >
                <FolderOpen size={13} /> 选择目录
              </button>
            </div>
            <div style={{ marginTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                画风：{VISUAL_STYLE_PRESETS[tpl.recommendedStyle].name} · {tpl.description}
              </span>
              <button
                type="button"
                className="btn btn-amber"
                onClick={() =>
                  onCreateProject({
                    title: title.trim() || undefined,
                    genre: selectedGenre,
                    aspectRatio,
                    visualStyle: tpl.recommendedStyle,
                    parentDir: parentDir.trim() || undefined,
                  })
                }
              >
                <Plus size={14} /> 创建并进入立项室
              </button>
            </div>
          </div>

          <div className="card-inner" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: 13 }}>已有本地文件型剧集制作目录？</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                导入包含 production.json、关键帧、AI 视频和声音母带的剧集目录，并统一纳入 CineForge 工程管理。
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
              <button
                type="button"
                className="btn btn-amber"
                disabled={importing}
                onClick={async () => {
                  setImporting(true);
                  try {
                    await onImportPipelineProject(undefined);
                  } finally {
                    setImporting(false);
                  }
                }}
              >
                <Import size={14} /> {importing ? '导入中...' : '导入当前剧集'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={importing}
                onClick={async () => {
                  setImporting(true);
                  try {
                    const dir = await window.cineforge.pickDirectory('选择剧集制作目录');
                    if (dir) await onImportPipelineProject(dir);
                  } finally {
                    setImporting(false);
                  }
                }}
              >
                <FolderOpen size={14} /> 选择其他目录
              </button>
            </div>
          </div>

          {/* Existing Projects */}
          <div>
            <div className="field-label">本地已有工程（{projects.length}）</div>
            {projects.length === 0 ? (
              <div
                className="card-inner"
                style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 26 }}
              >
                暂无工程，上方选择题材即可一键创建您的第一部 AI 短剧！
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {projects.map((p) => (
                  <div
                    key={p.id}
                    className="card-inner"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      borderColor: p.id === currentProjectId ? 'var(--amber-border)' : undefined,
                    }}
                  >
                    <div
                      style={{ cursor: 'pointer', flex: 1 }}
                      onClick={() => onOpenProject(p.id)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: 13.5 }}>{p.title}</strong>
                        <span className="pill-badge pill-amber mono">
                          {p.seasonCount ?? 1} 季 · {p.episodeCount ?? 1} 集
                        </span>
                        <span className="pill-badge pill-amber">{p.aspectRatio}</span>
                        <span className="pill-badge">
                          {VISUAL_STYLE_PRESETS[p.visualStyle]?.name ?? p.visualStyle}
                        </span>
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                        共 {p.totalShotCount ?? p.shotCount} 个分镜（当前集 {p.shotCount} 镜） · 更新于{' '}
                        {new Date(p.updatedAt).toLocaleString()}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        title={`打开工程目录：${p.directory ?? ''}`}
                        onClick={() => window.cineforge.openProjectDirectory(p.id)}
                      >
                        <FolderOpen size={12} /> 目录
                      </button>
                      {p.seriesId &&
                        (seriesCounts.get(p.seriesId) ?? 0) > 1 &&
                        primaryMergeTargetBySeries.get(p.seriesId) === p.id &&
                        onMergeLegacySeries && (
                          <button
                            type="button"
                            className="btn btn-sm btn-amber"
                            disabled={Boolean(mergingId)}
                            title="将历史拆分成多个目录的同系列分集合并进当前这一部工程中"
                            onClick={async () => {
                              setMergingId(p.id);
                              try {
                                await onMergeLegacySeries(p.id);
                              } finally {
                                setMergingId(null);
                              }
                            }}
                          >
                            {mergingId === p.id ? '合并中...' : '合并同系列分集'}
                          </button>
                        )}
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onOpenProject(p.id)}
                      >
                        打开
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        title="复制工程"
                        onClick={() => onDuplicateProject(p.id)}
                      >
                        <Copy size={12} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        title="删除整部剧/该集工程"
                        onClick={() => onDeleteProject(p.id)}
                      >
                        <Trash2 size={12} /> 删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
