// Estimates AI data-center cooling water consumption from real token usage returned by
// Claude Code, Antigravity, and the Claude API, with playful real-world comparisons.
import { useSyncExternalStore } from 'react';

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  estimated?: boolean;
}

export interface WaterBucket {
  ml: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  byProvider: Record<string, { ml: number; calls: number }>;
}

interface PersistedWater {
  date: string;
  today: WaterBucket;
  allTime: WaterBucket;
}

export interface WaterStats {
  session: WaterBucket;
  today: WaterBucket;
  allTime: WaterBucket;
}

// Transparent cooling-water estimate coefficients (mL per token):
// - Active decode (output + thinking) tokens carry the heaviest GPU compute load (~0.015 mL/token).
// - Non-cached input prefill tokens (~0.002 mL/token).
// - Cached input reads (~0.0003 mL/token).
export const ML_PER_OUTPUT_TOKEN = 0.015;
export const ML_PER_INPUT_TOKEN = 0.002;
export const ML_PER_CACHE_TOKEN = 0.0003;

export function estimateWaterMl(u: TokenUsage): number {
  const activeOut = Math.max(0, u.outputTokens) + Math.max(0, u.thinkingTokens);
  const input = Math.max(0, u.inputTokens);
  const cache = Math.max(0, u.cacheReadTokens);
  return activeOut * ML_PER_OUTPUT_TOKEN + input * ML_PER_INPUT_TOKEN + cache * ML_PER_CACHE_TOKEN;
}

export function formatWater(ml: number): string {
  if (ml <= 0) return '0 mL';
  if (ml < 10) return `${ml.toFixed(1)} mL`;
  if (ml < 1000) return `${Math.round(ml)} mL`;
  const litres = ml / 1000;
  if (litres < 10) return `${litres.toFixed(2)} L`;
  if (litres < 100) return `${litres.toFixed(1)} L`;
  return `${Math.round(litres).toLocaleString()} L`;
}

const fmtQty = (n: number) => (n < 10 ? n.toFixed(1).replace(/\.0$/, '') : Math.round(n).toLocaleString());

/** Funny escalating real-world comparison for the given water volume in millilitres. */
export function waterQuip(ml: number): { headline: string; sub: string } {
  if (ml <= 0.05) {
    return { headline: 'Bone dry — not a single drop used yet.', sub: 'Compose or edit a track to start tracking AI water use.' };
  }
  if (ml < 5) {
    const drops = Math.max(1, Math.round(ml * 20));
    return { headline: `About ${drops} raindrops of cooling water.`, sub: 'Barely enough to hydrate a tiny studio succulent.' };
  }
  if (ml < 30) {
    const tsp = ml / 5;
    return { headline: `You could have filled ${fmtQty(tsp)} teaspoons of water.`, sub: 'Roughly one fancy olive-oil drizzle.' };
  }
  if (ml < 120) {
    const shots = ml / 30;
    return { headline: `You could have pulled ${fmtQty(shots)} espresso shots.`, sub: 'Keeping both you and the GPUs caffeinated.' };
  }
  if (ml < 500) {
    const mugs = ml / 250;
    return { headline: `You could have brewed ${fmtQty(mugs)} mugs of tea.`, sub: 'Put the kettle on while the bassline drops.' };
  }
  if (ml < 2_000) {
    const bottles = ml / 750;
    return { headline: `You could have filled ${fmtQty(bottles)} reusable water bottles.`, sub: 'Remember to hydrate yourself too!' };
  }
  if (ml < 10_000) {
    const kettles = ml / 1_700;
    return { headline: `You could have boiled ${fmtQty(kettles)} full kettles.`, sub: 'Enough tea for an entire studio band.' };
  }
  if (ml < 150_000) {
    const jugs = ml / 10_000;
    return {
      headline: `You could have filled ${fmtQty(jugs)} ten-litre jugs of water!`,
      sub: 'Heavy composing session — those servers are thirsty.',
    };
  }
  if (ml < 2_500_000) {
    const tubs = ml / 150_000;
    return { headline: `You could have drawn ${fmtQty(tubs)} full bathtubs!`, sub: 'Rubber duck not included.' };
  }
  if (ml < 2_500_000_000) {
    const pct = (ml / 2_500_000_000) * 100;
    const hottubs = ml / 1_500_000;
    return {
      headline: `That’s ${fmtQty(hottubs)} hot tubs (${pct.toFixed(2)}% of an Olympic swimming pool)!`,
      sub: 'Certified stadium-tour levels of synthesis.',
    };
  }
  const pools = ml / 2_500_000_000;
  return {
    headline: `You could fill ${fmtQty(pools)} Olympic swimming pools!`,
    sub: 'Michael Phelps is currently swimming laps in your basslines.',
  };
}

export interface WaterEquivalent {
  label: string;
  value: string;
}

export function waterEquivalents(ml: number): WaterEquivalent[] {
  const fmtSmall = (n: number) => {
    if (n === 0) return '0';
    if (n < 0.001) return '<0.001';
    if (n < 0.1) return n.toFixed(3);
    if (n < 10) return n.toFixed(2).replace(/\.?0+$/, '');
    return Math.round(n).toLocaleString();
  };
  return [
    { label: 'Espresso shots (30 mL)', value: fmtSmall(ml / 30) },
    { label: 'Cups of tea (250 mL)', value: fmtSmall(ml / 250) },
    { label: '10-litre water jugs', value: fmtSmall(ml / 10_000) },
    { label: 'Bathtubs (150 L)', value: fmtSmall(ml / 150_000) },
    { label: 'Olympic pools (2.5M L)', value: ml === 0 ? '0' : (ml / 2_500_000_000).toFixed(6) },
  ];
}

const emptyBucket = (): WaterBucket => ({
  ml: 0,
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  thinkingTokens: 0,
  cacheReadTokens: 0,
  byProvider: {},
});

const localDateKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const STORAGE_KEY = 'studio:water:v1';

function loadPersisted(): PersistedWater {
  const todayKey = localDateKey();
  if (typeof localStorage === 'undefined') {
    return { date: todayKey, today: emptyBucket(), allTime: emptyBucket() };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedWater>;
      const allTime = { ...emptyBucket(), ...(parsed.allTime ?? {}) };
      const today = parsed.date === todayKey ? { ...emptyBucket(), ...(parsed.today ?? {}) } : emptyBucket();
      return { date: todayKey, today, allTime };
    }
  } catch {
    // Ignore malformed storage.
  }
  return { date: todayKey, today: emptyBucket(), allTime: emptyBucket() };
}

function savePersisted(p: PersistedWater) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  } catch {
    // Ignore storage quota errors.
  }
}

let persisted = loadPersisted();
let session = emptyBucket();
let snapshot: WaterStats = { session, today: persisted.today, allTime: persisted.allTime };
const subs = new Set<() => void>();

function emit() {
  snapshot = { session, today: persisted.today, allTime: persisted.allTime };
  subs.forEach((f) => f());
}

function addToBucket(b: WaterBucket, provider: string, u: TokenUsage, ml: number): WaterBucket {
  const prev = b.byProvider[provider] ?? { ml: 0, calls: 0 };
  return {
    ml: b.ml + ml,
    calls: b.calls + 1,
    inputTokens: b.inputTokens + Math.max(0, u.inputTokens),
    outputTokens: b.outputTokens + Math.max(0, u.outputTokens),
    thinkingTokens: b.thinkingTokens + Math.max(0, u.thinkingTokens),
    cacheReadTokens: b.cacheReadTokens + Math.max(0, u.cacheReadTokens),
    byProvider: {
      ...b.byProvider,
      [provider]: { ml: prev.ml + ml, calls: prev.calls + 1 },
    },
  };
}

/** Record token usage from a completed AI call into Session, Today, and All-Time water buckets. */
export function recordUsage(provider: string, u: TokenUsage) {
  const todayKey = localDateKey();
  if (persisted.date !== todayKey) {
    persisted = { date: todayKey, today: emptyBucket(), allTime: persisted.allTime };
  }
  const ml = estimateWaterMl(u);
  session = addToBucket(session, provider, u, ml);
  persisted = {
    date: todayKey,
    today: addToBucket(persisted.today, provider, u, ml),
    allTime: addToBucket(persisted.allTime, provider, u, ml),
  };
  savePersisted(persisted);
  emit();
}

export function resetWater(scope: 'session' | 'today' | 'all') {
  const todayKey = localDateKey();
  if (scope === 'session') {
    session = emptyBucket();
  } else if (scope === 'today') {
    persisted = { date: todayKey, today: emptyBucket(), allTime: persisted.allTime };
    savePersisted(persisted);
  } else {
    session = emptyBucket();
    persisted = { date: todayKey, today: emptyBucket(), allTime: emptyBucket() };
    savePersisted(persisted);
  }
  emit();
}

export const useWaterStats = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => snapshot,
  );
