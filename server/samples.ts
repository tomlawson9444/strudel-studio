// Local custom sample vault (`samples/` directory + `samples/catalog.json`) and
// remote Strudel sample pack registry. Also formats the `<custom_sounds>` block
// passed to AI agents so they can weave user & web-discovered sounds into tracks.
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { CustomSound, CustomSoundKind, CustomSoundSource, SamplePack } from '../shared/samples';

export const SAMPLES_DIR = resolve(process.env.STUDIO_SAMPLES_DIR || join(process.cwd(), 'samples'));
const CATALOG_PATH = () => join(SAMPLES_DIR, 'catalog.json');
export const MAX_SAMPLE_BYTES = 25 * 1024 * 1024;

export const AUDIO_MIME: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.webm': 'audio/webm',
  '.aac': 'audio/aac',
};

const AUDIO_EXTS = new Set(Object.keys(AUDIO_MIME));

export interface SampleCatalog {
  sounds: CustomSound[];
  packs: SamplePack[];
}

function ensureDir() {
  mkdirSync(SAMPLES_DIR, { recursive: true });
}

const uid = () => Math.random().toString(36).slice(2, 10);

/** Turn any human string or filename into a valid lowercase Strudel sound identifier. */
export function sanitizeSoundName(raw: string): string {
  const base = raw
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  if (!base) return 'custom_sound';
  return /^[0-9]/.test(base) ? `s_${base}` : base;
}

/** Ensure a sound name doesn't collide with an existing entry in `sounds`. */
export function uniqueSoundName(desired: string, sounds: CustomSound[], excludeId?: string): string {
  const base = sanitizeSoundName(desired);
  const taken = new Set(sounds.filter((s) => s.id !== excludeId).map((s) => s.name));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 999; i++) {
    const next = `${base}_${i}`;
    if (!taken.has(next)) return next;
  }
  return `${base}_${uid().slice(0, 4)}`;
}

/** Convert `github:owner/repo` or direct URL into candidate `strudel.json` manifest URLs. */
export function packManifestUrls(source: string): string[] {
  const trimmed = source.trim();
  const gh = trimmed.match(/^github:([^/\s]+)\/([^/\s#]+)(?:\/(.+))?$/i);
  if (gh) {
    const [, owner, repo, sub] = gh;
    const suffix = sub ? `${sub.replace(/^\/+|\/+$/g, '')}/strudel.json` : 'strudel.json';
    return [
      `https://raw.githubusercontent.com/${owner}/${repo}/main/${suffix}`,
      `https://raw.githubusercontent.com/${owner}/${repo}/master/${suffix}`,
    ];
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return [trimmed.endsWith('.json') ? trimmed : `${trimmed.replace(/\/+$/, '')}/strudel.json`];
  }
  return [];
}

/** Extract real sound names from a Strudel `strudel.json` manifest object. */
export function extractPackSoundNames(manifest: unknown): string[] {
  if (!manifest || typeof manifest !== 'object') return [];
  return Object.keys(manifest as Record<string, unknown>)
    .filter((k) => !k.startsWith('_') && k.trim().length > 0)
    .sort();
}

/** Read the catalog from disk, syncing any audio files dropped manually into `samples/`. */
export function loadCatalog(): SampleCatalog {
  ensureDir();
  let catalog: SampleCatalog = { sounds: [], packs: [] };
  if (existsSync(CATALOG_PATH())) {
    try {
      const parsed = JSON.parse(readFileSync(CATALOG_PATH(), 'utf8'));
      if (Array.isArray(parsed.sounds)) catalog.sounds = parsed.sounds;
      if (Array.isArray(parsed.packs)) catalog.packs = parsed.packs;
    } catch {
      // Fall back to empty catalog if corrupted.
    }
  }

  let dirty = false;
  // Prune missing files so broken references never linger.
  const kept: CustomSound[] = [];
  const knownFiles = new Set<string>();
  for (const s of catalog.sounds) {
    const validFiles = (s.files ?? []).filter((f) => existsSync(join(SAMPLES_DIR, f)));
    if (!validFiles.length) {
      dirty = true;
      continue;
    }
    if (validFiles.length !== s.files.length) dirty = true;
    validFiles.forEach((f) => knownFiles.add(f));
    kept.push({ ...s, files: validFiles });
  }
  catalog.sounds = kept;

  // Auto-discover any audio files dropped manually into `samples/`.
  for (const entry of readdirSync(SAMPLES_DIR)) {
    const ext = extname(entry).toLowerCase();
    if (!AUDIO_EXTS.has(ext) || knownFiles.has(entry)) continue;
    const name = uniqueSoundName(entry, catalog.sounds);
    catalog.sounds.unshift({
      id: uid(),
      name,
      kind: 'oneshot',
      description: `Local audio file (${entry})`,
      tags: ['local'],
      files: [entry],
      allowAi: true,
      source: { kind: 'disk', title: entry },
      addedAt: Date.now(),
    });
    knownFiles.add(entry);
    dirty = true;
  }

  if (dirty) saveCatalog(catalog);
  return catalog;
}

export function saveCatalog(catalog: SampleCatalog) {
  ensureDir();
  writeFileSync(CATALOG_PATH(), JSON.stringify(catalog, null, 2));
}

export function resolveSampleFile(filename: string): { path: string; mime: string } | null {
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) return null;
  const ext = extname(filename).toLowerCase();
  const mime = AUDIO_MIME[ext];
  if (!mime) return null;
  const full = resolve(SAMPLES_DIR, filename);
  if (!full.startsWith(SAMPLES_DIR) || !existsSync(full)) return null;
  return { path: full, mime };
}

/** Persist one or more uploaded/downloaded audio buffers as a single CustomSound entry. */
export function addSoundFiles(opts: {
  name: string;
  kind: CustomSoundKind;
  bars?: number;
  bpm?: number;
  key?: string;
  description?: string;
  tags?: string[];
  allowAi?: boolean;
  source: CustomSoundSource;
  files: { filename: string; bytes: Uint8Array }[];
}): CustomSound {
  if (!opts.files.length) throw new Error('No audio files provided.');
  const catalog = loadCatalog();
  const id = uid();
  const name = uniqueSoundName(opts.name, catalog.sounds);
  const storedFiles: string[] = [];

  for (let i = 0; i < opts.files.length; i++) {
    const f = opts.files[i];
    if (f.bytes.byteLength === 0) throw new Error(`File "${f.filename}" is empty.`);
    if (f.bytes.byteLength > MAX_SAMPLE_BYTES) throw new Error(`File "${f.filename}" is larger than 25 MB.`);
    const ext = extname(f.filename).toLowerCase();
    const safeExt = AUDIO_EXTS.has(ext) ? ext : '.wav';
    const stored = `${name}-${id}${opts.files.length > 1 ? `-${i}` : ''}${safeExt}`;
    writeFileSync(join(SAMPLES_DIR, stored), f.bytes);
    storedFiles.push(stored);
  }

  const entry: CustomSound = {
    id,
    name,
    kind: opts.kind,
    ...(opts.bars && opts.bars > 0 ? { bars: opts.bars } : {}),
    ...(opts.bpm && opts.bpm >= 30 && opts.bpm <= 260 ? { bpm: Math.round(opts.bpm) } : {}),
    ...(opts.key?.trim() ? { key: opts.key.trim() } : {}),
    description: opts.description?.trim() || `${opts.kind} sample`,
    tags: (opts.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
    files: storedFiles,
    allowAi: opts.allowAi ?? true,
    source: opts.source,
    addedAt: Date.now(),
  };

  catalog.sounds.unshift(entry);
  saveCatalog(catalog);
  return entry;
}

export function updateSound(
  id: string,
  patch: Partial<Pick<CustomSound, 'name' | 'kind' | 'bars' | 'bpm' | 'key' | 'description' | 'tags' | 'allowAi'>>,
): CustomSound | null {
  const catalog = loadCatalog();
  const idx = catalog.sounds.findIndex((s) => s.id === id);
  if (idx === -1) return null;
  const cur = catalog.sounds[idx];
  const next: CustomSound = {
    ...cur,
    ...(patch.name !== undefined ? { name: uniqueSoundName(patch.name, catalog.sounds, id) } : {}),
    ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
    ...(patch.bars !== undefined ? { bars: patch.bars > 0 ? patch.bars : undefined } : {}),
    ...(patch.bpm !== undefined ? { bpm: patch.bpm > 0 ? Math.round(patch.bpm) : undefined } : {}),
    ...(patch.key !== undefined ? { key: patch.key.trim() || undefined } : {}),
    ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
    ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
    ...(patch.allowAi !== undefined ? { allowAi: patch.allowAi } : {}),
  };
  catalog.sounds[idx] = next;
  saveCatalog(catalog);
  return next;
}

export function deleteSound(id: string): boolean {
  const catalog = loadCatalog();
  const idx = catalog.sounds.findIndex((s) => s.id === id);
  if (idx === -1) return false;
  const [removed] = catalog.sounds.splice(idx, 1);
  for (const f of removed.files) {
    try {
      const p = join(SAMPLES_DIR, f);
      if (existsSync(p)) unlinkSync(p);
    } catch {
      // Ignore already-deleted file.
    }
  }
  saveCatalog(catalog);
  return true;
}

/** Add a remote Strudel sample pack (`github:owner/repo` or `https://.../strudel.json`). */
export async function addSamplePack(opts: { source: string; name?: string; description?: string; allowAi?: boolean }): Promise<SamplePack> {
  const urls = packManifestUrls(opts.source);
  if (!urls.length) throw new Error('Enter a GitHub pack like "github:eddyflux/crate" or an https://…/strudel.json URL.');

  const catalog = loadCatalog();
  const existing = catalog.packs.find((p) => p.source.toLowerCase() === opts.source.trim().toLowerCase());
  if (existing) return existing;

  let manifest: unknown = null;
  let lastErr = 'Could not fetch strudel.json';
  for (const u of urls) {
    try {
      const res = await fetch(u, { headers: { 'user-agent': 'StrudelStudio/1.0' }, signal: AbortSignal.timeout(12_000) });
      if (!res.ok) {
        lastErr = `HTTP ${res.status} from ${u}`;
        continue;
      }
      manifest = await res.json();
      break;
    } catch (e) {
      lastErr = (e as Error).message;
    }
  }
  if (!manifest) throw new Error(`Could not load sample pack manifest (${lastErr}).`);

  const soundNames = extractPackSoundNames(manifest);
  if (!soundNames.length) throw new Error('That strudel.json manifest did not contain any sound entries.');

  const pack: SamplePack = {
    id: uid(),
    name: opts.name?.trim() || opts.source.replace(/^github:/i, ''),
    source: opts.source.trim(),
    description: opts.description?.trim() || undefined,
    soundNames,
    allowAi: opts.allowAi ?? true,
    addedAt: Date.now(),
  };
  catalog.packs.unshift(pack);
  saveCatalog(catalog);
  return pack;
}

export function updateSamplePack(id: string, patch: { allowAi?: boolean }): SamplePack | null {
  const catalog = loadCatalog();
  const pack = catalog.packs.find((p) => p.id === id);
  if (!pack) return null;
  if (patch.allowAi !== undefined) pack.allowAi = patch.allowAi;
  saveCatalog(catalog);
  return pack;
}

export function deleteSamplePack(id: string): boolean {
  const catalog = loadCatalog();
  const idx = catalog.packs.findIndex((p) => p.id === id);
  if (idx === -1) return false;
  catalog.packs.splice(idx, 1);
  saveCatalog(catalog);
  return true;
}

/**
 * Format enabled custom sounds and remote sample packs into a compact `<custom_sounds>`
 * prompt block for AI composers. Returns empty string when nothing is enabled.
 */
export function formatCustomSoundsForAi(catalog: SampleCatalog): string {
  const sounds = catalog.sounds.filter((s) => s.allowAi);
  const packs = catalog.packs.filter((p) => p.allowAi && p.soundNames.length > 0);
  if (!sounds.length && !packs.length) return '';

  const lines: string[] = [
    '<custom_sounds>',
    'The user has custom sounds loaded in Strudel. Use them when they genuinely fit the musical request (or when the user mentions them by name); otherwise stick to built-in sounds. They are ALREADY registered—never call samples(...) in layer code.',
  ];

  for (const s of sounds.slice(0, 40)) {
    const meta = [
      s.kind,
      s.bars ? `${s.bars} bars` : '',
      s.bpm ? `${s.bpm} bpm` : '',
      s.key ? s.key : '',
      s.files.length > 1 ? `${s.files.length} variations (:0..:${s.files.length - 1})` : '',
    ]
      .filter(Boolean)
      .join(', ');
    const usage =
      s.kind === 'loop'
        ? `use s("${s.name}").loopAt(${s.bars || 2}) or .slice(8, "...")`
        : s.kind === 'melodic'
          ? `use note("...").s("${s.name}")`
          : `use s("${s.name}")`;
    lines.push(`- ${s.name} (${meta}): ${s.description} — ${usage}`);
  }

  for (const p of packs.slice(0, 12)) {
    const samplePreview = p.soundNames.slice(0, 24).join(' ');
    const more = p.soundNames.length > 24 ? ` (+${p.soundNames.length - 24} more)` : '';
    lines.push(`- Pack "${p.name}"${p.description ? ` (${p.description})` : ''}: ${samplePreview}${more}`);
  }

  lines.push('</custom_sounds>');
  return lines.join('\n');
}
