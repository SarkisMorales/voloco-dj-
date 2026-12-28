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
  const { voice, beat, sampleRate } = take;
  if (voiceOnly || !beat) return voice;
  const off = Math.round(((take.syncMs || 0) / 1000) * sampleRate) * 2;
  const n = beat.length;
  const mix = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const j = i + off;
    const v = beat[i] + (j >= 0 && j < n ? voice[j] : 0);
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

export function encodeMp3(pcm, sampleRate, onProgress) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./mp3-worker.js', import.meta.url));
    w.onmessage = ({ data }) => {
      if (data.progress != null) return onProgress?.(data.progress);
      w.terminate();
      resolve(new Blob(data.parts, { type: 'audio/mpeg' }));
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'mp3')); };
    const copy = pcm.slice();
    w.postMessage({ pcm: copy, sampleRate }, [copy.buffer]);
  });
}

/* ---- IndexedDB ---- */
let dbp;
function db() {
  return (dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('falsete', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('takes', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('takes', mode);
    const q = fn(t.objectStore('takes'));
    t.oncomplete = () => res(q?.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}
export const saveTake = (take) => tx('readwrite', (s) => s.put(take));
export const deleteTake = (id) => tx('readwrite', (s) => s.delete(id));
export const loadTakes = async () => ((await tx('readonly', (s) => s.getAll())) || []).sort((a, b) => b.id - a.id);
