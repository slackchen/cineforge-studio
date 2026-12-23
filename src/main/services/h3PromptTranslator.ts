import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildCharacterVisualAliasMap,
  sanitizeH3VisualPrompt,
} from '../../shared/h3AudioPrompt';
import type { DramaProject, EngineSettings, ShotItem } from '../../shared/types';

const TRANSLATION_CACHE_MAX = 200;
const translationCache = new Map<string, string>();

const SYSTEM_PROMPT =
  'Translate the Chinese film shot visual description into concise, natural English visual and action prose for an image-to-video model. Output ONLY one concise English paragraph (max 75 words). Use NO Chinese characters, NO character proper names, NO aspect ratio tags, and NO meta commentary. /no_think';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function preprocessChineseVisual(project: DramaProject, shot: ShotItem): string {
  let text = String(shot.visualPromptEn || shot.visualDescriptionZh || '').trim();
  if (!text) return '';

  text = text
    .replace(/竖屏\s*9\s*[:：]\s*16\s*/gi, '')
    .replace(/横屏\s*16\s*[:：]\s*9\s*/gi, '')
    .replace(/保持脸型、发型、服装[^。；;]*[。；;]?/g, '')
    .replace(/不出现多余[^。；;]*[。；;]?/g, '')
    .replace(/超写实真人仙侠质感[^。；;]*[。；;]?/g, '')
    .replace(
      /<\/?d>|<\|(?:cutoff|lyrics_start|lyrics_end|caption_start|caption_end)\|>/gi,
      '',
    );

  // Strip standalone editorial/framing headline clause at start (e.g. "宏大动作高潮。", "低角度环绕全景。")
  const headlineMatch = text.match(/^\s*([^，,。；;\n]{1,20})([，,。；;])\s*/);
  if (
    headlineMatch &&
    /(?:高潮|收尾|镜头|中景|近景|远景|特写|全景|场景|剪辑)/.test(headlineMatch[1]) &&
    !/(?:看|握|走|跑|站|跪|拔|挥|斩|说|笑|哭|伸|挡|抬|转|落|飞|浮|裂|亮|冲|推|化作|缠绕|凝聚|汇聚|浮现)/.test(
      headlineMatch[1],
    )
  ) {
    text = text.slice(headlineMatch[0].length);
  }

  // Replace character proper names with generic visual descriptions BEFORE translation
  const aliases = buildCharacterVisualAliasMap(project, shot);
  for (const { name, alias } of aliases) {
    if (!name) continue;
    text = text.replace(new RegExp(escapeRegExp(name), 'g'), ` ${alias} `);
  }

  return text.replace(/\s+/g, ' ').trim();
}

function cleanLlmTranslation(raw: string): string {
  const stripped = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\[end of text\]/gi, '')
    .replace(/<\|im_end\|>/gi, '')
    .replace(/<\|endoftext\|>/gi, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return sanitizeH3VisualPrompt(stripped);
}

function hasEnoughEnglishWords(text: string): boolean {
  const words = text.match(/[A-Za-z]{2,}/g) ?? [];
  return words.length >= 4;
}

function rememberTranslation(key: string, value: string): void {
  if (translationCache.has(key)) translationCache.delete(key);
  translationCache.set(key, value);
  while (translationCache.size > TRANSLATION_CACHE_MAX) {
    const oldest = translationCache.keys().next().value;
    if (oldest === undefined) break;
    translationCache.delete(oldest);
  }
}

async function translateViaExternalLlm(
  preprocessed: string,
  settings: EngineSettings,
  signal?: AbortSignal,
): Promise<string> {
  const baseUrl = (settings.llm.externalBaseUrl || '').replace(/\/$/, '');
  if (!baseUrl) return '';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (settings.llm.externalApiKey) {
    headers.Authorization = `Bearer ${settings.llm.externalApiKey}`;
  }
  const timeoutSignal = AbortSignal.timeout(15_000);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    signal: combinedSignal,
    body: JSON.stringify({
      model: settings.llm.externalModel || 'local-model',
      temperature: 0.2,
      max_tokens: 140,
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: preprocessed },
      ],
    }),
  });
  if (!res.ok) return '';
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return cleanLlmTranslation(data.choices?.[0]?.message?.content || '');
}

async function translateViaCpuLlama(
  preprocessed: string,
  settings: EngineSettings,
  signal?: AbortSignal,
): Promise<string> {
  const serverPath = settings.llm.llamaServerPath || '';
  const modelPath = settings.llm.modelPath || '';
  if (!serverPath || !modelPath) return '';

  const completionBin = path.join(
    path.dirname(serverPath),
    process.platform === 'win32' ? 'llama-completion.exe' : 'llama-completion',
  );
  try {
    await Promise.all([fs.access(completionBin), fs.access(modelPath)]);
  } catch {
    return '';
  }

  const tmpFile = path.join(
    os.tmpdir(),
    `cineforge-h3-trans-${crypto.randomBytes(6).toString('hex')}.txt`,
  );
  const chatmlPrompt = [
    '<|im_start|>system',
    SYSTEM_PROMPT,
    '<|im_end|>',
    '<|im_start|>user',
    preprocessed,
    '<|im_end|>',
    '<|im_start|>assistant',
    '',
  ].join('\n');

  try {
    await fs.writeFile(tmpFile, chatmlPrompt, 'utf8');
    return await new Promise<string>((resolve) => {
      let stdout = '';
      let settled = false;
      const args = [
        '-m',
        modelPath,
        '-ngl',
        '0',
        '-c',
        '1024',
        '-n',
        '130',
        '--temp',
        '0.2',
        '--no-display-prompt',
        '--single-turn',
        '-r',
        '<|im_end|>',
        '-f',
        tmpFile,
      ];
      const child = spawn(completionBin, args, {
        cwd: path.dirname(completionBin),
        windowsHide: true,
      });

      const killChild = () => {
        if (!child.pid) return;
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
        } else {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      };

      const finish = (text: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(cleanLlmTranslation(text));
      };

      const onAbort = () => {
        killChild();
        finish('');
      };

      const timer = setTimeout(() => {
        killChild();
        finish('');
      }, 25_000);

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      child.stdout?.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.on('error', () => finish(''));
      child.on('close', () => finish(stdout));
    });
  } finally {
    await fs.rm(tmpFile, { force: true }).catch(() => {});
  }
}

/**
 * 将中文画面描述翻译为简洁自然的英文视觉描述，确保 MiniMax-H3 的
 * `integrated_multimodal_description` 在 `<d>[Chinese]...</d>` 之外 100% 为英文。
 *
 * 本地 llama-cpp 模式强制使用 `-ngl 0` 纯 CPU 推理，绝不抢占或驱逐 ComfyUI 显存。
 */
export async function translateShotVisualForH3(
  project: DramaProject,
  shot: ShotItem,
  settings: EngineSettings,
  signal?: AbortSignal,
): Promise<string> {
  const raw = String(shot.visualPromptEn || shot.visualDescriptionZh || '').trim();
  if (!raw) return '';
  if (!/[一-龥]/.test(raw)) {
    return sanitizeH3VisualPrompt(raw);
  }

  const preprocessed = preprocessChineseVisual(project, shot);
  if (!preprocessed) return '';
  if (!/[一-龥]/.test(preprocessed)) {
    return sanitizeH3VisualPrompt(preprocessed);
  }

  const cacheKey = crypto.createHash('sha256').update(preprocessed).digest('hex');
  const cached = translationCache.get(cacheKey);
  if (cached) return cached;

  let translated = '';
  try {
    if (settings.llm.mode === 'external_openai' && settings.llm.externalBaseUrl) {
      translated = await translateViaExternalLlm(preprocessed, settings, signal);
    } else if (settings.llm.mode === 'managed_llama_cpp') {
      translated = await translateViaCpuLlama(preprocessed, settings, signal);
    }
  } catch {
    translated = '';
  }

  const finalText =
    translated && hasEnoughEnglishWords(translated) && !/[一-龥]/.test(translated)
      ? translated
      : sanitizeH3VisualPrompt(preprocessed);

  if (finalText && !/[一-龥]/.test(finalText)) {
    rememberTranslation(cacheKey, finalText);
  }
  return finalText;
}
