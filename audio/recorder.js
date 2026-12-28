/* Graba en paralelo dos buses estéreo: entrada 0 = voz procesada, entrada 1 = base. */
const SIZE = 4096;

/** Los picos de la voz se redondean igual que en el monitor, en vez de cortarse de golpe. */
const soft = (x) => {
  const a = x < 0 ? -x : x;
  if (a <= 0.75) return x;
  const y = 0.75 + 0.24 * Math.tanh((a - 0.75) / 0.25);
  return x < 0 ? -y : y;
};
const hard = (x) => Math.max(-1, Math.min(1, x));

registerProcessor('take-recorder', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false;
    this.fill = 0;
    this.alloc();
    this.port.onmessage = ({ data }) => {
      if (data.start != null) { this.fill = 0; this.on = true; this.at = data.start; }
      else if (data === 'stop') { this.on = false; this.flush(); this.port.postMessage({ done: true }); }
    };
  }

  alloc() {
    this.voice = new Int16Array(SIZE * 2);
    this.beat = new Int16Array(SIZE * 2);
  }

  flush() {
    if (!this.fill) return;
    const n = this.fill * 2;
    const voice = this.voice.slice(0, n), beat = this.beat.slice(0, n);
    this.port.postMessage({ voice, beat }, [voice.buffer, beat.buffer]);
    this.fill = 0;
  }

  process(inputs) {
    if (!this.on || currentTime < this.at) return true;
    const n = 128;
    for (let b = 0; b < 2; b++) {
      const src = inputs[b], cap = b ? hard : soft;
      const dst = b ? this.beat : this.voice;
      const l = src && src[0], r = src && (src[1] || src[0]);
      for (let i = 0; i < n; i++) {
        const k = (this.fill + i) * 2;
        dst[k] = l ? cap(l[i]) * 32767 : 0;
        dst[k + 1] = r ? cap(r[i]) * 32767 : 0;
      }
    }
    this.fill += n;
    if (this.fill >= SIZE) this.flush();
    return true;
  }
});
