import fs from 'node:fs/promises';
import path from 'node:path';
import type { EngineSettings } from '../../shared/types';

export interface DiscoveredRuntime {
  runtimeRoot: string | null;
  llamaServerPath: string;
  llmModelPath: string;
  sdCliPath: string;
  fluxModelPath: string;
  fluxVaePath: string;
  wanI2vLowNoisePath: string;
  wanI2vHighNoisePath: string;
  wanLoraDir: string;
  wanHighNoiseLoraName: string;
  wanLowNoiseLoraName: string;
  wan21VaePath: string;
  wanVideoModelPath: string;
  wanT5Path: string;
  wanVaePath: string;
  wanS2vModelPath: string;
  wanAudioEncoderPath: string;
  wanS2vLoraName: string;
  qwenTtsPythonPath: string;
  qwenTtsServerPath: string;
  qwenTtsModelDir: string;
  sherpaExePath: string;
  kokoroModelPath: string;
  kokoroVoicesPath: string;
  kokoroTokensPath: string;
  kokoroDataDir: string;
  kokoroDictDir: string;
  kokoroLexiconPath: string;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function findFileRecursive(
  dir: string,
  targetNameLower: string,
  maxDepth = 4,
): Promise<string> {
  if (maxDepth < 0 || !(await exists(dir))) return '';
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (!e.isDirectory() && e.name.toLowerCase() === targetNameLower) {
      return full;
    }
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const found = await findFileRecursive(path.join(dir, e.name), targetNameLower, maxDepth - 1);
      if (found) return found;
    }
  }
  return '';
}

async function findDirRecursive(
  dir: string,
  targetNameLower: string,
  maxDepth = 4,
): Promise<string> {
  if (maxDepth < 0 || !(await exists(dir))) return '';
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (e.isDirectory()) {
      const full = path.join(dir, e.name);
      if (e.name.toLowerCase() === targetNameLower) return full;
      const nested = await findDirRecursive(full, targetNameLower, maxDepth - 1);
      if (nested) return nested;
    }
  }
  return '';
}

export async function resolveRuntimeRoot(): Promise<string | null> {
  const candidates = [
    process.env.CINEFORGE_RUNTIME_ROOT ? path.resolve(process.env.CINEFORGE_RUNTIME_ROOT) : '',
    path.resolve(process.cwd(), 'runtime'),
    path.resolve(__dirname, '../../runtime'),
    path.resolve(__dirname, '../runtime'),
    process.resourcesPath ? path.join(process.resourcesPath, 'runtime') : '',
  ].filter(Boolean);

  for (const c of candidates) {
    if (await exists(c)) return c;
  }
  return null;
}

export async function discoverLocalRuntime(): Promise<DiscoveredRuntime> {
  const runtimeRoot = await resolveRuntimeRoot();
  const empty: DiscoveredRuntime = {
    runtimeRoot,
    llamaServerPath: '',
    llmModelPath: '',
    sdCliPath: '',
    fluxModelPath: '',
    fluxVaePath: '',
    wanI2vLowNoisePath: '',
    wanI2vHighNoisePath: '',
    wanLoraDir: '',
    wanHighNoiseLoraName: '',
    wanLowNoiseLoraName: '',
    wan21VaePath: '',
    wanVideoModelPath: '',
    wanT5Path: '',
    wanVaePath: '',
    wanS2vModelPath: '',
    wanAudioEncoderPath: '',
    wanS2vLoraName: '',
    qwenTtsPythonPath: '',
    qwenTtsServerPath: '',
    qwenTtsModelDir: '',
    sherpaExePath: '',
    kokoroModelPath: '',
    kokoroVoicesPath: '',
    kokoroTokensPath: '',
    kokoroDataDir: '',
    kokoroDictDir: '',
    kokoroLexiconPath: '',
  };
  if (!runtimeRoot) return empty;

  const llamaServerPath = await findFileRecursive(path.join(runtimeRoot, 'llama'), 'llama-server.exe', 3);
  const llmModelPath = await findFileRecursive(path.join(runtimeRoot, 'models'), 'qwen3-4b-q4_k_m.gguf', 2);
  const sdCliPath = await findFileRecursive(path.join(runtimeRoot, 'sd'), 'sd-cli.exe', 3);
  const fluxModelPath = await findFileRecursive(path.join(runtimeRoot, 'models'), 'flux-2-klein-4b-q4_0.gguf', 2);
  const fluxVaePath = await findFileRecursive(path.join(runtimeRoot, 'models'), 'flux2-vae.safetensors', 2);

  const modelsDir = path.join(runtimeRoot, 'models');
  const lorasDir = path.join(runtimeRoot, 'loras');
  const wanI2vLowNoisePath =
    (await findFileRecursive(modelsDir, 'wan2.2-i2v-a14b-lownoise-q4_k_s.gguf', 2)) ||
    (await findFileRecursive(modelsDir, 'wan2.2-i2v-a14b-lownoise-q4_k_m.gguf', 2)) ||
    (await findFileRecursive(modelsDir, 'wan2.2-i2v-a14b-lownoise-q8_0.gguf', 2));
  const wanI2vHighNoisePath =
    (await findFileRecursive(modelsDir, 'wan2.2-i2v-a14b-highnoise-q4_k_s.gguf', 2)) ||
    (await findFileRecursive(modelsDir, 'wan2.2-i2v-a14b-highnoise-q4_k_m.gguf', 2)) ||
    (await findFileRecursive(modelsDir, 'wan2.2-i2v-a14b-highnoise-q8_0.gguf', 2));
  const wanHighLoraPath = await findFileRecursive(lorasDir, 'wan22_i2v_seko_high.safetensors', 2);
  const wanLowLoraPath = await findFileRecursive(lorasDir, 'wan22_i2v_seko_low.safetensors', 2);
  const wanS2vLoraPath = await findFileRecursive(
    lorasDir,
    'lightx2v_t2v_14b_cfg_step_distill_v2_lora_rank64_bf16.safetensors',
    2,
  );
  const wanS2vModelPath =
    (await findFileRecursive(modelsDir, 'wan2.2-s2v-14b-q4_k_s.gguf', 2)) ||
    (await findFileRecursive(modelsDir, 'wan2.2-s2v-14b-q4_k_m.gguf', 2)) ||
    (await findFileRecursive(modelsDir, 'wan2.2-s2v-14b-q3_k_m.gguf', 2)) ||
    (await findFileRecursive(modelsDir, 'wan2.2-s2v-14b-q8_0.gguf', 2));
  const wanAudioEncoderPath =
    (await findFileRecursive(modelsDir, 'wav2vec2_large_english_fp16.safetensors', 2)) ||
    (await findFileRecursive(modelsDir, 'wav2vec2_large_english.safetensors', 2));
  const wan21VaePath =
    (await findFileRecursive(modelsDir, 'wan_2.1_vae.safetensors', 2)) ||
    (await findFileRecursive(modelsDir, 'wan2.1_vae.safetensors', 2));

  const wanVideoModelPath =
    (await findFileRecursive(modelsDir, 'fastwan2.2-ti2v-5b-q4_k.gguf', 2)) ||
    (await findFileRecursive(modelsDir, 'fastwan2.2-ti2v-5b-q8_0.gguf', 2)) ||
    (await findFileRecursive(modelsDir, 'wan2.2-ti2v-5b-q4_k_m.gguf', 2));
  const wanT5Path =
    (await findFileRecursive(modelsDir, 'umt5-xxl-encoder-q4_k_m.gguf', 2)) ||
    (await findFileRecursive(modelsDir, 'umt5-xxl-encoder-q8_0.gguf', 2));
  const wanVaePath =
    (await findFileRecursive(modelsDir, 'wan2.2_vae.safetensors', 2)) ||
    (await findFileRecursive(modelsDir, 'wan_2.2_vae.safetensors', 2));

  const qwenPyCandidate = path.join(runtimeRoot, 'qwen3-tts', '.venv', 'Scripts', 'python.exe');
  const qwenSrvCandidate = path.join(runtimeRoot, 'qwen3-tts', 'server.py');
  const qwenBaseCandidate = path.join(runtimeRoot, 'models', 'Qwen3-TTS-12Hz-1.7B-Base');
  const qwenCustomCandidate = path.join(runtimeRoot, 'models', 'Qwen3-TTS-12Hz-1.7B-CustomVoice');
  const qwenTtsPythonPath = (await exists(qwenPyCandidate)) ? qwenPyCandidate : '';
  const qwenTtsServerPath = (await exists(qwenSrvCandidate)) ? qwenSrvCandidate : '';
  const qwenTtsModelDir = (await exists(path.join(qwenBaseCandidate, 'model.safetensors')))
    ? qwenBaseCandidate
    : (await exists(path.join(qwenCustomCandidate, 'model.safetensors')))
      ? qwenCustomCandidate
      : '';

  const sherpaDir = path.join(runtimeRoot, 'sherpa');
  const sherpaExePath = await findFileRecursive(sherpaDir, 'sherpa-onnx-offline-tts.exe', 4);
  const kokoroDir = await findDirRecursive(sherpaDir, 'kokoro-multi-lang-v1_1', 3);

  let kokoroModelPath = '';
  let kokoroVoicesPath = '';
  let kokoroTokensPath = '';
  let kokoroDataDir = '';
  let kokoroDictDir = '';
  let kokoroLexiconPath = '';

  if (kokoroDir) {
    const m = path.join(kokoroDir, 'model.onnx');
    const v = path.join(kokoroDir, 'voices.bin');
    const t = path.join(kokoroDir, 'tokens.txt');
    const d = path.join(kokoroDir, 'espeak-ng-data');
    const dict = path.join(kokoroDir, 'dict');
    const lexEn = path.join(kokoroDir, 'lexicon-us-en.txt');
    const lexZh = path.join(kokoroDir, 'lexicon-zh.txt');

    if (await exists(m)) kokoroModelPath = m;
    if (await exists(v)) kokoroVoicesPath = v;
    if (await exists(t)) kokoroTokensPath = t;
    if (await exists(d)) kokoroDataDir = d;
    if (await exists(dict)) kokoroDictDir = dict;
    const lexs: string[] = [];
    if (await exists(lexEn)) lexs.push(lexEn);
    if (await exists(lexZh)) lexs.push(lexZh);
    kokoroLexiconPath = lexs.join(',');
  }

  return {
    runtimeRoot,
    llamaServerPath,
    llmModelPath,
    sdCliPath,
    fluxModelPath,
    fluxVaePath,
    wanI2vLowNoisePath,
    wanI2vHighNoisePath,
    wanLoraDir: wanHighLoraPath || wanLowLoraPath || wanS2vLoraPath ? lorasDir : '',
    wanHighNoiseLoraName: wanHighLoraPath ? path.basename(wanHighLoraPath, '.safetensors') : '',
    wanLowNoiseLoraName: wanLowLoraPath ? path.basename(wanLowLoraPath, '.safetensors') : '',
    wan21VaePath,
    wanVideoModelPath,
    wanT5Path,
    wanVaePath,
    wanS2vModelPath,
    wanAudioEncoderPath,
    wanS2vLoraName: wanS2vLoraPath ? path.basename(wanS2vLoraPath, '.safetensors') : '',
    qwenTtsPythonPath,
    qwenTtsServerPath,
    qwenTtsModelDir,
    sherpaExePath,
    kokoroModelPath,
    kokoroVoicesPath,
    kokoroTokensPath,
    kokoroDataDir,
    kokoroDictDir,
    kokoroLexiconPath,
  };
}

/**
 * Hydrates EngineSettings automatically when bundled local runtime binaries/models exist
 * and the user has not yet configured explicit paths.
 */
export async function hydrateSettingsWithRuntime(
  settings: EngineSettings,
): Promise<{ settings: EngineSettings; hydrated: boolean }> {
  const rt = await discoverLocalRuntime();
  let hydrated = false;
  const next: EngineSettings = {
    ...settings,
    llm: { ...settings.llm },
    sdLocal: { ...settings.sdLocal },
    videoLocal: { ...settings.videoLocal },
    comfy: { ...settings.comfy },
    tts: { ...settings.tts },
  };

  if (rt.llamaServerPath && rt.llmModelPath) {
    if (!next.llm.llamaServerPath || !(await exists(next.llm.llamaServerPath))) {
      next.llm.llamaServerPath = rt.llamaServerPath;
      hydrated = true;
    }
    if (!next.llm.modelPath || !(await exists(next.llm.modelPath))) {
      next.llm.modelPath = rt.llmModelPath;
      hydrated = true;
    }
    if (next.llm.mode === 'offline_template') {
      next.llm.mode = 'managed_llama_cpp';
      hydrated = true;
    }
  }

  if (rt.sdCliPath && rt.fluxModelPath && rt.llmModelPath && rt.fluxVaePath) {
    if (!next.sdLocal.sdCliPath || !(await exists(next.sdLocal.sdCliPath))) {
      next.sdLocal.sdCliPath = rt.sdCliPath;
      hydrated = true;
    }
    if (!next.sdLocal.diffusionModelPath || !(await exists(next.sdLocal.diffusionModelPath))) {
      next.sdLocal.diffusionModelPath = rt.fluxModelPath;
      hydrated = true;
    }
    if (!next.sdLocal.llmEncoderPath || !(await exists(next.sdLocal.llmEncoderPath))) {
      next.sdLocal.llmEncoderPath = rt.llmModelPath;
      hydrated = true;
    }
    if (!next.sdLocal.vaePath || !(await exists(next.sdLocal.vaePath))) {
      next.sdLocal.vaePath = rt.fluxVaePath;
      hydrated = true;
    }
    if (!next.sdLocal.enabled) {
      next.sdLocal.enabled = true;
      hydrated = true;
    }
  }

  // Prefer true dual-expert Wan2.2-I2V-A14B + 4-step Seko I2V LoRA when installed
  if (
    rt.sdCliPath &&
    rt.wanI2vLowNoisePath &&
    rt.wanI2vHighNoisePath &&
    rt.wanT5Path &&
    rt.wan21VaePath
  ) {
    const isUpgradingFrom5b =
      /fastwan2\.2-ti2v-5b/i.test(next.videoLocal.diffusionModelPath || '') ||
      next.videoLocal.preset === 'fastwan_3step';

    if (!next.videoLocal.sdCliPath || !(await exists(next.videoLocal.sdCliPath))) {
      next.videoLocal.sdCliPath = rt.sdCliPath;
      hydrated = true;
    }
    if (
      isUpgradingFrom5b ||
      !next.videoLocal.diffusionModelPath ||
      !(await exists(next.videoLocal.diffusionModelPath))
    ) {
      next.videoLocal.diffusionModelPath = rt.wanI2vLowNoisePath;
      hydrated = true;
    }
    if (
      isUpgradingFrom5b ||
      !next.videoLocal.highNoiseModelPath ||
      !(await exists(next.videoLocal.highNoiseModelPath))
    ) {
      next.videoLocal.highNoiseModelPath = rt.wanI2vHighNoisePath;
      hydrated = true;
    }
    if (!next.videoLocal.t5EncoderPath || !(await exists(next.videoLocal.t5EncoderPath))) {
      next.videoLocal.t5EncoderPath = rt.wanT5Path;
      hydrated = true;
    }
    if (
      isUpgradingFrom5b ||
      !next.videoLocal.vaePath ||
      !(await exists(next.videoLocal.vaePath))
    ) {
      next.videoLocal.vaePath = rt.wan21VaePath;
      hydrated = true;
    }
    if (rt.wanLoraDir && (!next.videoLocal.loraDir || !(await exists(next.videoLocal.loraDir)))) {
      next.videoLocal.loraDir = rt.wanLoraDir;
      next.videoLocal.highNoiseLoraName = rt.wanHighNoiseLoraName;
      next.videoLocal.lowNoiseLoraName = rt.wanLowNoiseLoraName;
      hydrated = true;
    }
    if (!next.videoLocal.enabled || isUpgradingFrom5b) {
      next.videoLocal.enabled = true;
      next.videoLocal.preset = 'wan22_i2v_a14b_4step';
      next.videoLocal.steps = 4;
      next.videoLocal.highNoiseSteps = 2;
      next.videoLocal.cfgScale = 1.0;
      next.videoLocal.defaultFrames = 65;
      hydrated = true;
    }
  } else if (rt.sdCliPath && rt.wanVideoModelPath && rt.wanT5Path && rt.wanVaePath) {
    if (!next.videoLocal.sdCliPath || !(await exists(next.videoLocal.sdCliPath))) {
      next.videoLocal.sdCliPath = rt.sdCliPath;
      hydrated = true;
    }
    if (!next.videoLocal.diffusionModelPath || !(await exists(next.videoLocal.diffusionModelPath))) {
      next.videoLocal.diffusionModelPath = rt.wanVideoModelPath;
      hydrated = true;
    }
    if (!next.videoLocal.t5EncoderPath || !(await exists(next.videoLocal.t5EncoderPath))) {
      next.videoLocal.t5EncoderPath = rt.wanT5Path;
      hydrated = true;
    }
    if (!next.videoLocal.vaePath || !(await exists(next.videoLocal.vaePath))) {
      next.videoLocal.vaePath = rt.wanVaePath;
      hydrated = true;
    }
    if (!next.videoLocal.enabled) {
      next.videoLocal.enabled = true;
      next.videoLocal.preset = /fastwan/i.test(rt.wanVideoModelPath) ? 'fastwan_3step' : 'wan22_standard';
      next.videoLocal.steps = next.videoLocal.preset === 'fastwan_3step' ? 3 : 20;
      next.videoLocal.cfgScale = next.videoLocal.preset === 'fastwan_3step' ? 1.0 : 5.0;
      hydrated = true;
    }
  }

  // Hydrate Wan2.2-S2V-14B Speech-to-Video lip-sync engine whenever downloaded on disk
  if (
    rt.sdCliPath &&
    rt.wanS2vModelPath &&
    rt.wanAudioEncoderPath &&
    rt.wanT5Path &&
    rt.wan21VaePath
  ) {
    if (!next.videoLocal.s2vModelPath || !(await exists(next.videoLocal.s2vModelPath))) {
      next.videoLocal.s2vModelPath = rt.wanS2vModelPath;
      hydrated = true;
    }
    if (!next.videoLocal.audioEncoderPath || !(await exists(next.videoLocal.audioEncoderPath))) {
      next.videoLocal.audioEncoderPath = rt.wanAudioEncoderPath;
      hydrated = true;
    }
    if (rt.wanS2vLoraName && !next.videoLocal.s2vLoraName) {
      next.videoLocal.s2vLoraName = rt.wanS2vLoraName;
      hydrated = true;
    }
    if (!next.videoLocal.s2vEnabled) {
      next.videoLocal.s2vEnabled = true;
      next.videoLocal.s2vSteps = next.videoLocal.s2vSteps ?? 6;
      next.videoLocal.s2vCfgScale = next.videoLocal.s2vCfgScale ?? 1.0;
      hydrated = true;
    }
  }

  if (rt.sherpaExePath && rt.kokoroModelPath && rt.kokoroTokensPath) {
    if (!next.tts.sherpaExePath || !(await exists(next.tts.sherpaExePath))) {
      next.tts.sherpaExePath = rt.sherpaExePath;
      hydrated = true;
    }
    if (!next.tts.sherpaModelPath || !(await exists(next.tts.sherpaModelPath))) {
      next.tts.sherpaModelPath = rt.kokoroModelPath;
      hydrated = true;
    }
    if (!next.tts.sherpaVoicesPath || !(await exists(next.tts.sherpaVoicesPath))) {
      next.tts.sherpaVoicesPath = rt.kokoroVoicesPath;
      hydrated = true;
    }
    if (!next.tts.sherpaTokensPath || !(await exists(next.tts.sherpaTokensPath))) {
      next.tts.sherpaTokensPath = rt.kokoroTokensPath;
      hydrated = true;
    }
    if (!next.tts.sherpaDataDir || !(await exists(next.tts.sherpaDataDir))) {
      next.tts.sherpaDataDir = rt.kokoroDataDir;
      hydrated = true;
    }
    if (!next.tts.sherpaDictDir || !(await exists(next.tts.sherpaDictDir))) {
      next.tts.sherpaDictDir = rt.kokoroDictDir;
      hydrated = true;
    }
    if (!next.tts.sherpaLexiconPath) {
      next.tts.sherpaLexiconPath = rt.kokoroLexiconPath;
      hydrated = true;
    }
    if (next.tts.provider === 'windows_sapi' && !rt.qwenTtsModelDir) {
      next.tts.provider = 'sherpa_onnx';
      hydrated = true;
    }
  }

  if (rt.runtimeRoot) {
    const comfyRoot = path.join(rt.runtimeRoot, 'comfyui');
    const comfyMain = path.join(comfyRoot, 'main.py');
    if (await exists(comfyMain)) {
      if (!next.comfy.rootPath || !(await exists(path.join(next.comfy.rootPath, 'main.py')))) {
        next.comfy.rootPath = comfyRoot;
        hydrated = true;
      }
      const bundledPythonPath = path.join(comfyRoot, 'python', 'python.exe');
      const venvPythonPath = path.join(comfyRoot, 'venv', 'Scripts', 'python.exe');
      const pythonPath = (await exists(bundledPythonPath)) ? bundledPythonPath : venvPythonPath;
      if ((!next.comfy.pythonPath || !(await exists(next.comfy.pythonPath))) && (await exists(pythonPath))) {
        next.comfy.pythonPath = pythonPath;
        hydrated = true;
      }
      next.comfy.stableAudio = {
        checkpointName: 'stable_audio_3_medium.safetensors',
        textEncoderName: 't5gemma_b_b_ul2.safetensors',
        steps: 8,
        cfg: 1,
        samplerName: 'lcm',
        scheduler: 'simple',
        maxDurationSec: 60,
        ...(next.comfy.stableAudio ?? {}),
      };
    }
  }

  if (rt.qwenTtsPythonPath && rt.qwenTtsServerPath && rt.qwenTtsModelDir) {
    if (!next.tts.qwenPythonPath || !(await exists(next.tts.qwenPythonPath))) {
      next.tts.qwenPythonPath = rt.qwenTtsPythonPath;
      hydrated = true;
    }
    if (!next.tts.qwenServerScriptPath || !(await exists(next.tts.qwenServerScriptPath))) {
      next.tts.qwenServerScriptPath = rt.qwenTtsServerPath;
      hydrated = true;
    }
    const isUpgradingFromCustomVoice =
      /Qwen3-TTS-12Hz-1\.7B-Base$/i.test(rt.qwenTtsModelDir) &&
      /CustomVoice/i.test(next.tts.qwenModelDir || '');

    if (isUpgradingFromCustomVoice || !next.tts.qwenModelDir || !(await exists(next.tts.qwenModelDir))) {
      next.tts.qwenModelDir = rt.qwenTtsModelDir;
      hydrated = true;
    }
    if (next.tts.provider === 'windows_sapi' || next.tts.provider === 'sherpa_onnx') {
      next.tts.provider = 'qwen3_tts';
      hydrated = true;
    }
  }

  return { settings: next, hydrated };
}
