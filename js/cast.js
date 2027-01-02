import { script } from './takes.js';
import { airRoom, isCode, newCode } from './air.js';

/* Transmisión en vivo: quien canta manda la mezcla en MP3, de a pedacitos, por una sala (la del
 * artifact, o la de air.js en la página propia), y quien escucha los va empalmando con un par de segundos de reserva. */
export const GROUP = 6;       // cuadros por mensaje: unos 216 ms, y entra en los 4 KB que admite la sala
const LEAD = 2;               // segundos de reserva al escuchar, para aguantar los baches de la red
const FADE = 160;             // muestras de fundido entre un pedazo y el siguiente
const RATES = [44100, 48000, 32000];
const KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];

/** Corta un MP3 (MPEG-1 capa III) en cuadros. */
export function splitFrames(u8) {
  const frames = [];
  let rate = 0;
  for (let k = 0; k + 4 <= u8.length;) {
    const br = KBPS[u8[k + 2] >> 4], sr = RATES[(u8[k + 2] >> 2) & 3];
    if (u8[k] !== 0xff || (u8[k + 1] & 0xfe) !== 0xfa || !br || !sr) break;
    const size = Math.floor((144000 * br) / sr) + ((u8[k + 2] >> 1) & 1);
    if (k + size > u8.length) break;
    frames.push(u8.subarray(k, k + size));
    rate = sr;
    k += size;
  }
  return { frames, rate };
}

/** Junta cuadros sueltos en grupos de GROUP. */
export function grouper(onGroup) {
  let held = [];
  return (u8) => {
    held.push(...splitFrames(u8).frames);
    while (held.length >= GROUP) onGroup(join(held.splice(0, GROUP)));
  };
}
const join = (list) => {
  const out = new Uint8Array(list.reduce((n, f) => n + f.length, 0));
  let k = 0;
  for (const f of list) { out.set(f, k); k += f.length; }
  return out;
};
const toText = (u8) => btoa(String.fromCharCode(...u8));
const fromText = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Codificador continuo, en otro hilo si se puede. */
function streamEncoder(sampleRate, onBytes) {
  let push, worker;
  const here = async () => {
    worker = null;
    push = () => {};
    if (!self.lamejs) await script('../vendor/lamejs.iife.js');
    if (!self.mp3Stream) await script('./mp3-worker.js');
    const enc = self.mp3Stream(sampleRate);
    push = (pcm) => onBytes(enc(pcm));
  };
  try {
    worker = new Worker(new URL('./mp3-worker.js', import.meta.url));
    worker.onmessage = ({ data }) => onBytes(data.bytes);
    worker.onerror = () => { worker.terminate(); here().catch(() => {}); };
    worker.postMessage({ stream: sampleRate });
    push = (pcm) => worker.postMessage({ push: pcm }, [pcm.buffer]);
  } catch { here().catch(() => {}); }
  return { push: (pcm) => push(pcm), stop: () => { push = () => {}; worker?.terminate(); } };
}

/** Decodificador propio, igual en todos los navegadores. Si no carga, queda el del navegador. */
let own123;
const decoder = () => (own123 ??= (async () => {
  if (!self['mpg123-decoder']) await script('../vendor/mpg123-decoder.min.js');
  const d = new self['mpg123-decoder'].MPEGDecoder({ enableGapless: false });
  await d.ready;
  return d;
})().catch(() => null));

/** Reproduce lo que llega. `onNow({ note, color })` avisa qué se está oyendo. */
export class Listener {
  constructor(ctx) {
    this.ctx = ctx;
    this.sources = new Set();
    this.marks = [];
    this.id = null;
    this.heard = 0;
    this.loud = 0;  // último momento en que llegó algo que no era silencio
    this.bad = 0;   // pedazos seguidos que no se pudieron abrir
    this.top = 0;   // pico reciente, para llevar una voz bajita a buen volumen
    this.level = ctx.createGain();
    this.out = new DynamicsCompressorNode(ctx, { threshold: -6, knee: 6, ratio: 12, attack: 0.003, release: 0.2 });
    this.level.connect(this.out).connect(ctx.destination);
    decoder();
  }

  /** Camino alternativo: en vez de ir directo al parlante, sale por un reproductor común. */
  reroute(el) {
    this.out.disconnect();
    if (this.viaPlayer) { el.srcObject = null; this.out.connect(this.ctx.destination); }
    else {
      const to = this.ctx.createMediaStreamDestination();
      this.out.connect(to);
      el.srcObject = to.stream;
      el.play().catch(() => {});
    }
    this.viaPlayer = !this.viaPlayer;
  }

  /** Timbre de prueba, para saber si el celular está sacando sonido. */
  chime() {
    [660, 880].forEach((f, i) => {
      const t = this.ctx.currentTime + 0.1 + i * 0.22, o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.4, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
      o.connect(g).connect(this.out);
      o.start(t);
      o.stop(t + 0.55);
    });
  }

  #reset() {
    for (const s of this.sources) { try { s.stop(); } catch { /* ya terminó */ } }
    this.sources.clear();
    this.marks = [];
  }

  /** Pasa un mensaje a audio: [L, R] con FADE muestras de más al principio, para fundir. */
  async decode(bytes, before) {
    const { frames, rate } = splitFrames(bytes);
    if (!frames.length) throw new Error('mp3');
    // Un cuadro MP3 se apoya en el anterior, así que se decodifica con los dos previos delante.
    const all = [...before, ...frames], mpg = await decoder();
    let chans = mpg?.decodeFrames(all).channelData;
    if (!chans?.[0]?.length) {
      const buf = await new OfflineAudioContext(2, 1, rate).decodeAudioData(join(all).buffer);
      chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
    }
    const want = frames.length * 1152 + FADE, n = Math.min(want, chans[0].length);
    let peak = 0;
    const out = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: rate });
    for (let c = 0; c < 2; c++) {
      const d = chans[Math.min(c, chans.length - 1)].slice(-n);
      for (let i = 0; i < n; i += 4) peak = Math.max(peak, Math.abs(d[i]));
      for (let i = 0; i < FADE; i++) { d[i] *= i / FADE; d[n - 1 - i] *= i / FADE; }
      out.copyToChannel(d, c);
    }
    return { out, peak, dur: (frames.length * 1152) / rate };
  }

  async take({ id, i, d, note, color }) {
    const now = performance.now();
    if (typeof d !== 'string' || !Number.isInteger(i)) return;
    if (id !== this.id) {
      if (this.id != null && now - this.heard < 3000) return; // ya se escucha otra
      this.#reset();
      this.id = id;
      this.tail = this.base = null;
    }
    this.heard = now;
    const bytes = fromText(d);
    const before = this.tail?.i === i - 1 ? this.tail.frames : [];
    this.tail = { i, frames: splitFrames(bytes).frames.slice(-2) };
    let got;
    try { got = await this.decode(bytes, before); } catch (e) { this.bad++; throw e; }
    const { out, dur, peak } = got;
    this.bad = 0;
    if (peak > 0.01 || !this.loud) this.loud = now;
    const { ctx } = this;
    if (id !== this.id || ctx.state !== 'running') return;
    let at = this.base == null ? 0 : this.base + i * dur;
    if (at < ctx.currentTime + 0.03 || at > ctx.currentTime + LEAD + 4) {
      if (at) this.#reset();
      at = ctx.currentTime + LEAD;
      this.base = at - i * dur;
    }
    const s = ctx.createBufferSource();
    s.buffer = out;
    s.connect(this.level);
    this.top = Math.max(peak, this.top * 0.99);
    if (this.top > 0.02) this.level.gain.setTargetAtTime(Math.min(6, Math.max(1, 0.8 / this.top)), at, 0.3);
    s.onended = () => this.sources.delete(s);
    s.start(at);
    this.sources.add(s);
    this.marks.push({ at, end: at + dur, note: typeof note === 'string' ? note.slice(0, 5) : '', color: /^#[0-9a-f]{6}$/i.test(color) ? color : '' });
  }

  /** Qué está sonando en este instante, o null si no hay nada. */
  now() {
    const t = this.ctx.currentTime;
    while (this.marks.length && this.marks[0].end < t) this.marks.shift();
    return this.marks[0]?.at <= t ? this.marks[0] : null;
  }

  close() { this.#reset(); this.ctx.close().catch(() => {}); }
}

/** Un segundo de silencio en WAV. En iPhone, tener un reproductor común andando hace que el resto de
 * la página también suene con el modo silencio puesto. */
function silence() {
  const n = 8000, b = new DataView(new ArrayBuffer(44 + n));
  const str = (k, s) => [...s].forEach((c, i) => b.setUint8(k + i, c.charCodeAt(0)));
  str(0, 'RIFF'); b.setUint32(4, 36 + n, true); str(8, 'WAVEfmt '); b.setUint32(16, 16, true);
  b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, n, true); b.setUint32(28, n, true);
  b.setUint16(32, 1, true); b.setUint16(34, 8, true); str(36, 'data'); b.setUint32(40, n, true);
  for (let i = 0; i < n; i++) b.setUint8(44 + i, 128);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}

/** El código de quien canta no cambia: el link que mandó una vez sirve siempre. */
function myCode() {
  let c;
  try { c = localStorage.getItem('falsete-sala'); } catch { /* sin guardado, dura lo que dure la página */ }
  if (isCode(c)) return c;
  c = newCode();
  try { localStorage.setItem('falsete-sala', c); } catch { /* ídem */ }
  return c;
}

/**
 * Conecta la pantalla. `look()` da { note, color } de lo que se está cantando.
 */
export async function initCast({ engine, toast, look, pause, sing }) {
  const $ = (id) => document.getElementById(id);
  const own = !window.claude?.use; // página propia: alcanza con el link, sin cuentas
  let host, code;
  if (own) {
    const link = new URLSearchParams(location.hash.slice(1)).get('oir');
    host = !isCode(link);
    code = host ? myCode() : link;
    addEventListener('hashchange', () => location.reload());
  } else {
    const user = await window.claude.use('user');
    // sin `user` nadie lo reconoce: entró por el link público o sin aceptar la invitación
    host = user ? await user.canEdit() : false;
  }
  let room = null, failed = false;
  let casting = null, enc = null, heard = 0; // quien canta
  const quiet = new Audio(), player = new Audio(); // quien escucha: ver silence() y reroute()
  let ear = null, offered = false, lock = null; // quien escucha

  const others = () => (room ? room.peers().filter((p) => !p.sameTab && p.kind === 'viewer') : []);
  const onAir = () => others().some((p) => p.presence.vivo);

  /* ---- Cantar ---- */
  async function feed() {
    const want = !!casting && heard > 0;
    if (want === !!enc) return;
    if (!want) { engine.stopCast(); enc.stop(); enc = null; return; }
    const id = casting, next = (enc = {});
    const send = grouper((g) => {
      if (enc !== next) return;
      room.emit('audio', { id, i: next.i++, d: toText(g), ...look() }).catch((e) => {
        if (e.code === 'not_permitted' || e.code === 'revoked') { stop(); toast('No pude seguir transmitiendo.'); }
      });
    });
    Object.assign(next, { i: 0 }, streamEncoder(engine.ctx.sampleRate, send));
    engine.startCast((pcm) => next.push(pcm));
  }
  const link = () => `${location.origin}${location.pathname}#oir=${code}`;
  function share() {
    const copy = () => navigator.clipboard.writeText(link())
      .then(() => toast('Link copiado. Pegalo en WhatsApp.', 6000))
      .catch(() => prompt('Copiá este link y mandalo:', link()));
    if (!navigator.share) { copy(); return sing(); }
    navigator.share({ text: 'Escuchame cantar en vivo:', url: link() })
      .catch((e) => { if (e.name !== 'AbortError') copy(); })
      .then(() => { if (casting && !engine.live) sing(); });
  }
  async function go() {
    if (own) room.connect();
    try { await engine.ensure(); } catch { return toast('Este navegador no puede transmitir.'); }
    casting = Math.random().toString(36).slice(2);
    room.presence({ vivo: { id: casting } }).catch(() => {});
    paint();
    feed();
    toast(heard ? 'Estás en vivo y ya te escuchan.' : 'Estás en vivo. Te aviso cuando alguien se sume a escuchar.', 6000);
  }
  function stop() {
    casting = null;
    room.presence({ vivo: null }).catch(() => {});
    feed();
    paint();
  }

  /* ---- Escuchar ---- */
  function open() {
    $('hear').hidden = false;
    $('app').inert = true;
    paint();
  }
  function close() {
    $('hear').hidden = true;
    $('app').inert = false;
    ear?.close();
    quiet.pause();
    player.srcObject = null;
    ear = null;
    lock?.release().catch(() => {});
    lock = null;
    room?.presence({ oye: null }).catch(() => {});
    paint();
  }
  async function awake() {
    try { lock = await navigator.wakeLock?.request('screen'); } catch { /* opcional */ }
  }
  $('heargo').onclick = async () => {
    pause();
    engine.session('playback');
    quiet.src ||= silence();
    quiet.loop = true;
    quiet.play().catch(() => {});
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'playback' });
    const ready = ctx.resume(); // dentro del toque, para que el navegador deje sonar
    ear = new Listener(ctx);
    ctx.onstatechange = paint;
    awake();
    await ready.catch(() => {});
    ear?.chime();
    room?.presence({ oye: true }).catch(() => {});
    paint();
  };
  $('hearfix').onclick = () => {
    if (!ear) return;
    quiet.play().catch(() => {});
    ear.ctx.resume().catch(() => {});
    ear.reroute(player);
    ear.chime();
  };
  $('hearout').onclick = close;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !ear) return;
    awake();
    ear.ctx.resume().catch(() => {});
  });
  $('hear').addEventListener('pointerdown', () => { if (ear && ear.ctx.state !== 'running') ear.ctx.resume().catch(() => {}); });

  /* ---- Pantalla ---- */
  const put = (e, text) => { if (e.textContent !== text) e.textContent = text; };
  const people = (n) => (n === 1 ? 'te escucha 1 persona' : `te escuchan ${n} personas`);
  function paint() {
    const live = onAir();
    $('livecast').hidden = host ? !room || failed : false;
    $('livecast').classList.toggle('on', !!casting);
    put($('livecast'), !host ? 'Escuchar en vivo'
      : casting ? !engine.live && !engine.beatPlaying ? 'Falta el micrófono' : (heard ? `En vivo: ${heard} escuchando` : 'En vivo: nadie aún') : 'Que te escuchen');
    put($('caststate'), casting ? `Estás en vivo y ${heard ? people(heard) : 'todavía no escucha nadie'}.` : '');
    put($('castgo'), casting ? 'Dejar de transmitir' : own ? 'Mandar el link' : 'Empezar a transmitir');
    $('castlink').hidden = !own || !casting;
    if (own && casting && !room.online()) put($('caststate'), 'Conectando…');
    if (casting && !engine.live) put($('caststate'), `${$('caststate').textContent} Tu micrófono está apagado: cerrá esto y tocá Micrófono.`);
    if ($('hear').hidden) return;
    const now = ear?.now();
    put($('hearnote'), now?.note || '');
    if (now?.color) $('hear').style.setProperty('--c', now.color);
    $('heargo').hidden = !!ear || failed;
    $('hearhint').hidden = $('hearfix').hidden = !ear || failed;
    put($('hearmsg'), failed ? own ? 'Este navegador no puede escuchar la transmisión. Probá abrir el link en Safari o Chrome.' : 'Para escuchar falta aceptar la invitación. Abrí el mail de Claude, tocá «View invitation» y entrá con tu cuenta. Si ya la aceptaste, recargá esta página.'
      : !room || (own && !room.online()) ? 'Conectando…'
        : ear && ear.ctx.state !== 'running' ? 'Está en pausa. Tocá la pantalla para seguir escuchando.'
          : ear?.bad > 4 ? 'Llega el audio, pero este navegador no lo puede abrir. Probá con otro navegador.'
          : now ? (performance.now() - ear.loud > 5000 ? 'Hay conexión, pero del otro lado no suena nada.' : 'En vivo. Te llega unos segundos después.')
            : live ? (ear ? 'Ya viene el sonido…' : 'Hay alguien cantando en vivo.')
              : ear ? 'Todavía no empezó. Dejá esta pantalla abierta: cuando arranque, suena sola.'
                : 'Todavía no empezó. Tocá Escuchar y quedate por acá: cuando arranque, suena sola.');
  }
  $('livecast').onclick = () => (host ? $('dlgcast').showModal() : open());
  $('castgo').onclick = () => {
    if (casting) return stop();
    go();
    if (own) share(); // en el mismo toque: el menú de compartir lo exige
  };
  $('castlink').onclick = share;
  if (own) { $('caststeps').hidden = true; $('castown').hidden = false; }
  setInterval(() => { if (!$('hear').hidden) paint(); }, 80);
  setInterval(() => { if (casting) paint(); }, 1000);

  if (!host) open(); // quien llega invitado viene a escuchar
  const down = () => {
    failed = true;
    if (casting) stop();
    paint();
  };
  if (own) {
    room = await airRoom(code).catch(() => null);
    if (room && !host) room.connect();
  } else room = await window.claude.use('room');
  if (!room) return down();
  room.onPeers(() => {
    const n = others().filter((p) => p.presence.oye).length;
    if (casting && n > heard) toast(n === 1 ? 'Ya te están escuchando.' : `Ya son ${n} escuchándote.`);
    heard = n;
    feed();
    paint();
    if (!onAir()) offered = false;
    else if (host && !casting && !offered && $('hear').hidden) {
      offered = true;
      toast('Hay una transmisión en vivo.', 12000, { label: 'Escuchar', run: open });
    }
  }, down);
  room.on('audio', (m) => { if (ear && !m.sameTab && m.data) ear.take(m.data).catch(() => {}); });
  if (ear) room.presence({ oye: true }).catch(() => {});
  paint();
}
