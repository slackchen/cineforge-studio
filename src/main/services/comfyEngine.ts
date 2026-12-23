import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ComfyCapabilities } from '../../shared/types';

function extractEnumList(nodeInfo: unknown, fieldName: string): string[] {
  if (!nodeInfo || typeof nodeInfo !== 'object') return [];
  const input = (nodeInfo as { input?: { required?: Record<string, unknown> } }).input;
  const field = input?.required?.[fieldName];
  if (Array.isArray(field) && Array.isArray(field[0])) {
    return field[0].map(String);
  }
  return [];
}

async function fetchModelFolder(url: string, folder: string): Promise<string[]> {
  try {
    const res = await fetch(`${url}/models/${folder}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return [];
    const data = (await res.json()) as unknown;
    return Array.isArray(data) ? data.map(String) : [];
  } catch {
    return [];
  }
}

function findModel(models: string[], pattern: RegExp): string | undefined {
  return models.find((name) => pattern.test(name));
}

export async function inspectComfyCapabilities(baseUrlRaw: string): Promise<ComfyCapabilities> {
  const url = baseUrlRaw.replace(/\/$/, '');
  const empty: ComfyCapabilities = {
    reachable: false,
    url,
    checkpoints: [],
    unets: [],
    clips: [],
    vaes: [],
    hasFlux: false,
    hasPulid: false,
    hasKontext: false,
    hasIpAdapter: false,
    hasWanVideo: false,
    hasLtxVideo: false,
    hasMiniMaxH3: false,
    hasQwenImage21: false,
    h3Models: { ready: false, r2vReady: false },
    h3Features: {
      r2v: false,
      addGuide: false,
      contextWindows: false,
      blockSparseAttention: false,
      audioDecode: false,
      lastFrame: false,
    },
    qwenImageModels: { ready: false },
    recommendedImageProfile: 'sdxl',
    recommendedVideoProfile: null,
  };

  try {
    const [statsRes, objRes, diffusionFiles, textEncoderFiles, vaeFiles, loraFiles] = await Promise.all([
      fetch(`${url}/system_stats`, { signal: AbortSignal.timeout(4000) }),
      fetch(`${url}/object_info`, { signal: AbortSignal.timeout(6000) }),
      fetchModelFolder(url, 'diffusion_models'),
      fetchModelFolder(url, 'text_encoders'),
      fetchModelFolder(url, 'vae'),
      fetchModelFolder(url, 'loras'),
    ]);
    if (!statsRes.ok || !objRes.ok) {
      return { ...empty, error: `ComfyUI 返回状态 ${statsRes.status}/${objRes.status}` };
    }

    const stats = (await statsRes.json()) as {
      devices?: Array<{ vram_total?: number }>;
    };
    const objInfo = (await objRes.json()) as Record<string, unknown>;

    const checkpoints = extractEnumList(objInfo.CheckpointLoaderSimple, 'ckpt_name');
    const unets = Array.from(
      new Set([...extractEnumList(objInfo.UNETLoader, 'unet_name'), ...diffusionFiles]),
    );
    const clips = Array.from(
      new Set([
        ...extractEnumList(objInfo.DualCLIPLoader, 'clip_name1'),
        ...extractEnumList(objInfo.CLIPLoader, 'clip_name'),
        ...textEncoderFiles,
      ]),
    );
    const vaes = Array.from(new Set([...extractEnumList(objInfo.VAELoader, 'vae_name'), ...vaeFiles]));
    const loras = Array.from(new Set(loraFiles));

    const hasFlux = Boolean(objInfo.FluxGuidance && unets.some((u) => /flux/i.test(u)));
    const hasZImage = unets.some((u) => /z[-_]?image/i.test(u));
    const hasPulid = Boolean(objInfo.ApplyPulidFlux || objInfo.PulidFluxModelLoader);
    const hasKontext = Boolean(objInfo.ReferenceLatent);
    const hasIpAdapter = Boolean(objInfo.IPAdapterApply || objInfo.IPAdapterUnifiedLoader);
    const hasWanVideo = Boolean(objInfo.WanImageToVideo || objInfo.WanVideoSampler);
    const hasLtxVideo = Boolean(objInfo.LTXVImgToVideo);

    const h3TurboLoras = loras.filter((name) => /minimax[_-]?h3.*turbo/i.test(name));
    const h3Models = {
      fl2va: findModel(unets, /minimax[_-]?h3[_-]?fl2va/i),
      ref2va: findModel(unets, /minimax[_-]?h3[_-]?ref2va/i),
      textEncoder: findModel(clips, /qwen3vl.*minimax.*h3/i),
      videoVae: findModel(vaes, /minimax[_-]?h3.*video.*vae/i),
      audioVae: findModel(vaes, /minimax[_-]?h3.*audio.*vae/i),
      turboLora:
        h3TurboLoras.find((name) => /fl2v|fl2va|8step/i.test(name) && !/ref2v/i.test(name)) ??
        h3TurboLoras.find((name) => !/ref2v/i.test(name)),
      refTurboLora: h3TurboLoras.find((name) => /ref2v/i.test(name)),
      ready: false,
      r2vReady: false,
    };
    const h3Features = {
      r2v: Boolean(objInfo.MiniMaxH3ReferenceToVideo),
      addGuide: Boolean(objInfo.MiniMaxH3AddGuide),
      contextWindows: Boolean(objInfo.MiniMaxH3ContextWindows),
      blockSparseAttention: Boolean(objInfo.BlockSparseAttention),
      contextWindowsSequential: Boolean(
        (
          objInfo.MiniMaxH3ContextWindows as
            | { input?: { optional?: Record<string, unknown> } }
            | undefined
        )?.input?.optional?.sequential_steps,
      ),
      audioDecode: Boolean(objInfo.VAEDecodeAudio),
      lastFrame: Boolean(
        (
          objInfo.MiniMaxH3ImageToVideo as
            | { input?: { optional?: Record<string, unknown> } }
            | undefined
        )?.input?.optional?.last_frame,
      ),
    };
    h3Models.ready = Boolean(
      objInfo.MiniMaxH3ImageToVideo &&
        h3Models.fl2va &&
        h3Models.textEncoder &&
        h3Models.videoVae,
    );
    h3Models.r2vReady = Boolean(
      h3Features.r2v &&
        h3Features.audioDecode &&
        h3Models.ref2va &&
        h3Models.textEncoder &&
        h3Models.videoVae &&
        h3Models.audioVae,
    );
    const qwenImageModels = {
      diffusion: findModel(unets, /qwen[_-]?image[_-]?2\.1/i),
      textEncoder: findModel(clips, /qwen3vl[_-]?8b/i),
      vae: findModel(vaes, /qwen[_-]?image[_-]?2\.1.*vae/i),
      ready: false,
    };
    qwenImageModels.ready = Boolean(
      objInfo.TextEncodeQwenImage21 &&
        qwenImageModels.diffusion &&
        qwenImageModels.textEncoder &&
        qwenImageModels.vae,
    );
    const hasMiniMaxH3 = Boolean(h3Models.ready);
    const hasQwenImage21 = Boolean(qwenImageModels.ready);

    const vramBytes = stats.devices?.[0]?.vram_total ?? 0;

    return {
      reachable: true,
      url,
      vramTotalMB: vramBytes ? Math.round(vramBytes / (1024 * 1024)) : undefined,
      checkpoints,
      unets,
      clips,
      vaes,
      hasFlux,
      hasPulid,
      hasKontext,
      hasIpAdapter,
      hasWanVideo,
      hasLtxVideo,
      hasMiniMaxH3,
      hasQwenImage21,
      h3Models,
      h3Features,
      qwenImageModels,
      recommendedImageProfile: hasQwenImage21
        ? 'qwen_image21'
        : hasFlux
          ? 'flux_fp8'
          : hasZImage
            ? 'z_image_turbo'
            : 'sdxl',
      recommendedVideoProfile: hasMiniMaxH3
        ? 'minimax_h3'
        : hasWanVideo
          ? unets.some((u) => /14b/i.test(u))
            ? 'wan22_i2v_fp8'
            : 'wan22_ti2v_5b'
          : hasLtxVideo
            ? 'ltx2_i2v'
            : null,
    };
  } catch (err) {
    return {
      ...empty,
      error: err instanceof Error ? err.message : '无法连接 ComfyUI',
    };
  }
}

export async function uploadImageToComfy(baseUrlRaw: string, absFilePath: string): Promise<string> {
  const url = baseUrlRaw.replace(/\/$/, '');
  const bytes = await fs.readFile(absFilePath);
  const ext = path.extname(absFilePath).toLowerCase();
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
  const form = new FormData();
  form.append('image', new Blob([bytes], { type: mime }), path.basename(absFilePath));
  form.append('overwrite', 'true');

  const res = await fetch(`${url}/upload/image`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`上传参考图到 ComfyUI 失败 (${res.status})`);
  }
  const data = (await res.json()) as { name?: string };
  if (!data.name) {
    throw new Error('ComfyUI 未返回上传后的图片名');
  }
  return data.name;
}

async function uploadBinaryToComfy(
  baseUrlRaw: string,
  absFilePath: string,
  mime: string,
  label: string,
  timeoutMs: number,
): Promise<string> {
  const url = baseUrlRaw.replace(/\/$/, '');
  const bytes = await fs.readFile(absFilePath);
  const form = new FormData();
  // Comfy 的上传路由沿用 /upload/image 字段名，实际可按节点类型加载音频/视频。
  form.append('image', new Blob([bytes], { type: mime }), path.basename(absFilePath));
  form.append('overwrite', 'true');

  const res = await fetch(`${url}/upload/image`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`上传${label}到 ComfyUI 失败 (${res.status}) ${detail.slice(0, 160)}`);
  }
  const data = (await res.json()) as { name?: string };
  if (!data.name) {
    throw new Error(`ComfyUI 未返回上传后的${label}文件名`);
  }
  return data.name;
}

export async function uploadAudioToComfy(baseUrlRaw: string, absFilePath: string): Promise<string> {
  const ext = path.extname(absFilePath).toLowerCase();
  const mime =
    ext === '.mp3'
      ? 'audio/mpeg'
      : ext === '.m4a' || ext === '.aac'
        ? 'audio/mp4'
        : ext === '.flac'
          ? 'audio/flac'
          : 'audio/wav';
  return uploadBinaryToComfy(baseUrlRaw, absFilePath, mime, '参考音频', 30_000);
}

export async function uploadVideoToComfy(baseUrlRaw: string, absFilePath: string): Promise<string> {
  const ext = path.extname(absFilePath).toLowerCase();
  const mime = ext === '.webm' ? 'video/webm' : ext === '.mov' ? 'video/quicktime' : 'video/mp4';
  return uploadBinaryToComfy(baseUrlRaw, absFilePath, mime, '桥接视频', 120_000);
}

interface ComfyHistoryOutput {
  images?: Array<{ filename: string; subfolder?: string; type?: string }>;
  gifs?: Array<{ filename: string; subfolder?: string; type?: string }>;
  videos?: Array<{ filename: string; subfolder?: string; type?: string }>;
  audio?: Array<{ filename: string; subfolder?: string; type?: string }>;
  audios?: Array<{ filename: string; subfolder?: string; type?: string }>;
}

export async function isComfyAlive(baseUrlRaw: string, timeoutMs = 2500): Promise<boolean> {
  const url = baseUrlRaw.replace(/\/$/, '');
  try {
    const res = await fetch(`${url}/system_stats`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function cancelComfyPrompt(
  baseUrlRaw: string,
  promptId?: string,
  waitMs = 5000,
): Promise<void> {
  const url = baseUrlRaw.replace(/\/$/, '');
  if (promptId) {
    await fetch(`${url}/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delete: [promptId] }),
      signal: AbortSignal.timeout(2000),
    }).catch(() => undefined);
  }
  await fetch(`${url}/interrupt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(promptId ? { prompt_id: promptId } : {}),
    signal: AbortSignal.timeout(2000),
  }).catch(() => undefined);

  if (!promptId || waitMs <= 0) return;

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/queue`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return;
      const data = (await res.json()) as {
        queue_running?: Array<[unknown, string]>;
        queue_pending?: Array<[unknown, string]>;
      };
      const stillRunning = (data.queue_running ?? []).some((item) => item?.[1] === promptId);
      const stillPending = (data.queue_pending ?? []).some((item) => item?.[1] === promptId);
      if (!stillRunning && !stillPending) return;
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

export async function executeComfyWorkflow(
  baseUrlRaw: string,
  workflow: Record<string, unknown>,
  outDir: string,
  filenameBase: string,
  onProgress?: (pct: number, message: string) => void,
  abortSignal?: AbortSignal,
  timeoutMs = 10 * 60 * 1000,
): Promise<{ absPath: string; isVideo: boolean; isAudio?: boolean }> {
  const url = baseUrlRaw.replace(/\/$/, '');
  const clientId = crypto.randomUUID();
  const wsUrl = `${url.replace(/^http/, 'ws')}/ws?clientId=${clientId}`;

  let ws: WebSocket | null = null;
  let promptId = '';

  const onAbort = () => {
    void cancelComfyPrompt(url, promptId, 0);
    try {
      ws?.close();
    } catch {
      // ignore
    }
  };
  abortSignal?.addEventListener('abort', onAbort, { once: true });

  try {
    // Open optional WebSocket for live step progress
    await new Promise<void>((resolve) => {
      try {
        ws = new WebSocket(wsUrl);
        const timer = setTimeout(resolve, 1500);
        ws.addEventListener('open', () => {
          clearTimeout(timer);
          resolve();
        });
        ws.addEventListener('error', () => {
          clearTimeout(timer);
          resolve();
        });
      } catch {
        resolve();
      }
    });

    if (ws) {
      (ws as WebSocket).addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            type?: string;
            data?: { prompt_id?: string; value?: number; max?: number; node?: string };
          };
          if (msg.type === 'progress' && msg.data?.max) {
            if (!promptId || msg.data.prompt_id === promptId) {
              const pct = Math.round(((msg.data.value ?? 0) / msg.data.max) * 100);
              onProgress?.(pct, `ComfyUI 采样中 (${msg.data.value}/${msg.data.max})`);
            }
          }
        } catch {
          // ignore binary preview frames
        }
      });
    }

    const queueRes = await fetch(`${url}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: clientId }),
      signal: abortSignal ?? AbortSignal.timeout(15000),
    });

    if (!queueRes.ok) {
      const text = await queueRes.text().catch(() => queueRes.statusText);
      throw new Error(`ComfyUI 提交任务失败 (${queueRes.status}): ${text.slice(0, 220)}`);
    }

    const queueData = (await queueRes.json()) as { prompt_id?: string };
    promptId = queueData.prompt_id ?? '';
    if (!promptId) throw new Error('ComfyUI 未返回 prompt_id');

    // Poll /history/<promptId> cleanly (deterministic even if WS drops).
    // H3 / 14B CPU-offload renders can legitimately exceed the old 10-minute cap.
    const deadline = Date.now() + timeoutMs;
    let outputs: Record<string, ComfyHistoryOutput> | null = null;
    let consecutivePollErrors = 0;
    let consecutiveConnErrors = 0;

    while (Date.now() < deadline) {
      if (abortSignal?.aborted) {
        throw new Error('已取消 ComfyUI 任务');
      }
      let retryDelayMs = 500;
      try {
        const histRes = await fetch(`${url}/history/${promptId}`, {
          signal: AbortSignal.timeout(4000),
        });
        if (histRes.ok) {
          consecutivePollErrors = 0;
          consecutiveConnErrors = 0;
          const hist = (await histRes.json()) as Record<
            string,
            { outputs?: Record<string, ComfyHistoryOutput>; status?: { status_str?: string } }
          >;
          const entry = hist[promptId];
          if (entry?.status?.status_str === 'error') {
            throw new Error('ComfyUI 节点执行报错，请检查 ComfyUI 控制台确认模型/节点是否齐全');
          }
          if (entry?.outputs && Object.keys(entry.outputs).length > 0) {
            outputs = entry.outputs;
            break;
          }
        } else if (histRes.status >= 500) {
          consecutivePollErrors += 1;
          retryDelayMs = 1000;
          if (consecutivePollErrors >= 8) {
            throw new Error('ComfyUI 状态轮询连续失败，请检查 ComfyUI 运行状态');
          }
        }
      } catch (pollErr) {
        const msg = pollErr instanceof Error ? pollErr.message : String(pollErr);
        if (
          msg === 'ComfyUI 节点执行报错，请检查 ComfyUI 控制台确认模型/节点是否齐全' ||
          msg === 'ComfyUI 状态轮询连续失败，请检查 ComfyUI 运行状态' ||
          msg === 'ComfyUI 连接已断开，服务可能已异常退出'
        ) {
          throw pollErr;
        }
        consecutivePollErrors += 1;
        retryDelayMs = 1000;
        const causeText =
          pollErr instanceof Error && pollErr.cause
            ? typeof pollErr.cause === 'object' && 'code' in (pollErr.cause as Record<string, unknown>)
              ? String((pollErr.cause as Record<string, unknown>).code ?? '')
              : String(pollErr.cause)
            : '';
        if (/ECONNREFUSED|fetch failed|ECONNRESET|socket hang up/i.test(`${msg} ${causeText}`)) {
          consecutiveConnErrors += 1;
          if (consecutiveConnErrors >= 3) {
            throw new Error('ComfyUI 连接已断开，服务可能已异常退出');
          }
        }
        if (consecutivePollErrors >= 8) {
          throw new Error('ComfyUI 状态轮询连续失败，请检查 ComfyUI 运行状态');
        }
      }
      if (abortSignal?.aborted) {
        throw new Error('已取消 ComfyUI 任务');
      }
      await new Promise((r) => setTimeout(r, retryDelayMs));
    }

    if (!outputs) {
      await cancelComfyPrompt(url, promptId);
      throw new Error('ComfyUI 任务超时（已通知 ComfyUI 中断当前任务）');
    }

    let picked: { filename: string; subfolder?: string; type?: string } | null = null;
    let isVideo = false;
    let isAudio = false;
    for (const nodeOut of Object.values(outputs)) {
      if (nodeOut.videos?.length) {
        picked = nodeOut.videos[0];
        isVideo = true;
        break;
      }
      if (nodeOut.gifs?.length) {
        picked = nodeOut.gifs[0];
        isVideo = true;
        break;
      }
      const audioFile = nodeOut.audio?.[0] ?? nodeOut.audios?.[0];
      if (audioFile) {
        picked = audioFile;
        isAudio = true;
        break;
      }
      if (nodeOut.images?.length) {
        picked = nodeOut.images[0];
        isVideo = /\.(mp4|webm|gif)$/i.test(picked.filename);
        break;
      }
    }

    if (!picked) {
      throw new Error('ComfyUI 完成执行但未产出图像、视频或音频文件');
    }

    const viewUrl = new URL(`${url}/view`);
    viewUrl.searchParams.set('filename', picked.filename);
    if (picked.subfolder) viewUrl.searchParams.set('subfolder', picked.subfolder);
    viewUrl.searchParams.set('type', picked.type || 'output');

    const fileRes = await fetch(viewUrl.toString(), { signal: AbortSignal.timeout(30000) });
    if (!fileRes.ok) {
      throw new Error(`下载 ComfyUI 生成文件失败 (${fileRes.status})`);
    }
    const buf = Buffer.from(await fileRes.arrayBuffer());
    await fs.mkdir(outDir, { recursive: true });
    const ext = path.extname(picked.filename) || (isAudio ? '.mp3' : isVideo ? '.webm' : '.png');
    const absPath = path.join(outDir, `${filenameBase}${ext}`);
    await fs.writeFile(absPath, buf);
    onProgress?.(100, '渲染完成');
    return { absPath, isVideo, isAudio };
  } finally {
    abortSignal?.removeEventListener('abort', onAbort);
    try {
      (ws as WebSocket | null)?.close();
    } catch {
      // ignore
    }
  }
}
