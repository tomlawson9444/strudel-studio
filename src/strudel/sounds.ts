// Pure helpers for browsing and swapping Strudel sounds/banks (unit-testable in Node).

export type SoundCategory = 'all' | 'synths' | 'banks' | 'gm' | 'samples';

export interface SoundItem {
  id: string;
  label: string;
  sound: string;
  bank?: string;
  category: Exclude<SoundCategory, 'all'>;
}

const SYNTH_NAMES = new Set([
  'sine',
  'triangle',
  'square',
  'sawtooth',
  'supersaw',
  'pulse',
  'white',
  'pink',
  'brown',
  'crackle',
  'zzfx',
  'sbd',
]);

/** Replace or attach `.s("...")` / `.bank("...")` in a Strudel layer expression. */
export function applySoundToCode(code: string, sound: string, bank?: string): string {
  const trimmed = code.trim();
  if (bank) {
    if (/\.bank\(\s*["'`][^"'`]+["'`]\s*\)/.test(trimmed)) {
      return trimmed.replace(/\.bank\(\s*["'`][^"'`]+["'`]\s*\)/, `.bank("${bank}")`);
    }
    return `${trimmed}.bank("${bank}")`;
  }
  if (/\.(s|sound)\(\s*["'`][^"'`]+["'`]\s*\)/.test(trimmed)) {
    return trimmed.replace(/\.(s|sound)\(\s*["'`][^"'`]+["'`]\s*\)/, `.$1("${sound}")`);
  }
  if (/^(s|sound)\(\s*["'`][^"'`]+["'`]\s*\)/.test(trimmed)) {
    return trimmed.replace(/^(s|sound)\(\s*["'`][^"'`]+["'`]\s*\)/, `$1("${sound}")`);
  }
  return `(${trimmed}).s("${sound}")`;
}

/** Categorize raw Strudel soundMap keys into browsable items (grouping drum machine banks). */
export function categorizeSounds(all: string[]): SoundItem[] {
  const items: SoundItem[] = [];
  const banks = new Map<string, string[]>();

  for (const name of all) {
    if (name.startsWith('gm_')) {
      items.push({
        id: `gm:${name}`,
        label: name.slice(3).replace(/_/g, ' '),
        sound: name,
        category: 'gm',
      });
    } else if (SYNTH_NAMES.has(name)) {
      items.push({ id: `synth:${name}`, label: name, sound: name, category: 'synths' });
    } else if (name.includes('_')) {
      const idx = name.indexOf('_');
      const bank = name.slice(0, idx);
      const hit = name.slice(idx + 1);
      if (!banks.has(bank)) banks.set(bank, []);
      banks.get(bank)!.push(hit);
    } else {
      items.push({ id: `sample:${name}`, label: name, sound: name, category: 'samples' });
    }
  }

  for (const [bank, hits] of [...banks.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const previewHit = hits.includes('bd') ? 'bd' : hits.includes('sd') ? 'sd' : hits[0];
    items.push({
      id: `bank:${bank}`,
      label: `${bank} (${hits.slice(0, 5).join(', ')}${hits.length > 5 ? '…' : ''})`,
      sound: previewHit,
      bank,
      category: 'banks',
    });
  }

  return items;
}
