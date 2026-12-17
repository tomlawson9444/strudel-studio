// A textarea with lightweight Strudel highlighting drawn behind it:
// mini-notation strings, method names, numbers and comments.
import { useMemo } from 'react';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function highlight(code: string): string {
  const re = /(\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`[^`]*`?)|(\.[A-Za-z_]\w*)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*(?=\())/g;
  let out = '';
  let last = 0;
  for (let m; (m = re.exec(code)); ) {
    out += esc(code.slice(last, m.index));
    const [t, comment, str, method, num, fn] = m;
    const cls = comment ? 'c' : str ? 's' : method ? 'm' : num ? 'n' : fn ? 'f' : '';
    out += `<span class="tk-${cls}">${esc(t)}</span>`;
    last = m.index + t.length;
  }
  return out + esc(code.slice(last)) + '\n';
}

export function CodeBox({
  value,
  onChange,
  label,
  minRows = 1,
  className = '',
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  minRows?: number;
  className?: string;
}) {
  const html = useMemo(() => highlight(value), [value]);
  return (
    <div className={`codebox ${className}`} style={{ ['--min-rows' as any]: minRows }}>
      <pre aria-hidden="true" dangerouslySetInnerHTML={{ __html: html }} />
      <textarea
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // Tab inserts two spaces instead of leaving the editor; Esc then Tab still moves focus.
          if (e.key === 'Tab' && !e.shiftKey && !e.altKey) {
            const t = e.currentTarget;
            if (t.dataset.escaped === '1') return;
            e.preventDefault();
            const { selectionStart: a, selectionEnd: b } = t;
            onChange(value.slice(0, a) + '  ' + value.slice(b));
            requestAnimationFrame(() => t.setSelectionRange(a + 2, a + 2));
          }
          e.currentTarget.dataset.escaped = e.key === 'Escape' ? '1' : '0';
        }}
        aria-label={label}
      />
    </div>
  );
}
