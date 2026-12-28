import { analyzeBeat } from './analysis.js';
onmessage = ({ data }) => postMessage(analyzeBeat(data.mono, data.sr));
