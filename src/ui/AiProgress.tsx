import { useEffect, useState } from 'react';
import type { Progress } from '../api';

/** The stages every AI request goes through, in order. */
const STEPS = [
  { id: 'send', label: 'Sending your request' },
  { id: 'plan', label: 'Planning the music' },
  { id: 'write', label: 'Writing the layers' },
  { id: 'test', label: 'Testing in the engine' },
] as const;

/** Which stage a progress message belongs to. The texts come from server/claude*.ts and src/ai.ts. */
function stepOf(p: Progress): number {
  if (p.type === 'thinking') return 1;
  const t = p.text;
  if (/^Thinking/.test(t)) return 1;
  if (/^Writing/.test(t)) return 2;
  if (/^(Checking|Re-checking|Fixing)/.test(t)) return 3;
  return 0;
}

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * A live view of Claude at work: four stages with the current one marked, its latest
 * notes while planning, the time taken so far, and a way to stop.
 */
export function AiProgress({
  log,
  startedAt,
  title,
  onStop,
  compact = false,
}: {
  log: Progress[];
  startedAt: number;
  title?: string;
  onStop?: () => void;
  compact?: boolean;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const current = log.reduce((m, p) => Math.max(m, stepOf(p)), 0);
  const lastStatus = [...log].reverse().find((p) => p.type === 'status' && stepOf(p) === current);
  const fixing = lastStatus && /^(Fixing|Re-checking)/.test(lastStatus.text) ? lastStatus.text : null;
  const thoughts = log.filter((p) => p.type === 'thinking').slice(-2);
  const elapsed = now - startedAt;

  return (
    <div className={`aiprog ${compact ? 'compact' : ''}`} role="status" aria-live="polite">
      <div className="aiprog-head">
        {title && (
          <p className="aiprog-title" title={title}>
            {title}
          </p>
        )}
        <span className="aiprog-time" aria-label={`${Math.floor(elapsed / 1000)} seconds so far`}>
          {clock(elapsed)}
        </span>
        {onStop && (
          <button type="button" className="aiprog-stop" onClick={onStop}>
            Stop
          </button>
        )}
      </div>

      <ol className="aiprog-steps">
        {STEPS.map((s, i) => (
          <li key={s.id} className={i < current ? 'done' : i === current ? 'active' : 'todo'} aria-current={i === current ? 'step' : undefined}>
            <span className="aiprog-dot" aria-hidden="true" />
            <span className="aiprog-label">{s.label}</span>
          </li>
        ))}
      </ol>

      {fixing && <p className="aiprog-detail">{fixing}</p>}
      {current === 1 && thoughts.length > 0 && (
        <div className="aiprog-notes">
          {thoughts.map((t, i) => (
            <p key={i}>{t.text}</p>
          ))}
        </div>
      )}
      {!compact && elapsed > 8000 && current < 3 && <p className="aiprog-hint">This usually takes about a minute.</p>}
    </div>
  );
}
