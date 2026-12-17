import { activeModel, activeProvider, type Provider } from './connection';
import { recordUsage } from './water';

// POST to an AI route and read its server-sent events (progress…, then result or error).
export interface Progress {
  type: 'thinking' | 'status';
  text: string;
}

export interface CallAiOptions {
  provider?: Provider;
  model?: string;
}

export async function callAi<T>(
  path: string,
  body: unknown,
  onProgress?: (p: Progress) => void,
  signal?: AbortSignal,
  opts?: CallAiOptions,
): Promise<T> {
  const provider = opts?.provider ?? activeProvider() ?? 'api';
  let res: Response;
  try {
    const model = opts?.model ?? (opts?.provider ? undefined : activeModel());
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-studio-provider': provider,
    };
    if (model) headers['x-studio-model'] = model;
    res = await fetch(path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new Error('The Strudel Studio server is not running. Start it with `npm run dev`.');
  }
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => null);
    throw new Error(err?.error || `Server error ${res.status}`);
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) !== -1) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const event = chunk.match(/^event: (.*)$/m)?.[1] ?? 'message';
      const data = chunk
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n');
      if (!data) continue;
      const payload = JSON.parse(data);
      if (event === 'progress') onProgress?.(payload);
      else if (event === 'result') {
        if (payload.usage) recordUsage(payload.provider ?? provider, payload.usage);
        return payload.data as T;
      } else if (event === 'error') throw new Error(payload.message);
    }
  }
  throw new Error('The connection closed before the AI finished.');
}
