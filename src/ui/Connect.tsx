import { useEffect, useRef, useState } from 'react';
import {
  activeModel,
  activeProvider,
  cancelSignIn,
  disconnect,
  refreshHealth,
  selectAntigravity,
  selectClaudeCode,
  selectGemini,
  selectOllama,
  selectOpenAi,
  setAgyModel,
  setOllamaModel,
  signInWithClaude,
  useApiKey,
  useConnection,
} from '../connection';

const planName = (p?: string) => (p ? `Claude ${p.charAt(0).toUpperCase()}${p.slice(1)}` : 'your Claude account');

/** The top-right header control: switch directly between Claude Code and Antigravity, or open agent settings. */
export function Connect() {
  const c = useConnection();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const provider = activeProvider(c);
  const cc = c.health?.claudeCode;
  const agy = c.health?.antigravity;
  const currentAgyModelId = activeModel(c) ?? agy?.model;
  const currentAgyModelLabel = agy?.models.find((m) => m.id === currentAgyModelId)?.label ?? currentAgyModelId ?? 'default model';

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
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

  if (c.serverUp === null) return null;
  if (c.serverUp === false) return <span className="ai-status off">AI offline: start the server with npm run dev</span>;

  const extraProviderLabel =
    provider === 'api'
      ? 'Claude API'
      : provider === 'openai'
        ? 'OpenAI'
        : provider === 'gemini'
          ? 'Gemini'
          : provider === 'ollama'
            ? 'Ollama'
            : null;

  return (
    <div className="connect" ref={box}>
      <div className="agent-switch" role="group" aria-label="AI agent">
        <button
          type="button"
          className={`agent-btn ${provider === 'claude-code' ? 'on' : ''}`}
          aria-pressed={provider === 'claude-code'}
          title={cc?.loggedIn ? `Use Claude Code (${planName(cc.plan)})` : 'Sign in with Claude Code'}
          onClick={() => {
            if (cc?.loggedIn) {
              selectClaudeCode();
            } else {
              setOpen(true);
              if (!c.signingIn) void signInWithClaude();
            }
          }}
        >
          <span className={`agent-dot ${provider === 'claude-code' ? 'active' : cc?.loggedIn ? 'ready' : 'off'}`} aria-hidden="true" />
          <span>{c.signingIn ? 'Signing in…' : 'Claude Code'}</span>
        </button>

        <button
          type="button"
          className={`agent-btn ${provider === 'antigravity' ? 'on' : ''}`}
          aria-pressed={provider === 'antigravity'}
          title={
            agy?.loggedIn
              ? `Use Antigravity (${currentAgyModelLabel})`
              : agy?.installed
                ? 'Antigravity CLI is not signed in'
                : 'Antigravity CLI is not installed'
          }
          onClick={() => {
            if (agy?.loggedIn) {
              selectAntigravity();
            } else {
              setOpen(true);
              void refreshHealth(true);
            }
          }}
        >
          <span className={`agent-dot ${provider === 'antigravity' ? 'active' : agy?.loggedIn ? 'ready' : 'off'}`} aria-hidden="true" />
          <span>Antigravity</span>
        </button>

        <button
          type="button"
          className={`agent-more ${open ? 'open' : ''} ${extraProviderLabel ? 'on' : ''}`}
          aria-label="AI agent settings"
          aria-expanded={open}
          title="Agent details, models, API keys and Ollama"
          onClick={() => {
            const next = !open;
            setOpen(next);
            if (next) void refreshHealth(true);
          }}
        >
          {extraProviderLabel && (
            <>
              <span className="agent-dot active" aria-hidden="true" />
              <span>{extraProviderLabel}</span>
            </>
          )}
          <ChevronMark />
        </button>
      </div>
      {open && <ConnectPanel close={() => setOpen(false)} />}
    </div>
  );
}

function ConnectPanel({ close }: { close: () => void }) {
  const c = useConnection();
  const provider = activeProvider(c);
  const cc = c.health?.claudeCode;
  const agy = c.health?.antigravity;
  const api = c.health?.api;
  const openai = c.health?.openai;
  const gemini = c.health?.gemini;
  const ollama = c.health?.ollama;
  const selectedAgyModel = c.agyModel && agy?.models.some((m) => m.id === c.agyModel) ? c.agyModel : (agy?.model ?? '');
  const selectedOllamaModel = c.ollamaModel && ollama?.models.includes(c.ollamaModel) ? c.ollamaModel : (ollama?.model ?? '');

  return (
    <div className="connect-panel" role="dialog" aria-label="AI agent settings">
      <section>
        <div className="agent-sec-head">
          <h3>Claude Code</h3>
          {provider === 'claude-code' ? (
            <span className="agent-badge active">Active</span>
          ) : cc?.loggedIn ? (
            <span className="agent-badge ready">Ready</span>
          ) : null}
        </div>
        {provider === 'claude-code' ? (
          <>
            <p>
              Connected through Claude Code ({planName(cc?.plan)}). Composing and chat count toward your Claude plan&apos;s usage limits.
            </p>
            <button onClick={() => (disconnect(), close())}>Disconnect</button>
          </>
        ) : c.signingIn ? (
          <>
            <p>Finish signing in on the Claude page that opened in your browser. This updates on its own.</p>
            {cc?.signIn?.url && (
              <p>
                No page opened?{' '}
                <a href={cc.signIn.url} target="_blank" rel="noreferrer">
                  Open the Claude sign-in page
                </a>
              </p>
            )}
            <button onClick={() => void cancelSignIn()}>Cancel</button>
          </>
        ) : cc && !cc.installed ? (
          <p>
            Claude Code isn&apos;t installed on this computer.{' '}
            <a href="https://claude.com/product/claude-code" target="_blank" rel="noreferrer">
              Get Claude Code
            </a>
            , sign in once, then come back here.
          </p>
        ) : cc?.loggedIn ? (
          <>
            <p>Signed in with {planName(cc.plan)}. Switch anytime from the top bar.</p>
            <button className="primary" onClick={() => (selectClaudeCode(), close())}>
              Use Claude Code
            </button>
          </>
        ) : (
          <>
            <p>Uses your Claude subscription (Pro, Max, Team) through Claude Code on this computer. No API key needed.</p>
            <button className="primary" onClick={() => void signInWithClaude()}>
              Sign in with Claude
            </button>
          </>
        )}
        {c.signInError && <p className="alert">{c.signInError}</p>}
      </section>

      <section>
        <div className="agent-sec-head">
          <h3>Antigravity</h3>
          {provider === 'antigravity' ? (
            <span className="agent-badge active">Active</span>
          ) : agy?.loggedIn ? (
            <span className="agent-badge ready">Ready</span>
          ) : null}
        </div>
        {agy?.loggedIn ? (
          <>
            <p>Runs locally through your Antigravity CLI (<code>agy</code>) sign-in and quota.</p>
            {agy.models.length > 0 && (
              <label className="agent-model-field">
                <span>Model</span>
                <select
                  value={selectedAgyModel}
                  onChange={(e) => {
                    setAgyModel(e.target.value);
                    if (provider !== 'antigravity') selectAntigravity();
                  }}
                >
                  {agy.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="agent-sec-actions">
              {provider === 'antigravity' ? (
                <button onClick={() => (disconnect(), close())}>Disconnect</button>
              ) : (
                <button className="primary" onClick={() => (selectAntigravity(), close())}>
                  Use Antigravity
                </button>
              )}
            </div>
          </>
        ) : agy && !agy.installed ? (
          <p className="hint">
            Antigravity CLI (<code>agy</code>) wasn&apos;t found on this computer. Install it and sign in once, then click refresh.
          </p>
        ) : (
          <>
            <p className="hint">
              Antigravity CLI is installed but not signed in. Run <code>agy</code> in a terminal once to authenticate, then refresh.
            </p>
            {agy?.error && <p className="alert">{agy.error}</p>}
            <button onClick={() => void refreshHealth(true)}>Refresh status</button>
          </>
        )}
      </section>

      <section>
        <div className="agent-sec-head">
          <h3>Claude API</h3>
          {provider === 'api' ? (
            <span className="agent-badge active">Active</span>
          ) : api?.credentials ? (
            <span className="agent-badge ready">Ready</span>
          ) : null}
        </div>
        {provider === 'api' ? (
          <>
            <p>Connected with the API credential on this computer. Usage is billed to its Claude Console organization.</p>
            <button onClick={() => (disconnect(), close())}>Disconnect</button>
          </>
        ) : api?.credentials ? (
          <>
            <p>An API credential is set up on this computer. Usage is billed to its Claude Console organization.</p>
            <button onClick={() => (useApiKey(), close())}>Use the Claude API</button>
          </>
        ) : (
          <p className="hint">
            For pay-as-you-go API billing instead: run <code>ant auth login</code> or set <code>ANTHROPIC_API_KEY</code>, then
            restart <code>npm run dev</code>.
          </p>
        )}
      </section>

      <section>
        <div className="agent-sec-head">
          <h3>OpenAI / Gemini / Ollama</h3>
          {provider === 'openai' || provider === 'gemini' || provider === 'ollama' ? (
            <span className="agent-badge active">Active</span>
          ) : openai?.credentials || gemini?.credentials || (ollama?.running && ollama.models.length > 0) ? (
            <span className="agent-badge ready">Ready</span>
          ) : null}
        </div>

        <div className="extra-providers">
          {openai?.credentials ? (
            <div className="extra-provider-row">
              <span>
                <strong>OpenAI API</strong> ({openai.model})
              </span>
              {provider === 'openai' ? (
                <button onClick={() => (disconnect(), close())}>Disconnect</button>
              ) : (
                <button className="primary" onClick={() => (selectOpenAi(), close())}>
                  Use
                </button>
              )}
            </div>
          ) : null}

          {gemini?.credentials ? (
            <div className="extra-provider-row">
              <span>
                <strong>Gemini API</strong> ({gemini.model})
              </span>
              {provider === 'gemini' ? (
                <button onClick={() => (disconnect(), close())}>Disconnect</button>
              ) : (
                <button className="primary" onClick={() => (selectGemini(), close())}>
                  Use
                </button>
              )}
            </div>
          ) : null}

          {ollama?.running && ollama.models.length > 0 ? (
            <div className="extra-provider-col">
              <div className="extra-provider-row">
                <span>
                  <strong>Local Ollama</strong>
                </span>
                {provider === 'ollama' ? (
                  <button onClick={() => (disconnect(), close())}>Disconnect</button>
                ) : (
                  <button className="primary" onClick={() => (selectOllama(), close())}>
                    Use
                  </button>
                )}
              </div>
              <label className="agent-model-field">
                <span>Ollama model</span>
                <select
                  value={selectedOllamaModel}
                  onChange={(e) => {
                    setOllamaModel(e.target.value);
                    if (provider !== 'ollama') selectOllama();
                  }}
                >
                  {ollama.models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}

          {!openai?.credentials && !gemini?.credentials && !(ollama?.running && ollama.models.length > 0) && (
            <p className="hint">
              Also supports <code>OPENAI_API_KEY</code> (or OpenRouter via <code>OPENAI_BASE_URL</code>), <code>GEMINI_API_KEY</code>, or local{' '}
              <code>ollama serve</code> automatically.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

function ChevronMark() {
  return (
    <svg className="agent-chevron" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2.5 4.25 6 7.75l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
