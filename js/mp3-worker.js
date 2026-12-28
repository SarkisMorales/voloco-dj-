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

if (self.importScripts) {
  importScripts('../vendor/lamejs.iife.js');
  onmessage = ({ data: { pcm, sampleRate } }) => {
    postMessage({ parts: mp3Encode(pcm, sampleRate, (progress) => postMessage({ progress })) });
  };
}
