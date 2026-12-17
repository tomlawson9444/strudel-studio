// Client store and API helpers for custom sounds, remote Strudel packs, and web sound search.
import { useSyncExternalStore } from 'react';
import {
  FEATURED_PACKS,
  type CustomSound,
  type CustomSoundKind,
  type FeaturedPack,
  type SamplePack,
  type WebSoundCandidate,
} from '../shared/samples';
import { registerCustomSamples } from './strudel/engine';

interface SampleState {
  sounds: CustomSound[];
  packs: SamplePack[];
  featuredPacks: FeaturedPack[];
  loaded: boolean;
}

let state: SampleState = {
  sounds: [],
  packs: [],
  featuredPacks: FEATURED_PACKS,
  loaded: false,
};

const subs = new Set<() => void>();
const set = (patch: Partial<SampleState>) => {
  state = { ...state, ...patch };
  subs.forEach((f) => f());
};

export const useCustomSamples = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => state,
  );

export const getCustomSamples = () => state;

async function jsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `Server error ${res.status}`);
  return data as T;
}

/** Fetch the sample catalog from the local server and register all sounds/packs with Strudel. */
export async function refreshSamples(): Promise<SampleState> {
  try {
    const res = await fetch('/api/samples');
    if (!res.ok) return state;
    const data = (await res.json()) as { sounds: CustomSound[]; packs: SamplePack[]; featuredPacks?: FeaturedPack[] };
    set({
      sounds: data.sounds ?? [],
      packs: data.packs ?? [],
      featuredPacks: data.featuredPacks ?? FEATURED_PACKS,
      loaded: true,
    });
    await registerCustomSamples(state.sounds, state.packs);
  } catch {
    // Offline or server down; leave current state intact.
  }
  return state;
}

export async function uploadCustomSound(opts: {
  files: File[];
  name: string;
  kind: CustomSoundKind;
  bars?: number;
  bpm?: number;
  key?: string;
  description?: string;
  allowAi?: boolean;
}): Promise<CustomSound> {
  const form = new FormData();
  for (const f of opts.files) form.append('files', f);
  form.set('name', opts.name);
  form.set('kind', opts.kind);
  if (opts.bars) form.set('bars', String(opts.bars));
  if (opts.bpm) form.set('bpm', String(opts.bpm));
  if (opts.key) form.set('key', opts.key);
  if (opts.description) form.set('description', opts.description);
  form.set('allowAi', String(opts.allowAi ?? true));
  const { sound } = await jsonOrThrow<{ sound: CustomSound }>(await fetch('/api/samples/upload', { method: 'POST', body: form }));
  await refreshSamples();
  return sound;
}

export async function importWebSound(opts: {
  url: string;
  name?: string;
  kind?: CustomSoundKind;
  bars?: number;
  bpm?: number;
  key?: string;
  description?: string;
  allowAi?: boolean;
  provider?: 'strudel-pack' | 'wikimedia' | 'archive' | 'url';
  title?: string;
  author?: string;
  license?: string;
}): Promise<CustomSound> {
  const { sound } = await jsonOrThrow<{ sound: CustomSound }>(
    await fetch('/api/samples/import-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(opts),
    }),
  );
  await refreshSamples();
  return sound;
}

export async function updateCustomSound(
  id: string,
  patch: Partial<Pick<CustomSound, 'name' | 'kind' | 'bars' | 'bpm' | 'key' | 'description' | 'allowAi'>>,
): Promise<CustomSound> {
  const { sound } = await jsonOrThrow<{ sound: CustomSound }>(
    await fetch(`/api/samples/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  );
  await refreshSamples();
  return sound;
}

export async function deleteCustomSound(id: string): Promise<void> {
  await jsonOrThrow(await fetch(`/api/samples/${encodeURIComponent(id)}`, { method: 'DELETE' }));
  await refreshSamples();
}

export async function addRemotePack(opts: { source: string; name?: string; description?: string; allowAi?: boolean }): Promise<SamplePack> {
  const { pack } = await jsonOrThrow<{ pack: SamplePack }>(
    await fetch('/api/samples/packs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(opts),
    }),
  );
  await refreshSamples();
  return pack;
}

export async function toggleRemotePackAi(id: string, allowAi: boolean): Promise<void> {
  await jsonOrThrow(
    await fetch(`/api/samples/packs/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ allowAi }),
    }),
  );
  await refreshSamples();
}

export async function deleteRemotePack(id: string): Promise<void> {
  await jsonOrThrow(await fetch(`/api/samples/packs/${encodeURIComponent(id)}`, { method: 'DELETE' }));
  await refreshSamples();
}

export async function searchWebAudio(query: string): Promise<WebSoundCandidate[]> {
  const data = await jsonOrThrow<{ results: WebSoundCandidate[] }>(
    await fetch(`/api/samples/web-search?q=${encodeURIComponent(query)}`),
  );
  return data.results ?? [];
}
