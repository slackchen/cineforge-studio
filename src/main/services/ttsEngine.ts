import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stripStageDirections } from '../../shared/dialogueSanitizer';
import {
  CHARACTER_AGE_GROUPS,
  EMOTION_PRESETS,
  QWEN3_TTS_SPEAKERS,
  normalizeMandarinSpeakerId,
} from '../../shared/presets';
import type {
  CharacterAgeGroup,
  CharacterGender,
  DialogueEmotion,
  EngineSettings,
} from '../../shared/types';
import { probeMediaDuration } from './ffmpegRenderer';
import type { VramCoordinator } from './vramCoordinator';

export interface TtsSynthParams {
  text: string;
  speakerId?: string;
  gender?: CharacterGender;
  ageGroup?: CharacterAgeGroup;
  rate?: number;
  emotion?: DialogueEmotion;
  refAudioAbsPath?: string;
}

export async function listWindowsVoices(): Promise<
  Array<{ name: string; culture: string; gender: string }>
> {
  if (process.platform !== 'win32') return [];
  const psScript = `
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.GetInstalledVoices() | ForEach-Object {
  $i = $_.VoiceInfo
  Write-Output ("$($i.Name)|$($i.Culture.Name)|$($i.Gender)")
}
`;
  try {
    const out = await new Promise<string>((resolve, reject) => {
      const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        windowsHide: true,
      });
      let stdout = '';
      proc.stdout.on('data', (d) => {
        stdout += d.toString();
      });
      proc.on('error', reject);
      proc.on('exit', (code) => (code === 0 ? resolve(stdout) : reject(new Error(`exit ${code}`))));
    });

    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name = '', culture = '', gender = ''] = line.split('|');
        return { name, culture, gender };
      });
  } catch {
    return [];
  }
}

async function normalizeToStandardWav(
  inputPath: string,
  outputWavPath: string,
  pitchMul = 1.0,
  tempoMul = 1.0,
): Promise<void> {
  await fs.mkdir(path.dirname(outputWavPath), { recursive: true });
  // CRITICAL: Resample input (e.g. 22050Hz Windows SAPI or 24000Hz Kokoro/Qwen3-TTS) to 48000Hz FIRST
  // Trim leading/trailing silence cleanly without chopping mid-sentence dramatic pauses!
  const filters = [
    'aresample=48000',
    'highpass=f=70',
    'silenceremove=start_periods=1:start_duration=0:start_silence=0.04:start_threshold=-58dB:detection=peak',
    'areverse',
    'silenceremove=start_periods=1:start_duration=0:start_silence=0.22:start_threshold=-58dB:detection=peak',
    'areverse',
  ];
  if (Math.abs(pitchMul - 1.0) > 0.01) {
    const safePitch = Math.max(0.92, Math.min(1.08, pitchMul));
    const invTempo = Number((1 / safePitch).toFixed(4));
    filters.push(`asetrate=48000*${safePitch.toFixed(4)},aresample=48000,atempo=${invTempo}`);
  }
  if (Math.abs(tempoMul - 1.0) > 0.01) {
    const safeTempo = Math.max(0.88, Math.min(1.15, tempoMul));
    filters.push(`atempo=${safeTempo.toFixed(4)}`);
  }
  filters.push('apad=pad_dur=0.20');

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputPath,
        '-ar',
        '48000',
        '-ac',
        '1',
        '-af',
        filters.join(','),
        '-c:a',
        'pcm_s16le',
        outputWavPath,
      ],
      { windowsHide: true },
    );
    let err = '';
    proc.stderr.on('data', (d) => {
      err += d.toString();
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg 音频标准化失败: ${err.slice(-240)}`));
    });
  });
}

async function synthesizeWithWindowsSapi(
  settings: EngineSettings,
  params: TtsSynthParams,
  outputWavPath: string,
): Promise<void> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-sapi-'));
  const txtPath = path.join(tmpDir, 'text.txt');
  const rawWavPath = path.join(tmpDir, 'raw.wav');

  try {
    // Write UTF-8 with BOM so PowerShell 5.1 reads Chinese reliably without mojibake
    await fs.writeFile(txtPath, `\uFEFF${params.text}`, 'utf-8');

    const emotionPreset = EMOTION_PRESETS[params.emotion ?? 'neutral'];
    const combinedRate = Math.max(0.65, Math.min(1.45, (params.rate ?? 1.0) * emotionPreset.rateMul));
    // SAPI rate range is -10..10
    const sapiRate = Math.round((combinedRate - 1.0) * 8);
    const voiceHint = settings.tts.windowsVoiceName.replace(/'/g, "''");

    // Subtle pitch differentiation per speakerId, gender & emotion
    const speakerHash = (params.speakerId || 'default')
      .split('')
      .reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
    const agePitchMul = params.ageGroup
      ? CHARACTER_AGE_GROUPS[params.ageGroup].kokoroPitchMul
      : 1.0;
    const speakerPitchOffset =
      (params.gender === 'male' ? 0.92 : speakerHash % 2 === 0 ? 1.0 : 0.96) * agePitchMul;
    const pitchMul = speakerPitchOffset * emotionPreset.pitchMul;

    const psScript = `
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voiceHint = '${voiceHint}'
if ($voiceHint -ne '') {
  try { $synth.SelectVoice($voiceHint) } catch {}
} else {
  $zh = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'zh-*' } | Select-Object -First 1
  if ($zh) { $synth.SelectVoice($zh.VoiceInfo.Name) }
}
$synth.Rate = ${sapiRate}
$synth.Volume = 100
$synth.SetOutputToWaveFile('${rawWavPath.replace(/'/g, "''")}')
$text = [System.IO.File]::ReadAllText('${txtPath.replace(/'/g, "''")}', [System.Text.Encoding]::UTF8)
$synth.Speak($text)
$synth.Dispose()
`;

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { windowsHide: true },
      );
      let stderr = '';
      proc.stderr.on('data', (d) => {
        stderr += d.toString();
      });
      proc.on('error', reject);
      proc.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Windows 离线配音执行失败: ${stderr.slice(-200)}`));
      });
    });

    await normalizeToStandardWav(rawWavPath, outputWavPath, pitchMul);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function resolveQwenSpeaker(
  rawId?: string,
  gender?: CharacterGender,
  ageGroup?: CharacterAgeGroup,
): string {
  const norm = normalizeMandarinSpeakerId(rawId);
  const meta = QWEN3_TTS_SPEAKERS.find((s) => s.id === norm);
  if (!gender && !ageGroup) return norm;
  if (
    meta &&
    (!gender || meta.gender === gender) &&
    (!ageGroup || meta.ageGroup === ageGroup || (ageGroup === 'young' && meta.ageGroup === 'middle'))
  ) {
    return norm;
  }
  const effectiveGender: CharacterGender = gender ?? meta?.gender ?? 'male';
  if (ageGroup) {
    const ageCfg = CHARACTER_AGE_GROUPS[ageGroup];
    return effectiveGender === 'female' ? ageCfg.defaultFemaleSpeaker : ageCfg.defaultMaleSpeaker;
  }
  return effectiveGender === 'female' ? 'cn_queen_female' : 'cn_boss_deep';
}

function computeCharacterSeed(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return 1000 + (Math.abs(hash) % 900000);
}

async function ensureWavRefAudio(
  refAudioAbsPath: string | undefined,
  tmpDir: string,
): Promise<string | undefined> {
  if (!refAudioAbsPath) return undefined;
  try {
    await fs.access(refAudioAbsPath);
  } catch {
    return undefined;
  }
  if (/\.wav$/i.test(refAudioAbsPath)) {
    return refAudioAbsPath;
  }
  const wavOut = path.join(tmpDir, 'ref_24k.wav');
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      ['-y', '-i', refAudioAbsPath, '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', wavOut],
      { windowsHide: true },
    );
    let err = '';
    proc.stderr.on('data', (d) => {
      err += d.toString();
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`参考音频转换 WAV 失败: ${err.slice(-200)}`));
    });
  });
  return wavOut;
}

function resolveKokoroSid(rawId?: string, gender?: CharacterGender): number {
  const effectiveRaw = rawId && /^sid-\d+$/i.test(rawId.trim()) ? rawId.trim() : normalizeMandarinSpeakerId(rawId);
  const foundQwen = QWEN3_TTS_SPEAKERS.find((s) => s.id === effectiveRaw);
  const mappedSid = foundQwen ? foundQwen.kokoroSid : effectiveRaw;
  let parsed = Number.parseInt(mappedSid?.replace(/\D/g, '') || '', 10);
  if (!Number.isFinite(parsed) || parsed < 3 || parsed > 102) {
    parsed = gender === 'female' ? 12 : 60;
  }
  // Kokoro v1.1-zh layout: 3..57 are zf_* (female), 58..102 are zm_* (male)
  if (gender === 'male' && parsed < 58) return 60;
  if (gender === 'female' && parsed >= 58) return 12;
  return parsed;
}

async function synthesizeWithQwen3Tts(
  settings: EngineSettings,
  vram: VramCoordinator | undefined,
  params: TtsSynthParams,
  outputWavPath: string,
  abortSignal?: AbortSignal,
): Promise<void> {
  let baseUrl = `http://127.0.0.1:${settings.tts.qwenPort || 18090}`;
  if (vram) {
    baseUrl = await vram.ensureQwenTtsRunning(settings);
  }

  const speaker = resolveQwenSpeaker(params.speakerId, params.gender, params.ageGroup);
  const emotionPreset = EMOTION_PRESETS[params.emotion ?? 'neutral'];
  const instruct = emotionPreset?.instructZh || '';
  const hasCjk = /[\u4e00-\u9fff]/.test(params.text);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-qwentts-'));
  const rawWavPath = path.join(tmpDir, 'qwen_raw.wav');
  try {
    const preparedRefWav = await ensureWavRefAudio(params.refAudioAbsPath, tmpDir);
    const seed = computeCharacterSeed(preparedRefWav || speaker);
    const rawRate = (params.rate ?? 1.0) * (1 + ((emotionPreset?.rateMul ?? 1.0) - 1.0) * 0.45);
    const safeTempo = Math.max(0.92, Math.min(1.08, rawRate));

    const bodyStr = JSON.stringify({
      text: params.text,
      speaker,
      language: hasCjk ? 'Chinese' : 'English',
      instruct,
      ref_audio_path: preparedRefWav || '',
      seed,
    });
    const requestSignal = abortSignal
      ? AbortSignal.any([AbortSignal.timeout(90000), abortSignal])
      : AbortSignal.timeout(90000);
    const postTts = () =>
      fetch(`${baseUrl}/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Connection: 'close' },
        signal: requestSignal,
        body: bodyStr,
      });

    let res: Response;
    try {
      res = await postTts();
    } catch (err) {
      if (vram && !/abort/i.test(err instanceof Error ? err.name : '')) {
        await vram.stopQwenTtsServer();
        baseUrl = await vram.ensureQwenTtsRunning(settings);
        res = await postTts();
      } else {
        throw err;
      }
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw new Error(`Qwen3-TTS 合成失败 (${res.status}): ${errText.slice(0, 220)}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(rawWavPath, buf);
    await normalizeToStandardWav(rawWavPath, outputWavPath, 1.0, safeTempo);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function synthesizeWithSherpaOnnx(
  settings: EngineSettings,
  params: TtsSynthParams,
  outputWavPath: string,
): Promise<void> {
  const {
    sherpaExePath,
    sherpaModelPath,
    sherpaVoicesPath,
    sherpaTokensPath,
    sherpaDataDir,
    sherpaLexiconPath,
  } = settings.tts;
  if (!sherpaExePath || !sherpaModelPath || !sherpaTokensPath) {
    throw new Error('请先在本地引擎页配置 Sherpa-ONNX 可执行文件、模型与 tokens 路径');
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-sherpa-'));
  const rawWavPath = path.join(tmpDir, 'sherpa.wav');
  try {
    const sid = resolveKokoroSid(params.speakerId, params.gender);
    const emotionPreset = EMOTION_PRESETS[params.emotion ?? 'neutral'];
    const effectiveRate = Math.max(0.7, Math.min(1.4, (params.rate ?? 1.0) * emotionPreset.rateMul));
    const lengthScale = (1 / effectiveRate).toFixed(2);

    const args = [
      `--kokoro-model=${sherpaModelPath}`,
      `--kokoro-tokens=${sherpaTokensPath}`,
      `--sid=${sid}`,
      `--num-threads=4`,
      `--kokoro-length-scale=${lengthScale}`,
      `--output-filename=${rawWavPath}`,
    ];
    if (sherpaVoicesPath) args.push(`--kokoro-voices=${sherpaVoicesPath}`);
    if (sherpaDataDir) args.push(`--kokoro-data-dir=${sherpaDataDir}`);
    if (sherpaLexiconPath) args.push(`--kokoro-lexicon=${sherpaLexiconPath}`);

    const modelFolder = path.dirname(sherpaModelPath);
    const fsts: string[] = [];
    for (const fstName of ['date-zh.fst', 'number-zh.fst', 'phone-zh.fst']) {
      const candidate = path.join(modelFolder, fstName);
      try {
        await fs.access(candidate);
        fsts.push(candidate);
      } catch {
        // optional
      }
    }
    if (fsts.length > 0) {
      args.push(`--tts-rule-fsts=${fsts.join(',')}`);
    }
    args.push(params.text);

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(sherpaExePath, args, {
        cwd: path.dirname(sherpaExePath),
        windowsHide: true,
      });
      let err = '';
      proc.stderr.on('data', (d) => {
        err += d.toString();
      });
      proc.on('error', reject);
      proc.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Sherpa-ONNX 推理失败: ${err.slice(-280)}`));
      });
    });

    const agePitchMul = params.ageGroup
      ? CHARACTER_AGE_GROUPS[params.ageGroup].kokoroPitchMul
      : 1.0;
    await normalizeToStandardWav(rawWavPath, outputWavPath, agePitchMul);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function synthesizeWithHttpLocal(
  settings: EngineSettings,
  params: TtsSynthParams,
  outputWavPath: string,
): Promise<void> {
  const baseUrl = settings.tts.httpBaseUrl.replace(/\/$/, '');
  if (!baseUrl) throw new Error('请填写本地 HTTP TTS 服务地址');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-httptts-'));
  const rawAudioPath = path.join(tmpDir, 'resp.audio');
  try {
    let res: Response;
    if (settings.tts.httpEngineType === 'indextts' || settings.tts.httpEngineType === 'cosyvoice') {
      const form = new FormData();
      form.append('text', params.text);
      form.append('emotion', params.emotion ?? 'neutral');
      form.append('speed', String(params.rate ?? 1.0));
      form.append('voice', params.speakerId || settings.tts.httpDefaultVoice || 'default');
      if (params.refAudioAbsPath) {
        const refBytes = await fs.readFile(params.refAudioAbsPath);
        form.append('reference_audio', new Blob([refBytes]), path.basename(params.refAudioAbsPath));
      }
      res = await fetch(`${baseUrl}/tts`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(45000),
      });
      if (res.status === 404) {
        // Retry standard OpenAI /v1/audio/speech endpoint
        res = await fetch(`${baseUrl}/v1/audio/speech`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: settings.tts.httpEngineType,
            input: params.text,
            voice: params.speakerId || settings.tts.httpDefaultVoice || 'alloy',
            speed: params.rate ?? 1.0,
            response_format: 'wav',
          }),
          signal: AbortSignal.timeout(45000),
        });
      }
    } else {
      res = await fetch(`${baseUrl}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'tts-1',
          input: params.text,
          voice: params.speakerId || settings.tts.httpDefaultVoice || 'alloy',
          speed: params.rate ?? 1.0,
          response_format: 'wav',
        }),
        signal: AbortSignal.timeout(45000),
      });
    }

    if (!res.ok) {
      throw new Error(`本地语音接口返回 HTTP ${res.status}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(rawAudioPath, buf);
    await normalizeToStandardWav(rawAudioPath, outputWavPath, 1.0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function synthesizeSpeech(
  settings: EngineSettings,
  params: TtsSynthParams,
  outputWavPath: string,
  vram?: VramCoordinator,
  abortSignal?: AbortSignal,
): Promise<{ audioPath: string; durationSec: number }> {
  const cleanText = stripStageDirections(params.text).trim();
  if (!cleanText) {
    throw new Error('配音台词不能为空');
  }
  const ttsText =
    /[\u4e00-\u9fff]/.test(cleanText) && !/[。！？!?…\.\n]$/.test(cleanText)
      ? `${cleanText}。`
      : cleanText;
  const cleanParams: TtsSynthParams = { ...params, text: ttsText };

  if (settings.tts.provider === 'qwen3_tts') {
    await synthesizeWithQwen3Tts(settings, vram, cleanParams, outputWavPath, abortSignal);
  } else if (settings.tts.provider === 'sherpa_onnx') {
    await synthesizeWithSherpaOnnx(settings, cleanParams, outputWavPath);
  } else if (settings.tts.provider === 'http_local') {
    await synthesizeWithHttpLocal(settings, cleanParams, outputWavPath);
  } else {
    await synthesizeWithWindowsSapi(settings, cleanParams, outputWavPath);
  }

  const durationSec = await probeMediaDuration(outputWavPath);
  return { audioPath: outputWavPath, durationSec: Math.max(0.5, durationSec) };
}
