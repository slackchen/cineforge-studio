import { describe, expect, it } from 'vitest';
import { normalizeProjectOnLoad } from './projectHierarchy';

describe('normalizeProjectOnLoad H3 compatibility', () => {
  it('normalizes imported H3 shot vocabulary inside active episodes', () => {
    const project = normalizeProjectOnLoad({
      id: 'h3_test',
      title: 'H3 Test',
      characters: [],
      locations: [{ id: 'loc_1', name: '问剑崖' }],
      shots: [],
      seasons: [
        {
          id: 'season_1',
          seasonNumber: 1,
          title: '第一季',
          episodes: [
            {
              id: 'ep_1',
              episodeNumber: 1,
              title: '第一集',
              status: 'drafted',
              locationIds: ['loc_1'],
              scenes: [
                {
                  id: 'scene_1',
                  index: 1,
                  title: '问剑崖',
                  locationId: 'loc_1',
                },
              ],
              shots: [
                {
                  id: 's01',
                  index: 1,
                  sceneId: 'scene_1',
                  beat: 'twist_setup',
                  title: '测试镜头',
                  durationSec: 4,
                  shotSize: 'EWS',
                  cameraMove: 'macro_orbit',
                  cameraAngle: 'top_down',
                  transitionIn: 'fade_white',
                  characterIds: [],
                  locationId: 'loc_1',
                  visualDescriptionZh: '测试',
                  visualPromptEn: 'test',
                  negativePromptEn: '',
                  takes: [],
                  status: 'ready',
                },
              ],
            },
          ],
        },
      ],
    } as any);

    const shot = project.shots[0];
    expect(shot.beat).toBe('setup');
    expect(shot.cameraMove).toBe('pan_right');
    expect(shot.cameraAngle).toBe('high_angle');
    expect(shot.transitionIn).toBe('flash_white');
    expect(project.activeEpisodeId).toBe('ep_1');
    expect(project.seasons?.[0]?.episodes[0]?.shots).toHaveLength(1);
  });
});
