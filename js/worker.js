import { analyzeBeat } from './analysis.js';
import { renderBeat } from './beats.js';

/** Trabajos pesados fuera del hilo principal. */
export const JOBS = {
  analyze: ({ mono, sr }) => analyzeBeat(mono, sr),
  render: renderBeat,
};
if (typeof WorkerGlobalScope !== "undefined") self.onmessage = ({ data: { job, arg } }) => {
  const out = JOBS[job](arg);
  postMessage(out, out.L ? [out.L.buffer, out.R.buffer] : []);
};
