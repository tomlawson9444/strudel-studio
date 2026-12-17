// Shared between the browser and the server: the track data model and the
// schemas Claude's structured output must match.
import { z } from 'zod';

export const ROLES = ['drums', 'bass', 'chords', 'lead', 'pad', 'fx', 'other', 'raw'] as const;
export type Role = (typeof ROLES)[number];

/** What Claude writes for one layer. Kept flat and all-required for structured outputs. */
export const AiLayerSchema = z.object({
  name: z.string().describe('Short human name, e.g. "Kick + hats"'),
  role: z.enum(ROLES),
  code: z
    .string()
    .describe('ONE Strudel pattern expression, no semicolons, no setcps, no stack() of the whole track'),
});

/** The composer's brief to itself, written before any code (fields are generated in order). */
export const AiPlanSchema = z.object({
  reference: z.string().describe('What the request evokes (genre, film, composer, artist, era) and the 3 to 5 traits that make it recognisable'),
  instrumentation: z.string().describe('The instruments chosen from the sound list for each part, and why they fit'),
  groove: z.string().describe('Tempo, feel (straight, swung, 6/8, half-time) and the main rhythms'),
  harmony: z.string().describe('Key, mode, chord progression and the main motif or theme'),
  form: z.string().describe('The sections across formBars bars and what changes in each (entrances, dynamics, climax)'),
});
export type AiPlan = z.infer<typeof AiPlanSchema>;

export const AiTrackSchema = z.object({
  plan: AiPlanSchema,
  name: z.string(),
  bpm: z.number().describe('Tempo in beats per minute; one Strudel cycle = one 4/4 bar'),
  key: z.string().describe('e.g. "C minor", or "none" for unpitched tracks'),
  tags: z.array(z.string()),
  formBars: z.number().describe('Length of the whole form in bars (8, 16 or 32); every layer repeats exactly over this length'),
  layers: z.array(AiLayerSchema),
  notes: z.string().describe('Two or three plain sentences to the person on what was made and how it captures the request'),
});
export type AiTrack = z.infer<typeof AiTrackSchema>;

/** Chat edits come back as a patch so the UI can show a per-layer diff. */
export const AiPatchSchema = z.object({
  approach: z.string().describe('Before changing code: what the request means musically for this track and how the changes achieve it while keeping its style'),
  bpm: z.number().describe('New tempo, or the current one if unchanged'),
  key: z.string(),
  formBars: z.number().describe('Length of the form in bars after the change (every layer repeats exactly over it); the current length if unchanged'),
  changes: z.array(
    z.object({
      op: z.enum(['update', 'add', 'remove']),
      layerId: z.string().describe('Existing layer id for update/remove; "" for add'),
      name: z.string(),
      role: z.enum(ROLES),
      code: z.string().describe('Full new code for update/add; "" for remove'),
    }),
  ),
  notes: z.string(),
});
export type AiPatch = z.infer<typeof AiPatchSchema>;

export const AiRepairSchema = z.object({
  layers: z.array(z.object({ layerId: z.string(), code: z.string() })),
  notes: z.string(),
});
export type AiRepair = z.infer<typeof AiRepairSchema>;

export const AiMergeSchema = AiTrackSchema.extend({
  fromA: z.string().describe('What was taken or kept from track A'),
  fromB: z.string().describe('What was taken or kept from track B'),
});
export type AiMerge = z.infer<typeof AiMergeSchema>;

export const AiPromptImproveSchema = z.object({
  improved: z.string().describe('The upgraded musical prompt, concise and vivid (2 to 4 sentences), ready to send'),
  changes: z.string().describe('One short sentence explaining what musical details were clarified or enriched'),
  suggestedBpm: z.number().describe('Suggested tempo in BPM (40 to 220), or 0 if not applicable'),
  suggestedKey: z.string().describe('Suggested musical key (e.g. "A minor"), or "" if not applicable'),
  suggestedGenre: z.string().describe('Short genre label, or "" if not applicable'),
});
export type AiPromptImprove = z.infer<typeof AiPromptImproveSchema>;

export const AiWebSoundPlanSchema = z.object({
  searches: z
    .array(
      z.object({
        query: z.string().describe('Short 2 to 4 word audio search query (e.g. "funk drum break", "rain thunder", "synth pad")'),
        name: z.string().describe('Short lowercase Strudel sound name (letters, digits, underscore), e.g. "rain_bed"'),
        kind: z.enum(['oneshot', 'loop', 'melodic', 'fx']),
        bars: z.number().describe('Expected loop length in bars (e.g. 2 or 4) for loops, or 0 for oneshots/fx'),
        reason: z.string().describe('Short description of what this sound brings to the track'),
      }),
    )
    .max(3),
});
export type AiWebSoundPlan = z.infer<typeof AiWebSoundPlanSchema>;

export interface LayerFx {
  /** Low-pass filter cutoff in Hz (e.g. 200..12000). */
  lpf?: number;
  /** Reverb amount (0..1). */
  room?: number;
  /** Stereo pan (0 = left, 0.5 = center, 1 = right). */
  pan?: number;
}

export interface Layer {
  id: string;
  name: string;
  role: Role;
  code: string;
  gain: number;
  muted: boolean;
  solo: boolean;
  fx?: LayerFx;
}

export interface LayerSnippet {
  id: string;
  name: string;
  role: Role;
  code: string;
  fx?: LayerFx;
  savedAt: number;
}

export interface Section {
  id: string;
  name: string;
  bars: number;
  /** Layer ids playing in this section. */
  layerIds: string[];
}

/** What an AI change did to the track, for the conversation and for highlighting lanes. */
export interface TrackChanges {
  added: { id: string; name: string }[];
  changed: { id: string; name: string }[];
  removed: string[];
  bpm?: [number, number];
  key?: [string, string];
  bars?: [number, number];
  /** Layers the automatic check had to fix, and problems still left after it. */
  fixed?: string[];
  problems?: number;
}

export interface ChatTurn {
  role: 'user' | 'ai';
  text: string;
  at: number;
  agent?: string;
  changes?: TrackChanges;
}

export interface Track {
  schemaVersion: 1;
  id: string;
  name: string;
  bpm: number;
  key: string;
  tags: string[];
  layers: Layer[];
  arrangement?: Section[];
  /** Musical plan for the track, kept so later edits stay in style. */
  brief?: AiPlan;
  /** Length of the track's form in bars (one full pass of every layer). */
  formBars?: number;
  /** Master level, multiplied into every layer's level (default 1). */
  master?: number;
  /** Which AI agent generated this track, if any. */
  agent?: string;
  /** When set, this code is played and exported verbatim instead of the layers. */
  rawCode?: string;
  chat: ChatTurn[];
  parents?: { id: string; name: string; mode: string }[];
  createdAt: number;
  updatedAt: number;
}

export const uid = () => Math.random().toString(36).slice(2, 10);

export function layerFromAi(l: z.infer<typeof AiLayerSchema>): Layer {
  return { id: uid(), name: l.name, role: l.role, code: l.code.trim(), gain: 1, muted: false, solo: false };
}

export function trackFromAi(ai: AiTrack, prompt?: string, agent?: string): Track {
  const now = Date.now();
  const chat: ChatTurn[] = [];
  if (prompt) chat.push({ role: 'user', text: prompt, at: now });
  chat.push({ role: 'ai', text: ai.notes, at: now, ...(agent ? { agent } : {}) });
  const plan = ai.plan;
  return {
    schemaVersion: 1,
    id: uid(),
    name: ai.name,
    bpm: ai.bpm,
    key: ai.key,
    tags: ai.tags,
    layers: ai.layers.map(layerFromAi),
    ...(plan ? { brief: plan } : {}),
    ...(ai.formBars > 0 ? { formBars: Math.round(ai.formBars) } : {}),
    ...(agent ? { agent } : {}),
    chat,
    createdAt: now,
    updatedAt: now,
  };
}

/** The compact view of a track sent to Claude (ids kept so patches can refer to layers). */
export function trackForAi(t: Track) {
  return {
    name: t.name,
    bpm: t.bpm,
    key: t.key,
    tags: t.tags,
    ...(t.brief ? { brief: t.brief } : {}),
    ...(t.formBars ? { formBars: t.formBars } : {}),
    layers: t.layers.map(({ id, name, role, code, gain, muted }) => ({ id, name, role, code, gain, muted })),
    ...(t.rawCode ? { rawCode: t.rawCode } : {}),
  };
}
