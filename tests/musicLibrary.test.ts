import { describe, expect, it } from 'vitest';
import {
  canonicalizeMood,
  inferShotMusicMood,
  normalizeMusicLibrary,
  planEpisodeMusic,
  selectMusicTrack,
} from '../src/shared/musicLibrary';
import type { DramaProject, EpisodeMusicPlan, MusicLibrary } from '../src/shared/types';

function makeLibrary(): MusicLibrary {
  return normalizeMusicLibrary(
    'D:/music/ep01',
    {
      id: 'ep01-test',
      name: 'EP1',
      tracks: [
        {
          id: 'fate-a',
          file: 'fate-a.mp3',
          title: 'Fate A',
          moods: ['suspense', 'mystery'],
          durationSec: 100,
        },
        {
          id: 'fate-b',
          file: 'fate-b.mp3',
          title: 'Fate B',
          moods: ['宿命', '悬念'],
          durationSec: 120,
        },
        {
          id: 'defiance',
          file: 'defiance.mp3',
          title: 'Defiance',
          moods: ['sad', 'defiance'],
          durationSec: 140,
        },
      ],
    },
    'D:/music/ep01/library.json',
  );
}

describe('music library mood groups', () => {
  it('normalizes Chinese and English mood aliases into canonical groups', () => {
    expect(canonicalizeMood('暗黑审判')).toBe('sect_oppression');
    expect(canonicalizeMood('悲凉倔强')).toBe('sorrow_defiance');
    const library = makeLibrary();
    const fate = library.groups.find((group) => group.id === 'fate_mystery');
    expect(fate?.trackIds).toHaveLength(2);
  });

  it('supports fixed, random and sequential selection', () => {
    const library = makeLibrary();
    const fixed = selectMusicTrack([library], {
      moodId: 'fate_mystery',
      mode: 'fixed',
      fixedTrackId: 'ep01-test:fate-b',
    });
    expect(fixed?.id).toBe('fate-b');

    const randomA = selectMusicTrack([library], {
      moodId: 'fate_mystery',
      mode: 'random',
      seed: 42,
      segmentId: 'a',
    });
    const randomB = selectMusicTrack([library], {
      moodId: 'fate_mystery',
      mode: 'random',
      seed: 42,
      segmentId: 'a',
    });
    expect(randomA?.id).toBe(randomB?.id);

    const first = selectMusicTrack([library], {
      moodId: 'fate_mystery',
      mode: 'sequence',
      cursor: 0,
    });
    const second = selectMusicTrack([library], {
      moodId: 'fate_mystery',
      mode: 'sequence',
      cursor: 1,
    });
    expect(first?.id).not.toBe(second?.id);
  });

  it('plans continuous auto mood ranges and merges adjacent same track', () => {
    const library = makeLibrary();
    const shots: DramaProject['shots'] = [
      { id: 's01', index: 1, beat: 'hook', durationSec: 4 } as DramaProject['shots'][number],
      { id: 's02', index: 2, beat: 'setup', durationSec: 4 } as DramaProject['shots'][number],
      { id: 's07', index: 7, beat: 'twist', durationSec: 4 } as DramaProject['shots'][number],
    ];
    const plan: EpisodeMusicPlan = {
      enabled: true,
      moodId: 'fate_mystery',
      mode: 'sequence',
      autoByBeat: true,
      musicFreeH3Bed: true,
      cursor: 0,
    };
    const result = planEpisodeMusic(plan, shots, [library]);
    expect(result.warnings).toEqual([]);
    expect(result.cues.length).toBeGreaterThan(0);
    expect(result.cues[0].startSec).toBe(0);
    expect(result.cues.at(-1)?.endSec).toBe(12);
    expect(inferShotMusicMood(shots[2])).toBe('awakening_awe');
  });
});
