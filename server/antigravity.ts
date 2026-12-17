// Run requests through the user's local Antigravity CLI (`agy`) install in headless mode,
// using their existing Antigravity sign-in and quota. This app never sees or stores credentials.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { AiError, type Progress, type TokenUsage } from './claude';

const BIN = process.env.STUDIO_AGY_BIN || 'agy';
export const AGY_MODEL = process.env.STUDIO_AGY_MODEL || 'gemini-4-neon-high';
const SYSTEM = readFileSync(new URL('./prompts/system.md', import.meta.url), 'utf8');
const TIMEOUT_MS = 10 * 60_000;
const STATUS_TTL_MS = 30_000;

export interface AgyModel {
  id: string;
  label: string;
}

export interface AgyStatus {
  installed: boolean;
  loggedIn: boolean;
  model: string;
  models: AgyModel[];
  error?: string;
}

/** Strip ANSI escape sequences and carriage returns from CLI output. */
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').replace(/\r/g, '');

/** Parse `agy models` output (`slug\tDisplay Name` or multi-space separated). */
export function parseAgyModels(output: string): AgyModel[] {
  const models: AgyModel[] = [];
  const seen = new Set<string>();
  for (const raw of stripAnsi(output).split('\n')) {
    const line = raw.trim();
    if (!line || /^fetching\b/i.test(line)) continue;
    const match = line.match(/^([a-z0-9][a-z0-9._-]*)(?:\t+|\s{2,})(.+)$/i);
    if (!match) continue;
    const [, id, label] = match;
    if (seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label: label.trim() });
  }
  return models;
}

export type AgyStreamEvent =
  | { kind: 'init'; model?: string }
  | { kind: 'thinking' }
  | { kind: 'writing' }
  | {
      kind: 'result';
      status: string;
      response: string;
      error?: string;
      structured_output?: unknown;
      duration_seconds?: number;
      num_turns?: number;
      usage?: TokenUsage;
    };

/** Parse one NDJSON line emitted by `agy --output-format stream-json`. */
export function parseAgyEvent(line: string): AgyStreamEvent | null {
  let ev: any;
  try {
    ev = JSON.parse(line);
  } catch {
    return null;
  }
  if (ev.event === 'init') {
    return { kind: 'init', model: ev.init?.model };
  }
  if (ev.event === 'step_update') {
    const st = ev.step_update;
    if (st?.step_type === 'agent_response') return { kind: 'writing' };
    if (st?.step_type === 'user_input') return { kind: 'thinking' };
    return null;
  }
  if (ev.event === 'result' && ev.result) {
    const u = ev.result.usage;
    const usage: TokenUsage | undefined = u
      ? {
          inputTokens: Number(u.input_tokens ?? 0),
          outputTokens: Number(u.output_tokens ?? 0),
          thinkingTokens: Number(u.thinking_tokens ?? 0),
          cacheReadTokens: Number(u.cache_read_tokens ?? 0),
        }
      : undefined;
    return {
      kind: 'result',
      status: String(ev.result.status ?? ''),
      response: String(ev.result.response ?? ''),
      error: ev.result.error ? String(ev.result.error) : undefined,
      structured_output: ev.result.structured_output,
      duration_seconds: typeof ev.result.duration_seconds === 'number' ? ev.result.duration_seconds : undefined,
      num_turns: typeof ev.result.num_turns === 'number' ? ev.result.num_turns : undefined,
      ...(usage ? { usage } : {}),
    };
  }
  return null;
}

/** Run a short `agy` subcommand and collect its output. */
function run(args: string[], timeout = 15_000): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child: ChildProcess;
    try {
      child = spawn(BIN, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: scratchDir() });
    } catch {
      return resolve({ code: -1, out, err: 'spawn failed' });
    }
    const timer = setTimeout(() => child.kill('SIGTERM'), timeout);
    child.stdout!.on('data', (d) => (out += d));
    child.stderr!.on('data', (d) => (err += d));
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: 'not installed' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
}

function scratchDir(): string {
  const dir = join(tmpdir(), 'strudel-studio-agy');
  mkdirSync(dir, { recursive: true });
  return dir;
}

let cached: { at: number; status: AgyStatus } | null = null;

/** Is Antigravity CLI installed and authenticated? Cached briefly; makes no model call. */
export async function agyStatus(fresh = false): Promise<AgyStatus> {
  if (!fresh && cached && Date.now() - cached.at < STATUS_TTL_MS) return cached.status;
  const r = await run(['models']);
  let status: AgyStatus;
  if (r.code === -1) {
    status = { installed: false, loggedIn: false, model: AGY_MODEL, models: [] };
  } else {
    const models = parseAgyModels(r.out);
    if (r.code === 0 && models.length > 0) {
      const defaultModel = models.some((m) => m.id === AGY_MODEL) ? AGY_MODEL : models[0].id;
      status = { installed: true, loggedIn: true, model: defaultModel, models };
    } else {
      const msg = stripAnsi(`${r.err}\n${r.out}`).trim().split('\n').pop();
      status = {
        installed: true,
        loggedIn: false,
        model: AGY_MODEL,
        models: [],
        ...(msg ? { error: msg } : {}),
      };
    }
  }
  cached = { at: Date.now(), status };
  return status;
}

/** One structured call through Antigravity CLI, matching the contract of `structured()`. */
export async function agyStructured<S extends z.ZodType>(opts: {
  schema: S;
  user: string;
  model?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh';
  onProgress?: Progress;
  onUsage?: (usage: TokenUsage) => void;
  signal?: AbortSignal;
}): Promise<z.infer<S>> {
  const { $schema: _drop, ...jsonSchema } = z.toJSONSchema(opts.schema) as Record<string, unknown>;
  const chosenModel = opts.model?.trim() || AGY_MODEL;

  const args = [
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--disable-slash-commands',
    '--json-schema', JSON.stringify(jsonSchema),
  ];
  if (chosenModel) {
    args.push('--model', chosenModel);
    // Most `agy` model slugs already encode effort (e.g. `gemini-4-neon-high`).
    // Only pass `--effort` when the model slug does not include an effort suffix.
    if (opts.effort && !/-(none|low|medium|high|xhigh|max)$/i.test(chosenModel)) {
      args.push('--effort', opts.effort);
    }
  } else if (opts.effort) {
    args.push('--effort', opts.effort);
  }

  const prompt = [
    '<system_instructions>',
    SYSTEM,
    '</system_instructions>',
    'Important: Do not call any tools, do not read or write files, and do not run commands. Reply directly with valid JSON matching the required output schema.',
    opts.user,
  ].join('\n\n');

  const child = spawn(BIN, args, { stdio: ['pipe', 'pipe', 'pipe'], cwd: scratchDir() });
  child.stdin.end(`${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`);

  const kill = () => child.kill('SIGTERM');
  const timer = setTimeout(kill, TIMEOUT_MS);
  opts.signal?.addEventListener('abort', kill);

  let buf = '';
  let stderr = '';
  let sentThinking = false;
  let sentWriting = false;
  let finalResult: Extract<AgyStreamEvent, { kind: 'result' }> | null = null;

  child.stderr.on('data', (d) => (stderr += d));

  const handle = (line: string) => {
    const ev = parseAgyEvent(line);
    if (!ev) return;
    if ((ev.kind === 'init' || ev.kind === 'thinking') && !sentThinking) {
      sentThinking = true;
      opts.onProgress?.({ type: 'status', text: 'Thinking…' });
    } else if (ev.kind === 'writing' && !sentWriting) {
      sentWriting = true;
      opts.onProgress?.({ type: 'status', text: 'Writing the pattern…' });
    } else if (ev.kind === 'result') {
      finalResult = ev;
    }
  };

  child.stdout.on('data', (d) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf('\n')) !== -1) {
      handle(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  });

  const code: number | null = await new Promise((resolve) => {
    child.on('error', () => resolve(-1));
    child.on('close', resolve);
  });
  clearTimeout(timer);
  opts.signal?.removeEventListener('abort', kill);
  if (buf.trim()) handle(buf);

  if (code === -1) throw new AiError('Antigravity CLI (`agy`) is not installed on this computer.', 503);
  if (opts.signal?.aborted) throw new AiError('Cancelled.', 499);

  const res = finalResult as Extract<AgyStreamEvent, { kind: 'result' }> | null;
  if (!res) {
    const why = stripAnsi(stderr).trim().split('\n').pop();
    if (why && /auth|log ?in|sign ?in|credential/i.test(why)) {
      throw new AiError('Antigravity is signed out. Run `agy` in a terminal to sign in, then try again.', 401);
    }
    throw new AiError(`Antigravity stopped without an answer${why ? `: ${why}` : '.'}`);
  }
  if (res.status !== 'SUCCESS') {
    const msg = res.error || res.status || 'unknown error';
    if (/auth|log ?in|sign ?in|credential|401/i.test(msg)) {
      throw new AiError('Antigravity is signed out. Run `agy` in a terminal to sign in, then try again.', 401);
    }
    if (/quota|limit|429|rate/i.test(msg)) {
      throw new AiError(`Antigravity quota limit: ${msg}`, 429);
    }
    throw new AiError(`Antigravity error: ${msg}`);
  }

  const ms = Math.round((res.duration_seconds ?? 0) * 1000);
  console.log(`[antigravity] ${chosenModel} ${ms}ms turns=${res.num_turns ?? 1}`);

  const candidate = res.structured_output ?? safeJson(res.response);
  const parsed = opts.schema.safeParse(candidate);
  if (!parsed.success) throw new AiError('Antigravity returned data in an unexpected shape.');
  if (res.usage) {
    opts.onUsage?.(res.usage);
  } else {
    opts.onUsage?.({
      inputTokens: Math.ceil(prompt.length / 4),
      outputTokens: Math.ceil(JSON.stringify(parsed.data).length / 4),
      thinkingTokens: 0,
      cacheReadTokens: 0,
      estimated: true,
    });
  }
  return parsed.data;
}

const safeJson = (s: unknown) => {
  const text = String(s ?? '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // Handle fenced JSON or trailing text if `structured_output` wasn't populated.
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
};
