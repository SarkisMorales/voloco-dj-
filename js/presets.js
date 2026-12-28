/* Un estilo define cómo suena la voz. No toca la tonalidad, el micrófono ni la base. */

const VOICE = {
  tune: true, amount: 1, speed: 40, transpose: 0, formant: 0, voice: 1,
  harmonies: [], harmonyLevel: 0.55, double: 0, vocoder: 0, vocoderChord: 'follow',
};
const FX = {
  bright: 0.3, body: 0, comp: 0.4, drive: 0, radio: 0,
  delayMix: 0, delayDiv: '1/4', delayFb: 0.3, revMix: 0.15, revSize: 1.6,
};

const make = (id, name, color, hint, voice = {}, fx = {}) =>
  ({ id, name, color, hint, voice: { ...VOICE, ...voice }, fx: { ...FX, ...fx } });

export const PRESETS = [
  make('trap', 'Trap duro', '#ff5a45', 'Autotune al palo, eco con puntillo',
    { speed: 0, double: 0.15 },
    { bright: 0.55, comp: 0.6, drive: 0.12, delayMix: 0.2, delayDiv: '1/8.', delayFb: 0.35, revMix: 0.16, revSize: 1.8 }),
  make('radio-hit', 'Hit', '#ffb52e', 'Afinado y prolijo, como en la radio',
    { speed: 35, amount: 0.95, double: 0.35 },
    { bright: 0.5, comp: 0.55, delayMix: 0.1, delayFb: 0.25, revMix: 0.18, revSize: 1.4 }),
  make('natural', 'Natural', '#f3e2c7', 'Corrige sin que se note',
    { speed: 140, amount: 0.75 },
    { bright: 0.25, comp: 0.35, revMix: 0.14, revSize: 1.2 }),
  make('regueton', 'Perreo', '#ff86b5', 'Doblada, brillante y con eco',
    { speed: 8, double: 0.55 },
    { bright: 0.6, comp: 0.65, drive: 0.08, delayMix: 0.24, delayDiv: '1/4', delayFb: 0.4, revMix: 0.12, revSize: 1.1 }),
  make('coro', 'Coro propio', '#7fd0ff', 'Tercera, quinta y octava con tu voz',
    { speed: 25, harmonies: ['3up', '5up', '8dn'], harmonyLevel: 0.6, double: 0.3 },
    { bright: 0.35, revMix: 0.26, revSize: 2.4 }),
  make('robot', 'Vocoder', '#c3f05a', 'Tu voz toca un sintetizador',
    { speed: 0, vocoder: 1, vocoderChord: 'follow', harmonies: ['3up', '5up'], harmonyLevel: 0 },
    { bright: 0.45, comp: 0.5, delayMix: 0.12, delayDiv: '1/8.', revMix: 0.18, revSize: 1.8 }),
  make('acorde', 'Acorde', '#4fd8c4', 'Hablá y suena el acorde del tema',
    { speed: 0, vocoder: 0.9, vocoderChord: 'key', double: 0.2 },
    { bright: 0.4, comp: 0.5, revMix: 0.34, revSize: 3.2 }),
  make('demonio', 'Demonio', '#ff3d3d', 'Una octava abajo, garganta enorme',
    { speed: 0, transpose: -12, formant: -4, harmonies: ['8dn'], harmonyLevel: 0.3 },
    { bright: 0.35, body: 0.4, comp: 0.7, drive: 0.35, revMix: 0.2, revSize: 2.2 }),
  make('ardilla', 'Ardilla', '#ffd84d', 'Aguda y chiquita',
    { speed: 0, transpose: 12, formant: 5 },
    { bright: 0.3, comp: 0.5, delayMix: 0.1, delayDiv: '1/8', revMix: 0.12, revSize: 1 }),
  make('catedral', 'Catedral', '#b9a6ff', 'Lenta, abierta, con octava arriba',
    { speed: 70, harmonies: ['8up', '5up'], harmonyLevel: 0.35, double: 0.35 },
    { bright: 0.3, comp: 0.4, delayMix: 0.15, delayDiv: '1/2', revMix: 0.55, revSize: 4.6 }),
  make('telefono', 'Teléfono', '#ff9a5c', 'Finita y saturada, para intros',
    { speed: 15 },
    { bright: 0.1, comp: 0.8, drive: 0.4, radio: 1, delayMix: 0.12, delayDiv: '1/4', revMix: 0.06, revSize: 1 }),
  make('limpio', 'Sin autotune', '#dcd6cf', 'Sólo tu voz con un poco de sala',
    { tune: false },
    { bright: 0.2, comp: 0.3, revMix: 0.12, revSize: 1.2 }),
];

/** Efectos que se mantienen apretados mientras cantás. `on` recibe y modifica voz y efectos. */
export const PADS = [
  { id: 'throw', name: 'Tirar eco', on: (v, f) => { f.delayMix = 0.9; f.delayFb = 0.68; } },
  { id: 'stutter', name: 'Repetir', on: (v, f, ctx) => { v.stutter = 30 / ctx.bpm; } },
  { id: 'cave', name: 'Cueva', on: (v, f) => { f.revMix = 1; } },
  { id: 'choir', name: 'Coro', on: (v) => { v.harmonies = ['3up', '5up', '8dn']; v.harmonyLevel = 0.75; v.double = Math.max(v.double, 0.4); } },
  { id: 'low', name: 'Grave', on: (v) => { v.transpose = -12; v.formant = -4; } },
  { id: 'high', name: 'Aguda', on: (v) => { v.transpose = 12; v.formant = 3; } },
  { id: 'mono', name: 'Robot', on: (v) => { v.robot = true; } },
  { id: 'phone', name: 'Teléfono', on: (v, f) => { f.radio = 1; f.drive = Math.max(f.drive, 0.3); } },
];
