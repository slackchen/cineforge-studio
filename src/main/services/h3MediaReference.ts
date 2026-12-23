import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { probeMediaDuration } from './mediaProbe';

/**
 * 提取上一镜尾部音频作为 H3 R2V 声音参考。
 * 统一转成 32kHz 立体声 PCM，避免源片 AAC/采样率/声道差异影响 Comfy 音频加载。
 */
export async function extractAudioTail(
  inputPath: string,
  outputPath: string,
  tailSec: number,
): Promise<{ durationSec: number; startSec: number }> {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const duration = await probeMediaDuration(inputPath);
  const startSec = duration > tailSec + 0.2 ? Math.max(0, duration - tailSec) : 0;

  const args = [
    '-y',
    '-ss',
    startSec.toFixed(3),
    '-i',
    inputPath,
    '-vn',
    '-ac',
    '2',
    '-ar',
    '32000',
    '-c:a',
    'pcm_s16le',
    outputPath,
  ];

  await new Promise<void>((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 12000) stderr = stderr.slice(-12000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`提取 H3 音频参考失败 (ffmpeg ${code}): ${stderr.slice(-800)}`));
    });
  });

  const outputDuration = await probeMediaDuration(outputPath);
  if (outputDuration <= 0.2) {
    await fs.rm(outputPath, { force: true }).catch(() => undefined);
    throw new Error('提取出的 H3 音频参考过短或没有音频流');
  }
  return { durationSec: outputDuration, startSec };
}

/**
 * 提取上一镜尾部短视频作为 H3 R2V 视觉/同期声桥接参考。
 * 统一转成 H3 友好的 24fps H.264/AAC MP4，避免源封装、像素格式或帧率导致 LoadVideo 失败。
 */
export async function extractVideoTail(
  inputPath: string,
  outputPath: string,
  tailSec: number,
): Promise<{ durationSec: number; startSec: number }> {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const duration = await probeMediaDuration(inputPath);
  const startSec = duration > tailSec + 0.15 ? Math.max(0, duration - tailSec) : 0;

  const args = [
    '-y',
    '-ss',
    startSec.toFixed(3),
    '-i',
    inputPath,
    '-t',
    tailSec.toFixed(3),
    '-vf',
    'fps=24,format=yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '18',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    outputPath,
  ];

  await new Promise<void>((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 16000) stderr = stderr.slice(-16000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`提取 H3 视频桥接参考失败 (ffmpeg ${code}): ${stderr.slice(-1000)}`));
    });
  });

  const outputDuration = await probeMediaDuration(outputPath);
  if (outputDuration < 0.2) {
    await fs.rm(outputPath, { force: true }).catch(() => undefined);
    throw new Error('提取出的 H3 视频桥接参考过短或无法解码');
  }
  return { durationSec: outputDuration, startSec };
}

/**
 * 提取上一镜视频的最后一帧 PNG，用作 H3 多帧参考连贯转场的第 0 帧首帧。
 * 优先从末尾 0.15s 反向取第 1 帧；极短视频失败时回退为全片反向取第 1 帧。
 */
export async function extractLastFrame(
  inputPath: string,
  outputPath: string,
): Promise<string> {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  const runAttempt = (args: string[]) =>
    new Promise<void>((resolve, reject) => {
      const proc = spawn('ffmpeg', args, { windowsHide: true });
      let stderr = '';
      proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
        if (stderr.length > 12000) stderr = stderr.slice(-12000);
      });
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) {
          resolve();
          return;
        }
        reject(new Error(`提取上一镜末帧失败 (ffmpeg ${code}): ${stderr.slice(-800)}`));
      });
    });

  const validateOutput = async () => {
    const stat = await fs.stat(outputPath).catch(() => null);
    return Boolean(stat?.isFile() && stat.size > 1000);
  };

  try {
    await runAttempt([
      '-y',
      '-sseof',
      '-0.15',
      '-i',
      inputPath,
      '-vf',
      'reverse',
      '-frames:v',
      '1',
      outputPath,
    ]);
    if (await validateOutput()) return outputPath;
  } catch {
    // 极短视频可能无法从 -0.15s seek，回退为全片反向取末帧。
  }

  await runAttempt([
    '-y',
    '-i',
    inputPath,
    '-vf',
    'reverse',
    '-frames:v',
    '1',
    outputPath,
  ]);
  if (await validateOutput()) return outputPath;

  await fs.rm(outputPath, { force: true }).catch(() => undefined);
  throw new Error('提取上一镜末帧失败：输出图片为空或无效');
}

/**
 * 精准提取上一镜尾部指定帧数（5 或 22 帧）的 24fps 视频 + 32kHz 立体声音轨 MP4，
 * 供 MiniMaxH3AddGuide 在 frame_idx=0 处做真实 AV 尾段续接。
 */
export async function extractVideoTailFrames(
  inputPath: string,
  outputPath: string,
  frameCount: 5 | 22,
): Promise<{ frameCount: number; durationSec: number; startSec: number }> {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const duration = await probeMediaDuration(inputPath);
  const tailSec = frameCount / 24;
  const startSec = Math.max(0, duration - tailSec - 0.04);

  const args = [
    '-y',
    '-ss',
    startSec.toFixed(4),
    '-i',
    inputPath,
    '-vf',
    'fps=24,format=yuv420p',
    '-frames:v',
    String(frameCount),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '16',
    '-ac',
    '2',
    '-ar',
    '32000',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-shortest',
    '-movflags',
    '+faststart',
    outputPath,
  ];

  await new Promise<void>((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 16000) stderr = stderr.slice(-16000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`提取 H3 尾段 ${frameCount} 帧失败 (ffmpeg ${code}): ${stderr.slice(-1000)}`));
    });
  });

  const stat = await fs.stat(outputPath).catch(() => null);
  if (!stat?.isFile() || stat.size < 2000) {
    await fs.rm(outputPath, { force: true }).catch(() => undefined);
    throw new Error(`提取 H3 尾段 ${frameCount} 帧失败：输出文件为空或过小`);
  }
  const outputDuration = await probeMediaDuration(outputPath).catch(() => tailSec);
  return { frameCount, durationSec: outputDuration, startSec };
}

async function hasAudioStream(inputPath: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const proc = spawn(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', inputPath],
      { windowsHide: true },
    );
    let out = '';
    proc.stdout.on('data', (chunk) => {
      out += chunk.toString();
    });
    proc.on('error', () => resolve(false));
    proc.on('close', () => resolve(out.trim().length > 0));
  });
}

/**
 * 帧级精准裁掉 H3 AddGuide 续接生成片开头的前 leadFrames 帧重叠画面与对应音频，
 * 确保剪辑台与最终导出零重帧无缝拼接。
 */
export async function trimLeadingFrames(
  inputPath: string,
  outputPath: string,
  leadFrames: number,
): Promise<{ outputPath: string; durationSec: number; trimmedFrames: number }> {
  if (leadFrames <= 0) {
    await fs.copyFile(inputPath, outputPath);
    const dur = await probeMediaDuration(outputPath).catch(() => 0);
    return { outputPath, durationSec: dur, trimmedFrames: 0 };
  }
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const leadSec = leadFrames / 24;
  const withAudio = await hasAudioStream(inputPath);
  const args = [
    '-y',
    '-i',
    inputPath,
    '-vf',
    `trim=start_frame=${leadFrames},setpts=PTS-STARTPTS`,
    ...(withAudio
      ? ['-af', `atrim=start=${leadSec.toFixed(6)},asetpts=PTS-STARTPTS`, '-c:a', 'aac', '-b:a', '192k']
      : ['-an']),
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-crf',
    '16',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    outputPath,
  ];

  await new Promise<void>((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 16000) stderr = stderr.slice(-16000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`裁剪 H3 前导 ${leadFrames} 帧失败 (ffmpeg ${code}): ${stderr.slice(-1000)}`));
    });
  });

  const durationSec = await probeMediaDuration(outputPath);
  if (durationSec <= 0.5) {
    await fs.rm(outputPath, { force: true }).catch(() => undefined);
    throw new Error(`裁剪 H3 前导 ${leadFrames} 帧失败：输出时长过短 (${durationSec}s)`);
  }
  return { outputPath, durationSec, trimmedFrames: leadFrames };
}
