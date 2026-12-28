import test from 'node:test';
import assert from 'node:assert/strict';
import { VoiceEngine, harmonyNote, nearestNote } from '../audio/voice-engine.js';
import { synthVoice } from '../js/demo-voice.js';
import { PADS, PRESETS } from '../js/presets.js';
import { HARMONIES, maskFor } from '../js/theory.js';

const SR = 48000;
const AM = maskFor(9, 'minor');
const { samples: sung, f0 } = synthVoice(SR);
const toNote = (f) => 69 + 12 * Math.log2(f / 440);
const pct = (list, p) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * p)];
const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);

function run(x, params, sr = SR, onBlock) {
  const e = new VoiceEngine(sr);
  e.setParams(params);
  const L = new Float32Array(x.length), R = new Float32Array(x.length), st = [];
  for (let i = 0; i + 128 <= x.length; i += 128) {
    onBlock?.(e, i);
    e.process(x.subarray(i, i + 128), L.subarray(i, i + 128), R.subarray(i, i + 128), 128);
    st.push({ i, ...e.status() });
  }
  return { L, R, st, e };
}
/** Notas que se escuchan en una señal, medidas con un segundo motor. */
const heard = (x) => run(x.map((v) => v * 1.4), {}).st.filter((s) => s.voiced).map((s) => s.inNote);

test('sigue el tono cantado sin errores de octava', () => {
  const { st } = run(sung, { mask: AM });
  const errs = [];
  let sounding = 0, missed = 0;
  for (const s of st) {
    const f = f0[Math.max(0, s.i - 900)];
    if (!f) continue;
    sounding++;
    if (!s.voiced) missed++;
    else errs.push(Math.abs(s.inNote - toNote(f)));
  }
  assert.ok(pct(errs, 0.5) < 0.05, `mediana ${pct(errs, 0.5)}`);
  assert.ok(Math.max(...errs) < 2, `máximo ${Math.max(...errs)}`);
  assert.ok(missed / sounding < 0.02);
});

test('al pasar de una nota a otra, o con microcortes, no pega saltos de octava', () => {
  for (const cut of [0, 240, 480]) {
    for (const every of [18000, 24000, 31000]) {
      const x = sung.slice();
      if (cut) for (let i = every; i < x.length; i += every) x.fill(0, i, i + cut);
      const { st } = run(x, { mask: AM });
      for (let i = 1; i < st.length; i++) {
        if (!st[i].voiced || !st[i - 1].voiced) continue;
        const jump = Math.abs(st[i].inNote - st[i - 1].inNote);
        assert.ok(jump < 8, `corte ${cut}/${every}: salto de ${jump.toFixed(1)} semitonos`);
      }
    }
  }
});

test('detecta desde graves de bajo hasta agudos de soprano, a varias tasas de muestreo', () => {
  for (const sr of [44100, 48000, 96000]) {
    for (const note of [38, 45, 57, 69, 81]) {
      const { samples } = synthVoice(sr, [[note, 0.6, 'a', '', 0]], { vibrato: 0, breath: 0.002 });
      const { st } = run(samples, {}, sr);
      const got = st.filter((s) => s.voiced).map((s) => s.inNote);
      assert.ok(got.length > 60, `${sr} ${note}: ${got.length}`);
      assert.ok(Math.abs(pct(got, 0.5) - note) < 0.1, `${sr} Hz, nota ${note}: ${pct(got, 0.5)}`);
    }
  }
});

test('con velocidad 0 la salida cae clavada en notas de la escala', () => {
  const notes = heard(run(sung, { mask: AM, speedMs: 0 }).L);
  const off = notes.map((n) => Math.abs(n - Math.round(n)));
  assert.ok(pct(off, 0.5) < 0.03, `mediana ${pct(off, 0.5)}`);
  const steady = notes.filter((n) => Math.abs(n - Math.round(n)) < 0.05).map((n) => ((Math.round(n) % 12) + 12) % 12);
  assert.ok(steady.filter((n) => AM[n]).length / steady.length > 0.97);
});

test('con velocidad lenta conserva el vibrato y la afinación media se acerca a la nota', () => {
  const { samples } = synthVoice(SR, [[57, 2.5, 'a', '', 0.35]], { vibrato: 0.4 });
  const swing = (a) => pct(a, 0.95) - pct(a, 0.05);
  const slow = heard(run(samples, { mask: AM, speedMs: 200 }).L.subarray(SR));
  const hard = heard(run(samples, { mask: AM, speedMs: 0 }).L.subarray(SR));
  assert.ok(swing(slow) > 0.4, `vibrato ${swing(slow)}`);
  assert.ok(swing(hard) < 0.12, `duro ${swing(hard)}`);
  assert.ok(Math.abs(slow.reduce((a, b) => a + b) / slow.length - 57) < 0.1);
});

test('transponer una octava mueve el tono y mantiene el volumen', () => {
  const { samples } = synthVoice(SR, [[57, 1.5, 'a', '', 0]], { vibrato: 0 });
  for (const t of [-12, -5, 7, 12]) {
    const { L } = run(samples, { transpose: t });
    assert.ok(Math.abs(pct(heard(L), 0.5) - 57 - t) < 0.05, `${t}: ${pct(heard(L), 0.5)}`);
    const db = 20 * Math.log10((rms(L) * Math.SQRT2) / rms(samples));
    assert.ok(Math.abs(db) < 4, `${t}: ${db} dB`);
  }
});

test('sin corrección la voz pasa intacta y sin demora', () => {
  const { L } = run(sung, { tune: false, gateDb: -100 });
  let err = 0, ref = 0;
  for (let i = SR; i < SR * 3; i++) { err += (L[i] * Math.SQRT2 - sung[i]) ** 2; ref += sung[i] ** 2; }
  assert.ok(10 * Math.log10(ref / err) > 18);
});

test('la compuerta silencia el ruido de fondo', () => {
  const noise = Float32Array.from({ length: SR }, () => (Math.random() * 2 - 1) * 0.0015);
  assert.ok(rms(run(noise, { gateDb: -45 }).L) < 1e-6);
});

test('con la compuerta apagada pasa hasta lo más bajito', () => {
  const quiet = sung.map((v) => v * 0.0001);
  const { L } = run(quiet, { gateDb: -80, tune: false });
  assert.ok(rms(L) * Math.SQRT2 > rms(quiet) * 0.9);
});

test('el repetidor toca en bucle el último tramo', () => {
  const len = 0.1;
  const { L } = run(sung, { mask: AM }, SR, (e, i) => { if (i === 128 * 600) e.setParams({ stutter: len }); });
  const a = 128 * 600 + SR * 0.15, n = Math.round(len * SR);
  let diff = 0, ref = 0;
  for (let i = a; i < a + n; i++) { diff += (L[i] - L[i + n]) ** 2; ref += L[i] ** 2; }
  assert.ok(ref > 1 && diff / ref < 1e-3);
});

test('ningún estilo ni botón produce valores inválidos, clics fuertes o niveles descontrolados', () => {
  const inRms = rms(sung);
  const params = (v, f) => ({
    mask: AM, root: 9, tune: v.tune, amount: v.amount, speedMs: v.speed, transpose: v.transpose, formant: v.formant,
    voice: v.voice, harmonies: v.harmonies.map((id) => ({ ...HARMONIES[id], level: v.harmonyLevel })), double: v.double,
    vocoder: v.vocoder, vocoderChord: v.vocoderChord, robot: !!v.robot, stutter: v.stutter || 0, comp: f.comp,
  });
  for (const p of PRESETS) {
    const { L, R } = run(sung, params(p.voice, p.fx), SR, (e, i) => {
      // Aprieta y suelta un botón distinto cada 300 ms
      const step = Math.floor(i / (SR * 0.3));
      if (Math.floor((i - 128) / (SR * 0.3)) === step) return;
      const v = structuredClone(p.voice), f = structuredClone(p.fx);
      if (step % 2) PADS[(step >> 1) % PADS.length].on(v, f, { bpm: 120 });
      e.setParams(params(v, f));
    });
    let peak = 0;
    for (const v of L) { assert.ok(Number.isFinite(v), p.name); peak = Math.max(peak, Math.abs(v)); }
    const db = 20 * Math.log10(Math.hypot(rms(L), rms(R)) / inRms);
    assert.ok(peak < 1.8, `${p.name}: pico ${peak}`);
    assert.ok(db > -8 && db < 12, `${p.name}: ${db.toFixed(1)} dB`);
  }
});

test('procesa mucho más rápido que el tiempo real aun con todo prendido', () => {
  const t = performance.now();
  run(sung, {
    mask: AM, double: 1, vocoder: 0.5, comp: 1,
    harmonies: ['3up', '5up', '8dn'].map((id) => ({ ...HARMONIES[id], level: 1 })),
  });
  const load = (performance.now() - t) / 1000 / (sung.length / SR);
  assert.ok(load < 0.35, `carga ${load}`);
});

test('las armonías respetan la escala', () => {
  assert.equal(harmonyNote(57, 2, 4, AM), 60);  // La -> Do
  assert.equal(harmonyNote(60, 2, 4, AM), 64);  // Do -> Mi
  assert.equal(harmonyNote(57, 4, 7, AM), 64);  // La -> Mi
  assert.equal(harmonyNote(57, -7, -12, AM), 45);
  assert.equal(harmonyNote(57, 2, 4, maskFor(0, 'chromatic')), 61);
  assert.equal(nearestNote(61.4, AM), 62);
});
