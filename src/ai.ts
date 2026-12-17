// The AI workflows. Every result is dry-run in the real Strudel engine and
// sent back to the selected AI agent for repair if anything fails, before the user hears it.
import { callAi, type CallAiOptions, type Progress } from './api';
import { activeAgentName, activeModel, activeProvider } from './connection';
import { refreshSamples } from './samples';
import { validateLayers, loadedSounds, type LayerIssue } from './strudel/validate';
import type { CustomSound } from '../shared/samples';
import {
  trackForAi,
  trackFromAi,
  uid,
  type AiMerge,
  type AiPatch,
  type AiPromptImprove,
  type AiRepair,
  type AiTrack,
  type Layer,
  type Track,
} from '../shared/track';

import { applyPatch, describeChanges } from './patch';
export { applyPatch };

const MAX_REPAIRS = 2;
type OnProgress = (p: Progress) => void;

export interface AiCallOpts extends CallAiOptions {
  agentLabel?: string;
}

export interface AiOutcome {
  track: Track;
  repaired: string[];
  remaining: LayerIssue[];
}

export function currentAgentLabel(opts?: AiCallOpts): string {
  if (opts?.agentLabel) return opts.agentLabel;
  const p = opts?.provider ?? activeProvider();
  if (p === 'antigravity') {
    const m = opts?.model ?? activeModel();
    return m ? `Antigravity · ${m}` : 'Antigravity';
  }
  if (p === 'claude-code') return 'Claude Code';
  if (p === 'api') return 'Claude API';
  return activeAgentName();
}

/** Sound names close to the ones that failed, plus bank names, to help the AI pick real sounds. */
async function soundHints(issues: LayerIssue[]): Promise<string[]> {
  if (!issues.some((i) => i.message.startsWith('Unknown sound'))) return [];
  const all = await loadedSounds();
  const banks = new Set<string>();
  const plain: string[] = [];
  for (const s of all) {
    const i = s.indexOf('_');
    if (i > 0) banks.add(s.slice(0, i));
    else plain.push(s);
  }
  return [...plain, ...[...banks].map((b) => `bank:${b}`)].slice(0, 1500);
}

/** Validate, and loop with the AI agent until clean (or out of retries). */
export async function validateAndRepair(
  track: Track,
  onProgress?: OnProgress,
  signal?: AbortSignal,
  opts?: AiCallOpts,
): Promise<AiOutcome> {
  let t = track;
  const repaired = new Set<string>();
  for (let attempt = 0; ; attempt++) {
    onProgress?.({ type: 'status', text: attempt ? 'Re-checking the fixed layers…' : 'Checking every layer in the engine…' });
    const issues = await validateLayers(t.layers, t.formBars);
    if (!issues.length || attempt >= MAX_REPAIRS) return { track: t, repaired: [...repaired], remaining: issues };
    onProgress?.({ type: 'status', text: `Fixing ${new Set(issues.map((i) => i.layerId)).size} layer(s): ${issues[0].message}` });
    const fix = await callAi<AiRepair>(
      '/api/repair',
      { track: trackForAi(t), issues, soundHints: await soundHints(issues) },
      onProgress,
      signal,
      opts,
    );
    t = {
      ...t,
      layers: t.layers.map((l) => {
        const f = fix.layers.find((x) => x.layerId === l.id);
        if (!f || !f.code.trim()) return l;
        repaired.add(l.name);
        return { ...l, code: f.code.trim() };
      }),
    };
  }
}

export interface GenerateRequest {
  prompt: string;
  genre?: string;
  bpm?: number;
  key?: string;
  mood?: string;
  complexity?: 'simple' | 'medium' | 'rich';
}

export interface ImprovePromptRequest {
  prompt: string;
  mode: 'compose' | 'edit';
  genre?: string;
  bpm?: number;
  key?: string;
  mood?: string;
  complexity?: 'simple' | 'medium' | 'rich';
  track?: { name: string; bpm: number; key: string; layers: string[] };
}

export async function improvePrompt(
  req: ImprovePromptRequest,
  onProgress?: OnProgress,
  signal?: AbortSignal,
): Promise<AiPromptImprove> {
  return callAi<AiPromptImprove>('/api/improve-prompt', req, onProgress, signal);
}

export async function discoverWebSounds(
  req: Pick<GenerateRequest, 'prompt' | 'genre' | 'bpm' | 'key' | 'mood'>,
  onProgress?: OnProgress,
  signal?: AbortSignal,
  opts?: AiCallOpts,
): Promise<{ added: CustomSound[]; searched: number }> {
  const res = await callAi<{ added: CustomSound[]; searched: number }>('/api/samples/ai-discover', req, onProgress, signal, opts);
  if (res.added.length > 0) await refreshSamples();
  return res;
}

export async function generateTrack(
  req: GenerateRequest,
  onProgress?: OnProgress,
  signal?: AbortSignal,
  opts?: AiCallOpts,
): Promise<AiOutcome> {
  const agent = currentAgentLabel(opts);
  const ai = await callAi<AiTrack>('/api/generate', req, onProgress, signal, opts);
  return validateAndRepair(trackFromAi(ai, req.prompt, agent), onProgress, signal, opts);
}

/** `label`: what to show in the conversation, when the instruction sent to the AI is longer. */
export async function editTrack(
  t: Track,
  instruction: string,
  onProgress?: OnProgress,
  signal?: AbortSignal,
  label?: string,
  opts?: AiCallOpts,
) {
  const agent = currentAgentLabel(opts);
  const history = t.chat.slice(-8).map(({ role, text }) => ({ role, text }));
  const patch = await callAi<AiPatch>('/api/edit', { track: trackForAi(t), instruction, history }, onProgress, signal, opts);
  const now = Date.now();
  const next = applyPatch(t, patch);
  next.chat = [...t.chat, { role: 'user', text: label ?? instruction, at: now }, { role: 'ai', text: patch.notes, at: now, agent }];
  const out = await validateAndRepair(next, onProgress, signal, opts);
  const changes = {
    ...describeChanges(t, out.track),
    ...(out.repaired.length ? { fixed: out.repaired } : {}),
    ...(out.remaining.length ? { problems: out.remaining.length } : {}),
  };
  const turns = out.track.chat;
  out.track.chat = [...turns.slice(0, -1), { ...turns[turns.length - 1], changes }];
  return { ...out, patch, changes, agent };
}

/** Targeted single-layer AI tweak: modifies only the specified layer while leaving the rest untouched. */
export async function tweakLayer(
  t: Track,
  layer: Layer,
  instruction: string,
  onProgress?: OnProgress,
  signal?: AbortSignal,
) {
  const focused = [
    `Focus ONLY on the single layer "${layer.name}" (layerId: "${layer.id}", role: "${layer.role}").`,
    `Return a patch that ONLY updates layerId "${layer.id}". Do NOT add, remove, or change any other layer, and keep the track bpm, key, and formBars unchanged unless the request explicitly asks otherwise.`,
    `Requested change for "${layer.name}": ${instruction}`,
  ].join('\n');
  return editTrack(t, focused, onProgress, signal, `[${layer.name}] ${instruction}`);
}

export async function aiMerge(
  mode: 'blend' | 'style',
  a: Track,
  b: Track,
  guidance: string,
  onProgress?: OnProgress,
  signal?: AbortSignal,
  opts?: AiCallOpts,
) {
  const agent = currentAgentLabel(opts);
  const res = await callAi<AiMerge>('/api/merge', { mode, a: trackForAi(a), b: trackForAi(b), guidance }, onProgress, signal, opts);
  const label = mode === 'blend' ? 'AI blend' : 'style transfer';
  const t = trackFromAi(res, undefined, agent);
  const now = Date.now();
  t.chat = [
    {
      role: 'ai',
      text: `${label}: ${res.notes}\nFrom “${a.name}”: ${res.fromA}\nFrom “${b.name}”: ${res.fromB}`,
      at: now,
      agent,
    },
  ];
  t.parents = [
    { id: a.id, name: a.name, mode: label },
    { id: b.id, name: b.name, mode: label },
  ];
  t.id = uid();
  return validateAndRepair(t, onProgress, signal, opts);
}
