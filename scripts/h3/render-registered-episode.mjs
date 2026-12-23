// 直接调用 CineForge 导出层，把已注册 H3 原生 take + 对齐字幕的标准工程渲染为整集 MP4。
// 用法：node scripts/h3/render-registered-episode.mjs
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');

const ARGS = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    return [key, rest.length ? rest.join('=') : true];
  }),
);

const projectDir = path.resolve(
  ARGS['project-dir'] ||
    process.env.CINEFORGE_PROJECT_DIR ||
    path.join(os.homedir(), 'Documents', 'CineForgeStudio', 'projects', 'h3_duanjian-h3-ep01'),
);
const quality = ['preview', 'standard', 'high'].includes(ARGS.quality)
  ? ARGS.quality
  : 'high';
const onlyShotIds = ARGS.shots
  ? String(ARGS.shots).split(',').map((id) => id.trim()).filter(Boolean)
  : null;
const deliverDir = path.resolve(
  ARGS['deliver-dir'] ||
    path.join(ROOT, 'deliverables', 'duanjian-h3-ep01', quality === 'high' ? 'native-episode' : `native-episode-${quality}`),
);

async function loadRenderer() {
  const result = await build({
    entryPoints: [path.join(ROOT, 'src/main/services/ffmpegRenderer.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    external: ['electron'],
    logLevel: 'info',
  });
  const code = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  return import(dataUrl);
}

const project = JSON.parse(
  await fs.readFile(path.join(projectDir, 'project.json'), 'utf8'),
);

if (project.editConfig?.audioMode !== 'h3_native') {
  throw new Error('工程不是 h3_native 模式，请先运行 register-native-episode.mjs');
}

if (onlyShotIds) {
  const selected = new Set(onlyShotIds);
  project.shots = project.shots.filter((shot) => selected.has(shot.id));
  const foundIds = new Set(project.shots.map((shot) => shot.id));
  const missingIds = onlyShotIds.filter((id) => !foundIds.has(id));
  if (missingIds.length) throw new Error(`指定镜头不存在: ${missingIds.join(', ')}`);
}

const missingNative = project.shots.filter((shot) => {
  const take = shot.takes?.find((item) => item.id === shot.activeTakeId);
  return !take?.nativeAudio;
});
if (missingNative.length && !ARGS.allowMixed) {
  throw new Error(
    `仍有 ${missingNative.length} 个镜头未使用 H3 原生 take：${missingNative.map((s) => s.id).join(', ')}。如确需混合旧镜头，加 --allow-mixed。`,
  );
}

const { renderProjectVideo } = await loadRenderer();
const settings = { preferNvenc: true };

console.log(`开始渲染：${project.title}（${project.shots.length} 镜）`);
const rendered = await renderProjectVideo(project, projectDir, settings, {
  quality,
  onProgress: (pct, message) => {
    if (pct % 5 === 0 || /完成|导出|字幕|混音/i.test(message)) {
      console.log(`${String(pct).padStart(3)}% ${message}`);
    }
  },
});

await fs.mkdir(deliverDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const qualitySuffix = quality === 'high' ? '' : `-${quality}`;
const rangeSuffix = onlyShotIds ? `-${onlyShotIds[0]}-${onlyShotIds[onlyShotIds.length - 1]}` : '';
const finalName = `EP1-H3原生对白音乐音效版${rangeSuffix}${qualitySuffix}-${stamp}.mp4`;
const finalPath = path.join(deliverDir, finalName);
await fs.copyFile(rendered.mp4Path, finalPath);

let srtPath = null;
if (rendered.srtPath) {
  srtPath = path.join(deliverDir, `EP1-H3原生对齐字幕-${stamp}.srt`);
  await fs.copyFile(rendered.srtPath, srtPath);
}

console.log('\n渲染完成:');
console.log(finalPath);
if (srtPath) console.log(srtPath);
if (rendered.assPath) console.log(rendered.assPath);
