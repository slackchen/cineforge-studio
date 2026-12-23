import {
  Cpu,
  Film,
  FolderOpen,
  FolderKanban,
  Layers,
  Scissors,
  Sparkles,
  Users,
} from 'lucide-react';
import type { DramaProject, GpuStatus } from '../../shared/types';

export type StudioStation = 'concept' | 'bible' | 'storyboard' | 'edit' | 'engines';

interface TopBarProps {
  activeStation: StudioStation;
  onSelectStation: (station: StudioStation) => void;
  project: DramaProject | null;
  gpuStatus: GpuStatus | null;
  onOpenProjectHub: () => void;
  onSelectEpisode?: (seasonId: string, episodeId: string) => Promise<void> | void;
}

const STATIONS: Array<{ id: StudioStation; num: number; label: string; icon: typeof Sparkles; needsProject?: boolean }> = [
  { id: 'concept', num: 1, label: '灵感立项', icon: Sparkles, needsProject: true },
  { id: 'bible', num: 2, label: '视觉圣经', icon: Users, needsProject: true },
  { id: 'storyboard', num: 3, label: '导演分镜', icon: Layers, needsProject: true },
  { id: 'edit', num: 4, label: '声画剪辑', icon: Scissors, needsProject: true },
  { id: 'engines', num: 5, label: '本地引擎', icon: Cpu, needsProject: false },
];

export function TopBar({
  activeStation,
  onSelectStation,
  project,
  gpuStatus,
  onOpenProjectHub,
  onSelectEpisode,
}: TopBarProps) {
  const vramText = gpuStatus?.available
    ? `${(gpuStatus.vramUsedMB / 1024).toFixed(1)}/${(gpuStatus.vramTotalMB / 1024).toFixed(0)}G VRAM`
    : 'CPU / 离线模式';

  const seasons = project?.seasons ?? [];
  const activeSeason =
    seasons.find((s) => s.id === project?.activeSeasonId) ?? seasons[0];
  const activeEpisode =
    activeSeason?.episodes.find((e) => e.id === project?.activeEpisodeId) ??
    activeSeason?.episodes[0];

  return (
    <header className="topbar">
      <div className="brand-group">
        <div className="brand-logo" title="CineForge Studio 影铸工坊">
          <Film size={15} />
        </div>
        <span className="brand-name">影铸工坊</span>

        <button
          type="button"
          className="project-pill topbar-no-drag"
          onClick={onOpenProjectHub}
          title="切换或新建短剧工程（一部剧一个工程）"
        >
          <FolderKanban size={13} color="#e5a93c" />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {project ? project.title : '选择 / 新建短剧'}
          </span>
        </button>

        {project && (
          <button
            type="button"
            className="project-pill topbar-no-drag"
            title="在资源管理器中打开当前工程目录"
            onClick={() => void window.cineforge.openProjectDirectory(project.id)}
            style={{ padding: '0 9px' }}
          >
            <FolderOpen size={13} color="#e5a93c" />
          </button>
        )}

        {project && activeSeason && activeEpisode && onSelectEpisode && (
          <div
            className="topbar-no-drag"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
          >
            <select
              className="topbar-ep-select mono"
              title="切换当前季"
              value={activeSeason.id}
              onChange={(e) => {
                const nextSeason = seasons.find((s) => s.id === e.target.value);
                const firstEp = nextSeason?.episodes[0];
                if (nextSeason && firstEp) {
                  onSelectEpisode(nextSeason.id, firstEp.id);
                }
              }}
            >
              {seasons.map((s) => (
                <option key={s.id} value={s.id}>
                  S{s.seasonNumber} · 第{s.seasonNumber}季
                </option>
              ))}
            </select>
            <select
              className="topbar-ep-select mono"
              style={{ maxWidth: 140 }}
              title="切换当前集"
              value={activeEpisode.id}
              onChange={(e) => onSelectEpisode(activeSeason.id, e.target.value)}
            >
              {activeSeason.episodes.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  E{ep.episodeNumber} · {ep.title}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <nav className="station-rail topbar-no-drag" aria-label="制片工作站">
        {STATIONS.map((s) => {
          const Icon = s.icon;
          const disabled = Boolean(s.needsProject && !project);
          return (
            <button
              key={s.id}
              type="button"
              disabled={disabled}
              className={`station-tab ${activeStation === s.id ? 'active' : ''}`}
              onClick={() => onSelectStation(s.id)}
            >
              <span className="station-num">{s.num}</span>
              <Icon size={13} />
              <span>{s.label}</span>
            </button>
          );
        })}
      </nav>

      <button
        type="button"
        className="gpu-pill topbar-no-drag"
        onClick={() => onSelectStation('engines')}
        title={gpuStatus?.name || '点击管理本地开源引擎'}
      >
        <span className={`dot-pulse ${gpuStatus?.available ? '' : 'warn'}`} />
        <span>{vramText}</span>
        {gpuStatus?.llamaManagedRunning && (
          <span style={{ color: '#e5a93c' }}>· LLM运行中</span>
        )}
      </button>
    </header>
  );
}
