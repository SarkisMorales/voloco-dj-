/* Tomas: captura, guardado en el navegador, mezcla y exportación. */

/** Junta los bloques que manda el grabador. */
export class TakeBuilder {
  constructor() { this.voice = []; this.beat = []; this.frames = 0; }
  push({ voice, beat }) {
    this.voice.push(voice);
    this.beat.push(beat);
    this.frames += voice.length / 2;
  }
  finish() {
    const join = (parts) => {
      const out = new Int16Array(this.frames * 2);
      let o = 0;
      for (const p of parts) { out.set(p, o); o += p.length; }
      return out;
    };
    const beat = join(this.beat);
    return { voice: join(this.voice), beat: beat.some((v) => v !== 0) ? beat : null, frames: this.frames };
  }
}

/** Volumen percibido aproximado, en dB: promedio de los tramos donde de verdad suena algo. */
export function loudness(pcm, sampleRate) {
  const size = Math.round(sampleRate * 0.2) * 2, blocks = [];
  for (let i = 0; i < pcm.length; i += size) {
    const end = Math.min(pcm.length, i + size);
    let e = 0;
    for (let k = i; k < end; k++) e += pcm[k] * pcm[k];
    e /= (end - i) * 32768 * 32768;
    if (e > 1e-6) blocks.push(e); // menos de -60 dB es silencio
  }
  if (!blocks.length) return null;
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const floor = mean(blocks) / 10;
  return 10 * Math.log10(mean(blocks.filter((e) => e >= floor)));
}
const lift = (db, target) => (db == null ? 1 : 10 ** (Math.max(-24, Math.min(36, target - db)) / 20));

/** Lleva la mezcla a volumen de canción y frena los picos sin recortarlos. */
function master(mix, sampleRate) {
  const n = mix.length / 2, top = 31000;
  const g = lift(loudness(mix, sampleRate), -14);
  const env = new Float32Array(n);
  const attack = 1 - Math.exp(-1 / (sampleRate * 0.003)), release = 1 - Math.exp(-1 / (sampleRate * 0.09));
  let e = 1;
  for (let i = n - 1; i >= 0; i--) {
    const p = Math.max(Math.abs(mix[i * 2]), Math.abs(mix[i * 2 + 1])) * g;
    e = Math.min(p > top ? top / p : 1, e + (1 - e) * attack);
    env[i] = e;
  }
  const out = new Int16Array(mix.length);
  e = 1;
  for (let i = 0; i < n; i++) {
    e = Math.min(env[i], e + (1 - e) * release);
    out[i * 2] = mix[i * 2] * g * e;
    out[i * 2 + 1] = mix[i * 2 + 1] * g * e;
  }
  return out;
}

/** Canales extra que entran encima de la primera voz. */
export const MAX_LAYERS = 3;

/**
 * Mezcla el beat, la voz y los canales extra. Cada canal se nivela solo antes de aplicar
 * el volumen elegido, porque un micrófono de celular puede llegar 30 dB más bajo que el beat.
 * Las voces se adelantan `syncMs` para compensar la demora del equipo: se escucha el beat
 * tarde y el micrófono llega tarde.
 */
export async function mixTake(take, { voiceOnly = false } = {}) {
  const { voice, beat } = await withAudio(take);
  const { sampleRate: sr, voiceVol = 1, beatVol = 1, layers = [] } = take;
  const mix = new Float32Array(voice.length), n = voice.length / 2;
  const add = (pcm, rate, target, vol, syncMs) => {
    if (!vol) return;
    const g = lift(loudness(pcm, rate), target) * vol, len = pcm.length / 2;
    const step = rate / sr, off = Math.round(((syncMs || 0) / 1000) * rate);
    for (let i = 0; i < n; i++) {
      const x = i * step + off, a = Math.floor(x), f = x - a;
      if (a < 0) continue;
      if (a >= len) break;
      const b = a + 1 < len ? a + 1 : a;
      mix[i * 2] += (pcm[a * 2] * (1 - f) + pcm[b * 2] * f) * g;
      mix[i * 2 + 1] += (pcm[a * 2 + 1] * (1 - f) + pcm[b * 2 + 1] * f) * g;
    }
  };
  if (beat && !voiceOnly) add(beat, sr, -18, beatVol, 0);
  add(voice, sr, -16, voiceVol, beat ? take.syncMs : 0);
  // De a uno, para no tener todos los canales en memoria a la vez.
  for (const l of layers) if (l.vol) add((await layerAudio(take, l)).voice, l.sampleRate, -19, l.vol, l.syncMs);
  return master(mix, sr);
}

export function encodeWav(pcm, sampleRate, channels = 2) {
  const bytes = pcm.length * 2;
  const head = new DataView(new ArrayBuffer(44));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) head.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); head.setUint32(4, 36 + bytes, true); str(8, 'WAVEfmt ');
  head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, channels, true);
  head.setUint32(24, sampleRate, true); head.setUint32(28, sampleRate * channels * 2, true);
  head.setUint16(32, channels * 2, true); head.setUint16(34, 16, true);
  str(36, 'data'); head.setUint32(40, bytes, true);
  return new Blob([head.buffer, pcm], { type: 'audio/wav' });
}

export const script = (path) => new Promise((ok, no) => {
  const el = document.createElement('script');
  el.src = new URL(path, import.meta.url);
  el.onload = ok;
  el.onerror = () => no(new Error(path));
  document.head.append(el);
});
export function encodeMp3(pcm, sampleRate, onProgress = () => {}) {
  const pack = (parts) => new Blob(parts, { type: 'audio/mpeg' });
  return new Promise((resolve, reject) => {
    const here = async () => {
      if (!self.lamejs) await script('../vendor/lamejs.iife.js');
      if (!self.mp3Encode) await script('./mp3-worker.js');
      return pack(self.mp3Encode(pcm, sampleRate, onProgress));
    };
    const fallback = () => here().then(resolve, reject);
    let w;
    try { w = new Worker(new URL('./mp3-worker.js', import.meta.url)); } catch { return fallback(); }
    w.onmessage = ({ data }) => {
      if (data.progress != null) return onProgress(data.progress);
      w.terminate();
      resolve(pack(data.parts));
    };
    w.onerror = () => { w.terminate(); fallback(); };
    const copy = pcm.slice();
    w.postMessage({ pcm: copy, sampleRate }, [copy.buffer]);
  });
}

/* ---- IndexedDB ----
 * takes  ficha de cada toma (nombre, duración, mezcla), liviana
 * audio  voz y base de cada toma: se leen recién al escucharla o exportarla
 * parts  lo que se va grabando, por si la página se cierra antes de terminar
 * kv     la base cargada y la ficha de la grabación en curso
 */
let dbp;
function db() {
  return (dbp ??= new Promise((res, rej) => {
    const fail = (e) => { dbp = null; rej(e); };
    const r = indexedDB.open('falsete', 2);
    r.onupgradeneeded = ({ oldVersion }) => {
      const d = r.result;
      d.createObjectStore('audio');
      d.createObjectStore('parts', { autoIncrement: true });
      d.createObjectStore('kv');
      if (!oldVersion) return void d.createObjectStore('takes', { keyPath: 'id' });
      // Versión 1: el audio vivía adentro de la ficha. Se muda de a una toma por vez.
      const old = r.transaction.objectStore('takes'), audio = r.transaction.objectStore('audio');
      old.openCursor().onsuccess = ({ target: { result: c } }) => {
        if (!c) return;
        const { voice, beat, ...meta } = c.value;
        audio.put({ voice, beat }, meta.id);
        c.update({ ...meta, hasBeat: !!beat });
        c.continue();
      };
    };
    r.onblocked = () => fail(new Error('blocked'));
    r.onerror = () => fail(r.error);
    r.onsuccess = () => {
      r.result.onversionchange = () => { r.result.close(); dbp = null; };
      res(r.result);
    };
  }));
}
async function tx(stores, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(stores, mode);
    const q = fn(...stores.map((s) => t.objectStore(s)));
    t.oncomplete = () => res(q?.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}

/** Guarda la ficha y, si viene, el audio. */
export const saveTake = ({ voice, beat, ...meta }) => tx(['takes', 'audio'], 'readwrite', (t, a) => {
  if (voice) a.put({ voice, beat }, meta.id);
  t.put(meta);
});
const layerKey = (take, layer) => `${take.id}:${layer.id}`;
export const deleteTake = (take) => tx(['takes', 'audio'], 'readwrite', (t, a) => {
  a.delete(take.id);
  for (const l of take.layers || []) a.delete(layerKey(take, l));
  t.delete(take.id);
});
/** Guarda el audio de un canal extra; la ficha de la toma se guarda en la misma operación. */
export const saveLayer = ({ voice: _v, beat: _b, ...meta }, layer, voice) => tx(['takes', 'audio'], 'readwrite', (t, a) => {
  a.put({ voice }, layerKey(meta, layer));
  t.put(meta);
});
export const deleteLayer = (take, layer) => tx(['audio'], 'readwrite', (a) => { a.delete(layerKey(take, layer)); });
async function layerAudio(take, layer) {
  const a = layer.voice ? layer : await tx(['audio'], 'readonly', (s) => s.get(layerKey(take, layer)));
  if (!a) throw new Error('falta el audio');
  return a;
}
export const loadTakes = async () => ((await tx(['takes'], 'readonly', (t) => t.getAll())) || []).sort((a, b) => b.id - a.id);
export async function withAudio(take) {
  if (take.voice) return take;
  const a = await tx(['audio'], 'readonly', (s) => s.get(take.id));
  if (!a) throw new Error('falta el audio');
  return { ...take, ...a };
}

export const kvGet = (k) => tx(['kv'], 'readonly', (s) => s.get(k));
export const kvSet = (k, v) => tx(['kv'], 'readwrite', (s) => (v === undefined ? s.delete(k) : s.put(v, k)));

/** Copia de resguardo mientras se graba: cada dos segundos, aproximadamente. */
export class Backup {
  constructor(meta) {
    this.buf = new TakeBuilder();
    this.last = tx(['parts', 'kv'], 'readwrite', (p, k) => { p.clear(); k.put(meta, 'rec'); }).catch(() => { this.off = true; });
  }
  push(chunk) {
    if (this.off) return;
    this.buf.push(chunk);
    if (this.buf.voice.length < 24) return;
    const { voice, beat } = this.buf.finish();
    this.buf = new TakeBuilder();
    this.last = this.last.then(() => tx(['parts'], 'readwrite', (p) => p.add({ voice, beat }))).catch(() => { this.off = true; });
  }
  async clear() {
    await this.last;
    await clearBackup().catch(() => {});
  }
}
export const clearBackup = () => tx(['parts', 'kv'], 'readwrite', (p, k) => { p.clear(); k.delete('rec'); });

/** Rearma una toma que quedó a medio grabar, o devuelve null. */
export async function recoverTake() {
  const meta = await kvGet('rec');
  if (!meta) return null;
  const parts = await tx(['parts'], 'readonly', (p) => p.getAll());
  const b = new TakeBuilder();
  for (const { voice, beat } of parts) b.push({ voice, beat: beat || new Int16Array(voice.length) });
  if (!b.frames) return null;
  const { voice, beat, frames } = b.finish();
  return { ...meta, voice, beat, hasBeat: !!beat, dur: frames / meta.sampleRate };
}
