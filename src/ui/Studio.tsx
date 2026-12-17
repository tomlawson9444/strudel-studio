import { useEffect, useRef, useState, type ReactNode } from 'react';
import { describeChanges } from '../patch';
import { detectLoopBars, trackBars, barsToSeconds, formatTime, MAX_LOOP_BARS } from '../strudel/length';
import { AiProgress } from './AiProgress';
import { ComparePanel, type CompareSlot } from './ComparePanel';
import { Arranger } from './Arranger';
import { SoundBrowser, applySoundToCode, type BrowserTab } from './SoundBrowser';
import { SnippetsMenu } from './SnippetsMenu';
import { Visualizer } from './Visualizer';
import { discoverWebSounds, generateTrack, editTrack, improvePrompt, tweakLayer, validateAndRepair, type GenerateRequest } from '../ai';
import { useCustomSamples } from '../samples';
import type { CustomSound } from '../../shared/samples';
import { play, stop, renderWav, renderWavBlob, onEvalError } from '../strudel/engine';
import { compile, compileLayer, bpmToCps, trackLengthBars, audibleLayers } from '../strudel/compile';
import { validateLayers, type LayerIssue } from '../strudel/validate';
import { subscribeClock, usePatterns, wakeClock } from '../strudel/patterns';
import { isPitched, semitonesBetween, withTranspose } from '../merge/music';
import { codeFile, download, projectJson, shareLink, slug } from '../export/exports';
import { buildZip } from '../export/zip';
import { SnippetStore, type Version } from '../store/db';
import { ROLES, uid, type AiPromptImprove, type Layer, type LayerFx, type LayerSnippet, type Track, type TrackChanges } from '../../shared/track';
import { layerColors } from './roles';
import { Wheel } from './Wheel';
import { LaneStrip } from './Lane';
import { CodeBox, highlight } from './CodeBox';
import { useNowPlaying } from './usePlaying';
import { activeAgentName, activeModel, useConnection } from '../connection';
import type { Progress } from '../api';

const EXAMPLES = [
  'Dusty lofi beat at 82 bpm with a jazzy Rhodes and soft vinyl hiss',
  'Rolling minimal techno at 128 bpm with an acid bassline that opens up over 8 bars',
  'Bright UK garage shuffle with chopped, pitched stabs',
  'Slow ambient piece in D minor with evolving pads and sparse bells',
];

const EDIT_IDEAS = ['Make the drums busier', 'Darker, more filtered bass', 'Add a breakdown every 8 bars', 'Swap the drums to an 808', 'Add a simple lead melody'];
const LAYER_TWEAK_IDEAS = ['Make it busier', 'Simpler & sparser', 'Add syncopation', 'Warmer & darker', 'Write a variation'];

export interface StudioProps {
  track: Track | null;
  /** Replace the track. `snapshot` stores the previous state so Undo / History can restore it. */
  update: (t: Track, snapshot?: string, agent?: string) => void;
  create: (t: Track) => void;
  saveMany: (list: Track[], openMerge?: boolean) => void;
  fork: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  versions: Version[];
  restoreVersion: (v: Version) => void;
  loadDemos: () => void;
  aiReady: boolean | null;
}

export function Studio(props: StudioProps) {
  const { track, update, create } = props;
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<Progress[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<LayerIssue[]>([]);
  /** The request being worked on, shown in the conversation straight away. */
  const [pending, setPending] = useState<string | null>(null);
  /** Layers the last AI change touched: marked for a few seconds. */
  const [flash, setFlash] = useState<{ ids: string[]; at: number } | null>(null);

  const progress = (p: Progress) => setLog((l) => [...l.slice(-60), p]);
  const [startedAt, setStartedAt] = useState(0);
  const aborter = useRef<AbortController | null>(null);
  const stopAi = () => aborter.current?.abort();

  async function runAi(label: string, fn: (signal: AbortSignal) => Promise<void>) {
    const ac = new AbortController();
    aborter.current = ac;
    setBusy(label);
    setError(null);
    setStartedAt(Date.now());
    setLog([{ type: 'status', text: label }]);
    try {
      await fn(ac.signal);
    } catch (e) {
      if (!ac.signal.aborted) setError((e as Error).message);
    } finally {
      aborter.current = null;
      setBusy(null);
      setPending(null);
      setLog([]);
    }
  }

  const compose = (req: GenerateRequest, huntWebSounds = false) =>
    runAi(huntWebSounds ? 'Finding web sounds & composing…' : 'Composing…', async (signal) => {
      if (huntWebSounds) {
        const found = await discoverWebSounds(req, progress, signal);
        if (found.added.length > 0) {
          progress({ type: 'status', text: `Loaded ${found.added.length} web sound(s): ${found.added.map((s) => s.name).join(', ')}` });
        }
      }
      const { track: t, repaired, remaining } = await generateTrack(req, progress, signal);
      if (repaired.length || remaining.length) {
        const last = t.chat[t.chat.length - 1];
        last.changes = { added: [], changed: [], removed: [], ...(repaired.length ? { fixed: repaired } : {}), ...(remaining.length ? { problems: remaining.length } : {}) };
      }
      create(t);
      setIssues(remaining);
    });

  const ask = (instruction: string, label?: string) => {
    if (!track) return;
    setPending(label ?? instruction);
    return runAi('Working on your change…', async (signal) => {
      const { track: t, remaining, changes, agent } = await editTrack(track, instruction, progress, signal, label);
      update({ ...t, updatedAt: Date.now() }, `Chat: ${(label ?? instruction).slice(0, 44)}`, agent);
      setIssues(remaining);
      const ids = [...changes.added, ...changes.changed].map((c) => c.id);
      if (ids.length) {
        setFlash({ ids, at: Date.now() });
        setTimeout(() => showLane(ids[0]), 120);
      }
    });
  };

  const askLayer = (layer: Layer, instruction: string) => {
    if (!track) return;
    setPending(`[${layer.name}] ${instruction}`);
    return runAi(`Tweaking ${layer.name}…`, async (signal) => {
      const { track: t, remaining, changes, agent } = await tweakLayer(track, layer, instruction, progress, signal);
      update({ ...t, updatedAt: Date.now() }, `Layer ${layer.name}: ${instruction.slice(0, 36)}`, agent);
      setIssues(remaining);
      const ids = [...changes.added, ...changes.changed].map((c) => c.id);
      if (ids.length) setFlash({ ids, at: Date.now() });
    });
  };

  const fixWithAi = () =>
    track &&
    runAi('Fixing the marked layers…', async (signal) => {
      const { track: t, repaired, remaining } = await validateAndRepair(track, progress, signal);
      const changes = { ...describeChanges(track, t), ...(remaining.length ? { problems: remaining.length } : {}) };
      const text = repaired.length
        ? `I fixed ${repaired.join(', ')} so ${repaired.length === 1 ? 'it plays' : 'they play'}, keeping the same musical idea.`
        : 'I couldn\u2019t find a fix for the marked layers. Try describing what you want instead.';
      update({ ...t, chat: [...t.chat, { role: 'ai', text, at: Date.now(), changes }] }, 'AI repair');
      setIssues(remaining);
      const ids = changes.changed.map((c) => c.id);
      if (ids.length) setFlash({ ids, at: Date.now() });
    });

  /** Ask the active AI agent to develop the track to a longer form. */
  const extend = (from: number | null, to: number) =>
    ask(
      `Make this track longer: extend its form from ${from ?? 'its current'} bars to ${to} bars (set formBars to ${to}). Keep its identity, instruments and best ideas, and use the new bars to develop it like a real piece: new sections such as a variation of the theme, a breakdown or bridge, and a bigger final section, with parts entering, dropping out and changing. Rewrite each layer so it repeats exactly every ${to} bars. Do not simply loop the existing material.`,
      `Make it ${to} bars long (about ${formatTime(barsToSeconds(to, track!.bpm))})`,
    );

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 6000);
    return () => clearTimeout(t);
  }, [flash]);

  // Re-check layers after manual edits (quietly, no AI).
  const layerKey = track?.layers.map((l) => l.code).join('\u0000');
  useEffect(() => {
    if (!track || busy) return;
    const t = setTimeout(async () => setIssues(await validateLayers(track.layers, track.formBars)), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layerKey, busy]);

  if (!track) {
    return (
      <ComposeView
        onCompose={compose}
        onCreate={create}
        onSaveMany={props.saveMany}
        busy={busy}
        log={log}
        error={error}
        loadDemos={props.loadDemos}
        aiReady={props.aiReady}
        startedAt={startedAt}
        onStop={stopAi}
      />
    );
  }

  return (
    <div className="studio">
      <section className="studio-main" aria-label="Track">
        <TrackView
          {...props}
          track={track}
          issues={issues}
          fixWithAi={fixWithAi}
          busy={!!busy}
          flash={flash?.ids ?? []}
          onExtend={extend}
          onTweakLayer={askLayer}
        />
      </section>
      <aside className="studio-side">
        <Chat track={track} onAsk={ask} busy={busy} pending={pending} log={log} error={error} aiReady={props.aiReady} startedAt={startedAt} onStop={stopAi} />
      </aside>
    </div>
  );
}

function ComposeView({
  onCompose,
  onCreate,
  onSaveMany,
  busy,
  log,
  error,
  loadDemos,
  aiReady,
  startedAt,
  onStop,
}: {
  onCompose: (r: GenerateRequest, huntWebSounds?: boolean) => void;
  onCreate: (t: Track) => void;
  onSaveMany: (list: Track[], openMerge?: boolean) => void;
  busy: string | null;
  log: Progress[];
  error: string | null;
  loadDemos: () => void;
  aiReady: boolean | null;
  startedAt: number;
  onStop: () => void;
}) {
  const connection = useConnection();
  const custom = useCustomSamples();
  const agentName = activeAgentName(connection);
  const bothAgentsReady = !!(connection.health?.claudeCode.loggedIn && connection.health?.antigravity.loggedIn);
  const [prompt, setPrompt] = useState('');
  const [open, setOpen] = useState(false);
  const [genre, setGenre] = useState('');
  const [bpm, setBpm] = useState('');
  const [key, setKey] = useState('');
  const [mood, setMood] = useState('');
  const [complexity, setComplexity] = useState<'simple' | 'medium' | 'rich'>('medium');
  const [huntWeb, setHuntWeb] = useState(false);
  const [samplesDrawer, setSamplesDrawer] = useState<BrowserTab | null>(null);
  const aiCustomCount = custom.sounds.filter((s) => s.allowAi).length + custom.packs.filter((p) => p.allowAi).length;

  // Prompt improvement review state.
  const [improving, setImproving] = useState(false);
  const [improveErr, setImproveErr] = useState<string | null>(null);
  const [proposal, setProposal] = useState<{ original: string; draft: string; meta: AiPromptImprove } | null>(null);
  const improveAborter = useRef<AbortController | null>(null);

  // A/B agent comparison state.
  const [comparePrompt, setComparePrompt] = useState<string | null>(null);
  const [compareSlots, setCompareSlots] = useState<[CompareSlot, CompareSlot] | null>(null);
  const compareAborters = useRef<Partial<Record<CompareSlot['id'], AbortController>>>({});
  const compareBusy = !!compareSlots?.some((s) => s.busy);

  const buildReq = (text: string, overrides?: { genre?: string; bpm?: string; key?: string }): GenerateRequest => {
    const g = overrides?.genre ?? genre;
    const b = overrides?.bpm ?? bpm;
    const k = overrides?.key ?? key;
    return {
      prompt: text.trim(),
      ...(g && { genre: g }),
      ...(b && { bpm: Number(b) }),
      ...(k && { key: k }),
      ...(mood && { mood }),
      complexity,
    };
  };

  const go = (text: string, overrides?: { genre?: string; bpm?: string; key?: string }) => {
    if (!text.trim() || busy || compareBusy || improving) return;
    setProposal(null);
    setImproveErr(null);
    setCompareSlots(null);
    setComparePrompt(null);
    onCompose(buildReq(text, overrides), huntWeb);
  };

  const runImprove = async () => {
    if (!prompt.trim() || busy || compareBusy || improving) return;
    const ac = new AbortController();
    improveAborter.current = ac;
    setImproving(true);
    setImproveErr(null);
    setProposal(null);
    try {
      const res = await improvePrompt(
        {
          prompt: prompt.trim(),
          mode: 'compose',
          ...(genre && { genre }),
          ...(bpm && { bpm: Number(bpm) }),
          ...(key && { key }),
          ...(mood && { mood }),
          complexity,
        },
        undefined,
        ac.signal,
      );
      if (!ac.signal.aborted) {
        setProposal({ original: prompt.trim(), draft: res.improved.trim(), meta: res });
      }
    } catch (e) {
      if (!ac.signal.aborted) setImproveErr((e as Error).message);
    } finally {
      improveAborter.current = null;
      setImproving(false);
    }
  };

  const acceptProposal = (andCompose: boolean) => {
    if (!proposal) return;
    const nextPrompt = proposal.draft.trim();
    if (!nextPrompt) return;
    const nextGenre = !genre && proposal.meta.suggestedGenre ? proposal.meta.suggestedGenre : genre;
    const nextBpm = !bpm && proposal.meta.suggestedBpm >= 40 && proposal.meta.suggestedBpm <= 220 ? String(Math.round(proposal.meta.suggestedBpm)) : bpm;
    const nextKey = !key && proposal.meta.suggestedKey ? proposal.meta.suggestedKey : key;
    setPrompt(nextPrompt);
    if (nextGenre !== genre) setGenre(nextGenre);
    if (nextBpm !== bpm) setBpm(nextBpm);
    if (nextKey !== key) setKey(nextKey);
    setProposal(null);
    if (andCompose) go(nextPrompt, { genre: nextGenre, bpm: nextBpm, key: nextKey });
  };

  const composeBoth = (text: string) => {
    if (!text.trim() || busy || compareBusy) return;
    const req = buildReq(text);
    const agyModelId = activeModel(connection) ?? connection.health?.antigravity.model;
    const agyLabel = connection.health?.antigravity.models.find((m) => m.id === agyModelId)?.label ?? agyModelId ?? 'default';
    const now = Date.now();
    const initial: [CompareSlot, CompareSlot] = [
      { id: 'claude-code', title: 'Claude Code', subtitle: connection.health?.claudeCode.model || 'opus', busy: true, startedAt: now, log: [{ type: 'status', text: 'Composing…' }], track: null, error: null },
      { id: 'antigravity', title: 'Antigravity', subtitle: agyLabel, busy: true, startedAt: now, log: [{ type: 'status', text: 'Composing…' }], track: null, error: null },
    ];
    setComparePrompt(req.prompt);
    setCompareSlots(initial);

    const patchSlot = (id: CompareSlot['id'], fn: (s: CompareSlot) => CompareSlot) =>
      setCompareSlots((cur) => (cur ? (cur.map((s) => (s.id === id ? fn(s) : s)) as [CompareSlot, CompareSlot]) : cur));

    (['claude-code', 'antigravity'] as const).forEach((id) => {
      const ac = new AbortController();
      compareAborters.current[id] = ac;
      const opts =
        id === 'antigravity'
          ? { provider: 'antigravity' as const, model: agyModelId, agentLabel: `Antigravity · ${agyLabel}` }
          : { provider: 'claude-code' as const, agentLabel: 'Claude Code' };
      generateTrack(req, (p) => patchSlot(id, (s) => ({ ...s, log: [...s.log.slice(-40), p] })), ac.signal, opts)
        .then(({ track }) => patchSlot(id, (s) => ({ ...s, busy: false, track })))
        .catch((e) => {
          if (ac.signal.aborted) patchSlot(id, (s) => ({ ...s, busy: false, error: 'Stopped.' }));
          else patchSlot(id, (s) => ({ ...s, busy: false, error: (e as Error).message }));
        });
    });
  };

  const stopCompareOne = (id: CompareSlot['id']) => compareAborters.current[id]?.abort();
  const stopCompareAll = () => {
    stopCompareOne('claude-code');
    stopCompareOne('antigravity');
  };

  return (
    <div className="compose">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          go(prompt);
        }}
      >
        <label htmlFor="prompt" className="compose-title">
          Describe a track
        </label>
        <p className="compose-sub">{agentName} writes it as Strudel code: separate layers you can play, change, download and merge.</p>
        <div className="compose-box">
          <textarea
            id="prompt"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go(prompt);
            }}
            placeholder="Rolling minimal techno, 128 bpm, hypnotic acid bassline that opens up over 8 bars"
            rows={3}
          />
          {open && (
            <div className="knobs">
              <label>
                Genre <input value={genre} onChange={(e) => setGenre(e.target.value)} placeholder="house" />
              </label>
              <label>
                BPM <input type="number" min={40} max={220} value={bpm} onChange={(e) => setBpm(e.target.value)} placeholder="auto" />
              </label>
              <label>
                Key <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="A minor" />
              </label>
              <label>
                Mood <input value={mood} onChange={(e) => setMood(e.target.value)} placeholder="warm, late night" />
              </label>
              <label>
                Size
                <select value={complexity} onChange={(e) => setComplexity(e.target.value as any)}>
                  <option value="simple">Minimal (2–3 layers)</option>
                  <option value="medium">Balanced (3–5 layers)</option>
                  <option value="rich">Full (5–7 layers)</option>
                </select>
              </label>
            </div>
          )}
          <div className="compose-dock">
            <div className="compose-tools">
              <button
                type="button"
                className={`tool-pill ${open || genre || bpm || key || mood || complexity !== 'medium' ? 'on' : ''}`}
                onClick={() => setOpen(!open)}
                aria-expanded={open}
              >
                <span>{open ? 'Hide details' : 'Genre, tempo, key'}</span>
              </button>
              <button
                type="button"
                className={`tool-pill ${aiCustomCount > 0 ? 'has-count' : ''}`}
                onClick={() => setSamplesDrawer('custom')}
              >
                <span>Custom sounds</span>
                {aiCustomCount > 0 && <span className="pill-count">{aiCustomCount}</span>}
              </button>
              <label
                className={`tool-pill ${huntWeb ? 'active' : ''}`}
                title="Let the AI search open web audio libraries and download 1–3 fitting samples/loops before composing"
              >
                <input type="checkbox" checked={huntWeb} onChange={(e) => setHuntWeb(e.target.checked)} />
                <span className={`pill-dot ${huntWeb ? 'on' : ''}`} aria-hidden="true" />
                <span>Find web sounds</span>
              </label>
            </div>
            <div className="compose-submit">
              <button
                type="button"
                className="improve-btn"
                aria-label="Improve prompt"
                disabled={!!busy || compareBusy || improving || !prompt.trim()}
                onClick={() => void runImprove()}
                title={`Have ${agentName} sharpen your prompt and let you approve it before sending`}
              >
                {improving ? 'Improving…' : '✦ Improve'}
              </button>
              {bothAgentsReady && (
                <button
                  type="button"
                  className="compare-btn"
                  disabled={!!busy || compareBusy || improving || !prompt.trim()}
                  onClick={() => composeBoth(prompt)}
                  title="Generate with Claude Code and Antigravity side by side and audition both"
                >
                  {compareBusy ? 'Comparing…' : 'Compare both'}
                </button>
              )}
              <button
                type="submit"
                className="primary compose-go"
                disabled={!!busy || compareBusy || improving || !prompt.trim()}
                title="Compose track (Ctrl + Enter)"
              >
                {busy ? 'Composing…' : 'Compose'}
              </button>
            </div>
          </div>
        </div>
      </form>

      {(improving || improveErr || proposal) && (
        <div className="improve-card" role="region" aria-label="Prompt improvement review">
          {improving && (
            <div className="improve-loading">
              <span>✦ Improving your prompt with {agentName}…</span>
              <button type="button" onClick={() => improveAborter.current?.abort()}>
                Cancel
              </button>
            </div>
          )}
          {improveErr && <p className="alert">{improveErr}</p>}
          {proposal && (
            <>
              <div className="improve-head">
                <div>
                  <strong>Suggested prompt improvement</strong>
                  {proposal.meta.changes && <p className="hint">{proposal.meta.changes}</p>}
                </div>
                <div className="improve-tags">
                  {proposal.meta.suggestedGenre && <span className="agent-pill">{proposal.meta.suggestedGenre}</span>}
                  {proposal.meta.suggestedBpm >= 40 && proposal.meta.suggestedBpm <= 220 && (
                    <span className="agent-pill">{Math.round(proposal.meta.suggestedBpm)} bpm</span>
                  )}
                  {proposal.meta.suggestedKey && <span className="agent-pill">{proposal.meta.suggestedKey}</span>}
                </div>
              </div>
              <p className="improve-original">
                <span>Original:</span> {proposal.original}
              </p>
              <label className="improve-draft-label">
                <span>Improved prompt (you can edit before approving)</span>
                <textarea
                  rows={3}
                  value={proposal.draft}
                  onChange={(e) => setProposal({ ...proposal, draft: e.target.value })}
                  aria-label="Improved prompt"
                />
              </label>
              <div className="improve-actions">
                <button type="button" onClick={() => setProposal(null)}>
                  Keep original
                </button>
                <button type="button" onClick={() => acceptProposal(false)} disabled={!proposal.draft.trim()}>
                  Approve &amp; use
                </button>
                <button type="button" className="primary" onClick={() => acceptProposal(true)} disabled={!proposal.draft.trim()}>
                  Approve &amp; compose
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {(busy || error) && (
        <div className="compose-progress">
          {busy && <AiProgress log={log} startedAt={startedAt} title={`Composing “${prompt.trim()}”`} onStop={onStop} />}
          {error && <p className="alert">{error}</p>}
        </div>
      )}

      {compareSlots && comparePrompt && (
        <ComparePanel
          prompt={comparePrompt}
          slots={compareSlots}
          onStopOne={stopCompareOne}
          onStopAll={stopCompareAll}
          onKeep={(t) => {
            setCompareSlots(null);
            onCreate(t);
          }}
          onKeepBoth={(a, b) => {
            setCompareSlots(null);
            onSaveMany([a, b], false);
          }}
          onMixBoth={(a, b) => {
            setCompareSlots(null);
            onSaveMany([a, b], true);
          }}
          onClose={() => {
            stopCompareAll();
            setCompareSlots(null);
          }}
        />
      )}

      <div className="compose-more">
        <div>
          <h2>Start from an idea</h2>
          <ul className="examples">
            {EXAMPLES.map((e) => (
              <li key={e}>
                <button onClick={() => (setPrompt(e), go(e))} disabled={!!busy || compareBusy}>
                  {e}
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="demo-offer">
          <h2>Or explore first</h2>
          <p>Two ready-made tracks, no sign-in needed. Play them, mute layers, edit code, download, and try the merges.</p>
          <button onClick={loadDemos}>Load demo tracks</button>
          {aiReady === false && (
            <p className="hint">
              To compose, select <strong>Claude Code</strong> or <strong>Antigravity</strong> at the top right.
            </p>
          )}
        </div>
      </div>

      {samplesDrawer && (
        <SoundBrowser
          layers={[]}
          initialTab={samplesDrawer}
          onClose={() => setSamplesDrawer(null)}
        />
      )}
    </div>
  );
}

function TrackView(
  props: StudioProps & {
    track: Track;
    issues: LayerIssue[];
    fixWithAi: () => void;
    busy: boolean;
    flash: string[];
    onExtend: (from: number | null, to: number) => void;
    onTweakLayer: (layer: Layer, instruction: string) => void;
  },
) {
  const { track, update, issues } = props;
  const nowPlaying = useNowPlaying();
  const playing = nowPlaying?.id === track.id;
  const [evalError, setEvalError] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [showArranger, setShowArranger] = useState(false);
  const [soundTarget, setSoundTarget] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState(track.key);
  const taps = useRef<number[]>([]);
  const pats = usePatterns(track.layers);
  const colors = layerColors(track.layers);

  useEffect(() => {
    setKeyDraft(track.key);
  }, [track.id, track.key]);

  // How long the track is before it repeats (all layers, muted or not).
  const [detected, setDetected] = useState<number | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDetected(detectLoopBars(track.layers.map((l) => pats[l.id]))), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pats]);
  const bars = trackBars(track, detected);
  const audible = new Set(audibleLayers(track.layers).map((l) => l.id));
  const set = (patch: Partial<Track>, snapshot?: string) => update({ ...track, ...patch }, snapshot);
  const setLayer = (id: string, patch: Partial<Layer>) => set({ layers: track.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) });

  const tapTempo = () => {
    const now = performance.now();
    const prev = taps.current[taps.current.length - 1];
    if (prev && now - prev > 2500) taps.current = [];
    taps.current.push(now);
    if (taps.current.length > 6) taps.current.shift();
    if (taps.current.length >= 2) {
      const diffs = taps.current.slice(1).map((t, i) => t - taps.current[i]);
      const avg = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      const nextBpm = Math.max(40, Math.min(220, Math.round(60000 / avg)));
      set({ bpm: nextBpm });
    }
  };

  const pendingSemis = keyDraft.trim() !== track.key.trim() ? semitonesBetween(track.key, keyDraft) : null;
  const applyKeyTranspose = () => {
    if (!pendingSemis) return set({ key: keyDraft.trim() || track.key });
    const nextLayers = track.layers.map((l) => (isPitched(l) ? { ...l, code: withTranspose(l.code, pendingSemis) } : l));
    set(
      { key: keyDraft.trim(), layers: nextLayers },
      `Transposed ${track.key} → ${keyDraft.trim()} (${pendingSemis > 0 ? '+' : ''}${pendingSemis})`,
    );
  };

  useEffect(() => {
    const off = onEvalError((e) => setEvalError(e ? e.message : null));
    return () => void off();
  }, []);

  // Live coding: while this track plays, re-evaluate shortly after any change.
  const code = compile(track);
  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => void play(code, { id: track.id, label: track.name }), 350);
    return () => clearTimeout(t);
  }, [code, playing]); // eslint-disable-line react-hooks/exhaustive-deps

  const togglePlay = async () => {
    if (playing) await stop();
    else {
      await play(code, { id: track.id, label: track.name });
      wakeClock();
    }
  };

  // Keyboard: space plays/stops, 1–9 mute a layer, shift + 1–9 solo it.
  const latest = useRef({ togglePlay, track, setLayer });
  latest.current = { togglePlay, track, setLayer };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      const cur = latest.current;
      if (e.code === 'Space' && el.tagName !== 'BUTTON') {
        e.preventDefault();
        void cur.togglePlay();
      }
      const n = /^Digit([1-9])$/.exec(e.code)?.[1];
      const l = n ? cur.track.layers[Number(n) - 1] : undefined;
      if (l) cur.setLayer(l.id, e.shiftKey ? { solo: !l.solo } : { muted: !l.muted });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const badLayers = new Set(issues.map((i) => i.layerId)).size;

  const insertSnippet = (s: LayerSnippet) => {
    set(
      {
        layers: [
          ...track.layers,
          { id: uid(), name: s.name, role: s.role, code: s.code, gain: 1, muted: false, solo: false, ...(s.fx ? { fx: { ...s.fx } } : {}) },
        ],
      },
      `Added snippet “${s.name}”`,
    );
  };

  return (
    <div className="trackview">
      <div className="transport">
        <button className={`play ${playing ? 'on' : ''}`} onClick={togglePlay} aria-label={playing ? 'Stop' : 'Play'} title="Play / stop (space)">
          {playing ? <span className="icon-stop" /> : <span className="icon-play" />}
        </button>
        <input className="track-name" value={track.name} onChange={(e) => set({ name: e.target.value })} aria-label="Track name" />
        <div className="transport-fields">
          <label className="tfield">
            <input type="number" min={40} max={220} value={track.bpm} onChange={(e) => set({ bpm: Number(e.target.value) || track.bpm })} aria-label="Tempo in bpm" />
            <span>bpm</span>
          </label>
          <button type="button" className="ghost tap-btn" onClick={tapTempo} title="Tap repeatedly to set tempo">
            Tap
          </button>
          <div className="key-group">
            <label className="tfield key">
              <input
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                onBlur={() => {
                  if (keyDraft.trim() && keyDraft.trim() !== track.key && !pendingSemis) {
                    set({ key: keyDraft.trim() });
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (pendingSemis) applyKeyTranspose();
                    else if (keyDraft.trim()) set({ key: keyDraft.trim() });
                  }
                }}
                aria-label="Key"
              />
            </label>
            {pendingSemis !== null && pendingSemis !== 0 && !track.rawCode && (
              <button
                type="button"
                className="ghost transpose-btn"
                onClick={applyKeyTranspose}
                title={`Transpose pitched layers from ${track.key} to ${keyDraft.trim()}`}
              >
                Transpose ({pendingSemis > 0 ? '+' : ''}
                {pendingSemis})
              </button>
            )}
          </div>
          <PlayTime playing={playing} bars={bars} bpm={track.bpm} />
          <Visualizer playing={playing} />
          <label className="tfield master" title="Master level">
            <span>Level</span>
            <input
              type="range"
              min={0}
              max={1.2}
              step={0.05}
              value={track.master ?? 1}
              onChange={(e) => set({ master: Number(e.target.value) })}
              aria-label="Master level"
            />
          </label>
        </div>
        <div className="transport-actions">
          <button className="ghost" onClick={props.undo} disabled={!props.canUndo} title="Undo the last change">
            Undo
          </button>
          <button className="ghost" onClick={props.redo} disabled={!props.canRedo} title="Redo the undone change">
            Redo
          </button>
          <HistoryMenu versions={props.versions} onRestore={props.restoreVersion} />
          <button className="ghost" onClick={props.fork} title="Duplicate this track into a new copy">
            Fork
          </button>
          <LengthMenu bars={bars} bpm={track.bpm} disabled={props.busy || props.aiReady === false} onExtend={props.onExtend} />
          <ExportMenu track={track} bars={bars} />
        </div>
        <TrackProgress playing={playing} bars={bars} />
      </div>

      {(evalError || track.parents || track.agent) && (
        <div className="track-notes">
          {evalError && <p className="alert">Strudel couldn't run the track: {evalError}</p>}
          <div className="track-meta-row">
            {track.parents && (
              <p className="lineage">
                Made from {track.parents.map((p) => `“${p.name}”`).join(' and ')} with the {track.parents[0].mode}.
              </p>
            )}
            {track.agent && <span className="agent-pill">Composed with {track.agent}</span>}
          </div>
        </div>
      )}

      {track.rawCode ? (
        <RawEditor track={track} set={set} />
      ) : (
        <>
          {showArranger && (
            <Arranger
              layers={track.layers}
              colors={colors}
              bpm={track.bpm}
              arrangement={track.arrangement}
              onChange={(arrangement, snap) => set({ arrangement }, snap)}
            />
          )}
          <div className="track-body">
            <div className="wheel-wrap">
              <Wheel layers={track.layers} loopBars={bars} />
            </div>
            <div className="lanes">
              {track.layers.length === 0 && <p className="empty">No layers. Add one, or ask in the conversation.</p>}
              {track.layers.map((l, i) => (
                <LaneRow
                  key={l.id}
                  index={i}
                  layer={l}
                  color={colors[l.id]}
                  pat={pats[l.id]}
                  dim={!audible.has(l.id)}
                  changed={props.flash.includes(l.id)}
                  issues={issues.filter((x) => x.layerId === l.id)}
                  aiDisabled={props.busy || props.aiReady === false}
                  onChange={(p) => setLayer(l.id, p)}
                  onTweak={(instruction) => props.onTweakLayer(l, instruction)}
                  onOpenSounds={() => setSoundTarget(l.id)}
                  onSaveSnippet={() =>
                    void SnippetStore.save({
                      id: uid(),
                      name: l.name,
                      role: l.role,
                      code: l.code,
                      ...(l.fx ? { fx: { ...l.fx } } : {}),
                      savedAt: Date.now(),
                    })
                  }
                  onRemove={() => set({ layers: track.layers.filter((x) => x.id !== l.id) }, `Removed ${l.name}`)}
                />
              ))}
              <div className="lane-actions">
                <button
                  onClick={() =>
                    set({
                      layers: [...track.layers, { id: uid(), name: 'New layer', role: 'other', code: 's("hh*8").gain(0.4)', gain: 1, muted: false, solo: false }],
                    })
                  }
                >
                  Add layer
                </button>
                <button type="button" onClick={() => setSoundTarget(track.layers[0]?.id ?? '__new__')}>
                  Sounds
                </button>
                <button
                  type="button"
                  className={showArranger || track.arrangement?.length ? 'on-soft' : ''}
                  aria-expanded={showArranger}
                  onClick={() => setShowArranger(!showArranger)}
                >
                  Arrange{track.arrangement?.length ? ` (${track.arrangement.length})` : ''}
                </button>
                <SnippetsMenu onInsert={insertSnippet} />
                {badLayers > 0 && (
                  <button className="primary" onClick={props.fixWithAi} disabled={props.busy}>
                    Fix {badLayers === 1 ? 'this layer' : `${badLayers} layers`} with AI
                  </button>
                )}
                <button className="link" onClick={() => setShowCode(!showCode)} aria-expanded={showCode}>
                  {showCode ? 'Hide full code' : 'Show full code'}
                </button>
                <span className="kbd-hint">Space plays. 1–9 mutes a layer, Shift + 1–9 solos it.</span>
              </div>
              {showCode && (
                <div className="fullcode">
                  <pre dangerouslySetInnerHTML={{ __html: highlight(compile(track)) }} />
                  <button onClick={() => set({ rawCode: compile(track) }, 'Switched to one block of code')}>Edit as one block of code</button>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {soundTarget !== null && (
        <SoundBrowser
          layers={track.layers}
          initialLayerId={soundTarget === '__new__' ? undefined : soundTarget}
          onApplyToLayer={(layerId, sound, bank) => {
            const target = track.layers.find((x) => x.id === layerId);
            if (!target) return;
            set(
              {
                layers: track.layers.map((x) => (x.id === layerId ? { ...x, code: applySoundToCode(x.code, sound, bank) } : x)),
              },
              `Changed sound on ${target.name} to ${bank ?? sound}`,
            );
          }}
          onAddLayer={(sound, bank, customSound?: CustomSound) => {
            const layerCode = customSound
              ? customSound.kind === 'loop'
                ? `s("${customSound.name}").loopAt(${customSound.bars || 2})`
                : customSound.kind === 'melodic'
                  ? `note("c4 e4 g4 b4").s("${customSound.name}").gain(0.55)`
                  : customSound.kind === 'fx'
                    ? `s("${customSound.name}").slow(4).gain(0.45)`
                    : `s("${customSound.name}*4").gain(0.7)`
              : bank
                ? `s("bd sd [~ bd] sd").bank("${bank}")`
                : sound.startsWith('gm_') || ['sine', 'triangle', 'square', 'sawtooth', 'supersaw', 'piano'].includes(sound)
                  ? `note("c4 e4 g4 b4").s("${sound}").gain(0.45)`
                  : `s("${sound}*4").gain(0.55)`;
            set(
              {
                layers: [
                  ...track.layers,
                  {
                    id: uid(),
                    name: customSound?.name ?? bank ?? sound.replace(/^gm_/, '').replace(/_/g, ' '),
                    role: customSound ? (customSound.kind === 'fx' ? 'fx' : customSound.kind === 'loop' ? 'drums' : 'other') : bank ? 'drums' : 'other',
                    code: layerCode,
                    gain: 1,
                    muted: false,
                    solo: false,
                  },
                ],
              },
              `Added ${customSound?.name ?? bank ?? sound} layer`,
            );
          }}
          onClose={() => setSoundTarget(null)}
        />
      )}
    </div>
  );
}

/** Version history timeline popover. */
function HistoryMenu({ versions, onRestore }: { versions: Version[]; onRestore: (v: Version) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const time = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="export" ref={ref}>
      <button
        type="button"
        className="ghost"
        disabled={versions.length === 0}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title="Browse saved snapshots and restore any previous version"
      >
        History{versions.length > 0 ? ` (${versions.length})` : ''}
      </button>
      {open && (
        <div className="export-menu history-menu" role="menu">
          <p className="menu-note">Click any snapshot to restore it. Your current version is saved before restoring.</p>
          {versions.map((v) => (
            <button
              key={v.id ?? v.at}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onRestore(v);
              }}
            >
              <strong>{v.label}</strong>
              <span>
                {time(v.at)} · {v.track.layers.length} layers
                {v.agent ? ` · ${v.agent}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Where playback is in the track: time and bar within one pass, the track's full length,
 * and which pass of the loop this is. Updated from the shared clock without re-rendering React.
 */
function PlayTime({ playing, bars, bpm }: { playing: boolean; bars: number | null; bpm: number }) {
  const time = useRef<HTMLSpanElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const loop = useRef<HTMLSpanElement>(null);
  const total = bars ? formatTime(barsToSeconds(bars, bpm)) : null;
  useEffect(
    () =>
      subscribeClock((now) => {
        if (!time.current || !bar.current || !loop.current) return;
        const cycle = now === null || !playing ? 0 : Math.max(0, now);
        const inPass = bars ? cycle % bars : cycle;
        time.current.textContent = formatTime(barsToSeconds(inPass, bpm));
        bar.current.textContent = `bar ${Math.floor(inPass) + 1}${bars ? ` of ${bars}` : ''}`;
        const pass = bars ? Math.floor(cycle / bars) + 1 : 1;
        loop.current.textContent = pass > 1 ? `loop ${pass}` : '';
      }),
    [playing, bars, bpm],
  );
  return (
    <span
      className="tfield time"
      title={bars ? `The track is ${bars} bars (${total}) long, then it loops` : `This track doesn't repeat exactly within ${MAX_LOOP_BARS} bars`}
    >
      <span className="time-now">
        <span ref={time}>0:00</span>
        <span className="time-total">{total ? ` / ${total}` : ''}</span>
      </span>
      <span className="time-sub">
        <span ref={bar}>bar 1</span> <span ref={loop} className="time-loop" />
      </span>
    </span>
  );
}

/** A thin line along the bottom of the track bar showing progress through one pass. */
function TrackProgress({ playing, bars }: { playing: boolean; bars: number | null }) {
  const fill = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      subscribeClock((now) => {
        if (!fill.current) return;
        const f = now === null || !playing || !bars ? 0 : (Math.max(0, now) % bars) / bars;
        fill.current.style.transform = `scaleX(${f})`;
      }),
    [playing, bars],
  );
  if (!bars) return null;
  return (
    <div className="track-progress" aria-hidden="true">
      <div ref={fill} className="track-progress-fill" />
    </div>
  );
}

/** "Make longer": AI develops the track to a longer form. */
function LengthMenu({
  bars,
  bpm,
  disabled,
  onExtend,
}: {
  bars: number | null;
  bpm: number;
  disabled: boolean;
  onExtend: (from: number | null, to: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const connection = useConnection();
  const agentName = activeAgentName(connection);
  const options = bars ? [2, 3, 4].map((m) => bars * m).filter((n) => n <= MAX_LOOP_BARS) : [16, 32, 64];
  return (
    <div className="export" ref={ref}>
      <button className="ghost" onClick={() => setOpen(!open)} aria-expanded={open} disabled={disabled || !options.length} title={disabled ? 'Select an AI agent at the top right to change the length' : `Have ${agentName} develop the track into a longer piece`}>
        Make longer
      </button>
      {open && (
        <div className="export-menu" role="menu">
          <p className="menu-note">
            {bars ? `Now ${bars} bars, ${formatTime(barsToSeconds(bars, bpm))} before it loops.` : 'This track has no fixed length yet.'} {agentName} adds new sections instead of
            repeating.
          </p>
          {options.map((n) => (
            <button
              key={n}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onExtend(bars, n);
              }}
            >
              <strong>{n} bars</strong>
              <span>About {formatTime(barsToSeconds(n, bpm))} long</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function LaneRow({
  layer: l,
  index,
  color,
  pat,
  dim,
  changed,
  issues,
  aiDisabled,
  onChange,
  onTweak,
  onOpenSounds,
  onSaveSnippet,
  onRemove,
}: {
  layer: Layer;
  index: number;
  color: string;
  pat: any;
  dim: boolean;
  changed: boolean;
  issues: LayerIssue[];
  aiDisabled: boolean;
  onChange: (p: Partial<Layer>) => void;
  onTweak: (instruction: string) => void;
  onOpenSounds: () => void;
  onSaveSnippet: () => void;
  onRemove: () => void;
}) {
  const [showFx, setShowFx] = useState(false);
  const [showTweak, setShowTweak] = useState(false);
  const [tweakText, setTweakText] = useState('');
  const [savedFlash, setSavedFlash] = useState(false);

  const hasFx = l.fx?.lpf !== undefined || l.fx?.room !== undefined || l.fx?.pan !== undefined;
  const setFx = (patch: Partial<LayerFx>) => {
    const next: LayerFx = { ...l.fx, ...patch };
    if (next.lpf === undefined) delete next.lpf;
    if (next.room === undefined) delete next.room;
    if (next.pan === undefined) delete next.pan;
    onChange({ fx: Object.keys(next).length ? next : undefined });
  };

  const sendTweak = (msg: string) => {
    if (!msg.trim() || aiDisabled) return;
    onTweak(msg.trim());
    setTweakText('');
    setShowTweak(false);
  };

  return (
    <div id={`lane-${l.id}`} className={`lane ${dim ? 'dim' : ''} ${issues.length ? 'bad' : ''} ${changed ? 'changed' : ''}`} style={{ ['--c' as any]: color }}>
      <div className="lane-head">
        <span className="lane-key" title={`Press ${index + 1} to mute`} aria-hidden="true">
          {index < 9 ? index + 1 : ''}
        </span>
        <input className="lane-name" value={l.name} onChange={(e) => onChange({ name: e.target.value })} aria-label={`Layer ${index + 1} name`} />
        <select value={l.role} onChange={(e) => onChange({ role: e.target.value as Layer['role'] })} aria-label={`${l.name} role`}>
          {ROLES.filter((r) => r !== 'raw').map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <button className={`toggle ${l.muted ? 'on' : ''}`} aria-pressed={l.muted} onClick={() => onChange({ muted: !l.muted })} title="Mute">
          M
        </button>
        <button className={`toggle solo ${l.solo ? 'on' : ''}`} aria-pressed={l.solo} onClick={() => onChange({ solo: !l.solo })} title="Solo">
          S
        </button>
        <button
          type="button"
          className={`toggle fx-btn ${showFx || hasFx ? 'on' : ''}`}
          aria-pressed={showFx}
          onClick={() => setShowFx(!showFx)}
          title="Live FX macros (Filter, Space, Pan)"
        >
          FX
        </button>
        <button
          type="button"
          className={`toggle tweak-btn ${showTweak ? 'on' : ''}`}
          aria-pressed={showTweak}
          disabled={aiDisabled}
          onClick={() => setShowTweak(!showTweak)}
          title={aiDisabled ? 'Select an AI agent to tweak this layer' : `Ask AI to tweak just ${l.name}`}
          aria-label={`Tweak ${l.name} with AI`}
        >
          ✦
        </button>
        <button
          type="button"
          className="toggle"
          onClick={onOpenSounds}
          title={`Browse & swap sound for ${l.name}`}
          aria-label={`Change sound for ${l.name}`}
        >
          ♪
        </button>
        <button
          type="button"
          className={`toggle ${savedFlash ? 'on' : ''}`}
          onClick={() => {
            onSaveSnippet();
            setSavedFlash(true);
            setTimeout(() => setSavedFlash(false), 1200);
          }}
          title="Save layer as a reusable snippet"
          aria-label={`Save ${l.name} as snippet`}
        >
          {savedFlash ? '✓' : '★'}
        </button>
        <input
          type="range"
          min={0}
          max={1.5}
          step={0.05}
          value={l.gain}
          onChange={(e) => onChange({ gain: Number(e.target.value) })}
          aria-label={`${l.name} level`}
          title={`Level ${Math.round(l.gain * 100)}%`}
        />
        <button className="icon-x" onClick={onRemove} aria-label={`Remove ${l.name}`} title="Remove layer" />
      </div>

      {showFx && (
        <div className="lane-fx" aria-label={`${l.name} FX macros`}>
          <label>
            <span>Filter {l.fx?.lpf !== undefined ? `${Math.round(l.fx.lpf)} Hz` : 'off'}</span>
            <input
              type="range"
              min={200}
              max={12000}
              step={100}
              value={l.fx?.lpf ?? 12000}
              onChange={(e) => {
                const v = Number(e.target.value);
                setFx({ lpf: v >= 12000 ? undefined : v });
              }}
            />
          </label>
          <label>
            <span>Space {l.fx?.room !== undefined ? `${Math.round(l.fx.room * 100)}%` : 'off'}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={l.fx?.room ?? 0}
              onChange={(e) => {
                const v = Number(e.target.value);
                setFx({ room: v <= 0 ? undefined : v });
              }}
            />
          </label>
          <label>
            <span>
              Pan{' '}
              {l.fx?.pan === undefined || Math.abs(l.fx.pan - 0.5) < 0.02
                ? 'C'
                : l.fx.pan < 0.5
                  ? `L${Math.round((0.5 - l.fx.pan) * 200)}`
                  : `R${Math.round((l.fx.pan - 0.5) * 200)}`}
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={l.fx?.pan ?? 0.5}
              onChange={(e) => {
                const v = Number(e.target.value);
                setFx({ pan: Math.abs(v - 0.5) < 0.02 ? undefined : v });
              }}
            />
          </label>
          {hasFx && (
            <button type="button" className="link" onClick={() => onChange({ fx: undefined })}>
              Reset
            </button>
          )}
        </div>
      )}

      {showTweak && (
        <form
          className="lane-tweak"
          onSubmit={(e) => {
            e.preventDefault();
            sendTweak(tweakText);
          }}
        >
          <div className="lane-tweak-row">
            <input
              value={tweakText}
              onChange={(e) => setTweakText(e.target.value)}
              placeholder={`Ask AI to change just ${l.name}…`}
              aria-label={`Tweak ${l.name}`}
              autoFocus
            />
            <button type="submit" className="primary" disabled={!tweakText.trim() || aiDisabled}>
              Apply
            </button>
          </div>
          <div className="lane-tweak-chips">
            {LAYER_TWEAK_IDEAS.map((idea) => (
              <button key={idea} type="button" onClick={() => sendTweak(idea)} disabled={aiDisabled}>
                {idea}
              </button>
            ))}
          </div>
        </form>
      )}

      <LaneStrip pat={pat} color={color} dim={dim} label={l.name} />
      <CodeBox value={l.code} onChange={(code) => onChange({ code })} label={`${l.name} code`} />
      {issues.map((i, n) => (
        <p key={n} className="issue">
          {i.message}
        </p>
      ))}
    </div>
  );
}

function RawEditor({ track, set }: { track: Track; set: (p: Partial<Track>, s?: string) => void }) {
  return (
    <div className="raw">
      <p className="hint">
        This track is one block of code. Edit it freely, or ask in the conversation to “split this into layers” so you can mix and merge it.
      </p>
      <CodeBox className="raw-code" value={track.rawCode ?? ''} onChange={(rawCode) => set({ rawCode })} label="Track code" minRows={14} />
      {track.layers.length > 0 && <button onClick={() => set({ rawCode: undefined }, 'Back to layers')}>Back to layers (drops code edits)</button>}
    </div>
  );
}

function ExportMenu({ track, bars: loopBars }: { track: Track; bars: number | null }) {
  const custom = useCustomSamples();
  const [open, setOpen] = useState(false);
  const [bars, setBars] = useState(loopBars ?? trackLengthBars(track));
  useEffect(() => {
    if (loopBars) setBars(loopBars);
  }, [loopBars]);
  const [note, setNote] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const name = slug(track.name);
  const flash = (t: string) => {
    setNote(t);
    setTimeout(() => setNote(null), 2500);
  };

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  async function wav() {
    setRendering(true);
    setNote(`Rendering ${bars} bars…`);
    try {
      await renderWav(compile(track), bpmToCps(track.bpm), bars, name);
      flash('Audio downloaded');
    } catch (e) {
      setNote(`Couldn't render: ${(e as Error).message}`);
    } finally {
      setRendering(false);
    }
  }

  async function stems() {
    const layers = audibleLayers(track.layers);
    if (!layers.length) return setNote('No audible layers to render.');
    setRendering(true);
    try {
      const entries: { name: string; data: Uint8Array }[] = [];
      const cps = bpmToCps(track.bpm);
      for (let i = 0; i < layers.length; i++) {
        const l = layers[i];
        setNote(`Rendering stem ${i + 1}/${layers.length}: ${l.name}…`);
        const blob = await renderWavBlob(compileLayer(track, l), cps, bars);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        entries.push({ name: `${String(i + 1).padStart(2, '0')}-${slug(l.name)}.wav`, data: bytes });
      }
      const zipBytes = buildZip(entries);
      download(`${name}-stems.zip`, new Blob([zipBytes as BlobPart], { type: 'application/zip' }), 'application/zip');
      flash(`Downloaded ${entries.length} stems (.zip)`);
    } catch (e) {
      setNote(`Couldn't render stems: ${(e as Error).message}`);
    } finally {
      setRendering(false);
    }
  }

  const secs = Math.round((bars * 240) / track.bpm);
  const canStems = !track.rawCode && audibleLayers(track.layers).length > 0;
  const compiledAll = compile(track);
  const usesLocalCustom = custom.sounds.some((s) => compiledAll.includes(`"${s.name}"`) || compiledAll.includes(`'${s.name}'`));

  return (
    <div className="export" ref={ref}>
      <button className="ghost" onClick={() => setOpen(!open)} aria-expanded={open}>
        Download
      </button>
      {open && (
        <div className="export-menu" role="menu">
          <button role="menuitem" onClick={() => (download(`${name}.strudel.js`, codeFile(track), 'text/javascript'), flash('Code downloaded'))}>
            <strong>Strudel code</strong>
            <span>.js file that plays in strudel.cc</span>
          </button>
          <div className="export-wav">
            <button role="menuitem" onClick={wav} disabled={rendering}>
              <strong>Audio</strong>
              <span>
                .wav, {bars} bars ({secs}s)
              </span>
            </button>
            <label>
              <input type="number" min={1} max={256} value={bars} onChange={(e) => setBars(Math.max(1, Number(e.target.value) || 1))} aria-label="Bars to render" />
              bars
            </label>
          </div>
          {canStems && (
            <button role="menuitem" onClick={stems} disabled={rendering}>
              <strong>Stems (.zip)</strong>
              <span>Separate .wav for each audible layer ({audibleLayers(track.layers).length})</span>
            </button>
          )}
          <button
            role="menuitem"
            onClick={async () => {
              await navigator.clipboard.writeText(shareLink(track));
              flash('Link copied. It opens the track in strudel.cc.');
            }}
          >
            <strong>Copy strudel.cc link</strong>
            <span>
              {usesLocalCustom
                ? 'Note: local custom sounds only play in Strudel Studio (use WAV/Stems to share audio)'
                : 'Share it, or open it in the official editor'}
            </span>
          </button>
          <button role="menuitem" onClick={() => (download(`${name}.studio.json`, projectJson(track), 'application/json'), flash('Project downloaded'))}>
            <strong>Project file</strong>
            <span>.json with every layer, for re-importing and merging</span>
          </button>
          {note && (
            <p className="export-note" role="status">
              {note}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

const showLane = (id: string) => {
  const el = document.getElementById(`lane-${id}`);
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.top < 0 || r.bottom > window.innerHeight) {
    el.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
};

/** What an AI change did, under the AI's reply. Layer names jump to the layer. */
function ChangeList({ changes: c }: { changes: TrackChanges }) {
  const items: ReactNode[] = [];
  const jump = (verb: string, x: { id: string; name: string }) => (
    <li key={verb + x.id}>
      <button className="change-link" onClick={() => showLane(x.id)}>
        {verb} {x.name}
      </button>
    </li>
  );
  c.added.forEach((x) => items.push(jump('Added', x)));
  c.changed.forEach((x) => items.push(jump('Changed', x)));
  c.removed.forEach((n) => items.push(<li key={'r' + n}>Removed {n}</li>));
  if (c.bpm) items.push(<li key="bpm">Tempo {c.bpm[0]} to {c.bpm[1]} bpm</li>);
  if (c.key) items.push(<li key="key">Key {c.key[0]} to {c.key[1]}</li>);
  if (c.bars) items.push(<li key="bars">Length {c.bars[0]} to {c.bars[1]} bars</li>);
  if (!items.length && !c.fixed?.length && !c.problems) items.push(<li key="none">No layers changed</li>);
  return (
    <div className="changes">
      {items.length > 0 && <ul className="change-list">{items}</ul>}
      {c.fixed?.length ? <p className="change-note">Checked in the engine and fixed: {c.fixed.join(', ')}.</p> : null}
      {c.problems ? (
        <p className="change-note bad">
          {c.problems === 1 ? '1 problem is' : `${c.problems} problems are`} marked on the layers.
        </p>
      ) : null}
    </div>
  );
}

function Chat({
  track,
  onAsk,
  busy,
  pending,
  log,
  error,
  aiReady,
  startedAt,
  onStop,
}: {
  track: Track;
  onAsk: (s: string) => void;
  busy: string | null;
  pending: string | null;
  log: Progress[];
  error: string | null;
  aiReady: boolean | null;
  startedAt: number;
  onStop: () => void;
}) {
  const connection = useConnection();
  const agentName = activeAgentName(connection);
  const [text, setText] = useState('');
  const [improving, setImproving] = useState(false);
  const [improveErr, setImproveErr] = useState<string | null>(null);
  const [proposal, setProposal] = useState<{ original: string; draft: string; changes: string } | null>(null);
  const improveAborter = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [track.chat.length, log.length, pending, busy]);
  const send = (s: string) => {
    if (!s.trim() || busy) return;
    setProposal(null);
    setImproveErr(null);
    onAsk(s.trim());
    setText('');
  };
  const runImprove = async () => {
    if (!text.trim() || busy || improving) return;
    const ac = new AbortController();
    improveAborter.current = ac;
    setImproving(true);
    setImproveErr(null);
    setProposal(null);
    try {
      const res = await improvePrompt(
        {
          prompt: text.trim(),
          mode: 'edit',
          track: { name: track.name, bpm: track.bpm, key: track.key, layers: track.layers.map((l) => `${l.name} (${l.role})`) },
        },
        undefined,
        ac.signal,
      );
      if (!ac.signal.aborted) {
        setProposal({ original: text.trim(), draft: res.improved.trim(), changes: res.changes });
      }
    } catch (e) {
      if (!ac.signal.aborted) setImproveErr((e as Error).message);
    } finally {
      improveAborter.current = null;
      setImproving(false);
    }
  };
  const ideas = track.rawCode ? ['Split this into layers', ...EDIT_IDEAS.slice(0, 2)] : EDIT_IDEAS;
  return (
    <div className="chat">
      <h2>Ask for changes</h2>
      <div className="chat-scroll">
        {track.brief && (
          <details className="brief">
            <summary>How the AI approached it</summary>
            <dl>
              <dt>Reference</dt>
              <dd>{track.brief.reference}</dd>
              <dt>Instruments</dt>
              <dd>{track.brief.instrumentation}</dd>
              <dt>Groove</dt>
              <dd>{track.brief.groove}</dd>
              <dt>Harmony</dt>
              <dd>{track.brief.harmony}</dd>
              <dt>Form{track.formBars ? ` (${track.formBars} bars)` : ''}</dt>
              <dd>{track.brief.form}</dd>
            </dl>
          </details>
        )}
        {track.chat.length === 0 && !busy && (
          <p className="chat-empty">{agentName} can change this track for you: rewrite layers, add parts, change the groove. Pick a suggestion or describe what you want.</p>
        )}
        {track.chat.map((c, i) =>
          c.role === 'user' ? (
            <p key={i} className="turn user">
              {c.text}
            </p>
          ) : (
            <div key={i} className="turn ai">
              {c.agent && <span className="turn-agent">{c.agent}</span>}
              <p>{c.text}</p>
              {c.changes && <ChangeList changes={c.changes} />}
            </div>
          ),
        )}
        {pending && <p className="turn user">{pending}</p>}
        {busy && <AiProgress log={log} startedAt={startedAt} onStop={onStop} compact />}
        {error && <p className="alert">{error}</p>}
        <div ref={end} />
      </div>
      {!busy && (
        <div className="ideas" aria-label="Suggestions">
          {ideas.map((i) => (
            <button key={i} onClick={() => send(i)}>
              {i}
            </button>
          ))}
        </div>
      )}
      {aiReady === false && (
        <p className="chat-note">
          To ask for changes, select Claude Code or Antigravity at the top right.
        </p>
      )}
      {(improving || improveErr || proposal) && (
        <div className="improve-card compact" role="region" aria-label="Edit prompt improvement">
          {improving && (
            <div className="improve-loading">
              <span>✦ Improving…</span>
              <button type="button" onClick={() => improveAborter.current?.abort()}>
                Cancel
              </button>
            </div>
          )}
          {improveErr && <p className="alert">{improveErr}</p>}
          {proposal && (
            <>
              <p className="hint">{proposal.changes || 'Suggested edit prompt:'}</p>
              <textarea
                rows={2}
                value={proposal.draft}
                onChange={(e) => setProposal({ ...proposal, draft: e.target.value })}
                aria-label="Improved edit prompt"
              />
              <div className="improve-actions">
                <button type="button" onClick={() => setProposal(null)}>
                  Keep original
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setText(proposal.draft.trim());
                    setProposal(null);
                  }}
                  disabled={!proposal.draft.trim()}
                >
                  Use
                </button>
                <button type="button" className="primary" onClick={() => send(proposal.draft)} disabled={!proposal.draft.trim()}>
                  Approve &amp; send
                </button>
              </div>
            </>
          )}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
        className="chat-form"
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send(text);
            }
          }}
          placeholder="Describe a change, e.g. “halve the hats and add swing”"
          rows={2}
          aria-label="Describe a change"
        />
        <div className="chat-form-btns">
          <button
            type="button"
            className="improve-btn"
            disabled={!!busy || improving || !text.trim()}
            onClick={() => void runImprove()}
            title="Improve this edit prompt before sending"
          >
            ✦ Improve
          </button>
          <button type="submit" className="primary" disabled={!!busy || improving || !text.trim()}>
            Send
          </button>
        </div>
      </form>
    </div>
  );
}
