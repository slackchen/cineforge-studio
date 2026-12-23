import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverLocalRuntime, hydrateSettingsWithRuntime } from '../src/main/services/runtimeDiscovery';
import { getDefaultSettings } from '../src/main/services/settingsStore';
import { synthesizeSpeech } from '../src/main/services/ttsEngine';
import { VramCoordinator } from '../src/main/services/vramCoordinator';

const tmpDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

function measureMeanVolumeDb(wavPath: string): number {
  const res = spawnSync('ffmpeg', ['-i', wavPath, '-af', 'volumedetect', '-f', 'null', '-'], {
    encoding: 'utf-8',
    windowsHide: true,
  });
  const match = (res.stderr || '').match(/mean_volume:\s*([-\d.]+)\s*dB/);
  return match ? Number.parseFloat(match[1]) : -99;
}

function probeSampleRateHz(wavPath: string): number {
  const res = spawnSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate', '-of', 'default=nw=1:nk=1', wavPath],
    { encoding: 'utf-8', windowsHide: true },
  );
  return Number.parseInt((res.stdout || '').trim(), 10) || 0;
}

async function analyzePcm16TailDecay(wavPath: string): Promise<{
  trailingSilenceMs: number;
  final25MsRmsDb: number;
}> {
  const buf = await fs.readFile(wavPath);
  const sampleRate = buf.readUInt32LE(24);
  let offset = 12;
  let dataStart = 44;
  let dataSize = buf.length - 44;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'data') {
      dataStart = offset + 8;
      dataSize = Math.min(size, buf.length - dataStart);
      break;
    }
    offset += 8 + size + (size % 2);
  }

  const totalSamples = Math.floor(dataSize / 2);
  const threshold = Math.pow(10, -52 / 20);
  let lastSpeechIdx = -1;
  for (let i = totalSamples - 1; i >= 0; i--) {
    const amp = Math.abs(buf.readInt16LE(dataStart + i * 2) / 32768);
    if (amp > threshold) {
      lastSpeechIdx = i;
      break;
    }
  }
  const trailingSilenceMs =
    lastSpeechIdx >= 0 ? ((totalSamples - 1 - lastSpeechIdx) / sampleRate) * 1000 : 0;

  const winSamples = Math.max(1, Math.floor(sampleRate * 0.025));
  const winStart = Math.max(0, lastSpeechIdx - winSamples + 1);
  let sumSq = 0;
  let count = 0;
  for (let i = winStart; i <= lastSpeechIdx; i++) {
    const s = buf.readInt16LE(dataStart + i * 2) / 32768;
    sumSq += s * s;
    count++;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, count) + 1e-12);
  const final25MsRmsDb = 20 * Math.log10(rms);
  return { trailingSilenceMs, final25MsRmsDb };
}

describe('Chinese TTS Quality (Qwen3-TTS 1.7B Base Voice Lock + Kokoro + Fixed Windows SAPI)', () => {
  it('auto-discovers Qwen3-TTS 1.7B Base and synthesizes distinct locked Standard Mandarin voices at 48kHz', async () => {
    const rt = await discoverLocalRuntime();
    expect(rt.qwenTtsPythonPath).toContain('python.exe');
    expect(rt.qwenTtsModelDir).toContain('Qwen3-TTS-12Hz-1.7B-Base');
    expect(Boolean(rt.wanI2vLowNoisePath || rt.wanVideoModelPath)).toBe(true);
    expect(rt.wanS2vModelPath).toContain('Wan2.2-S2V-14B');
    expect(rt.wanAudioEncoderPath).toContain('wav2vec2');

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-tts-qwen-'));
    tmpDirs.push(dir);
    const { settings, hydrated } = await hydrateSettingsWithRuntime(getDefaultSettings(dir));
    expect(hydrated).toBe(true);
    expect(settings.tts.provider).toBe('qwen3_tts');
    expect(settings.tts.qwenModelDir).toContain('Qwen3-TTS-12Hz-1.7B-Base');
    expect(settings.videoLocal.enabled).toBe(true);
    expect(settings.videoLocal.s2vEnabled).toBe(true);
    expect(['wan22_i2v_a14b_4step', 'fastwan_3step', 'wan22_standard']).toContain(
      settings.videoLocal.preset,
    );

    const vram = new VramCoordinator();
    try {
      const heroWav = path.join(dir, 'hero_zh.wav');
      const heroRes = await synthesizeSpeech(
        settings,
        {
          text: '今日，我以断剑重定仙门规矩！',
          speakerId: 'cn_hero_young',
          emotion: 'angry',
        },
        heroWav,
        vram,
      );
      expect(heroRes.durationSec).toBeGreaterThan(1.8);
      expect(measureMeanVolumeDb(heroWav)).toBeGreaterThan(-32);
      expect(probeSampleRateHz(heroWav)).toBe(48000);
      const heroTail = await analyzePcm16TailDecay(heroWav);
      expect(heroTail.trailingSilenceMs).toBeGreaterThanOrEqual(150);
      expect(heroTail.final25MsRmsDb).toBeLessThan(-36);

      const rivalWav = path.join(dir, 'rival_zh.wav');
      const rivalRes = await synthesizeSpeech(
        settings,
        {
          text: '凭你这副残躯，也想逆天改命？',
          speakerId: 'cn_rival_cold',
          emotion: 'sarcastic',
        },
        rivalWav,
        vram,
      );
      expect(rivalRes.durationSec).toBeGreaterThan(1.8);
      expect(measureMeanVolumeDb(rivalWav)).toBeGreaterThan(-32);
      expect(probeSampleRateHz(rivalWav)).toBe(48000);
      const rivalTail = await analyzePcm16TailDecay(rivalWav);
      expect(rivalTail.trailingSilenceMs).toBeGreaterThanOrEqual(150);
      expect(rivalTail.final25MsRmsDb).toBeLessThan(-36);
    } finally {
      await vram.stopQwenTtsServer();
    }
  });

  it('synthesizes natural-speed non-chipmunk Chinese speech via Windows SAPI fallback', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-tts-sapi-'));
    tmpDirs.push(dir);
    const settings = getDefaultSettings(dir);
    settings.tts.provider = 'windows_sapi';

    const outWav = path.join(dir, 'sapi_zh.wav');
    const res = await synthesizeSpeech(
      settings,
      {
        text: '一个送外卖的废物，也配进我周家的门',
        speakerId: 'cn_rival_cold',
        emotion: 'sarcastic',
      },
      outWav,
    );

    expect(res.durationSec).toBeGreaterThan(2.4);
    expect(measureMeanVolumeDb(outWav)).toBeGreaterThan(-36);
    const sapiTail = await analyzePcm16TailDecay(outWav);
    expect(sapiTail.trailingSilenceMs).toBeGreaterThanOrEqual(150);
    expect(sapiTail.final25MsRmsDb).toBeLessThan(-36);
  });

  it('synthesizes Chinese speech via Sherpa-ONNX Kokoro zero-VRAM fallback', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-tts-kokoro-'));
    tmpDirs.push(dir);
    const { settings } = await hydrateSettingsWithRuntime(getDefaultSettings(dir));
    settings.tts.provider = 'sherpa_onnx';

    const outWav = path.join(dir, 'kokoro_zh.wav');
    const res = await synthesizeSpeech(
      settings,
      {
        text: '我给过你体面，是你自己不要。',
        speakerId: 'cn_boss_deep',
        emotion: 'neutral',
      },
      outWav,
    );

    expect(res.durationSec).toBeGreaterThan(1.8);
    expect(measureMeanVolumeDb(outWav)).toBeGreaterThan(-35);
  });
});
