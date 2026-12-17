// Two hand-written layered tracks used by the browser test (no AI needed).
const L = (id, role, code, gain = 1) => ({ id, name: id, role, code, gain, muted: false, solo: false });
const T = (id, name, bpm, key, layers) => ({ schemaVersion: 1, id, name, bpm, key, tags: ['test'], layers, chat: [], createdAt: 1, updatedAt: 1 });
export const A = T('a', 'Night Drive', 120, 'A minor', [
  L('Kick', 'drums', 's("bd*4").bank("RolandTR909")'),
  L('Hats', 'drums', 's("[~ hh]*4").bank("RolandTR909").gain(0.5)'),
  L('Bass', 'bass', 'note("<a1 a1 f1 g1>*4").s("sawtooth").lpf(sine.range(300,1200).slow(8)).decay(0.15).sustain(0)'),
  L('Chords', 'chords', 'chord("<Am7 F^7 G Em7>").voicing().s("triangle").gain(0.35).room(0.4)'),
]);
export const B = T('b', 'Tape Garden', 84, 'D minor', [
  L('Drums', 'drums', 's("bd ~ [~ bd] ~, ~ sd ~ sd").gain(0.9)'),
  L('Keys', 'pad', 'note("<[d3,f3,a3] [bb2,d3,f3]>").s("piano").gain(0.5).room(0.5)'),
]);
