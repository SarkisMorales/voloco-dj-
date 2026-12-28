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

/**
 * Mezcla voz y base. La voz se adelanta `syncMs` para compensar la demora
 * del equipo: el cantante escucha la base tarde y el micrófono llega tarde.
 */
export function mixTake(take, { voiceOnly = false } = {}) {
  const { voice, beat, sampleRate, voiceVol = 1, beatVol = 1 } = take;
  if (voiceOnly || !beat) return voice;
  const off = Math.round(((take.syncMs || 0) / 1000) * sampleRate) * 2;
  const n = beat.length;
  const mix = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const j = i + off;
    const v = beat[i] * beatVol + (j >= 0 && j < n ? voice[j] * voiceVol : 0);
    mix[i] = v;
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
  }
  const g = peak > 32000 ? 32000 / peak : 1;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = mix[i] * g;
  return out;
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

const script = (path) => new Promise((ok, no) => {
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
export const deleteTake = (id) => tx(['takes', 'audio'], 'readwrite', (t, a) => { a.delete(id); t.delete(id); });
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
