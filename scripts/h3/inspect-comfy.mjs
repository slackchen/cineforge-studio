// CineForge ComfyUI capability inspector.
// Usage: node inspect-comfy.mjs [http://127.0.0.1:8188] [output.json]
import fs from 'node:fs/promises';
import path from 'node:path';

const base = process.argv[2] || 'http://127.0.0.1:8188';
const out = process.argv[3] || path.resolve('runtime/logs/comfy-inspect.json');

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.json();
}

const system = await getJson(`${base}/system_stats`);
const objectInfo = await getJson(`${base}/object_info`);
const folders = ['diffusion_models', 'text_encoders', 'vae', 'loras', 'latent_upscale_models'];
const models = {};
for (const folder of folders) {
  try {
    models[folder] = await getJson(`${base}/models/${folder}`);
  } catch (e) {
    models[folder] = { error: e.message };
  }
}

const patterns = {
  h3: /MiniMaxH3|CreateVideo|VAEDecodeAudio/i,
  qwenImage: /QwenImage|TextEncodeQwenImage/i,
  sampling: /^(KSamplerSelect|BasicScheduler|BasicGuider|SamplerCustomAdvanced|ModelSamplingMiniMaxH3|LoraLoaderModelOnly|UNETLoader|CLIPLoader|VAELoader|LoadImage|LoadAudio|SaveVideo|SaveAudioAdvanced)$/,
};

function summarizeInput(input) {
  const result = {};
  for (const [name, spec] of Object.entries(input || {})) {
    if (Array.isArray(spec)) {
      const [type, extra] = spec;
      result[name] = {
        type: Array.isArray(type) ? 'ENUM' : type,
        options: Array.isArray(type) ? type.slice(0, 80) : undefined,
        default: extra?.default,
        min: extra?.min,
        max: extra?.max,
        step: extra?.step,
        tooltip: extra?.tooltip ? String(extra.tooltip).slice(0, 300) : undefined,
      };
    } else {
      result[name] = spec;
    }
  }
  return result;
}

const nodes = {};
for (const [name, def] of Object.entries(objectInfo)) {
  if (patterns.h3.test(name) || patterns.qwenImage.test(name) || patterns.sampling.test(name)) {
    nodes[name] = {
      category: def.category,
      output: def.output,
      outputName: def.output_name,
      inputs: {
        required: summarizeInput(def.input?.required),
        optional: summarizeInput(def.input?.optional),
      },
    };
  }
}

const report = {
  base,
  inspectedAt: new Date().toISOString(),
  comfyVersion: system.system?.comfyui_version,
  devices: system.devices,
  models,
  nodeNames: Object.keys(nodes).sort(),
  nodes,
};

await fs.mkdir(path.dirname(out), { recursive: true });
await fs.writeFile(out, JSON.stringify(report, null, 2));

console.log(`ComfyUI ${report.comfyVersion}, nodes matched ${report.nodeNames.length}`);
for (const folder of folders) {
  const list = models[folder];
  if (Array.isArray(list)) console.log(`\n[${folder}] ${list.length}`), list.filter((x) => /h3|minimax|qwen3vl|qwen_image/i.test(x)).slice(0, 30).forEach((x) => console.log('  ', x));
}
console.log('\n[H3/Qwen nodes]');
for (const name of report.nodeNames.filter((n) => /MiniMax|CreateVideo|QwenImage|TextEncodeQwen/.test(n))) {
  const n = nodes[name];
  const req = Object.keys(n.inputs.required);
  const opt = Object.keys(n.inputs.optional);
  console.log(`- ${name}${req.length ? ` required: ${req.join(', ')}` : ''}${opt.length ? ` optional: ${opt.join(', ')}` : ''}`);
}
console.log('\nfull report:', out);
