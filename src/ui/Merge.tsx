import { useEffect, useMemo, useRef, useState } from 'react';
import { AiProgress } from './AiProgress';
import { aiMerge } from '../ai';
import { mixLayers, arrangeTracks, type MixPick } from '../merge/mixer';
import { semitonesBetween } from '../merge/music';
import { play, stop, getNowPlaying } from '../strudel/engine';
import { compile } from '../strudel/compile';
import type { Track } from '../../shared/track';
import type { Progress } from '../api';
import { ROLE_COLOR } from './roles';
import { Wheel } from './Wheel';
import { useNowPlaying } from './usePlaying';
import { wakeClock } from '../strudel/patterns';

type Mode = 'blend' | 'mixer' | 'arrange' | 'style';

export interface MergeInitial {
  aId: string;
  bId: string;
  mode?: Mode;
}

const MODES: { id: Mode; name: string; what: string }[] = [
  { id: 'blend', name: 'AI blend', what: 'The AI writes one new track from the best of both, in one tempo and key.' },
  { id: 'mixer', name: 'Layer mixer', what: 'Pick layers from each track and set their levels. No AI.' },
  { id: 'arrange', name: 'Sequence', what: 'Play A, then B, with an optional crossfade. No AI.' },
  { id: 'style', name: 'Style transfer', what: "Keep A's notes and rhythms, played with B's sounds and feel." },
];

export function Merge({
  tracks,
  create,
  loadDemos,
  initial,
}: {
  tracks: Track[];
  create: (t: Track) => void;
  loadDemos: () => void;
  initial?: MergeInitial | null;
}) {
  const playable = tracks.filter((t) => t.layers.length && !t.rawCode);
  const [aId, setA] = useState(initial?.aId || playable[0]?.id || '');
  const [bId, setB] = useState(initial?.bId || playable[1]?.id || '');
  const [mode, setMode] = useState<Mode>(initial?.mode ?? 'blend');
  useEffect(() => {
    if (initial) {
      setA(initial.aId);
      setB(initial.bId);
      if (initial.mode) setMode(initial.mode);
    }
  }, [initial]);
  const a = playable.find((t) => t.id === aId);
  const b = playable.find((t) => t.id === bId);

  if (playable.length < 2) {
    return (
      <div className="merge">
        <h2 className="page-title">Merge two tracks</h2>
        <div className="empty-block">
          <p>Merging needs two tracks with layers in your Library. Compose another, ask the AI to split imported code into layers, or load the demo tracks.</p>
          <button onClick={loadDemos}>Load demo tracks</button>
        </div>
      </div>
    );
  }

  return (
    <div className="merge">
      <h2 className="page-title">Merge two tracks</h2>
      <div className="merge-pick">
        <TrackPicker label="Track A" value={aId} onChange={setA} tracks={playable} />
        <TrackPicker label="Track B" value={bId} onChange={setB} tracks={playable} />
      </div>
      <fieldset className="modes">
        <legend>How to merge</legend>
        {MODES.map((m) => (
          <label key={m.id} className={`mode ${mode === m.id ? 'on' : ''}`}>
            <input type="radio" name="mode" checked={mode === m.id} onChange={() => setMode(m.id)} />
            <span className="mode-name">{m.name}</span>
            <span className="mode-what">{m.what}</span>
          </label>
        ))}
      </fieldset>
      {a && b && a.id === b.id && <p className="hint">Pick two different tracks, or keep the same one to remix it with itself.</p>}
      {a && b && (mode === 'blend' || mode === 'style' ? <AiPanel mode={mode} a={a} b={b} create={create} /> : mode === 'mixer' ? <MixerPanel a={a} b={b} create={create} /> : <ArrangePanel a={a} b={b} create={create} />)}
    </div>
  );
}

function TrackPicker({ label, value, onChange, tracks }: { label: string; value: string; onChange: (id: string) => void; tracks: Track[] }) {
  const t = tracks.find((x) => x.id === value);
  const playId = `merge-pick:${label}`;
  const nowPlaying = useNowPlaying();
  const playing = nowPlaying?.id === playId;

  const start = async (track: Track) => {
    await play(compile(track), { id: playId, label: track.name });
    wakeClock();
  };

  // If this slot is playing and the user picks another track, audition the new one immediately.
  useEffect(() => {
    if (playing && t) void start(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t?.id]);

  useEffect(() => {
    return () => {
      if (getNowPlaying()?.id === playId) void stop();
    };
  }, [playId]);

  return (
    <div className={`picker ${playing ? 'playing' : ''}`}>
      {t && (
        <button
          type="button"
          className={`picker-art ${playing ? 'on' : ''}`}
          aria-label={playing ? `Stop preview of ${label} (${t.name})` : `Preview ${label} (${t.name})`}
          title={playing ? `Stop ${t.name}` : `Click to preview ${t.name}`}
          onClick={() => (playing ? void stop() : void start(t))}
        >
          <Wheel layers={t.layers} size={72} still />
          <span className="picker-play" aria-hidden="true">
            <span className={playing ? 'icon-stop small' : 'icon-play small'} />
          </span>
        </button>
      )}
      <label>
        <span className="picker-label">{label}</span>
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {tracks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        {t && (
          <span className="card-meta">
            {t.bpm} bpm{t.key !== 'none' ? `, ${t.key}` : ''}, {t.layers.length} layers
          </span>
        )}
      </label>
    </div>
  );
}

function Preview({ track }: { track: Track }) {
  const nowPlaying = useNowPlaying();
  const on = nowPlaying?.id === 'merge-preview';
  const code = compile(track);
  const start = async () => {
    await play(code, { id: 'merge-preview', label: 'merge preview' });
    wakeClock();
  };
  // Follow changes to the merge settings while previewing.
  useEffect(() => {
    if (on) void start();
  }, [code]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    return () => {
      if (getPreviewing()) void stop();
    };
  }, []);
  return <button onClick={() => (on ? void stop() : void start())}>{on ? 'Stop preview' : 'Preview'}</button>;
}
const getPreviewing = () => getNowPlaying()?.id === 'merge-preview';

function AiPanel({ mode, a, b, create }: { mode: 'blend' | 'style'; a: Track; b: Track; create: (t: Track) => void }) {
  const [guidance, setGuidance] = useState('');
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<Progress[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const aborter = useRef<AbortController | null>(null);
  const go = async () => {
    const ac = new AbortController();
    aborter.current = ac;
    setBusy(true);
    setErr(null);
    setStartedAt(Date.now());
    setLog([{ type: 'status', text: 'Merging…' }]);
    try {
      const { track } = await aiMerge(mode, a, b, guidance, (p) => setLog((l) => [...l.slice(-30), p]), ac.signal);
      create(track);
    } catch (e) {
      if (!ac.signal.aborted) setErr((e as Error).message);
    } finally {
      setBusy(false);
      setLog([]);
    }
  };
  return (
    <div className="panel">
      <label className="block">
        {mode === 'blend' ? 'Anything to steer the blend? (optional)' : 'Anything to steer the style transfer? (optional)'}
        <textarea
          rows={2}
          value={guidance}
          onChange={(e) => setGuidance(e.target.value)}
          placeholder={mode === 'blend' ? "Keep A's drums, B's chords; land around 124 bpm" : 'Lean into the reverb and swing'}
        />
      </label>
      <button className="primary" onClick={go} disabled={busy}>
        {busy ? 'Merging…' : mode === 'blend' ? 'Blend with AI' : 'Transfer the style'}
      </button>
      {busy && (
        <AiProgress
          log={log}
          startedAt={startedAt}
          title={mode === 'blend' ? `Blending “${a.name}” and “${b.name}”` : `Playing “${a.name}” in the style of “${b.name}”`}
          onStop={() => aborter.current?.abort()}
        />
      )}
      {err && <p className="alert">{err}</p>}
    </div>
  );
}

function MixerPanel({ a, b, create }: { a: Track; b: Track; create: (t: Track) => void }) {
  const initial = (): Record<string, MixPick & { on: boolean }> => {
    const m: Record<string, MixPick & { on: boolean }> = {};
    a.layers.forEach((l) => (m[`a:${l.id}`] = { layerId: l.id, from: 'a', gain: l.gain, on: !l.muted }));
    b.layers.forEach((l) => (m[`b:${l.id}`] = { layerId: l.id, from: 'b', gain: l.gain, on: false }));
    return m;
  };
  const [picks, setPicks] = useState(initial);
  const [tempoFrom, setTempoFrom] = useState<'a' | 'b'>('a');
  const [keepFeel, setKeepFeel] = useState(false);
  const [matchKey, setMatchKey] = useState(true);
  useEffect(() => {
    setPicks(initial());
  }, [a.id, b.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const target = tempoFrom === 'a' ? a : b;
  const result = useMemo(
    () =>
      mixLayers(
        a,
        b,
        Object.values(picks).filter((p) => p.on),
        { bpm: target.bpm, key: target.key, keepFeel, matchKey },
      ),
    [a, b, picks, target, keepFeel, matchKey],
  );
  const semis = semitonesBetween(tempoFrom === 'a' ? b.key : a.key, target.key);

  const col = (t: Track, side: 'a' | 'b') => (
    <div className="mix-col">
      <h3>{t.name}</h3>
      {t.layers.map((l) => {
        const k = `${side}:${l.id}`;
        const p = picks[k];
        if (!p) return null;
        return (
          <div key={k} className={`mix-row ${p.on ? 'on' : ''}`} style={{ ['--role' as any]: ROLE_COLOR[l.role] }}>
            <label>
              <input type="checkbox" checked={p.on} onChange={() => setPicks({ ...picks, [k]: { ...p, on: !p.on } })} />
              {l.name}
            </label>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={p.gain}
              disabled={!p.on}
              onChange={(e) => setPicks({ ...picks, [k]: { ...p, gain: Number(e.target.value) } })}
              aria-label={`${l.name} level`}
            />
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="panel">
      <div className="mix-top">
        <div className="mix-cols">
          {col(a, 'a')}
          {col(b, 'b')}
        </div>
        <figure className="mix-result">
          <Wheel layers={result.layers} size={200} />
          <figcaption>{result.layers.length ? `Result: ${result.layers.length} layers` : 'Tick layers to build the result'}</figcaption>
        </figure>
      </div>
      <div className="mix-opts">
        <label>
          Tempo and key from
          <select value={tempoFrom} onChange={(e) => setTempoFrom(e.target.value as 'a' | 'b')}>
            <option value="a">
              A ({a.bpm} bpm, {a.key})
            </option>
            <option value="b">
              B ({b.bpm} bpm, {b.key})
            </option>
          </select>
        </label>
        <label>
          <input type="checkbox" checked={matchKey} onChange={(e) => setMatchKey(e.target.checked)} />
          Transpose pitched layers into one key{semis ? ` (${semis > 0 ? '+' : ''}${semis} semitones)` : ''}
        </label>
        <label>
          <input type="checkbox" checked={keepFeel} onChange={(e) => setKeepFeel(e.target.checked)} />
          Keep each layer's original speed (as half or double time)
        </label>
      </div>
      <div className="row">
        <Preview track={result} />
        <button className="primary" disabled={!result.layers.length} onClick={() => create(result)}>
          Save as new track
        </button>
      </div>
    </div>
  );
}

function ArrangePanel({ a, b, create }: { a: Track; b: Track; create: (t: Track) => void }) {
  const [barsA, setBarsA] = useState(8);
  const [barsB, setBarsB] = useState(8);
  const [xf, setXf] = useState(4);
  const [returnToA, setReturn] = useState(false);
  const [bpm, setBpm] = useState(a.bpm);
  const [matchKey, setMatchKey] = useState(true);
  useEffect(() => {
    setBpm(a.bpm);
  }, [a.id, a.bpm]);
  const result = useMemo(
    () => arrangeTracks(a, b, { barsA, barsB, crossfadeBars: xf, bpm, matchKey, returnToA }),
    [a, b, barsA, barsB, xf, bpm, matchKey, returnToA],
  );
  const total = (result.arrangement ?? []).reduce((n, s) => n + s.bars, 0);
  const num = (v: number, set: (n: number) => void, min = 0) => (
    <input type="number" min={min} max={128} value={v} onChange={(e) => set(Math.max(min, Number(e.target.value) || 0))} />
  );

  return (
    <div className="panel">
      <div className="timeline" aria-label="Arrangement timeline">
        {(result.arrangement ?? []).map((s) => (
          <div key={s.id} className={`seg ${s.name.startsWith('Crossfade') ? 'fade' : s.name.startsWith('A') ? 'a' : 'b'}`} style={{ flexGrow: s.bars }}>
            <span>{s.name}</span>
            <span className="bars">{s.bars} bars</span>
          </div>
        ))}
      </div>
      <div className="mix-opts">
        <label>A plays for {num(barsA, setBarsA, 1)} bars</label>
        <label>Crossfade over {num(xf, setXf)} bars</label>
        <label>B plays for {num(barsB, setBarsB, 1)} bars</label>
        <label>
          Tempo {num(bpm, setBpm, 40)} bpm
        </label>
        <label>
          <input type="checkbox" checked={returnToA} onChange={(e) => setReturn(e.target.checked)} /> Return to A at the end
        </label>
        <label>
          <input type="checkbox" checked={matchKey} onChange={(e) => setMatchKey(e.target.checked)} /> Transpose B into A's key
        </label>
      </div>
      <p className="hint">
        {total} bars in total, about {Math.round((total * 4 * 60) / bpm)} seconds. The sequence loops when it reaches the end.
      </p>
      <div className="row">
        <Preview track={result} />
        <button className="primary" onClick={() => create(result)}>
          Save as new track
        </button>
      </div>
    </div>
  );
}
