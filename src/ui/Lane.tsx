// A one-bar piano roll for a single layer: pitched notes are placed by pitch,
// drum hits by sound name. Follows the shared playhead.
import { useEffect, useRef } from 'react';
import { eventsIn, subscribeClock } from '../strudel/patterns';

export function LaneStrip({ pat, color, dim, label }: { pat: any; color: string; dim: boolean; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    const ctx = cv.getContext('2d')!;
    let cycleDrawn = -1;
    let evs = eventsIn(pat, 0);
    let w = 0;
    let h = 0;

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      w = cv.clientWidth;
      h = cv.clientHeight;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cycleDrawn = -1;
    };
    const ro = new ResizeObserver(() => {
      resize();
      draw(null);
    });
    ro.observe(cv);
    resize();

    function draw(now: number | null) {
      const cycle = now === null ? 0 : Math.floor(now);
      if (cycle !== cycleDrawn) {
        evs = eventsIn(pat, cycle);
        cycleDrawn = cycle;
      }
      const phase = now === null ? null : now - cycle;
      ctx.clearRect(0, 0, w, h);

      // Beat and sixteenth grid.
      const dark = document.documentElement.dataset.theme === 'dark';
      for (let s = 1; s < 16; s++) {
        ctx.fillStyle =
          s % 4 === 0
            ? dark
              ? 'rgba(236,234,248,0.16)'
              : 'rgba(30,27,51,0.16)'
            : dark
              ? 'rgba(236,234,248,0.06)'
              : 'rgba(30,27,51,0.05)';
        ctx.fillRect(Math.round((s / 16) * w), 0, 1, h);
      }

      // Rows: pitch range for pitched events, one row per sound for unpitched ones.
      const pitched = evs.filter((e) => e.midi !== null);
      const usePitch = pitched.length >= evs.length / 2 && pitched.length > 0;
      let rowOf: (e: (typeof evs)[number]) => number;
      let rows: number;
      if (usePitch) {
        const ms = pitched.map((e) => e.midi as number);
        const lo = Math.min(...ms);
        const hi = Math.max(...ms);
        rows = Math.max(hi - lo + 1, 6);
        const pad = Math.floor((rows - (hi - lo + 1)) / 2);
        rowOf = (e) => rows - 1 - ((e.midi ?? lo) - lo + pad);
      } else {
        const names = [...new Set(evs.map((e) => e.sound))];
        rows = Math.max(names.length, 3);
        const pad = Math.floor((rows - names.length) / 2);
        rowOf = (e) => names.indexOf(e.sound) + pad;
      }
      const padY = 5;
      const rowH = (h - padY * 2) / rows;
      const barH = Math.max(3, Math.min(rowH - 1, 10));

      ctx.fillStyle = color;
      for (const e of evs) {
        const x0 = Math.max(0, e.begin) * w;
        // Unpitched sounds are hits: draw them short so rhythms read clearly.
        const end = usePitch ? e.end : Math.min(e.end, e.begin + 1 / 24);
        const x1 = Math.min(1, end) * w;
        const y = padY + rowOf(e) * rowH + (rowH - barH) / 2;
        const active = phase !== null && phase >= e.begin && phase < e.end;
        ctx.globalAlpha = dim ? 0.2 : active ? 1 : 0.62;
        ctx.fillRect(x0 + 1, y, Math.max(2, x1 - x0 - 2), barH);
      }
      ctx.globalAlpha = 1;

      if (phase !== null) {
        ctx.fillStyle = dark ? '#ECEAF8' : '#1E1B33';
        ctx.fillRect(Math.round(phase * w), 0, 2, h);
      }
    }

    const mo = new MutationObserver(() => draw(null));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const off = subscribeClock(draw);
    return () => {
      off();
      ro.disconnect();
      mo.disconnect();
    };
  }, [pat, color, dim]);

  return <canvas ref={canvas} className="lane-strip" role="img" aria-label={`${label}: notes in the current bar`} />;
}
