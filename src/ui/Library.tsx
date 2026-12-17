import { useRef, useState } from 'react';
import { importTrack } from '../export/exports';
import { compile } from '../strudel/compile';
import { play, stop } from '../strudel/engine';
import { wakeClock } from '../strudel/patterns';
import { uid, type Track } from '../../shared/track';
import { Wheel } from './Wheel';
import { useNowPlaying } from './usePlaying';

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(t).toLocaleDateString();
};

export function Library({
  tracks,
  open,
  save,
  remove,
  loadDemos,
}: {
  tracks: Track[];
  open: (id: string) => void;
  save: (t: Track) => void;
  remove: (id: string) => void;
  loadDemos: () => void;
}) {
  const [q, setQ] = useState('');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [paste, setPaste] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const nowPlaying = useNowPlaying();

  const allTags = Array.from(
    new Set(tracks.flatMap((t) => t.tags.map((x) => x.trim().toLowerCase())).filter(Boolean)),
  ).sort();

  const shown = tracks.filter((t) => {
    if (activeTag && !t.tags.some((x) => x.trim().toLowerCase() === activeTag)) return false;
    return `${t.name} ${t.tags.join(' ')} ${t.key} ${t.agent ?? ''}`.toLowerCase().includes(q.toLowerCase());
  });

  const doImport = (text: string, name?: string) => {
    try {
      const t = importTrack(text, name);
      save(t);
      open(t.id);
      setErr(null);
    } catch (e) {
      setErr(`Couldn't import that: ${(e as Error).message}`);
    }
  };

  return (
    <div className="library">
      <div className="library-head">
        <h2 className="page-title">Library</h2>
        <input type="search" placeholder="Search by name, tag or key" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search tracks" />
      </div>
      <div className="import-row">
        <form
          className="paste"
          onSubmit={(e) => {
            e.preventDefault();
            if (paste.trim()) doImport(paste, 'Pasted code');
            setPaste('');
          }}
        >
          <input value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="Paste Strudel code or a strudel.cc link" aria-label="Paste code or link" />
          <button type="submit" disabled={!paste.trim()}>
            Import
          </button>
        </form>
        <button onClick={() => file.current?.click()}>Import a file</button>
        <input
          ref={file}
          type="file"
          accept=".json,.js,.txt,.strudel"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) doImport(await f.text(), f.name);
            e.target.value = '';
          }}
        />
      </div>
      {err && <p className="alert">{err}</p>}
      {allTags.length > 0 && (
        <div className="tag-bar" role="group" aria-label="Filter by tag">
          {allTags.map((tag) => (
            <button
              key={tag}
              type="button"
              className={`tag-chip ${activeTag === tag ? 'on' : ''}`}
              aria-pressed={activeTag === tag}
              onClick={() => setActiveTag((cur) => (cur === tag ? null : tag))}
            >
              #{tag}
            </button>
          ))}
          {activeTag && (
            <button type="button" className="link" onClick={() => setActiveTag(null)}>
              Clear filter
            </button>
          )}
        </div>
      )}

      {tracks.length === 0 ? (
        <div className="empty-block">
          <p>No tracks yet. Compose one in the Studio, import Strudel code above, or start with two demo tracks.</p>
          <button onClick={loadDemos}>Load demo tracks</button>
        </div>
      ) : shown.length === 0 ? (
        <p className="empty">Nothing matches “{q}”.</p>
      ) : (
        <ul className="grid">
          {shown.map((t) => {
            const playing = nowPlaying?.id === t.id;
            return (
              <li key={t.id} className={`card ${playing ? 'playing' : ''}`}>
                <div className="card-art">
                  {t.rawCode ? <span className="rawtag">code</span> : <Wheel layers={t.layers} size={92} still />}
                  <button
                    className={`card-play ${playing ? 'on' : ''}`}
                    aria-label={playing ? `Stop ${t.name}` : `Play ${t.name}`}
                    onClick={async () => {
                      if (playing) await stop();
                      else {
                        await play(compile(t), { id: t.id, label: t.name });
                        wakeClock();
                      }
                    }}
                  >
                    {playing ? <span className="icon-stop small" /> : <span className="icon-play small" />}
                  </button>
                </div>
                <button className="card-open" onClick={() => open(t.id)}>
                  <span className="card-name">{t.name}</span>
                  <span className="card-meta">
                    {t.bpm} bpm{t.key && t.key !== 'none' ? `, ${t.key}` : ''}, {t.rawCode ? 'code' : `${t.layers.length} layers`}
                    {t.agent && <span className="card-agent"> · {t.agent}</span>}
                  </span>
                  <span className="card-meta">
                    {t.parents ? `${t.parents[0].mode}, ` : ''}
                    {ago(t.updatedAt)}
                  </span>
                </button>
                <div className="card-actions">
                  <button onClick={() => save({ ...structuredClone(t), id: uid(), name: `${t.name} (copy)`, createdAt: Date.now(), updatedAt: Date.now() })}>
                    Duplicate
                  </button>
                  {confirming === t.id ? (
                    <>
                      <button className="danger" onClick={() => (remove(t.id), setConfirming(null))}>
                        Delete for good
                      </button>
                      <button onClick={() => setConfirming(null)}>Keep</button>
                    </>
                  ) : (
                    <button onClick={() => setConfirming(t.id)}>Delete</button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
