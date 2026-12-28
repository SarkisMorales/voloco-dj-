/*
 * Motor de voz en tiempo real.
 *
 * Todo el DSP vive en este archivo, sin imports, por dos motivos:
 *  - se carga tal cual como AudioWorklet (también desde un blob: si hace falta);
 *  - se puede importar desde Node para testearlo sin navegador.
 *
 * Cadena: entrada -> filtro DC + compuerta -> detector de tono (YIN)
 *         -> elección de nota -> voces PSOLA (principal, armonías, dobles)
 *         -> vocoder -> repetidor -> salida estéreo.
 */

const MIN_F0 = 65;
const MAX_F0 = 1050;
const RING = 16384; // potencia de 2
const RMASK = RING - 1;
const NMARKS = 64;

const hzToNote = (f) => 69 + 12 * Math.log2(f / 440);
const noteToHz = (n) => 440 * Math.pow(2, (n - 69) / 12);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const dbToGain = (d) => Math.pow(10, d / 20);

// Media ventana de Hann: HANN[0] = 1 (centro del grano), HANN[N] = 0 (borde).
const HN = 2048;
const HANN = new Float32Array(HN + 2);
for (let i = 0; i <= HN; i++) HANN[i] = 0.5 + 0.5 * Math.cos((Math.PI * i) / HN);

/* ------------------------------------------------------------------ */
/* Detector de tono: YIN sobre señal decimada + refinado a tasa completa */
/* ------------------------------------------------------------------ */
const LEAP_SURE = 4;
const LEAP_UNSURE = 7;

export class PitchTracker {
  constructor(sampleRate) {
    this.sr = sampleRate;
    this.dec = Math.max(1, Math.round(sampleRate / 12000));
    this.dsr = sampleRate / this.dec;
    this.tauMin = Math.max(2, Math.floor(this.dsr / MAX_F0));
    this.tauMax = Math.ceil(this.dsr / MIN_F0);
    this.W = Math.round(this.dsr * 0.02);
    this.len = this.W + this.tauMax + 1;
    this.buf = new Float32Array(this.len * 4);
    this.w = this.len; // siempre hay `len` muestras válidas detrás de w
    this.count = 0;
    this.d = new Float32Array(this.tauMax + 2);
    this.lp = [lowpass(sampleRate, 1400, 0.541), lowpass(sampleRate, 1400, 1.307)];
    this.f0 = 0;
    this.period = 0; // en muestras a tasa completa
    this.clarity = 0;
    this.voiced = false;
    this.miss = 0;
    this.leap = 0; // análisis seguidos que piden el mismo salto
    this.leapTo = 0;
    this.held = 0;
  }

  push(x) {
    const y = this.lp[1].tick(this.lp[0].tick(x));
    if (++this.count < this.dec) return;
    this.count = 0;
    if (this.w >= this.buf.length) {
      this.buf.copyWithin(0, this.w - this.len, this.w);
      this.w = this.len;
    }
    this.buf[this.w++] = y;
  }

  /** `ring` es la entrada a tasa completa; `end` el índice absoluto siguiente al último. */
  analyze(ring, end, open) {
    const { buf, d, W, tauMin, tauMax } = this;
    const e = this.w - 1;
    let energy = 0;
    for (let j = 0; j < W; j++) energy += buf[e - j] * buf[e - j];
    if (!open || energy / W < 1e-8) return this.#lose(true);

    let cum = 0;
    let best = -1;
    let bestV = 9;
    d[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) {
      let s = 0;
      for (let j = e, k = e - tau, stop = e - W; j > stop; j--, k--) {
        const q = buf[j] - buf[k];
        s += q * q;
      }
      cum += s;
      d[tau] = cum > 0 ? (s * tau) / cum : 1;
    }
    d[tauMax + 1] = 9;

    // Primer valle claro; si no hay, el mínimo global.
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (d[tau] < bestV) { bestV = d[tau]; best = tau; }
      if (d[tau] < 0.13 && d[tau] <= d[tau + 1]) { best = tau; bestV = d[tau]; break; }
    }

    // Si domina el segundo armónico, a mitad del período aparece un valle engañoso.
    // El verdadero (al doble) es mucho más profundo.
    for (const mul of [2, 3]) {
      if (best < 0 || bestV < 0.015) break;
      const mid = best * mul;
      if (mid > tauMax) break;
      let m = -1, mv = 9;
      const w = Math.max(1, Math.round(mid * 0.05));
      for (let t = mid - w; t <= Math.min(tauMax, mid + w); t++) if (d[t] < mv) { mv = d[t]; m = t; }
      if (mv < bestV * 0.45) { best = m; bestV = mv; break; }
    }

    // Protección contra saltos falsos de octava hacia abajo.
    if (this.voiced && best > 0) {
      const prev = this.period / this.dec;
      const ratio = best / prev;
      if (ratio > 1.8) {
        let m = -1, mv = 9;
        const a = Math.max(tauMin, Math.floor(prev * 0.92));
        const b = Math.min(tauMax, Math.ceil(prev * 1.08));
        for (let t = a; t <= b; t++) if (d[t] < mv) { mv = d[t]; m = t; }
        if (mv < 0.12 && mv < bestV + 0.06) { best = m; bestV = mv; }
      }
    }

    if (best < 0 || bestV > (this.voiced ? 0.35 : 0.22)) return this.#lose(false);

    // Un salto grande tiene que repetirse unos análisis seguidos para creerle: en las
    // transiciones y los microcortes aparecen valles falsos que duran 10 a 20 ms.
    if (this.voiced) {
      const ratio = (best * this.dec) / this.period;
      if (ratio > 1.4 || ratio < 0.71) {
        this.leap = Math.abs(best - this.leapTo) < 1.5 + best * 0.06 ? this.leap + 1 : 1;
        this.leapTo = best;
        if (this.leap < (bestV < 0.12 ? LEAP_SURE : LEAP_UNSURE)) return ++this.held < 9 || this.#lose(true);
      }
    }
    this.leap = this.held = 0;

    // Refinado a tasa completa alrededor del candidato.
    let t0 = best;
    if (best > 1 && best < tauMax) t0 += parabola(d[best - 1], d[best], d[best + 1]);
    const c = Math.round(t0 * this.dec);
    const R = this.dec + 1;
    const N = Math.min(1024, Math.max(256, c * 2));
    let bi = 0, bv = Infinity;
    const err = this.err || (this.err = new Float64Array(64));
    for (let r = -R; r <= R; r++) {
      let s = 0;
      const lag = c + r;
      for (let j = 1; j <= N; j++) {
        const q = ring[(end - j) & RMASK] - ring[(end - j - lag) & RMASK];
        s += q * q;
      }
      err[r + R] = s;
      if (s < bv) { bv = s; bi = r; }
    }
    let P = c + bi;
    if (bi > -R && bi < R) P += parabola(err[bi + R - 1], err[bi + R], err[bi + R + 1]);

    this.period = P;
    this.f0 = this.sr / P;
    this.clarity = 1 - bestV;
    this.voiced = true;
    this.miss = 0;
    return true;
  }

  #lose(now) {
    if (this.voiced && !now && ++this.miss < 3) return true; // aguanta un bache corto
    this.voiced = false;
    this.clarity = 0;
    this.miss = this.leap = this.held = 0;
    return false;
  }
}

function parabola(a, b, c) {
  const den = a - 2 * b + c;
  return den > 1e-12 ? clamp((0.5 * (a - c)) / den, -0.5, 0.5) : 0;
}

class Biquad {
  constructor(b0, b1, b2, a1, a2) {
    this.b0 = b0; this.b1 = b1; this.b2 = b2; this.a1 = a1; this.a2 = a2;
    this.z1 = 0; this.z2 = 0;
  }
  tick(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

function lowpass(sr, f, q) {
  const w = (2 * Math.PI * f) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
  return new Biquad((1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, (-2 * c) / a0, (1 - al) / a0);
}

function bandpass(sr, f, q) {
  const w = (2 * Math.PI * f) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
  return new Biquad(al / a0, 0, -al / a0, (-2 * c) / a0, (1 - al) / a0);
}

/* ------------------------------------------------------------------ */
/* Elección de nota                                                     */
/* ------------------------------------------------------------------ */

/** Nota permitida más cercana a `note`. `mask` tiene 12 posiciones (Do = 0). */
export function nearestNote(note, mask) {
  const c = Math.round(note);
  let best = c, bd = Infinity;
  for (let n = c - 7; n <= c + 7; n++) {
    if (!mask[((n % 12) + 12) % 12]) continue;
    const d = Math.abs(n - note);
    if (d < bd) { bd = d; best = n; }
  }
  return best;
}

/** Sube/baja `degree` grados dentro de la escala. En escalas casi cromáticas usa semitonos. */
export function harmonyNote(target, degree, semis, mask) {
  let count = 0;
  for (let i = 0; i < 12; i++) if (mask[i]) count++;
  if (degree % 7 === 0) return target + (degree / 7) * 12;
  if (count < 5 || count > 8) return target + semis;
  // En pentatónicas o blues, contar grados daría intervalos raros: se busca la nota
  // de la escala más cercana al intervalo pedido.
  if (count !== 7) return nearestNote(target + semis, mask);
  const step = degree > 0 ? 1 : -1;
  let left = Math.abs(degree), n = target;
  while (left > 0) {
    n += step;
    if (mask[((n % 12) + 12) % 12]) left--;
  }
  return n;
}

/* ------------------------------------------------------------------ */
/* Voz PSOLA: reconstruye la voz a otra altura conservando el timbre    */
/* ------------------------------------------------------------------ */
class Grain {
  constructor() { this.on = false; }
}

class PsolaVoice {
  constructor() {
    this.grains = Array.from({ length: 24 }, () => new Grain());
    this.tc = 0;       // centro del próximo grano (tiempo de salida)
    this.prevTc = 0;
    this.prevVoiced = false;
    this.gain = 0;     // ganancia suavizada
    this.level = 0;    // ganancia pedida
    this.panL = Math.SQRT1_2;
    this.panR = Math.SQRT1_2;
    this.note = 60;    // nota de salida
    this.formant = 1;
    this.extra = 0;    // retardo adicional en muestras (humaniza dobles y armonías)
    this.active = false;
  }

  setPan(p) {
    const a = ((clamp(p, -1, 1) + 1) * Math.PI) / 4;
    this.panL = Math.cos(a);
    this.panR = Math.sin(a);
  }

  render(eng, now, n, L, R) {
    const wanted = this.level > 1e-4;
    if (!wanted && this.gain < 1e-4) {
      if (this.active) { for (const g of this.grains) g.on = false; this.active = false; }
      this.gain = 0;
      return;
    }
    if (!this.active) {
      this.active = true;
      this.tc = now + 200;
      this.prevTc = now;
      this.prevVoiced = false;
    }

    const end = now + n;
    const sr = eng.sr;
    for (let guard = 0; guard < 24; guard++) {
      // Sin nada que cambiar, los granos se suman tal cual: reconstrucción exacta.
      const voiced = eng.voiced && eng.markCount > 0 && !(this === eng.main && eng.through);
      const P = voiced ? eng.period : eng.uv;
      const rate = voiced ? this.formant : 1;
      const step = voiced ? clamp(sr / noteToHz(this.note), sr / 2200, sr / 30) : eng.uv;
      const H = P / rate;
      const gap = this.tc - this.prevTc;
      // Entre tramo sordo y sonoro las medias ventanas se ajustan para que sumen 1.
      const HL = !voiced || !this.prevVoiced ? Math.min(voiced ? H : gap, gap) : H;
      const start = this.tc - HL;
      if (start >= end) break;

      const s = Math.max(start, now);
      let c;
      if (voiced) {
        c = eng.nearestMark(s - P * 0.5 - eng.margin - this.extra);
        if (this === eng.main) eng.delay += 0.2 * (this.tc - (s - P * 0.5 - eng.margin) - eng.delay);
      } else {
        c = this.tc - eng.delay - this.extra;
      }
      const g = this.#free();
      g.on = true;
      g.tc = this.tc;
      g.c = c;
      g.rate = rate;
      g.HL = Math.max(1, this.tc - s);
      g.HR = H;
      g.next = Math.ceil(s);
      g.gain = voiced ? Math.sqrt((rate * step) / P) : eng.uvGain(this);
      this.prevTc = this.tc;
      this.prevVoiced = voiced;
      this.tc += step;
      if (this.tc < now) this.tc = now + step;
    }

    const tmp = eng.tmp;
    tmp.fill(0, 0, n);
    const ring = eng.ring;
    for (const g of this.grains) {
      if (!g.on) continue;
      let i = Math.max(0, g.next - now);
      const stop = Math.min(n, Math.ceil(g.tc + g.HR) - now);
      const kL = HN / g.HL, kR = HN / g.HR;
      for (; i < stop; i++) {
        const x = now + i - g.tc;
        const wp = x < 0 ? -x * kL : x * kR;
        if (wp >= HN) continue;
        const wi = wp | 0;
        const w = HANN[wi] + (HANN[wi + 1] - HANN[wi]) * (wp - wi);
        const p = g.c + x * g.rate;
        const k = Math.floor(p);
        const f = p - k;
        const a = ring[(k - 1) & RMASK], b = ring[k & RMASK];
        const cc = ring[(k + 1) & RMASK], dd = ring[(k + 2) & RMASK];
        // Interpolación cúbica (Hermite)
        const c1 = 0.5 * (cc - a);
        const c2 = a - 2.5 * b + 2 * cc - 0.5 * dd;
        const c3 = 0.5 * (dd - a) + 1.5 * (b - cc);
        tmp[i] += (((c3 * f + c2) * f + c1) * f + b) * w * g.gain;
      }
      g.next = now + n;
      if (g.tc + g.HR <= now + n) g.on = false;
    }

    let gain = this.gain;
    const target = this.level;
    for (let i = 0; i < n; i++) {
      gain += (target - gain) * eng.gainK;
      const y = tmp[i] * gain;
      L[i] += y * this.panL;
      R[i] += y * this.panR;
    }
    this.gain = gain;
  }

  #free() {
    let oldest = this.grains[0];
    for (const g of this.grains) {
      if (!g.on) return g;
      if (g.tc < oldest.tc) oldest = g;
    }
    return oldest;
  }
}

/* ------------------------------------------------------------------ */
/* Vocoder: la voz modela un sintetizador que toca el acorde            */
/* ------------------------------------------------------------------ */
class Vocoder {
  constructor(sr) {
    this.sr = sr;
    const N = 22, lo = 110, hi = Math.min(9500, sr * 0.42);
    this.bands = [];
    for (let i = 0; i < N; i++) {
      const f = lo * Math.pow(hi / lo, i / (N - 1));
      const q = 5.2;
      this.bands.push({
        a1: bandpass(sr, f, q), a2: bandpass(sr, f, q),
        s1: bandpass(sr, f, q), s2: bandpass(sr, f, q),
        env: 0, hi: i / (N - 1),
        // Compensa la caída de 6 dB/oct de las sierras.
        g: 3.2 * Math.pow(f / 500, 0.55),
      });
    }
    this.phase = new Float64Array(5);
    this.freq = new Float64Array(5);
    this.level = 0;
    this.gain = 0;
    this.noise = 0;
    this.seed = 1;
    this.atk = 1 - Math.exp(-1 / (sr * 0.002));
    this.rel = 1 - Math.exp(-1 / (sr * 0.014));
  }

  render(eng, input, notes, n, L, R) {
    if (this.level < 1e-4 && this.gain < 1e-4) { this.gain = 0; return; }
    const { sr, phase, freq, bands } = this;
    const nv = Math.min(notes.length, 5);
    for (let v = 0; v < nv; v++) {
      const f = noteToHz(notes[v]);
      freq[v] = freq[v] > 0 ? freq[v] + (f - freq[v]) * 0.25 : f;
    }
    const nTarget = eng.voiced ? 0.03 : 0.55;
    const norm = 0.5 / Math.sqrt(Math.max(1, nv));
    for (let i = 0; i < n; i++) {
      let car = 0;
      for (let v = 0; v < nv; v++) {
        const dt = freq[v] / sr;
        let p = phase[v] + dt;
        if (p >= 1) p -= 1;
        phase[v] = p;
        let s = 2 * p - 1;
        if (p < dt) { const t = p / dt; s -= t + t - t * t - 1; }
        else if (p > 1 - dt) { const t = (p - 1) / dt; s -= t * t + t + t + 1; }
        car += s;
      }
      this.seed = (this.seed * 1664525 + 1013904223) | 0;
      this.noise += (nTarget - this.noise) * 0.004;
      const nz = (this.seed / 2147483648) * this.noise;
      car = car * norm;
      const x = input[i];
      let y = 0;
      for (let b = 0; b < bands.length; b++) {
        const B = bands[b];
        const m = Math.abs(B.a2.tick(B.a1.tick(x)));
        B.env += (m - B.env) * (m > B.env ? this.atk : this.rel);
        y += B.s2.tick(B.s1.tick(car + nz * B.hi)) * B.env * B.g;
      }
      this.gain += (this.level - this.gain) * eng.gainK;
      y *= this.gain * 3.4;
      L[i] += y * Math.SQRT1_2;
      R[i] += y * Math.SQRT1_2;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Motor completo                                                       */
/* ------------------------------------------------------------------ */
export const DEFAULT_PARAMS = {
  inputGain: 1,
  gateDb: -55,
  tune: true,
  amount: 1,        // 0..1 cuánto se corrige
  speedMs: 0,       // 0 = instantáneo (efecto duro)
  mask: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  root: 0,
  transpose: 0,     // semitonos
  formant: 0,       // semitonos
  voice: 1,         // nivel de la voz principal
  harmonies: [],    // [{ degree, semis, level, pan }]
  double: 0,        // 0..1
  vocoder: 0,       // 0..1
  vocoderChord: 'follow', // 'follow' | 'key'
  robot: false,     // voz clavada en una sola nota
  comp: 0,          // 0..1 compresor de voz
  stutter: 0,       // 0 = apagado; si no, largo de la repetición en segundos
  bypass: false,
};

export class VoiceEngine {
  constructor(sampleRate) {
    this.sr = sampleRate;
    this.ring = new Float32Array(RING);
    this.now = RING; // tiempo absoluto en muestras
    this.tracker = new PitchTracker(sampleRate);
    this.hop = 256;
    this.sinceHop = 0;
    this.margin = Math.round(sampleRate * 0.0006);
    this.uv = Math.round(sampleRate * 0.005);
    this.delay = sampleRate * 0.01;
    this.gainK = 1 - Math.exp(-1 / (sampleRate * 0.006));
    this.tmp = new Float32Array(4096);
    this.dry = new Float32Array(4096);

    this.marks = new Float64Array(NMARKS);
    this.markHead = 0;
    this.markCount = 0;

    this.voiced = false;
    this.period = 200;
    this.inNote = 0;
    this.target = 60;
    this.hasTarget = false;
    this.corr = 0;
    this.outNote = 60;
    this.robotNote = 0;
    this.hist = [];

    this.dcX = 0; this.dcY = 0;
    this.dcR = 1 - (2 * Math.PI * 35) / sampleRate;
    this.env = 0;
    this.gate = 0;
    this.gateHold = 0;
    this.gateOpen = false;
    this.level = 0;

    this.main = new PsolaVoice();
    this.harm = [new PsolaVoice(), new PsolaVoice(), new PsolaVoice()];
    this.dbl = [new PsolaVoice(), new PsolaVoice()];
    this.main.panL = this.main.panR = Math.SQRT1_2;
    this.dbl[0].setPan(-0.85); this.dbl[0].extra = sampleRate * 0.011;
    this.dbl[1].setPan(0.85); this.dbl[1].extra = sampleRate * 0.019;
    this.harm[0].extra = sampleRate * 0.004;
    this.harm[1].extra = sampleRate * 0.008;
    this.harm[2].extra = sampleRate * 0.006;
    this.vocoder = new Vocoder(sampleRate);
    this.vocNotes = [48, 55, 60];

    this.compDb = 0;   // reducción actual
    this.compThr = 0;
    this.compSlope = 0;
    this.compMake = 1;
    this.compAtk = 1 - Math.exp(-1 / (sampleRate * 0.004));
    this.compRel = 1 - Math.exp(-1 / (sampleRate * 0.09));

    const S = 1 << 17;
    this.stL = new Float32Array(S);
    this.stR = new Float32Array(S);
    this.stMask = S - 1;
    this.stW = 0;
    this.stOn = false;
    this.stMix = 0;
    this.stPos = 0; this.stLen = 0; this.stStart = 0;

    this.p = { ...DEFAULT_PARAMS };
    this.setParams({});
  }

  setParams(patch) {
    const prev = this.p;
    const p = (this.p = { ...prev, ...patch });
    if (!p.mask.some(Boolean)) p.mask = DEFAULT_PARAMS.mask;
    if (p.robot && !prev.robot) this.robotNote = 0;
    const byp = p.bypass;
    const f = Math.pow(2, clamp(p.formant, -12, 12) / 12);
    this.formantRate = byp ? 1 : f;
    this.main.formant = this.formantRate;
    this.through = byp || (!p.robot && !p.transpose && !p.formant && (!p.tune || p.amount < 0.01));
    if (this.through) this.delay = 0;
    // Con el vocoder a fondo la voz natural queda apenas por debajo.
    const dryMain = 1 - 0.85 * p.vocoder;
    this.main.level = byp ? 1 : p.voice * dryMain;
    this.harm.forEach((v, i) => {
      const h = p.harmonies[i];
      v.level = !byp && h ? h.level : 0;
      if (h) v.setPan(h.pan || 0);
      v.formant = this.formantRate;
    });
    this.dbl.forEach((v) => {
      v.level = byp ? 0 : p.double * 0.62 * dryMain;
      v.formant = this.formantRate;
    });
    this.vocoder.level = byp ? 0 : p.vocoder;
    const c = byp ? 0 : clamp(p.comp, 0, 1);
    this.compThr = -12 - 18 * c;
    this.compSlope = 1 - 1 / (1 + 5 * c);
    this.compMake = dbToGain(-this.compThr * this.compSlope * 0.5);
    this.gateThr = p.gateDb <= -80 ? 0 : dbToGain(p.gateDb); // -80 = apagada
    this.speedK = p.speedMs <= 1 ? 1 : 1 - Math.exp(-(this.hop / this.sr) / (p.speedMs / 1000));
  }

  /** En las consonantes sordas las voces extra bajan para no triplicar las eses. */
  uvGain(voice) {
    return voice === this.main ? 1 : 0.35;
  }

  nearestMark(t) {
    let best = t, bd = Infinity;
    for (let i = 0; i < this.markCount; i++) {
      const m = this.marks[(this.markHead - 1 - i + NMARKS) % NMARKS];
      const d = Math.abs(m - t);
      if (d < bd) { bd = d; best = m; }
      else if (m < t) break;
    }
    return best;
  }

  #addMark(m) {
    this.marks[this.markHead] = m;
    this.markHead = (this.markHead + 1) % NMARKS;
    if (this.markCount < NMARKS) this.markCount++;
  }

  /** Marcas sincrónicas: una por ciclo, alineadas comparando cada ciclo con el anterior. */
  #updateMarks(end) {
    if (!this.voiced) { this.markCount = 0; return; }
    const P = this.period, ring = this.ring;
    if (this.markCount === 0) {
      const b = end - this.margin - 2;
      let m = b, mv = -1;
      for (let i = 0; i < P; i++) {
        const v = Math.abs(ring[(b - i) & RMASK]);
        if (v > mv) { mv = v; m = b - i; }
      }
      this.#addMark(m);
    }
    const R = Math.max(3, Math.round(P * 0.05));
    const A = Math.round(P * 0.8);
    let last = this.marks[(this.markHead - 1 + NMARKS) % NMARKS];
    while (last + P + R + 3 < end) {
      const base = Math.round(last);
      const pred = Math.round(last + P);
      const err = this.merr || (this.merr = new Float64Array(256));
      const r = Math.min(R, 100);
      const stride = P > 160 ? 2 : 1;
      let bi = 0, bv = Infinity;
      for (let q = -r; q <= r; q++) {
        let s = 0;
        for (let j = 0; j < A; j += stride) {
          const e = ring[(base - j) & RMASK] - ring[(pred + q - j) & RMASK];
          s += e * e;
        }
        // Leve preferencia por el período medido, evita que derive en ruido.
        s *= 1 + 0.15 * (q / r) * (q / r);
        err[q + r] = s;
        if (s < bv) { bv = s; bi = q; }
      }
      let m = pred + bi + (last - base);
      if (bi > -r && bi < r) m += parabola(err[bi + r - 1], err[bi + r], err[bi + r + 1]);
      this.#addMark(m);
      last = m;
    }
  }

  #updatePitch() {
    const tr = this.tracker;
    const was = this.voiced;
    this.voiced = tr.voiced;
    if (!tr.voiced) {
      this.hist.length = 0;
      if (was) this.hasTarget = false;
      return;
    }
    this.period = tr.period;
    // Mediana de 3 para descartar lecturas sueltas.
    this.hist.push(hzToNote(tr.f0));
    if (this.hist.length > 3) this.hist.shift();
    const h = this.hist;
    const s = h.length < 3 ? h[h.length - 1]
      : Math.max(Math.min(h[0], h[1]), Math.min(Math.max(h[0], h[1]), h[2]));
    this.inNote = s;

    const p = this.p;
    const near = nearestNote(s, p.mask);
    const onset = !this.hasTarget;
    if (onset) { this.target = near; this.hasTarget = true; }
    else if (near !== this.target) {
      // Histéresis: cambia de nota sólo cuando la nueva está claramente más cerca.
      const allowed = p.mask[((this.target % 12) + 12) % 12];
      if (!allowed || Math.abs(s - near) + 0.25 < Math.abs(s - this.target)) this.target = near;
    }

    if (p.robot) {
      if (!this.robotNote) {
        let n = Math.round(s);
        while ((((n - p.root) % 12) + 12) % 12) n--;
        this.robotNote = s - n > 6 ? n + 12 : n;
      }
      this.target = this.robotNote;
    }

    const want = this.target - s;
    if (onset || p.robot) this.corr = want;
    else this.corr += (want - this.corr) * this.speedK;
    const amt = p.robot ? 1 : p.tune ? p.amount : 0;
    const sung = s + this.corr * amt;
    const byp = p.bypass;
    this.outNote = byp ? s : sung + p.transpose;
    this.main.note = this.outNote;
    this.dbl[0].note = this.outNote - 0.09;
    this.dbl[1].note = this.outNote + 0.08;
    const residual = sung - this.target;
    for (let i = 0; i < this.harm.length; i++) {
      const hd = p.harmonies[i];
      if (!hd) continue;
      const hn = harmonyNote(this.target, hd.degree, hd.semis, p.mask);
      this.harm[i].note = hn + residual + p.transpose + (i === 1 ? -0.05 : 0.04);
    }
    this.#updateVocoderNotes();
  }

  #updateVocoderNotes() {
    const p = this.p;
    if (p.vocoder < 1e-4) return;
    if (p.vocoderChord === 'key') {
      // Tríada de la tonalidad cerca del registro del cantante.
      const m = p.mask;
      const third = m[(p.root + 3) % 12] && !m[(p.root + 4) % 12] ? 3 : 4;
      const b = 48 + p.root > 54 ? 36 + p.root : 48 + p.root;
      this.vocNotes = [b, b + 7, b + 12, b + 12 + third, b + 19].map((n) => n + p.transpose);
    } else {
      const t = this.target + p.transpose;
      const notes = [t - 12, t];
      for (const h of p.harmonies) if (h && h.level > 0) {
        notes.push(harmonyNote(this.target, h.degree, h.semis, p.mask) + p.transpose);
      }
      this.vocNotes = notes;
    }
  }

  process(input, L, R, n = L.length) {
    const { ring, tracker, dry, p } = this;
    const now = this.now;
    const atk = 1 - Math.exp(-1 / (this.sr * 0.001));
    const rel = 1 - Math.exp(-1 / (this.sr * 0.06));
    let peak = 0;
    for (let i = 0; i < n; i++) {
      const x = (input ? input[i] : 0) * p.inputGain;
      const y = x - this.dcX + this.dcR * this.dcY;
      this.dcX = x;
      this.dcY = Math.abs(y) < 1e-20 ? 0 : y;
      const a = Math.abs(y);
      if (a > peak) peak = a;
      this.env += (a - this.env) * (a > this.env ? 0.2 : 0.0008);
      if (this.env > this.gateThr) { this.gateOpen = true; this.gateHold = this.sr * 0.08; }
      else if (this.env < this.gateThr * 0.6 && --this.gateHold <= 0) this.gateOpen = false;
      const gt = this.gateOpen ? 1 : 0;
      this.gate += (gt - this.gate) * (gt > this.gate ? atk : rel);
      const z = y * this.gate;
      dry[i] = z;
      ring[(now + i) & RMASK] = z;
      tracker.push(z);
    }
    this.level = Math.max(peak, this.level * 0.9);
    const end = now + n;
    this.sinceHop += n;
    if (this.sinceHop >= this.hop) {
      this.sinceHop = 0;
      tracker.analyze(ring, end, this.gateOpen);
      this.#updatePitch();
    }
    this.#updateMarks(end);

    L.fill(0, 0, n);
    R.fill(0, 0, n);
    this.main.render(this, now, n, L, R);
    for (const v of this.harm) v.render(this, now, n, L, R);
    for (const v of this.dbl) v.render(this, now, n, L, R);
    this.vocoder.render(this, dry, this.vocNotes, n, L, R);
    this.#compress(L, R, n);
    this.#stutter(L, R, n);
    this.now = end;
  }

  /** Compresor propio: el nativo del navegador agrega unos 6 ms de demora. */
  #compress(L, R, n) {
    if (this.compSlope < 0.01 && this.compDb > -0.01) return;
    const { compThr: thr, compSlope: slope, compMake, compAtk, compRel } = this;
    for (let i = 0; i < n; i++) {
      const a = Math.max(Math.abs(L[i]), Math.abs(R[i]), 1e-5) * Math.SQRT2;
      const over = 8.685889638 * Math.log(a) - thr;
      const want = over > 0 ? -over * slope : 0;
      this.compDb += (want - this.compDb) * (want < this.compDb ? compAtk : compRel);
      const g = Math.exp(this.compDb * 0.1151292546) * compMake;
      L[i] *= g;
      R[i] *= g;
    }
  }

  #stutter(L, R, n) {
    const { stL, stR, stMask } = this;
    const want = this.p.stutter > 0;
    if (want && !this.stOn) {
      this.stOn = true;
      this.stLen = clamp(Math.round(this.p.stutter * this.sr), 256, stMask >> 1);
      this.stStart = this.stW - this.stLen;
      this.stPos = 0;
    }
    if (!want && this.stMix < 1e-3) { this.stOn = false; this.stMix = 0; }
    const k = this.gainK;
    const fade = Math.min(200, this.stLen >> 2);
    for (let i = 0; i < n; i++) {
      if (!this.stOn) {
        stL[this.stW & stMask] = L[i];
        stR[this.stW & stMask] = R[i];
        this.stW++;
        continue;
      }
      this.stMix += ((want ? 1 : 0) - this.stMix) * k;
      const q = (this.stStart + this.stPos) & stMask;
      const e = Math.min(1, this.stPos / fade, (this.stLen - this.stPos) / fade);
      const m = this.stMix;
      L[i] = L[i] * (1 - m) + stL[q] * e * m;
      R[i] = R[i] * (1 - m) + stR[q] * e * m;
      if (++this.stPos >= this.stLen) this.stPos = 0;
    }
  }

  /** Estado para dibujar en pantalla. */
  status() {
    return {
      voiced: this.voiced,
      inNote: this.voiced ? this.inNote : null,
      outNote: this.voiced ? this.outNote : null,
      target: this.voiced ? this.target : null,
      level: this.level,
      open: this.gateOpen,
      delayMs: (this.delay / this.sr) * 1000,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Envoltorio AudioWorklet                                              */
/* ------------------------------------------------------------------ */
if (typeof registerProcessor === 'function') {
  registerProcessor('voice-engine', class extends AudioWorkletProcessor {
    constructor() {
      super();
      this.engine = new VoiceEngine(sampleRate);
      this.blocks = 0;
      this.alive = true;
      this.port.onmessage = ({ data }) => {
        if (data.type === 'params') this.engine.setParams(data.params);
        else if (data.type === 'stop') this.alive = false;
      };
    }

    process(inputs, outputs) {
      const out = outputs[0];
      const src = inputs[0];
      const L = out[0];
      const R = out[1] || out[0];
      this.engine.process(src && src[0], L, R, L.length);
      if (++this.blocks % 8 === 0) this.port.postMessage(this.engine.status());
      return this.alive;
    }
  });
}
