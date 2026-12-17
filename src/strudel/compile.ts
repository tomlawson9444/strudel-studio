// Track (layers) → one block of Strudel code. Pure: no Strudel import, so it's unit-testable.
import type { Layer, Track } from '../../shared/track';

/** One Strudel cycle = one 4/4 bar. */
export const bpmToCps = (bpm: number) => +(bpm / 60 / 4).toFixed(6);

const fmt = (n: number) => +n.toFixed(3);

/** Layers that should sound, honouring mute and solo. */
export function audibleLayers(layers: Layer[]): Layer[] {
  const anySolo = layers.some((l) => l.solo && !l.muted);
  return layers.filter((l) => !l.muted && (!anySolo || l.solo) && l.code.trim());
}

/** A single layer as an expression, with its live FX macros and mixer gain applied. */
export function layerExpr(l: Layer, master = 1): string {
  const code = l.code.trim().replace(/;+\s*$/, '');
  const chains: string[] = [];
  if (l.fx?.lpf !== undefined) chains.push(`.lpf(${Math.round(l.fx.lpf)})`);
  if (l.fx?.room !== undefined) chains.push(`.room(${fmt(l.fx.room)})`);
  if (l.fx?.pan !== undefined) chains.push(`.pan(${fmt(l.fx.pan)})`);
  const g = fmt(l.gain * master);
  if (g !== 1) chains.push(`.postgain(${g})`);
  return chains.length ? `(${code})${chains.join('')}` : code;
}

function stackOf(layers: Layer[], indent = '  ', master = 1): string {
  if (!layers.length) return 'silence';
  if (layers.length === 1) return layerExpr(layers[0], master);
  const body = layers
    .map((l) => `${indent}// ${l.name} (${l.role})\n${indent}${layerExpr(l, master).replace(/\n/g, `\n${indent}`)}`)
    .join(',\n');
  return `stack(\n${body}\n${indent.slice(2)})`;
}

/** The pattern part only (no setcps). Used for playback, validation and merging. */
export function compilePattern(t: Pick<Track, 'layers' | 'arrangement' | 'rawCode' | 'master'>): string {
  if (t.rawCode?.trim()) return t.rawCode.trim();
  const audible = audibleLayers(t.layers);
  const m = t.master ?? 1;
  if (t.arrangement?.length) {
    const sections = t.arrangement
      .filter((s) => s.bars > 0)
      .map((s) => {
        const ls = audible.filter((l) => s.layerIds.includes(l.id));
        return `  // ${s.name}\n  [${s.bars}, ${stackOf(ls, '    ', m)}]`;
      });
    if (sections.length) return `arrange(\n${sections.join(',\n')}\n)`;
  }
  return stackOf(audible, '  ', m);
}

/** Full, standalone code: paste it into strudel.cc and it plays at the right tempo. */
export function compile(t: Track): string {
  if (t.rawCode?.trim()) {
    const raw = t.rawCode.trim();
    return /setcps|setcpm/.test(raw) ? raw : `setcps(${bpmToCps(t.bpm)});\n\n${raw}`;
  }
  return `setcps(${bpmToCps(t.bpm)}); // ${t.bpm} bpm\n\n${compilePattern(t)}`;
}

/** Compile a single layer in the context of its track (honouring tempo, arrangement, FX and master level). */
export function compileLayer(t: Track, layer: Layer): string {
  const soloTrack: Track = {
    ...t,
    rawCode: undefined,
    layers: [{ ...layer, muted: false, solo: false }],
  };
  return compile(soloTrack);
}

/** Total length in cycles (bars) of the arrangement, or a default loop length. */
export function trackLengthBars(t: Track, fallback = 8): number {
  const total = (t.arrangement ?? []).reduce((n, s) => n + Math.max(0, s.bars), 0);
  return total || t.formBars || fallback;
}
