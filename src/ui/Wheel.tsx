// The pattern wheel: one ring per layer, each event an arc around the bar,
// with a playhead sweeping round while the track plays. `still` draws one
// static frame (library thumbnails).
import { useEffect, useRef } from 'react';
import { eventsIn, subscribeClock, usePatterns, type Ev } from '../strudel/patterns';
import { audibleLayers } from '../strudel/compile';
import { layerColors } from './roles';
import type { Layer } from '../../shared/track';

/** `loopBars`: the track's length, so the centre shows the bar within the track. */
export function Wheel({ layers, size = 380, still = false, loopBars = null }: { layers: Layer[]; size?: number; still?: boolean; loopBars?: number | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pats = usePatterns(layers);
  const audible = new Set(audibleLayers(layers).map((l) => l.id));
  const colors = layerColors(layers);
  const rings = layers.map((l) => ({ id: l.id, color: colors[l.id], pat: pats[l.id], dim: !audible.has(l.id) }));
  const ringKey = rings.map((r) => `${r.id}${r.dim}${r.color}${!!r.pat}`).join('|');

  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = size * dpr;
    cv.height = size * dpr;
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const c = size / 2;
    const inner = size * (still ? 0.1 : 0.2);
    const outer = size * 0.48;
    const angle = (p: number) => -Math.PI / 2 + p * Math.PI * 2;
    let drawnCycle = -1;
    let cache: Ev[][] = [];

    const draw = (now: number | null) => {
      const dark = document.documentElement.dataset.theme === 'dark';
      const cycle = now === null ? 0 : Math.floor(now);
      if (cycle !== drawnCycle) {
        cache = rings.map((r) => eventsIn(r.pat, cycle));
        drawnCycle = cycle;
      }
      const phase = now === null ? null : now - cycle;
      ctx.clearRect(0, 0, size, size);
      const n = Math.max(rings.length, 1);
      const band = (outer - inner) / n;

      if (!still) {
        // Four beats per bar, as faint spokes.
        ctx.strokeStyle = dark ? 'rgba(236,234,248,0.16)' : 'rgba(30,27,51,0.13)';
        ctx.lineWidth = 1;
        for (let b = 0; b < 4; b++) {
          ctx.beginPath();
          ctx.moveTo(c + Math.cos(angle(b / 4)) * inner * 0.82, c + Math.sin(angle(b / 4)) * inner * 0.82);
          ctx.lineTo(c + Math.cos(angle(b / 4)) * (outer + 4), c + Math.sin(angle(b / 4)) * (outer + 4));
          ctx.stroke();
        }
      }

      rings.forEach((r, i) => {
        const radius = inner + band * (i + 0.5);
        const w = Math.max(2, band * 0.66);
        ctx.lineCap = 'butt';
        ctx.strokeStyle = dark ? 'rgba(236,234,248,0.1)' : 'rgba(30,27,51,0.06)';
        ctx.lineWidth = w;
        ctx.beginPath();
        ctx.arc(c, c, radius, 0, Math.PI * 2);
        ctx.stroke();
        for (const ev of cache[i] ?? []) {
          const b = Math.max(0, ev.begin);
          const e = Math.min(1, ev.end);
          const active = phase !== null && phase >= b && phase < e;
          ctx.globalAlpha = r.dim ? 0.16 : active ? 1 : 0.78;
          ctx.strokeStyle = r.color;
          ctx.lineWidth = active ? w + 4 : w;
          const gap = Math.min(0.006, (e - b) * 0.15);
          ctx.beginPath();
          ctx.arc(c, c, radius, angle(b + gap), angle(Math.max(b + gap * 2, e - gap)));
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      });

      if (still) return;
      if (phase !== null) {
        ctx.strokeStyle = dark ? '#ECEAF8' : '#1E1B33';
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(c + Math.cos(angle(phase)) * inner * 0.75, c + Math.sin(angle(phase)) * inner * 0.75);
        ctx.lineTo(c + Math.cos(angle(phase)) * (outer + 8), c + Math.sin(angle(phase)) * (outer + 8));
        ctx.stroke();
      }
      ctx.fillStyle = dark ? '#ECEAF8' : '#1E1B33';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.font = `750 ${Math.round(size * 0.085)}px 'Recursive Variable', sans-serif`;
      ctx.fillText(String((loopBars ? cycle % loopBars : cycle) + 1), c, c + size * 0.02);
      ctx.font = `500 ${Math.round(size * 0.035)}px 'Recursive Variable', sans-serif`;
      ctx.fillStyle = dark ? '#ABA5C8' : '#5A5572';
      ctx.fillText(now === null ? 'bar' : `bar, beat ${Math.floor((phase ?? 0) * 4) + 1}`, c, c + size * 0.07);
    };

    const mo = new MutationObserver(() => draw(null));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    if (still) {
      draw(null);
      return () => mo.disconnect();
    }
    const off = subscribeClock(draw);
    return () => {
      off();
      mo.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ringKey, size, still, pats, loopBars]);

  return (
    <canvas
      ref={canvas}
      className={still ? 'wheel still' : 'wheel'}
      style={{ width: size, height: size }}
      role="img"
      aria-label={`Pattern wheel with ${layers.length} rings, one per layer, showing where each layer's notes fall in the bar`}
    />
  );
}
