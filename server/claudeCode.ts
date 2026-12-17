// Run Claude through the user's own Claude Code install, so requests use their Claude plan
// (Pro, Max, Team…) instead of an API key. Claude Code handles the sign-in and the tokens:
// this app never sees or stores them.
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { AiError, type Progress, type TokenUsage } from './claude';

const BIN = process.env.STUDIO_CLAUDE_BIN || 'claude';
export const CC_MODEL = process.env.STUDIO_CC_MODEL || 'opus';
const SYSTEM = readFileSync(new URL('./prompts/system.md', import.meta.url), 'utf8');
const TIMEOUT_MS = 10 * 60_000;

export interface CcStatus {
  installed: boolean;
  loggedIn: boolean;
  /** "pro", "max", "team"… when signed in with a Claude plan. */
  plan?: string;
  /** "claude.ai" (a Claude plan) or "console" (API billing). */
  method?: string;
  /** Set while a sign-in started from the app is waiting for the browser. */
  signIn?: { url?: string; startedAt: number; error?: string };
}

/** Run a short CLI command and collect its output. */
function run(args: string[], timeout = 15_000): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child: ChildProcess;
    try {
      child = spawn(BIN, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: tmpdir() });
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

let cached: { at: number; status: CcStatus } | null = null;
let signIn: { child: ChildProcess; url?: string; startedAt: number; error?: string } | null = null;

/** Is Claude Code installed and signed in? Cached for a few seconds; no model call. */
export async function ccStatus(fresh = false): Promise<CcStatus> {
  if (!fresh && cached && Date.now() - cached.at < 5000) return withSignIn(cached.status);
  const r = await run(['auth', 'status', '--json']);
  let status: CcStatus;
  if (r.code === -1) status = { installed: false, loggedIn: false };
  else {
    try {
      const j = JSON.parse(r.out);
      status = { installed: true, loggedIn: !!j.loggedIn, plan: j.subscriptionType || j.planTier || undefined, method: j.authMethod };
    } catch {
      status = { installed: true, loggedIn: false };
    }
  }
  cached = { at: Date.now(), status };
  if (status.loggedIn && signIn) {
    signIn.child.kill('SIGTERM');
    signIn = null;
  }
  return withSignIn(status);
}

const withSignIn = (s: CcStatus): CcStatus =>
  signIn ? { ...s, signIn: { url: signIn.url, startedAt: signIn.startedAt, error: signIn.error } } : s;

/**
 * Start Claude's own browser sign-in (`claude auth login --claudeai`). Claude Code opens the
 * sign-in page; we also pass its link to the page in case no browser opened.
 */
export async function ccStartSignIn(): Promise<CcStatus> {
  const s = await ccStatus(true);
  if (!s.installed || s.loggedIn) return s;
  if (signIn && Date.now() - signIn.startedAt < 5 * 60_000 && !signIn.error) return withSignIn(s);
  signIn?.child.kill('SIGTERM');

  const child = spawn(BIN, ['auth', 'login', '--claudeai'], { stdio: ['pipe', 'pipe', 'pipe'], cwd: tmpdir() });
  const entry: NonNullable<typeof signIn> = { child, startedAt: Date.now() };
  signIn = entry;
  const scan = (d: Buffer) => {
    const m = String(d).match(/https:\/\/[^\s"'<>]+/);
    if (m && !entry.url) entry.url = m[0];
  };
  child.stdout!.on('data', scan);
  child.stderr!.on('data', scan);
  child.on('error', () => (entry.error = 'Could not start Claude Code.'));
  child.on('close', (code) => {
    cached = null;
    if (code !== 0 && signIn === entry && !entry.error) entry.error = 'Sign-in did not finish.';
    if (code === 0 && signIn === entry) signIn = null;
  });
  // Give it a moment to print the link.
  await new Promise((r) => setTimeout(r, 1500));
  return withSignIn(s);
}

export function ccCancelSignIn() {
  signIn?.child.kill('SIGTERM');
  signIn = null;
}

/** One structured call through Claude Code, with the same contract as `structured()`. */
export async function ccStructured<S extends z.ZodType>(opts: {
  schema: S;
  user: string;
  model?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh';
  onProgress?: Progress;
  onUsage?: (usage: TokenUsage) => void;
  signal?: AbortSignal;
}): Promise<z.infer<S>> {
  // Claude Code's validator rejects the draft-2020-12 "$schema" header that zod adds.
  const { $schema: _drop, ...jsonSchema } = z.toJSONSchema(opts.schema) as Record<string, unknown>;
  const schema = JSON.stringify(jsonSchema);
  const chosenModel = opts.model?.trim() || CC_MODEL;
  const args = [
    '-p',
    '--model', chosenModel,
    '--effort', opts.effort ?? 'high',
    '--system-prompt', SYSTEM,
    '--json-schema', schema,
    '--tools', '',
    '--strict-mcp-config',
    '--setting-sources', '',
    '--no-session-persistence',
    '--output-format', 'stream-json',
    '--include-partial-messages',
    '--verbose',
  ];
  const child = spawn(BIN, args, { stdio: ['pipe', 'pipe', 'pipe'], cwd: tmpdir() });
  child.stdin.end(opts.user);
  const kill = () => child.kill('SIGTERM');
  const timer = setTimeout(kill, TIMEOUT_MS);
  opts.signal?.addEventListener('abort', kill);

  let buf = '';
  let thinkingBuf = '';
  let result: any = null;
  let limit: string | null = null;
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));

  const handle = (line: string) => {
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev.type === 'stream_event') {
      const e = ev.event;
      if (e?.type === 'content_block_start' && e.content_block?.type === 'thinking') opts.onProgress?.({ type: 'status', text: 'Thinking…' });
      if (e?.type === 'content_block_delta' && e.delta?.type === 'thinking_delta') {
        thinkingBuf += e.delta.thinking;
        const lines = thinkingBuf.split('\n');
        thinkingBuf = lines.pop() ?? '';
        for (const l of lines) if (l.trim()) opts.onProgress?.({ type: 'thinking', text: l.trim() });
      }
      if (e?.type === 'content_block_start' && e.content_block?.type === 'tool_use') opts.onProgress?.({ type: 'status', text: 'Writing the pattern…' });
    } else if (ev.type === 'rate_limit_event' && ev.rate_limit_info?.status === 'rejected') {
      const at = ev.rate_limit_info.resetsAt ? new Date(ev.rate_limit_info.resetsAt * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
      limit = `You've reached your Claude plan's usage limit${at ? `; it resets at ${at}` : ''}.`;
    } else if (ev.type === 'result') result = ev;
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
  if (thinkingBuf.trim()) opts.onProgress?.({ type: 'thinking', text: thinkingBuf.trim() });

  if (code === -1) throw new AiError('Claude Code is not installed on this computer.', 503);
  if (opts.signal?.aborted) throw new AiError('Cancelled.', 499);
  if (limit) throw new AiError(limit, 429);
  if (!result) {
    const why = stderr.trim().split('\n').pop();
    throw new AiError(`Claude Code stopped without an answer${why ? `: ${why}` : '.'}`);
  }
  if (result.is_error || result.subtype !== 'success') {
    const msg = String(result.result || result.subtype || 'unknown error');
    if (/log ?in|auth|credential|401/i.test(msg)) throw new AiError('Claude Code is signed out. Use "Sign in with Claude" at the top right.', 401);
    if (/limit/i.test(msg)) throw new AiError(`Claude plan limit: ${msg}`, 429);
    throw new AiError(`Claude Code error: ${msg}`);
  }
  console.log(`[claude-code] ${chosenModel} ${result.duration_ms}ms turns=${result.num_turns}`);

  const parsed = opts.schema.safeParse(result.structured_output ?? safeJson(result.result));
  if (!parsed.success) throw new AiError('Claude returned data in an unexpected shape.');

  const u = result.usage;
  if (u && (u.input_tokens || u.output_tokens || u.cache_read_input_tokens)) {
    opts.onUsage?.({
      inputTokens: Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0),
      outputTokens: Number(u.output_tokens ?? 0),
      thinkingTokens: 0,
      cacheReadTokens: Number(u.cache_read_input_tokens ?? 0),
    });
  } else {
    opts.onUsage?.({
      inputTokens: Math.ceil((SYSTEM.length + opts.user.length) / 4),
      outputTokens: Math.ceil(JSON.stringify(parsed.data).length / 4),
      thinkingTokens: 0,
      cacheReadTokens: 0,
      estimated: true,
    });
  }
  return parsed.data;
}

const safeJson = (s: unknown) => {
  try {
    return JSON.parse(String(s));
  } catch {
    return null;
  }
};
