import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GROUP, grouper, splitFrames } from '../js/cast.js';

const self = {};
const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
new Function('self', 'window', 'globalThis', `${read('../vendor/lamejs.iife.js')};const lamejs2=typeof lamejs!=='undefined'?lamejs:self.lamejs;{const lamejs=lamejs2;${read('../js/mp3-worker.js')}}`)(self, self, self);

test('la transmisión sale en mensajes parejos que entran en el límite de la sala', () => {
  for (const sr of [44100, 48000]) {
    const enc = self.mp3Stream(sr), groups = [];
    const push = grouper((g) => groups.push(g));
    for (let k = 0; k < 24; k++) {
      const pcm = new Int16Array(8192);
      for (let i = 0; i < 4096; i++) pcm[i * 2] = pcm[i * 2 + 1] = 12000 * Math.sin((k * 4096 + i) * 0.05);
      push(enc(pcm));
    }
    let secs = 0;
    for (const g of groups) {
      const { frames, rate } = splitFrames(g);
      assert.equal(frames.length, GROUP);
      assert.equal(frames.reduce((n, f) => n + f.length, 0), g.length);
      secs += (GROUP * 1152) / rate;
      const msg = JSON.stringify({ id: 'x'.repeat(12), i: 99999, d: Buffer.from(g).toString('base64'), note: 'Sol#', color: '#ff5a45' });
      assert.ok(msg.length < 4096, `${msg.length}`);
    }
    const sent = (24 * 4096) / sr;
    assert.ok(sent - secs < 0.4 && secs <= sent, `${secs} de ${sent}`);
  }
});

test('basura en lugar de MP3 no rompe nada', () => {
  assert.equal(splitFrames(new Uint8Array(500).fill(7)).frames.length, 0);
  assert.equal(splitFrames(new Uint8Array([0xff, 0xfb])).frames.length, 0);
});
