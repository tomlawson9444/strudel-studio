import { uid, type Layer, type Section } from '../../shared/track';
import { barsToSeconds, formatTime } from '../strudel/length';

/** Build a sensible 4-section arrangement (Intro → Main → Breakdown → Drop) from the track's layers. */
export function buildDefaultArrangement(layers: Layer[]): Section[] {
  const allIds = layers.map((l) => l.id);
  const rhythm = layers.filter((l) => l.role === 'drums' || l.role === 'bass').map((l) => l.id);
  const melodic = layers.filter((l) => l.role !== 'drums').map((l) => l.id);
  const intro = melodic.length ? melodic.slice(0, Math.max(1, Math.ceil(melodic.length / 2))) : allIds.slice(0, 1);
  const breakdown = melodic.length ? melodic : allIds.slice(0, Math.max(1, allIds.length - 1));
  return [
    { id: uid(), name: 'Intro', bars: 4, layerIds: intro.length ? intro : allIds },
    { id: uid(), name: 'Main', bars: 8, layerIds: allIds },
    { id: uid(), name: 'Breakdown', bars: 4, layerIds: breakdown.length ? breakdown : rhythm.length ? rhythm : allIds },
    { id: uid(), name: 'Drop', bars: 8, layerIds: allIds },
  ];
}

/** Visual section × layer song arranger matrix that edits `track.arrangement`. */
export function Arranger({
  layers,
  colors,
  bpm,
  arrangement,
  onChange,
}: {
  layers: Layer[];
  colors: Record<string, string>;
  bpm: number;
  arrangement?: Section[];
  onChange: (next: Section[] | undefined, snapshot?: string) => void;
}) {
  const sections = arrangement ?? [];
  const totalBars = sections.reduce((sum, s) => sum + Math.max(0, s.bars), 0);

  const setSections = (next: Section[], snap?: string) => onChange(next.length ? next : undefined, snap);

  const toggleCell = (secId: string, layerId: string) => {
    setSections(
      sections.map((s) => {
        if (s.id !== secId) return s;
        const has = s.layerIds.includes(layerId);
        return { ...s, layerIds: has ? s.layerIds.filter((x) => x !== layerId) : [...s.layerIds, layerId] };
      }),
    );
  };

  const updateSection = (secId: string, patch: Partial<Section>) => {
    setSections(sections.map((s) => (s.id === secId ? { ...s, ...patch } : s)));
  };

  const moveSection = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= sections.length) return;
    const copy = [...sections];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    setSections(copy, 'Reordered arrangement');
  };

  const addSection = () => {
    const names = ['Intro', 'Verse', 'Chorus', 'Breakdown', 'Bridge', 'Drop', 'Outro'];
    const name = names.find((n) => !sections.some((s) => s.name === n)) ?? `Section ${sections.length + 1}`;
    setSections([...sections, { id: uid(), name, bars: 4, layerIds: layers.map((l) => l.id) }], `Added ${name} section`);
  };

  if (!sections.length) {
    return (
      <div className="arranger-empty">
        <p className="hint">
          Currently looping all layers continuously. Create sections to arrange an Intro, Main groove, Breakdown and Drop.
        </p>
        <div className="arranger-empty-actions">
          <button
            type="button"
            className="primary"
            onClick={() => setSections(buildDefaultArrangement(layers), 'Created song arrangement')}
          >
            Create 4-section arrangement
          </button>
          <button type="button" onClick={addSection}>
            Start with one section
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="arranger">
      <div className="arranger-bar">
        <span className="hint">
          {sections.length} sections · {totalBars} bars ({formatTime(barsToSeconds(totalBars, bpm))})
        </span>
        <div className="arranger-bar-actions">
          <button type="button" onClick={addSection}>
            + Section
          </button>
          <button type="button" className="link" onClick={() => onChange(undefined, 'Cleared arrangement')}>
            Clear arrangement (loop all)
          </button>
        </div>
      </div>

      <div className="arranger-scroll">
        <table className="arranger-grid">
          <thead>
            <tr>
              <th className="arr-layer-col">Layer</th>
              {sections.map((s, idx) => (
                <th key={s.id} className="arr-sec-col">
                  <div className="arr-sec-head">
                    <input
                      className="arr-sec-name"
                      value={s.name}
                      onChange={(e) => updateSection(s.id, { name: e.target.value })}
                      aria-label={`Section ${idx + 1} name`}
                    />
                    <div className="arr-sec-meta">
                      <label>
                        <input
                          type="number"
                          min={1}
                          max={64}
                          value={s.bars}
                          onChange={(e) => updateSection(s.id, { bars: Math.max(1, Number(e.target.value) || 1) })}
                          aria-label={`${s.name} bars`}
                        />
                        <span>bars</span>
                      </label>
                      <div className="arr-sec-btns">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveSection(idx, -1)}
                          title="Move left"
                          aria-label={`Move ${s.name} left`}
                        >
                          ‹
                        </button>
                        <button
                          type="button"
                          disabled={idx === sections.length - 1}
                          onClick={() => moveSection(idx, 1)}
                          title="Move right"
                          aria-label={`Move ${s.name} right`}
                        >
                          ›
                        </button>
                        <button
                          type="button"
                          onClick={() => setSections(sections.filter((x) => x.id !== s.id), `Removed ${s.name}`)}
                          title="Remove section"
                          aria-label={`Remove ${s.name}`}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {layers.map((l) => (
              <tr key={l.id}>
                <td className="arr-layer-name">
                  <span className="arr-swatch" style={{ background: colors[l.id] }} />
                  <span>{l.name}</span>
                </td>
                {sections.map((s) => {
                  const active = s.layerIds.includes(l.id);
                  return (
                    <td key={s.id}>
                      <button
                        type="button"
                        className={`arr-cell ${active ? 'on' : ''}`}
                        style={{ ['--c' as any]: colors[l.id] }}
                        aria-pressed={active}
                        aria-label={`${l.name} in ${s.name}`}
                        onClick={() => toggleCell(s.id, l.id)}
                      >
                        {active ? '●' : ''}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
