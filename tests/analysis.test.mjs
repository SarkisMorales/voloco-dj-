import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBeat } from '../js/analysis.js';
import { encodeWav, loudness, mixTake } from '../js/takes.js';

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

/* Mide cuánto hay de un tono dentro de la mezcla, en dB. */
const RATE = 8000;
const tone = (f, amp, { from = 0, secs = 2, rate = RATE } = {}) => {
  const n = secs * rate, out = new Int16Array(n * 2);
  for (let i = Math.round(from * rate); i < n; i++) out[i * 2] = out[i * 2 + 1] = 32767 * amp * Math.sin((2 * Math.PI * f * i) / rate);
  return out;
};
const amount = (pcm, f) => {
  let a = 0, b = 0;
  const n = pcm.length / 2;
  for (let i = 0; i < n; i++) { a += pcm[i * 2] * Math.cos((2 * Math.PI * f * i) / RATE); b += pcm[i * 2] * Math.sin((2 * Math.PI * f * i) / RATE); }
  return 20 * Math.log10((2 * Math.hypot(a, b)) / n / 32767 + 1e-9);
};
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a.toFixed(1)} en vez de ${b}`);

test('una toma grabada bajísima se escucha a volumen de canción', async () => {
  for (const amp of [0.5, 0.05, 0.006]) {
    const mix = await mixTake({ voice: tone(300, amp), beat: null, sampleRate: RATE });
    near(loudness(mix, RATE), -14, 0.6, `voz a ${amp}`);
  }
});

test('la voz baja queda por encima de un beat fuerte, y nada recorta', async () => {
  const mix = await mixTake({ voice: tone(300, 0.01), beat: tone(100, 0.8), sampleRate: RATE, syncMs: 0 });
  near(amount(mix, 300) - amount(mix, 100), 2, 0.7, 'voz contra beat');
  assert.ok(mix.every((v) => Math.abs(v) <= 31000));
});

test('un silencio no se convierte en ruido', async () => {
  const mix = await mixTake({ voice: new Int16Array(RATE * 2).fill(3), beat: null, sampleRate: RATE });
  assert.ok(mix.every((v) => Math.abs(v) <= 3));
});

test('la mezcla adelanta la voz lo indicado', async () => {
  const mix = await mixTake({ voice: tone(300, 0.3, { from: 1.05 }), beat: new Int16Array(RATE * 4), sampleRate: RATE, syncMs: 50 });
  const first = mix.findIndex((v) => Math.abs(v) > 500) / 2 / RATE;
  assert.ok(Math.abs(first - 1) < 0.002, `arranca en ${first}`);
});

test('los canales extra entran en su lugar, con su volumen y aunque tengan otra frecuencia de muestreo', async () => {
  const layers = [
    { id: 1, vol: 1, syncMs: 0, sampleRate: RATE, voice: tone(500, 0.02) },
    { id: 2, vol: 0.5, syncMs: 0, sampleRate: 11025, voice: tone(700, 0.4, { rate: 11025 }) },
    { id: 3, vol: 0, syncMs: 0, sampleRate: RATE, voice: tone(900, 0.4) },
  ];
  const mix = await mixTake({ voice: tone(300, 0.1), beat: tone(100, 0.5), sampleRate: RATE, syncMs: 0, layers });
  const main = amount(mix, 300);
  near(amount(mix, 500) - main, -3, 0.7, 'canal 1');
  near(amount(mix, 700) - main, -9, 0.9, 'canal 2 a la mitad');
  assert.ok(amount(mix, 900) < -55, 'canal en cero');
  const only = await mixTake({ voice: tone(300, 0.1), beat: tone(100, 0.5), sampleRate: RATE, syncMs: 0, layers }, { voiceOnly: true });
  assert.ok(amount(only, 100) < -55 && amount(only, 500) > -30, 'sólo voces');
});

test('el WAV tiene un encabezado correcto', async () => {
  const buf = new DataView(await encodeWav(new Int16Array([1, 2, 3, 4]), 48000).arrayBuffer());
  assert.equal(buf.byteLength, 52);
  assert.equal(buf.getUint32(24, true), 48000);
  assert.equal(buf.getUint32(40, true), 8);
  assert.equal(buf.getInt16(50, true), 4);
});
