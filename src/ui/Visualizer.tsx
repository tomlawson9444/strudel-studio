import { useEffect, useRef, useState } from 'react';
import { getAnalyser } from '../strudel/engine';

/** Live audio oscilloscope / frequency spectrum fed from Strudel's master output. */
export function Visualizer({ playing }: { playing: boolean }) {
  const [mode, setMode] = useState<'spectrum' | 'wave'>('spectrum');
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ctx = el.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = 132;
    const h = 34;
    el.width = w * dpr;
    el.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const drawIdle = () => {
      ctx.clearRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(241, 239, 250, 0.25)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(4, h / 2);
      ctx.lineTo(w - 4, h / 2);
      ctx.stroke();
    };

    if (!playing) {
      drawIdle();
      return;
    }

    let raf = 0;
    let bins: Uint8Array<ArrayBuffer> | null = null;

    const tick = () => {
      const an = getAnalyser();
      ctx.clearRect(0, 0, w, h);
      if (!an) {
        drawIdle();
        raf = requestAnimationFrame(tick);
        return;
      }

      if (mode === 'spectrum') {
        if (!bins || bins.length !== an.frequencyBinCount) bins = new Uint8Array(an.frequencyBinCount);
        an.getByteFrequencyData(bins);
        const bars = 24;
        const gap = 2;
        const bw = (w - 8 - gap * (bars - 1)) / bars;
        for (let i = 0; i < bars; i++) {
          // Focus on the musical range (first ~70% of FFT bins).
          const idx = Math.floor((i / bars) * bins.length * 0.7);
          const v = bins[idx] / 255;
          const bh = Math.max(2, v * (h - 6));
          const x = 4 + i * (bw + gap);
          const y = h - 3 - bh;
          ctx.fillStyle = `rgba(167, 198, 255, ${0.35 + v * 0.65})`;
          ctx.beginPath();
          ctx.roundRect(x, y, bw, bh, 1.5);
          ctx.fill();
        }
      } else {
        if (!bins || bins.length !== an.fftSize) bins = new Uint8Array(an.fftSize);
        an.getByteTimeDomainData(bins);
        ctx.strokeStyle = 'rgba(167, 198, 255, 0.9)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let i = 0; i < bins.length; i++) {
          const x = 4 + (i / (bins.length - 1)) * (w - 8);
          const v = (bins[i] - 128) / 128;
          const y = h / 2 + v * (h * 0.44);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, mode]);

  return (
    <button
      type="button"
      className="viz-btn"
      onClick={() => setMode((m) => (m === 'spectrum' ? 'wave' : 'spectrum'))}
      title={mode === 'spectrum' ? 'Live spectrum (click for waveform)' : 'Live waveform (click for spectrum)'}
      aria-label={`Live audio visualizer (${mode})`}
    >
      <canvas ref={canvas} className="viz-canvas" />
    </button>
  );
}
