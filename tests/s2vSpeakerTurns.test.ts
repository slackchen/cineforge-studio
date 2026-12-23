import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTimedDrivingWav, planS2vSpeakerTurns } from '../src/main/services/sdEngine';
import { getDefaultSettings } from '../src/main/services/settingsStore';
import { synthesizeSpeech } from '../src/main/services/ttsEngine';

const tmpDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

async function probeWav(wavPath: string): Promise<{ durationSec: number; sampleRate: string; channels: number }> {
  return new Promise((resolve, reject) => {
    const p = spawn(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', wavPath],
      { windowsHide: true },
    );
    let out = '';
    p.stdout.on('data', (d) => {
      out += d.toString();
    });
    p.on('error', reject);
    p.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`ffprobe exit ${code}`));
        return;
      }
      const parsed = JSON.parse(out) as {
        format: { duration: string };
        streams: Array<{ sample_rate?: string; channels?: number }>;
      };
      resolve({
        durationSec: Number(parsed.format.duration),
        sampleRate: parsed.streams[0]?.sample_rate ?? '',
        channels: parsed.streams[0]?.channels ?? 0,
      });
    });
  });
}

describe('S2V Multi-Speaker Turn Planner & Timed Driving WAV', () => {
  it('keeps short single-speaker shots in a single untrimmed turn', () => {
    const turns = planS2vSpeakerTurns([
      { speakerId: '1', absWavPath: '/tmp/a.wav', durationSec: 2.1, emotion: 'angry' },
    ]);
    expect(turns).toHaveLength(1);
    expect(turns[0].speakerId).toBe('1');
    expect(turns[0].trimLeadingFrames).toBe(0);
    expect(turns[0].exactOutputFrames).toBeUndefined();
    expect(turns[0].wavWindowStartSec).toBe(0);
    expect(turns[0].items[0].startInWavSec).toBeCloseTo(0.14, 3);
  });

  it('splits male-then-female dialogue (like Shot 2) at gap midpoint with zero audio crossover or drift', () => {
    // Matches drama_mxo185bi_a2e00f Shot 2 timings: dl_2_1 (male 1.499s) then dl_2_2 (female 1.047s)
    const turns = planS2vSpeakerTurns([
      { speakerId: '2', absWavPath: '/tmp/male.wav', durationSec: 1.498521, emotion: 'neutral' },
      { speakerId: '1', absWavPath: '/tmp/female.wav', durationSec: 1.046958, emotion: 'angry' },
    ]);
    expect(turns).toHaveLength(2);

    // Turn 0 (male): 0..28 frames
    expect(turns[0].speakerId).toBe('2');
    expect(turns[0].trimLeadingFrames).toBe(0);
    expect(turns[0].exactOutputFrames).toBe(28);
    expect(turns[0].items).toHaveLength(1);
    expect(turns[0].items[0].absWavPath).toBe('/tmp/male.wav');
    expect(turns[0].items[0].startInWavSec).toBeCloseTo(0.14, 3);

    // Turn 1 (female): starts from carry frame 27 -> wavWindowStartSec = 27/16 = 1.6875s
    expect(turns[1].speakerId).toBe('1');
    expect(turns[1].trimLeadingFrames).toBe(1);
    expect(turns[1].exactOutputFrames).toBeUndefined();
    expect(turns[1].wavWindowStartSec).toBeCloseTo(27 / 16, 4);
    expect(turns[1].items).toHaveLength(1);
    expect(turns[1].items[0].absWavPath).toBe('/tmp/female.wav');
    // Line 2 actual timeline start = 0.14 + 1.498521 + 0.28 = 1.918521s
    expect(turns[1].wavWindowStartSec + turns[1].items[0].startInWavSec).toBeCloseTo(1.918521, 3);
  });

  it('coalesces consecutive lines from the same speaker and subdivides long monologues > 5.05s', () => {
    const coalesced = planS2vSpeakerTurns([
      { speakerId: 'A', absWavPath: '/tmp/1.wav', durationSec: 1.0 },
      { speakerId: 'A', absWavPath: '/tmp/2.wav', durationSec: 1.0 },
      { speakerId: 'B', absWavPath: '/tmp/3.wav', durationSec: 1.2 },
    ]);
    expect(coalesced).toHaveLength(2);
    expect(coalesced[0].speakerId).toBe('A');
    expect(coalesced[0].items).toHaveLength(2);
    expect(coalesced[1].speakerId).toBe('B');

    const longMono = planS2vSpeakerTurns([
      { speakerId: 'A', absWavPath: '/tmp/long.wav', durationSec: 6.4 },
    ]);
    expect(longMono).toHaveLength(2);
    expect(longMono[0].exactOutputFrames).toBeLessThanOrEqual(76);
    expect(longMono[1].trimLeadingFrames).toBe(1);
    expect(longMono[1].items[0].trimAudioStartSec).toBeGreaterThan(0);
  });

  it('builds 16kHz mono timed driving WAVs and silent fallback WAVs accurately', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-s2v-wav-'));
    tmpDirs.push(dir);
    const settings = getDefaultSettings(dir);
    const srcWav = path.join(dir, 'src.wav');
    const tts = await synthesizeSpeech(settings, { text: '你好', speakerId: 'cn_boss_deep' }, srcWav);

    const timedWav = path.join(dir, 'timed.wav');
    const built = await buildTimedDrivingWav(
      [{ absWavPath: srcWav, startInWavSec: 0.25, durationSec: tts.durationSec }],
      timedWav,
      3.0625,
    );
    const info = await probeWav(built.wavPath);
    expect(info.sampleRate).toBe('16000');
    expect(info.channels).toBe(1);
    expect(info.durationSec).toBeGreaterThanOrEqual(3.0);

    const silentWav = path.join(dir, 'silent.wav');
    await buildTimedDrivingWav([], silentWav, 2.0);
    const silentInfo = await probeWav(silentWav);
    expect(silentInfo.sampleRate).toBe('16000');
    expect(silentInfo.channels).toBe(1);
    expect(silentInfo.durationSec).toBeGreaterThanOrEqual(1.9);
  });
});
