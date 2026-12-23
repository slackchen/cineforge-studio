import { describe, expect, it } from 'vitest';
import { buildDramaStyleProfile } from './dramaStyleProfile';

describe('buildDramaStyleProfile', () => {
  it('builds a xianxia-specific image directive from project and external pipeline style', () => {
    const profile = buildDramaStyleProfile(
      {
        id: 'p1',
        title: '九霄问仙',
        genre: 'xianxia',
        visualStyle: 'cinematic_realism',
        logline: '废柴剑修在宗门压迫下觉醒星魂。',
        seasons: [
          {
            id: 's1',
            seasonNumber: 1,
            title: '第一季',
            episodes: [
              {
                id: 'e1',
                episodeNumber: 1,
                title: '问剑崖',
                hookSummary: '逼宫与断剑',
                scriptSummary: '云绝被踩断剑后觉醒。',
                status: 'drafted',
                locationIds: [],
                scenes: [],
                shots: [],
              },
            ],
          },
        ],
      } as any,
      { palette: '青墨冷调 + 金青高光', style: 'photoreal_xianxia_cinematic' },
    );

    expect(profile.isXianxia).toBe(true);
    expect(profile.imageDirectiveZh).toContain('仙侠');
    expect(profile.imageDirectiveZh).toContain('青墨冷调');
    expect(profile.imageDirectiveZh).toContain('问剑崖');
    expect(profile.characterDirectiveZh).toContain('道具');
    expect(profile.llmBriefZh).toContain('废柴剑修');
  });
});
