import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { readFileSync } from 'node:fs';
import type { z } from 'zod';

export const MODEL = process.env.STUDIO_MODEL || 'claude-opus-5-5';

// Credentials: ANTHROPIC_API_KEY, or an `ant auth login` profile (picked up automatically).
// Created on first use so the server still starts (and playback still works) without credentials.
let _client: Anthropic | null = null;
const getClient = () => (_client ??= new Anthropic());

const SYSTEM = readFileSync(new URL('./prompts/system.md', import.meta.url), 'utf8');

export type Progress = (event: { type: 'thinking' | 'status'; text: string }) => void;

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  estimated?: boolean;
}

export class AiError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

/**
 * One structured call: streams so long generations never hit HTTP timeouts,
 * reports thinking summaries as progress, and returns the parsed object.
 */
export async function structured<S extends z.ZodType>(opts: {
  schema: S;
  user: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh';
  onProgress?: Progress;
  onUsage?: (usage: TokenUsage) => void;
  signal?: AbortSignal;
}): Promise<z.infer<S>> {
  const stream = getClient().beta.messages.stream({
    model: MODEL,
    max_tokens: 32000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    thinking: { type: 'adaptive', display: 'summarized' },
    output_config: { effort: opts.effort ?? 'high', format: betaZodOutputFormat(opts.schema) },
    // The big, unchanging Strudel guide goes first and is cached across requests.
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral', ttl: '1h' } }],
    messages: [{ role: 'user', content: opts.user }],
  } as any, { signal: opts.signal });

  let thinkingBuf = '';
  stream.on('streamEvent', (ev: any) => {
    if (ev.type === 'content_block_start' && ev.content_block?.type === 'thinking') {
      opts.onProgress?.({ type: 'status', text: 'Thinking…' });
    }
    if (ev.type === 'content_block_delta' && ev.delta?.type === 'thinking_delta') {
      thinkingBuf += ev.delta.thinking;
      // Send whole lines so the UI shows readable progress.
      const lines = thinkingBuf.split('\n');
      thinkingBuf = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) opts.onProgress?.({ type: 'thinking', text: line.trim() });
    }
    if (ev.type === 'content_block_start' && ev.content_block?.type === 'text') {
      opts.onProgress?.({ type: 'status', text: 'Writing the pattern…' });
    }
  });

  const msg: any = await stream.finalMessage();
  if (thinkingBuf.trim()) opts.onProgress?.({ type: 'thinking', text: thinkingBuf.trim() });

  if (msg.stop_reason === 'refusal') {
    throw new AiError(msg.stop_details?.explanation || 'Claude declined this request.', 422);
  }
  if (msg.stop_reason === 'max_tokens') throw new AiError('The response was cut off (too long). Try a simpler request.');

  const usage = msg.usage;
  console.log(
    `[claude] ${msg.model} in=${usage.input_tokens} cache_read=${usage.cache_read_input_tokens ?? 0} out=${usage.output_tokens}`,
  );
  opts.onUsage?.({
    inputTokens: Number(usage?.input_tokens ?? 0),
    outputTokens: Number(usage?.output_tokens ?? 0),
    thinkingTokens: 0,
    cacheReadTokens: Number(usage?.cache_read_input_tokens ?? 0),
  });

  if (msg.parsed_output) return msg.parsed_output;
  const text = msg.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  const parsed = opts.schema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new AiError('Claude returned data in an unexpected shape.');
  return parsed.data;
}

export function describeApiError(err: unknown): { status: number; message: string } {
  if (err instanceof AiError) return { status: err.status, message: err.message };
  if (err instanceof Anthropic.AuthenticationError)
    return { status: 401, message: 'No AI agent connected. Pick Claude Code or Antigravity at the top right.' };
  if (err instanceof Anthropic.PermissionDeniedError) return { status: 403, message: 'This API credential lacks permission.' };
  if (err instanceof Anthropic.RateLimitError) return { status: 429, message: 'Rate limited by the Claude API. Wait a moment and retry.' };
  if (err instanceof Anthropic.BadRequestError) return { status: 400, message: `Claude API rejected the request: ${err.message}` };
  if (err instanceof Anthropic.PaymentRequiredError || (err instanceof Error && /credit balance/i.test(err.message)))
    return { status: 402, message: 'Your Claude API organization is out of credits. Add credits under Billing in the Claude Console.' };
  if (err instanceof Anthropic.CredentialsError)
    return { status: 401, message: 'No AI agent connected. Pick Claude Code or Antigravity at the top right.' };
  if (err instanceof Anthropic.APIConnectionError) return { status: 503, message: 'Could not reach the Claude API (network).' };
  if (err instanceof Anthropic.APIError) return { status: 502, message: `Claude API error ${err.status ?? ''}: ${err.message}` };
  if (err instanceof Error && /credential|api key|auth/i.test(err.message))
    return { status: 401, message: 'No AI agent connected. Pick Claude Code or Antigravity at the top right.' };
  return { status: 500, message: err instanceof Error ? err.message : String(err) };
}
