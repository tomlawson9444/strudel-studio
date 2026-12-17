// Apply a chat-edit patch from Claude to a track. Pure.
import { layerFromAi, type AiPatch, type Track, type TrackChanges } from '../shared/track';

export function applyPatch(t: Track, p: AiPatch): Track {
  let layers = [...t.layers];
  for (const c of p.changes) {
    if (c.op === 'remove') layers = layers.filter((l) => l.id !== c.layerId);
    else if (c.op === 'update') {
      layers = layers.map((l) =>
        l.id === c.layerId ? { ...l, name: c.name || l.name, role: c.role || l.role, code: c.code.trim() || l.code } : l,
      );
    } else if (c.op === 'add' && c.code.trim()) {
      layers.push(layerFromAi({ name: c.name, role: c.role, code: c.code }));
    }
  }
  const addedLayers = p.changes.some((c) => c.op === 'add');
  return {
    ...t,
    bpm: p.bpm || t.bpm,
    key: p.key || t.key,
    ...(p.formBars > 0 ? { formBars: Math.round(p.formBars) } : {}),
    layers,
    // Imported raw code becomes layered once Claude has rewritten it as layers.
    rawCode: t.rawCode && addedLayers ? undefined : t.rawCode,
  };
}

/** Compare two versions of a track: which layers were added, changed or removed. Pure. */
export function describeChanges(before: Track, after: Track): TrackChanges {
  const old = new Map(before.layers.map((l) => [l.id, l]));
  const now = new Set(after.layers.map((l) => l.id));
  const out: TrackChanges = { added: [], changed: [], removed: [] };
  for (const l of after.layers) {
    const o = old.get(l.id);
    if (!o) out.added.push({ id: l.id, name: l.name });
    else if (o.code !== l.code || o.name !== l.name || o.role !== l.role) out.changed.push({ id: l.id, name: l.name });
  }
  for (const l of before.layers) if (!now.has(l.id)) out.removed.push(l.name);
  if (before.bpm !== after.bpm) out.bpm = [before.bpm, after.bpm];
  if (before.key !== after.key) out.key = [before.key, after.key];
  if (before.formBars && after.formBars && before.formBars !== after.formBars) out.bars = [before.formBars, after.formBars];
  return out;
}
