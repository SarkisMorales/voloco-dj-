import { DELAY_DIVS, HARMONIES } from './theory.js';
import { synthVoice } from './demo-voice.js';

const ramp = (param, v, ctx, t = 0.02) => param.setTargetAtTime(v, ctx.currentTime, t);

/** Carga un worklet; si la página no permite el archivo directo, prueba desde un blob. */
async function addWorklet(ctx, url) {
  try {
    await ctx.audioWorklet.addModule(url);
  } catch (first) {
    try {
      const code = await (await fetch(url)).text();
      const blob = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(blob);
      URL.revokeObjectURL(blob);
    } catch { throw first; }
  }
}

/** Respuesta de sala sintética: ruido que se apaga y se oscurece. */
function makeImpulse(ctx, seconds) {
  const sr = ctx.sampleRate;
  const pre = Math.round(sr * 0.014);
  const n = Math.round(sr * seconds) + pre;
  const buf = ctx.createBuffer(2, n, sr);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0, e = 0;
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / (n - pre);
      const k = 0.75 - 0.6 * t;
      lp += ((Math.random() * 2 - 1) - lp) * k;
      d[i] = lp * Math.pow(10, -3 * t) * Math.min(1, (i - pre) / (sr * 0.004));
      e += d[i] * d[i];
    }
    const g = 1 / Math.sqrt(e);
    for (let i = pre; i < n; i++) d[i] *= g;
  }
  return buf;
}

function driveCurve(amount) {
  if (amount < 0.01) return null;
  const k = 1 + amount * 14;
  const n = 1025, curve = new Float32Array(n);
  const bias = 0.12 * amount;
  const norm = Math.pow(k, 0.62);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = (Math.tanh(k * (x + bias)) - Math.tanh(k * bias)) / norm;
  }
  return curve;
}

/** Tope final sin demora: lineal hasta 0,75 y después redondea. */
function ceilingCurve() {
  const n = 4097, curve = new Float32Array(n), knee = 0.75;
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * 2;
    const a = Math.abs(x);
    curve[i] = Math.sign(x) * (a < knee ? a : knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee)) * 0.96);
  }
  return curve;
}

/**
 * Motor en vivo. Eventos: 'status' (tono y nivel), 'state', 'beatend', 'chunk'.
 */
export class LiveEngine extends EventTarget {
  constructor() {
    super();
    this.ctx = null;
    this.live = false;       // hay micrófono o voz de muestra entrando
    this.source = null;      // 'mic' | 'demo'
    this.recording = false;
    this.beat = null;        // AudioBuffer
    this.beatNode = null;
    this.beatPos = 0;
    this.algoMs = 10;
    this.inputMs = 0;
  }

  /** Crea el contexto y la cadena. Hay que llamarlo desde un toque del usuario. */
  async ensure() {
    if (this.ctx) {
      if (this.ctx.state !== 'running') await this.ctx.resume();
      return;
    }
    if (!this.booting) this.booting = this.#boot().catch((e) => { this.booting = null; throw e; });
    await this.booting;
  }

  async #boot() {
    this.session('play-and-record');
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || !window.AudioWorkletNode) throw new Error('unsupported');
    const ctx = new Ctx({ latencyHint: 'interactive' });
    const wake = ctx.resume();
    await Promise.all([
      addWorklet(ctx, new URL('../audio/voice-engine.js', import.meta.url).href),
      addWorklet(ctx, new URL('../audio/recorder.js', import.meta.url).href),
    ]);
    await wake;
    this.ctx = ctx;
    ctx.onstatechange = () => this.#emit('state');
    this.#build();
    if (this.pending) this.update(this.pending);
  }

  #build() {
    const ctx = this.ctx;
    const gain = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; };
    const filt = (type, f, q = 0.707, g = 0) => {
      const b = ctx.createBiquadFilter();
      b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = g;
      return b;
    };
    const n = (this.n = {});

    n.voice = new AudioWorkletNode(ctx, 'voice-engine', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
      channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
    });
    n.voice.port.onmessage = ({ data }) => {
      this.algoMs = data.delayMs;
      this.#emit('status', data);
    };

    // Ecualización y color
    n.hp = filt('highpass', 85);
    n.body = filt('lowshelf', 230);
    n.pres = filt('peaking', 3300, 0.8);
    n.air = filt('highshelf', 8500);
    n.drive = ctx.createWaveShaper();
    n.clean = gain(1);
    n.radioHp = filt('highpass', 520, 0.9);
    n.radioMid = filt('peaking', 1500, 1, 7);
    n.radioLp = filt('lowpass', 2900, 0.9);
    n.radio = gain(0);
    n.post = gain(1);
    n.voice.connect(n.hp).connect(n.body).connect(n.pres).connect(n.air).connect(n.drive);
    n.drive.connect(n.clean).connect(n.post);
    n.drive.connect(n.radioHp).connect(n.radioMid).connect(n.radioLp).connect(n.radio).connect(n.post);

    n.bus = gain(1);
    n.post.connect(n.bus);

    // Eco ping-pong
    n.dSend = gain(0);
    n.dL = ctx.createDelay(3);
    n.dR = ctx.createDelay(3);
    n.dFbL = gain(0.3);
    n.dFbR = gain(0.3);
    n.dHp = filt('highpass', 260);
    n.dLp = filt('lowpass', 4600);
    const merge = ctx.createChannelMerger(2);
    n.dSend.channelCount = 1;
    n.dSend.channelCountMode = 'explicit';
    n.post.connect(n.dSend).connect(n.dHp).connect(n.dLp).connect(n.dL);
    n.dL.connect(n.dFbL).connect(n.dR);
    n.dR.connect(n.dFbR).connect(n.dL);
    n.dL.connect(merge, 0, 0);
    n.dR.connect(merge, 0, 1);
    n.dOut = gain(0.9);
    merge.connect(n.dOut).connect(n.bus);

    // Dos salas: al cambiar de tamaño la cola anterior se apaga sola, sin cortes
    n.rSend = gain(0);
    n.post.connect(n.rSend);
    n.dToR = gain(0.25);
    n.dOut.connect(n.dToR);
    n.rooms = [0, 1].map(() => {
      const inp = gain(0), conv = ctx.createConvolver();
      conv.normalize = false;
      n.rSend.connect(inp);
      n.dToR.connect(inp);
      inp.connect(conv).connect(n.bus);
      return { inp, conv };
    });
    this.room = -1;

    // Salidas
    n.monitor = gain(1);
    n.beatGain = gain(0.8);
    n.back = gain(0.8); // lo ya grabado, cuando se suma un canal: se oye pero no se vuelve a grabar
    n.master = gain(0.5); // la curva del tope abarca de -2 a 2
    n.ceiling = ctx.createWaveShaper();
    n.ceiling.curve = ceilingCurve();
    n.bus.connect(n.monitor).connect(n.master);
    n.beatGain.connect(n.master);
    n.back.connect(n.master);
    n.master.connect(n.ceiling).connect(ctx.destination);

    n.rec = new AudioWorkletNode(ctx, 'take-recorder', { numberOfInputs: 2, numberOfOutputs: 1 });
    n.bus.connect(n.rec, 0, 0);
    n.beatGain.connect(n.rec, 0, 1);
    n.rec.connect(ctx.destination); // no emite sonido; lo mantiene activo en Safari
    n.rec.port.onmessage = ({ data }) => this.#emit('chunk', data);
  }

  #emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  /** iPhone: con 'play-and-record' todo suena a volumen de llamada; con 'playback', a volumen de música. */
  session(type) {
    try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* sólo iOS */ }
  }

  /** Micrófono crudo: sin cancelación de eco ni ganancia automática, que arruinan el canto. */
  async startMic(deviceId) {
    await this.ensure();
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('no mic', 'NotFoundError');
    this.session('play-and-record');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: 1, latency: { ideal: 0 },
      },
    });
    this.stopSource();
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    this.inputMs = (track.getSettings?.().latency || 0.008) * 1000;
    track.onended = () => { this.stopSource(); this.#emit('state'); };
    this.srcNode = this.ctx.createMediaStreamSource(stream);
    this.srcNode.connect(this.n.voice);
    this.live = true;
    this.source = 'mic';
    this.#emit('state');
  }

  async startDemo() {
    await this.ensure();
    this.stopSource();
    if (!this.demoBuf) {
      const { samples } = synthVoice(this.ctx.sampleRate);
      this.demoBuf = this.ctx.createBuffer(1, samples.length, this.ctx.sampleRate);
      this.demoBuf.copyToChannel(samples, 0);
    }
    const s = this.ctx.createBufferSource();
    s.buffer = this.demoBuf;
    s.loop = true;
    s.connect(this.n.voice);
    s.start();
    this.srcNode = s;
    this.inputMs = 0;
    this.live = true;
    this.source = 'demo';
    this.#emit('state');
  }

  stopSource() {
    if (this.srcNode) {
      try { this.srcNode.stop?.(); } catch { /* ya estaba detenido */ }
      this.srcNode.disconnect();
      this.srcNode = null;
    }
    this.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    this.stream = null;
    this.live = false;
    this.source = null;
    this.#emit('state');
  }

  /** s = { voice, fx, mask, root, bpm, inputGain, gateDb, monitor, monitorVol, beatVol } */
  update(s) {
    this.pending = s;
    if (!this.n) return;
    const { ctx, n } = this;
    const { voice: v, fx: f } = s;
    n.voice.port.postMessage({
      type: 'params',
      params: {
        inputGain: s.inputGain, gateDb: s.gateDb,
        tune: v.tune, amount: v.amount, speedMs: v.speed,
        mask: s.mask, root: s.root,
        transpose: v.transpose, formant: v.formant, voice: v.voice,
        harmonies: v.harmonies.map((id) => ({ ...HARMONIES[id], name: undefined, level: v.harmonyLevel })),
        double: v.double, vocoder: v.vocoder, vocoderChord: v.vocoderChord,
        robot: !!v.robot, stutter: v.stutter || 0, comp: f.comp,
      },
    });
    ramp(n.body.gain, f.body * 9, ctx);
    ramp(n.pres.gain, f.bright * 5, ctx);
    ramp(n.air.gain, f.bright * 8, ctx);
    if (this.driveAmt !== f.drive) {
      this.driveAmt = f.drive;
      n.drive.curve = driveCurve(f.drive);
      n.drive.oversample = f.drive < 0.01 ? 'none' : '2x';
    }
    ramp(n.clean.gain, 1 - f.radio, ctx);
    ramp(n.radio.gain, f.radio, ctx);

    const time = Math.min(2.9, (60 / s.bpm) * DELAY_DIVS[f.delayDiv]);
    if (this.delayTime !== time) {
      this.delayTime = time;
      ramp(n.dL.delayTime, time, ctx, 0.05);
      ramp(n.dR.delayTime, time, ctx, 0.05);
    }
    ramp(n.dSend.gain, f.delayMix * f.delayMix * 0.4 + f.delayMix * 0.6, ctx);
    ramp(n.dFbL.gain, f.delayFb, ctx);
    ramp(n.dFbR.gain, f.delayFb, ctx);
    ramp(n.rSend.gain, f.revMix * 1.1, ctx);
    if (this.revSize !== f.revSize) {
      this.revSize = f.revSize;
      clearTimeout(this.roomTimer);
      this.roomTimer = setTimeout(() => this.#swapRoom(f.revSize), this.room < 0 ? 0 : 120);
    }

    ramp(n.monitor.gain, s.monitor ? s.monitorVol : 0, ctx);
    ramp(n.beatGain.gain, s.beatVol, ctx);
    ramp(n.back.gain, s.beatVol, ctx);
  }

  #swapRoom(size) {
    const next = this.room === 0 ? 1 : 0;
    const { rooms } = this.n;
    rooms[next].conv.buffer = makeImpulse(this.ctx, size);
    rooms.forEach((r, i) => ramp(r.inp.gain, i === next ? 1 : 0, this.ctx, 0.03));
    this.room = next;
  }

  /** Demora total estimada, del micrófono al oído. */
  latency() {
    if (!this.ctx) return null;
    const out = ((this.ctx.outputLatency || 0.012) + (this.ctx.baseLatency || 0.005)) * 1000;
    return { total: this.inputMs + this.algoMs + out, out };
  }

  /* ---- Base ---- */
  async decode(arrayBuffer) {
    // Un contexto offline alcanza para decodificar sin pedir un toque previo.
    const sr = this.ctx?.sampleRate || 48000;
    return new OfflineAudioContext(2, 1, sr).decodeAudioData(arrayBuffer);
  }

  /** `keep`: cambia la base en el mismo punto del compás, sin frenar. */
  async setBeat(buffer, keep = false) {
    const was = keep && this.beatPlaying;
    const at = keep && this.beat && buffer ? (this.beatTime / this.beat.duration) * buffer.duration : 0;
    this.pauseBeat();
    this.beat = buffer;
    this.beatPos = at;
    if (was) await this.playBeat(at);
  }

  /** Pasa { L, R, sr } a un AudioBuffer sin necesitar el contexto. */
  toBuffer({ L, R, sr }) {
    const b = new AudioBuffer({ length: L.length, numberOfChannels: 2, sampleRate: sr });
    b.copyToChannel(L, 0);
    b.copyToChannel(R, 1);
    return b;
  }

  /**
   * Cuatro golpes al oído (no quedan grabados). `onTick` recibe 4, 3, 2, 1.
   * Devuelve el instante exacto del tiempo siguiente, o null si se canceló.
   */
  async countIn(bpm, onTick) {
    await this.ensure();
    const { ctx } = this;
    const t0 = ctx.currentTime + 0.12, beat = 60 / bpm;
    const out = ctx.createGain();
    out.connect(this.n.master);
    for (let i = 0; i < 4; i++) {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = t0 + i * beat;
      o.frequency.value = i ? 1000 : 1500;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.5, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
      o.connect(g).connect(out);
      o.start(t);
      o.stop(t + 0.08);
    }
    let stop;
    const cancelled = new Promise((r) => { stop = () => r(null); });
    this.cancelCount = stop;
    let last = 0;
    const timer = setInterval(() => {
      const k = Math.floor((ctx.currentTime - t0) / beat);
      if (k >= 0 && k < 4 && 4 - k !== last) onTick(last = 4 - k);
    }, 20);
    // Avisa 60 ms antes, para llegar a programar la base y el grabador en punto.
    const end = new Promise((r) => {
      const wait = () => (t0 + 4 * beat - ctx.currentTime > 0.06 ? setTimeout(wait, 10) : r(t0 + 4 * beat));
      wait();
    });
    const at = await Promise.race([end, cancelled]);
    clearInterval(timer);
    this.cancelCount = null;
    if (at == null) out.disconnect();
    else setTimeout(() => out.disconnect(), 200);
    return at;
  }

  get beatPlaying() { return !!this.beatNode; }

  get beatTime() {
    if (!this.beat) return 0;
    if (!this.beatNode) return this.beatPos;
    const t = this.beatPos + Math.max(0, this.ctx.currentTime - this.beatT0);
    return this.beatNode.loop ? t % this.beat.duration : Math.min(t, this.beat.duration);
  }

  async playBeat(from = this.beatPos, when = 0) {
    if (!this.beat) return;
    await this.ensure();
    this.pauseBeat();
    if (from >= this.beat.duration - 0.05) from = 0;
    const s = this.ctx.createBufferSource();
    s.buffer = this.beat;
    s.loop = !!this.loop;
    s.connect(this.n.beatGain);
    s.onended = () => {
      if (this.beatNode !== s) return;
      this.beatNode = null;
      this.beatPos = 0;
      this.#emit('beatend');
    };
    this.beatT0 = Math.max(when, this.ctx.currentTime);
    this.beatPos = from;
    s.start(when, from);
    this.beatNode = s;
  }

  pauseBeat() {
    if (!this.beatNode) return;
    const s = this.beatNode;
    this.beatPos = this.beatTime;
    this.beatNode = null;
    s.onended = null;
    s.stop();
    s.disconnect();
  }

  seekBeat(t) {
    if (this.beatNode) return this.playBeat(t);
    this.beatPos = t;
  }

  setLoop(on) {
    this.loop = on;
    if (this.beatNode) this.beatNode.loop = on;
  }

  /** Hace sonar lo ya grabado desde el instante `at`; `onEnd` avisa si llegó al final. */
  playBack(buffer, at, onEnd) {
    this.stopBack();
    const s = (this.backNode = this.ctx.createBufferSource());
    s.buffer = buffer;
    s.connect(this.n.back);
    s.onended = () => { if (this.backNode === s) { this.stopBack(); onEnd(); } };
    s.start(at);
  }
  stopBack() {
    const s = this.backNode;
    if (!s) return;
    this.backNode = s.onended = null;
    s.stop();
    s.disconnect();
  }

  /* ---- Transmisión ---- */
  /** Manda a `onPcm` todo lo que se oye (voz con efectos, beat y canales), aunque "Oírme" esté apagado. */
  startCast(onPcm) {
    const { n, ctx } = this;
    if (!n.cast) {
      n.cast = new AudioWorkletNode(ctx, 'take-recorder', { numberOfInputs: 2, numberOfOutputs: 1 });
      for (const from of [n.bus, n.beatGain, n.back]) from.connect(n.cast, 0, 0);
      n.cast.connect(ctx.destination); // mudo, como el grabador
    }
    n.cast.port.onmessage = ({ data }) => { if (data.voice) onPcm(data.voice); };
    n.cast.port.postMessage({ start: 0 });
  }
  stopCast() {
    this.n.cast.port.onmessage = null;
    this.n.cast.port.postMessage('stop');
  }

  /* ---- Grabación ---- */
  /** `at`: instante del contexto en el que arranca (0 = ya). */
  startRec(at = 0) { this.recording = true; this.n.rec.port.postMessage({ start: at }); }
  stopRec() { this.recording = false; this.n.rec.port.postMessage('stop'); }
}
