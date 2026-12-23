import { describe, expect, it } from 'vitest';
import { applyEditTimelineToProject } from './editTimeline';

const project = {
  id: 'p1',
  title: '测试',
  genre: 'xianxia',
  visualStyle: 'cinematic_realism',
  aspectRatio: '9:16',
  shots: [
    {
      id: 's01',
      index: 1,
      title: '开场',
      durationSec: 4,
      dialogueLines: [
        {
          id: 'l1',
          speakerId: 'narrator',
          speakerName: '旁白',
          text: '一句话',
          emotion: 'neutral',
          audioPath: 'a.wav',
          audioDurationSec: 2,
        },
      ],
      takes: [],
    },
    { id: 's02', index: 2, title: '无对白', durationSec: 3, takes: [] },
  ],
  seasons: [],
} as any;

describe('applyEditTimelineToProject', () => {
  it('updates shot and dialogue durations without touching unrelated shots', () => {
    const result = applyEditTimelineToProject(project, {
      total: 10.04,
      shots: [
        {
          shotId: 's01',
          duration: 6.04,
          dialogue: [{ index: 0, durationSec: 5.36 }],
        },
        { shotId: 'missing', duration: 99 },
      ],
    });

    expect(result.changed).toBe(true);
    expect(result.updatedShotIds).toEqual(['s01']);
    const firstShot = result.project.shots[0]!;
    const secondShot = result.project.shots[1]!;
    expect(firstShot.durationSec).toBe(6.04);
    expect(firstShot.dialogueLines?.[0]?.audioDurationSec).toBe(5.36);
    expect(firstShot.dialogue?.audioDurationSec).toBe(5.36);
    expect(secondShot.durationSec).toBe(3);
  });

  it('does not mark changes when durations already match within rounding tolerance', () => {
    const result = applyEditTimelineToProject(project, {
      shots: [
        {
          shotId: 's01',
          duration: 4.004,
          dialogue: [{ index: 0, durationSec: 2.004 }],
        },
      ],
    });

    expect(result.changed).toBe(false);
    expect(result.updatedShotIds).toEqual([]);
  });

  it('returns original project for empty timeline', () => {
    const result = applyEditTimelineToProject(project, null);
    expect(result.changed).toBe(false);
    expect(result.project).toBe(project);
  });
});
