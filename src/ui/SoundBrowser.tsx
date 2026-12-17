import { useEffect, useMemo, useRef, useState } from 'react';
import { loadedSounds } from '../strudel/validate';
import { auditionSound } from '../strudel/engine';
import { applySoundToCode, categorizeSounds, type SoundCategory, type SoundItem } from '../strudel/sounds';
import {
  addRemotePack,
  deleteCustomSound,
  deleteRemotePack,
  importWebSound,
  refreshSamples,
  searchWebAudio,
  toggleRemotePackAi,
  updateCustomSound,
  uploadCustomSound,
  useCustomSamples,
} from '../samples';
import type { CustomSound, CustomSoundKind, WebSoundCandidate } from '../../shared/samples';
import type { Layer } from '../../shared/track';

export { applySoundToCode };

export type BrowserTab = SoundCategory | 'custom' | 'web';

/** Searchable sound & sample drawer with built-in banks, Custom Uploads/Packs, and live Web Sound discovery. */
export function SoundBrowser({
  layers,
  initialLayerId,
  initialTab = 'all',
  onApplyToLayer,
  onAddLayer,
  onClose,
}: {
  layers: Layer[];
  initialLayerId?: string;
  initialTab?: BrowserTab;
  onApplyToLayer?: (layerId: string, sound: string, bank?: string) => void;
  onAddLayer?: (sound: string, bank?: string, custom?: CustomSound) => void;
  onClose: () => void;
}) {
  const custom = useCustomSamples();
  const [raw, setRaw] = useState<string[] | null>(null);
  const [tab, setTab] = useState<BrowserTab>(initialTab);
  const [q, setQ] = useState('');
  const [targetId, setTargetId] = useState(initialLayerId || layers[0]?.id || '');
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Upload form state (Custom tab)
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [uploadName, setUploadName] = useState('');
  const [uploadKind, setUploadKind] = useState<CustomSoundKind>('oneshot');
  const [uploadBars, setUploadBars] = useState('');
  const [uploadBpm, setUploadBpm] = useState('');
  const [uploadKey, setUploadKey] = useState('');
  const [uploadDesc, setUploadDesc] = useState('');
  const [uploadAllowAi, setUploadAllowAi] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // Remote pack input state
  const [packSource, setPackSource] = useState('');
  const [addingPack, setAddingPack] = useState<string | null>(null);

  // Web sound search state
  const [webQuery, setWebQuery] = useState('');
  const [webResults, setWebResults] = useState<WebSoundCandidate[]>([]);
  const [webSearching, setWebSearching] = useState(false);
  const [webSearchedOnce, setWebSearchedOnce] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [importedIds, setImportedIds] = useState<Set<string>>(() => new Set());
  const [directUrl, setDirectUrl] = useState('');
  const [directName, setDirectName] = useState('');
  const [directKind, setDirectKind] = useState<CustomSoundKind>('loop');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [webPlayingUrl, setWebPlayingUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void refreshSamples();
    loadedSounds()
      .then((list) => alive && setRaw(list))
      .catch((e) => alive && setErr((e as Error).message));
    return () => {
      alive = false;
      audioRef.current?.pause();
    };
  }, []);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);

  const items = useMemo(() => (raw ? categorizeSounds(raw) : []), [raw]);
  const filtered = useMemo(() => {
    if (tab === 'custom' || tab === 'web') return [];
    const needle = q.trim().toLowerCase();
    return items
      .filter((i) => (tab === 'all' ? true : i.category === tab))
      .filter((i) => !needle || i.sound.toLowerCase().includes(needle) || i.label.toLowerCase().includes(needle) || i.bank?.toLowerCase().includes(needle))
      .slice(0, 160);
  }, [items, tab, q]);

  const preview = async (sound: string, bank?: string, id?: string) => {
    const key = id ?? `${bank ?? ''}:${sound}`;
    setPlayingId(key);
    setErr(null);
    try {
      await auditionSound(sound, bank);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setTimeout(() => setPlayingId((cur) => (cur === key ? null : cur)), 550);
    }
  };

  const toggleWebAudio = (url: string) => {
    if (webPlayingUrl === url && audioRef.current) {
      audioRef.current.pause();
      setWebPlayingUrl(null);
      return;
    }
    audioRef.current?.pause();
    const audio = new Audio(`/api/samples/preview?url=${encodeURIComponent(url)}`);
    audioRef.current = audio;
    setWebPlayingUrl(url);
    audio.onended = () => setWebPlayingUrl((cur) => (cur === url ? null : cur));
    audio.onerror = () => {
      setWebPlayingUrl((cur) => (cur === url ? null : cur));
      setErr('Could not preview that audio file.');
    };
    void audio.play().catch((e) => {
      setWebPlayingUrl(null);
      setErr((e as Error).message);
    });
  };

  const pickFiles = (list: FileList | File[]) => {
    const arr = Array.from(list).filter((f) => /\.(wav|mp3|ogg|flac|m4a|webm|aac)$/i.test(f.name) || f.type.startsWith('audio/'));
    if (!arr.length) return setErr('Please pick audio files (.wav, .mp3, .ogg, .flac).');
    setErr(null);
    setUploadFiles(arr);
    if (!uploadName) setUploadName(arr[0].name.replace(/\.[^.]+$/, ''));
  };

  const doUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFiles.length || uploading) return;
    setUploading(true);
    setErr(null);
    try {
      await uploadCustomSound({
        files: uploadFiles,
        name: uploadName.trim() || uploadFiles[0].name,
        kind: uploadKind,
        ...(uploadBars ? { bars: Number(uploadBars) } : {}),
        ...(uploadBpm ? { bpm: Number(uploadBpm) } : {}),
        ...(uploadKey.trim() ? { key: uploadKey.trim() } : {}),
        description: uploadDesc.trim() || undefined,
        allowAi: uploadAllowAi,
      });
      setUploadFiles([]);
      setUploadName('');
      setUploadBars('');
      setUploadBpm('');
      setUploadKey('');
      setUploadDesc('');
      loadedSounds().then(setRaw).catch(() => {});
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const doAddPack = async (source: string, name?: string, description?: string) => {
    if (!source.trim() || addingPack) return;
    setAddingPack(source);
    setErr(null);
    try {
      await addRemotePack({ source: source.trim(), name, description, allowAi: true });
      if (source === packSource) setPackSource('');
      loadedSounds().then(setRaw).catch(() => {});
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setAddingPack(null);
    }
  };

  const doWebSearch = async (queryText: string) => {
    const clean = queryText.trim();
    if (!clean || webSearching) return;
    setWebSearching(true);
    setWebSearchedOnce(true);
    setErr(null);
    try {
      setWebResults(await searchWebAudio(clean));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setWebSearching(false);
    }
  };

  const doImportCandidate = async (c: WebSoundCandidate) => {
    if (importingId) return;
    setImportingId(c.id);
    setErr(null);
    try {
      await importWebSound({
        url: c.url,
        name: c.suggestedName,
        kind: c.kind,
        bars: c.kind === 'loop' ? 2 : undefined,
        description: c.description || c.title,
        provider: c.provider,
        title: c.title,
        author: c.author,
        license: c.license,
        allowAi: true,
      });
      setImportedIds((prev) => new Set(prev).add(c.id));
      loadedSounds().then(setRaw).catch(() => {});
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setImportingId(null);
    }
  };

  const doImportDirectUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!directUrl.trim() || importingId) return;
    setImportingId('direct');
    setErr(null);
    try {
      await importWebSound({
        url: directUrl.trim(),
        name: directName.trim() || undefined,
        kind: directKind,
        bars: directKind === 'loop' ? 2 : undefined,
        allowAi: true,
        provider: 'url',
      });
      setDirectUrl('');
      setDirectName('');
      setTab('custom');
      loadedSounds().then(setRaw).catch(() => {});
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setImportingId(null);
    }
  };

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="sound-drawer" role="dialog" aria-label="Sound and sample browser">
        <div className="drawer-head">
          <div>
            <h2>Sound Browser</h2>
            <p className="hint">
              {raw ? `${items.length} built-in · ${custom.sounds.length} custom · ${custom.packs.length} packs` : 'Loading Strudel sound banks…'}
            </p>
          </div>
          <button type="button" className="icon-x" onClick={onClose} aria-label="Close sound browser" />
        </div>

        <div className="sound-tabs" role="tablist" aria-label="Sound category">
          {(
            [
              ['all', 'All'],
              ['custom', `Custom${custom.sounds.length ? ` (${custom.sounds.length})` : ''}`],
              ['web', 'Find on Web'],
              ['synths', 'Synths'],
              ['banks', 'Drum Banks'],
              ['gm', 'GM Instruments'],
              ['samples', 'Samples'],
            ] as [BrowserTab, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? 'on' : ''}
              onClick={() => (setTab(id), setErr(null))}
            >
              {label}
            </button>
          ))}
        </div>

        {layers.length > 0 && onApplyToLayer && tab !== 'web' && (
          <label className="sound-target">
            <span>Apply to</span>
            <select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              {layers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.role})
                </option>
              ))}
            </select>
          </label>
        )}

        {err && <p className="alert">{err}</p>}

        {tab === 'custom' ? (
          <div className="sound-pane">
            <form className="sample-upload" onSubmit={doUpload}>
              <div
                className={`dropzone ${dragging ? 'over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  pickFiles(e.dataTransfer.files);
                }}
                onClick={() => fileInput.current?.click()}
              >
                <input
                  ref={fileInput}
                  type="file"
                  accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a,.webm"
                  multiple
                  hidden
                  onChange={(e) => e.target.files && pickFiles(e.target.files)}
                />
                {uploadFiles.length > 0 ? (
                  <span>
                    <strong>{uploadFiles.length === 1 ? uploadFiles[0].name : `${uploadFiles.length} audio files selected`}</strong>
                  </span>
                ) : (
                  <span>Drop `.wav`, `.mp3`, `.ogg`, or `.flac` here, or click to upload</span>
                )}
              </div>

              {uploadFiles.length > 0 && (
                <div className="upload-fields">
                  <div className="upload-row">
                    <label>
                      Sound name
                      <input value={uploadName} onChange={(e) => setUploadName(e.target.value)} placeholder="my_amen" required />
                    </label>
                    <label>
                      Type
                      <select value={uploadKind} onChange={(e) => setUploadKind(e.target.value as CustomSoundKind)}>
                        <option value="oneshot">One-shot</option>
                        <option value="loop">Loop / Beat</option>
                        <option value="melodic">Melodic</option>
                        <option value="fx">FX / Texture</option>
                      </select>
                    </label>
                  </div>
                  <div className="upload-row three">
                    <label>
                      Bars
                      <input type="number" min={1} max={32} value={uploadBars} onChange={(e) => setUploadBars(e.target.value)} placeholder={uploadKind === 'loop' ? '2' : '—'} />
                    </label>
                    <label>
                      BPM
                      <input type="number" min={40} max={240} value={uploadBpm} onChange={(e) => setUploadBpm(e.target.value)} placeholder="auto" />
                    </label>
                    <label>
                      Key
                      <input value={uploadKey} onChange={(e) => setUploadKey(e.target.value)} placeholder="C minor" />
                    </label>
                  </div>
                  <label>
                    Description for AI
                    <input value={uploadDesc} onChange={(e) => setUploadDesc(e.target.value)} placeholder="Dusty vinyl funk breakbeat, warm Rhodes chop…" />
                  </label>
                  <div className="upload-foot">
                    <label className="check-inline">
                      <input type="checkbox" checked={uploadAllowAi} onChange={(e) => setUploadAllowAi(e.target.checked)} />
                      Let AI use this sound
                    </label>
                    <button type="submit" className="primary" disabled={uploading}>
                      {uploading ? 'Saving…' : 'Save sound'}
                    </button>
                  </div>
                </div>
              )}
            </form>

            <div className="custom-section">
              <div className="custom-sec-head">
                <h3>Your Custom Sounds</h3>
                <span className="hint">AI sees every sound with “AI” on</span>
              </div>
              {custom.sounds.length === 0 ? (
                <p className="hint">No custom sounds yet. Upload an audio file above, drop files into `samples/`, or browse **Find on Web**.</p>
              ) : (
                <ul className="sound-list compact">
                  {custom.sounds.map((s) => (
                    <li key={s.id} className={`sound-row ${playingId === `custom:${s.id}` ? 'playing' : ''}`}>
                      <button
                        type="button"
                        className="sound-audition"
                        onClick={() => void preview(s.name, undefined, `custom:${s.id}`)}
                        title={s.description}
                      >
                        <span className="sound-play-dot" aria-hidden="true">
                          ▶
                        </span>
                        <span className="sound-name">{s.name}</span>
                        <span className="sound-meta">
                          {s.kind}
                          {s.bars ? ` · ${s.bars}b` : ''}
                          {s.source.provider ? ` · ${s.source.provider}` : ''}
                        </span>
                      </button>
                      <div className="sound-row-actions">
                        <button
                          type="button"
                          className={`ai-pill-btn ${s.allowAi ? 'on' : ''}`}
                          aria-pressed={s.allowAi}
                          title={s.allowAi ? 'AI can use this sound (click to disable)' : 'Hidden from AI (click to allow)'}
                          onClick={() => void updateCustomSound(s.id, { allowAi: !s.allowAi })}
                        >
                          AI
                        </button>
                        {targetId && onApplyToLayer && (
                          <button type="button" onClick={() => onApplyToLayer(targetId, s.name)}>
                            Apply
                          </button>
                        )}
                        {onAddLayer && (
                          <button type="button" onClick={() => onAddLayer(s.name, undefined, s)}>
                            + Layer
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-x"
                          aria-label={`Delete custom sound ${s.name}`}
                          onClick={() => void deleteCustomSound(s.id)}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="custom-section">
              <div className="custom-sec-head">
                <h3>Remote Strudel Packs</h3>
                <span className="hint">GitHub or `strudel.json`</span>
              </div>
              <form
                className="pack-add-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void doAddPack(packSource);
                }}
              >
                <input
                  value={packSource}
                  onChange={(e) => setPackSource(e.target.value)}
                  placeholder="github:owner/repo or https://…/strudel.json"
                  aria-label="Remote sample pack source"
                />
                <button type="submit" disabled={!packSource.trim() || !!addingPack}>
                  {addingPack === packSource ? 'Adding…' : 'Add'}
                </button>
              </form>

              {custom.packs.length > 0 && (
                <ul className="pack-list">
                  {custom.packs.map((p) => (
                    <li key={p.id} className="pack-row">
                      <div className="pack-info">
                        <strong>{p.name}</strong>
                        <span className="hint">
                          {p.soundNames.length} sounds · <code>{p.source}</code>
                        </span>
                      </div>
                      <div className="sound-row-actions">
                        <button
                          type="button"
                          className={`ai-pill-btn ${p.allowAi ? 'on' : ''}`}
                          aria-pressed={p.allowAi}
                          onClick={() => void toggleRemotePackAi(p.id, !p.allowAi)}
                        >
                          AI
                        </button>
                        <button type="button" className="icon-x" aria-label={`Remove pack ${p.name}`} onClick={() => void deleteRemotePack(p.id)} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              <div className="featured-packs">
                <p className="hint">Quick-add open Strudel packs:</p>
                {custom.featuredPacks.map((fp) => {
                  const installed = custom.packs.some((p) => p.source.toLowerCase() === fp.source.toLowerCase());
                  return (
                    <div key={fp.source} className="featured-pack-row">
                      <div>
                        <strong>{fp.name}</strong>
                        <p className="hint">{fp.description}</p>
                      </div>
                      <button
                        type="button"
                        disabled={installed || !!addingPack}
                        onClick={() => void doAddPack(fp.source, fp.name, fp.description)}
                      >
                        {installed ? 'Loaded' : addingPack === fp.source ? 'Loading…' : '+ Load'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : tab === 'web' ? (
          <div className="sound-pane">
            <form
              className="web-search-form"
              onSubmit={(e) => {
                e.preventDefault();
                void doWebSearch(webQuery);
              }}
            >
              <input
                type="search"
                value={webQuery}
                onChange={(e) => setWebQuery(e.target.value)}
                placeholder="Search web audio (e.g. funk break, rain thunder, pad, snare…)"
                aria-label="Search web sounds"
                autoFocus
              />
              <button type="submit" className="primary" disabled={!webQuery.trim() || webSearching}>
                {webSearching ? 'Searching…' : 'Search'}
              </button>
            </form>
            <div className="lane-tweak-chips">
              {['funk break', 'rain thunder', 'synth pad', 'vinyl crackle', 'snare', 'koto'].map((idea) => (
                <button key={idea} type="button" onClick={() => (setWebQuery(idea), void doWebSearch(idea))}>
                  {idea}
                </button>
              ))}
            </div>

            <ul className="sound-list compact">
              {webResults.map((r) => {
                const isPlaying = webPlayingUrl === r.url;
                const done = importedIds.has(r.id);
                return (
                  <li key={r.id} className={`sound-row ${isPlaying ? 'playing' : ''}`}>
                    <button
                      type="button"
                      className="sound-audition"
                      onClick={() => toggleWebAudio(r.url)}
                      title={r.license ? `${r.title} (${r.license})` : r.title}
                    >
                      <span className="sound-play-dot" aria-hidden="true">
                        {isPlaying ? '■' : '▶'}
                      </span>
                      <span className="sound-name">{r.title}</span>
                      <span className="sound-meta">
                        {r.provider}
                        {r.duration ? ` · ${Math.round(r.duration)}s` : ''}
                      </span>
                    </button>
                    <div className="sound-row-actions">
                      <button
                        type="button"
                        className={done ? '' : 'primary'}
                        disabled={done || importingId === r.id}
                        onClick={() => void doImportCandidate(r)}
                      >
                        {done ? 'Saved' : importingId === r.id ? 'Saving…' : 'Import'}
                      </button>
                    </div>
                  </li>
                );
              })}
              {webSearchedOnce && !webSearching && webResults.length === 0 && <li className="empty">No web audio found for “{webQuery}”.</li>}
            </ul>

            <form className="direct-url-form" onSubmit={doImportDirectUrl}>
              <h3>Or import a direct audio URL</h3>
              <input
                type="url"
                value={directUrl}
                onChange={(e) => setDirectUrl(e.target.value)}
                placeholder="https://example.com/breakbeat.wav"
                aria-label="Direct audio URL"
                required
              />
              <div className="upload-row">
                <input value={directName} onChange={(e) => setDirectName(e.target.value)} placeholder="Sound name (optional)" />
                <select value={directKind} onChange={(e) => setDirectKind(e.target.value as CustomSoundKind)}>
                  <option value="loop">Loop / Beat</option>
                  <option value="oneshot">One-shot</option>
                  <option value="melodic">Melodic</option>
                  <option value="fx">FX / Texture</option>
                </select>
                <button type="submit" disabled={!directUrl.trim() || importingId === 'direct'}>
                  {importingId === 'direct' ? 'Importing…' : 'Fetch'}
                </button>
              </div>
            </form>
          </div>
        ) : (
          <>
            <div className="sound-controls">
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search sounds (e.g. piano, 909, sawtooth, gm_epiano…)"
                aria-label="Search sounds"
                autoFocus
              />
            </div>

            <ul className="sound-list">
              {filtered.map((item: SoundItem) => (
                <li key={item.id} className={`sound-row ${playingId === item.id ? 'playing' : ''}`}>
                  <button
                    type="button"
                    className="sound-audition"
                    onClick={() => void preview(item.sound, item.bank, item.id)}
                    title="Click to audition"
                  >
                    <span className="sound-play-dot" aria-hidden="true">
                      ▶
                    </span>
                    <span className="sound-name">{item.bank ?? item.sound}</span>
                    <span className="sound-meta">{item.bank ? item.label.replace(`${item.bank} `, '') : item.category === 'gm' ? item.label : item.category}</span>
                  </button>
                  <div className="sound-row-actions">
                    {targetId && onApplyToLayer && (
                      <button
                        type="button"
                        onClick={() => {
                          onApplyToLayer(targetId, item.sound, item.bank);
                          void preview(item.sound, item.bank, item.id);
                        }}
                      >
                        Apply
                      </button>
                    )}
                    {onAddLayer && (
                      <button
                        type="button"
                        onClick={() => {
                          onAddLayer(item.sound, item.bank);
                          void preview(item.sound, item.bank, item.id);
                        }}
                      >
                        + Layer
                      </button>
                    )}
                  </div>
                </li>
              ))}
              {raw && filtered.length === 0 && <li className="empty">No sounds match “{q}”.</li>}
            </ul>
          </>
        )}
      </aside>
    </div>
  );
}
