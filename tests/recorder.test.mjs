import test from 'node:test';
import assert from 'node:assert/strict';

let Recorder;
globalThis.currentTime = 0;
globalThis.AudioWorkletProcessor = class { constructor() { this.port = { sent: [], postMessage(m) { this.sent.push(m); } }; } };
globalThis.registerProcessor = (_, c) => { Recorder = c; };
await import('../audio/recorder.js');

const block = (v) => [new Float32Array(128).fill(v), new Float32Array(128).fill(v)];

test('graba voz y base, y los picos altos de la voz se redondean en vez de cortarse', () => {
  const r = new Recorder();
  r.port.onmessage({ data: { start: 0 } });
  for (const v of [0.5, 1.0, 1.6]) r.process([block(v), block(0.25)]);
  r.port.onmessage({ data: 'stop' });
  const [{ voice, beat }, { done }] = r.port.sent;
  assert.ok(done);
  assert.equal(voice.length, 3 * 128 * 2);
  assert.ok(Math.abs(voice[0] - 16383) <= 1, 'por debajo del tope pasa igual');
  assert.ok(voice[256] < voice[512] && voice[512] < 32767, `${voice[256]} ${voice[512]}`);
  assert.ok(Math.abs(beat[0] - 8191) <= 1);
});

test('espera el instante pedido para empezar a grabar', () => {
  const r = new Recorder();
  r.port.onmessage({ data: { start: 1 } });
  r.process([block(0.1), block(0.1)]);
  currentTime = 1;
  r.process([block(0.2), block(0.2)]);
  r.port.onmessage({ data: 'stop' });
  assert.equal(r.port.sent[0].voice.length, 256);
  assert.ok(r.port.sent[0].voice[0] > 6000);
});
