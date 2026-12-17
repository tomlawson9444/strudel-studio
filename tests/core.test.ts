import { describe, it, expect, beforeAll } from 'vitest';
import { compile, compileLayer, compilePattern, bpmToCps, audibleLayers, layerExpr } from '../src/strudel/compile';
import { buildZip } from '../src/export/zip';
import { applySoundToCode, categorizeSounds } from '../src/strudel/sounds';
import { buildDefaultArrangement } from '../src/ui/Arranger';
import { keyRoot, semitonesBetween, speedFactor } from '../src/merge/music';
import { mixLayers, arrangeTracks } from '../src/merge/mixer';
import { codeToHash, hashToCode, importTrack, projectJson, codeFile } from '../src/export/exports';
import { applyPatch, describeChanges } from '../src/patch';
import { detectLoopBars, trackBars, barsToSeconds, formatTime } from '../src/strudel/length';
import { parseAgyEvent, parseAgyModels } from '../server/antigravity';
import { extractPackSoundNames, formatCustomSoundsForAi, packManifestUrls, sanitizeSoundName } from '../server/samples';
import { isSafePublicUrl } from '../server/webSounds';
import { estimateWaterMl, formatWater, waterEquivalents, waterQuip } from '../src/water';
import type { Layer, Track } from '../shared/track';

const layer = (id: string, role: Layer['role'], code: string, extra: Partial<Layer> = {}): Layer => ({
  id,
  name: id,
  role,
  code,
  gain: 1,
  muted: false,
  solo: false,
  ...extra,
});

const track = (name: string, bpm: number, key: string, layers: Layer[]): Track => ({
  schemaVersion: 1,
  id: name,
  name,
  bpm,
  key,
  tags: [],
  layers,
  chat: [],
  createdAt: 0,
  updatedAt: 0,
});

const A = track('A', 120, 'C minor', [
  layer('kick', 'drums', 's("bd*4")'),
  layer('bass', 'bass', 'note("c2 eb2 g1 bb1").s("sawtooth").lpf(600)'),
]);
const B = track('B', 90, 'E minor', [
  layer('hats', 'drums', 's("hh*8").gain(0.5)'),
  layer('pad', 'pad', 'note("<[e3,g3,b3] [c3,e3,g3]>").s("triangle")', { gain: 0.5 }),
]);

// Real Strudel evaluation in Node: proves compiled code is valid, not just plausible strings.
let evalStrudel: (code: string) => Promise<any>;
beforeAll(async () => {
  const core: any = await import('@strudel/core');
  const mini: any = await import('@strudel/mini');
  const tonal: any = await import('@strudel/tonal');
  const { transpiler } = await import('@strudel/transpiler');
  await core.evalScope(core, mini, tonal, { setcps: () => {} });
  mini.miniAllStrings();
  evalStrudel = async (code) => (await core.evaluate(code, transpiler)).pattern;
});

describe('compile', () => {
  it('stacks layers and sets tempo from bpm', () => {
    const code = compile(A);
    expect(code).toContain(`setcps(${bpmToCps(120)})`);
    expect(code).toContain('stack(');
    expect(bpmToCps(120)).toBe(0.5);
  });

  it('applies mixer gain, mute and solo', () => {
    expect(compilePattern({ layers: [layer('x', 'lead', 's("a")', { gain: 0.5 })] })).toBe('(s("a")).postgain(0.5)');
    expect(audibleLayers([layer('a', 'drums', 'x', { muted: true }), layer('b', 'bass', 'y')]).map((l) => l.id)).toEqual(['b']);
    expect(audibleLayers([layer('a', 'drums', 'x', { solo: true }), layer('b', 'bass', 'y')]).map((l) => l.id)).toEqual(['a']);
    expect(compilePattern({ layers: [] })).toBe('silence');
  });

  it('produces code Strudel evaluates, with events from every layer', async () => {
    const pat = await evalStrudel(compilePattern(A));
    const haps = pat.queryArc(0, 1);
    expect(haps.filter((h: any) => h.value.s === 'bd')).toHaveLength(4);
    expect(haps.filter((h: any) => h.value.s === 'sawtooth')).toHaveLength(4);
  });
});

describe('music helpers', () => {
  it('reads key roots and finds the shortest transposition', () => {
    expect(keyRoot('F# minor')).toBe(6);
    expect(keyRoot('Bb major')).toBe(10);
    expect(keyRoot('none')).toBeNull();
    expect(semitonesBetween('E minor', 'C minor')).toBe(-4);
    expect(semitonesBetween('C', 'G')).toBe(-5);
    expect(semitonesBetween('C', 'F#')).toBe(-6);
  });

  it('snaps tempo ratios to half/double time', () => {
    expect(speedFactor(140, 70)).toBe(2);
    expect(speedFactor(90, 120)).toBe(1);
    expect(speedFactor(60, 128)).toBe(0.5);
  });
});

describe('layer mixer', () => {
  it('takes picked layers, transposes pitched ones, leaves drums alone', async () => {
    const t = mixLayers(
      A,
      B,
      [
        { layerId: 'kick', from: 'a', gain: 1 },
        { layerId: 'pad', from: 'b', gain: 0.4 },
        { layerId: 'hats', from: 'b', gain: 0.7 },
      ],
      { bpm: 120, key: 'C minor', keepFeel: false, matchKey: true },
    );
    expect(t.layers.map((l) => l.name)).toEqual(['kick', 'pad', 'hats']);
    expect(t.layers[1].code).toContain('.transpose(-4)');
    expect(t.layers[2].code).not.toContain('transpose');
    expect(t.parents?.map((p) => p.name)).toEqual(['A', 'B']);
    const pat = await evalStrudel(compilePattern(t));
    expect(pat.queryArc(0, 1).length).toBeGreaterThan(8);
  });
});

describe('arrangement', () => {
  it('sequences A, crossfade, B and ramps gain across the crossfade', async () => {
    const t = arrangeTracks(A, B, { barsA: 2, barsB: 2, crossfadeBars: 4, bpm: 120, matchKey: false, returnToA: false });
    expect(t.arrangement?.map((s) => s.bars)).toEqual([2, 4, 2]);
    const pat = await evalStrudel(compilePattern(t));
    // Kick during the fade: fades from ~1 to ~0 across bars 2..6.
    const kicks = pat.queryArc(2, 6).filter((h: any) => h.value.s === 'bd');
    const gains = kicks.map((h: any) => h.value.postgain);
    expect(gains[0]).toBeCloseTo(1, 1);
    expect(gains.at(-1)).toBeLessThan(0.1);
    // Only B in the last section.
    const end = pat.queryArc(6, 8);
    expect(end.some((h: any) => h.value.s === 'bd')).toBe(false);
    expect(end.some((h: any) => h.value.s === 'hh')).toBe(true);
  });
});

describe('exports and imports', () => {
  it('round-trips strudel.cc hashes, including unicode', () => {
    const code = '// ünïcode ✓\ns("bd sd")';
    expect(hashToCode(codeToHash(code))).toBe(code);
  });

  it('round-trips project JSON', () => {
    const back = importTrack(projectJson(A));
    expect(back.layers).toEqual(A.layers);
    expect(back.id).not.toBe(A.id);
  });

  it('imports a code file as raw code with tempo', () => {
    const t = importTrack(codeFile(A), 'x.js');
    expect(t.rawCode).toContain('stack(');
    expect(t.bpm).toBe(120);
    expect(t.name).toBe('A');
  });

  it('imports a strudel.cc link', () => {
    const t = importTrack(`https://strudel.cc/#${codeToHash('setcps(0.5)\ns("bd*2")')}`);
    expect(t.rawCode).toContain('s("bd*2")');
    expect(t.bpm).toBe(120);
  });
});

describe('AI patches', () => {
  it('updates, adds and removes layers', () => {
    const t = applyPatch(A, {
      approach: '',
      formBars: 0,
      bpm: 124,
      key: 'C minor',
      notes: '',
      changes: [
        { op: 'update', layerId: 'bass', name: 'Darker bass', role: 'bass', code: 'note("c1").s("sawtooth").lpf(300)' },
        { op: 'remove', layerId: 'kick', name: '', role: 'drums', code: '' },
        { op: 'add', layerId: '', name: 'Clap', role: 'drums', code: 's("~ cp")' },
      ],
    });
    expect(t.bpm).toBe(124);
    expect(t.layers.map((l) => l.name)).toEqual(['Darker bass', 'Clap']);
    expect(t.layers[0].id).toBe('bass');
  });

  it('clears raw code once Claude has rewritten it as layers', () => {
    const raw = { ...A, layers: [], rawCode: 's("bd")' };
    const t = applyPatch(raw, { approach: '', formBars: 0, bpm: 120, key: 'none', notes: '', changes: [{ op: 'add', layerId: '', name: 'Kick', role: 'drums', code: 's("bd")' }] });
    expect(t.rawCode).toBeUndefined();
    expect(t.layers).toHaveLength(1);
  });
});

describe('describing an AI change', () => {
  it('lists added, changed and removed layers, and tempo', () => {
    const before = A;
    const after = applyPatch(A, {
      approach: '',
      formBars: 0,
      bpm: 124,
      key: A.key,
      notes: '',
      changes: [
        { op: 'update', layerId: A.layers[1].id, name: A.layers[1].name, role: 'bass', code: 'note("a1").s("sawtooth")' },
        { op: 'remove', layerId: A.layers[0].id, name: '', role: 'drums', code: '' },
        { op: 'add', layerId: '', name: 'Lead', role: 'lead', code: 'note("e5")' },
      ],
    });
    const c = describeChanges(before, after);
    expect(c.added.map((x) => x.name)).toEqual(['Lead']);
    expect(c.changed.map((x) => x.name)).toEqual([A.layers[1].name]);
    expect(c.removed).toEqual([A.layers[0].name]);
    expect(c.bpm).toEqual([A.bpm, 124]);
    expect(c.key).toBeUndefined();
  });
});

describe('track length', () => {
  it('finds the bar count after which all layers repeat', async () => {
    const kick = await evalStrudel('s("bd*4")');
    const bass = await evalStrudel('note("<a1 a1 f1 g1>")');
    const lead = await evalStrudel('note("<c4 d4 e4>").mask("<0 1>")');
    expect(detectLoopBars([kick])).toBe(1);
    expect(detectLoopBars([kick, bass])).toBe(4);
    // <3 items> with a <2-step> mask repeats after 6 bars
    expect(detectLoopBars([kick, lead])).toBe(6);
    // a filter following a slow sine wave repeats with the wave
    expect(detectLoopBars([await evalStrudel('note("a1*4").lpf(sine.range(300, 1200).slow(8))')])).toBe(8);
    // 5 notes of 8 bars each
    expect(detectLoopBars([kick, await evalStrudel('note("<c4 d4 e4 f4 g4>").slow(8)')])).toBe(40);
  });

  it('gives up on patterns that never repeat, and ignores failed layers', async () => {
    expect(detectLoopBars([await evalStrudel('s("hh*8").degradeBy(0.5)')])).toBeNull();
    expect(detectLoopBars([null, await evalStrudel('s("bd")')])).toBe(1);
  });

  it('prefers the longer of the declared form and the detected loop', () => {
    expect(trackBars({ formBars: 16 }, 8)).toBe(16);
    expect(trackBars({ formBars: 4 }, 8)).toBe(8);
    expect(trackBars({}, null)).toBeNull();
    expect(trackBars({ arrangement: [{ bars: 8 }, { bars: 4 }] }, 2)).toBe(12);
  });

  it('converts bars to time', () => {
    expect(barsToSeconds(16, 120)).toBe(32);
    expect(formatTime(65.9)).toBe('1:05');
  });
});

describe('Antigravity CLI parsers', () => {
  it('parses agy models output and ignores spinner lines', () => {
    const raw = [
      '\r\x1b[2KFetching available models...',
      'gemini-4-neon-high\tGemini 4 Neon (High)',
      'claude-opus-5-5-high   Claude Opus 5.5 (High)',
      'gemini-4-neon-high\tDuplicate',
      '',
    ].join('\n');
    expect(parseAgyModels(raw)).toEqual([
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
      { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
    ]);
  });

  it('parses agy stream-json init, step_update and result events', () => {
    expect(parseAgyEvent('{"event":"init","init":{"model":"gemini-4-neon-high"}}')).toEqual({
      kind: 'init',
      model: 'gemini-4-neon-high',
    });
    expect(parseAgyEvent('{"event":"step_update","step_update":{"step_type":"user_input","state":"DONE"}}')).toEqual({
      kind: 'thinking',
    });
    expect(parseAgyEvent('{"event":"step_update","step_update":{"step_type":"agent_response","state":"ACTIVE","text_delta":"{"}}')).toEqual({
      kind: 'writing',
    });
    expect(
      parseAgyEvent(
        '{"event":"result","result":{"status":"SUCCESS","response":"{\\"ok\\":true}","structured_output":{"ok":true},"duration_seconds":2.5,"num_turns":1}}',
      ),
    ).toEqual({
      kind: 'result',
      status: 'SUCCESS',
      response: '{"ok":true}',
      error: undefined,
      structured_output: { ok: true },
      duration_seconds: 2.5,
      num_turns: 1,
    });
    expect(parseAgyEvent('not json')).toBeNull();
  });
});

describe('studio upgrades', () => {
  it('compiles per-layer FX macros and single-layer stems safely without ASI bugs', async () => {
    const l = { ...A.layers[0], fx: { lpf: 1200, room: 0.4, pan: 0.25 } };
    expect(layerExpr(l, 1)).toBe('(s("bd*4")).lpf(1200).room(0.4).pan(0.25)');
    const stem = compileLayer(A, l);
    expect(stem).toContain('setcps(0.5);');
    expect(stem).toContain('.lpf(1200).room(0.4).pan(0.25)');
    expect(stem).not.toContain('sawtooth');
    // Verify Strudel evaluates a parenthesized single-layer pattern after setcps(); cleanly
    const pat = await evalStrudel(stem.replace(/setcps\([^)]+\);/, ''));
    expect(pat.queryArc(0, 1).length).toBeGreaterThan(0);
  });

  it('builds a valid uncompressed PKZIP archive', () => {
    const data = new TextEncoder().encode('hello stem');
    const zip = buildZip([{ name: '01-kick.wav', data }]);
    // PK\x03\x04 local header and PK\x05\x06 EOCD
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);
    const eocdOffset = zip.length - 22;
    expect(zip[eocdOffset]).toBe(0x50);
    expect(zip[eocdOffset + 1]).toBe(0x4b);
    expect(zip[eocdOffset + 2]).toBe(0x05);
    expect(zip[eocdOffset + 3]).toBe(0x06);
  });

  it('applies sounds and banks cleanly to layer code and categorizes sounds', () => {
    expect(applySoundToCode('note("c3 e3").s("sawtooth").lpf(800)', 'gm_epiano1')).toBe('note("c3 e3").s("gm_epiano1").lpf(800)');
    expect(applySoundToCode('s("bd sd").bank("RolandTR808")', 'bd', 'RolandTR909')).toBe('s("bd sd").bank("RolandTR909")');
    expect(applySoundToCode('s("bd sd")', 'bd', 'RolandTR909')).toBe('s("bd sd").bank("RolandTR909")');
    const items = categorizeSounds(['sawtooth', 'gm_acoustic_bass', 'RolandTR909_bd', 'RolandTR909_hh', 'piano']);
    expect(items.find((i) => i.sound === 'sawtooth')?.category).toBe('synths');
    expect(items.find((i) => i.sound === 'gm_acoustic_bass')?.category).toBe('gm');
    expect(items.find((i) => i.bank === 'RolandTR909')?.category).toBe('banks');
    expect(items.find((i) => i.sound === 'piano')?.category).toBe('samples');
  });

  it('builds a 4-section default song arrangement', () => {
    const secs = buildDefaultArrangement(A.layers);
    expect(secs).toHaveLength(4);
    expect(secs.map((s) => s.name)).toEqual(['Intro', 'Main', 'Breakdown', 'Drop']);
  });

  it('sanitizes custom sound names, resolves pack URLs, blocks local SSRF hosts, and formats AI catalog', () => {
    expect(sanitizeSoundName('My Funk Break (120bpm).wav')).toBe('my_funk_break_120bpm');
    expect(sanitizeSoundName('808-kick.mp3')).toBe('s_808_kick');
    expect(packManifestUrls('github:eddyflux/crate')[0]).toBe('https://raw.githubusercontent.com/eddyflux/crate/main/strudel.json');
    expect(extractPackSoundNames({ _base: 'https://x/', crate_bd: ['a.wav'], crate_sd: ['b.wav'] })).toEqual(['crate_bd', 'crate_sd']);
    expect(isSafePublicUrl('https://upload.wikimedia.org/a.ogg')).not.toBeNull();
    expect(isSafePublicUrl('http://127.0.0.1:8790/api/health')).toBeNull();
    expect(isSafePublicUrl('http://192.168.1.5/test.wav')).toBeNull();
    expect(isSafePublicUrl('file:///etc/passwd')).toBeNull();

    const block = formatCustomSoundsForAi({
      sounds: [
        {
          id: '1',
          name: 'amen_break',
          kind: 'loop',
          bars: 2,
          bpm: 130,
          description: 'Crisp jungle breakbeat',
          tags: ['web'],
          files: ['amen_break.wav'],
          allowAi: true,
          source: { kind: 'upload' },
          addedAt: 0,
        },
        {
          id: '2',
          name: 'hidden_hit',
          kind: 'oneshot',
          description: 'Do not share',
          tags: [],
          files: ['hidden.wav'],
          allowAi: false,
          source: { kind: 'upload' },
          addedAt: 0,
        },
      ],
      packs: [{ id: 'p1', name: 'Crate', source: 'github:eddyflux/crate', soundNames: ['crate_bd', 'crate_sd'], allowAi: true, addedAt: 0 }],
    });
    expect(block).toContain('amen_break (loop, 2 bars, 130 bpm)');
    expect(block).toContain('loopAt(2)');
    expect(block).toContain('crate_bd crate_sd');
    expect(block).not.toContain('hidden_hit');
  });

  it('estimates AI cooling water and generates escalating funny comparisons', () => {
    const ml = estimateWaterMl({ inputTokens: 2000, outputTokens: 2000, thinkingTokens: 1000, cacheReadTokens: 10000 });
    // 3000 * 0.015 (45) + 2000 * 0.002 (4) + 10000 * 0.0003 (3) = 52 mL
    expect(ml).toBeCloseTo(52, 2);
    expect(formatWater(0)).toBe('0 mL');
    expect(formatWater(52)).toBe('52 mL');
    expect(formatWater(1450)).toBe('1.45 L');
    expect(waterQuip(0).headline).toContain('Bone dry');
    expect(waterQuip(60).headline).toContain('espresso');
    expect(waterQuip(25_000).headline).toContain('ten-litre jugs');
    expect(waterQuip(5_000_000_000).headline).toContain('Olympic swimming pools');
    expect(waterEquivalents(10_000).find((e) => e.label.includes('10-litre'))?.value).toBe('1');
  });
});
