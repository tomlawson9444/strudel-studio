import { useEffect, useRef, useState } from 'react';
import { clearFinishedJobs, dismissJob, stopCompareAll, stopJob, useJobs } from '../jobs';

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Header pill showing live concurrent AI jobs across all views, with a popover to inspect, stop, or open results. */
export function JobsPill({
  onOpenTrack,
  onOpenCompare,
}: {
  onOpenTrack: (id: string) => void;
  onOpenCompare: () => void;
}) {
  const { jobs, compare } = useJobs();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const box = useRef<HTMLDivElement>(null);

  const compareRunning = compare ? compare.slots.filter((s) => s.busy).length : 0;
  const runningJobs = jobs.filter((j) => j.status === 'running');
  const runningCount = runningJobs.length + compareRunning;
  const doneCount = jobs.filter((j) => j.status === 'done').length;
  const errCount = jobs.filter((j) => j.status === 'error').length;
  const visible = jobs.length > 0 || compare !== null;

  useEffect(() => {
    if (!runningCount) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [runningCount]);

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

  if (!visible) return null;

  const pillLabel =
    runningCount > 0
      ? `${runningCount} running`
      : doneCount > 0
        ? `${doneCount} ready`
        : errCount > 0
          ? `${errCount} failed`
          : 'Activity';

  return (
    <div className="jobs-wrap" ref={box}>
      <button
        type="button"
        className={`jobs-btn ${runningCount > 0 ? 'running' : doneCount > 0 ? 'ready' : ''} ${open ? 'open' : ''}`}
        aria-expanded={open}
        aria-label={`AI activity: ${pillLabel}`}
        onClick={() => setOpen(!open)}
      >
        <span className={`jobs-dot ${runningCount > 0 ? 'spin' : doneCount > 0 ? 'ok' : 'err'}`} aria-hidden="true" />
        <span>{pillLabel}</span>
      </button>

      {open && (
        <div className="jobs-panel" role="dialog" aria-label="AI background requests">
          <div className="jobs-head">
            <h3>AI Requests</h3>
            {jobs.some((j) => j.status !== 'running') && (
              <button type="button" className="link" onClick={clearFinishedJobs}>
                Clear finished
              </button>
            )}
          </div>

          <ul className="jobs-list">
            {compare && (
              <li className={`job-row ${compareRunning > 0 ? 'running' : 'done'}`}>
                <div className="job-main">
                  <strong>A/B Compare: “{compare.prompt.slice(0, 48)}{compare.prompt.length > 48 ? '…' : ''}”</strong>
                  <span className="hint">
                    {compareRunning > 0
                      ? `${compareRunning} agent${compareRunning === 1 ? '' : 's'} still composing · ${clock(now - compare.slots[0].startedAt)}`
                      : 'Ready to audition'}
                  </span>
                </div>
                <div className="job-actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      onOpenCompare();
                      setOpen(false);
                    }}
                  >
                    View
                  </button>
                  {compareRunning > 0 && (
                    <button type="button" onClick={stopCompareAll}>
                      Stop
                    </button>
                  )}
                </div>
              </li>
            )}

            {jobs.map((j) => {
              const lastStatus = [...j.log].reverse().find((p) => p.type === 'status')?.text;
              const elapsed = (j.finishedAt ?? now) - j.startedAt;
              return (
                <li key={j.id} className={`job-row ${j.status}`}>
                  <div className="job-main">
                    <strong title={j.title}>{j.title}</strong>
                    <span className="hint">
                      {j.agent} · {clock(elapsed)}
                      {j.status === 'running' && lastStatus ? ` · ${lastStatus}` : ''}
                      {j.status === 'done' && j.resultTrackName ? ` · Ready: ${j.resultTrackName}` : ''}
                      {j.status === 'cancelled' ? ' · Stopped' : ''}
                    </span>
                    {j.status === 'error' && j.error && <p className="job-err">{j.error}</p>}
                  </div>
                  <div className="job-actions">
                    {j.status === 'running' ? (
                      <button type="button" onClick={() => stopJob(j.id)}>
                        Stop
                      </button>
                    ) : (
                      <>
                        {j.status === 'done' && j.resultTrackId && (
                          <button
                            type="button"
                            className="primary"
                            onClick={() => {
                              onOpenTrack(j.resultTrackId!);
                              setOpen(false);
                            }}
                          >
                            Open
                          </button>
                        )}
                        <button type="button" className="icon-x" aria-label="Dismiss" onClick={() => dismissJob(j.id)} />
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
