// Keyless/BYOK providers using built-in Node fetch (zero extra dependencies):
// - OpenAI API (or any OpenAI-compatible endpoint via OPENAI_BASE_URL, e.g. OpenRouter, LM Studio)
// - Google Gemini API (GEMINI_API_KEY / GOOGLE_API_KEY)
// - Local Ollama (auto-detected at OLLAMA_HOST / http://127.0.0.1:11434)
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { AiError, type Progress, type TokenUsage } from './claude';

const SYSTEM = readFileSync(new URL('./prompts/system.md', import.meta.url), 'utf8');

export const OPENAI_MODEL = process.env.STUDIO_OPENAI_MODEL || 'gpt-4.1';
export const OPENAI_BASE_URL = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
export const GEMINI_MODEL = process.env.STUDIO_GEMINI_MODEL || 'gemini-2.5-pro';
export const OLLAMA_HOST = (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/+$/, '');
export const OLLAMA_MODEL = process.env.STUDIO_OLLAMA_MODEL || '';

export const hasOpenAiKey = () => !!process.env.OPENAI_API_KEY;
export const hasGeminiKey = () => !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);

export interface OllamaStatus {
  running: boolean;
  host: string;
  model: string;
  models: string[];
}

let ollamaCache: { at: number; status: OllamaStatus } | null = null;

/** Check if a local Ollama server is running and list its installed models (cached 30s). */
export async function ollamaStatus(fresh = false): Promise<OllamaStatus> {
  if (!fresh && ollamaCache && Date.now() - ollamaCache.at < 30_000) return ollamaCache.status;
  try {
    const res = await fetch(`${OLLAMA_HOST}/api/tags`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { models?: { name?: string }[] };
    const models = (data.models ?? []).map((m) => m.name).filter((n): n is string => !!n);
    const model = OLLAMA_MODEL && models.includes(OLLAMA_MODEL) ? OLLAMA_MODEL : (models[0] ?? OLLAMA_MODEL);
    const status: OllamaStatus = { running: true, host: OLLAMA_HOST, model, models };
    ollamaCache = { at: Date.now(), status };
    return status;
  } catch {
    const status: OllamaStatus = { running: false, host: OLLAMA_HOST, model: OLLAMA_MODEL, models: [] };
    ollamaCache = { at: Date.now(), status };
    return status;
  }
}

function toCleanJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _drop, ...jsonSchema } = z.toJSONSchema(schema) as Record<string, unknown>;
  return jsonSchema;
}

function parseJsonLoose(raw: string): unknown {
  const text = raw.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      try {
        return JSON.parse(fenced[1].trim());
      } catch {
        return null;
      }
    }
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** Structured call via OpenAI Chat Completions API (or OpenAI-compatible gateway). */
export async function openaiStructured<S extends z.ZodType>(opts: {
  schema: S;
  user: string;
  model?: string;
  onProgress?: Progress;
  onUsage?: (usage: TokenUsage) => void;
  signal?: AbortSignal;
}): Promise<z.infer<S>> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new AiError('OPENAI_API_KEY is not set on the server.', 401);

  const chosenModel = opts.model?.trim() || OPENAI_MODEL;
  const jsonSchema = toCleanJsonSchema(opts.schema);
  opts.onProgress?.({ type: 'status', text: 'Thinking…' });

  const res = await fetch(`${OPENAI_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
    },
    signal: opts.signal,
    body: JSON.stringify({
      model: chosenModel,
      messages: [
        { role: 'system', content: `${SYSTEM}\n\nRespond ONLY with valid JSON matching the requested schema.` },
        { role: 'user', content: opts.user },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'strudel_studio_response', schema: jsonSchema, strict: false },
      },
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    const msg = errBody?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new AiError('OpenAI API key was rejected (401).', 401);
    if (res.status === 429) throw new AiError(`OpenAI rate limit: ${msg}`, 429);
    throw new AiError(`OpenAI error: ${msg}`, res.status);
  }

  opts.onProgress?.({ type: 'status', text: 'Writing the pattern…' });
  const data = (await res.json()) as any;
  const text = String(data?.choices?.[0]?.message?.content ?? '');
  const parsed = opts.schema.safeParse(parseJsonLoose(text));
  if (!parsed.success) throw new AiError('OpenAI returned data in an unexpected shape.');

  const u = data?.usage;
  if (u) {
    opts.onUsage?.({
      inputTokens: Number(u.prompt_tokens ?? 0),
      outputTokens: Number(u.completion_tokens ?? 0),
      thinkingTokens: Number(u.completion_tokens_details?.reasoning_tokens ?? 0),
      cacheReadTokens: Number(u.prompt_tokens_details?.cached_tokens ?? 0),
    });
  }
  console.log(`[openai] ${chosenModel} in=${u?.prompt_tokens ?? 0} out=${u?.completion_tokens ?? 0}`);
  return parsed.data;
}

/** Structured call via Google Gemini API (GEMINI_API_KEY / GOOGLE_API_KEY). */
export async function geminiStructured<S extends z.ZodType>(opts: {
  schema: S;
  user: string;
  model?: string;
  onProgress?: Progress;
  onUsage?: (usage: TokenUsage) => void;
  signal?: AbortSignal;
}): Promise<z.infer<S>> {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!key) throw new AiError('GEMINI_API_KEY is not set on the server.', 401);

  const chosenModel = opts.model?.trim() || GEMINI_MODEL;
  const jsonSchema = toCleanJsonSchema(opts.schema);
  opts.onProgress?.({ type: 'status', text: 'Thinking…' });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chosenModel)}:generateContent?key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: opts.signal,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: 'user', parts: [{ text: opts.user }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: jsonSchema,
      },
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    const msg = errBody?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403) throw new AiError(`Gemini API key rejected: ${msg}`, 401);
    if (res.status === 429) throw new AiError(`Gemini rate limit: ${msg}`, 429);
    throw new AiError(`Gemini API error: ${msg}`, res.status);
  }

  opts.onProgress?.({ type: 'status', text: 'Writing the pattern…' });
  const data = (await res.json()) as any;
  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const text = parts.map((p: any) => p.text ?? '').join('');
  const parsed = opts.schema.safeParse(parseJsonLoose(text));
  if (!parsed.success) throw new AiError('Gemini returned data in an unexpected shape.');

  const u = data?.usageMetadata;
  if (u) {
    opts.onUsage?.({
      inputTokens: Number(u.promptTokenCount ?? 0),
      outputTokens: Number(u.candidatesTokenCount ?? 0),
      thinkingTokens: Number(u.thoughtsTokenCount ?? 0),
      cacheReadTokens: Number(u.cachedContentTokenCount ?? 0),
    });
  }
  console.log(`[gemini] ${chosenModel} in=${u?.promptTokenCount ?? 0} out=${u?.candidatesTokenCount ?? 0}`);
  return parsed.data;
}

/** Structured call via local Ollama (`/api/chat` with JSON schema output). */
export async function ollamaStructured<S extends z.ZodType>(opts: {
  schema: S;
  user: string;
  model?: string;
  onProgress?: Progress;
  onUsage?: (usage: TokenUsage) => void;
  signal?: AbortSignal;
}): Promise<z.infer<S>> {
  const status = await ollamaStatus();
  if (!status.running) throw new AiError(`Ollama is not running at ${OLLAMA_HOST}. Start it with \`ollama serve\`.`, 503);
  const chosenModel = opts.model?.trim() || status.model;
  if (!chosenModel) throw new AiError('No Ollama models found. Pull one first (e.g. `ollama pull qwen2.5:14b`).', 400);

  const jsonSchema = toCleanJsonSchema(opts.schema);
  opts.onProgress?.({ type: 'status', text: `Thinking locally (${chosenModel})…` });

  const res = await fetch(`${OLLAMA_HOST}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: opts.signal,
    body: JSON.stringify({
      model: chosenModel,
      stream: false,
      format: jsonSchema,
      messages: [
        { role: 'system', content: `${SYSTEM}\n\nRespond ONLY with valid JSON matching the requested schema.` },
        { role: 'user', content: opts.user },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    throw new AiError(`Ollama error: ${errText.slice(0, 200)}`, res.status);
  }

  opts.onProgress?.({ type: 'status', text: 'Writing the pattern…' });
  const data = (await res.json()) as any;
  const text = String(data?.message?.content ?? '');
  const parsed = opts.schema.safeParse(parseJsonLoose(text));
  if (!parsed.success) throw new AiError('Ollama returned data in an unexpected shape. Try a larger structured-output model.');

  opts.onUsage?.({
    inputTokens: Number(data?.prompt_eval_count ?? 0),
    outputTokens: Number(data?.eval_count ?? 0),
    thinkingTokens: 0,
    cacheReadTokens: 0,
  });
  console.log(`[ollama] ${chosenModel} in=${data?.prompt_eval_count ?? 0} out=${data?.eval_count ?? 0}`);
  return parsed.data;
}
