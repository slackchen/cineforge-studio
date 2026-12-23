import { spawn } from 'node:child_process';

/** 读取媒体容器/主视频流时长；任何探测失败都返回 0，由调用方走安全回退。 */
export function probeMediaDuration(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    const proc = spawn(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { windowsHide: true },
    );
    let out = '';
    proc.stdout.on('data', (d) => {
      out += d.toString();
    });
    proc.on('error', () => resolve(0));
    proc.on('exit', (code) => {
      if (code !== 0) {
        resolve(0);
        return;
      }
      const val = Number.parseFloat(out.trim());
      resolve(Number.isFinite(val) ? val : 0);
    });
  });
}

/** 判断是否存在可解码音频流，避免把无音轨 take 送入原生混音滤镜导致导出失败。 */
/** 读取容器 format tags；H3/ComfyUI 会把完整工作流 prompt 写入 MP4 元数据。 */
export function probeMediaFormatTags(filePath: string): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    const proc = spawn(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format_tags',
        '-of',
        'json',
        filePath,
      ],
      { windowsHide: true },
    );
    let out = '';
    proc.stdout.on('data', (d) => {
      out += d.toString();
    });
    proc.on('error', () => resolve({}));
    proc.on('exit', (code) => {
      if (code !== 0 || !out.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(out) as { format?: { tags?: Record<string, string> } };
        resolve(parsed.format?.tags ?? {});
      } catch {
        resolve({});
      }
    });
  });
}

export function probeMediaHasAudio(filePath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=codec_type',
        '-of',
        'csv=p=0',
        filePath,
      ],
      { windowsHide: true },
    );
    let out = '';
    proc.stdout.on('data', (d) => {
      out += d.toString();
    });
    proc.on('error', () => resolve(false));
    proc.on('exit', (code) => {
      if (code !== 0) {
        resolve(false);
        return;
      }
      resolve(out.trim().includes('audio'));
    });
  });
}
