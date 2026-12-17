// How the app reaches an AI agent: Claude Code, Antigravity (`agy`), Claude API,
// OpenAI API, Gemini API, or local Ollama. Selection is remembered in this browser.
import { useSyncExternalStore } from 'react';

export type Provider = 'claude-code' | 'antigravity' | 'api' | 'openai' | 'gemini' | 'ollama';

export interface AgyModel {
  id: string;
  label: string;
}

export interface Health {
  api: { credentials: boolean; model: string };
  claudeCode: {
    installed: boolean;
    loggedIn: boolean;
    plan?: string;
    method?: string;
    model: string;
    signIn?: { url?: string; startedAt: number; error?: string };
  };
  antigravity: {
    installed: boolean;
    loggedIn: boolean;
    model: string;
    models: AgyModel[];
    error?: string;
  };
  openai: { credentials: boolean; model: string };
  gemini: { credentials: boolean; model: string };
  ollama: { running: boolean; host: string; model: string; models: string[] };
}

interface State {
  serverUp: boolean | null;
  health: Health | null;
  /** What the user picked; 'none' means they disconnected. */
  chosen: Provider | 'none' | null;
  agyModel: string | null;
  ollamaModel: string | null;
  signingIn: boolean;
  signInError: string | null;
}

const KEY = 'studio:provider';
const AGY_MODEL_KEY = 'studio:agy-model';
const OLLAMA_MODEL_KEY = 'studio:ollama-model';
const VALID_PROVIDERS = new Set(['claude-code', 'antigravity', 'api', 'openai', 'gemini', 'ollama', 'none']);

const readChosen = (): State['chosen'] => {
  const v = localStorage.getItem(KEY);
  return v && VALID_PROVIDERS.has(v) ? (v as State['chosen']) : null;
};

let state: State = {
  serverUp: null,
  health: null,
  chosen: readChosen(),
  agyModel: localStorage.getItem(AGY_MODEL_KEY) || null,
  ollamaModel: localStorage.getItem(OLLAMA_MODEL_KEY) || null,
  signingIn: false,
  signInError: null,
};
const subs = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  subs.forEach((f) => f());
};

export const useConnection = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => state,
  );

/** The way requests go right now, or null when no AI agent is connected. */
export function activeProvider(s: State = state): Provider | null {
  const h = s.health;
  if (!h || !s.serverUp) return null;
  if (s.chosen === 'none') return null;
  if (s.chosen === 'claude-code') return h.claudeCode.loggedIn ? 'claude-code' : null;
  if (s.chosen === 'antigravity') return h.antigravity.loggedIn ? 'antigravity' : null;
  if (s.chosen === 'api') return h.api.credentials ? 'api' : null;
  if (s.chosen === 'openai') return h.openai.credentials ? 'openai' : null;
  if (s.chosen === 'gemini') return h.gemini.credentials ? 'gemini' : null;
  if (s.chosen === 'ollama') return h.ollama.running && h.ollama.models.length > 0 ? 'ollama' : null;
  // Nothing picked yet: an API key configured on the server is used automatically.
  if (h.api.credentials) return 'api';
  if (h.openai.credentials) return 'openai';
  if (h.gemini.credentials) return 'gemini';
  return null;
}

/** Optional model header for the active agent. */
export function activeModel(s: State = state): string | undefined {
  const p = activeProvider(s);
  if (p === 'antigravity') {
    const agy = s.health?.antigravity;
    if (s.agyModel && (!agy?.models.length || agy.models.some((m) => m.id === s.agyModel))) return s.agyModel;
    return agy?.model || undefined;
  }
  if (p === 'ollama') {
    const ol = s.health?.ollama;
    if (s.ollamaModel && (!ol?.models.length || ol.models.includes(s.ollamaModel))) return s.ollamaModel;
    return ol?.model || undefined;
  }
  return undefined;
}

/** Human-friendly label for the currently selected agent. */
export function activeAgentName(s: State = state): string {
  const p = activeProvider(s);
  if (p === 'antigravity') return 'Antigravity';
  if (p === 'claude-code') return 'Claude Code';
  if (p === 'api') return 'Claude';
  if (p === 'openai') return 'OpenAI';
  if (p === 'gemini') return 'Gemini';
  if (p === 'ollama') return 'Ollama';
  return 'AI';
}

export async function refreshHealth(fresh = false): Promise<Health | null> {
  try {
    const r = await fetch(`/api/health${fresh ? '?fresh=1' : ''}`);
    const h = (await r.json()) as Partial<Health> & { credentials?: boolean; model?: string };
    const health: Health = {
      api: h.api ?? { credentials: !!h.credentials, model: h.model ?? '' },
      claudeCode: h.claudeCode ?? { installed: false, loggedIn: false, model: '' },
      antigravity: h.antigravity ?? { installed: false, loggedIn: false, model: '', models: [] },
      openai: h.openai ?? { credentials: false, model: '' },
      gemini: h.gemini ?? { credentials: false, model: '' },
      ollama: h.ollama ?? { running: false, host: 'http://127.0.0.1:11434', model: '', models: [] },
    };
    set({ serverUp: true, health });
    return health;
  } catch {
    set({ serverUp: false });
    return null;
  }
}

const choose = (p: State['chosen']) => {
  if (p) localStorage.setItem(KEY, p);
  else localStorage.removeItem(KEY);
  set({ chosen: p, signInError: null });
};

let poll: ReturnType<typeof setInterval> | undefined;
const stopPolling = () => {
  clearInterval(poll);
  poll = undefined;
};

/**
 * Connect to Claude Code. If Claude Code is already signed in this connects at once;
 * otherwise it starts Claude's browser sign-in and waits for it to finish.
 */
export async function signInWithClaude() {
  set({ signInError: null });
  const h = await refreshHealth(true);
  if (!h) return set({ signInError: 'The Strudel Studio server is not running. Start it with npm run dev.' });
  if (!h.claudeCode.installed) return set({ signInError: 'Claude Code is not installed on this computer.' });
  if (h.claudeCode.loggedIn) return choose('claude-code');

  set({ signingIn: true });
  try {
    await fetch('/api/signin', { method: 'POST' });
  } catch {
    return set({ signingIn: false, signInError: 'Could not start the sign-in.' });
  }
  await refreshHealth(true);
  const started = Date.now();
  stopPolling();
  poll = setInterval(async () => {
    const now = await refreshHealth(true);
    if (now?.claudeCode.loggedIn) {
      stopPolling();
      set({ signingIn: false });
      choose('claude-code');
    } else if (now?.claudeCode.signIn?.error || Date.now() - started > 5 * 60_000) {
      stopPolling();
      set({ signingIn: false, signInError: now?.claudeCode.signIn?.error || 'Sign-in timed out. Try again.' });
    }
  }, 2000);
}

export async function cancelSignIn() {
  stopPolling();
  set({ signingIn: false });
  await fetch('/api/signin/cancel', { method: 'POST' }).catch(() => {});
}

export function selectClaudeCode() {
  if (state.health?.claudeCode.loggedIn) {
    choose('claude-code');
    return;
  }
  void signInWithClaude();
}

export function selectAntigravity() {
  if (state.health?.antigravity.loggedIn) choose('antigravity');
}

export function setAgyModel(model: string) {
  if (model) localStorage.setItem(AGY_MODEL_KEY, model);
  else localStorage.removeItem(AGY_MODEL_KEY);
  set({ agyModel: model || null });
}

export function setOllamaModel(model: string) {
  if (model) localStorage.setItem(OLLAMA_MODEL_KEY, model);
  else localStorage.removeItem(OLLAMA_MODEL_KEY);
  set({ ollamaModel: model || null });
}

export const useApiKey = () => choose('api');
export const selectOpenAi = () => choose('openai');
export const selectGemini = () => choose('gemini');
export const selectOllama = () => choose('ollama');
export const disconnect = () => choose('none');
