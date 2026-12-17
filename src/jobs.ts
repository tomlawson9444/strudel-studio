// Global, lifecycle-independent AI job manager.
// Jobs keep running across tab/view/track switches and multiple AI jobs can run concurrently.
import { useSyncExternalStore } from 'react';
import {
  aiMerge,
  currentAgentLabel,
  discoverWebSounds,
  editTrack,
  generateTrack,
  tweakLayer,
  validateAndRepair,
  type GenerateRequest,
} from './ai';
import { activeModel, useConnection } from './connection';
import { describeChanges } from './patch';
import { TrackStore } from './store/db';
import type { Progress } from './api';
import type { CompareSlot } from './ui/ComparePanel';
import { uid, type Layer, type Track } from '../shared/track';

export type JobKind = 'compose' | 'edit' | 'tweak' | 'repair' | 'merge';
export type JobStatus = 'running' | 'done' | 'error' | 'cancelled';

export interface AiJob {
  id: string;
  kind: JobKind;
  title: string;
  agent: string;
  /** Target track id when editing/tweaking/repairing an existing track. */
  trackId?: string;
  /** User prompt shown in the chat stream while an edit/tweak job runs. */
  pendingText?: string;
  status: JobStatus;
  startedAt: number;
  finishedAt?: number;
  log: Progress[];
  error?: string;
  resultTrackId?: string;
  resultTrackName?: string;
  /** Layer ids touched by the latest edit (used to briefly highlight updated lanes). */
  touchedLayerIds?: string[];
  /** Unresolved validation issue messages after repair, if any. */
  remainingIssues?: number;
}

export interface CompareSession {
  id: string;
  prompt: string;
  slots: [CompareSlot, CompareSlot];
}

interface JobState {
  jobs: AiJob[];
  compare: CompareSession | null;
}

type JobHooks = {
  onTracksChanged: () => void;
  onTrackUpdated: (track: Track, touchedLayerIds?: string[]) => void;
  onTrackCreated: (track: Track, originView: 'compose' | 'merge') => void;
};

let hooks: JobHooks = {
  onTracksChanged: () => {},
  onTrackUpdated: () => {},
  onTrackCreated: () => {},
};

export function registerJobHooks(h: JobHooks) {
  hooks = h;
}

const aborters = new Map<string, AbortController>();
const compareAborters = new Map<CompareSlot['id'], AbortController>();

let state: JobState = { jobs: [], compare: null };
const subs = new Set<() => void>();
const emit = () => {
  state = { ...state };
  subs.forEach((f) => f());
};

export const useJobs = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => state,
  );

function addJob(job: AiJob, ac: AbortController) {
  aborters.set(job.id, ac);
  state = { ...state, jobs: [job, ...state.jobs].slice(0, 30) };
  emit();
}

function patchJob(id: string, fn: (j: AiJob) => AiJob) {
  state = { ...state, jobs: state.jobs.map((j) => (j.id === id ? fn(j) : j)) };
  emit();
}

export function stopJob(id: string) {
  aborters.get(id)?.abort();
  aborters.delete(id);
  patchJob(id, (j) => (j.status === 'running' ? { ...j, status: 'cancelled', finishedAt: Date.now() } : j));
}

export function dismissJob(id: string) {
  aborters.get(id)?.abort();
  aborters.delete(id);
  state = { ...state, jobs: state.jobs.filter((j) => j.id !== id) };
  emit();
}

export function clearFinishedJobs() {
  state = { ...state, jobs: state.jobs.filter((j) => j.status === 'running') };
  emit();
}

/** Start a background Compose job (multiple compose jobs can run concurrently). */
export function startComposeJob(req: GenerateRequest, huntWebSounds = false): string {
  const id = uid();
  const ac = new AbortController();
  const agent = currentAgentLabel();
  const shortPrompt = req.prompt.length > 72 ? `${req.prompt.slice(0, 72)}…` : req.prompt;
  const initialStatus = huntWebSounds ? 'Finding web sounds & composing…' : 'Composing…';

  addJob(
    {
      id,
      kind: 'compose',
      title: `Composing “${shortPrompt}”`,
      agent,
      status: 'running',
      startedAt: Date.now(),
      log: [{ type: 'status', text: initialStatus }],
    },
    ac,
  );

  const onProgress = (p: Progress) => patchJob(id, (j) => ({ ...j, log: [...j.log.slice(-60), p] }));

  void (async () => {
    try {
      if (huntWebSounds) {
        const found = await discoverWebSounds(req, onProgress, ac.signal);
        if (found.added.length > 0) {
          onProgress({ type: 'status', text: `Loaded ${found.added.length} web sound(s): ${found.added.map((s) => s.name).join(', ')}` });
        }
      }
      const { track, repaired, remaining } = await generateTrack(req, onProgress, ac.signal);
      if (repaired.length || remaining.length) {
        const last = track.chat[track.chat.length - 1];
        if (last) {
          last.changes = {
            added: [],
            changed: [],
            removed: [],
            ...(repaired.length ? { fixed: repaired } : {}),
            ...(remaining.length ? { problems: remaining.length } : {}),
          };
        }
      }
      await TrackStore.save(track);
      hooks.onTracksChanged();
      patchJob(id, (j) => ({
        ...j,
        status: 'done',
        finishedAt: Date.now(),
        resultTrackId: track.id,
        resultTrackName: track.name,
        remainingIssues: remaining.length,
      }));
      hooks.onTrackCreated(track, 'compose');
    } catch (e) {
      if (ac.signal.aborted) {
        patchJob(id, (j) => ({ ...j, status: 'cancelled', finishedAt: Date.now() }));
      } else {
        patchJob(id, (j) => ({ ...j, status: 'error', finishedAt: Date.now(), error: (e as Error).message }));
      }
    } finally {
      aborters.delete(id);
    }
  })();

  return id;
}

/** Start a background Edit or Extend job on a specific track. */
export function startEditJob(track: Track, instruction: string, label?: string): string {
  const id = uid();
  const ac = new AbortController();
  const agent = currentAgentLabel();
  const display = label ?? instruction;

  addJob(
    {
      id,
      kind: 'edit',
      title: `Editing “${track.name}”`,
      agent,
      trackId: track.id,
      pendingText: display,
      status: 'running',
      startedAt: Date.now(),
      log: [{ type: 'status', text: 'Working on your change…' }],
    },
    ac,
  );

  const onProgress = (p: Progress) => patchJob(id, (j) => ({ ...j, log: [...j.log.slice(-60), p] }));

  void (async () => {
    try {
      // Save snapshot before applying the completed edit so Undo / History always captures the prior state.
      const base = (await TrackStore.get(track.id)) ?? track;
      const { track: updated, remaining, changes, agent: usedAgent } = await editTrack(base, instruction, onProgress, ac.signal, label);
      const latestBeforeSave = (await TrackStore.get(track.id)) ?? base;
      await TrackStore.snapshot(latestBeforeSave, `Chat: ${display.slice(0, 44)}`, usedAgent);
      const finalTrack: Track = { ...updated, updatedAt: Date.now() };
      await TrackStore.save(finalTrack);
      const touched = [...changes.added, ...changes.changed].map((c) => c.id);
      hooks.onTracksChanged();
      hooks.onTrackUpdated(finalTrack, touched);
      patchJob(id, (j) => ({
        ...j,
        status: 'done',
        finishedAt: Date.now(),
        resultTrackId: finalTrack.id,
        resultTrackName: finalTrack.name,
        touchedLayerIds: touched,
        remainingIssues: remaining.length,
      }));
    } catch (e) {
      if (ac.signal.aborted) {
        patchJob(id, (j) => ({ ...j, status: 'cancelled', finishedAt: Date.now() }));
      } else {
        patchJob(id, (j) => ({ ...j, status: 'error', finishedAt: Date.now(), error: (e as Error).message }));
      }
    } finally {
      aborters.delete(id);
    }
  })();

  return id;
}

/** Start a background single-layer AI tweak job. */
export function startTweakLayerJob(track: Track, layer: Layer, instruction: string): string {
  const id = uid();
  const ac = new AbortController();
  const agent = currentAgentLabel();

  addJob(
    {
      id,
      kind: 'tweak',
      title: `Tweaking ${layer.name} in “${track.name}”`,
      agent,
      trackId: track.id,
      pendingText: `[${layer.name}] ${instruction}`,
      status: 'running',
      startedAt: Date.now(),
      log: [{ type: 'status', text: `Tweaking ${layer.name}…` }],
    },
    ac,
  );

  const onProgress = (p: Progress) => patchJob(id, (j) => ({ ...j, log: [...j.log.slice(-60), p] }));

  void (async () => {
    try {
      const base = (await TrackStore.get(track.id)) ?? track;
      const { track: updated, remaining, changes, agent: usedAgent } = await tweakLayer(base, layer, instruction, onProgress, ac.signal);
      const latestBeforeSave = (await TrackStore.get(track.id)) ?? base;
      await TrackStore.snapshot(latestBeforeSave, `Layer ${layer.name}: ${instruction.slice(0, 36)}`, usedAgent);
      const finalTrack: Track = { ...updated, updatedAt: Date.now() };
      await TrackStore.save(finalTrack);
      const touched = [...changes.added, ...changes.changed].map((c) => c.id);
      hooks.onTracksChanged();
      hooks.onTrackUpdated(finalTrack, touched);
      patchJob(id, (j) => ({
        ...j,
        status: 'done',
        finishedAt: Date.now(),
        resultTrackId: finalTrack.id,
        resultTrackName: finalTrack.name,
        touchedLayerIds: touched,
        remainingIssues: remaining.length,
      }));
    } catch (e) {
      if (ac.signal.aborted) {
        patchJob(id, (j) => ({ ...j, status: 'cancelled', finishedAt: Date.now() }));
      } else {
        patchJob(id, (j) => ({ ...j, status: 'error', finishedAt: Date.now(), error: (e as Error).message }));
      }
    } finally {
      aborters.delete(id);
    }
  })();

  return id;
}

/** Start a background AI repair job on a track's failing layers. */
export function startRepairJob(track: Track): string {
  const id = uid();
  const ac = new AbortController();
  const agent = currentAgentLabel();

  addJob(
    {
      id,
      kind: 'repair',
      title: `Fixing layers in “${track.name}”`,
      agent,
      trackId: track.id,
      status: 'running',
      startedAt: Date.now(),
      log: [{ type: 'status', text: 'Fixing the marked layers…' }],
    },
    ac,
  );

  const onProgress = (p: Progress) => patchJob(id, (j) => ({ ...j, log: [...j.log.slice(-60), p] }));

  void (async () => {
    try {
      const base = (await TrackStore.get(track.id)) ?? track;
      const { track: t, repaired, remaining } = await validateAndRepair(base, onProgress, ac.signal);
      const changes = { ...describeChanges(base, t), ...(remaining.length ? { problems: remaining.length } : {}) };
      const text = repaired.length
        ? `I fixed ${repaired.join(', ')} so ${repaired.length === 1 ? 'it plays' : 'they play'}, keeping the same musical idea.`
        : 'I couldn\u2019t find a fix for the marked layers. Try describing what you want instead.';
      await TrackStore.snapshot(base, 'AI repair', agent);
      const finalTrack: Track = {
        ...t,
        chat: [...t.chat, { role: 'ai', text, at: Date.now(), agent, changes }],
        updatedAt: Date.now(),
      };
      await TrackStore.save(finalTrack);
      const touched = changes.changed.map((c) => c.id);
      hooks.onTracksChanged();
      hooks.onTrackUpdated(finalTrack, touched);
      patchJob(id, (j) => ({
        ...j,
        status: 'done',
        finishedAt: Date.now(),
        resultTrackId: finalTrack.id,
        resultTrackName: finalTrack.name,
        touchedLayerIds: touched,
        remainingIssues: remaining.length,
      }));
    } catch (e) {
      if (ac.signal.aborted) {
        patchJob(id, (j) => ({ ...j, status: 'cancelled', finishedAt: Date.now() }));
      } else {
        patchJob(id, (j) => ({ ...j, status: 'error', finishedAt: Date.now(), error: (e as Error).message }));
      }
    } finally {
      aborters.delete(id);
    }
  })();

  return id;
}

/** Start a background AI Merge (blend or style transfer) job. */
export function startMergeJob(mode: 'blend' | 'style', a: Track, b: Track, guidance: string): string {
  const id = uid();
  const ac = new AbortController();
  const agent = currentAgentLabel();
  const title = mode === 'blend' ? `Blending “${a.name}” & “${b.name}”` : `Style transfer: “${a.name}” → “${b.name}”`;

  addJob(
    {
      id,
      kind: 'merge',
      title,
      agent,
      status: 'running',
      startedAt: Date.now(),
      log: [{ type: 'status', text: 'Merging…' }],
    },
    ac,
  );

  const onProgress = (p: Progress) => patchJob(id, (j) => ({ ...j, log: [...j.log.slice(-60), p] }));

  void (async () => {
    try {
      const { track } = await aiMerge(mode, a, b, guidance, onProgress, ac.signal);
      await TrackStore.save(track);
      hooks.onTracksChanged();
      patchJob(id, (j) => ({
        ...j,
        status: 'done',
        finishedAt: Date.now(),
        resultTrackId: track.id,
        resultTrackName: track.name,
      }));
      hooks.onTrackCreated(track, 'merge');
    } catch (e) {
      if (ac.signal.aborted) {
        patchJob(id, (j) => ({ ...j, status: 'cancelled', finishedAt: Date.now() }));
      } else {
        patchJob(id, (j) => ({ ...j, status: 'error', finishedAt: Date.now(), error: (e as Error).message }));
      }
    } finally {
      aborters.delete(id);
    }
  })();

  return id;
}

/** Start a lifecycle-independent A/B Compare session (Claude Code vs Antigravity in parallel). */
export function startCompareSession(
  req: GenerateRequest,
  connection: ReturnType<typeof useConnection>,
) {
  stopCompareAll();
  const agyModelId = activeModel(connection) ?? connection.health?.antigravity.model;
  const agyLabel = connection.health?.antigravity.models.find((m) => m.id === agyModelId)?.label ?? agyModelId ?? 'default';
  const now = Date.now();
  const sessionId = uid();

  const slots: [CompareSlot, CompareSlot] = [
    {
      id: 'claude-code',
      title: 'Claude Code',
      subtitle: connection.health?.claudeCode.model || 'opus',
      busy: true,
      startedAt: now,
      log: [{ type: 'status', text: 'Composing…' }],
      track: null,
      error: null,
    },
    {
      id: 'antigravity',
      title: 'Antigravity',
      subtitle: agyLabel,
      busy: true,
      startedAt: now,
      log: [{ type: 'status', text: 'Composing…' }],
      track: null,
      error: null,
    },
  ];

  state = { ...state, compare: { id: sessionId, prompt: req.prompt, slots } };
  emit();

  const patchSlot = (id: CompareSlot['id'], fn: (s: CompareSlot) => CompareSlot) => {
    if (!state.compare || state.compare.id !== sessionId) return;
    state = {
      ...state,
      compare: {
        ...state.compare,
        slots: state.compare.slots.map((s) => (s.id === id ? fn(s) : s)) as [CompareSlot, CompareSlot],
      },
    };
    emit();
  };

  (['claude-code', 'antigravity'] as const).forEach((id) => {
    const ac = new AbortController();
    compareAborters.set(id, ac);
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
}

export function stopCompareOne(id: CompareSlot['id']) {
  compareAborters.get(id)?.abort();
  compareAborters.delete(id);
}

export function stopCompareAll() {
  stopCompareOne('claude-code');
  stopCompareOne('antigravity');
}

export function clearCompareSession() {
  stopCompareAll();
  state = { ...state, compare: null };
  emit();
}
