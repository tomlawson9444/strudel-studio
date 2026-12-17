// Shared, read-only views of layer patterns for drawing (wheel, lanes, thumbnails),
// and one animation clock so every canvas follows the same playhead.
import { useEffect, useState } from 'react';
import { noteToMidi } from '@strudel/web';
import { dryEvaluate } from './validate';
import { initEngine, currentCycle } from './engine';
import type { Layer } from '../../shared/track';

export interface Ev {
  begin: number; // 0..1 within the cycle
  end: number;
  /** MIDI number for pitched events, otherwise null. */
  midi: number | null;
  /** Sample/synth name, used as the row for unpitched events. */
  sound: string;
}

export type PatternMap = Record<string, any>;

/** Evaluate each layer's code (debounced) and keep the pattern objects for drawing. */
export function usePatterns(layers: Layer[]): PatternMap {
  const [pats, setPats] = useState<PatternMap>({});
  const key = layers.map((l) => `${l.id}\u0001${l.code}`).join('\u0002');
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      await initEngine();
      const out: PatternMap = {};
      for (const l of layers) {
        try {
          out[l.id] = await dryEvaluate(l.code);
        } catch {
          out[l.id] = null;
        }
      }
      if (!cancelled) setPats(out);
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return pats;
}

function toMidi(v: any): number | null {
  const n = v?.note ?? (typeof v?.freq === 'number' ? 69 + 12 * Math.log2(v.freq / 440) : undefined);
  if (typeof n === 'number') return n;
  if (typeof n === 'string') {
    try {
      return noteToMidi(n);
    } catch {
      return null;
    }
  }
  return null;
}

/** Events of one pattern in one cycle, normalised to 0..1. Never throws. */
export function eventsIn(pat: any, cycle: number): Ev[] {
  if (!pat?.queryArc) return [];
  try {
    return pat
      .queryArc(cycle, cycle + 1)
      .filter((h: any) => h.whole && (h.hasOnset?.() ?? true))
      .map((h: any) => {
        const v = h.value ?? {};
        return {
          begin: h.whole.begin.valueOf() - cycle,
          end: h.whole.end.valueOf() - cycle,
          midi: toMidi(v),
          sound: typeof v.s === 'string' ? v.s.split(':')[0] : typeof v === 'string' ? v : '',
        };
      });
  } catch {
    return [];
  }
}

// ---- one shared animation clock ----
type Tick = (now: number | null) => void;
const subs = new Set<Tick>();
let raf = 0;
let idleFrames = 0;
function loop() {
  const now = currentCycle();
  subs.forEach((fn) => fn(now));
  // Keep running while playing; when stopped, draw a few frames then sleep.
  idleFrames = now === null ? idleFrames + 1 : 0;
  raf = subs.size && idleFrames < 3 ? requestAnimationFrame(loop) : 0;
}
/** Call fn every frame while playing (and a couple of times when stopped). */
export function subscribeClock(fn: Tick): () => void {
  subs.add(fn);
  wakeClock();
  return () => {
    subs.delete(fn);
  };
}
/** Restart the clock after play starts or something changed while stopped. */
export function wakeClock() {
  idleFrames = 0;
  if (!raf) raf = requestAnimationFrame(loop);
}

/** Stable but distinct colours for several layers sharing a role. */
export function shade(hex: string, index: number): string {
  if (!index) return hex;
  const n = parseInt(hex.slice(1), 16);
  const f = [0, 0.28, -0.22, 0.45, -0.38][index % 5];
  const ch = (s: number) => {
    const c = (n >> s) & 255;
    const v = f > 0 ? c + (255 - c) * f : c * (1 + f);
    return Math.round(Math.max(0, Math.min(255, v)));
  };
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`;
}
