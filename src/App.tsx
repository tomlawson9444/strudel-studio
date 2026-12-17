import { useCallback, useEffect, useRef, useState } from 'react';
import { TrackStore, type Version } from './store/db';
import { Studio } from './ui/Studio';
import { Library } from './ui/Library';
import { Merge, type MergeInitial } from './ui/Merge';
import { stop } from './strudel/engine';
import { useNowPlaying } from './ui/usePlaying';
import { demoTracks } from './demo';
import { Connect } from './ui/Connect';
import { WaterTracker } from './ui/WaterTracker';
import { JobsPill } from './ui/JobsPill';
import { registerJobHooks } from './jobs';
import { activeProvider, refreshHealth, useConnection } from './connection';
import { refreshSamples } from './samples';
import { uid, type Track } from '../shared/track';

type View = 'studio' | 'library' | 'merge';
type Theme = 'light' | 'dark';

const THEME_KEY = 'studio:theme';
const initialTheme = (): Theme => {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'dark' || saved === 'light') return saved;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
};

export function App() {
  const [view, setView] = useState<View>('studio');
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [current, setCurrent] = useState<Track | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [redoStack, setRedoStack] = useState<Track[]>([]);
  const [mergeInitial, setMergeInitial] = useState<MergeInitial | null>(null);
  const [flash, setFlash] = useState<{ trackId: string; ids: string[]; at: number } | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const viewRef = useRef<View>(view);
  const currentRef = useRef<Track | null>(current);
  viewRef.current = view;
  currentRef.current = current;
  const nowPlaying = useNowPlaying();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  const refresh = useCallback(async () => setTracks(await TrackStore.list()), []);
  const refreshVersions = useCallback(async (id: string) => setVersions(await TrackStore.versions(id)), []);

  useEffect(() => {
    registerJobHooks({
      onTracksChanged: () => void refresh(),
      onTrackUpdated: (t, touched) => {
        if (currentRef.current?.id === t.id) {
          setCurrent(t);
          setRedoStack([]);
          void refreshVersions(t.id);
          if (touched?.length) setFlash({ trackId: t.id, ids: touched, at: Date.now() });
        }
      },
      onTrackCreated: (t, originView) => {
        const stillWaiting =
          (originView === 'compose' && viewRef.current === 'studio' && currentRef.current === null) ||
          (originView === 'merge' && viewRef.current === 'merge');
        if (stillWaiting) {
          setCurrent(t);
          setVersions([]);
          setRedoStack([]);
          setView('studio');
        }
      },
    });
  }, [refresh, refreshVersions]);

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 6000);
    return () => clearTimeout(timer);
  }, [flash]);

  // Set once the last open track has been restored, so the effect below
  // doesn't forget it before it has been read.
  const restored = useRef(false);
  useEffect(() => {
    refresh().then(async () => {
      const lastId = localStorage.getItem('studio:last');
      if (lastId) setCurrent((await TrackStore.get(lastId)) ?? null);
      restored.current = true;
    });
    void refreshHealth();
    void refreshSamples();
  }, [refresh]);

  useEffect(() => {
    setRedoStack([]);
    if (current) {
      localStorage.setItem('studio:last', current.id);
      void refreshVersions(current.id);
    } else {
      setVersions([]);
      if (restored.current) localStorage.removeItem('studio:last');
    }
  }, [current?.id, refreshVersions]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = useCallback(
    (t: Track, snapshot?: string, agent?: string) => {
      setCurrent((prev) => {
        if (snapshot && prev) {
          void TrackStore.snapshot(prev, snapshot, agent).then(() => refreshVersions(prev.id));
          setRedoStack([]);
        }
        return t;
      });
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(
        async () => {
          await TrackStore.save(t);
          refresh();
        },
        snapshot ? 0 : 500,
      );
    },
    [refresh, refreshVersions],
  );

  const create = useCallback(
    async (t: Track) => {
      await TrackStore.save(t);
      await refresh();
      setCurrent(t);
      setVersions([]);
      setRedoStack([]);
      setView('studio');
    },
    [refresh],
  );

  const saveMany = useCallback(
    async (list: Track[], openMerge?: boolean) => {
      for (const t of list) await TrackStore.save(t);
      await refresh();
      if (openMerge && list.length >= 2) {
        setMergeInitial({ aId: list[0].id, bId: list[1].id, mode: 'mixer' });
        setView('merge');
      } else {
        setView('library');
      }
    },
    [refresh],
  );

  const fork = useCallback(async () => {
    if (!current) return;
    const now = Date.now();
    const copy: Track = {
      ...structuredClone(current),
      id: uid(),
      name: `${current.name} (copy)`,
      createdAt: now,
      updatedAt: now,
    };
    await create(copy);
  }, [current, create]);

  const open = async (id: string) => {
    setCurrent((await TrackStore.get(id)) ?? null);
    setView('studio');
  };

  const loadDemos = async () => {
    const demos = demoTracks();
    // Save in reverse so the first demo is the newest (it lists first and is Merge's track A).
    for (const t of [...demos].reverse()) await TrackStore.save(t);
    await refresh();
    setCurrent(demos[0]);
    setView('studio');
  };

  const undo = async () => {
    if (!current) return;
    const v = await TrackStore.popVersion(current.id);
    if (!v) return;
    setRedoStack((r) => [...r, structuredClone(current)]);
    setCurrent(v.track);
    await TrackStore.save(v.track);
    await refreshVersions(current.id);
    refresh();
  };

  const redo = async () => {
    if (!current || !redoStack.length) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    await TrackStore.snapshot(current, 'Before redo');
    setCurrent(next);
    await TrackStore.save(next);
    await refreshVersions(current.id);
    refresh();
  };

  const restoreVersion = async (v: Version) => {
    if (!current) return;
    await TrackStore.snapshot(current, `Before restoring “${v.label}”`);
    setRedoStack([]);
    setCurrent(v.track);
    await TrackStore.save(v.track);
    await refreshVersions(current.id);
    refresh();
  };

  const connection = useConnection();
  const aiReady = connection.health ? activeProvider(connection) !== null : connection.serverUp === false ? false : null;

  return (
    <div className="app">
      <header className="top">
        <h1 className="brand">Strudel Studio</h1>
        <nav aria-label="Main">
          {(['studio', 'library', 'merge'] as View[]).map((v) => (
            <button
              key={v}
              className={view === v ? 'on' : ''}
              aria-current={view === v ? 'page' : undefined}
              onClick={() => {
                if (v !== 'merge') setMergeInitial(null);
                setView(v);
              }}
            >
              {v === 'studio' ? 'Studio' : v === 'library' ? 'Library' : 'Merge'}
              {v === 'library' && tracks.length > 0 && <span className="count">{tracks.length}</span>}
            </button>
          ))}
        </nav>
        <button
          className="new-track"
          onClick={() => {
            setCurrent(null);
            setView('studio');
          }}
        >
          New track
        </button>
        <div className="top-right">
          {nowPlaying && (view !== 'studio' || nowPlaying.id !== current?.id) && (
            <button className="now-playing" onClick={() => void stop()} title="Stop playback">
              <span className="icon-stop small" aria-hidden="true" />
              Playing {nowPlaying.label}
            </button>
          )}
          <JobsPill
            onOpenTrack={open}
            onOpenCompare={() => {
              setCurrent(null);
              setView('studio');
            }}
          />
          <WaterTracker />
          <button
            type="button"
            className="theme-toggle"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
          >
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
          <Connect />
        </div>
      </header>
      <main>
        {view === 'studio' && (
          <Studio
            track={current}
            update={update}
            create={create}
            saveMany={saveMany}
            fork={fork}
            undo={undo}
            redo={redo}
            canUndo={versions.length > 0}
            canRedo={redoStack.length > 0}
            versions={versions}
            restoreVersion={restoreVersion}
            openTrack={open}
            flashIds={current && flash?.trackId === current.id ? flash.ids : []}
            loadDemos={loadDemos}
            aiReady={aiReady}
          />
        )}
        {view === 'library' && (
          <Library
            tracks={tracks}
            open={open}
            loadDemos={loadDemos}
            save={async (t) => {
              await TrackStore.save(t);
              refresh();
            }}
            remove={async (id) => {
              await TrackStore.remove(id);
              if (current?.id === id) setCurrent(null);
              refresh();
            }}
          />
        )}
        {view === 'merge' && <Merge tracks={tracks} create={create} loadDemos={loadDemos} initial={mergeInitial} />}
      </main>
    </div>
  );
}

function SunIcon() {
  return (
    <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden="true">
      <circle cx="9" cy="9" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <path
        d="M9 1.8v2M9 14.2v2M1.8 9h2M14.2 9h2M3.9 3.9l1.4 1.4M12.7 12.7l1.4 1.4M14.1 3.9l-1.4 1.4M5.3 12.7l-1.4 1.4"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden="true">
      <path
        d="M14.4 11.4A5.8 5.8 0 0 1 6.6 3.6a6 6 0 1 0 7.8 7.8Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  );
}
