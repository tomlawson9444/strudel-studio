import type { Layer, Role } from '../../shared/track';
import { shade } from '../strudel/patterns';

/** One colour per musical role, shared by the wheel, lanes and library. */
export const ROLE_COLOR: Record<Role, string> = {
  drums: '#C8423B',
  bass: '#2F5FB3',
  chords: '#1F8A7E',
  lead: '#C97F12',
  pad: '#8A6FC4',
  fx: '#5E6E84',
  other: '#4F8A57',
  raw: '#55506E',
};

/** Colour per layer: its role colour, lightened/darkened when several layers share a role. */
export function layerColors(layers: Pick<Layer, 'id' | 'role'>[]): Record<string, string> {
  const seen: Partial<Record<Role, number>> = {};
  const out: Record<string, string> = {};
  for (const l of layers) {
    const i = seen[l.role] ?? 0;
    seen[l.role] = i + 1;
    out[l.id] = shade(ROLE_COLOR[l.role], i);
  }
  return out;
}
