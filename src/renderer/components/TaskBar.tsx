import { useEffect, useState } from 'react';
import { Loader2, Square } from 'lucide-react';
import type { TaskProgressEvent } from '../../shared/types';

interface TaskBarProps {
  activeTask: TaskProgressEvent | null;
  shotCount: number;
  totalDurationSec: number;
  aspectRatio?: string;
  onCancel: (taskId: string) => void;
}

function formatDuration(sec?: number): string | null {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return null;
  const total = Math.round(sec);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return seconds ? `${minutes}m${seconds}s` : `${minutes}m`;
}

export function TaskBar({
  activeTask,
  shotCount,
  totalDurationSec,
  aspectRatio,
  onCancel,
}: TaskBarProps) {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!activeTask || activeTask.done) return;
    const timer = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [activeTask?.taskId, activeTask?.done]);

  let elapsedSec = activeTask?.elapsedSec;
  let etaSec = activeTask?.etaSec;
  if (activeTask?.startedAt && !activeTask.done) {
    const liveElapsed = Math.max(0, (Date.now() - activeTask.startedAt) / 1000);
    if (elapsedSec != null) {
      const drift = Math.max(0, liveElapsed - elapsedSec);
      elapsedSec = liveElapsed;
      if (etaSec != null) etaSec = Math.max(0, etaSec - drift);
    } else {
      elapsedSec = liveElapsed;
    }
  }

  const elapsedLabel = formatDuration(elapsedSec);
  const etaLabel = formatDuration(etaSec);
  const isVideoLike =
    activeTask?.category === 'comfy' || activeTask?.category === 'render';

  return (
    <footer className="taskbar">
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <span className="mono">
          {aspectRatio ? `画幅 ${aspectRatio}` : '就绪'} · {shotCount} 镜 ·{' '}
          {totalDurationSec.toFixed(1)}s
        </span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
        {activeTask && !activeTask.done ? (
          <>
            <Loader2 size={13} className="spin" color="#e5a93c" style={{ flexShrink: 0 }} />
            <span
              style={{
                color: '#f2bc57',
                maxWidth: 360,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={activeTask.message}
            >
              {activeTask.message}
            </span>
            <div className="progress-track" style={{ flexShrink: 0 }}>
              <div
                className="progress-fill"
                style={{ width: `${Math.max(4, Math.min(100, activeTask.progress))}%` }}
              />
            </div>
            <span className="mono" style={{ flexShrink: 0 }}>{activeTask.progress}%</span>
            {elapsedLabel && (
              <span className="mono" style={{ color: '#9ca3af', flexShrink: 0 }}>
                已用 {elapsedLabel}
              </span>
            )}
            {etaLabel ? (
              <span className="mono" style={{ color: '#79d6a3', flexShrink: 0 }}>
                预计剩余 {etaLabel}
              </span>
            ) : (
              isVideoLike &&
              elapsedSec != null &&
              elapsedSec > 8 && (
                <span className="mono" style={{ color: '#777e91', flexShrink: 0 }}>
                  模型加载/渲染中，耗时取决于步数与显卡
                </span>
              )
            )}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ padding: '2px 7px', flexShrink: 0 }}
              onClick={() => onCancel(activeTask.taskId)}
              title="中止当前任务"
            >
              <Square size={10} /> 取消
            </button>
          </>
        ) : (
          <span>CineForge Studio · 本地影视生产工作台</span>
        )}
      </div>
    </footer>
  );
}
