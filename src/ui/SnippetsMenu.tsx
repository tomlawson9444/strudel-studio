import { useEffect, useRef, useState } from 'react';
import { SnippetStore } from '../store/db';
import type { LayerSnippet } from '../../shared/track';

/** Reusable saved-layer snippet shelf: drop any saved groove, bass or synth patch into the current track. */
export function SnippetsMenu({ onInsert }: { onInsert: (s: LayerSnippet) => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<LayerSnippet[]>([]);
  const ref = useRef<HTMLDivElement>(null);

  const load = async () => setItems(await SnippetStore.list());

  useEffect(() => {
    if (!open) return;
    void load();
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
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

  return (
    <div className="snippets" ref={ref}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}>
        Snippets
      </button>
      {open && (
        <div className="snippets-panel" role="dialog" aria-label="Saved layer snippets">
          <div className="snippets-head">
            <strong>Saved layer snippets</strong>
            <span className="hint">{items.length} saved</span>
          </div>
          {items.length === 0 ? (
            <p className="hint">
              No snippets yet. Click the bookmark button on any layer to save it here for reuse in other tracks.
            </p>
          ) : (
            <ul className="snippets-list">
              {items.map((s) => (
                <li key={s.id} className="snippet-row">
                  <div className="snippet-info">
                    <strong>{s.name}</strong>
                    <span className="hint">{s.role}</span>
                    <code>{s.code.slice(0, 72)}{s.code.length > 72 ? '…' : ''}</code>
                  </div>
                  <div className="snippet-actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        onInsert(s);
                        setOpen(false);
                      }}
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      className="icon-x"
                      aria-label={`Delete snippet ${s.name}`}
                      onClick={async () => {
                        await SnippetStore.remove(s.id);
                        await load();
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
