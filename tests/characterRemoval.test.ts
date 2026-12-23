import { describe, expect, it } from 'vitest';
import { removeGlobalCharacter } from '../src/shared/projectHierarchy';
import type { DramaProject } from '../src/shared/types';

describe('removeGlobalCharacter', () => {
  it('解除角色绑定但保留台词文本、说话人名和已有配音', () => {
    const shot = {
      id: 's01',
      index: 1,
      characterIds: ['char_yunli'],
      dialogueLines: [
        {
          id: 'line-1',
          speakerId: 'char_yunli',
          speakerName: '云璃',
          text: '我不会再回去。',
          emotion: '克制',
          audioPath: 'h3-media/audio/tts/yunli.wav',
          audioDurationSec: 2.1,
        },
      ],
    };

    const project = {
      id: 'p1',
      characters: [
        {
          id: 'char_yunli',
          name: '云璃',
          role: 'supporting',
          bio: '',
          visualAnchors: {},
          voice: { speakerId: 'cn_hero_young', rate: 1, defaultEmotion: 'neutral' },
          seed: 1,
        },
      ],
      shots: [shot],
      seasons: [
        {
          id: 'season-1',
          index: 1,
          title: '第一季',
          episodes: [
            {
              id: 'episode-1',
              index: 1,
              title: '第一集',
              shots: [shot],
            },
          ],
        },
      ],
      activeSeasonId: 'season-1',
      activeEpisodeId: 'episode-1',
    } as unknown as DramaProject;

    const next = removeGlobalCharacter(project, 'char_yunli');
    const nextShot = next.seasons?.[0]?.episodes[0]?.shots[0] ?? next.shots[0];

    expect(next.characters).toHaveLength(0);
    expect(nextShot.characterIds).toEqual([]);
    expect(nextShot.dialogueLines?.[0]).toMatchObject({
      speakerId: '',
      speakerName: '云璃',
      text: '我不会再回去。',
      audioPath: 'h3-media/audio/tts/yunli.wav',
      audioDurationSec: 2.1,
    });
  });
});
