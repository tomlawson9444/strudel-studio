// Local track library, version history and reusable layer snippets in IndexedDB.
import Dexie, { type Table } from 'dexie';
import type { LayerSnippet, Track } from '../../shared/track';

export interface Version {
  id?: number;
  trackId: string;
  at: number;
  label: string;
  agent?: string;
  track: Track;
}

class StudioDb extends Dexie {
  tracks!: Table<Track, string>;
  versions!: Table<Version, number>;
  snippets!: Table<LayerSnippet, string>;
  constructor() {
    super('strudel-studio');
    this.version(1).stores({ tracks: 'id, name, updatedAt', versions: '++id, trackId, at' });
    this.version(2).stores({
      tracks: 'id, name, updatedAt',
      versions: '++id, trackId, at',
      snippets: 'id, savedAt, role',
    });
  }
}

const db = new StudioDb();
const MAX_VERSIONS = 50;

export const TrackStore = {
  list: () => db.tracks.orderBy('updatedAt').reverse().toArray(),
  get: (id: string) => db.tracks.get(id),
  async save(t: Track) {
    await db.tracks.put({ ...t, updatedAt: Date.now() });
  },
  async remove(id: string) {
    await db.transaction('rw', db.tracks, db.versions, async () => {
      await db.tracks.delete(id);
      await db.versions.where('trackId').equals(id).delete();
    });
  },
  /** Snapshot before a change, so it can be undone or restored from History. */
  async snapshot(t: Track, label: string, agent?: string) {
    await db.versions.add({
      trackId: t.id,
      at: Date.now(),
      label,
      ...(agent ? { agent } : {}),
      track: structuredClone(t),
    });
    const ids = await db.versions.where('trackId').equals(t.id).primaryKeys();
    if (ids.length > MAX_VERSIONS) await db.versions.bulkDelete(ids.slice(0, ids.length - MAX_VERSIONS));
  },
  versions: (trackId: string) => db.versions.where('trackId').equals(trackId).reverse().sortBy('at'),
  async popVersion(trackId: string): Promise<Version | undefined> {
    const all = await db.versions.where('trackId').equals(trackId).sortBy('at');
    const last = all.at(-1);
    if (last?.id) await db.versions.delete(last.id);
    return last;
  },
};

export const SnippetStore = {
  list: () => db.snippets.orderBy('savedAt').reverse().toArray(),
  async save(s: LayerSnippet) {
    await db.snippets.put(s);
  },
  async remove(id: string) {
    await db.snippets.delete(id);
  },
};
