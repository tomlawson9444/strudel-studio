// One Strudel instance for the whole app. @strudel/web is a self-contained
// bundle, so every Strudel import must come from it (never @strudel/core etc.),
// or there would be two copies of the scheduler and sound registry.
import {
  initStrudel,
  samples,
  aliasBank,
  registerZZFXSounds,
  hush,
  renderPatternAudio,
  getAudioContext,
  getSuperdoughAudioController,
  superdough,
  initAudio,
  setDefaultAudioContext,
} from '@strudel/web';
// General MIDI instruments (strings, brass, choir, timpani…). vite.config.ts makes this
// package use the @strudel/web bundle, so there is still only one engine.
import { registerSoundfonts } from '@strudel/soundfonts';
import type { CustomSound, SamplePack } from '../../shared/samples';

const CDN = 'https://strudel.b-cdn.net';
const registeredPacks = new Set<string>();

/** Register user custom sounds and remote Strudel packs into Strudel's live soundMap. */
export async function registerCustomSamples(sounds: CustomSound[], packs: SamplePack[]): Promise<void> {
  await initEngine();
  await registerCustomSamplesDirect(sounds, packs);
}

async function registerCustomSamplesDirect(sounds: CustomSound[], packs: SamplePack[]): Promise<void> {
  if (sounds.length > 0) {
    const map: Record<string, string[]> = {};
    for (const s of sounds) {
      map[s.name] = s.files.map((f) => `/api/samples/files/${encodeURIComponent(f)}`);
    }
    await samples(map);
  }
  for (const p of packs) {
    if (registeredPacks.has(p.source)) continue;
    try {
      await samples(p.source);
      registeredPacks.add(p.source);
    } catch {
      // Ignore individual remote pack failures so the rest still load.
    }
  }
}

async function loadSavedCustomSamples(): Promise<void> {
  try {
    const res = await fetch('/api/samples');
    if (!res.ok) return;
    const data = (await res.json()) as { sounds?: CustomSound[]; packs?: SamplePack[] };
    await registerCustomSamplesDirect(data.sounds ?? [], data.packs ?? []);
  } catch {
    // Non-fatal when running without the sample server.
  }
}

type Repl = {
  evaluate: (code: string, autostart?: boolean) => Promise<unknown>;
  stop: () => void;
  scheduler: { cps: number };
};

let ready: Promise<Repl> | null = null;
let lastError: Error | null = null;
const errorListeners = new Set<(e: Error | null) => void>();

export function onEvalError(fn: (e: Error | null) => void) {
  errorListeners.add(fn);
  return () => errorListeners.delete(fn);
}
const emitError = (e: Error | null) => {
  lastError = e;
  errorListeners.forEach((fn) => fn(e));
};

/** Load Strudel and the same sample banks strudel.cc ships with. Safe to call many times. */
export function initEngine(): Promise<Repl> {
  if (!ready) {
    ready = initStrudel({
      // Workarounds for Strudel 1.4: webaudioRepl() calls setAudioContext(getAudioContext()),
      // which closes the context it is handed. Passing our own context avoids that. And the
      // scheduler clock must follow whichever context is current, because a WAV export
      // replaces the live context.
      audioContext: new AudioContext(),
      getTime: () => getAudioContext().currentTime,
      onEvalError: (e: Error) => emitError(e),
      prebake: () =>
        Promise.all([
          registerZZFXSounds(),
          registerSoundfonts(),
          samples('github:tidalcycles/dirt-samples'),
          samples(`${CDN}/piano.json`, `${CDN}/piano/`, { prebake: true }),
          samples(`${CDN}/vcsl.json`, `${CDN}/VCSL/`, { prebake: true }),
          samples(`${CDN}/tidal-drum-machines.json`, `${CDN}/tidal-drum-machines/machines/`, {
            prebake: true,
            tag: 'drum-machines',
          }),
          samples(`${CDN}/uzu-drumkit.json`, `${CDN}/uzu-drumkit/`, { prebake: true, tag: 'drum-machines' }),
          loadSavedCustomSamples(),
        ]).then(() => aliasBank(`${CDN}/tidal-drum-machines-alias.json`)),
    }) as Promise<Repl>;
  }
  return ready;
}

// What is playing right now (an id the caller chooses, e.g. a track id), for UI state.
let nowPlaying: { id: string; label: string } | null = null;
const playingListeners = new Set<(p: typeof nowPlaying) => void>();
export const getNowPlaying = () => nowPlaying;
export function onNowPlaying(fn: (p: typeof nowPlaying) => void) {
  playingListeners.add(fn);
  return () => {
    playingListeners.delete(fn);
  };
}
const setNowPlaying = (p: typeof nowPlaying) => {
  nowPlaying = p;
  playingListeners.forEach((fn) => fn(p));
};

/** Evaluate and start playing. Resolves to the error (if any) so callers can show it. */
export async function play(code: string, who?: { id: string; label: string }): Promise<Error | null> {
  const repl = await initEngine();
  emitError(null);
  await getAudioContext().resume?.();
  await repl.evaluate(code, true);
  if (who && who.id !== nowPlaying?.id) setNowPlaying(who);
  return lastError;
}

/** Current playback position in cycles (bars), or null when stopped. */
let replRef: Repl | null = null;
initEngine().then((r) => (replRef = r));
export function currentCycle(): number | null {
  const sch: any = replRef?.scheduler;
  if (!sch?.started) return null;
  try {
    return sch.now();
  } catch {
    return null;
  }
}

export async function stop() {
  await initEngine();
  hush();
  setNowPlaying(null);
}

let analyser: AnalyserNode | null = null;
let analyserGain: GainNode | null = null;

/** Side-tap AnalyserNode connected to Strudel's master output, for live visuals. */
export function getAnalyser(): AnalyserNode | null {
  try {
    const ctx = getAudioContext() as AudioContext | undefined;
    if (!ctx || ctx.state === 'closed') return null;
    const ctrl = getSuperdoughAudioController() as { output?: { destinationGain?: GainNode } } | undefined;
    const gain = ctrl?.output?.destinationGain;
    if (!gain || gain.context !== ctx) return null;
    if (analyser && analyserGain === gain) return analyser;
    analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.78;
    gain.connect(analyser);
    analyserGain = gain;
    return analyser;
  } catch {
    return null;
  }
}

const PITCHED_SYNTHS = new Set([
  'sine',
  'triangle',
  'square',
  'sawtooth',
  'supersaw',
  'pulse',
  'piano',
  'rhodes',
  'organ',
  'marimba',
  'vibraphone',
  'kalimba',
  'harp',
  'flute',
  'cello',
  'violin',
  'brass',
]);

/** Play a brief one-shot preview of a sound (or banked drum) without stopping current playback. */
export async function auditionSound(sound: string, bank?: string): Promise<void> {
  await initEngine();
  const ctx = getAudioContext() as AudioContext;
  await ctx.resume?.();
  const pitched =
    !bank &&
    (sound.startsWith('gm_') ||
      PITCHED_SYNTHS.has(sound) ||
      /piano|epiano|organ|guitar|bass|string|pad|lead|synth|bell|choir|brass|flute|sax|horn|harp|cello|violin|marimba|vibe/i.test(sound));
  const t0 = ctx.currentTime + 0.04;
  if (pitched) {
    const notes = ['c4', 'e4', 'g4'];
    await Promise.all(
      notes.map((note, i) => superdough({ s: sound, note, gain: 0.55 }, t0 + i * 0.13, 0.35)),
    );
  } else {
    await superdough({ s: sound, ...(bank ? { bank } : {}), gain: 0.75 }, t0, 0.45);
  }
}

/**
 * Render N cycles offline and return the WAV Blob without triggering a browser download.
 * Used to bundle multi-layer stems into a single ZIP.
 */
export async function renderWavBlob(code: string, cps: number, cycles: number): Promise<Blob> {
  const repl = await initEngine();
  hush();
  setNowPlaying(null);
  const pattern = await repl.evaluate(code, false);
  if (!pattern) throw lastError ?? new Error('Could not evaluate the layer');
  if (getAudioContext().state === 'closed') setDefaultAudioContext();

  let captured: Blob | null = null;
  const origCreateUrl = URL.createObjectURL.bind(URL);
  const origRevokeUrl = URL.revokeObjectURL.bind(URL);
  const origClick = HTMLAnchorElement.prototype.click;
  const CAPTURE_URL = 'blob:strudel-studio-stem-capture';

  URL.createObjectURL = ((obj: Blob | MediaSource) => {
    if (obj instanceof Blob && obj.type === 'audio/wav') {
      captured = obj;
      return CAPTURE_URL;
    }
    return origCreateUrl(obj);
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = ((url: string) => {
    if (url !== CAPTURE_URL) origRevokeUrl(url);
  }) as typeof URL.revokeObjectURL;
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
    if (this.href === CAPTURE_URL) return;
    return origClick.call(this);
  };

  try {
    await renderPatternAudio(pattern, cps, 0, cycles, 48000, 128, false, 'stem');
  } finally {
    URL.createObjectURL = origCreateUrl;
    URL.revokeObjectURL = origRevokeUrl;
    HTMLAnchorElement.prototype.click = origClick;
    analyser = null;
    analyserGain = null;
    await initAudio();
  }
  if (!captured) throw new Error('Could not capture rendered WAV audio.');
  return captured;
}

/**
 * Render N cycles offline to a WAV and download it. Uses Strudel's own
 * OfflineAudioContext renderer, so it runs faster than real time.
 * Strudel closes the live audio context to do this, so we rebuild it after.
 */
export async function renderWav(code: string, cps: number, cycles: number, name: string) {
  const repl = await initEngine();
  hush();
  setNowPlaying(null);
  // Evaluate without starting so we get the pattern object.
  const pattern = await repl.evaluate(code, false);
  if (!pattern) throw lastError ?? new Error('Could not evaluate the track');
  // Strudel's renderer closes the live context first and throws if it is already closed.
  if (getAudioContext().state === 'closed') setDefaultAudioContext();
  try {
    await renderPatternAudio(pattern, cps, 0, cycles, 48000, 128, false, name);
  } finally {
    // Strudel nulls the context after an export; make a fresh live one.
    analyser = null;
    analyserGain = null;
    await initAudio();
  }
}

// Read-only hook for the browser tests (tests/e2e).
(globalThis as any).__studio = { currentCycle };
