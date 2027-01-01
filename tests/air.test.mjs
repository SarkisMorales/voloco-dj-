import test from 'node:test';
import assert from 'node:assert/strict';
import { isCode, newCode, packet, unpacker } from '../js/air.js';

test('paquetes MQTT: largos de uno y dos bytes, partidos y pegados', () => {
  const a = packet(0x30, [0, 1, 65], new Uint8Array(3500).fill(7)), b = packet(0xc0);
  assert.deepEqual([...b], [0xc0, 0]);
  assert.deepEqual([...a.slice(0, 3)], [0x30, (3503 & 127) | 128, 3503 >> 7]);
  const all = new Uint8Array([...a, ...b, ...a]);
  for (const step of [1, 2, 999, all.length]) {
    const got = [];
    const read = unpacker((t, body) => got.push([t, body.length, body.at(-1)]));
    for (let k = 0; k < all.length; k += step) read(all.slice(k, k + step));
    assert.deepEqual(got, [[0x30, 3503, 7], [0xc0, 0, undefined], [0x30, 3503, 7]]);
  }
});

test('el código del link es largo, va bien en una dirección y no se repite', () => {
  const many = new Set(Array.from({ length: 500 }, newCode));
  assert.equal(many.size, 500);
  for (const c of many) assert.ok(isCode(c));
  assert.ok(!isCode(null) && !isCode('corto') && !isCode(`${newCode()}<`));
});
