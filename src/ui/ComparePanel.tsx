import { useEffect } from 'react';
import { AiProgress } from './AiProgress';
import { Wheel } from './Wheel';
import { useNowPlaying } from './usePlaying';
import { compile } from '../strudel/compile';
import { play, stop } from '../strudel/engine';
import { wakeClock } from '../strudel/patterns';
import type { Progress } from '../api';
import type { Track } from '../../shared/track';

export interface CompareSlot {
  id: 'claude-code' | 'antigravity';
  title: string;
  subtitle: string;
  busy: boolean;
  startedAt: number;
  log: Progress[];
  track: Track | null;
  error: string | null;
}

/** Side-by-side A/B audition panel comparing Claude Code vs Antigravity on the same prompt. */
export function ComparePanel({
  prompt,
  slots,
  onStopOne,
  onStopAll,
  onKeep,
  onKeepBoth,
  onMixBoth,
  onClose,
}: {
  prompt: string;
  slots: [CompareSlot, CompareSlot];
  onStopOne: (id: CompareSlot['id']) => void;
  onStopAll: () => void;
  onKeep: (t: Track) => void;
  onKeepBoth: (a: Track, b: Track) => void;
  onMixBoth: (a: Track, b: Track) => void;
  onClose: () => void;
}) {
  const nowPlaying = useNowPlaying();
  const anyBusy = slots.some((s) => s.busy);
  const bothReady = !!(slots[0].track && slots[1].track);

  useEffect(() => {
    return () => {
      // Stop any compare preview when leaving.
      void stop();
    };
  }, []);

  return (
    <section className="compare-panel" aria-label="Compare AI agents">
      <div className="compare-head">
        <div>
          <h2>A/B Agent Compare</h2>
          <p className="hint">“{prompt}”</p>
        </div>
        <div className="compare-head-actions">
          {anyBusy ? (
            <button type="button" onClick={onStopAll}>
              Stop both
            </button>
          ) : (
            <button type="button" onClick={onClose}>
              Dismiss
            </button>
          )}
        </div>
      </div>

      <div className="compare-grid">
        {slots.map((s) => {
          const playId = `compare:${s.id}`;
          const playing = nowPlaying?.id === playId;
          return (
            <div key={s.id} className={`compare-card ${playing ? 'playing' : ''}`}>
              <div className="compare-card-head">
                <div>
                  <h3>{s.title}</h3>
                  <span className="hint">{s.subtitle}</span>
                </div>
                {s.track && (
                  <button
                    type="button"
                    className={`primary ${playing ? 'on' : ''}`}
                    onClick={async () => {
                      if (playing) await stop();
                      else {
                        await play(compile(s.track!), { id: playId, label: `${s.title}: ${s.track!.name}` });
                        wakeClock();
                      }
                    }}
                  >
                    {playing ? 'Stop' : 'Audition'}
                  </button>
                )}
              </div>

              {s.busy && <AiProgress log={s.log} startedAt={s.startedAt} onStop={() => onStopOne(s.id)} compact />}
              {s.error && <p className="alert">{s.error}</p>}
              {s.track && (
                <div className="compare-result">
                  <div className="compare-meta">
                    <Wheel layers={s.track.layers} size={96} still={!playing} />
                    <div>
                      <strong>{s.track.name}</strong>
                      <p className="card-meta">
                        {s.track.bpm} bpm{s.track.key !== 'none' ? ` · ${s.track.key}` : ''} · {s.track.layers.length} layers
                      </p>
                      {s.track.chat.find((c) => c.role === 'ai')?.text && (
                        <p className="compare-notes">{s.track.chat.find((c) => c.role === 'ai')!.text}</p>
                      )}
                    </div>
                  </div>
                  <ul className="compare-layers">
                    {s.track.layers.map((l) => (
                      <li key={l.id}>
                        <span>{l.name}</span>
                        <span className="hint">{l.role}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="compare-actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        void stop();
                        onKeep(s.track!);
                      }}
                    >
                      Open in Studio
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {bothReady && (
        <div className="compare-foot">
          <button
            type="button"
            onClick={() => {
              void stop();
              onKeepBoth(slots[0].track!, slots[1].track!);
            }}
          >
            Save both to Library
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              void stop();
              onMixBoth(slots[0].track!, slots[1].track!);
            }}
          >
            Mix both in Layer Mixer
          </button>
        </div>
      )}
    </section>
  );
}
