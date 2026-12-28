/* Análisis de la base: tonalidad y tempo. Funciones puras, corren en un worker. */

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, half = len >> 1;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/** Baja la tasa promediando; alcanza para analizar hasta ~2 kHz. */
export function decimate(x, sr, target = 11025) {
  const k = Math.max(1, Math.round(sr / target));
  const out = new Float32Array(Math.floor(x.length / k));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let j = 0; j < k; j++) s += x[i * k + j];
    out[i] = s / k;
  }
  return { x: out, sr: sr / k };
}

// Perfiles de Temperley (Kostka-Payne)
const MAJ = [0.748, 0.06, 0.488, 0.082, 0.67, 0.46, 0.096, 0.715, 0.104, 0.366, 0.057, 0.4];
const MIN = [0.712, 0.084, 0.474, 0.618, 0.049, 0.46, 0.105, 0.747, 0.404, 0.067, 0.133, 0.33];

function correlate(a, b, shift) {
  let ma = 0, mb = 0;
  for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
  ma /= 12; mb /= 12;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < 12; i++) {
    const p = a[(i + shift) % 12] - ma, q = b[i] - mb;
    ab += p * q; aa += p * p; bb += q * q;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

/** Energía por nota (Do = 0) entre `fLo` y `fHi`, contando sólo picos del espectro. */
function chromaOf(x, sr, fLo, fHi, slope) {
  const N = 4096, hop = 4096;
  const win = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const re = new Float32Array(N), im = new Float32Array(N), mag = new Float32Array(N / 2);
  const chroma = new Float64Array(12);
  const lo = Math.ceil((fLo * N) / sr), hi = Math.min(N / 2 - 2, Math.floor((fHi * N) / sr));
  for (let s = 0; s + N <= x.length; s += hop) {
    for (let i = 0; i < N; i++) { re[i] = x[s + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let b = lo - 1; b <= hi + 1; b++) mag[b] = Math.hypot(re[b], im[b]);
    const frame = new Float64Array(12);
    let sum = 0;
    for (let b = lo; b <= hi; b++) {
      // Sólo picos: ignora el ruido de platillos y bombos.
      if (mag[b] <= mag[b - 1] || mag[b] < mag[b + 1]) continue;
      const d = mag[b - 1] - 2 * mag[b] + mag[b + 1];
      const f = ((b + (d ? (0.5 * (mag[b - 1] - mag[b + 1])) / d : 0)) * sr) / N;
      const note = 69 + 12 * Math.log2(f / 440);
      const near = Math.round(note);
      const w = (Math.sqrt(mag[b]) * Math.max(0, 1 - 2 * Math.abs(note - near))) / Math.sqrt(1 + f / slope);
      frame[((near % 12) + 12) % 12] += w;
      sum += w;
    }
    if (sum > 1e-6) for (let i = 0; i < 12; i++) chroma[i] += frame[i] / Math.max(sum, 0.5);
  }
  return chroma;
}

/** Mayor y menor relativas comparten las siete notas (La menor y Do mayor). */
const relative = (a, b) => a.scale !== b.scale
  && (a.scale === 'minor' ? (a.root + 3) % 12 === b.root : (b.root + 3) % 12 === a.root);

/** `opening` son los primeros segundos del tema: el bajo inicial suele ser la tónica. */
export function detectKey(x, sr, opening) {
  const chroma = chromaOf(x, sr, 60, 2000, 400);
  if (!chroma.some((v) => v > 0)) return null;
  const all = [];
  for (let r = 0; r < 12; r++) {
    all.push({ root: r, scale: 'major', score: correlate(chroma, MAJ, r) });
    all.push({ root: r, scale: 'minor', score: correlate(chroma, MIN, r) });
  }
  all.sort((a, b) => b.score - a.score);
  let best = all[0];
  const twin = all.find((k) => relative(k, best));
  if (opening && best.score - twin.score < 0.45) {
    const bass = chromaOf(opening, sr, 38, 260, 120);
    if (bass[twin.root] > bass[best.root] * 1.25) best = twin;
  }
  const alt = all.find((k) => k !== best && !relative(k, best));
  return { root: best.root, scale: best.scale, sure: all[0].score - alt.score > 0.04, alt };
}

export function detectBpm(x, sr) {
  const N = 512, hop = 128;
  const frames = Math.floor((x.length - N) / hop);
  if (frames < 400) return null;
  const re = new Float32Array(N), im = new Float32Array(N);
  let prev = new Float32Array(N / 2), cur = new Float32Array(N / 2);
  const env = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) {
      re[i] = x[f * hop + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
      im[i] = 0;
    }
    fft(re, im);
    let flux = 0;
    for (let b = 1; b < N / 2; b++) {
      cur[b] = Math.log1p(40 * Math.hypot(re[b], im[b]));
      const d = cur[b] - prev[b];
      if (d > 0) flux += d;
    }
    env[f] = flux;
    [prev, cur] = [cur, prev];
  }
  env[0] = env[1];
  // Quita la tendencia lenta
  const rate = sr / hop, w = Math.round(rate * 0.4);
  const e = new Float32Array(frames);
  let run = 0;
  for (let i = 0; i < frames; i++) {
    run += env[i];
    if (i >= w) run -= env[i - w];
    e[i] = Math.max(0, env[i] - run / Math.min(i + 1, w));
  }
  const maxLag = Math.min(frames >> 1, Math.round((rate * 60 * 8) / 60));
  const ac = new Float32Array(maxLag + 2);
  for (let l = 1; l <= maxLag; l++) {
    let s = 0;
    for (let i = 0; i + l < frames; i++) s += e[i] * e[i + l];
    ac[l] = s / (frames - l);
  }
  const at = (l) => { const i = Math.floor(l); return i >= maxLag ? 0 : ac[i] + (ac[i + 1] - ac[i]) * (l - i); };
  let best = null;
  for (let bpm = 65; bpm <= 180; bpm += 0.1) {
    const lag = (rate * 60) / bpm;
    // Peine: el tempo correcto también coincide a 2 y 4 tiempos.
    const score = (at(lag) + 0.7 * at(lag * 2) + 0.7 * at(lag * 4)) *
      Math.exp(-0.5 * Math.pow(Math.log2(bpm / 112) / 0.75, 2));
    if (!best || score > best.score) best = { bpm, score };
  }
  return best.score > 0 ? Math.round(best.bpm * 2) / 2 : null;
}

/** Analiza hasta 90 s del medio del tema. */
export function analyzeBeat(mono, sr) {
  const max = sr * 90;
  const from = mono.length > max ? Math.floor((mono.length - max) / 2) : 0;
  const d = decimate(mono.subarray(from, from + max), sr);
  let start = 0;
  while (start < mono.length && Math.abs(mono[start]) < 0.01) start++;
  const open = decimate(mono.subarray(start, start + Math.round(sr * 1.6)), sr);
  return { key: detectKey(d.x, d.sr, open.x), bpm: detectBpm(d.x, d.sr) };
}
