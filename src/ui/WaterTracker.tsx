import { useEffect, useRef, useState } from 'react';
import { formatWater, resetWater, useWaterStats, waterEquivalents, waterQuip } from '../water';

type Scope = 'today' | 'session' | 'allTime';

const PROVIDER_LABEL: Record<string, string> = {
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  api: 'Claude API',
  openai: 'OpenAI',
  gemini: 'Gemini',
  ollama: 'Ollama',
};

/** Compact header droplet pill showing estimated AI cooling water used, with a playful breakdown popover. */
export function WaterTracker() {
  const stats = useWaterStats();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<Scope>('today');
  const box = useRef<HTMLDivElement>(null);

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

  const bucket = stats[scope];
  const quip = waterQuip(bucket.ml);
  const todayQuip = waterQuip(stats.today.ml);
  const totalTokens = bucket.inputTokens + bucket.outputTokens + bucket.thinkingTokens + bucket.cacheReadTokens;
  const providers = Object.entries(bucket.byProvider);

  return (
    <div className="water-wrap" ref={box}>
      <button
        type="button"
        className={`water-btn ${open ? 'open' : ''} ${stats.today.ml > 0 ? 'used' : ''}`}
        aria-expanded={open}
        aria-label={`AI water usage today: ${formatWater(stats.today.ml)}`}
        title={`AI water today: ${formatWater(stats.today.ml)} — ${todayQuip.headline}`}
        onClick={() => setOpen(!open)}
      >
        <DropIcon />
        <span>{formatWater(stats.today.ml)}</span>
      </button>

      {open && (
        <div className="water-panel" role="dialog" aria-label="AI water usage tracker">
          <div className="water-head">
            <div className="water-title-row">
              <DropIcon />
              <h3>AI Water Tracker</h3>
            </div>
            <div className="water-tabs" role="tablist" aria-label="Time range">
              {(
                [
                  ['today', 'Today'],
                  ['session', 'Session'],
                  ['allTime', 'All time'],
                ] as [Scope, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={scope === id}
                  className={scope === id ? 'on' : ''}
                  onClick={() => setScope(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="water-hero">
            <span className="water-amount">{formatWater(bucket.ml)}</span>
            <p className="water-quip">{quip.headline}</p>
            <p className="hint">{quip.sub}</p>
          </div>

          <div className="water-stats">
            <div>
              <strong>{bucket.calls.toLocaleString()}</strong>
              <span>AI calls</span>
            </div>
            <div>
              <strong>{totalTokens.toLocaleString()}</strong>
              <span>Total tokens</span>
            </div>
            <div>
              <strong>{(bucket.outputTokens + bucket.thinkingTokens).toLocaleString()}</strong>
              <span>Generated</span>
            </div>
          </div>

          <div className="water-equiv">
            <h4>That’s roughly…</h4>
            <ul>
              {waterEquivalents(bucket.ml).map((eq) => (
                <li key={eq.label}>
                  <span>{eq.label}</span>
                  <strong>{eq.value}</strong>
                </li>
              ))}
            </ul>
          </div>

          {providers.length > 0 && (
            <div className="water-providers">
              <h4>By agent</h4>
              <ul>
                {providers.map(([id, info]) => (
                  <li key={id}>
                    <span>{PROVIDER_LABEL[id] ?? id}</span>
                    <strong>
                      {formatWater(info.ml)} ({info.calls})
                    </strong>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="water-foot">
            <p className="hint">
              Fun estimate based on data-center cooling (~15 mL / 1k output tokens, ~2 mL / 1k input tokens, ~0.3 mL / 1k cached reads).
            </p>
            <button
              type="button"
              className="link"
              onClick={() => resetWater(scope === 'allTime' ? 'all' : scope)}
            >
              Reset {scope === 'today' ? 'today' : scope === 'session' ? 'session' : 'all'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function DropIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" className="water-icon" aria-hidden="true">
      <path
        d="M8 1.5C8 1.5 3.2 6.8 3.2 10a4.8 4.8 0 0 0 9.6 0C12.8 6.8 8 1.5 8 1.5Z"
        fill="currentColor"
        fillOpacity="0.2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}
