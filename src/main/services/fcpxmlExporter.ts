import path from 'node:path';
import type { DramaProject } from '../../shared/types';

export interface FcpxmlClipEntry {
  id: string;
  name: string;
  absMediaPath: string;
  startSec: number;
  durationSec: number;
  absAudioPath?: string;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toFileUrl(absPath: string): string {
  const normalized = path.resolve(absPath).replace(/\\/g, '/');
  return encodeURI(normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`);
}

function secToRational(sec: number, fps: number): string {
  const frames = Math.max(1, Math.round(sec * fps));
  return `${frames}/${fps}s`;
}

export function buildFcpxml(project: DramaProject, clips: FcpxmlClipEntry[]): string {
  const fps = project.editConfig.fps || 24;
  const isVertical = project.aspectRatio === '9:16';
  const width = isVertical ? 1080 : 1920;
  const height = isVertical ? 1920 : 1080;

  let totalSec = 0;
  for (const clip of clips) {
    totalSec = Math.max(totalSec, clip.startSec + clip.durationSec);
  }

  const assetsXml = clips
    .map((clip, i) => {
      const dur = secToRational(clip.durationSec, fps);
      const videoAsset = `    <asset id="r_vid_${i + 1}" name="${escapeXml(clip.name)}" src="${escapeXml(toFileUrl(clip.absMediaPath))}" start="0s" duration="${dur}" hasVideo="1" format="r1"/>`;
      const audioAsset = clip.absAudioPath
        ? `\n    <asset id="r_aud_${i + 1}" name="${escapeXml(clip.name)}_vo" src="${escapeXml(toFileUrl(clip.absAudioPath))}" start="0s" duration="${dur}" hasAudio="1" audioSources="1" audioChannels="1" audioRate="48000"/>`
        : '';
      return videoAsset + audioAsset;
    })
    .join('\n');

  const spineClipsXml = clips
    .map((clip, i) => {
      const offset = secToRational(clip.startSec, fps);
      const dur = secToRational(clip.durationSec, fps);
      const audioRef = clip.absAudioPath
        ? `\n            <asset-clip lane="-1" offset="0s" ref="r_aud_${i + 1}" name="${escapeXml(clip.name)}_vo" duration="${dur}"/>`
        : '';
      return `          <asset-clip ref="r_vid_${i + 1}" offset="${offset}" name="${escapeXml(clip.name)}" duration="${dur}" start="0s">${audioRef}
          </asset-clip>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
    <format id="r1" name="CineForge_${width}x${height}_${fps}p" frameDuration="1/${fps}s" width="${width}" height="${height}" colorSpace="1-1-1 (Rec. 709)"/>
${assetsXml}
  </resources>
  <library>
    <event name="${escapeXml(project.title)}">
      <project name="${escapeXml(project.title)}">
        <sequence format="r1" duration="${secToRational(totalSec, fps)}" tcStart="0s" tcFormat="NDF">
          <spine>
${spineClipsXml}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
}
