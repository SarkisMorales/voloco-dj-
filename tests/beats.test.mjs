import test from 'node:test';
import assert from 'node:assert/strict';
import { BEATS, progression, renderBeat } from '../js/beats.js';
import { analyzeBeat } from '../js/analysis.js';
import { SCALES, maskFor } from '../js/theory.js';

test('los acordes de las bases salen de la escala elegida', () => {
  assert.deepEqual(progression(9, 'minor'), [[9, 0, 4], [5, 9, 0], [0, 4, 7], [7, 11, 2]]);
  assert.deepEqual(progression(0, 'major'), [[0, 4, 7], [7, 11, 2], [9, 0, 4], [5, 9, 0]]);
  for (const s of Object.keys(SCALES)) {
    if (SCALES[s].steps.length !== 7) continue;
    for (const pc of progression(3, s).flat()) assert.ok(maskFor(3, s)[pc], `${s}: ${pc}`);
  }
});

for (const kind of Object.keys(BEATS)) {
  test(`base ${kind}: dura compases exactos, sin saltos al repetir ni picos cortados`, () => {
    const sr = 24000, { bpm } = BEATS[kind];
    const { L, R } = renderBeat({ kind, root: 9, scale: 'minor', bpm, sr });
    const bars = L.length / ((240 / bpm) * sr);
    assert.ok(Math.abs(bars - Math.round(bars)) < 1e-3, `${bars} compases`);
    let peak = 0, step = 0;
    for (let i = 1; i < L.length; i++) {
      assert.ok(Number.isFinite(L[i]) && Number.isFinite(R[i]));
      peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
      step = Math.max(step, Math.abs(L[i] - L[i - 1]));
    }
    assert.ok(peak > 0.3 && peak < 0.93, `pico ${peak}`);
    assert.ok(Math.abs(L[0] - L.at(-1)) <= step, 'empalme');
  });
}

test('el detector reconoce la tonalidad y el tempo de las bases incluidas', () => {
  for (const [kind, root, scale] of [['trap', 9, 'minor'], ['regueton', 2, 'minor'], ['cumbia', 4, 'minor'], ['balada', 0, 'major']]) {
    const sr = 44100, { bpm } = BEATS[kind];
    const { L } = renderBeat({ kind, root, scale, bpm, sr });
    const x = new Float32Array(L.length * 2);
    x.set(L); x.set(L, L.length);
    const r = analyzeBeat(x, sr);
    const same = r.key.root === root && r.key.scale === scale;
    const rel = r.key.root === (root + (scale === 'minor' ? 3 : 9)) % 12;
    assert.ok(same || rel, `${kind}: dio ${r.key.root} ${r.key.scale}`);
    assert.ok([0.5, 1, 2].some((k) => Math.abs(bpm * k - r.bpm) <= 1.5), `${kind}: dio ${r.bpm} BPM`);
  }
});
