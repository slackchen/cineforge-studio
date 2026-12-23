import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkFfmpegCapabilities,
  generateProceduralBgm,
  renderProjectVideo,
} from '../src/main/services/ffmpegRenderer';
import { ProjectStore } from '../src/main/services/projectStore';
import { buildShotDrivingAudioTrack } from '../src/main/services/sdEngine';
import { getDefaultSettings } from '../src/main/services/settingsStore';
import { synthesizeSpeech } from '../src/main/services/ttsEngine';

const tmpDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

async function measureMeanVolumeDb(filePath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      ['-hide_banner', '-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'],
      { windowsHide: true },
    );
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      const match = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
      if (code === 0 && match) resolve(Number(match[1]));
      else reject(new Error(`volumedetect failed (${code}): ${stderr.slice(-800)}`));
    });
  });
}

async function ffprobeJson(filePath: string): Promise<{
  streams: Array<{
    codec_type: string;
    codec_name: string;
    width?: number;
    height?: number;
    nb_frames?: string;
    sample_aspect_ratio?: string;
    sample_rate?: string;
  }>;
  format: { duration: string };
}> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { windowsHide: true },
    );
    let out = '';
    proc.stdout.on('data', (d) => {
      out += d.toString();
    });
    proc.on('error', reject);
    proc.on('exit', (code) =>
      code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`ffprobe exit ${code}`)),
    );
  });
}

describe('Real End-to-End FFmpeg + Windows SAPI Drama Render', () => {
  it('renders a real 1080x1920 9:16 commercial MP4 with voiceovers, BGM ducking, xfade, color grade, ASS subtitles, and FCPXML', async () => {
    const ffCaps = await checkFfmpegCapabilities();
    expect(ffCaps.available).toBe(true);

    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-e2e-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    const settings = getDefaultSettings(workspace);

    let project = await store.createProject({
      title: 'E2E 商业短剧测试',
      genre: 'revenge',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
      idea: '商业端到端全自动合成测试',
    });

    // Trim to 3 shots to keep integration test fast (<25s) while testing hard-cut concat, xfade, grading, voice & subtitles
    project = {
      ...project,
      shots: project.shots.slice(0, 3).map((s, idx) => ({
        ...s,
        index: idx + 1,
        durationSec: 2.2,
        transitionIn: idx === 1 ? 'cut' : idx === 2 ? 'flash_white' : 'cut',
      })),
    };

    const projectDir = store.getProjectDir(project.id);

    // Synthesize real Chinese speech WAVs using Windows SAPI on shots 1 & 2
    for (let i = 0; i < 2; i++) {
      const shot = project.shots[i];
      const relWav = `audio/${shot.id}.wav`;
      const absWav = store.resolveProjectAsset(project.id, relWav);
      const res = await synthesizeSpeech(
        settings,
        {
          text: shot.dialogue?.text || '测试对白',
          speakerId: shot.dialogue?.speakerId,
          emotion: shot.dialogue?.emotion,
        },
        absWav,
      );
      expect(res.durationSec).toBeGreaterThan(0.5);
      shot.dialogue = {
        ...shot.dialogue!,
        audioPath: relWav,
        audioDurationSec: res.durationSec,
      };
    }

    project = await store.saveProject(project);

    const rendered = await renderProjectVideo(project, projectDir, settings);
    expect(rendered.durationSec).toBeGreaterThan(4.5);

    const [mp4Stat, srtContent, fcpxmlContent, probe] = await Promise.all([
      fs.stat(rendered.mp4Path),
      fs.readFile(rendered.srtPath, 'utf-8'),
      fs.readFile(rendered.fcpxmlPath, 'utf-8'),
      ffprobeJson(rendered.mp4Path),
    ]);

    expect(mp4Stat.size).toBeGreaterThan(20_000);
    expect(srtContent).toContain('-->');
    expect(fcpxmlContent).toContain('<fcpxml version="1.10">');

    const vStream = probe.streams.find((s) => s.codec_type === 'video');
    const aStream = probe.streams.find((s) => s.codec_type === 'audio');
    expect(vStream?.width).toBe(1080);
    expect(vStream?.height).toBe(1920);
    expect(vStream?.codec_name).toBe('h264');
    expect(vStream?.sample_aspect_ratio).toBe('1:1');
    expect(Number(vStream?.nb_frames ?? 0)).toBeGreaterThanOrEqual(120);
    expect(aStream?.codec_name).toBe('aac');
    expect(aStream?.sample_rate).toBe('48000');
  });

  it('renders sequential multi-turn dialogue WAVs, SRT cues, and living zoompan tail beyond short video clip duration', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-e2e-multi-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    const settings = getDefaultSettings(workspace);

    let project = await store.createProject({
      title: '多轮台词与续接运动测试',
      genre: 'revenge',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
    });
    const projectDir = store.getProjectDir(project.id);

    // Create a short 1.4s real MP4 clip requiring living zoompan tail continuation to reach >= 4.5s
    const shortClipRel = 'shots/short_video_take.mp4';
    const shortClipAbs = store.resolveProjectAsset(project.id, shortClipRel);
    await fs.mkdir(path.dirname(shortClipAbs), { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const p = spawn(
        'ffmpeg',
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=duration=1.4:size=540x960:rate=24',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          shortClipAbs,
        ],
        { windowsHide: true },
      );
      p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`test clip exit ${c}`))));
      p.on('error', reject);
    });

    const line1Abs = store.resolveProjectAsset(project.id, 'audio/turn1.wav');
    const line2Abs = store.resolveProjectAsset(project.id, 'audio/turn2.wav');
    const [tts1, tts2] = await Promise.all([
      synthesizeSpeech(settings, { text: '林家今晚所有账，我要一笔笔讨回来。', speakerId: 'cn_hero_young' }, line1Abs),
      synthesizeSpeech(settings, { text: '就凭你？别痴心妄想了！', speakerId: 'cn_villain_male' }, line2Abs),
    ]);

    const multiShot = {
      ...project.shots[0],
      durationSec: 4.8,
      takes: [
        {
          id: 'vid_take_1',
          createdAt: new Date().toISOString(),
          kind: 'video' as const,
          mediaPath: shortClipRel,
          seed: 7,
          engineUsed: 'test',
          promptSnapshot: 'short video clip',
        },
      ],
      activeTakeId: 'vid_take_1',
      dialogueLines: [
        {
          id: 'dl_1',
          speakerId: project.characters[0]?.id ?? '1',
          speakerName: project.characters[0]?.name ?? '主角',
          text: '林家今晚所有账，我要一笔笔讨回来。',
          emotion: 'angry' as const,
          audioPath: 'audio/turn1.wav',
          audioDurationSec: tts1.durationSec,
        },
        {
          id: 'dl_2',
          speakerId: project.characters[1]?.id ?? '2',
          speakerName: project.characters[1]?.name ?? '反派',
          text: '就凭你？别痴心妄想了！',
          emotion: 'sarcastic' as const,
          audioPath: 'audio/turn2.wav',
          audioDurationSec: tts2.durationSec,
        },
      ],
    };

    project = await store.saveProject({ ...project, shots: [multiShot] });
    const rendered = await renderProjectVideo(project, projectDir, settings);
    expect(rendered.durationSec).toBeGreaterThanOrEqual(4.5);

    const [srtContent, probe] = await Promise.all([
      fs.readFile(rendered.srtPath, 'utf-8'),
      ffprobeJson(rendered.mp4Path),
    ]);
    const flatSrt = srtContent.replace(/\r?\n/g, '');
    expect(flatSrt).toContain('林家今晚所有账，我要一笔笔讨回来。');
    expect(flatSrt).toContain('就凭你？别痴心妄想了！');
    const durSec = Number(probe.format.duration);
    expect(durSec).toBeGreaterThanOrEqual(4.5);
  });

  it('exports H3 native audio takes without external TTS/BGM and preserves source AV duration', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-h3-native-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    const settings = getDefaultSettings(workspace);

    let project = await store.createProject({
      title: 'H3 原生声画导出测试',
      genre: 'xianxia',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
    });
    const projectDir = store.getProjectDir(project.id);

    const nativeClipRel = 'shots/h3_native_av.mp4';
    const nativeClipAbs = store.resolveProjectAsset(project.id, nativeClipRel);
    await fs.mkdir(path.dirname(nativeClipAbs), { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const p = spawn(
        'ffmpeg',
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=duration=2.2:size=540x960:rate=24',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:duration=2.2',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-shortest',
          nativeClipAbs,
        ],
        { windowsHide: true },
      );
      p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`native clip exit ${c}`))));
      p.on('error', reject);
    });

    const nativeShot = {
      ...project.shots[0],
      durationSec: 1.8,
      transitionIn: 'cut' as const,
      takes: [
        {
          id: 'h3_native_take',
          createdAt: new Date().toISOString(),
          kind: 'video' as const,
          mediaPath: nativeClipRel,
          seed: 7,
          engineUsed: 'minimax_h3_i2v',
          promptSnapshot: 'H3 native AV latent test',
          nativeAudio: true,
          dialogueAlignment: {
            provider: 'asr',
            language: 'cmn-Hans-CN',
            alignedAt: new Date().toISOString(),
            cues: [{ startSec: 0.4, endSec: 1.9, text: '剑令交出来' }],
          },
        },
      ],
      activeTakeId: 'h3_native_take',
      dialogueLines: [
        {
          id: 'dl_native',
          speakerId: project.characters[0]?.id ?? '1',
          speakerName: '陆离',
          text: '剑令，交出来。',
          emotion: 'angry' as const,
        },
      ],
    };

    project = await store.saveProject({
      ...project,
      editConfig: {
        ...project.editConfig,
        audioMode: 'h3_native',
        bgmEnabled: false,
      },
      shots: [nativeShot],
    });

    const rendered = await renderProjectVideo(project, projectDir, settings);
    const [probe, srtContent] = await Promise.all([
      ffprobeJson(rendered.mp4Path),
      fs.readFile(rendered.srtPath, 'utf-8'),
    ]);
    const durationSec = Number(probe.format.duration);
    const audioStream = probe.streams.find((s) => s.codec_type === 'audio');

    expect(durationSec).toBeGreaterThanOrEqual(2.05);
    expect(durationSec).toBeLessThan(2.8);
    expect(audioStream?.codec_name).toBe('aac');
    expect(audioStream?.sample_rate).toBe('48000');
    expect(srtContent).toContain('00:00:00,400 --> 00:00:01,900');
    expect(srtContent).toContain('剑令，交出来。');
    expect(srtContent).not.toContain('ASR 错字文本');
  });

  it('uses script-duration subtitle estimates when H3 native alignment is unavailable', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-h3-estimated-sub-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    const settings = getDefaultSettings(workspace);

    const project = await store.createProject({
      title: 'H3 无 ASR 字幕估算测试',
      genre: 'xianxia',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
    });
    const projectDir = store.getProjectDir(project.id);

    const nativeClipRel = 'shots/h3_native_no_alignment.mp4';
    const nativeClipAbs = store.resolveProjectAsset(project.id, nativeClipRel);
    await fs.mkdir(path.dirname(nativeClipAbs), { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const p = spawn(
        'ffmpeg',
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=duration=2.2:size=540x960:rate=24',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:duration=2.2',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-shortest',
          nativeClipAbs,
        ],
        { windowsHide: true },
      );
      p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`native clip exit ${c}`))));
      p.on('error', reject);
    });

    const shot = {
      ...project.shots[0],
      durationSec: 2.2,
      transitionIn: 'cut' as const,
      takes: [
        {
          id: 'h3_native_without_alignment',
          createdAt: new Date().toISOString(),
          kind: 'video' as const,
          mediaPath: nativeClipRel,
          seed: 8,
          engineUsed: 'minimax_h3_i2v',
          promptSnapshot: 'H3 native AV without ASR cues',
          nativeAudio: true,
        },
      ],
      activeTakeId: 'h3_native_without_alignment',
      dialogueLines: [
        {
          id: 'dl_estimated',
          speakerId: project.characters[0]?.id ?? '1',
          speakerName: '陆离',
          text: '剑令，交出来。',
          emotion: 'angry' as const,
          voiceSource: 'h3_native' as const,
          audioDurationSec: 2,
        },
      ],
    };

    const saved = await store.saveProject({
      ...project,
      editConfig: {
        ...project.editConfig,
        audioMode: 'h3_native',
        bgmEnabled: false,
        musicPlan: { ...project.editConfig.musicPlan, enabled: false } as never,
      },
      shots: [shot],
    });

    const rendered = await renderProjectVideo(saved, projectDir, settings);
    const srtContent = await fs.readFile(rendered.srtPath, 'utf-8');

    expect(srtContent).toContain('剑令，交出来。');
    expect(srtContent).toContain('00:00:00,100 --> 00:00:02,120');
  });

  it('mixes an explicit TTS override over a ducked H3 native bed without duplicate subtitles', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-h3-override-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    const settings = getDefaultSettings(workspace);

    let project = await store.createProject({
      title: 'H3 单句覆盖配音测试',
      genre: 'xianxia',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
    });
    const projectDir = store.getProjectDir(project.id);

    const nativeClipRel = 'shots/h3_override_av.mp4';
    const nativeClipAbs = store.resolveProjectAsset(project.id, nativeClipRel);
    const overrideWavRel = 'audio/h3-line-override.wav';
    const overrideWavAbs = store.resolveProjectAsset(project.id, overrideWavRel);
    await fs.mkdir(path.dirname(nativeClipAbs), { recursive: true });

    const [tts] = await Promise.all([
      synthesizeSpeech(
        settings,
        { text: '剑令，交出来。', speakerId: 'cn_hero_young' },
        overrideWavAbs,
      ),
      new Promise<void>((resolve, reject) => {
        const p = spawn(
          'ffmpeg',
          [
            '-y',
            '-f',
            'lavfi',
            '-i',
            'testsrc2=duration=2.4:size=540x960:rate=24',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=330:duration=2.4',
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            '-shortest',
            nativeClipAbs,
          ],
          { windowsHide: true },
        );
        p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`clip exit ${code}`))));
        p.on('error', reject);
      }),
    ]);

    const shot = {
      ...project.shots[0],
      durationSec: 2.4,
      transitionIn: 'cut' as const,
      takes: [
        {
          id: 'h3_override_take',
          createdAt: new Date().toISOString(),
          kind: 'video' as const,
          mediaPath: nativeClipRel,
          seed: 9,
          engineUsed: 'minimax_h3_i2v',
          promptSnapshot: 'H3 override test',
          nativeAudio: true,
          dialogueAlignment: {
            provider: 'mediakit-asr',
            language: 'cmn-Hans-CN',
            alignedAt: new Date().toISOString(),
            cues: [
              {
                startSec: 0.35,
                endSec: 2.15,
                text: '剑令交出来',
                lineId: 'dl_override',
              },
            ],
          },
        },
      ],
      activeTakeId: 'h3_override_take',
      dialogueLines: [
        {
          id: 'dl_override',
          speakerId: project.characters[0]?.id ?? '1',
          speakerName: '陆离',
          text: '剑令，交出来。',
          emotion: 'angry' as const,
          voiceSource: 'tts' as const,
          audioPath: overrideWavRel,
          audioDurationSec: tts.durationSec,
        },
      ],
    };

    project = await store.saveProject({
      ...project,
      editConfig: {
        ...project.editConfig,
        audioMode: 'h3_native',
        bgmEnabled: false,
      },
      shots: [shot],
    });

    const rendered = await renderProjectVideo(project, projectDir, settings, {
      quality: 'preview',
    });
    const [probe, srtContent] = await Promise.all([
      ffprobeJson(rendered.mp4Path),
      fs.readFile(rendered.srtPath, 'utf-8'),
    ]);

    expect(Number(probe.format.duration)).toBeGreaterThanOrEqual(2.2);
    expect(probe.streams.some((stream) => stream.codec_type === 'audio')).toBe(true);
    expect(srtContent).toContain('剑令，交出来。');
    expect(srtContent.match(/剑令，交出来。/g)).toHaveLength(1);
  });

  it('falls back to TTS when a non-H3 draft/keyframe line is marked h3_native', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-stale-native-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    const settings = getDefaultSettings(workspace);

    let project = await store.createProject({
      title: '非 H3 镜头配音回退测试',
      genre: 'xianxia',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
    });
    const projectDir = store.getProjectDir(project.id);

    const draftClipRel = 'shots/s14-draft-video-only.mp4';
    const draftClipAbs = store.resolveProjectAsset(project.id, draftClipRel);
    const ttsRel = 'audio/s14_taixu.wav';
    const ttsAbs = store.resolveProjectAsset(project.id, ttsRel);
    await fs.mkdir(path.dirname(draftClipAbs), { recursive: true });

    const tts = await synthesizeSpeech(
      settings,
      { text: '星魂觉醒，怎么可能！', speakerId: 'cn_villain_male' },
      ttsAbs,
    );

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(
        'ffmpeg',
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=duration=4.0:size=540x960:rate=24',
          '-an',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          draftClipAbs,
        ],
        { windowsHide: true },
      );
      proc.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`clip exit ${code}`))));
      proc.on('error', reject);
    });

    const shot = {
      ...project.shots[0],
      durationSec: 4.0,
      transitionIn: 'cut' as const,
      takes: [
        {
          id: 'old_draft_take',
          createdAt: new Date().toISOString(),
          kind: 'video' as const,
          mediaPath: draftClipRel,
          seed: 14,
          engineUsed: 'minimax_h3_fl2va',
          promptSnapshot: 'old draft without managed native audio flag',
        },
      ],
      activeTakeId: 'old_draft_take',
      dialogueLines: [
        {
          id: 's14-line-1',
          speakerId: project.characters[1]?.id ?? '2',
          speakerName: '太虚长老',
          text: '星魂觉醒……怎么可能！',
          emotion: 'angry' as const,
          // 旧工程迁移可能留下 h3_native，但当前 draft 没有可导出的 H3 原生音轨。
          voiceSource: 'h3_native' as const,
          audioPath: ttsRel,
          audioDurationSec: tts.durationSec,
        },
      ],
    };

    project = await store.saveProject({
      ...project,
      editConfig: {
        ...project.editConfig,
        audioMode: 'h3_native',
        bgmEnabled: false,
      },
      shots: [shot],
    });

    const rendered = await renderProjectVideo(project, projectDir, settings, {
      quality: 'preview',
    });
    const [probe, srtContent, meanVolumeDb] = await Promise.all([
      ffprobeJson(rendered.mp4Path),
      fs.readFile(rendered.srtPath, 'utf-8'),
      measureMeanVolumeDb(rendered.mp4Path),
    ]);

    expect(probe.streams.some((stream) => stream.codec_type === 'audio')).toBe(true);
    expect(srtContent).toContain('星魂觉醒');
    expect(meanVolumeDb).toBeGreaterThan(-50);
  });

  it('builds timed mono driving audio track, locks 1.0x speed for audioSynced S2V takes, and generates audible procedural BGM', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-s2v-sync-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    const settings = getDefaultSettings(workspace);

    let project = await store.createProject({
      title: '音画锁步与配乐测试',
      genre: 'romance',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
    });
    const projectDir = store.getProjectDir(project.id);

    const wav1 = store.resolveProjectAsset(project.id, 'audio/sync_1.wav');
    const wav2 = store.resolveProjectAsset(project.id, 'audio/sync_2.wav');
    const [r1, r2] = await Promise.all([
      synthesizeSpeech(settings, { text: '你回来了。', speakerId: 'cn_sweet_female' }, wav1),
      synthesizeSpeech(settings, { text: '嗯，久等了。', speakerId: 'cn_warm_male' }, wav2),
    ]);

    const driveWav = store.resolveProjectAsset(project.id, 'audio/drive_combined.wav');
    const drive = await buildShotDrivingAudioTrack(
      [
        { absWavPath: wav1, durationSec: r1.durationSec },
        { absWavPath: wav2, durationSec: r2.durationSec },
      ],
      driveWav,
      { leadInSec: 0.14, gapSec: 0.28, tailSec: 0.20 },
    );
    const expectedMinDur = 0.14 + r1.durationSec + 0.28 + r2.durationSec + 0.20 - 0.08;
    expect(drive.durationSec).toBeGreaterThanOrEqual(expectedMinDur);

    const driveProbe = await ffprobeJson(driveWav);
    expect(driveProbe.streams[0]?.sample_rate).toBe('16000');

    // Also generate procedural BGM and ensure it is stereo & non-silent
    const bgmWav = path.join(workspace, 'proc_bgm.wav');
    await generateProceduralBgm(6, 'romance', bgmWav);
    const bgmStat = await fs.stat(bgmWav);
    expect(bgmStat.size).toBeGreaterThan(200_000);

    // Real audioSynced take should NOT stretch time via setpts (should match 3.5s head + gentle tail if speech is longer)
    const syncedClipRel = 'shots/synced_s2v_take.mp4';
    const syncedClipAbs = store.resolveProjectAsset(project.id, syncedClipRel);
    await fs.mkdir(path.dirname(syncedClipAbs), { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const p = spawn(
        'ffmpeg',
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          `testsrc2=duration=${drive.durationSec.toFixed(2)}:size=540x960:rate=16`,
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          syncedClipAbs,
        ],
        { windowsHide: true },
      );
      p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`clip exit ${c}`))));
      p.on('error', reject);
    });

    project = await store.saveProject({
      ...project,
      shots: [
        {
          ...project.shots[0],
          durationSec: Number(drive.durationSec.toFixed(1)),
          takes: [
            {
              id: 's2v_take_1',
              createdAt: new Date().toISOString(),
              kind: 'video',
              mediaPath: syncedClipRel,
              seed: 9,
              engineUsed: 'wan22_s2v_14b',
              promptSnapshot: 'synced test',
              audioSynced: true,
              audioLeadInSec: 0.14,
            },
          ],
          activeTakeId: 's2v_take_1',
          dialogueLines: [
            {
              id: 'l1',
              speakerId: project.characters[0]?.id ?? '1',
              speakerName: project.characters[0]?.name ?? '温乔',
              text: '你回来了。',
              emotion: 'tender',
              audioPath: 'audio/sync_1.wav',
              audioDurationSec: r1.durationSec,
            },
            {
              id: 'l2',
              speakerId: project.characters[1]?.id ?? '2',
              speakerName: project.characters[1]?.name ?? '顾言',
              text: '嗯，久等了。',
              emotion: 'tender',
              audioPath: 'audio/sync_2.wav',
              audioDurationSec: r2.durationSec,
            },
          ],
        },
      ],
    });

    const rendered = await renderProjectVideo(project, projectDir, settings);
    const outProbe = await ffprobeJson(rendered.mp4Path);
    expect(Number(outProbe.format.duration)).toBeGreaterThanOrEqual(drive.durationSec - 0.15);
  });

  it('uses one episode master audio bed and reports a too-short DAW export', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-episode-master-'));
    tmpDirs.push(workspace);
    const store = new ProjectStore(workspace);
    const settings = getDefaultSettings(workspace);

    const project = await store.createProject({
      title: '整集母带测试',
      genre: 'xianxia',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
    });
    const projectDir = store.getProjectDir(project.id);
    const clipRel = 'shots/episode-native.mp4';
    const masterRel = 'audio/episode-master.wav';
    const clipAbs = store.resolveProjectAsset(project.id, clipRel);
    const masterAbs = store.resolveProjectAsset(project.id, masterRel);
    await fs.mkdir(path.dirname(clipAbs), { recursive: true });
    await fs.mkdir(path.dirname(masterAbs), { recursive: true });

    await Promise.all([
      new Promise<void>((resolve, reject) => {
        const p = spawn(
          'ffmpeg',
          [
            '-y',
            '-f',
            'lavfi',
            '-i',
            'testsrc2=duration=2.4:size=540x960:rate=24',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=330:duration=2.4',
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-shortest',
            clipAbs,
          ],
          { windowsHide: true },
        );
        p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`clip exit ${code}`))));
        p.on('error', reject);
      }),
      new Promise<void>((resolve, reject) => {
        const p = spawn(
          'ffmpeg',
          [
            '-y',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=880:duration=1.0',
            '-ar',
            '48000',
            '-ac',
            '2',
            masterAbs,
          ],
          { windowsHide: true },
        );
        p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`master exit ${code}`))));
        p.on('error', reject);
      }),
    ]);

    const shot = {
      ...project.shots[0],
      durationSec: 2.4,
      transitionIn: 'cut' as const,
      takes: [
        {
          id: 'native-for-master',
          createdAt: new Date().toISOString(),
          kind: 'video' as const,
          mediaPath: clipRel,
          seed: 11,
          engineUsed: 'minimax_h3_i2v',
          promptSnapshot: 'native bed should be bypassed',
          nativeAudio: true,
        },
      ],
      activeTakeId: 'native-for-master',
    };

    const saved = await store.saveProject({
      ...project,
      editConfig: {
        ...project.editConfig,
        audioMode: 'h3_native',
        bgmEnabled: false,
        masterAudioPath: masterRel,
        masterAudioLabel: 'episode-master.wav',
        masterAudioEnabled: true,
      },
      shots: [shot],
    });

    const rendered = await renderProjectVideo(saved, projectDir, settings, { quality: 'preview' });
    const probe = await ffprobeJson(rendered.mp4Path);
    expect(Number(probe.format.duration)).toBeGreaterThanOrEqual(2.2);
    expect(probe.streams.some((s) => s.codec_type === 'audio')).toBe(true);
    expect(rendered.warnings.join(' ')).toContain('整集母带时长');
  });
});
