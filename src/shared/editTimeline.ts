import { getShotDialogueLines, syncShotDialogueFields } from './dialogueSanitizer';
import { commitActiveEpisodeToSeasons } from './projectHierarchy';
import type { DramaProject } from './types';

export interface H3EditTimelineDialogue {
  shotId?: string;
  index?: number;
  durationSec?: number;
  startInShot?: number;
  absStart?: number;
  file?: string;
}

export interface H3EditTimelineShot {
  shotId: string;
  index?: number;
  duration?: number;
  start?: number;
  end?: number;
  dialogue?: H3EditTimelineDialogue[];
}

export interface H3EditTimeline {
  total?: number;
  fps?: number;
  shots?: H3EditTimelineShot[];
}

export interface ApplyEditTimelineResult {
  project: DramaProject;
  changed: boolean;
  updatedShotIds: string[];
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * 将 H3 声音/剪辑时间轴回写到标准工程。
 * 只校准镜头时长与已生成台词时长，不覆盖剪辑选择、take、字幕样式等用户数据。
 */
export function applyEditTimelineToProject(
  project: DramaProject,
  timeline: H3EditTimeline | null | undefined,
): ApplyEditTimelineResult {
  const timelineShots = Array.isArray(timeline?.shots) ? timeline.shots : [];
  if (timelineShots.length === 0) {
    return { project, changed: false, updatedShotIds: [] };
  }

  const byId = new Map(timelineShots.map((shot) => [shot.shotId, shot]));
  const updatedShotIds: string[] = [];

  const nextShots = project.shots.map((shot) => {
    const timelineShot = byId.get(shot.id);
    if (!timelineShot) return shot;

    let changed = false;
    let nextShot = shot;
    const duration = Number(timelineShot.duration);
    if (Number.isFinite(duration) && duration > 0) {
      const nextDuration = round3(duration);
      if (Math.abs(shot.durationSec - nextDuration) > 0.011) {
        nextShot = { ...nextShot, durationSec: nextDuration };
        changed = true;
      }
    }

    if (Array.isArray(timelineShot.dialogue) && timelineShot.dialogue.length > 0) {
      const currentLines = getShotDialogueLines(nextShot);
      const nextLines = currentLines.map((line, lineIndex) => {
        const timed =
          timelineShot.dialogue?.find((item) => item.index === lineIndex) ??
          timelineShot.dialogue?.[lineIndex];
        const audioDuration = Number(timed?.durationSec);
        if (
          Number.isFinite(audioDuration) &&
          audioDuration > 0 &&
          Math.abs((line.audioDurationSec ?? 0) - audioDuration) > 0.011
        ) {
          changed = true;
          return { ...line, audioDurationSec: round3(audioDuration) };
        }
        return line;
      });

      if (changed || nextLines.some((line, i) => line !== currentLines[i])) {
        nextShot = syncShotDialogueFields(nextShot, nextLines);
      }
    }

    if (changed) updatedShotIds.push(shot.id);
    return nextShot;
  });

  if (updatedShotIds.length === 0) {
    return { project, changed: false, updatedShotIds };
  }

  const committed = commitActiveEpisodeToSeasons({ ...project, shots: nextShots });
  return { project: committed, changed: true, updatedShotIds };
}
