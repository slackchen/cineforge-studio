import { describe, expect, it } from 'vitest';
import {
  planBoundaryAudio,
  resolveEpisodeMasterPath,
} from '../src/shared/h3AudioContinuity';
import type { ShotItem } from '../src/shared/types';

function shot(id: string, transitionIn = 'cut', locationId = 'cliff'): ShotItem {
  return { id, transitionIn, locationId } as unknown as ShotItem;
}

const shots = [shot('s06'), shot('s07')];

describe('planBoundaryAudio', () => {
  it('uses only a micro fade when dialogue is close to the cut', () => {
    const plan = planBoundaryAudio({
      index: 1,
      shots,
      currentDurationSec: 5.17,
      previousDurationSec: 5.17,
      previousCues: [{ startSec: 3.4, endSec: 5.05, text: '逐出宗门' }],
      currentCues: [],
    });

    expect(plan.strategy).toBe('speech_safe_cut');
    expect(plan.previousFadeOutSec).toBeLessThanOrEqual(0.02);
    expect(plan.overlapSec).toBe(0);
  });

  it('uses a soft clean-bed fade and warns that independent generation is not a music master', () => {
    const plan = planBoundaryAudio({
      index: 1,
      shots,
      currentDurationSec: 5.17,
      previousDurationSec: 5.17,
      previousCues: [{ startSec: 1.2, endSec: 2.1, text: '台词' }],
      currentCues: [],
      generationMode: 'prompt',
    });

    expect(plan.strategy).toBe('soft_cut');
    expect(plan.previousFadeOutSec).toBeGreaterThan(0.05);
    expect(plan.warnings.join(' ')).toContain('不能保证旋律');
  });

  it('matches audio fades to visual transition overlap', () => {
    const transitionShots = [shot('s07', 'cut'), shot('s08', 'flash_white')];
    const plan = planBoundaryAudio({
      index: 1,
      shots: transitionShots,
      currentDurationSec: 5,
      previousDurationSec: 5,
      visualOverlapSec: 0.32,
    });

    expect(plan.strategy).toBe('visual_transition_overlap');
    expect(plan.overlapSec).toBe(0.32);
    expect(plan.currentFadeInSec).toBe(0.32);
  });

  it('does not force same-scene continuity across location changes', () => {
    const changed = [shot('s07', 'cut', 'cliff'), shot('s08', 'cut', 'gate')];
    const plan = planBoundaryAudio({
      index: 1,
      shots: changed,
      currentDurationSec: 5,
      previousDurationSec: 5,
    });

    expect(plan.strategy).toBe('scene_change_cut');
    expect(plan.continuousScene).toBe(false);
  });

  it('lets an episode master bypass per-clip fade planning', () => {
    const plan = planBoundaryAudio({
      index: 1,
      shots,
      currentDurationSec: 5,
      masterActive: true,
    });

    expect(plan.strategy).toBe('episode_master');
    expect(plan.previousFadeOutSec).toBe(0);
  });
});

describe('resolveEpisodeMasterPath', () => {
  it('returns enabled master path and respects explicit disable', () => {
    expect(
      resolveEpisodeMasterPath({ masterAudioPath: 'audio/master.wav', masterAudioEnabled: true }),
    ).toBe('audio/master.wav');
    expect(
      resolveEpisodeMasterPath({ masterAudioPath: 'audio/master.wav', masterAudioEnabled: false }),
    ).toBeUndefined();
    expect(resolveEpisodeMasterPath({})).toBeUndefined();
  });
});
