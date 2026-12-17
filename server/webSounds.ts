// Keyless web audio discovery for Strudel Studio:
// 1. Verified public Strudel GitHub sample packs (eddyflux/crate, yaxu/clean-breaks, switchangel/breaks & pad)
// 2. Wikimedia Commons audio library (field recordings, instruments, Foley, ambient textures)
// 3. Internet Archive open audio items (loops, beats, vintage samples)
// Also includes an SSRF-safe downloader and audio preview proxy so everything plays with zero CORS issues.
import { extname } from 'node:path';
import { FEATURED_PACKS, type CustomSoundKind, type WebSoundCandidate } from '../shared/samples';
import { AUDIO_MIME, MAX_SAMPLE_BYTES, packManifestUrls, sanitizeSoundName } from './samples';

const UA = 'StrudelStudio/1.0 (+https://strudel.cc)';

interface PackIndexEntry {
  packName: string;
  soundName: string;
  fileLabel: string;
  url: string;
  kind: CustomSoundKind;
}

let packIndexCache: { at: number; entries: PackIndexEntry[] } | null = null;
const PACK_INDEX_TTL_MS = 15 * 60_000;

/** Block private/loopback/link-local hosts so URL fetching/proxying cannot hit local services. */
export function isSafePublicUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return null;
  }
  return u;
}

function guessKind(text: string, duration?: number): CustomSoundKind {
  const s = text.toLowerCase();
  if (/break|loop|groove|beat|drumbeat|amen|funkydrummer|beats/.test(s)) return 'loop';
  if (/pad|rhodes|piano|chord|bass|synth|guitar|koto|harp|flute|violin|cello|bell|marimba|melod/.test(s)) return 'melodic';
  if (/rain|thunder|wind|ocean|city|vinyl|crackle|ambient|riser|sweep|whoosh|noise|foley|bird|forest|cafe/.test(s)) return 'fx';
  if (duration && duration >= 2.2 && duration <= 25) return 'loop';
  if (duration && duration > 25) return 'fx';
  return 'oneshot';
}

async function getStrudelPackIndex(): Promise<PackIndexEntry[]> {
  if (packIndexCache && Date.now() - packIndexCache.at < PACK_INDEX_TTL_MS) return packIndexCache.entries;
  const entries: PackIndexEntry[] = [];

  await Promise.all(
    FEATURED_PACKS.map(async (pack) => {
      const urls = packManifestUrls(pack.source);
      for (const manifestUrl of urls) {
        try {
          const res = await fetch(manifestUrl, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8_000) });
          if (!res.ok) continue;
          const json = (await res.json()) as Record<string, unknown>;
          const base = typeof json._base === 'string' ? json._base : manifestUrl.replace(/\/[^/]+$/, '/');
          for (const [soundName, val] of Object.entries(json)) {
            if (soundName.startsWith('_')) continue;
            const list = Array.isArray(val) ? val : typeof val === 'string' ? [val] : [];
            const first = list.find((x): x is string => typeof x === 'string');
            if (!first) continue;
            const resolvedUrl = /^https?:\/\//i.test(first) ? first : `${base.replace(/\/+$/, '')}/${first.replace(/^\/+/, '')}`;
            const fileLabel = decodeURIComponent(first.split('/').pop() || soundName).replace(/\.[^.]+$/, '');
            const defaultKind: CustomSoundKind = /break/i.test(pack.name)
              ? 'loop'
              : /pad/i.test(pack.name)
                ? 'melodic'
                : guessKind(`${soundName} ${fileLabel}`);
            entries.push({
              packName: pack.name,
              soundName,
              fileLabel,
              url: encodeURI(decodeURI(resolvedUrl)),
              kind: defaultKind,
            });
          }
          break;
        } catch {
          // Try next branch URL or skip pack on network issue.
        }
      }
    }),
  );

  packIndexCache = { at: Date.now(), entries };
  return entries;
}

async function searchStrudelPacks(query: string, limit: number): Promise<WebSoundCandidate[]> {
  const index = await getStrudelPackIndex();
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
  if (!terms.length) return [];

  const scored = index
    .map((e) => {
      const hay = `${e.soundName} ${e.fileLabel} ${e.packName} ${e.kind}`.toLowerCase();
      let score = 0;
      for (const t of terms) {
        if (hay.includes(t)) score += e.soundName.toLowerCase().includes(t) ? 3 : 2;
      }
      return { e, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return scored.map(({ e }, i) => ({
    id: `pack:${e.soundName}:${i}`,
    title: `${e.fileLabel} (${e.soundName})`,
    suggestedName: sanitizeSoundName(e.soundName),
    kind: e.kind,
    url: e.url,
    provider: 'strudel-pack',
    packName: e.packName,
    license: 'Open Strudel pack',
    description: `From ${e.packName}`,
  }));
}

async function searchWikimedia(query: string, limit: number): Promise<WebSoundCandidate[]> {
  const url =
    `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
    `&gsrsearch=${encodeURIComponent(`filetype:audio ${query}`)}` +
    `&gsrnamespace=6&gsrlimit=${Math.min(12, limit * 2)}&prop=imageinfo&iiprop=url|mime|size|extmetadata&format=json`;
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(9_000) });
    if (!res.ok) return [];
    const data = (await res.json()) as any;
    const pages = Object.values(data?.query?.pages ?? {}) as any[];
    const out: WebSoundCandidate[] = [];
    for (const p of pages) {
      const info = p?.imageinfo?.[0];
      if (!info?.url) continue;
      const mime = String(info.mime || '');
      const cleanUrl = String(info.url).split('?')[0];
      const ext = extname(cleanUrl).toLowerCase();
      if (!AUDIO_MIME[ext] && !mime.startsWith('audio/')) continue;
      if (info.size && info.size > 12 * 1024 * 1024) continue;
      const duration = typeof info.duration === 'number' ? info.duration : undefined;
      if (duration && duration > 180) continue; // Skip full-length symphonies/podcasts
      const title = String(p.title || '')
        .replace(/^File:/i, '')
        .replace(/\.[^.]+$/, '')
        .replace(/_/g, ' ');
      const license = info.extmetadata?.LicenseShortName?.value ? String(info.extmetadata.LicenseShortName.value) : 'Wikimedia Commons';
      const authorRaw = info.extmetadata?.Artist?.value ? String(info.extmetadata.Artist.value).replace(/<[^>]+>/g, '').trim() : undefined;
      out.push({
        id: `wm:${p.pageid}`,
        title,
        suggestedName: sanitizeSoundName(title),
        kind: guessKind(title, duration),
        url: String(info.url),
        duration,
        size: typeof info.size === 'number' ? info.size : undefined,
        provider: 'wikimedia',
        author: authorRaw?.slice(0, 60),
        license,
        description: `${title}${duration ? ` (${Math.round(duration)}s)` : ''}`,
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function searchArchiveOrg(query: string, limit: number): Promise<WebSoundCandidate[]> {
  const q = `mediatype:audio AND (${query}) AND (sample OR loop OR sound OR beat OR synth OR fx OR drum)`;
  const searchUrl =
    `https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}` +
    `&fl[]=identifier,title,creator,licenseurl&rows=${Math.min(6, limit + 2)}&output=json`;
  try {
    const res = await fetch(searchUrl, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return [];
    const data = (await res.json()) as any;
    const docs = (data?.response?.docs ?? []) as any[];
    const out: WebSoundCandidate[] = [];

    await Promise.all(
      docs.slice(0, 4).map(async (doc) => {
        if (!doc?.identifier) return;
        try {
          const metaRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(doc.identifier)}/files`, {
            headers: { 'user-agent': UA },
            signal: AbortSignal.timeout(6_000),
          });
          if (!metaRes.ok) return;
          const meta = (await metaRes.json()) as { result?: any[] };
          const files = (meta.result ?? []).filter((f) => {
            const name = String(f?.name || '');
            const ext = extname(name).toLowerCase();
            const size = Number(f?.size || 0);
            const len = Number(f?.length || 0);
            return AUDIO_MIME[ext] && size > 1000 && size < 8 * 1024 * 1024 && (!len || len <= 90);
          });
          const pick = files[0];
          if (!pick) return;
          const fileName = String(pick.name);
          const title = String(doc.title || fileName).slice(0, 80);
          const duration = Number(pick.length) || undefined;
          const audioUrl = `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${encodeURIComponent(fileName)}`;
          out.push({
            id: `ia:${doc.identifier}`,
            title,
            suggestedName: sanitizeSoundName(fileName.replace(/\.[^.]+$/, '') || title),
            kind: guessKind(`${title} ${fileName}`, duration),
            url: audioUrl,
            duration,
            size: Number(pick.size) || undefined,
            provider: 'archive',
            author: doc.creator ? String(doc.creator).slice(0, 60) : undefined,
            license: doc.licenseurl ? 'Creative Commons / Archive.org' : 'Internet Archive',
            description: `${title} (${fileName})`,
          });
        } catch {
          // Skip item on timeout.
        }
      }),
    );

    return out.slice(0, limit);
  } catch {
    return [];
  }
}

/** Search across Strudel packs, Wikimedia Commons, and Internet Archive for playable web sounds. */
export async function searchWebSounds(query: string, limit = 12): Promise<WebSoundCandidate[]> {
  const q = query.trim();
  if (!q) return [];
  const [packs, wiki, archive] = await Promise.all([
    searchStrudelPacks(q, Math.ceil(limit / 2)),
    searchWikimedia(q, Math.ceil(limit / 2)),
    searchArchiveOrg(q, Math.ceil(limit / 3)),
  ]);
  const seen = new Set<string>();
  const combined: WebSoundCandidate[] = [];
  for (const item of [...packs, ...wiki, ...archive]) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    combined.push(item);
    if (combined.length >= limit) break;
  }
  return combined;
}

/** Download an external audio URL safely (blocks local/private hosts, verifies audio type and size cap). */
export async function fetchExternalAudio(rawUrl: string): Promise<{ bytes: Uint8Array; filename: string; mime: string }> {
  const safe = isSafePublicUrl(rawUrl);
  if (!safe) throw new Error('Only public http(s) audio URLs are allowed.');

  const res = await fetch(safe.toString(), {
    headers: { 'user-agent': UA },
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Could not download audio (HTTP ${res.status}).`);

  // Also check final URL after redirects.
  if (res.url && !isSafePublicUrl(res.url)) throw new Error('Redirected to a disallowed host.');

  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_SAMPLE_BYTES) throw new Error('Audio file exceeds the 25 MB limit.');

  const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const pathName = decodeURIComponent(safe.pathname.split('/').pop() || 'sample.wav');
  const ext = extname(pathName).toLowerCase();
  const extMime = AUDIO_MIME[ext];
  const isAudioMime = contentType.startsWith('audio/') || contentType === 'application/ogg' || contentType === 'application/octet-stream';

  if (!extMime && !isAudioMime) {
    throw new Error(`URL did not return an audio file (${contentType || 'unknown type'}).`);
  }

  const ab = await res.arrayBuffer();
  if (ab.byteLength === 0) throw new Error('Downloaded audio file was empty.');
  if (ab.byteLength > MAX_SAMPLE_BYTES) throw new Error('Audio file exceeds the 25 MB limit.');

  const fallbackExt =
    contentType === 'audio/mpeg'
      ? '.mp3'
      : contentType === 'audio/ogg' || contentType === 'application/ogg'
        ? '.ogg'
        : contentType === 'audio/flac'
          ? '.flac'
          : contentType === 'audio/webm'
            ? '.webm'
            : '.wav';
  const filename = extMime ? pathName : `${pathName.replace(/\.[^.]+$/, '') || 'sample'}${fallbackExt}`;
  const mime = extMime || (contentType.startsWith('audio/') ? contentType : 'audio/wav');

  return { bytes: new Uint8Array(ab), filename, mime };
}
