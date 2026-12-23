import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BEAT_LABELS,
  CAMERA_MOVE_PRESETS,
  SHOT_SIZE_PRESETS,
  VISUAL_STYLE_PRESETS,
} from '../../shared/presets';
import type { CharacterAsset, DramaProject, LocationAsset, ShotItem } from '../../shared/types';

export interface AnimaticCardInput {
  width: number;
  height: number;
  accentColor: string;
  bgTop: string;
  bgBottom: string;
  badgeText: string;
  badgeColor: string;
  title: string;
  subtitle: string;
  bodyText: string;
  footerLeft: string;
  footerRight: string;
  portraitLabel?: string;
}

/**
 * Generates high-clarity dark-cinema concept storyboard cards without native image libraries.
 * Inside Electron: renders crisp HTML5 Canvas PNG via a hidden offscreen BrowserWindow.
 * Outside Electron (e.g. headless Vitest): falls back cleanly to FFmpeg lavfi cinema slate.
 */
export async function renderAnimaticCardPng(
  card: AnimaticCardInput,
  outputPngPath: string,
): Promise<string> {
  await fs.mkdir(path.dirname(outputPngPath), { recursive: true });

  if (process.versions.electron) {
    try {
      const electronMod = await import('electron');
      const { BrowserWindow } = electronMod;
      const win = new BrowserWindow({
        width: Math.min(1080, card.width),
        height: Math.min(1080, card.height),
        show: false,
        webPreferences: {
          offscreen: false,
          sandbox: true,
          contextIsolation: true,
        },
      });

      try {
        await win.loadURL('data:text/html;charset=utf-8,<html><body style="margin:0;background:#0b0c10;"></body></html>');
        const payloadJson = JSON.stringify(card);
        const dataUrl = (await win.webContents.executeJavaScript(`
          (() => {
            const c = ${payloadJson};
            const canvas = document.createElement('canvas');
            canvas.width = c.width;
            canvas.height = c.height;
            const ctx = canvas.getContext('2d');

            // Deep cinematic radial backdrop
            const bg = ctx.createLinearGradient(0, 0, 0, c.height);
            bg.addColorStop(0, c.bgTop);
            bg.addColorStop(1, c.bgBottom);
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, c.width, c.height);

            const glow = ctx.createRadialGradient(
              c.width * 0.5,
              c.height * 0.38,
              c.width * 0.04,
              c.width * 0.5,
              c.height * 0.42,
              c.width * 0.65
            );
            glow.addColorStop(0, c.accentColor + '44');
            glow.addColorStop(0.55, c.accentColor + '14');
            glow.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, c.width, c.height);

            // Subtle rule-of-thirds cinema viewfinder lines
            ctx.strokeStyle = 'rgba(255,255,255,0.06)';
            ctx.lineWidth = 1.5;
            [1/3, 2/3].forEach((r) => {
              ctx.beginPath();
              ctx.moveTo(c.width * r, 48);
              ctx.lineTo(c.width * r, c.height - 48);
              ctx.stroke();
              ctx.beginPath();
              ctx.moveTo(48, c.height * r);
              ctx.lineTo(c.width - 48, c.height * r);
              ctx.stroke();
            });

            // Viewfinder corner brackets
            const pad = 42;
            const arm = 34;
            ctx.strokeStyle = c.accentColor + 'AA';
            ctx.lineWidth = 3;
            const corners = [
              [pad, pad, 1, 1],
              [c.width - pad, pad, -1, 1],
              [pad, c.height - pad, 1, -1],
              [c.width - pad, c.height - pad, -1, -1],
            ];
            corners.forEach(([x, y, dx, dy]) => {
              ctx.beginPath();
              ctx.moveTo(x + arm * dx, y);
              ctx.lineTo(x, y);
              ctx.lineTo(x, y + arm * dy);
              ctx.stroke();
            });

            // Central silhouette medallion
            const cx = c.width / 2;
            const cy = c.height * 0.37;
            const rad = Math.min(c.width, c.height) * 0.16;
            ctx.beginPath();
            ctx.arc(cx, cy, rad, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(18,20,27,0.72)';
            ctx.fill();
            ctx.lineWidth = 2.5;
            ctx.strokeStyle = c.accentColor + '88';
            ctx.stroke();

            // Portrait monogram or camera icon
            ctx.fillStyle = c.accentColor;
            ctx.font = '700 ' + Math.round(rad * 0.62) + 'px "Microsoft YaHei UI", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(c.portraitLabel || 'FILM', cx, cy);

            // Top beat badge
            ctx.font = '700 26px "Microsoft YaHei UI", sans-serif';
            const badgeW = Math.max(200, ctx.measureText(c.badgeText).width + 48);
            const bx = 64;
            const by = 66;
            ctx.fillStyle = c.badgeColor + '28';
            ctx.strokeStyle = c.badgeColor;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.roundRect(bx, by, badgeW, 50, 10);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#F5F7FA';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(c.badgeText, bx + 24, by + 26);

            // Title & wrapped Chinese description
            const textX = 72;
            const maxW = c.width - 144;
            let cursorY = c.height * 0.58;
            ctx.fillStyle = '#F3F5F8';
            ctx.font = '700 42px "Microsoft YaHei UI", sans-serif';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillText(c.title, textX, cursorY);
            cursorY += 58;

            ctx.fillStyle = c.accentColor;
            ctx.font = '600 26px "Microsoft YaHei UI", sans-serif';
            ctx.fillText(c.subtitle, textX, cursorY);
            cursorY += 50;

            ctx.fillStyle = '#C8CFD9';
            ctx.font = '400 28px "Microsoft YaHei UI", sans-serif';
            let line = '';
            for (const ch of c.bodyText) {
              const test = line + ch;
              if (ctx.measureText(test).width > maxW) {
                ctx.fillText(line, textX, cursorY);
                cursorY += 42;
                line = ch;
                if (cursorY > c.height - 160) break;
              } else {
                line = test;
              }
            }
            if (line && cursorY <= c.height - 160) {
              ctx.fillText(line, textX, cursorY);
            }

            // Footer technical bar
            ctx.fillStyle = 'rgba(255,255,255,0.45)';
            ctx.font = '600 22px "Cascadia Mono", Consolas, monospace';
            ctx.textAlign = 'left';
            ctx.fillText(c.footerLeft, 64, c.height - 84);
            ctx.textAlign = 'right';
            ctx.fillText(c.footerRight, c.width - 64, c.height - 84);

            return canvas.toDataURL('image/png');
          })()
        `)) as string;

        const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
        await fs.writeFile(outputPngPath, Buffer.from(base64, 'base64'));
        return outputPngPath;
      } finally {
        win.destroy();
      }
    } catch {
      // Fallback cleanly to FFmpeg slate below
    }
  }

  // Headless / pure Node fallback via FFmpeg lavfi cinema slate
  await new Promise<void>((resolve, reject) => {
    const colorHex = card.bgTop.replace('#', '0x');
    const proc = spawn(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=${colorHex}:s=${card.width}x${card.height}:d=0.1`,
        '-vf',
        `vignette=PI/4`,
        '-frames:v',
        '1',
        outputPngPath,
      ],
      { windowsHide: true },
    );
    proc.on('error', reject);
    proc.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`FFmpeg animatic fallback exited ${code}`)),
    );
  });

  return outputPngPath;
}

export function buildShotAnimaticInput(
  project: DramaProject,
  shot: ShotItem,
): AnimaticCardInput {
  const style = VISUAL_STYLE_PRESETS[project.visualStyle];
  const beat = BEAT_LABELS[shot.beat];
  const size = SHOT_SIZE_PRESETS[shot.shotSize];
  const move = CAMERA_MOVE_PRESETS[shot.cameraMove];
  const isVertical = project.aspectRatio === '9:16';

  const speakers = project.characters
    .filter((c) => shot.characterIds.includes(c.id))
    .map((c) => c.name);

  return {
    width: isVertical ? 1080 : 1920,
    height: isVertical ? 1920 : 1080,
    accentColor: style.accentColor,
    bgTop: '#161A25',
    bgBottom: '#0A0B0F',
    badgeText: `#${String(shot.index).padStart(2, '0')} · ${beat.label}`,
    badgeColor: beat.color,
    title: shot.title,
    subtitle: `${size.label} (${size.short})  ·  ${move.label}  ·  ${speakers.join(' / ') || '空镜'}`,
    bodyText: shot.visualDescriptionZh,
    footerLeft: `${style.name} · ${project.aspectRatio}`,
    footerRight: `${shot.durationSec.toFixed(1)}s`,
    portraitLabel: speakers[0]?.slice(0, 2) || size.short,
  };
}

export function buildCharacterAnimaticInput(
  project: DramaProject,
  character: CharacterAsset,
): AnimaticCardInput {
  const style = VISUAL_STYLE_PRESETS[project.visualStyle];
  return {
    width: 768,
    height: 1024,
    accentColor: style.accentColor,
    bgTop: '#1A1E2B',
    bgBottom: '#0B0C10',
    badgeText: `角色视觉圣经 · ${character.role === 'protagonist' ? '核心主角' : character.role === 'antagonist' ? '核心反派' : '主要配角'}`,
    badgeColor: style.accentColor,
    title: character.name,
    subtitle: `固定种子 #${character.seed}`,
    bodyText: `${character.bio}。视觉锚点：${character.visualAnchors.compiledPromptEn}`,
    footerLeft: `CASTING BIBLE`,
    footerRight: character.locked ? 'LOCKED' : 'DRAFT',
    portraitLabel: character.name.slice(0, 2),
  };
}

export function buildLocationAnimaticInput(
  project: DramaProject,
  location: LocationAsset,
): AnimaticCardInput {
  const style = VISUAL_STYLE_PRESETS[project.visualStyle];
  const isVertical = project.aspectRatio === '9:16';
  return {
    width: isVertical ? 1080 : 1920,
    height: isVertical ? 1920 : 1080,
    accentColor: style.accentColor,
    bgTop: '#151B26',
    bgBottom: '#090B0E',
    badgeText: `场景母库 · ${location.timeOfDay}`,
    badgeColor: '#4DA6FF',
    title: location.name,
    subtitle: location.atmosphere,
    bodyText: location.visualPromptEn,
    footerLeft: `LOCATION MASTER`,
    footerRight: style.name,
    portraitLabel: 'SCENE',
  };
}
