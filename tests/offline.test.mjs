import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

test('todos los archivos de la app están en la lista para usarla sin conexión', async () => {
  const sw = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
  for (const dir of ['js', 'css', 'audio']) {
    for (const f of await readdir(new URL(`../${dir}/`, import.meta.url))) assert.ok(sw.includes(`'${dir}/${f}'`), `falta ${dir}/${f}`);
  }
});
