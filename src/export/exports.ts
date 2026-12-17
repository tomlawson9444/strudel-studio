// Downloads: Strudel code, strudel.cc share link, and project JSON. (WAV lives in the engine.)
import { compile } from '../strudel/compile';
import { uid, type Track } from '../../shared/track';

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'track';

export function download(filename: string, content: string | Blob, type = 'text/plain') {
  const blob = typeof content === 'string' ? new Blob([content], { type }) : content;
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function codeFile(t: Track): string {
  const firstPrompt = t.chat.find((c) => c.role === 'user')?.text;
  const header = [
    `// ${t.name}`,
    `// ${t.bpm} bpm${t.key && t.key !== 'none' ? ` · ${t.key}` : ''}${t.tags.length ? ` · ${t.tags.join(', ')}` : ''}`,
    firstPrompt ? `// prompt: ${firstPrompt.replace(/\s+/g, ' ').slice(0, 200)}` : '',
    `// made with Strudel Studio — paste into https://strudel.cc to play`,
  ].filter(Boolean);
  return `${header.join('\n')}\n\n${compile(t)}\n`;
}

/** Same encoding strudel.cc uses for its #hash (UTF-8 → base64 → URI component). */
export function codeToHash(code: string): string {
  const bytes = new TextEncoder().encode(code);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return encodeURIComponent(btoa(bin));
}

export function hashToCode(hash: string): string {
  const bin = atob(decodeURIComponent(hash.replace(/^#/, '')));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export const shareLink = (t: Track) => `https://strudel.cc/#${codeToHash(codeFile(t))}`;

export const projectJson = (t: Track) => JSON.stringify({ app: 'strudel-studio', ...t }, null, 2);

/** Import a .json project, a .js/.txt Strudel file, or a strudel.cc link. */
export function importTrack(text: string, fileName = 'Imported'): Track {
  const now = Date.now();
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    const obj = JSON.parse(trimmed);
    if (obj.schemaVersion !== 1 || !Array.isArray(obj.layers)) throw new Error('Not a Strudel Studio project file.');
    const { app: _app, ...t } = obj;
    return { ...t, id: uid(), updatedAt: now } as Track;
  }
  let code = trimmed;
  const link = trimmed.match(/strudel\.cc\/?#(\S+)/);
  if (link) code = hashToCode(link[1]);
  const bpmMatch = code.match(/setcps\(\s*([\d.]+)\s*\)/);
  const cpmMatch = code.match(/setcpm\(\s*([\d.]+)\s*\)/);
  const bpm = bpmMatch ? Math.round(+bpmMatch[1] * 240) : cpmMatch ? Math.round(+cpmMatch[1] * 4) : 120;
  const name = code.match(/^\/\/\s*(.+)$/m)?.[1]?.slice(0, 60) || fileName.replace(/\.[^.]+$/, '');
  return {
    schemaVersion: 1,
    id: uid(),
    name,
    bpm,
    key: 'none',
    tags: ['imported'],
    layers: [],
    rawCode: code,
    chat: [],
    createdAt: now,
    updatedAt: now,
  };
}
