/*
 * Bases incluidas: se sintetizan en la tonalidad y el tempo elegidos.
 * Funciones puras (corren en un worker y en los tests). Todo se escribe en un
 * buffer circular, así las colas del final caen en el principio y el bucle no se nota.
 */
import { SCALES, mod12 } from './theory.js';

export const BEATS = {
  trap: { name: 'Trap', bpm: 140 },
  regueton: { name: 'Reguetón', bpm: 94 },
  cumbia: { name: 'Cumbia', bpm: 96 },
  balada: { name: 'Balada', bpm: 72 },
  click: { name: 'Sólo pulso', bpm: 90 },
};

const TAU = 2 * Math.PI;
const hz = (n) => 440 * 2 ** ((n - 69) / 12);

/** Cuatro acordes de la escala, como listas de semitonos desde Do. */
export function progression(root, scale) {
  let steps = SCALES[scale]?.steps;
  if (!steps || steps.length !== 7) steps = SCALES[scale === 'pentMajor' ? 'major' : 'minor'].steps;
  const degrees = {
    major: [0, 4, 5, 3], mixolydian: [0, 6, 3, 0], dorian: [0, 3, 0, 6],
    phrygian: [0, 1, 0, 6], harmonic: [0, 5, 3, 4],
  }[scale] || (steps[2] === 4 ? [0, 4, 5, 3] : [0, 5, 2, 6]);
  return degrees.map((d) => [0, 2, 4].map((k) => mod12(root + steps[(d + k) % 7])));
}

class Loop {
  constructor(sr, bpm, bars) {
    this.sr = sr;
    this.step = (60 / bpm) * sr / 4; // semicorchea
    this.n = Math.round(this.step * 16 * bars);
    this.L = new Float32Array(this.n);
    this.R = new Float32Array(this.n);
    this.S = new Float32Array(this.n); // envío a la sala
    this.seed = 11;
  }

  noise() {
    this.seed = (this.seed * 1664525 + 1013904223) | 0;
    return this.seed / 2147483648;
  }

  /** Suma `secs` segundos de fn(t) desde la semicorchea `at`. */
  add(at, secs, gain, fn, pan = 0, send = 0) {
    const { L, R, S, n, sr } = this;
    const len = Math.min(n, Math.round(secs * sr));
    const a = ((pan + 1) * Math.PI) / 4, gl = Math.cos(a) * gain, gr = Math.sin(a) * gain;
    const fade = Math.min(len, Math.round(sr * 0.006));
    let k = Math.round(at * this.step) % n;
    for (let i = 0; i < len; i++) {
      const v = fn(i / sr) * Math.min(1, (len - i) / fade);
      L[k] += v * gl; R[k] += v * gr; S[k] += v * gain * send;
      if (++k === n) k = 0;
    }
  }

  kick(at, g = 1) {
    let ph = 0;
    const sr = this.sr;
    this.add(at, 0.32, g, (t) => {
      ph += (46 + 130 * Math.exp(-t * 34)) / sr;
      return Math.tanh(1.7 * Math.sin(TAU * ph) * Math.exp(-t * 9)) + (t < 0.004 ? 0.25 * this.noise() : 0);
    });
  }

  snare(at, g = 1, tone = 190) {
    let lp = 0;
    this.add(at, 0.24, g, (t) => {
      const x = this.noise();
      lp += (x - lp) * 0.22;
      return (x - lp) * 0.62 * Math.exp(-t * 19) + 0.5 * Math.sin(TAU * tone * t) * Math.exp(-t * 32);
    }, 0, 0.3);
  }

  clap(at, g = 1) {
    let lp = 0, hp = 0;
    this.add(at, 0.3, g, (t) => {
      lp += (this.noise() - lp) * 0.34;
      hp += (lp - hp) * 0.09;
      const burst = t < 0.03 ? Math.exp(-(t % 0.01) * 260) : Math.exp(-(t - 0.03) * 17);
      return (lp - hp) * 1.7 * burst;
    }, 0.06, 0.45);
  }

  hat(at, g = 1, secs = 0.05, pan = 0.25) {
    let a = 0, b = 0;
    const d = 4.5 / secs;
    this.add(at, secs, g, (t) => {
      const x = this.noise();
      a += (x - a) * 0.62;
      const y = x - a;
      b += (y - b) * 0.5;
      return (y - b) * Math.exp(-t * d);
    }, pan, 0.05);
  }

  guiro(at, g, secs) {
    let a = 0;
    const rate = 5 / secs + 45;
    this.add(at, secs, g, (t) => {
      const x = this.noise();
      a += (x - a) * 0.5;
      const teeth = (1 - ((t * rate) % 1)) ** 2;
      return (x - a) * teeth * Math.min(1, t * 90) * Math.exp(-t * 2 / secs);
    }, -0.35, 0.1);
  }

  conga(at, f, g) {
    let ph = 0;
    const sr = this.sr;
    this.add(at, 0.22, g, (t) => {
      ph += f * (1 + 0.25 * Math.exp(-t * 60)) / sr;
      return Math.sin(TAU * ph) * Math.exp(-t * 17) + (t < 0.006 ? 0.2 * this.noise() : 0);
    }, 0.4, 0.2);
  }

  bass(at, note, steps, g, { grit = 1.4, decay = 1.2 } = {}) {
    const f = hz(note), secs = (steps * this.step) / this.sr;
    this.add(at, secs, g, (t) => Math.min(1, t * 250) * Math.exp(-t * decay)
      * Math.tanh(grit * (Math.sin(TAU * f * t) + 0.3 * Math.sin(2 * TAU * f * t))) / Math.tanh(grit + 0.3));
  }

  /** Piano eléctrico (FM). `ratio` alto = campana. */
  keys(at, note, steps, g, { pan = 0, ratio = 1, index = 1.3, decay = 2.4, send = 0.35 } = {}) {
    const f = hz(note), secs = (steps * this.step) / this.sr + 0.12;
    this.add(at, secs, g, (t) => {
      const m = index * Math.exp(-t * 5) * Math.sin(TAU * f * ratio * t);
      return Math.min(1, t * 400) * Math.exp(-t * decay) * (Math.sin(TAU * f * t + m) + 0.18 * Math.sin(2 * TAU * f * t));
    }, pan, send);
  }

  organ(at, note, steps, g, pan = 0) {
    const f = hz(note), secs = (steps * this.step) / this.sr;
    this.add(at, secs, g, (t) => {
      const w = TAU * f * t + 0.05 * Math.sin(TAU * 6.2 * t);
      return Math.min(1, t * 300) * (Math.sin(w) + 0.55 * Math.sin(2 * w) + 0.3 * Math.sin(3 * w) + 0.16 * Math.sin(4 * w));
    }, pan, 0.3);
  }

  pad(at, note, steps, g) {
    const secs = (steps * this.step) / this.sr;
    for (const [cents, pan] of [[-7, -0.8], [6, 0.8]]) {
      const w = TAU * hz(note + cents / 100);
      this.add(at, secs + 0.35, g, (t) => {
        const e = Math.min(1, t / 0.18) * Math.min(1, (secs + 0.35 - t) / 0.35);
        const x = w * t;
        return e * (Math.sin(x) + 0.42 * Math.sin(2 * x) + 0.2 * Math.sin(3 * x) + 0.09 * Math.sin(4 * x));
      }, pan, 0.5);
    }
  }

  /** Sala chica (peines y pasatodos). Da dos vueltas para que la cola también cierre el bucle. */
  room(g) {
    const { S, n, sr } = this;
    for (const [out, spread] of [[this.L, 0], [this.R, 23]]) {
      const combs = [1557, 1617, 1491, 1422].map((d) => ({ b: new Float32Array(Math.round((d + spread) * sr / 44100)), i: 0, lp: 0 }));
      const alls = [225, 556].map((d) => ({ b: new Float32Array(Math.round((d + spread) * sr / 44100)), i: 0 }));
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < n; k++) {
          let y = 0;
          for (const c of combs) {
            const v = c.b[c.i];
            c.lp += (v - c.lp) * 0.6;
            c.b[c.i] = S[k] + c.lp * 0.8;
            if (++c.i === c.b.length) c.i = 0;
            y += v;
          }
          y *= 0.25;
          for (const a of alls) {
            const v = a.b[a.i], u = y + v * 0.5;
            a.b[a.i] = u;
            if (++a.i === a.b.length) a.i = 0;
            y = v - u * 0.5;
          }
          if (pass) out[k] += y * g;
        }
      }
    }
  }

  /** Pega todo con una saturación suave y lo deja al mismo volumen que las demás bases. */
  finish(rms = 0.17) {
    const { L, R, n, sr } = this;
    const k = 1 - Math.exp((-TAU * 2600) / sr);
    for (const x of [L, R]) { // abre los agudos: +6 dB desde 2,6 kHz
      let lp = 0;
      for (let i = n - 400; i < n; i++) lp += (x[i] - lp) * k;
      for (let i = 0; i < n; i++) { lp += (x[i] - lp) * k; x[i] += x[i] - lp; }
    }
    let e = 0;
    for (let i = 0; i < n; i++) e += L[i] * L[i] + R[i] * R[i];
    const g = rms / Math.sqrt(e / (2 * n) || 1);
    for (const x of [L, R]) for (let i = 0; i < n; i++) x[i] = 0.92 * Math.tanh(x[i] * g * 1.15);
    return { L, R };
  }
}

/** Lleva cada nota al registro [lo, lo + 12): las voces se mueven poco de un acorde a otro. */
const voicing = (chord, lo) => chord.map((pc) => lo + mod12(pc - lo)).sort((a, b) => a - b);
const low = (pc, lo) => lo + mod12(pc - lo);

const STYLES = {
  trap(b, chords) {
    for (let bar = 0; bar < 8; bar++) {
      const at = bar * 16, ch = chords[bar >> 1], r = low(ch[0], 26), v = voicing(ch, 62);
      const hits = bar % 2 ? [[0, 6], [6, 4], [11, 5]] : [[0, 7], [7, 3], [10, 6]];
      for (const [s, len] of hits) { b.kick(at + s, 0.85); b.bass(at + s, r, len, 0.5, { grit: 2.2, decay: 1.6 }); }
      b.clap(at + 8, 0.8);
      b.snare(at + 8, 0.35);
      for (let s = 0; s < 16; s += 2) b.hat(at + s, s % 4 ? 0.26 : 0.4);
      if (bar % 2) for (let k = 0; k < 6; k++) b.hat(at + 12 + k * (2 / 3), 0.16 + k * 0.05, 0.035);
      if (bar % 4 === 3) b.hat(at + 6, 0.3, 0.3, -0.3);
      const seq = [0, 1, 2, 1, 2, 0];
      [0, 3, 6, 8, 11, 14].forEach((s, k) => b.keys(at + s, v[seq[k]] + (k === 2 ? 12 : 0), 3, 0.17,
        { ratio: 3.5, index: 0.9, decay: 3.2, pan: k % 2 ? 0.45 : -0.45, send: 0.8 }));
      if (bar % 2 === 0) for (const n of voicing(ch, 50)) b.pad(at, n, 32, 0.045);
    }
    b.room(0.5);
  },

  regueton(b, chords) {
    for (let bar = 0; bar < 8; bar++) {
      const at = bar * 16, ch = chords[bar % 4], r = low(ch[0], 31), v = voicing(ch, 57);
      for (const s of [0, 4, 8, 12]) b.kick(at + s, 0.9);
      for (const s of [3, 6, 11, 14]) b.snare(at + s, s === 3 || s === 11 ? 0.5 : 0.62, 230);
      for (let s = 2; s < 16; s += 4) b.hat(at + s, 0.3, 0.07);
      if (bar % 4 === 3) for (const s of [13, 15]) b.snare(at + s, 0.32, 260);
      for (const [s, up, len] of [[0, 0, 3], [3, 0, 2], [6, 7, 2], [8, 0, 3], [11, 0, 2], [14, 12, 2]]) {
        b.bass(at + s, r + (up === 7 ? low(ch[2], r) - r : up), len, 0.5, { grit: 1.6, decay: 2.4 });
      }
      for (const s of [3, 6, 11, 14]) v.forEach((n, i) => b.keys(at + s, n + 12, 1.6, 0.11, { index: 0.9, decay: 7, pan: (i - 1) * 0.5, send: 0.5 }));
      for (const n of v) b.pad(at, n, 16, 0.04);
    }
    b.room(0.4);
  },

  cumbia(b, chords) {
    for (let bar = 0; bar < 8; bar++) {
      const at = bar * 16, ch = chords[bar % 4], r = low(ch[0], 33), v = voicing(ch, 60);
      for (const s of [0, 8]) b.kick(at + s, 0.8);
      for (const s of [4, 12]) b.snare(at + s, 0.2, 320);
      for (let q = 0; q < 16; q += 4) {
        b.guiro(at + q, 0.6, (1.8 * b.step) / b.sr);
        b.guiro(at + q + 2, 0.36, (0.8 * b.step) / b.sr);
        b.guiro(at + q + 3, 0.42, (0.8 * b.step) / b.sr);
        b.keys(at + q, 84, 0.6, 0.05, { ratio: 1.48, index: 2, decay: 16, pan: 0.5, send: 0.1 }); // campana
      }
      for (const [s, f, g] of [[6, 196, 0.4], [7, 196, 0.3], [10, 262, 0.26], [14, 196, 0.42], [15, 262, 0.34]]) b.conga(at + s, f, g);
      b.bass(at, r, 7, 0.62, { decay: 1.8 });
      b.bass(at + 8, low(ch[1], r), 3.6, 0.54, { decay: 2.2 });
      b.bass(at + 12, low(ch[2], r), 3.6, 0.54, { decay: 2.2 });
      for (const s of [2, 6, 10, 14]) v.forEach((n, i) => b.organ(at + s, n, 1.3, 0.09, (i - 1) * 0.35));
      if (bar % 4 === 3) [[8, 2], [10, 1], [12, 0], [14, 1]].forEach(([s, k]) => b.organ(at + s, v[k] + 12, 1.7, 0.1, 0.3));
    }
    b.room(0.35);
  },

  balada(b, chords) {
    for (let bar = 0; bar < 4; bar++) {
      const at = bar * 16, ch = chords[bar], r = low(ch[0], 36), v = voicing(ch, 57);
      const arp = [v[0], v[1], v[2], v[1] + 12, v[2], v[1], v[2], v[0] + 12];
      arp.forEach((n, i) => b.keys(at + i * 2, n, 4, i ? 0.24 : 0.3, { pan: (i % 3 - 1) * 0.35, decay: 1.5 }));
      b.keys(at, r + 12, 14, 0.22, { decay: 0.9, index: 0.8 });
      b.bass(at, r, 10, 0.34, { grit: 0.8, decay: 0.8 });
      b.bass(at + 10, r, 6, 0.26, { grit: 0.8, decay: 1 });
      b.kick(at, 0.5); b.kick(at + 10, 0.36);
      b.snare(at + 4, 0.24); b.snare(at + 12, 0.27);
      for (let s = 0; s < 16; s += 2) b.hat(at + s, s % 4 ? 0.1 : 0.16);
      for (const n of v) b.pad(at, n, 16, 0.05);
    }
    b.room(0.7);
  },

  click(b) {
    for (let q = 0; q < 16; q++) {
      const f = q % 4 ? 1000 : 1500;
      b.add(q * 4, 0.05, q % 4 ? 0.7 : 1, (t) => Math.sin(TAU * f * t) * Math.exp(-t * 90));
    }
  },
};
const BARS = { trap: 8, regueton: 8, cumbia: 8, balada: 4, click: 4 };

/** Devuelve { L, R, sr }: un bucle exacto del estilo pedido. */
export function renderBeat({ kind, root, scale, bpm, sr = 48000 }) {
  const b = new Loop(sr, bpm, BARS[kind]);
  STYLES[kind](b, progression(root, scale));
  return { ...b.finish(kind === 'click' ? 0.04 : 0.17), sr };
}
