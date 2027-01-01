/* Codifica MP3 fuera del hilo principal para que la voz en vivo no se corte.
 * Si el navegador no deja abrir el worker, takes.js lo carga como script común y usa mp3Encode. */
self.mp3Encode = (pcm, sampleRate, onProgress) => {
  const enc = new lamejs.Mp3Encoder(2, sampleRate, 192);
  const frames = pcm.length / 2;
  const size = 1152;
  const L = new Int16Array(size), R = new Int16Array(size);
  const parts = [];
  for (let i = 0, k = 0; i < frames; i += size, k++) {
    const n = Math.min(size, frames - i);
    for (let j = 0; j < n; j++) { L[j] = pcm[(i + j) * 2]; R[j] = pcm[(i + j) * 2 + 1]; }
    const out = enc.encodeBuffer(n < size ? L.subarray(0, n) : L, n < size ? R.subarray(0, n) : R);
    if (out.length) parts.push(new Uint8Array(out));
    if (k % 400 === 0) onProgress(i / frames);
  }
  const end = enc.flush();
  if (end.length) parts.push(new Uint8Array(end));
  return parts;
};

/** Para transmitir: codifica a medida que llega. A 96 kbps el propio codificador baja a 32 kHz. */
self.mp3Stream = (sampleRate) => {
  const enc = new lamejs.Mp3Encoder(2, sampleRate, 96);
  return (pcm) => {
    const n = pcm.length / 2, L = new Int16Array(n), R = new Int16Array(n);
    for (let j = 0; j < n; j++) { L[j] = pcm[j * 2]; R[j] = pcm[j * 2 + 1]; }
    return new Uint8Array(enc.encodeBuffer(L, R));
  };
};

if (self.importScripts) {
  importScripts('../vendor/lamejs.iife.js');
  let stream;
  onmessage = ({ data: { pcm, sampleRate, stream: rate, push } }) => {
    if (rate) return void (stream = mp3Stream(rate));
    if (push) { const bytes = stream(push); return postMessage({ bytes }, [bytes.buffer]); }
    postMessage({ parts: mp3Encode(pcm, sampleRate, (progress) => postMessage({ progress })) });
  };
}
