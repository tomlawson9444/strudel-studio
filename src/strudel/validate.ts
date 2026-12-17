// Dry-run a layer's code without playing it: transpile, evaluate, query the
// first few cycles, and check every sound name exists. This is what catches
// Claude's mistakes before the user hears silence or a console error.
import { transpiler, isPattern, soundMap, getSound } from '@strudel/web';
import { initEngine } from './engine';
import type { Layer } from '../../shared/track';

export interface LayerIssue {
  layerId: string;
  layerName: string;
  message: string;
}

const CYCLES = 4;

export async function dryEvaluate(code: string): Promise<unknown> {
  const { output } = transpiler(code, {});
  // Same wrapping Strudel's own evaluate uses.
  return Function(`"use strict";return ((async ()=>{${output}})())`)();
}


/** `bars`: the track's form length, so parts that enter late are not mistaken for silent ones. */
export async function validateLayer(l: Layer, bars = CYCLES): Promise<string[]> {
  const span = Math.max(CYCLES, Math.min(Math.round(bars) || CYCLES, 64));
  const problems: string[] = [];
  const code = l.code.trim();
  if (!code) return problems;
  if (/\bsetc(ps|pm)\s*\(/.test(code)) problems.push('Layer code must not call setcps/setcpm; tempo is set by the track.');

  let pat: any;
  try {
    pat = await dryEvaluate(code);
  } catch (e: any) {
    return [...problems, `Syntax/evaluation error: ${e?.message ?? e}`];
  }
  if (!isPattern(pat)) return [...problems, 'Code did not evaluate to a pattern (it must be a single pattern expression).'];

  let haps: any[];
  try {
    haps = pat.queryArc(0, span).filter((h: any) => h.hasOnset?.() ?? true);
  } catch (e: any) {
    return [...problems, `Error while generating events: ${e?.message ?? e}`];
  }
  if (!haps.length) problems.push(`Layer produces no events in ${span} bars (it would be silent).`);
  else {
    // A bar with no events while its neighbours have some usually means an item in a
    // <...> sequence was not understood (for example an unknown chord symbol).
    const silent: number[] = [];
    for (let c = 0; c < CYCLES; c++) {
      if (!haps.some((h: any) => h.whole && h.whole.begin.valueOf() >= c && h.whole.begin.valueOf() < c + 1)) silent.push(c + 1);
    }
    // Skipped when the layer is deliberately silenced in places (mask/struct).
    if (silent.length && silent.length < CYCLES && /chord\(|voicing/.test(code) && !/\.(mask|struct)\(/.test(code)) {
      problems.push(`Bar ${silent.join(', ')} is silent: a chord symbol was probably not recognised. Use Strudel symbols such as C^7 (major 7th), Cm7, C7.`);
    }
  }

  const missing = new Set<string>();
  for (const h of haps) {
    const v = h.value;
    if (!v || typeof v !== 'object') continue;
    let s: unknown = v.s;
    if (typeof s !== 'string' || !s) continue; // note() without s uses the default triangle synth
    s = s.split(':')[0];
    if (['-', '~', '_'].includes(s as string)) continue;
    if (v.bank) s = `${v.bank}_${s}`;
    if (!getSound(s)) missing.add(s as string);
  }
  if (missing.size) {
    problems.push(`Unknown sound name(s): ${[...missing].slice(0, 8).join(', ')}. Use only sounds that exist in this app's sound list.`);
  }
  return problems;
}

export async function validateLayers(layers: Layer[], bars?: number): Promise<LayerIssue[]> {
  await initEngine();
  const issues: LayerIssue[] = [];
  for (const l of layers) {
    for (const message of await validateLayer(l, bars)) issues.push({ layerId: l.id, layerName: l.name, message });
  }
  return issues;
}

/** All sound names currently loaded, grouped for the AI prompt / UI. */
export async function loadedSounds(): Promise<string[]> {
  await initEngine();
  return Object.keys(soundMap.get() as Record<string, unknown>).sort();
}
