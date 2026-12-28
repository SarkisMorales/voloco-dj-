import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBeat } from '../js/analysis.js';
import { encodeWav, mixTake } from '../js/takes.js';

const SR = 44100;

/** Base sintética: progresión de acordes, bajo, bombo, caja y platillo. */
function beat(root, minor, bpm, secs = 30) {
  const x = new Float32Array(SR * secs);
  const spb = (60 / bpm) * SR;
  const chords = minor
    ? [[0, 3, 7], [8, 12, 15], [3, 7, 10], [10, 14, 17]]
    : [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]];
  const add = (at, len, fn) => { for (let i = 0; i < len && at + i < x.length; i++) x[at + i] += fn(i / SR); };
  let seed = 3;
  const noise = () => { seed = (seed * 1664525 + 1013904223) | 0; return seed / 2147483648; };
  for (let b = 0; b * spb < x.length; b++) {
    const at = Math.round(b * spb);
    const ch = chords[Math.floor(b / 4) % 4];
    if (b % 4 === 0) {
      for (const n of [...ch, ch[0] - 24]) {
        const f = 261.63 * 2 ** ((root + n - 12) / 12);
        add(at, spb * 4, (t) => 0.07 * (Math.sin(6.2832 * f * t) + 0.4 * Math.sin(12.566 * f * t) + 0.2 * Math.sin(18.85 * f * t)) * Math.exp(-t * 0.7));
      }
    }
    add(at, SR * 0.2, (t) => (b % 2 ? 0 : 0.8) * Math.sin(6.2832 * (50 * t + 8 * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 18));
    add(at, SR * 0.12, (t) => (b % 2 ? 0.5 : 0) * noise() * Math.exp(-t * 30));
    for (const h of [0, 0.5]) add(Math.round(at + h * spb), SR * 0.03, (t) => 0.12 * noise() * Math.exp(-t * 120));
  }
  return x;
}

for (const [root, minor, bpm] of [[9, true, 92], [0, false, 120], [6, true, 140], [2, false, 100], [5, true, 75], [10, false, 128]]) {
  test(`detecta raíz ${root} ${minor ? 'menor' : 'mayor'} a ${bpm} BPM`, () => {
    const r = analyzeBeat(beat(root, minor, bpm), SR);
    assert.deepEqual([r.key.root, r.key.scale], [root, minor ? 'minor' : 'major']);
    // Se acepta el doble o la mitad: es ambiguo hasta para el oído, y hay botones ×2 y ÷2.
    assert.ok([bpm, bpm * 2, bpm / 2].some((v) => Math.abs(v - r.bpm) <= 1), `dio ${r.bpm}`);
  });
}

test('el silencio no inventa tonalidad ni tempo', () => {
  const r = analyzeBeat(new Float32Array(SR * 10), SR);
  assert.equal(r.key, null);
  assert.equal(r.bpm, null);
});

test('la mezcla adelanta la voz lo indicado y no satura', () => {
  const n = 2000, sampleRate = 1000;
  const voice = new Int16Array(n), beatPcm = new Int16Array(n);
  beatPcm[200] = beatPcm[201] = 20000;   // cuadro 100
  voice[300] = voice[301] = 20000;       // cuadro 150 = 50 ms tarde
  const mix = mixTake({ voice, beat: beatPcm, sampleRate, syncMs: 50 });
  assert.equal(mix[200], 32000);
  assert.equal(mix[300], 0);
  assert.equal(mixTake({ voice, beat: beatPcm, sampleRate, syncMs: 50 }, { voiceOnly: true }), voice);
});

test('la mezcla respeta los volúmenes de voz y base', () => {
  const t = { voice: Int16Array.of(1000, 1000), beat: Int16Array.of(400, 400), sampleRate: 1000, syncMs: 0 };
  assert.deepEqual([...mixTake({ ...t, voiceVol: 1.5, beatVol: 0.5 })], [1700, 1700]);
  assert.deepEqual([...mixTake({ ...t, beatVol: 0 })], [1000, 1000]);
});

test('el WAV tiene un encabezado correcto', async () => {
  const buf = new DataView(await encodeWav(new Int16Array([1, 2, 3, 4]), 48000).arrayBuffer());
  assert.equal(buf.byteLength, 52);
  assert.equal(buf.getUint32(24, true), 48000);
  assert.equal(buf.getUint32(40, true), 8);
  assert.equal(buf.getInt16(50, true), 4);
});
