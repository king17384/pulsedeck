import { analyse } from './analysis.js';

const toInt16 = (f) => {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) out[i] = Math.max(-1, Math.min(1, f[i])) * 32767;
  return out;
};

self.onmessage = ({ data }) => {
  const { id, l, sampleRate, tempo, pcm } = data;
  const r = data.r || l;
  try {
    const result = analyse(l, r, sampleRate, { tempo });
    const transfer = [];
    if (pcm) {
      // 16 Bit spart gegenüber Float die Hälfte des Speichers (wichtig auf dem iPhone)
      result.l = toInt16(l);
      result.r = r === l ? result.l : toInt16(r);
      transfer.push(result.l.buffer);
      if (result.r !== result.l) transfer.push(result.r.buffer);
    }
    self.postMessage({ id, result }, transfer);
  } catch (e) {
    self.postMessage({ id, error: String(e) });
  }
};
