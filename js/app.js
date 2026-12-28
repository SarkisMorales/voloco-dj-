import { LiveEngine } from './engine.js';
import { Stage } from './stage.js';
import { PADS, PRESETS } from './presets.js';
import { DELAY_DIVS, HARMONIES, MAX_HARMONIES, NOTES, NOTES_EN, SCALES, maskFor, noteName } from './theory.js';
import { TakeBuilder, deleteTake, encodeMp3, encodeWav, loadTakes, mixTake, saveTake } from './takes.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const clone = (o) => JSON.parse(JSON.stringify(o));
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const coarse = matchMedia('(pointer: coarse)').matches;
const inClaude = !!window.claude?.use;

/* ---------------- Estado ---------------- */
const KEY = 'falsete.v1';
const DEFAULTS = {
  root: 9, scale: 'minor', custom: null,
  preset: 'trap', voice: clone(PRESETS[0].voice), fx: clone(PRESETS[0].fx), mine: [],
  inputGain: 1, gateDb: -52, monitor: true, monitorVol: 0.9, device: '',
  beatVol: 0.7, bpm: 90, loop: false, autoBeat: true,
  syncAuto: true, sync: 60, latch: false, tab: 'live',
};
const S = clone(DEFAULTS);
try {
  const old = JSON.parse(localStorage.getItem(KEY));
  if (old) {
    Object.assign(S, old);
    S.voice = { ...DEFAULTS.voice, ...old.voice };
    S.fx = { ...DEFAULTS.fx, ...old.fx };
    if (!SCALES[S.scale]) S.scale = 'minor';
  }
} catch { /* sin guardado previo */ }
let saveTimer;
const saveNow = () => {
  clearTimeout(saveTimer);
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* privado */ }
};
const persist = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 250);
};
addEventListener('pagehide', saveNow);

const engine = new LiveEngine();
const stage = new Stage($('ribbon'));
const held = new Set();
const mask = () => S.custom || maskFor(S.root, S.scale);
const presets = () => [...PRESETS, ...S.mine];
const current = () => presets().find((p) => p.id === S.preset) || PRESETS[0];

let toastTimer;
function toast(msg, ms = 4200) {
  $('toast').textContent = msg;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), ms);
}

/** Manda al motor el estado más los efectos que estén apretados. */
function apply() {
  const voice = clone(S.voice), fx = clone(S.fx);
  for (const p of PADS) if (held.has(p.id)) p.on(voice, fx, { bpm: S.bpm });
  engine.update({
    voice, fx, mask: mask(), root: S.root, bpm: S.bpm,
    inputGain: S.inputGain, gateDb: S.gateDb,
    monitor: S.monitor, monitorVol: S.monitorVol, beatVol: S.beatVol,
  });
  stage.mask = mask();
  persist();
}

/* ---------------- Controles deslizantes ---------------- */
const pct = (v) => `${Math.round(v * 100)}%`;
const signed = (v, unit) => (v > 0 ? `+${v}` : `${v}`).replace('-', '−') + unit;
const SLIDERS = {
  's-tune': [
    ['voice.speed', 'Velocidad', 0, 100, 1, (v) => (v < 1 ? 'instantánea' : `${Math.round(v)} ms`), {
      to: (x) => (x === 0 ? 0 : Math.round(400 * (x / 100) ** 2 + 1)), from: (v) => (v <= 0 ? 0 : Math.round(100 * Math.sqrt((v - 1) / 400))),
    }],
    ['voice.amount', 'Cuánto corrige', 0, 1, 0.01, pct],
  ],
  's-shape': [
    ['voice.transpose', 'Tono', -12, 12, 1, (v) => (v ? signed(v, ' semitonos') : 'original')],
    ['voice.formant', 'Garganta', -8, 8, 0.5, (v) => (v === 0 ? 'la tuya' : v < 0 ? `más grande ${-v}` : `más chica ${v}`)],
    ['voice.double', 'Voz doblada', 0, 1, 0.01, pct],
  ],
  's-harm': [['voice.harmonyLevel', 'Volumen de armonías', 0, 1, 0.01, pct]],
  's-voc': [['voice.vocoder', 'Vocoder', 0, 1, 0.01, pct]],
  's-tone': [
    ['fx.bright', 'Brillo', 0, 1, 0.01, pct],
    ['fx.body', 'Graves', -1, 1, 0.01, (v) => signed(Math.round(v * 9), ' dB')],
    ['fx.comp', 'Compresor', 0, 1, 0.01, pct],
    ['fx.drive', 'Saturación', 0, 1, 0.01, pct],
    ['fx.radio', 'Teléfono', 0, 1, 0.01, pct],
  ],
  's-delay': [
    ['fx.delayMix', 'Eco', 0, 1, 0.01, pct],
    ['fx.delayFb', 'Repeticiones', 0, 0.8, 0.01, pct],
  ],
  's-rev': [
    ['fx.revMix', 'Reverb', 0, 1, 0.01, pct],
    ['fx.revSize', 'Tamaño de la sala', 0.4, 6, 0.1, (v) => `${v.toFixed(1).replace('.', ',')} s`],
  ],
  's-beat': [['beatVol', 'Volumen de la base', 0, 1, 0.01, pct]],
  's-input': [
    ['inputGain', 'Ganancia de entrada', 0.2, 6, 0.05, (v) => signed(Math.round(20 * Math.log10(v)), ' dB')],
    ['gateDb', 'Compuerta de ruido', -80, -20, 1, (v) => (v <= -80 ? 'apagada' : signed(v, ' dB'))],
  ],
  's-mon': [['monitorVol', 'Volumen de tu voz', 0, 1.5, 0.01, pct]],
  's-sync': [['sync', 'Adelantar la voz al mezclar', 0, 400, 1, (v) => `${v} ms`]],
};
const get = (path) => path.split('.').reduce((o, k) => o[k], S);
const set = (path, v) => {
  const ks = path.split('.');
  const last = ks.pop();
  ks.reduce((o, k) => o[k], S)[last] = v;
};
const painters = [];

function paintRange(input) {
  const min = +input.min, max = +input.max;
  const q = ((+input.value - min) / (max - min)) * 100;
  if (input.classList.contains('mid')) {
    const z = ((0 - min) / (max - min)) * 100;
    input.style.setProperty('--a', `${Math.min(q, z)}%`);
    input.style.setProperty('--b', `${Math.max(q, z)}%`);
  } else input.style.setProperty('--p', `${q}%`);
}

for (const [host, defs] of Object.entries(SLIDERS)) {
  for (const [path, name, min, max, step, fmt, map] of defs) {
    const input = el('input', { type: 'range', id: path.replace('.', '-'), min, max, step });
    if (min < 0 && max > 0) input.className = 'mid';
    const out = el('output');
    const paint = () => {
      const v = get(path);
      input.value = map ? map.from(v) : v;
      out.textContent = fmt(v);
      input.setAttribute('aria-valuetext', out.textContent);
      paintRange(input);
    };
    input.addEventListener('input', () => {
      const x = +input.value;
      set(path, map ? map.to(x) : x);
      out.textContent = fmt(get(path));
      input.setAttribute('aria-valuetext', out.textContent);
      paintRange(input);
      touched();
      apply();
    });
    // Doble toque: vuelve al valor del estilo
    input.addEventListener('dblclick', () => {
      const base = path.includes('.') ? path.split('.').reduce((o, k) => o[k], current()) : DEFAULTS[path];
      set(path, base);
      refresh();
    });
    painters.push(paint);
    $(host).append(el('label', { className: 'sl' }, el('span', { textContent: name }), out, input));
  }
}

/* ---------------- Botonera de opciones ---------------- */
function segmented(host, path, options) {
  const btns = options.map(([value, label]) => {
    const b = el('button', { type: 'button', textContent: label });
    b.onclick = () => { set(path, value); refresh(); };
    painters.push(() => b.setAttribute('aria-pressed', get(path) === value));
    return b;
  });
  $(host).append(...btns);
}
segmented('div', 'fx.delayDiv', Object.keys(DELAY_DIVS).map((k) => [k, k.replace('.', '·')]));
segmented('chord', 'voice.vocoderChord', [['follow', 'Lo que cantás'], ['key', 'El acorde del tema']]);

for (const [id, h] of Object.entries(HARMONIES)) {
  const b = el('button', { type: 'button', textContent: h.name });
  b.onclick = () => {
    const list = S.voice.harmonies;
    if (list.includes(id)) S.voice.harmonies = list.filter((x) => x !== id);
    else {
      S.voice.harmonies = [...list, id].slice(-MAX_HARMONIES);
      if (S.voice.harmonyLevel < 0.05) S.voice.harmonyLevel = 0.55;
    }
    refresh();
  };
  painters.push(() => b.setAttribute('aria-pressed', S.voice.harmonies.includes(id)));
  $('harm').append(b);
}

const toggle = (id, getV, setV) => {
  $(id).onchange = (e) => { setV(e.target.checked); refresh(); };
  painters.push(() => { $(id).checked = getV(); });
};
toggle('tune', () => S.voice.tune, (v) => { S.voice.tune = v; });
toggle('latch', () => S.latch, (v) => { S.latch = v; if (!v) { held.clear(); paintPads(); } });
toggle('loop', () => S.loop, (v) => { S.loop = v; engine.setLoop(v); });
toggle('auto', () => S.autoBeat, (v) => { S.autoBeat = v; });
toggle('syncauto', () => S.syncAuto, (v) => { S.syncAuto = v; });
painters.push(() => {
  $('s-sync').hidden = S.syncAuto;
  $('mon').setAttribute('aria-pressed', S.monitor);
  $('padhint').textContent = S.latch ? 'Un toque lo prende, otro lo apaga.'
    : coarse ? 'Mantené apretado mientras cantás.' : 'Mantené apretado, o usá las teclas 1 a 8.';
});

/* ---------------- Tonalidad ---------------- */
NOTES.forEach((n, i) => $('root').append(el('option', { value: i, textContent: `${n} (${NOTES_EN[i]})` })));
for (const [id, s] of Object.entries(SCALES)) $('scale').append(el('option', { value: id, textContent: s.name }));
$('scale').append(el('option', { value: 'custom', textContent: 'a medida', hidden: true }));
$('root').onchange = (e) => { S.root = +e.target.value; S.custom = null; refresh(); };
$('scale').onchange = (e) => { S.scale = e.target.value; S.custom = null; refresh(); };
painters.push(() => {
  $('root').value = S.root;
  $('scale').value = S.custom ? 'custom' : S.scale;
});

const pianoKeys = [];
{
  const white = [0, 2, 4, 5, 7, 9, 11], black = { 1: 1, 3: 2, 6: 4, 8: 5, 10: 6 };
  const key = (n) => {
    const b = el('button', { type: 'button', textContent: NOTES[n] });
    b.onclick = () => {
      const m = [...mask()];
      m[n] = m[n] ? 0 : 1;
      if (!m.some(Boolean)) return toast('Tiene que quedar al menos una nota.');
      const same = maskFor(S.root, S.scale).every((v, i) => v === m[i]);
      S.custom = same ? null : m;
      refresh();
    };
    pianoKeys[n] = b;
    painters.push(() => b.setAttribute('aria-pressed', !!mask()[n]));
    return b;
  };
  white.forEach((n) => $('piano').append(key(n)));
  for (const [n, pos] of Object.entries(black)) {
    const b = key(+n);
    b.className = 'blk';
    b.style.left = `${(pos / 7) * 100}%`;
    $('piano').append(b);
  }
}

/* ---------------- Estilos ---------------- */
function paintPresets() {
  const host = $('presets');
  host.replaceChildren(...presets().map((p) => {
    const b = el('button', { type: 'button', textContent: p.name, title: p.hint || 'Estilo guardado' });
    b.style.setProperty('--k', p.color);
    b.dataset.id = p.id;
    b.onclick = () => usePreset(p.id);
    return b;
  }));
  const add = el('button', { type: 'button', className: 'add', id: 'savep' });
  add.onclick = onSaveButton;
  host.append(add);
}
function isTouched() {
  const p = current();
  return JSON.stringify([p.voice, p.fx]) !== JSON.stringify([S.voice, S.fx]);
}
function touched() { paintPresetState(); }
function paintPresetState() {
  const p = current(), mod = isTouched();
  document.documentElement.style.setProperty('--c', p.color);
  for (const b of $('presets').querySelectorAll('[data-id]')) {
    const on = b.dataset.id === p.id;
    b.setAttribute('aria-pressed', on);
    b.textContent = presets().find((x) => x.id === b.dataset.id).name + (on && mod ? ' *' : '');
  }
  const mine = S.mine.some((x) => x.id === p.id);
  $('savep').textContent = mod || !mine ? 'Guardar estilo' : `Borrar ${p.name}`;
}
function usePreset(id) {
  const p = presets().find((x) => x.id === id);
  S.preset = id;
  S.voice = { ...clone(DEFAULTS.voice), ...clone(p.voice) };
  S.fx = { ...clone(DEFAULTS.fx), ...clone(p.fx) };
  refresh();
  $('presets').querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
}
function onSaveButton() {
  if (!isTouched() && S.mine.some((x) => x.id === S.preset)) {
    const name = current().name;
    S.mine = S.mine.filter((x) => x.id !== S.preset);
    paintPresets();
    usePreset('trap');
    return toast(`Borré el estilo ${name}.`);
  }
  $('pname').value = '';
  $('dlgsave').returnValue = '';
  $('dlgsave').showModal();
}
$('dlgsave').onclose = () => {
  const name = $('pname').value.trim();
  if ($('dlgsave').returnValue !== 'ok' || !name) return;
  const id = `mine-${Date.now()}`;
  S.mine.push({ id, name, color: current().color, voice: clone(S.voice), fx: clone(S.fx) });
  S.preset = id;
  paintPresets();
  refresh();
  toast(`Guardé ${name}. Queda al final de la fila de estilos.`);
};

/* ---------------- Botones en vivo ---------------- */
const padBtns = {};
function paintPads() {
  for (const p of PADS) {
    padBtns[p.id].classList.toggle('on', held.has(p.id));
    padBtns[p.id].setAttribute('aria-pressed', held.has(p.id));
  }
}
function pad(id, down) {
  if (S.latch) {
    if (!down) return;
    held.has(id) ? held.delete(id) : held.add(id);
  } else if (down) held.add(id);
  else if (!held.delete(id)) return;
  paintPads();
  apply();
}
for (const p of PADS) {
  const b = (padBtns[p.id] = el('button', { type: 'button', textContent: p.name }));
  b.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    try { b.setPointerCapture(e.pointerId); } catch { /* evento sintético */ }
    pad(p.id, true);
  });
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(t, () => pad(p.id, false));
  b.addEventListener('contextmenu', (e) => e.preventDefault());
  b.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); pad(p.id, true); } });
  b.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') pad(p.id, false); });
  $('pads').append(b);
}
const typing = (e) => e.target.closest?.('input:not([type=range]):not([type=checkbox]),select,dialog') || e.ctrlKey || e.metaKey || e.altKey;
addEventListener('keydown', (e) => {
  if (e.repeat || typing(e)) return;
  const n = +e.key;
  if (n >= 1 && n <= PADS.length) pad(PADS[n - 1].id, true);
  else if (e.key.toLowerCase() === 'r') $('rec').click();
  else if (e.key.toLowerCase() === 'm') $('mon').click();
  else if (e.key === ' ' && !e.target.closest('button,input')) { e.preventDefault(); if (!$('play').disabled) $('play').click(); }
});
addEventListener('keyup', (e) => {
  const n = +e.key;
  if (n >= 1 && n <= PADS.length) pad(PADS[n - 1].id, false);
});
addEventListener('blur', () => { if (!S.latch && held.size) { held.clear(); paintPads(); apply(); } });

/* ---------------- Pestañas ---------------- */
for (const [id, name] of [['live', 'En vivo'], ['voice', 'Voz'], ['fx', 'Efectos'], ['beat', 'Base'], ['takes', 'Tomas']]) {
  const b = el('button', { type: 'button', textContent: name });
  b.onclick = () => { S.tab = id; paintTabs(); persist(); };
  b.dataset.id = id;
  $('tabs').append(b);
}
function paintTabs() {
  for (const p of document.querySelectorAll('.panel')) p.classList.toggle('on', p.dataset.tab === S.tab);
  for (const b of $('tabs').children) b.setAttribute('aria-pressed', b.dataset.id === S.tab);
}

/* ---------------- Encendido ---------------- */
const MIC_ERRORS = {
  NotAllowedError: inClaude
    ? 'No tengo permiso para el micrófono. Si recién lo aceptaste, tocá Cantar otra vez. En la app de Claude del celular no funciona: abrí el link en el navegador.'
    : 'El navegador bloqueó el micrófono. Habilitalo desde el candado de la barra de direcciones y tocá Cantar otra vez.',
  NotFoundError: 'No encontré ningún micrófono. Conectá uno y probá de nuevo.',
  NotReadableError: 'Otra aplicación está usando el micrófono. Cerrala y probá de nuevo.',
  OverconstrainedError: 'El micrófono elegido ya no está. Volví al predeterminado: tocá Cantar otra vez.',
};
let starting = false;
async function start(kind) {
  if (starting) return false;
  starting = true;
  try {
    apply();
    if (kind === 'demo') await engine.startDemo();
    else {
      await engine.startMic(S.device);
      listDevices();
      setTimeout(checkLatency, 1500);
    }
    $('intro').hidden = true;
    stage.begin();
    keepAwake();
    return true;
  } catch (e) {
    if (e.name === 'OverconstrainedError') { S.device = ''; persist(); }
    toast(e.message === 'unsupported'
      ? 'Este navegador no puede procesar audio en vivo. Usá una versión actual de Chrome, Safari o Firefox.'
      : MIC_ERRORS[e.name] || `No pude encender el audio (${e.message || e.name}).`, 9000);
    return false;
  } finally { starting = false; }
}
$('go').onclick = () => start('mic');
$('demo').onclick = () => start('demo');
$('mic').onclick = () => {
  if (engine.source === 'mic') { if (engine.recording) stopRec(); engine.stopSource(); } else start('mic');
};
$('mon').onclick = () => { S.monitor = !S.monitor; refresh(); };

let lock;
async function keepAwake() {
  try { if (!lock || lock.released) lock = await navigator.wakeLock?.request('screen'); } catch { /* opcional */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !engine.live) return;
  keepAwake();
  if (engine.ctx.state !== 'running') engine.ctx.resume().catch(() => {});
});

function checkLatency() {
  const l = engine.latency();
  if (l && l.out > 90) toast(`Tu salida de audio demora ${Math.round(l.out)} ms. Si son auriculares Bluetooth, pasá a unos con cable.`, 8000);
}

async function listDevices() {
  try {
    const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default');
    $('device').replaceChildren(el('option', { value: '', textContent: 'Micrófono predeterminado' }),
      ...list.map((d, i) => el('option', { value: d.deviceId, textContent: d.label || `Entrada ${i + 1}` })));
    $('device').value = S.device;
    if ($('device').selectedIndex < 0) $('device').value = '';
  } catch { /* sin permiso para listar */ }
}
navigator.mediaDevices?.addEventListener?.('devicechange', listDevices);
$('device').onchange = (e) => {
  S.device = e.target.value;
  persist();
  if (engine.source === 'mic') start('mic');
};
$('settings').onclick = () => { listDevices(); $('dlg').showModal(); };

let hit = null, shown = '', lastLevel = 0, centsAvg = 0;
engine.addEventListener('state', () => {
  $('mic').setAttribute('aria-pressed', engine.source === 'mic');
  if (!engine.live) {
    stage.target = null;
    $('note').textContent = $('cents').textContent = shown = '';
    if (hit != null) pianoKeys[hit].classList.remove('hit');
    hit = null;
    lock?.release().catch(() => {});
    lock = null;
    $('intro').hidden = false;
    if (engine.recording) stopRec();
  }
});

engine.addEventListener('status', ({ detail: s }) => {
  if (!engine.live) return;
  stage.push(s);
  lastLevel = s.level;
  const k = s.target == null ? null : ((s.target % 12) + 12) % 12;
  if (k !== hit) {
    if (hit != null) pianoKeys[hit].classList.remove('hit');
    if (k != null) pianoKeys[k].classList.add('hit');
    hit = k;
  }
  const name = s.target == null ? '' : noteName(s.target);
  if (name && name !== shown) { $('note').textContent = shown = name; centsAvg = 0; }
  if (s.inNote != null) centsAvg += ((s.inNote - s.target) * 100 - centsAvg) * 0.12;
  $('note').style.opacity = name ? 1 : 0.35;
});

// Números que no necesitan 45 cuadros por segundo
setInterval(() => {
  const db = 20 * Math.log10(Math.max(lastLevel, 1e-5));
  const f = Math.max(0, Math.min(1, (db + 80) / 80));
  // En pantalla sólo importa la zona en la que se canta; con 80 dB la barra se ve siempre llena.
  $('level').firstElementChild.style.transform = `scaleX(${engine.live ? Math.max(0, (db + 45) / 45) : 0})`;
  $('level').classList.toggle('hot', lastLevel > 0.98);
  $('meter').firstElementChild.style.transform = `scaleX(${engine.live ? f : 0})`;
  $('meter').lastElementChild.style.left = `${((S.gateDb + 80) / 80) * 100}%`;
  if (engine.live && shown) {
    const c = Math.round(centsAvg);
    $('cents').textContent = Math.abs(c) < 6 ? 'clavada' : `${Math.abs(c)} cents ${c < 0 ? 'abajo' : 'arriba'}`;
  }
  const l = engine.latency();
  $('lat').textContent = engine.source === 'demo' ? 'Voz de muestra, desafinada a propósito'
    : engine.live && l ? `${Math.round(l.total)} ms de demora` : '';
  if ($('dlg').open) {
    $('latinfo').textContent = l && engine.live
      ? `Demora estimada: ${Math.round(l.total)} ms. El motor usa ${Math.round(engine.algoMs)}; el resto es del equipo.` : '';
  }
  if (engine.recording) $('clock').textContent = mmss((performance.now() - recT0) / 1000);
  if (engine.beat && !seeking) {
    const t = engine.beatTime;
    $('seek').value = t / engine.beat.duration;
    paintRange($('seek'));
    $('btime').textContent = mmss(t);
  }
}, 120);

/* ---------------- Base ---------------- */
let seeking = false;
async function loadBeat(file) {
  if (!file) return;
  $('beatname').textContent = file.name.replace(/\.[^.]+$/, '');
  $('beatinfo').textContent = 'Abriendo…';
  let buf;
  try { buf = await engine.decode(await file.arrayBuffer()); }
  catch {
    $('beatinfo').textContent = 'No pude abrir ese archivo. Probá con un MP3 o un WAV.';
    return;
  }
  engine.setBeat(buf);
  $('beatctl').hidden = false;
  $('play').disabled = false;
  $('bdur').textContent = mmss(buf.duration);
  paintPlay();
  $('beatinfo').textContent = 'Buscando tonalidad y tempo…';
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += d[i] / buf.numberOfChannels;
  }
  const { key, bpm } = await analyze(mono, buf.sampleRate);
  const parts = [];
  if (key) {
    S.root = key.root; S.scale = key.scale; S.custom = null;
    parts.push(`${NOTES[key.root]} ${SCALES[key.scale].name}`);
  }
  if (bpm) { S.bpm = bpm; parts.push(`${String(bpm).replace('.', ',')} BPM`); }
  refresh();
  let msg = parts.length ? `Detecté ${parts.join(' y ')}.` : 'No pude detectar la tonalidad; elegila arriba.';
  if (key && !key.sure) msg += ` También puede ser ${NOTES[key.alt.root]} ${SCALES[key.alt.scale].name}: probá cuál suena mejor.`;
  $('beatinfo').textContent = msg;
}
function analyze(mono, sr) {
  return new Promise((res) => {
    const fallback = () => import('./analysis.js').then((m) => res(m.analyzeBeat(mono, sr)));
    try {
      const w = new Worker(new URL('./analysis-worker.js', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => { w.terminate(); res(data); };
      w.onerror = () => { w.terminate(); fallback(); };
      w.postMessage({ mono, sr });
    } catch { fallback(); }
  });
}
$('file').onchange = (e) => { loadBeat(e.target.files[0]); e.target.value = ''; };
addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', () => $('drop').classList.remove('over'));
addEventListener('drop', (e) => { e.preventDefault(); $('drop').classList.remove('over'); loadBeat(e.dataTransfer.files[0]); });

function paintPlay() {
  $('play').setAttribute('aria-pressed', engine.beatPlaying);
  $('play').querySelector('use').setAttribute('href', engine.beatPlaying ? '#i-pause' : '#i-play');
}
$('play').onclick = async () => {
  if (engine.beatPlaying) engine.pauseBeat();
  else { apply(); await engine.playBeat(undefined, S.loop); }
  paintPlay();
};
engine.addEventListener('beatend', paintPlay);
$('seek').oninput = (e) => {
  seeking = true;
  paintRange(e.target);
  $('btime').textContent = mmss(e.target.value * engine.beat.duration);
};
$('seek').onchange = async (e) => { await engine.seekBeat(e.target.value * engine.beat.duration); seeking = false; };

const setBpm = (v) => { S.bpm = Math.max(40, Math.min(240, Math.round(v * 2) / 2)); refresh(); };
painters.push(() => { if (document.activeElement !== $('bpm')) $('bpm').value = S.bpm; });
$('bpm').onchange = (e) => { if (+e.target.value) setBpm(+e.target.value); e.target.value = S.bpm; };
$('half').onclick = () => setBpm(S.bpm / 2);
$('dbl').onclick = () => setBpm(S.bpm * 2);
let taps = [];
$('tap').onclick = () => {
  const t = performance.now();
  if (taps.length && t - taps.at(-1) > 2000) taps = [];
  taps = [...taps, t].slice(-8);
  if (taps.length > 2) setBpm(60000 / ((t - taps[0]) / (taps.length - 1)));
};

/* ---------------- Grabación ---------------- */
let builder = null, recT0 = 0, takes = [];
async function startRec() {
  if (!engine.live && !(await start('mic'))) return;
  if (S.autoBeat && engine.beat && !engine.beatPlaying) { await engine.playBeat(0, S.loop); paintPlay(); }
  $('player').pause();
  builder = new TakeBuilder();
  recT0 = performance.now();
  engine.startRec();
  $('rec').setAttribute('aria-pressed', true);
  $('rec').setAttribute('aria-label', 'Terminar la grabación');
  $('clock').classList.add('on');
}
function stopRec() {
  if (!engine.recording) return;
  engine.stopRec();
  if (engine.beatPlaying) { engine.pauseBeat(); paintPlay(); }
  $('rec').setAttribute('aria-pressed', false);
  $('rec').setAttribute('aria-label', 'Grabar');
  $('clock').classList.remove('on');
}
$('rec').onclick = () => (engine.recording ? stopRec() : startRec());

engine.addEventListener('chunk', async ({ detail }) => {
  if (!builder) return;
  if (!detail.done) return builder.push(detail);
  const b = builder;
  builder = null;
  const sampleRate = engine.ctx.sampleRate;
  if (b.frames < sampleRate * 0.3) return;
  const { voice, beat, frames } = b.finish();
  const n = Math.max(0, ...takes.map((t) => +(t.name.match(/^Toma (\d+)$/)?.[1] || 0))) + 1;
  const take = {
    id: Date.now(), name: `Toma ${n}`, dur: frames / sampleRate, sampleRate, voice, beat,
    syncMs: S.syncAuto ? Math.round(engine.latency().total) : S.sync, style: current().name,
  };
  takes.unshift(take);
  paintTakes();
  try {
    await saveTake(take);
    toast(`${take.name} guardada. Escuchala en Tomas.`);
  } catch {
    toast(`${take.name} quedó sólo en memoria: no hay espacio para guardarla. Descargala antes de cerrar.`, 9000);
  }
});

/* ---------------- Tomas ---------------- */
const player = $('player');
let playing = null;
const fileName = (t, tail, ext) => `${t.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'toma'}${tail}.${ext}`;

async function deliver(name, blob) {
  if (inClaude) {
    const d = await window.claude.use('downloads');
    if (!d) return toast('Desde acá no puedo descargar. Abrí la app en el navegador.');
    try { await d.save({ filename: name, data: blob }); }
    catch (e) { if (e.code !== 'declined') toast('No se pudo descargar el archivo.'); }
    return;
  }
  const file = new File([blob], name, { type: blob.type });
  if (coarse && navigator.canShare?.({ files: [file] })) {
    try { return void (await navigator.share({ files: [file] })); }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function stopPlayer() {
  player.pause();
  if (player.src) URL.revokeObjectURL(player.src);
  player.removeAttribute('src');
  playing = null;
}
function paintTakes() {
  $('notakes').hidden = takes.length > 0;
  $('takes').replaceChildren(...takes.map((t) => {
    const li = el('li', { className: 'take' });
    const pp = el('button', { type: 'button', className: 'pp', ariaLabel: `Escuchar ${t.name}` });
    const icon = () => {
      const on = playing === t.id && !player.paused;
      pp.innerHTML = `<svg><use href="#i-${on ? 'pause' : 'play'}"/></svg>`;
    };
    icon();
    li.icon = icon;
    const load = (at = 0) => {
      stopPlayer();
      player.src = URL.createObjectURL(encodeWav(mixTake(t), t.sampleRate));
      player.currentTime = at;
      playing = t.id;
    };
    pp.onclick = () => {
      if (playing !== t.id) load();
      if (player.paused) player.play().catch(() => toast('El navegador no dejó reproducir la toma.')); else player.pause();
    };
    const name = el('input', { className: 'name', value: t.name, maxLength: 40, ariaLabel: 'Nombre de la toma' });
    name.onchange = () => { t.name = name.value.trim() || t.name; name.value = t.name; saveTake(t).catch(() => {}); };
    const pos = el('input', { type: 'range', min: 0, max: 1, step: 0.001, value: 0, ariaLabel: 'Posición' });
    pos.oninput = () => {
      const at = pos.value * t.dur;
      if (playing !== t.id) load(at); else player.currentTime = at;
      paintRange(pos);
    };
    li.pos = pos;
    li.take = t;
    li.append(el('header', {}, pp, name, el('time', { textContent: mmss(t.dur) })), pos);

    if (t.beat) {
      const out = el('output', { textContent: `${t.syncMs} ms` });
      const sync = el('input', { type: 'range', min: 0, max: 400, step: 1, value: t.syncMs });
      sync.oninput = () => { t.syncMs = +sync.value; out.textContent = `${t.syncMs} ms`; paintRange(sync); };
      sync.onchange = () => {
        saveTake(t).catch(() => {});
        if (playing === t.id) { const at = player.currentTime, run = !player.paused; load(at); if (run) player.play().catch(() => {}); }
      };
      li.append(el('label', { className: 'sl' }, el('span', { textContent: 'Adelantar la voz' }), out, sync));
      paintRange(sync);
    }

    const acts = el('div', { className: 'acts' });
    const action = (label, job) => {
      const b = el('button', { type: 'button', textContent: label });
      b.onclick = async () => {
        b.disabled = true;
        try { await job((p) => { b.textContent = `${Math.round(p * 100)}%`; }); }
        catch { toast('No pude exportar la toma.'); }
        b.textContent = label;
        b.disabled = false;
      };
      acts.append(b);
    };
    action('MP3', async (prog) => deliver(fileName(t, '', 'mp3'), await encodeMp3(mixTake(t), t.sampleRate, prog)));
    // Dentro de Claude sólo se permiten ciertos formatos, y WAV no es uno.
    if (!inClaude) action('WAV', () => deliver(fileName(t, '', 'wav'), encodeWav(mixTake(t), t.sampleRate)));
    if (t.beat) action('Sólo voz', async (prog) => deliver(fileName(t, ' (voz)', 'mp3'), await encodeMp3(mixTake(t, { voiceOnly: true }), t.sampleRate, prog)));
    const del = el('button', { type: 'button', className: 'del', textContent: 'Borrar' });
    del.onclick = async () => {
      if (!del.classList.contains('sure')) {
        del.classList.add('sure');
        del.textContent = '¿Borrar?';
        setTimeout(() => { del.classList.remove('sure'); del.textContent = 'Borrar'; }, 3000);
        return;
      }
      if (playing === t.id) stopPlayer();
      takes = takes.filter((x) => x !== t);
      paintTakes();
      await deleteTake(t.id).catch(() => {});
    };
    acts.append(del);
    li.append(acts);
    paintRange(pos);
    return li;
  }));
}
const eachTake = (fn) => { for (const li of $('takes').children) fn(li); };
for (const ev of ['play', 'pause', 'ended', 'emptied']) player.addEventListener(ev, () => eachTake((li) => li.icon()));
player.addEventListener('timeupdate', () => eachTake((li) => {
  if (li.take.id !== playing) return;
  li.pos.value = player.currentTime / li.take.dur;
  paintRange(li.pos);
}));

/* ---------------- Arranque ---------------- */
function refresh() {
  for (const p of painters) p();
  paintPresetState();
  apply();
}
paintPresets();
paintTabs();
paintPads();
refresh();
engine.setLoop(S.loop);
paintTakes();
loadTakes().then((t) => { takes = t; paintTakes(); }).catch(() => {});
$('presets').querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' });

if ('serviceWorker' in navigator && !inClaude && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
