import { LiveEngine } from './engine.js';
import { Stage } from './stage.js';
import { PADS, PRESETS } from './presets.js';
import { DELAY_DIVS, HARMONIES, MAX_HARMONIES, NOTES, NOTES_EN, SCALES, maskFor, noteName } from './theory.js';
import {
  Backup, MAX_LAYERS, TakeBuilder, clearBackup, deleteLayer, deleteTake, encodeMp3, encodeWav, kvGet, kvSet, loadTakes, mixTake, recoverTake,
  saveLayer, saveTake,
} from './takes.js';
import { BEATS } from './beats.js';
import { initCast } from './cast.js';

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
  inputGain: 1, autoGain: true, gateDb: -52, monitor: true, monitorVol: 0.9, device: '',
  beatVol: 0.7, bpm: 90, loop: false, autoBeat: true, beatKind: '', countIn: true,
  syncAuto: true, sync: 60, latch: false, tab: 'live', lyrics: '',
};
const S = clone(DEFAULTS);
try {
  const old = JSON.parse(localStorage.getItem(KEY));
  if (old) {
    Object.assign(S, old);
    S.voice = { ...DEFAULTS.voice, ...old.voice };
    S.fx = { ...DEFAULTS.fx, ...old.fx };
    if (!SCALES[S.scale]) S.scale = 'minor';
    if (!BEATS[S.beatKind]) S.beatKind = '';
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

/** Aviso breve. `action` = { label, run }; `after` corre si se fue sin usar la acción. */
let toastTimer, toastAfter;
function toast(msg, ms = 4200, action, after) {
  const box = $('toast'), btn = box.lastElementChild;
  clearTimeout(toastTimer);
  const pending = toastAfter;
  toastAfter = after;
  pending?.();
  box.firstElementChild.textContent = msg;
  btn.hidden = !action;
  btn.textContent = action?.label || '';
  const close = () => { clearTimeout(toastTimer); box.classList.remove('on'); };
  btn.onclick = () => { toastAfter = null; close(); action.run(); };
  box.classList.add('on');
  toastTimer = setTimeout(() => { close(); const f = toastAfter; toastAfter = null; f?.(); }, ms);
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
  's-beat': [['beatVol', 'Volumen del beat', 0, 1, 0.01, pct]],
  's-input': [
    ['inputGain', 'Ganancia de entrada', 0.2, 12, 0.05, (v) => signed(Math.round(20 * Math.log10(v)), ' dB')],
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
      if (path === 'inputGain') $('autogain').checked = S.autoGain = false;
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
toggle('loop', () => S.loop, (v) => { S.loop = v; });
toggle('auto', () => S.autoBeat, (v) => { S.autoBeat = v; });
toggle('countin', () => S.countIn, (v) => { S.countIn = v; });
toggle('autogain', () => S.autoGain, (v) => { S.autoGain = v; });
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
  if (isTouched()) {
    const { preset, voice, fx } = S, name = current().name;
    toast(id === preset ? `${name} volvió a como venía.` : `Cambiaste a ${p.name}. Tus retoques de ${name} no estaban guardados.`, 7000,
      { label: 'Recuperarlos', run: () => { Object.assign(S, { preset, voice, fx }); refresh(); } });
  }
  S.preset = id;
  S.voice = { ...clone(DEFAULTS.voice), ...clone(p.voice) };
  S.fx = { ...clone(DEFAULTS.fx), ...clone(p.fx) };
  refresh();
  $('presets').querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
}
function onSaveButton() {
  if (!isTouched() && S.mine.some((x) => x.id === S.preset)) {
    const gone = current(), i = S.mine.indexOf(gone);
    S.mine = S.mine.filter((x) => x !== gone);
    paintPresets();
    usePreset('trap');
    return toast(`Borré el estilo ${gone.name}.`, 7000, { label: 'Deshacer', run: () => { S.mine.splice(i, 0, gone); paintPresets(); usePreset(gone.id); } });
  }
  // Si el estilo es tuyo, propone el mismo nombre: guardar encima lo actualiza.
  $('pname').value = S.mine.some((x) => x.id === S.preset) ? current().name : '';
  $('dlgsave').showModal();
  $('pname').select();
}
$('dlgsave').querySelector('form').onsubmit = (e) => {
  const name = $('pname').value.trim();
  if (e.submitter?.value !== 'ok' || !name) return;
  const color = current().color;
  let mine = S.mine.find((x) => x.name.toLowerCase() === name.toLowerCase());
  const isNew = !mine;
  if (isNew) S.mine.push(mine = { id: `mine-${Date.now()}`, name });
  Object.assign(mine, { color, voice: clone(S.voice), fx: clone(S.fx) });
  S.preset = mine.id;
  paintPresets();
  refresh();
  toast(isNew ? `Guardé ${name}. Queda al final de la fila de estilos.` : `Actualicé ${name}.`);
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
const typing = (e) => e.target.closest?.('input:not([type=range]):not([type=checkbox]),textarea,select,dialog') || e.ctrlKey || e.metaKey || e.altKey;
addEventListener('keydown', (e) => {
  if (e.repeat || typing(e)) return;
  const n = +e.key;
  if (n >= 1 && n <= PADS.length) pad(PADS[n - 1].id, true);
  else if (e.key.toLowerCase() === 'r') $('rec').click();
  else if (e.key.toLowerCase() === 'm') $('mon').click();
  else if (e.key === ' ' && !e.target.closest('button,input')) { e.preventDefault(); $('play').click(); }
});
addEventListener('keyup', (e) => {
  const n = +e.key;
  if (n >= 1 && n <= PADS.length) pad(PADS[n - 1].id, false);
});
addEventListener('blur', () => { if (!S.latch && held.size) { held.clear(); paintPads(); apply(); } });

/* ---------------- Pestañas ---------------- */
for (const [id, name] of [['live', 'En vivo'], ['voice', 'Voz'], ['fx', 'Efectos'], ['beat', 'Beat'], ['lyrics', 'Letra'], ['takes', 'Tomas']]) {
  const b = el('button', { type: 'button', textContent: name });
  b.onclick = () => { S.tab = id; paintTabs(); persist(); };
  b.dataset.id = id;
  $('tabs').append(b);
}
function paintTabs() {
  for (const p of document.querySelectorAll('.panel')) p.classList.toggle('on', p.dataset.tab === S.tab);
  for (const b of $('tabs').children) b.setAttribute('aria-pressed', b.dataset.id === S.tab);
}

$('lyrics').value = S.lyrics;
$('lyrics').oninput = (e) => { S.lyrics = e.target.value; persist(); };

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
/* Al pasar a otra app (por ejemplo WhatsApp, para mandar el link) el celular corta el micrófono y
 * pausa el audio. En Safari el micrófono puede volver mudo sin avisar, así que se abre de nuevo. */
let singing = false;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') { singing = engine.source === 'mic'; return; }
  if (singing) wake(); else if (engine.live) { keepAwake(); engine.ctx.resume().catch(() => {}); }
});
async function wake() {
  const { ctx } = engine, track = engine.stream?.getAudioTracks()[0];
  const cut = ctx.state !== 'running' || engine.source !== 'mic' || !track || track.muted || track.readyState === 'ended' || !!navigator.audioSession;
  keepAwake();
  if (!cut) return;
  // Sin un toque, `resume` puede quedar esperando para siempre.
  await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 1200))]);
  if (ctx.state === 'running' && await start('mic')) return;
  toast('El celular pausó el micrófono.', 60000, { label: 'Seguir', run: wake });
}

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
    engine.cancelCount?.();
    if (engine.recording) stopRec();
  }
});

engine.addEventListener('status', ({ detail: s }) => {
  if (!engine.live) return;
  stage.push(s);
  lastLevel = s.level;
  guardHowl(s);
  autoLevel(s);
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

/** Si el parlante vuelve a entrar por el micrófono, el nivel queda clavado en el tope en una sola nota. */
let howlT = 0, howlNote = null;
function guardHowl({ level, inNote }) {
  const t = performance.now();
  if (engine.source !== 'mic' || !S.monitor || level < 0.95 * Math.min(1, S.inputGain) || (inNote != null && howlNote != null && Math.abs(inNote - howlNote) > 0.6)) {
    howlT = t;
    howlNote = inNote;
    return;
  }
  if (howlNote == null) howlNote = inNote;
  if (t - howlT < 1300) return;
  S.monitor = false;
  refresh();
  toast('Se estaba acoplando, así que apagué Oírme. Ponete auriculares y volvé a prenderlo.', 12000,
    { label: 'Prender', run: () => { S.monitor = true; refresh(); } });
}

/** El micrófono entra crudo y en muchos celulares llega bajísimo: sube la ganancia hasta que cantar llegue a un nivel sano. */
let gainT = 0, clipT = 0, peak = 0, sung = 0, floor = 1;
function autoLevel({ level, inNote }) {
  if (!S.autoGain || engine.source !== 'mic') return;
  const t = performance.now();
  if (level > 0.97 && t - clipT > 2000) {
    clipT = t;
    S.inputGain = Math.max(0.3, S.inputGain * 0.8);
    return refresh();
  }
  // Si la voz llega tan baja que no abre la compuerta no hay nota: alcanza con que se despegue bien del ruido de fondo.
  floor = Math.max(1e-4, Math.min(floor * 1.005, level));
  if (inNote != null || level > floor * 8) { peak = Math.max(peak, level); sung++; }
  if (t - gainT < 600) return;
  if (sung > 12 && peak < 0.3 && S.inputGain < 12) {
    S.inputGain = Math.min(12, S.inputGain * Math.min(1.4, 0.4 / peak));
    refresh();
  }
  gainT = t;
  peak = sung = 0;
}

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
  if (engine.recording) $('clock').textContent = mmss(Math.max(0, performance.now() - recT0) / 1000);
  if (engine.beat && !seeking) {
    const t = engine.beatTime;
    $('seek').value = t / engine.beat.duration;
    paintRange($('seek'));
    $('btime').textContent = mmss(t);
  }
}, 120);

/* ---------------- Base ---------------- */
let seeking = false;
let beatJob = 0;   // descarta resultados viejos si se elige otra base mientras tanto
let beatSig = '';  // con qué tonalidad y tempo está hecha la base incluido
let fileBeat = null; // { name, info } de la base propia
let renderTimer;

/** Corre un trabajo de worker.js en otro hilo; si no se puede, en este. */
function work(job, arg) {
  return new Promise((res, rej) => {
    const here = () => import('./worker.js').then((m) => res(m.JOBS[job](arg))).catch(rej);
    try {
      const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => { w.terminate(); res(data); };
      w.onerror = () => { w.terminate(); here(); };
      w.postMessage({ job, arg });
    } catch { here(); }
  });
}

function paintBeat() {
  const mine = !S.beatKind && fileBeat;
  $('beatname').textContent = mine ? fileBeat.name : 'Cargar un beat tuyo';
  $('beatinfo').textContent = mine ? fileBeat.info : 'MP3, WAV o M4A. Detecto la tonalidad y el tempo.';
  $('beatctl').hidden = !engine.beat;
  $('beatfile').hidden = !mine;
  if (engine.beat) $('bdur').textContent = mmss(engine.beat.duration);
  $('livebeat').textContent = S.beatKind ? `Beat: ${BEATS[S.beatKind].name}` : mine ? `Beat: ${fileBeat.name}` : 'Meter un beat';
  paintPlay();
}

const beatWant = () => (S.beatKind ? [S.beatKind, S.root, S.scale, S.bpm].join() : '');
async function renderBuiltin() {
  const job = ++beatJob;
  beatSig = beatWant();
  const out = await work('render', { kind: S.beatKind, root: S.root, scale: S.scale, bpm: S.bpm, sr: engine.ctx?.sampleRate || 48000 });
  if (job !== beatJob) return false;
  await engine.setBeat(engine.toBuffer(out), true);
  paintBeat();
  return true;
}
/** La base incluida tarda un momento en armarse: quien la necesite, que la espere. */
let rendering = null;
function render() {
  const p = (rendering = renderBuiltin().catch(() => false).finally(() => { if (rendering === p) { rendering = null; paintPlay(); } }));
  paintPlay();
  return p;
}
async function pickBuiltin(kind) {
  if (S.beatKind === kind) { // otro toque la saca, y vuelve la tuya si había
    S.beatKind = '';
    beatSig = '';
    refresh();
    return restoreFile();
  }
  const ready = engine.ensure().catch(() => {}); // dentro del toque, para que el navegador deje sonar
  const had = !S.beatKind && fileBeat?.name;
  engine.setBeat(null);
  S.beatKind = kind;
  S.bpm = BEATS[kind].bpm;
  beatSig = beatWant();
  refresh();
  if (!(await render())) return;
  await ready;
  await engine.playBeat(0);
  paintPlay();
  if (had) toast(`${had} sigue guardado.`, 6000, { label: 'Volver a usarlo', run: () => pickBuiltin(S.beatKind) });
}
for (const [id, b] of Object.entries(BEATS)) {
  const c = el('button', { type: 'button', textContent: b.name });
  c.onclick = () => pickBuiltin(id);
  painters.push(() => c.setAttribute('aria-pressed', S.beatKind === id));
  $('beats').append(c);
}
painters.push(() => {
  engine.setLoop(S.loop || !!S.beatKind);
  if (beatWant() === beatSig || !S.beatKind) return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => { if (S.beatKind && beatWant() !== beatSig) render(); }, engine.beat ? 200 : 0);
});

async function loadBeat(file) {
  if (!file) return;
  const job = ++beatJob;
  S.beatKind = beatSig = '';
  refresh();
  engine.setBeat(null);
  fileBeat = { name: file.name.replace(/\.[^.]+$/, ''), info: 'Abriendo…' };
  paintBeat();
  let buf, bytes;
  try {
    bytes = await file.arrayBuffer();
    buf = await engine.decode(bytes.slice(0));
  } catch {
    if (job !== beatJob) return;
    fileBeat = null;
    paintBeat();
    $('beatinfo').textContent = 'No pude abrir ese archivo. Probá con un MP3 o un WAV.';
    return;
  }
  if (job !== beatJob) return;
  engine.setBeat(buf);
  fileBeat.info = 'Buscando tonalidad y tempo…';
  paintBeat();
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += d[i] / buf.numberOfChannels;
  }
  const { key, bpm } = await work('analyze', { mono, sr: buf.sampleRate }).catch(() => ({}));
  if (job !== beatJob) return;
  const parts = [];
  if (key) {
    S.root = key.root; S.scale = key.scale; S.custom = null;
    parts.push(`${NOTES[key.root]} ${SCALES[key.scale].name}`);
  }
  if (bpm) { S.bpm = bpm; parts.push(`${String(bpm).replace('.', ',')} BPM`); }
  refresh();
  let msg = parts.length ? `Detecté ${parts.join(' y ')}.` : 'No pude detectar la tonalidad; elegila arriba.';
  if (key && !key.sure) msg += ` También puede ser ${NOTES[key.alt.root]} ${SCALES[key.alt.scale].name}: probá cuál suena mejor.`;
  fileBeat.info = msg;
  paintBeat();
  kvSet('beat', { ...fileBeat, bytes }).catch(() => {}); // si no entra, sólo se pierde al recargar
}
/** Vuelve a abrir la base propia que quedó guardada en el dispositivo. */
async function restoreFile() {
  const job = ++beatJob;
  engine.setBeat(null);
  paintBeat();
  try {
    const old = await kvGet('beat');
    if (!old || job !== beatJob) return;
    const buf = await engine.decode(old.bytes);
    if (job !== beatJob) return;
    fileBeat = { name: old.name, info: old.info };
    engine.setBeat(buf);
    paintBeat();
  } catch { /* se carga de nuevo a mano */ }
}
$('nobeat').onclick = () => {
  beatJob++;
  fileBeat = null;
  engine.setBeat(null);
  paintBeat();
  kvSet('beat').catch(() => {});
};
$('file').onchange = (e) => { loadBeat(e.target.files[0]); e.target.value = ''; };
addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', () => $('drop').classList.remove('over'));
addEventListener('drop', (e) => { e.preventDefault(); $('drop').classList.remove('over'); loadBeat(e.dataTransfer.files[0]); });

function paintPlay() {
  $('play').setAttribute('aria-pressed', engine.beatPlaying);
  $('play').querySelector('span').textContent = rendering && !engine.beat ? 'Armando' : 'Beat';
  $('play').querySelector('use').setAttribute('href', engine.beatPlaying ? '#i-pause' : '#i-play');
}
function openBeat() {
  S.tab = 'beat';
  paintTabs();
  $('beats').firstElementChild.focus();
}
$('livebeat').onclick = openBeat;
$('play').onclick = async () => {
  if (rendering) await rendering;
  if (engine.recording && layerOf) return; // sumando un canal ya suena la toma
  if (!engine.beat) {
    openBeat();
    return toast('Elegí un beat incluido o cargá el tuyo.');
  }
  if (engine.beatPlaying) engine.pauseBeat();
  else { player.pause(); apply(); await engine.playBeat(); }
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
let builder = null, backup = null, recMeta = null, recT0 = 0, counting = false, unlock = null, takes = [];
function paintRec() {
  const on = engine.recording || counting;
  $('rec').setAttribute('aria-pressed', on);
  $('rec').setAttribute('aria-label', counting ? 'Cancelar la cuenta' : on ? 'Terminar la grabación' : 'Grabar');
  $('clock').classList.toggle('on', engine.recording);
}
let layerOf = null, preparing = false; // la toma a la que se le está sumando un canal
async function startRec(over = null) {
  if (engine.recording || counting || preparing) return;
  preparing = true;
  try {
    stopPlayer();
    if (!engine.live && !(await start('mic'))) return;
    await record(over);
  } catch {
    counting = false;
    layerOf = null;
    paintRec();
    toast('No pude empezar a grabar. Probá otra vez.');
  } finally { preparing = false; }
}
async function record(over) {
  let back = null;
  if (over) {
    if (engine.beatPlaying) { engine.pauseBeat(); paintPlay(); }
    const pcm = await mixTake(over), L = new Float32Array(pcm.length / 2), R = new Float32Array(L.length);
    for (let i = 0; i < L.length; i++) { L[i] = pcm[i * 2] / 32768; R[i] = pcm[i * 2 + 1] / 32768; }
    back = engine.toBuffer({ L, R, sr: over.sampleRate });
  } else if (rendering && S.autoBeat) await rendering;
  const lead = back || (S.autoBeat && engine.beat && !engine.beatPlaying);
  let at = 0;
  if (lead && S.countIn) {
    counting = true;
    paintRec();
    at = await engine.countIn(over?.bpm || S.bpm, (k) => { $('count').textContent = k; });
    $('count').textContent = '';
    counting = false;
    if (at == null || !engine.live) return paintRec();
  }
  layerOf = over;
  if (back) {
    at ||= engine.ctx.currentTime + 0.1;
    // Al terminar la toma deja un momento más, por lo que tarda en llegar la voz.
    engine.playBack(back, at, () => setTimeout(() => { if (layerOf === over) stopRec(); }, 500));
  } else if (lead) { engine.playBeat(0, at); paintPlay(); }
  const n = Math.max(0, ...takes.map((t) => +(t.name.match(/^Toma (\d+)/)?.[1] || 0))) + 1;
  recMeta = {
    id: Date.now(), name: `Toma ${n}`, sampleRate: engine.ctx.sampleRate, style: current().name, bpm: S.bpm,
    ...(over && { layerOf: over.id }),
    syncMs: S.syncAuto ? Math.round(engine.latency().total) : S.sync,
  };
  builder = new TakeBuilder();
  backup = new Backup(recMeta);
  // Mientras dure, otra pestaña no puede tomar esta copia por una grabación abandonada.
  try { navigator.locks?.request('falsete-rec', () => new Promise((r) => { unlock = r; })).catch(() => {}); } catch { /* opcional */ }
  recT0 = performance.now() + (at ? (at - engine.ctx.currentTime) * 1000 : 0);
  engine.startRec(at);
  paintRec();
}
function stopRec() {
  if (!engine.recording) return;
  engine.stopRec();
  engine.stopBack();
  if (engine.beatPlaying) { engine.pauseBeat(); paintPlay(); }
  paintRec();
}
$('rec').onclick = () => (counting ? engine.cancelCount?.() : engine.recording ? stopRec() : startRec(null));

/** Con la toma ya en disco no hace falta tenerla también en memoria. */
const light = ({ voice, beat, ...meta }) => meta;
engine.addEventListener('chunk', async ({ detail }) => {
  if (!builder) return;
  if (!detail.done) { builder.push(detail); backup.push(detail); return; }
  const b = builder, bk = backup;
  const over = layerOf;
  builder = backup = layerOf = null;
  if (b.frames < recMeta.sampleRate * 0.3) { await bk.clear(); return unlock?.(); }
  const { voice, beat, frames } = b.finish();
  if (over) {
    try {
      const l = await addLayer(over, recMeta, voice);
      await bk.clear();
      toast(`${l.name} sumado a ${over.name}.`, 6000, { label: 'Escuchar', run: () => { S.tab = 'takes'; paintTabs(); [...$('takes').children].find((li) => li.take === over)?.querySelector('.pp').click(); } });
    } catch { toast('No hay espacio para guardar ese canal. Borrá alguna toma y probá otra vez.', 9000); }
    return unlock?.();
  }
  const take = { ...recMeta, dur: frames / recMeta.sampleRate, voice, beat, hasBeat: !!beat };
  takes.unshift(take);
  paintTakes();
  try {
    await saveTake(take);
    const i = takes.indexOf(take);
    if (i >= 0) { takes[i] = light(take); paintTakes(); }
    await bk.clear();
    toast(`${take.name} guardada.`, 5000, S.tab === 'takes' || innerWidth >= 900 ? null
      : { label: 'Escuchar', run: () => { S.tab = 'takes'; paintTabs(); $('takes').querySelector('.pp')?.click(); } });
  } catch {
    toast(`${take.name} quedó sólo en memoria: no hay espacio para guardarla. Descargala antes de cerrar.`, 9000);
  }
  unlock?.();
});

/** Suma una voz ya grabada como canal extra de una toma. */
async function addLayer(t, meta, voice) {
  const used = (t.layers || []).map((l) => l.name);
  let n = 1;
  while (used.includes(`Canal ${n}`)) n++;
  const l = { id: meta.id, name: `Canal ${n}`, style: meta.style, sampleRate: meta.sampleRate, syncMs: meta.syncMs, vol: 1 };
  await saveLayer({ ...t, layers: [...(t.layers || []), l] }, l, voice);
  t.layers = [...(t.layers || []), l];
  openMix.add(t.id);
  paintTakes();
  return l;
}

/** Si la página se cerró grabando, rescata lo que se llegó a grabar. */
async function rescue() {
  const t = await recoverTake();
  const over = t?.layerOf && takes.find((x) => x.id === t.layerOf);
  if (over && t.dur > 1 && (over.layers || []).length < MAX_LAYERS) {
    await addLayer(over, t, t.voice);
    toast(`Recuperé un canal de ${over.name} que se había cortado.`, 9000);
  } else if (t && t.dur > 1) {
    t.name += ' (recuperada)';
    await saveTake(t);
    takes.unshift(light(t));
    paintTakes();
    toast(`Recuperé ${mmss(t.dur)} de una grabación que se había cortado. Está en Tomas.`, 9000);
  }
  await clearBackup();
}

/* ---------------- Tomas ---------------- */
const player = $('player');
let playing = null;
/** Un instante de silencio: reproducirlo dentro del toque le da permiso al reproductor para lo que venga después. */
const HUSH = URL.createObjectURL(encodeWav(new Int16Array(882), 44100));
const openMix = new Set();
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
    catch (e) {
      if (e.name === 'AbortError') return;
      // Exportar tardó y el navegador ya no cuenta el toque: hace falta otro.
      if (e.name === 'NotAllowedError') return toast(`${name} está listo.`, 20000, { label: 'Compartir', run: () => navigator.share({ files: [file] }).catch(() => {}) });
    }
  }
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function stopPlayer() {
  player.pause();
  if (player.src && player.src !== HUSH) URL.revokeObjectURL(player.src);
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
    const load = async (at = 0) => {
      stopPlayer();
      playing = t.id;
      player.src = HUSH;
      player.play().catch(() => {});
      pp.ariaBusy = 'true';
      const pcm = await mixTake(t).finally(() => { pp.ariaBusy = 'false'; });
      if (playing !== t.id) return false; // eligieron otra mientras cargaba
      player.src = URL.createObjectURL(encodeWav(pcm, t.sampleRate));
      player.currentTime = at;
      return true;
    };
    const play = () => {
      // Con el micrófono abierto el celular reproduce a volumen de llamada: lo suelta para escuchar. Grabar lo vuelve a prender.
      if (coarse && engine.source === 'mic') engine.stopSource();
      engine.session('playback');
      if (engine.beatPlaying && !engine.recording) { engine.pauseBeat(); paintPlay(); }
      return player.play().catch((e) => { if (e.name === 'NotAllowedError') toast('Ya está cargada: tocá otra vez para escucharla.'); });
    };
    const fail = () => { playing = null; toast('No pude leer el audio de esta toma.'); };
    pp.onclick = async () => {
      if (engine.recording) return toast('Terminá la grabación para escuchar una toma.');
      if (pp.ariaBusy === 'true' || counting || preparing) return;
      if (playing === t.id && player.src) return player.paused ? play() : player.pause();
      try { if (await load()) await play(); } catch { fail(); }
    };
    const name = el('input', { className: 'name', value: t.name, maxLength: 40, ariaLabel: 'Nombre de la toma' });
    name.onchange = () => { t.name = name.value.trim() || t.name; name.value = t.name; pp.ariaLabel = `Escuchar ${t.name}`; saveTake(t).catch(() => {}); };
    const pos = el('input', { type: 'range', min: 0, max: 1, step: 0.001, value: 0, ariaLabel: 'Posición' });
    pos.oninput = () => {
      if (playing === t.id && player.src) player.currentTime = pos.value * t.dur;
      paintRange(pos);
    };
    pos.onchange = () => { if (playing !== t.id) load(pos.value * t.dur).catch(fail); };
    li.pos = pos;
    li.take = t;
    li.append(el('header', {}, pp, name, el('time', { textContent: mmss(t.dur) })), pos);

    const layers = t.layers || [];
    const box = el('div');
    const remix = async () => {
      saveTake(t).catch(() => {});
      if (playing !== t.id || !player.src) return;
      const at = player.currentTime, run = !player.paused;
      try { if (await load(at) && run) await play(); } catch { fail(); }
    };
    const knob = (label, v0, max, unit, put, ...extra) => {
      const out = el('output', { textContent: v0 + unit });
      const input = el('input', { type: 'range', min: 0, max, step: 1, value: v0 });
      input.oninput = () => { put(+input.value); out.textContent = input.value + unit; paintRange(input); };
      input.onchange = remix;
      paintRange(input);
      box.append(el('div', { className: 'chan' }, el('label', { className: 'sl' }, el('span', { textContent: label }), out, input), ...extra));
    };
    const vol = (label, o, key, ...extra) => knob(label, Math.round((o[key] ?? 1) * 100), 200, '%', (v) => { o[key] = v / 100; }, ...extra);
    if (t.hasBeat) vol('Beat', t, 'beatVol');
    if (t.hasBeat || layers.length) vol('Voz principal', t, 'voiceVol');
    for (const l of layers) {
      const rm = el('button', { type: 'button', textContent: 'Quitar', ariaLabel: `Quitar ${l.name}` });
      rm.onclick = () => {
        const i = t.layers.indexOf(l), put = (list) => { t.layers = list; if (playing === t.id) stopPlayer(); saveTake(t).catch(() => {}); paintTakes(); };
        put(t.layers.filter((x) => x !== l));
        toast(`Quité ${l.name}.`, 7000, { label: 'Deshacer', run: () => put(t.layers.toSpliced ? t.layers.toSpliced(i, 0, l) : [...t.layers.slice(0, i), l, ...t.layers.slice(i)]) },
          () => deleteLayer(t, l).catch(() => {}));
      };
      vol(`${l.name} · ${l.style}`, l, 'vol', rm);
    }
    if (t.hasBeat || layers.length) {
      knob('Adelantar las voces', t.syncMs || 0, 400, ' ms', (v) => {
        for (const l of layers) l.syncMs += v - (t.syncMs || 0);
        t.syncMs = v;
      });
      const mix = el('details', { open: openMix.has(t.id) }, el('summary', { textContent: `Canales (${1 + layers.length + (t.hasBeat ? 1 : 0)})` }), box);
      mix.ontoggle = () => (mix.open ? openMix.add(t.id) : openMix.delete(t.id));
      li.append(mix);
    }
    const left = MAX_LAYERS - layers.length;
    const more = el('button', { type: 'button', className: 'addch', disabled: !left,
      textContent: left ? `Grabar otra voz encima (${left === 1 ? 'queda 1' : `quedan ${left}`})` : 'Ya usaste los 3 canales extra' });
    more.onclick = () => startRec(t);
    li.append(more);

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
    action('MP3', async (prog) => deliver(fileName(t, '', 'mp3'), await encodeMp3(await mixTake(t), t.sampleRate, prog)));
    // Dentro de Claude sólo se permiten ciertos formatos, y WAV no es uno.
    if (!inClaude) action('WAV', async () => deliver(fileName(t, '', 'wav'), encodeWav(await mixTake(t), t.sampleRate)));
    if (t.hasBeat) action(layers.length ? 'Sólo voces' : 'Sólo voz', async (prog) => deliver(fileName(t, layers.length ? ' (voces)' : ' (voz)', 'mp3'), await encodeMp3(await mixTake(t, { voiceOnly: true }), t.sampleRate, prog)));
    const del = el('button', { type: 'button', className: 'del', textContent: 'Borrar' });
    del.onclick = () => {
      if (playing === t.id) stopPlayer();
      const i = takes.indexOf(t);
      takes.splice(i, 1);
      paintTakes();
      // Se borra del disco recién cuando vence el aviso.
      toast(`Borré ${t.name}.`, 7000, { label: 'Deshacer', run: () => { takes.splice(i, 0, t); paintTakes(); } },
        () => deleteTake(t).catch(() => {}));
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
paintBeat();
paintTakes();
if (!S.beatKind) restoreFile();
loadTakes().then((t) => {
  takes = [...takes, ...t.filter((x) => !takes.some((y) => y.id === x.id))];
  paintTakes();
  // Si otra pestaña está grabando, la copia de resguardo es de ella.
  return navigator.locks ? navigator.locks.request('falsete-rec', { ifAvailable: true }, (free) => free && rescue()) : rescue();
}).catch((e) => {
  if (e?.message === 'blocked') toast('Hay otra pestaña de Falsete abierta con la versión anterior. Cerrala y recargá esta para ver tus tomas.', 12000);
});
$('presets').querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' });

initCast({
  engine, toast,
  look: () => ({ note: engine.live && $('note').style.opacity === '1' ? shown : '', color: current().color }),
  sing: () => start('mic'),
  pause: () => { stopPlayer(); if (engine.beatPlaying) { engine.pauseBeat(); paintPlay(); } engine.stopSource(); },
}).catch(() => {});

if ('serviceWorker' in navigator && !inClaude && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
