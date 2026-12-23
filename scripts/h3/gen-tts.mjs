// CineForge H3 EP1 批量配音（本地 Qwen3-TTS）
// 用法: node gen-tts.mjs [--force]
// 产出: audio/tts/<shot>_<idx>_<speaker>.wav + tts-manifest.json
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const PROD = JSON.parse(await fs.readFile(path.join(ROOT, 'productions/duanjian-h3-ep01/production.json'), 'utf8'));

const TTS_URL = process.env.TTS_URL || 'http://127.0.0.1:18090';
const VOICES_DIR = 'E:/project/AI/cineforge-studio/runtime/voices';
const MEDIA = PROD.project.mediaRoot.replace(/\//g, path.sep);
const OUT_DIR = path.join(MEDIA, 'audio', 'tts');
await fs.mkdir(OUT_DIR, { recursive: true });

const SPEAKER_MAP = {
  yunjue: 'cn_hero_young',
  luli: 'cn_rival_cold',
  taixu: 'cn_elder_male',
  narrator: 'cn_narrator_epic',
};
const VOICE_DESC = {
  yunjue: '青年男声，清朗侠气，此刻压抑着伤痛与倔强',
  luli: '青年男声，冷峻锋利，带着傲慢与压迫感',
  taixu: '老年男声，沧桑威严，宗门长老的冷漠与震怒',
  narrator: '浑厚大气的史诗旁白男声，语速沉稳、有悬念感',
};

function seedFor(s) {
  return crypto.createHash('sha1').update(`tts:${s}`).digest().readUInt32BE(0) % 2147483647;
}

async function probeWav(file) {
  try {
    const { stdout } = await execFileP('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file,
    ]);
    return Number.parseFloat(stdout.trim()) || 0;
  } catch { return 0; }
}

async function synth({ text, speaker, emotion, outFile, seed }) {
  const refWav = path.join(VOICES_DIR, `${speaker}.wav`);
  const refOk = await fs.access(refWav).then(() => true).catch(() => false);
  const instruct = `${VOICE_DESC[Object.keys(SPEAKER_MAP).find((k) => SPEAKER_MAP[k] === speaker)] || ''}；${emotion ? `用「${emotion}」的情绪` : ''}自然念白，不要播报腔，句间停顿符合短剧表演。`;
  const body = {
    text,
    speaker,
    language: 'Chinese',
    instruct,
    ref_audio_path: refOk ? refWav.replace(/\\/g, '/') : '',
    seed,
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 180000);
  try {
    const res = await fetch(`${TTS_URL}/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 4096) throw new Error(`audio too small: ${buf.length} bytes`);
    await fs.writeFile(outFile, buf);
  } finally {
    clearTimeout(timer);
  }
}

const force = process.argv.includes('--force');
const manifest = [];
for (const shot of PROD.shots) {
  for (let i = 0; i < shot.dialogue.length; i++) {
    const line = shot.dialogue[i];
    const qwenSpeaker = SPEAKER_MAP[line.speakerId] || 'cn_narrator_epic';
    const file = path.join(OUT_DIR, `${shot.id}_${i}_${line.speakerId}.wav`);
    const rel = path.relative(MEDIA, file).replace(/\\/g, '/');
    let dur = await probeWav(file);
    if (force || dur < 0.3) {
      const seed = seedFor(`${shot.id}:${i}:${line.text}`);
      console.log(`[TTS] ${shot.id}#${i} ${line.speakerId} (${qwenSpeaker}) ${line.text}`);
      let lastErr;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await synth({ text: line.text, speaker: qwenSpeaker, emotion: line.emotion, outFile: file, seed });
          dur = await probeWav(file);
          if (dur >= 0.3) break;
          throw new Error('duration invalid');
        } catch (e) {
          lastErr = e;
          console.warn(`  attempt ${attempt} failed: ${e.message}`);
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
      if (dur < 0.3) throw new Error(`TTS failed for ${shot.id}#${i}: ${lastErr?.message}`);
    } else {
      console.log(`[skip] ${path.basename(file)} ${dur.toFixed(2)}s`);
    }
    manifest.push({
      shotId: shot.id, index: i, speakerId: line.speakerId, qwenSpeaker,
      text: line.text, emotion: line.emotion, file: rel, absPath: file, durationSec: Number(dur.toFixed(3)),
    });
  }
}

// 汇总每个镜头对白时长与建议镜头时长
const byShot = {};
for (const m of manifest) {
  const s = PROD.shots.find((x) => x.id === m.shotId);
  byShot[m.shotId] ??= { plannedSec: s.durationSec, speechSec: 0, lines: [] };
  byShot[m.shotId].speechSec += m.durationSec + (m.index > 0 ? 0.22 : 0);
  byShot[m.shotId].lines.push(m);
}
for (const [id, v] of Object.entries(byShot)) {
  v.suggestedSec = Number(Math.max(v.plannedSec, v.speechSec + 0.7).toFixed(2));
}

const out = { generatedAt: new Date().toISOString(), ttsUrl: TTS_URL, lines: manifest, shots: byShot };
await fs.writeFile(path.join(MEDIA, 'audio', 'tts-manifest.json'), JSON.stringify(out, null, 2));
console.log('TTS MANIFEST DONE:', manifest.length, 'lines ->', path.join(MEDIA, 'audio', 'tts-manifest.json'));
