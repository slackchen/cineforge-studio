import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  H3_MODEL_SPECS,
  SHERPA_SENSEVOICE_MODEL_DIR,
  formatBytesGiB,
  isModelFileComplete,
  resolveModelDownloadUrls,
} from '../src/shared/h3RuntimeCatalog';
import { getH3RuntimeInstallStatus } from '../src/main/services/h3RuntimeInstaller';
import { getDefaultSettings } from '../src/main/services/settingsStore';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cineforge-h3-installer-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('h3RuntimeCatalog', () => {
  it('contains exact MiniMax H3 + Qwen-Image 2.1 + optional SA3/Ref2VA specs and zero FLUX/Wan models', () => {
    expect(H3_MODEL_SPECS.filter((m) => m.group === 'h3_core')).toHaveLength(5);
    expect(H3_MODEL_SPECS.filter((m) => m.group === 'qwen_image_21')).toHaveLength(3);
    expect(H3_MODEL_SPECS.filter((m) => m.group === 'stable_audio_3')).toHaveLength(2);
    expect(H3_MODEL_SPECS.filter((m) => m.group === 'h3_ref2va')).toHaveLength(1);
    expect(H3_MODEL_SPECS).toHaveLength(11);

    for (const spec of H3_MODEL_SPECS) {
      expect(spec.relPath.toLowerCase()).not.toMatch(/flux|wan2|ltx/);
      expect(spec.id.toLowerCase()).not.toMatch(/flux|wan|ltx/);
      expect(spec.expectedBytes).toBeGreaterThan(0);
      expect(spec.minBytes).toBeGreaterThan(0);
      expect(spec.minBytes).toBeLessThanOrEqual(spec.expectedBytes);
    }
  });

  it('orders download URLs properly per mirror choice', () => {
    const fl2va = H3_MODEL_SPECS.find((m) => m.id === 'h3-fl2va-w6a8')!;
    const cnUrls = resolveModelDownloadUrls(fl2va, 'cn_mirror');
    expect(cnUrls[0]).toContain('modelscope.cn');
    expect(cnUrls[1]).toContain('hf-mirror.com');
    expect(cnUrls[2]).toContain('huggingface.co');

    const officialUrls = resolveModelDownloadUrls(fl2va, 'official');
    expect(officialUrls[0]).toContain('huggingface.co');
    expect(officialUrls[1]).toContain('hf-mirror.com');
    expect(officialUrls[2]).toContain('modelscope.cn');
  });

  it('validates exact and range completion checks accurately', () => {
    const exactSpec = H3_MODEL_SPECS.find((m) => m.id === 'qwen21-vae')!;
    expect(isModelFileComplete(exactSpec.expectedBytes, exactSpec)).toBe(true);
    expect(isModelFileComplete(exactSpec.expectedBytes - 1, exactSpec)).toBe(false);
    expect(isModelFileComplete(exactSpec.expectedBytes + 1, exactSpec)).toBe(false);

    const rangeSpec = H3_MODEL_SPECS.find((m) => m.id === 'h3-audio-vae')!;
    expect(isModelFileComplete(rangeSpec.minBytes, rangeSpec)).toBe(true);
    expect(isModelFileComplete(rangeSpec.minBytes - 1, rangeSpec)).toBe(false);
    expect(isModelFileComplete(rangeSpec.expectedBytes * 1.2, rangeSpec)).toBe(false);

    expect(formatBytesGiB(1024 * 1024 * 1024)).toBe('1.00 GiB');
  });
});

describe('getH3RuntimeInstallStatus', () => {
  it('reports missing state cleanly on an empty workspace', async () => {
    const repoRoot = await makeTempDir();
    const settings = getDefaultSettings(repoRoot);
    const status = await getH3RuntimeInstallStatus(repoRoot, settings);

    expect(status.comfyFrameworkReady).toBe(false);
    expect(status.torchReady).toBe(false);
    expect(status.h3CoreReady).toBe(false);
    expect(status.qwenImageReady).toBe(false);
    expect(status.sherpaReady).toBe(false);
    expect(status.allRequiredReady).toBe(false);
    expect(status.models).toHaveLength(11);
    expect(status.models.every((m) => m.state === 'missing')).toBe(true);
  });

  it('detects partial downloads and sherpa SenseVoice layout accurately', async () => {
    const repoRoot = await makeTempDir();
    const settings = getDefaultSettings(repoRoot);
    const comfyRoot = path.join(repoRoot, 'runtime', 'comfyui');
    await fs.mkdir(path.join(comfyRoot, 'models', 'vae'), { recursive: true });
    await fs.writeFile(path.join(comfyRoot, 'main.py'), '# stub');

    // Create a partial file for qwen21-vae
    const partialPath = path.join(comfyRoot, 'models', 'vae', 'qwen_image_2.1_vae_bf16.safetensors');
    await fs.writeFile(partialPath, Buffer.alloc(1024));

    // Create minimal Sherpa-ONNX layout
    const sherpaExeDir = path.join(repoRoot, 'runtime', 'sherpa', 'bin');
    const svDir = path.join(repoRoot, 'runtime', 'sherpa', SHERPA_SENSEVOICE_MODEL_DIR);
    await fs.mkdir(sherpaExeDir, { recursive: true });
    await fs.mkdir(svDir, { recursive: true });
    await fs.writeFile(path.join(sherpaExeDir, 'sherpa-onnx-offline.exe'), 'exe');
    await fs.writeFile(path.join(svDir, 'model.int8.onnx'), 'onnx');
    await fs.writeFile(path.join(svDir, 'tokens.txt'), 'tok');

    const status = await getH3RuntimeInstallStatus(repoRoot, settings);
    expect(status.comfyFrameworkReady).toBe(true);
    expect(status.sherpaReady).toBe(true);
    expect(status.h3CoreReady).toBe(false);
    expect(status.qwenImageReady).toBe(false);

    const vae = status.models.find((m) => m.id === 'qwen21-vae')!;
    expect(vae.state).toBe('partial');
    expect(vae.currentBytes).toBe(1024);
    expect(vae.complete).toBe(false);
  });
});
