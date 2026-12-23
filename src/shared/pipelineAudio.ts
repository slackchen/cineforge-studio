import type { PipelineAsset, ShotAudioCue } from './types';

export interface PipelineAudioEntry {
  name: string;
  relPath: string;
  absPath: string;
  url?: string;
}

export interface PipelineAudioMap {
  bgm?: PipelineAudioEntry;
  sfxByShot: Record<string, PipelineAudioEntry[]>;
  sfxCount: number;
}

const AUDIO_EXT = /\.(wav|mp3|m4a|aac|flac|ogg)$/i;

/** 从 s01-thunder-bed.wav、s02_kneel.mp3 等文件名提取镜号。 */
export function shotIdFromAudioName(fileName: string): string | null {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const match = base.match(/^(s\d+)[-_]/i);
  return match ? match[1].toLowerCase() : null;
}

function toEntry(asset: PipelineAsset): PipelineAudioEntry {
  return {
    name: asset.label || asset.relPath.split(/[\\/]/).pop() || asset.relPath,
    relPath: asset.relPath,
    absPath: asset.absPath,
    url: asset.url,
  };
}

/**
 * 从文件型制片管线扫描结果中识别 BGM 与按镜号命名的 SFX。
 * 只做只读归类，不依赖外部混音脚本是否已经执行。
 */
export function buildPipelineAudioMap(
  groups: Record<string, PipelineAsset[]> | undefined | null,
): PipelineAudioMap {
  const assets = Object.values(groups ?? {}).flat();
  const audioAssets = assets.filter(
    (asset) => asset.kind === 'audio' || AUDIO_EXT.test(asset.relPath),
  );

  const bgmCandidates = audioAssets
    .filter((asset) => /(^|[\\/])audio[\\/]bgm[\\/]/i.test(asset.relPath))
    .sort((a, b) => {
      const score = (relPath: string) => {
        const normalized = relPath.replace(/\\/g, '/').toLowerCase();
        let scoreValue = 0;
        if (normalized.includes('procedural-xianxia')) scoreValue += 20;
        if (normalized.includes('bgm')) scoreValue += 5;
        if (/\.(wav|flac)$/i.test(normalized)) scoreValue += 2;
        return scoreValue;
      };
      return score(b.relPath) - score(a.relPath);
    });

  const sfxByShot: Record<string, PipelineAudioEntry[]> = {};
  let sfxCount = 0;
  for (const asset of audioAssets) {
    const normalized = asset.relPath.replace(/\\/g, '/');
    if (!/(^|\/)audio\/sfx\//i.test(normalized)) continue;
    const shotId = shotIdFromAudioName(normalized);
    if (!shotId) continue;
    sfxByShot[shotId] ??= [];
    sfxByShot[shotId].push(toEntry(asset));
    sfxCount += 1;
  }

  for (const list of Object.values(sfxByShot)) {
    list.sort((a, b) => a.relPath.localeCompare(b.relPath));
  }

  return {
    bgm: bgmCandidates[0] ? toEntry(bgmCandidates[0]) : undefined,
    sfxByShot,
    sfxCount,
  };
}

/** 将管线绝对路径音频转换为可持久化的工程内相对 cue。 */
export function toShotAudioCue(
  entry: PipelineAudioEntry,
  mediaPrefix = 'h3-media',
): ShotAudioCue {
  const normalized = entry.relPath.replace(/\\/g, '/');
  const prefix = mediaPrefix.replace(/\\/g, '/').replace(/\/$/, '');
  return {
    path: normalized.startsWith(`${prefix}/`) ? normalized : `${prefix}/${normalized}`,
    offsetSec: 0,
    volume: 0.82,
    kind: 'sfx',
  };
}
