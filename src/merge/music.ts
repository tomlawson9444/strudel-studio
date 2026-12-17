// Small music helpers used by the deterministic merges. Pure, unit-tested.
import type { Layer, Role } from '../../shared/track';

const PITCH: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** "F# minor" → 6, "Bb major" → 10, "none"/unknown → null. */
export function keyRoot(key: string | undefined): number | null {
  const m = key?.trim().match(/^([a-g])\s*(#|b|♯|♭|sharp|flat)?/i);
  if (!m) return null;
  let pc = PITCH[m[1].toLowerCase()];
  const acc = m[2]?.toLowerCase();
  if (acc === '#' || acc === '♯' || acc === 'sharp') pc += 1;
  if (acc === 'b' || acc === '♭' || acc === 'flat') pc -= 1;
  return (pc + 12) % 12;
}

/** Smallest transposition (−6…+5 semitones) that moves `from` onto `to`. */
export function semitonesBetween(from: string, to: string): number | null {
  const a = keyRoot(from);
  const b = keyRoot(to);
  if (a === null || b === null) return null;
  let d = (b - a + 12) % 12;
  if (d > 5) d -= 12;
  return d;
}

const UNPITCHED: Role[] = ['drums', 'fx'];
export const isPitched = (l: Pick<Layer, 'role'>) => !UNPITCHED.includes(l.role);

/**
 * Speed factor that keeps a layer's original feel at a new tempo while staying
 * locked to the bar: the ratio is snapped to half/normal/double time.
 */
export function speedFactor(fromBpm: number, toBpm: number): number {
  const ratio = fromBpm / toBpm;
  const snapped = 2 ** Math.round(Math.log2(ratio));
  return Math.min(4, Math.max(0.25, snapped));
}

export function withSpeed(code: string, factor: number): string {
  if (factor === 1) return code;
  return factor > 1 ? `(${code}).fast(${factor})` : `(${code}).slow(${1 / factor})`;
}

export function withTranspose(code: string, semis: number): string {
  return semis ? `(${code}).transpose(${semis})` : code;
}
