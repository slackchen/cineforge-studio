import fs from 'node:fs/promises';
import path from 'node:path';
import type { EngineSettings } from '../../shared/types';
import { hydrateSettingsWithRuntime } from './runtimeDiscovery';

export function getDefaultSettings(defaultWorkspaceDir: string): EngineSettings {
  return {
    workspaceDir: defaultWorkspaceDir,
    autoVramHandoff: true,
    preferNvenc: true,
    llm: {
      mode: 'offline_template',
      llamaServerPath: '',
      modelPath: '',
      port: 18080,
      gpuLayers: 99,
      ctxSize: 16384,
      externalBaseUrl: 'http://127.0.0.1:18080/v1',
      externalModel: 'local-model',
      externalApiKey: '',
    },
    sdLocal: {
      enabled: false,
      sdCliPath: '',
      diffusionModelPath: '',
      llmEncoderPath: '',
      vaePath: '',
      steps: 4,
      cfgScale: 1.0,
      useRefLock: true,
      offloadToCpu: false,
    },
    videoLocal: {
      enabled: false,
      sdCliPath: '',
      diffusionModelPath: '',
      highNoiseModelPath: '',
      loraDir: '',
      highNoiseLoraName: '',
      lowNoiseLoraName: '',
      t5EncoderPath: '',
      vaePath: '',
      preset: 'wan22_i2v_a14b_4step',
      steps: 4,
      highNoiseSteps: 2,
      cfgScale: 1.0,
      fps: 16,
      defaultFrames: 65,
      offloadToCpu: true,
      s2vEnabled: false,
      s2vModelPath: '',
      audioEncoderPath: '',
      s2vLoraName: '',
      s2vSteps: 6,
      s2vCfgScale: 1.0,
    },
    comfy: {
      enabled: false,
      baseUrl: 'http://127.0.0.1:8188',
      imageProfile: 'auto',
      videoProfile: 'minimax_h3',
      checkpointName: '',
      unetName: '',
      clipName1: '',
      clipName2: '',
      vaeName: '',
      videoModelName: '',
      videoVaeName: '',
      faceLockMode: 'auto',
      customImageWorkflowJson: '',
      customVideoWorkflowJson: '',
      h3: {
        profile: 'draft',
        timeoutMin: 60,
        externalDialogue: false,
        audioMode: 'native',
        nativeDialogue: true,
        nativeSfx: true,
        nativeMusic: false,
        nativeAmbience: true,
        continuityMode: 'auto',
        audioTailSec: 4.5,
        enableContextWindows: true,
        refImageSize: 'match',
        diffusionModel: '',
        refModel: '',
        textEncoder: '',
        videoVae: '',
        audioVae: '',
        turboLora: '',
        refTurboLora: '',
      },
    },
    tts: {
      provider: 'windows_sapi',
      qwenPythonPath: '',
      qwenServerScriptPath: '',
      qwenModelDir: '',
      qwenPort: 18090,
      windowsVoiceName: '',
      sherpaExePath: '',
      sherpaModelPath: '',
      sherpaVoicesPath: '',
      sherpaTokensPath: '',
      sherpaDataDir: '',
      sherpaDictDir: '',
      sherpaLexiconPath: '',
      httpBaseUrl: 'http://127.0.0.1:9880',
      httpEngineType: 'indextts',
      httpDefaultVoice: 'default',
    },
  };
}

export class SettingsStore {
  private readonly settingsPath: string;
  private readonly defaultWorkspaceDir: string;

  constructor(appDataDir: string, defaultWorkspaceDir: string) {
    this.settingsPath = path.join(appDataDir, 'settings.json');
    this.defaultWorkspaceDir = defaultWorkspaceDir;
  }

  async load(): Promise<EngineSettings> {
    const defaults = getDefaultSettings(this.defaultWorkspaceDir);
    let merged: EngineSettings = defaults;
    try {
      const raw = await fs.readFile(this.settingsPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<EngineSettings>;
      const parsedComfy: Partial<EngineSettings['comfy']> = parsed.comfy ?? {};
      merged = {
        ...defaults,
        ...parsed,
        llm: { ...defaults.llm, ...(parsed.llm ?? {}) },
        sdLocal: { ...defaults.sdLocal, ...(parsed.sdLocal ?? {}) },
        videoLocal: { ...defaults.videoLocal, ...(parsed.videoLocal ?? {}) },
        comfy: {
          ...defaults.comfy,
          ...parsedComfy,
          h3: { ...defaults.comfy.h3, ...(parsedComfy.h3 ?? {}) },
        },
        tts: { ...defaults.tts, ...(parsed.tts ?? {}) },
      };
    } catch {
      merged = defaults;
    }

    const { settings: hydrated, hydrated: changed } = await hydrateSettingsWithRuntime(merged);
    if (changed) {
      await this.save(hydrated).catch(() => {});
    }
    return hydrated;
  }

  async save(next: EngineSettings): Promise<EngineSettings> {
    await fs.mkdir(path.dirname(this.settingsPath), { recursive: true });
    const tmpPath = `${this.settingsPath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(next, null, 2), 'utf-8');
    await fs.rename(tmpPath, this.settingsPath);
    return next;
  }
}
