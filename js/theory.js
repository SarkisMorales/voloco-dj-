export const NOTES = ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
export const NOTES_EN = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export const SCALES = {
  minor: { name: 'menor', steps: [0, 2, 3, 5, 7, 8, 10] },
  major: { name: 'mayor', steps: [0, 2, 4, 5, 7, 9, 11] },
  harmonic: { name: 'menor armónica', steps: [0, 2, 3, 5, 7, 8, 11] },
  pentMinor: { name: 'pentatónica menor', steps: [0, 3, 5, 7, 10] },
  pentMajor: { name: 'pentatónica mayor', steps: [0, 2, 4, 7, 9] },
  blues: { name: 'blues', steps: [0, 3, 5, 6, 7, 10] },
  dorian: { name: 'dórica', steps: [0, 2, 3, 5, 7, 9, 10] },
  phrygian: { name: 'frigia', steps: [0, 1, 3, 5, 7, 8, 10] },
  mixolydian: { name: 'mixolidia', steps: [0, 2, 4, 5, 7, 9, 10] },
  chromatic: { name: 'cromática (todas)', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
};

export const mod12 = (n) => ((n % 12) + 12) % 12;

export function maskFor(root, scale) {
  const mask = new Array(12).fill(0);
  for (const s of (SCALES[scale] || SCALES.chromatic).steps) mask[mod12(root + s)] = 1;
  return mask;
}

export const noteName = (n) => NOTES[mod12(Math.round(n))];
export const octaveOf = (n) => Math.floor(Math.round(n) / 12) - 1;

/** Armonías disponibles: grados dentro de la escala y su equivalente en semitonos. */
export const HARMONIES = {
  '8dn': { name: 'Octava abajo', degree: -7, semis: -12, pan: 0 },
  '4dn': { name: 'Cuarta abajo', degree: -3, semis: -5, pan: -0.45 },
  '3dn': { name: 'Tercera abajo', degree: -2, semis: -3, pan: 0.45 },
  '3up': { name: 'Tercera arriba', degree: 2, semis: 4, pan: -0.55 },
  '5up': { name: 'Quinta arriba', degree: 4, semis: 7, pan: 0.55 },
  '8up': { name: 'Octava arriba', degree: 7, semis: 12, pan: 0.2 },
};
export const MAX_HARMONIES = 3;

/** Divisiones del eco en negras. */
export const DELAY_DIVS = { '1/16': 0.25, '1/8': 0.5, '1/8.': 0.75, '1/4': 1, '1/2': 2 };
