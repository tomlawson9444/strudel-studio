// How long is a track before it repeats? Pure: works on Strudel patterns in the browser or Node.

export const MAX_LOOP_BARS = 128;

// Continuous signals (sine, saw…) are sampled at each note; the same point in the next loop
// can differ in the last decimal places, so compare numbers rounded.
const round = (_: string, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v);

/** One string per bar describing that bar's events (by onset), for `bars` bars. */
function barSignatures(pat: any, bars: number): string[] {
  const out: string[][] = Array.from({ length: bars }, () => []);
  for (const h of pat.queryArc(0, bars)) {
    if (h.hasOnset && !h.hasOnset()) continue;
    const begin = h.whole.begin.valueOf();
    const bar = Math.floor(begin + 1e-9);
    if (bar < 0 || bar >= bars) continue;
    out[bar].push(`${(begin - bar).toFixed(5)}:${(h.whole.end.valueOf() - bar).toFixed(5)}:${JSON.stringify(h.value, round)}`);
  }
  return out.map((b) => b.sort().join('|'));
}

/**
 * The smallest number of bars after which every pattern repeats exactly, or null if
 * they don't within `max` bars (for example when a part uses randomness).
 * Each bar is compared with the bar `n` later, over twice the longest length tried.
 * Patterns that failed to evaluate (null) are ignored.
 */
export function detectLoopBars(patterns: unknown[], max = MAX_LOOP_BARS): number | null {
  const pats = patterns.filter(Boolean);
  if (!pats.length) return null;
  const horizon = max * 2;
  let sigs: string[][];
  try {
    sigs = pats.map((p) => barSignatures(p, horizon));
  } catch {
    return null;
  }
  for (let n = 1; n <= max; n++) {
    const periodic = sigs.every((s) => {
      for (let c = 0; c + n < horizon; c++) if (s[c] !== s[c + n]) return false;
      return true;
    });
    if (periodic) return n;
  }
  return null;
}

/** Seconds for a number of 4/4 bars at a tempo. */
export const barsToSeconds = (bars: number, bpm: number) => (bars * 4 * 60) / bpm;

/** "1:05" */
export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The track's length in bars: its arrangement if it has one; otherwise the longer of the
 * form Claude declared and the loop actually detected (so a too-short declaration can't hide
 * material); null when neither is known.
 */
export function trackBars(t: { arrangement?: { bars: number }[]; formBars?: number }, detected: number | null): number | null {
  const arranged = (t.arrangement ?? []).reduce((n, s) => n + Math.max(0, s.bars), 0);
  if (arranged) return arranged;
  if (detected && t.formBars) return Math.max(detected, t.formBars);
  return detected ?? t.formBars ?? null;
}
