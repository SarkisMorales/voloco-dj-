/*
 * Voz sintética de prueba: canta una melodía en La menor, desafinada a propósito.
 * Sirve para escuchar los efectos sin micrófono y para los tests automáticos.
 */

const VOWELS = {
  a: [[760, 90, 1], [1250, 110, 0.5], [2600, 160, 0.22], [3500, 220, 0.12]],
  e: [[480, 70, 1], [1900, 120, 0.35], [2600, 160, 0.22], [3500, 220, 0.1]],
  i: [[300, 60, 1], [2250, 130, 0.25], [3000, 180, 0.2], [3700, 240, 0.1]],
  o: [[470, 70, 1], [880, 90, 0.45], [2500, 160, 0.1], [3400, 220, 0.06]],
  u: [[330, 60, 1], [750, 90, 0.3], [2400, 160, 0.06], [3300, 220, 0.04]],
};

// [nota MIDI, segundos, vocal, consonante inicial, desafinación en semitonos]
export const DEMO_MELODY = [
  [57, 0.45, 'a', 's', -0.35], [60, 0.45, 'e', '', 0.3], [64, 0.9, 'o', 't', -0.42],
  [62, 0.45, 'i', '', 0.38], [60, 0.45, 'a', 's', -0.3], [59, 0.9, 'e', '', 0.34],
  [57, 0.4, 'o', 't', 0.4], [59, 0.4, 'a', '', -0.35], [60, 0.4, 'e', 's', 0.3],
  [64, 0.4, 'i', '', -0.4], [62, 0.45, 'a', 't', 0.35], [57, 1.5, 'a', '', -0.38],
  [0, 0.6, '', '', 0],
];

/** Sintetiza notas y devuelve { samples, f0 } con el tono real de cada muestra (0 = sin tono). */
export function synthVoice(sr, melody = DEMO_MELODY, opts = {}) {
  const { vibrato = 0.25, glide = 0.05, seed = 7, breath = 0.012 } = opts;
  const total = melody.reduce((s, m) => s + m[1], 0);
  const N = Math.ceil(total * sr);
  const out = new Float32Array(N);
  const f0 = new Float32Array(N);
  let rnd = seed;
  const noise = () => {
    rnd = (rnd * 1664525 + 1013904223) | 0;
    return rnd / 2147483648;
  };

  const res = Array.from({ length: 4 }, () => ({ y1: 0, y2: 0, f: 500, b: 90, g: 0 }));
  let hy1 = 0, hy2 = 0, hx1 = 0; // ruido filtrado para las eses
  let phase = 0, prevSrc = 0, amp = 0, cur = 0, t0 = 0;

  for (const [note, dur, vowel, cons, off] of melody) {
    const n = Math.round(dur * sr);
    const consN = cons === 's' ? Math.round(0.09 * sr) : cons === 't' ? Math.round(0.045 * sr) : 0;
    const form = VOWELS[vowel];
    for (let i = 0; i < n && t0 + i < N; i++) {
      const t = i / sr;
      const goal = note ? note + off : cur;
      if (!cur) cur = goal;
      cur += (goal - cur) * (1 - Math.exp(-1 / (sr * glide)));
      const vib = vibrato * Math.min(1, Math.max(0, (t - 0.25) / 0.3)) * Math.sin(2 * Math.PI * 5.4 * t);
      const f = 440 * Math.pow(2, (cur + vib - 69) / 12);
      const sung = note && i >= consN && i < n - 0.02 * sr;
      amp += ((sung ? 1 : 0) - amp) * (1 - Math.exp(-1 / (sr * 0.008)));

      // Pulso glotal (Rosenberg) derivado
      phase += f / sr;
      if (phase >= 1) phase -= 1;
      let g = 0;
      if (phase < 0.4) g = 0.5 * (1 - Math.cos((Math.PI * phase) / 0.4));
      else if (phase < 0.56) g = Math.cos((Math.PI * 0.5 * (phase - 0.4)) / 0.16);
      const src = (g - prevSrc) * (sr / 48000) * 6 * (220 / f) + noise() * breath * g;
      prevSrc = g;

      let y = 0;
      for (let k = 0; k < 4; k++) {
        const r = res[k];
        if (form) {
          r.f += (form[k][0] - r.f) * 0.0012;
          r.b += (form[k][1] - r.b) * 0.0012;
          r.g += (form[k][2] - r.g) * 0.0012;
        }
        const rad = Math.exp((-Math.PI * r.b) / sr);
        const a1 = 2 * rad * Math.cos((2 * Math.PI * r.f) / sr);
        const v = src * (1 - rad) * 3 + a1 * r.y1 - rad * rad * r.y2;
        r.y2 = r.y1; r.y1 = v;
        y += v * r.g;
      }

      let c = 0;
      const wn = noise();
      const hp = wn - hx1; hx1 = wn;
      const hr = 0.86;
      const hv = hp * 0.2 + 2 * hr * Math.cos((2 * Math.PI * 6200) / sr) * hy1 - hr * hr * hy2;
      hy2 = hy1; hy1 = hv;
      if (i < consN) {
        c = cons === 's'
          ? hv * 0.16 * Math.sin((Math.PI * i) / consN)
          : hv * 0.4 * (i > consN * 0.5 ? Math.exp(-(i - consN * 0.5) / (sr * 0.006)) : 0);
      }
      out[t0 + i] = y * amp * 0.9 + c;
      f0[t0 + i] = amp > 0.5 && sung ? f : 0;
    }
    t0 += n;
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  if (peak > 0) for (let i = 0; i < N; i++) out[i] *= 0.6 / peak;
  return { samples: out, f0 };
}
