import { noteName, octaveOf, mod12 } from './theory.js';

const INK = '#1d0710';
const MIN_SPAN = 15, MAX_SPAN = 30;

/** Cinta de afinación: gruesa = lo que sale afinado, fina = lo que cantaste. */
export class Stage {
  constructor(canvas) {
    this.cv = canvas;
    this.g = canvas.getContext('2d');
    this.pts = [];
    this.center = 62;
    this.span = MIN_SPAN;
    this.mask = new Array(12).fill(1);
    this.target = null;
    this.font = '700 13px Figtree, system-ui, sans-serif';
    this.ro = new ResizeObserver(() => this.#size());
    this.ro.observe(canvas);
    this.#sample();
    const loop = () => { this.#draw(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  /** Trazo de ejemplo para que la primera pantalla ya muestre de qué se trata. */
  #sample() {
    this.idle = true;
    const seq = [[57, 0.6], [60, 0.7], [64, 1.2], [62, 0.6], [60, 0.6], [64, 0.8], [67, 1.3]];
    let t = -5800, v = 56;
    for (const [n, d] of seq) {
      for (let i = 0; i < d * 45; i++) {
        v += (n + Math.sin(i / 3.2) * 0.45 + Math.sin(n * 9) * 0.45 - v) * 0.22;
        this.pts.push({ t, in: v, out: n });
        t += 1000 / 45;
      }
    }
  }

  begin() { this.idle = false; this.pts = []; }

  #size() {
    const r = this.cv.getBoundingClientRect();
    const d = Math.min(2, window.devicePixelRatio || 1);
    this.drawn = null;
    this.w = r.width; this.h = r.height; this.d = d;
    this.cv.width = Math.round(r.width * d);
    this.cv.height = Math.round(r.height * d);
  }

  push(s) {
    if (this.idle) return;
    this.pts.push({ t: performance.now(), in: s.inNote, out: s.outNote });
    if (this.pts.length > 700) this.pts.splice(0, 200);
    this.target = s.target;
    if (s.outNote != null) this.#frame();
  }

  /** Encuadra lo de los últimos segundos para que ni tu voz ni la afinada se salgan. */
  #frame() {
    let lo = Infinity, hi = -Infinity;
    const from = performance.now() - 4000;
    for (let i = this.pts.length - 1; i >= 0 && this.pts[i].t > from; i--) {
      for (const v of [this.pts[i].in, this.pts[i].out]) {
        if (v == null) continue;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    const span = Math.min(MAX_SPAN, Math.max(MIN_SPAN, hi - lo + 5));
    this.span += (span - this.span) * 0.08;
    const d = (lo + hi) / 2 - this.center;
    const slack = (this.span - (hi - lo) - 4) / 2;
    if (Math.abs(d) > slack) this.center += (d - Math.sign(d) * Math.max(0, slack)) * 0.12;
  }

  #draw() {
    const { g, w, h, d, pts } = this;
    if (!w || !h) return;
    if (this.idle) { // el ejemplo está quieto: redibujarlo sólo gastaría batería
      const key = [w, h, d, this.mask.join('')].join();
      if (key === this.drawn) return;
      this.drawn = key;
    }
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    const span = this.span;
    const lane = h / span;
    const y = (n) => h / 2 - (n - this.center) * lane;
    const x1 = w - 58;
    const pps = Math.max(80, w / 6.5);
    const now = this.idle ? 0 : performance.now();
    const x = (t) => x1 - ((now - t) / 1000) * pps;

    g.font = this.font;
    g.textBaseline = 'middle';
    const lo = Math.ceil(this.center - span / 2), hi = Math.floor(this.center + span / 2);
    const ty = this.target == null || this.idle ? null : y(this.target);
    let label = Infinity;
    for (let n = lo; n <= hi; n++) {
      if (!this.mask[mod12(n)]) continue;
      const yy = y(n);
      const on = !this.idle && this.target === n;
      if (on) { g.fillStyle = '#ffffff70'; g.fillRect(0, yy - lane / 2, w, lane); }
      g.fillStyle = INK + '2b';
      g.fillRect(0, yy - 0.75, x1 + 6, 1.5);
      const crowds = yy > h - 16 || label - yy < 15 || (ty != null && Math.abs(ty - yy) < 15);
      if (on || !crowds) {
        label = yy;
        g.fillStyle = on ? INK : INK + 'b0';
        g.fillText(noteName(n) + octaveOf(n), x1 + 14, yy);
      }
    }

    const trace = (key) => {
      g.beginPath();
      let pen = false, last = 0;
      for (const p of pts) {
        const v = p[key];
        const px = x(p.t);
        if (v == null || px < -20 || p.t - last > 200) pen = false;
        last = p.t;
        if (v == null || px < -20) continue;
        if (pen) g.lineTo(px, y(v)); else { g.moveTo(px, y(v)); g.lineTo(px + 0.1, y(v)); }
        pen = true;
      }
      g.stroke();
    };
    g.lineCap = g.lineJoin = 'round';
    g.strokeStyle = INK;
    g.lineWidth = Math.max(8, lane * 0.8);
    trace('out');
    g.strokeStyle = INK;
    g.lineWidth = 6;
    trace('in');
    g.strokeStyle = '#fff';
    g.lineWidth = 3;
    trace('in');
  }
}
