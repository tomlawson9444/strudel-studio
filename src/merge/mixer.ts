// Deterministic merges: layer mixer and arrangement/crossfade. No AI involved.
import { uid, type Layer, type Section, type Track } from '../../shared/track';
import { isPitched, semitonesBetween, speedFactor, withSpeed, withTranspose } from './music';

export interface MixPick {
  layerId: string;
  from: 'a' | 'b';
  gain: number;
}

export interface MixOptions {
  bpm: number;
  key: string;
  /** Keep each layer's original speed (snapped to half/double time) instead of following the new tempo. */
  keepFeel: boolean;
  /** Transpose pitched layers into `key`. */
  matchKey: boolean;
  name?: string;
}

/** Copy a layer into a new track at a new tempo/key. */
export function adaptLayer(l: Layer, src: Track, opts: Pick<MixOptions, 'bpm' | 'key' | 'keepFeel' | 'matchKey'>, prefix = ''): Layer {
  let code = l.code.trim();
  if (opts.keepFeel) code = withSpeed(code, speedFactor(src.bpm, opts.bpm));
  if (opts.matchKey && isPitched(l)) {
    const semis = semitonesBetween(src.key, opts.key);
    if (semis) code = withTranspose(code, semis);
  }
  return { ...l, id: uid(), name: prefix + l.name, code, solo: false };
}

function newTrack(a: Track, b: Track, mode: string, fields: Partial<Track>): Track {
  const now = Date.now();
  return {
    schemaVersion: 1,
    id: uid(),
    name: `${a.name} × ${b.name}`,
    bpm: a.bpm,
    key: a.key,
    tags: [...new Set([...a.tags, ...b.tags])],
    layers: [],
    chat: [{ role: 'ai', text: `Made with the ${mode} from “${a.name}” and “${b.name}”.`, at: now }],
    parents: [
      { id: a.id, name: a.name, mode },
      { id: b.id, name: b.name, mode },
    ],
    createdAt: now,
    updatedAt: now,
    ...fields,
  };
}

export function mixLayers(a: Track, b: Track, picks: MixPick[], opts: MixOptions): Track {
  const layers = picks.flatMap((p) => {
    const src = p.from === 'a' ? a : b;
    const l = src.layers.find((x) => x.id === p.layerId);
    if (!l) return [];
    return [{ ...adaptLayer(l, src, opts), gain: p.gain, muted: false }];
  });
  return newTrack(a, b, 'layer mixer', { name: opts.name || `${a.name} × ${b.name}`, bpm: opts.bpm, key: opts.key, layers });
}

export interface ArrangeOptions {
  barsA: number;
  barsB: number;
  /** Bars where A fades out while B fades in. 0 = hard cut. */
  crossfadeBars: number;
  bpm: number;
  matchKey: boolean;
  /** Play A again after B (A → B → A). */
  returnToA: boolean;
  name?: string;
}

/** Sequence A then B (optionally back to A), with an optional crossfade section between them. */
export function arrangeTracks(a: Track, b: Track, o: ArrangeOptions): Track {
  const base = { bpm: o.bpm, key: a.key, keepFeel: false, matchKey: o.matchKey };
  const playing = (t: Track) => t.layers.filter((l) => !l.muted);
  const aLayers = playing(a).map((l) => adaptLayer(l, a, base, 'A · '));
  const bLayers = playing(b).map((l) => adaptLayer(l, b, base, 'B · '));
  const layers: Layer[] = [...aLayers, ...bLayers];
  const sections: Section[] = [];
  const ids = (ls: Layer[]) => ls.map((l) => l.id);

  const fade = (from: Layer[], to: Layer[], label: string) => {
    if (o.crossfadeBars <= 0) return;
    const n = o.crossfadeBars;
    // Section time starts at 0, so isaw.slow(n) ramps 1→0 and saw.slow(n) ramps 0→1 across the section.
    const out = from.map((l) => ({ ...l, id: uid(), name: `${l.name} (fade out)`, code: `(${l.code}).postgain(isaw.slow(${n}))` }));
    const inn = to.map((l) => ({ ...l, id: uid(), name: `${l.name} (fade in)`, code: `(${l.code}).postgain(saw.slow(${n}))` }));
    layers.push(...out, ...inn);
    sections.push({ id: uid(), name: label, bars: n, layerIds: [...ids(out), ...ids(inn)] });
  };

  sections.push({ id: uid(), name: `A: ${a.name}`, bars: o.barsA, layerIds: ids(aLayers) });
  fade(aLayers, bLayers, 'Crossfade A → B');
  sections.push({ id: uid(), name: `B: ${b.name}`, bars: o.barsB, layerIds: ids(bLayers) });
  if (o.returnToA) {
    fade(bLayers, aLayers, 'Crossfade B → A');
    sections.push({ id: uid(), name: `A: ${a.name}`, bars: o.barsA, layerIds: ids(aLayers) });
  }
  return newTrack(a, b, 'arrangement', {
    name: o.name || `${a.name} → ${b.name}`,
    bpm: o.bpm,
    key: a.key,
    layers,
    arrangement: sections,
  });
}
