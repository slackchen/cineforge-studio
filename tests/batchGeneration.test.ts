import { describe, expect, it } from 'vitest';
import {
  alignmentSidecarPaths,
  batchVideoSkipReason,
  chooseNativeVideoCandidates,
  extractNativeVideoVersion,
  h3EpisodeScopeKey,
  h3ScopedMediaPath,
  matchShotIndexFromMediaPath,
  shouldActivateDiscoveredH3Take,
} from '../src/shared/batchGeneration';
import type { ShotTake } from '../src/shared/types';

function take(partial: Partial<ShotTake>): ShotTake {
  return {
    id: 'take',
    createdAt: new Date().toISOString(),
    kind: 'video',
    mediaPath: 'shots/a.mp4',
    seed: 1,
    engineUsed: 'test',
    promptSnapshot: '',
    ...partial,
  };
}

describe('matchShotIndexFromMediaPath', () => {
  it('matches shot id from parent folder or file prefix', () => {
    expect(matchShotIndexFromMediaPath('D:/media/s04/native-normal-v1.mp4')).toBe(4);
    expect(matchShotIndexFromMediaPath('D:\\media\\s07-continuity-v1.mp4')).toBe(7);
    expect(matchShotIndexFromMediaPath('s15-final.mov')).toBe(15);
    expect(matchShotIndexFromMediaPath('D:/media/native-normal-v1.mp4')).toBeUndefined();
  });
});

describe('episode-scoped H3 paths', () => {
  it('keeps episode 1 on the legacy flat directory and isolates later episodes', () => {
    expect(h3EpisodeScopeKey({ seasonNumber: 1, episodeNumber: 1, episodeId: 'ep_s1_e1' })).toBe('');
    expect(h3EpisodeScopeKey({ seasonNumber: 1, episodeNumber: 2, episodeId: 'ep_s1_e2' })).toBe(
      'ep_ep_s1_e2',
    );
    expect(
      h3ScopedMediaPath('h3-media/native-masters', 'ep_ep_s1_e2', 's01'),
    ).toBe('h3-media/native-masters/ep_ep_s1_e2/s01');
  });

  it('uses the shot folder after an episode id that contains a season marker', () => {
    expect(
      matchShotIndexFromMediaPath(
        'D:/media/renders-h3-native-audio/ep_ep_s1_e2/s07/h3-native-preview-v1.mp4',
      ),
    ).toBe(7);
  });
});

describe('alignmentSidecarPaths', () => {
  it('uses extension-replaced sidecar first and keeps legacy appended fallback', () => {
    expect(alignmentSidecarPaths('D:/media/s07/h3-native-v1.mp4')).toEqual([
      'D:/media/s07/h3-native-v1.alignment.json',
      'D:/media/s07/h3-native-v1.mp4.alignment.json',
    ]);
  });
});

describe('chooseNativeVideoCandidates', () => {
  it('prefers continuity/native-normal files over low-resolution A/B tests', () => {
    const result = chooseNativeVideoCandidates([
      {
        absPath: 'D:/media/s04/ab-384x672.mp4',
        sizeBytes: 700_000,
        mtimeMs: 20,
      },
      {
        absPath: 'D:/media/s04/native-normal-v1.mp4',
        sizeBytes: 1_300_000,
        mtimeMs: 10,
      },
      {
        absPath: 'D:/media/s05/continuity-v1.mp4',
        sizeBytes: 1_800_000,
        mtimeMs: 30,
      },
      {
        absPath: 'D:/media/readme.mp4',
        sizeBytes: 100,
        mtimeMs: 1,
      },
    ]);

    expect(result.candidates.map((c) => c.shotIndex)).toEqual([4, 5]);
    expect(result.candidates[0].absPath).toContain('native-normal');
    expect(result.candidates[1].absPath).toContain('continuity');
    expect(result.unmatchedFiles).toHaveLength(1);
  });

  it('prefers newer or higher-version previews even when the newer file is smaller', () => {
    const result = chooseNativeVideoCandidates([
      {
        absPath: 'D:/media/ep_ep_s1_e2/s04/h3-native-preview-v1.mp4',
        sizeBytes: 7_754_344,
        mtimeMs: Date.parse('2026-12-21T03:54:59Z'),
      },
      {
        absPath: 'D:/media/ep_ep_s1_e2/s04/h3-native-preview-v2.mp4',
        sizeBytes: 6_924_961,
        mtimeMs: Date.parse('2026-12-21T05:00:18Z'),
      },
      {
        absPath: 'D:/media/ep_ep_s1_e2/s03/h3-native-preview-v1.mp4',
        sizeBytes: 4_451_649,
        mtimeMs: Date.parse('2026-12-21T05:00:00Z'),
      },
      {
        absPath: 'D:/media/ep_ep_s1_e2/s03/h3-native-preview-v2.mp4',
        sizeBytes: 3_939_288,
        mtimeMs: Date.parse('2026-12-21T05:00:01Z'),
      },
    ]);

    expect(extractNativeVideoVersion('h3-native-preview-v2.mp4')).toBe(2);
    expect(extractNativeVideoVersion('h3-native-preview-v1.mp4')).toBe(1);
    expect(extractNativeVideoVersion('h3-native.mp4')).toBe(0);
    expect(result.candidates.find((c) => c.shotIndex === 4)?.absPath).toContain('v2.mp4');
    expect(result.candidates.find((c) => c.shotIndex === 3)?.absPath).toContain('v2.mp4');
  });
});

describe('shouldActivateDiscoveredH3Take', () => {
  it('does not downgrade a newer aligned continuity master to an older normal take', () => {
    expect(
      shouldActivateDiscoveredH3Take({
        candidateLabel: 's07/native-normal-v1.mp4',
        candidateSizeBytes: 1_500_000,
        candidateMtimeMs: Date.parse('2026-12-17T02:11:57Z'),
        candidateHasAlignment: true,
        currentLabel: 's07/continuity-v1.mp4',
        currentSizeBytes: 1_800_000,
        currentMtimeMs: Date.parse('2026-12-17T03:23:02Z'),
        currentHasAlignment: true,
        currentFileExists: true,
      }),
    ).toBe(false);
  });

  it('activates a newly rendered preview even when its path score is close', () => {
    expect(
      shouldActivateDiscoveredH3Take({
        candidateLabel: 's07/h3-native-preview-v3.mp4',
        candidateSizeBytes: 9_000_000,
        candidateMtimeMs: Date.parse('2026-12-17T08:10:00Z'),
        candidateHasAlignment: false,
        currentLabel: 's07/continuity-v1.mp4',
        currentSizeBytes: 1_800_000,
        currentMtimeMs: Date.parse('2026-12-17T03:23:02Z'),
        currentHasAlignment: true,
        currentFileExists: true,
      }),
    ).toBe(true);
  });

  it('activates an explicitly higher-quality final master', () => {
    expect(
      shouldActivateDiscoveredH3Take({
        candidateLabel: 's07/h3-native-final-1080p-v2.mp4',
        candidateSizeBytes: 20_000_000,
        candidateMtimeMs: Date.parse('2026-12-17T03:00:00Z'),
        currentLabel: 's07/h3-native-preview-v1.mp4',
        currentSizeBytes: 5_000_000,
        currentMtimeMs: Date.parse('2026-12-17T03:01:00Z'),
        currentHasAlignment: false,
        currentFileExists: true,
      }),
    ).toBe(true);
  });

  it('activates a smaller newer v2 preview over a larger older v1 preview, and never downgrades back', () => {
    // e2-s04 (> 60s newer, smaller file)
    expect(
      shouldActivateDiscoveredH3Take({
        candidateLabel: 's04/h3-native-preview-v2.mp4',
        candidateSizeBytes: 6_924_961,
        candidateMtimeMs: Date.parse('2026-12-21T05:00:18Z'),
        currentLabel: 's04/h3-native-preview-v1.mp4',
        currentSizeBytes: 7_754_344,
        currentMtimeMs: Date.parse('2026-12-21T03:54:59Z'),
        currentFileExists: true,
      }),
    ).toBe(true);

    // Same-minute newer version number
    expect(
      shouldActivateDiscoveredH3Take({
        candidateLabel: 's04/h3-native-preview-v2.mp4',
        candidateSizeBytes: 6_924_961,
        candidateMtimeMs: Date.parse('2026-12-21T05:00:30Z'),
        currentLabel: 's04/h3-native-preview-v1.mp4',
        currentSizeBytes: 7_754_344,
        currentMtimeMs: Date.parse('2026-12-21T05:00:00Z'),
        currentFileExists: true,
      }),
    ).toBe(true);

    // Never downgrade newer v2 back to larger older v1
    expect(
      shouldActivateDiscoveredH3Take({
        candidateLabel: 's04/h3-native-preview-v1.mp4',
        candidateSizeBytes: 7_754_344,
        candidateMtimeMs: Date.parse('2026-12-21T03:54:59Z'),
        currentLabel: 's04/h3-native-preview-v2.mp4',
        currentSizeBytes: 6_924_961,
        currentMtimeMs: Date.parse('2026-12-21T05:00:18Z'),
        currentFileExists: true,
      }),
    ).toBe(false);
  });
});

describe('batchVideoSkipReason', () => {
  it('skips native takes only in H3 missing scope', () => {
    const native = take({ nativeAudio: true });
    const legacy = take({ nativeAudio: false });

    expect(batchVideoSkipReason('missing_h3_native', native, true)).toContain('H3');
    expect(batchVideoSkipReason('missing_h3_native', legacy, true)).toBeUndefined();
    expect(batchVideoSkipReason('missing_video', legacy, true)).toContain('视频');
  });

  it('never skips in force-all scope or when media is missing', () => {
    const native = take({ nativeAudio: true });

    expect(batchVideoSkipReason('all', native, true)).toBeUndefined();
    expect(batchVideoSkipReason('missing_h3_native', native, false)).toBeUndefined();
  });

  it('does not treat keyframe takes as completed video', () => {
    const keyframe = take({ kind: 'keyframe', mediaPath: 'shots/a.png' });
    expect(batchVideoSkipReason('missing_video', keyframe, true)).toBeUndefined();
  });
});
