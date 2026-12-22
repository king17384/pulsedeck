// Track-Analyse: Wellenform (3 Frequenzbänder), BPM, Beatgrid und Tonart.
// Reine Funktionen, damit sie im Worker und in Tests laufen.

const NOTES = ['C', 'Des', 'D', 'Es', 'E', 'F', 'Ges', 'G', 'As', 'A', 'B', 'H'];
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export function analyse(l, r, sr, { tempo = true } = {}) {
  const hop = Math.round(sr / 150);
  const frames = Math.max(1, Math.floor(l.length / hop));
  const pps = sr / hop;
  const raw = [0, 1, 2].map(() => new Float32Array(frames));
  const rms = [0, 1, 2].map(() => new Float32Array(frames));
  const kLow = 1 - Math.exp((-2 * Math.PI * 180) / sr);
  const kMid = 1 - Math.exp((-2 * Math.PI * 2500) / sr);
  let a1 = 0, a2 = 0, m1 = 0;
  for (let f = 0; f < frames; f++) {
    let p0 = 0, p1 = 0, p2 = 0, e0 = 0, e1 = 0, e2 = 0;
    for (let i = f * hop, end = i + hop; i < end; i++) {
      const x = (l[i] + r[i]) * 0.5;
      a1 += kLow * (x - a1);
      a2 += kLow * (a1 - a2);
      m1 += kMid * (x - m1);
      const mid = m1 - a2, hi = x - m1;
      p0 = Math.max(p0, Math.abs(a2));
      p1 = Math.max(p1, Math.abs(mid));
      p2 = Math.max(p2, Math.abs(hi));
      e0 += a2 * a2;
      e1 += mid * mid;
      e2 += hi * hi;
    }
    raw[0][f] = p0; raw[1][f] = p1; raw[2][f] = p2;
    rms[0][f] = Math.sqrt(e0 / hop); rms[1][f] = Math.sqrt(e1 / hop); rms[2][f] = Math.sqrt(e2 / hop);
  }
  let max = 1e-6;
  for (const b of raw) for (const x of b) if (x > max) max = x;
  const wave = raw.map((b) => Uint8Array.from(b, (x) => Math.min(255, (x / max) * 255)));

  const out = { wave, pps, duration: l.length / sr };
  if (tempo) Object.assign(out, detectTempo(rms, pps), { key: detectKey(l, r, sr) });
  return out;
}

export function detectTempo(rms, pps) {
  const n = rms[0].length;
  if (n < pps * 6) return { bpm: 0, offset: 0 };
  // Onset-Stärke: positive Änderungen der logarithmischen Energie
  const on = new Float32Array(n);
  const weights = [1.6, 1, 0.8];
  rms.forEach((band, b) => {
    for (let i = 1; i < n; i++) {
      const d = Math.log1p(60 * band[i]) - Math.log1p(60 * band[i - 1]);
      if (d > 0) on[i] += d * weights[b];
    }
  });
  const flux = new Float32Array(n);
  const w = Math.round(pps * 0.25);
  let sum = 0;
  for (let i = -w; i < n; i++) {
    if (i + w < n) sum += on[i + w];
    if (i - w - 1 >= 0) sum -= on[i - w - 1];
    if (i >= 0) flux[i] = Math.max(0, on[i] - sum / (2 * w + 1));
  }

  // Grobes Tempo per Autokorrelation
  const maxLag = Math.min(n - 1, Math.ceil(pps * 4));
  const ac = new Float32Array(maxLag + 2);
  for (let lag = Math.floor(pps * 0.25); lag <= maxLag; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += flux[i] * flux[i - lag];
    ac[lag] = s / (n - lag);
  }
  const at = (lag) => {
    if (lag >= maxLag) return 0;
    const i = Math.floor(lag);
    return Math.max(ac[i], ac[i + 1]);
  };
  let bpm = 0, best = 0;
  for (let b = 65; b <= 190; b += 0.25) {
    const lag = (60 / b) * pps;
    const prior = Math.exp(-0.5 * (Math.log2(b / 122) / 0.55) ** 2);
    const s = (at(lag) + 0.6 * at(2 * lag) + 0.4 * at(4 * lag)) * prior;
    if (s > best) (best = s), (bpm = b);
  }
  if (!bpm) return { bpm: 0, offset: 0 };

  // Feines Tempo: stärkste Spektrallinie der Onset-Kurve rund um den groben Wert
  const mag = (f) => {
    const cw = Math.cos(f), sw = Math.sin(f);
    let c = 1, s = 0, re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      re += flux[i] * c;
      im += flux[i] * s;
      const t = c * cw - s * sw;
      s = s * cw + c * sw;
      c = t;
    }
    return Math.hypot(re, im);
  };
  const scoreBpm = (b) => {
    const f = (2 * Math.PI * b) / 60 / pps;
    return mag(f) + mag(2 * f) + 0.5 * mag(4 * f);
  };
  const refine = (center, span, step) => {
    let top = -1, res = center;
    for (let b = center - span; b <= center + span; b += step) {
      const s = scoreBpm(b);
      if (s > top) (top = s), (res = b);
    }
    return [res, top];
  };
  // Triolen-Verwechslungen (z. B. 116 statt 174) auflösen
  let top;
  [bpm, top] = refine(bpm, 1.5, 0.04);
  for (const f of [3 / 2, 2 / 3, 4 / 3, 3 / 4]) {
    const b = bpm * f;
    if (b < 70 || b > 185) continue;
    const [cand, s] = refine(b, 1.5, 0.04);
    if (s > top * 1.6) (bpm = cand), (top = s);
  }
  [bpm, top] = refine(bpm, 0.05, 0.005);
  // Elektronische Musik hat fast immer ganzzahlige BPM
  const whole = Math.round(bpm);
  if (Math.abs(whole - bpm) < 0.06 && scoreBpm(whole) > top * 0.97) bpm = whole;

  // Phase: Onsets auf eine Beatlänge falten und das Maximum suchen
  const BINS = 100;
  const hist = new Float32Array(BINS);
  const beat = (60 / bpm) * pps;
  for (let i = 0; i < n; i++) {
    const p = ((i + 0.5) / beat) % 1;
    const x = p * BINS;
    const j = Math.floor(x);
    hist[j] += flux[i] * (1 - (x - j));
    hist[(j + 1) % BINS] += flux[i] * (x - j);
  }
  const sm = hist.map((_, i) => hist[(i + BINS - 1) % BINS] + 2 * hist[i] + hist[(i + 1) % BINS]);
  let k = 0;
  for (let i = 1; i < BINS; i++) if (sm[i] > sm[k]) k = i;
  const y0 = sm[(k + BINS - 1) % BINS], y1 = sm[k], y2 = sm[(k + 1) % BINS];
  const den = y0 - 2 * y1 + y2;
  const peak = k + (den ? (0.5 * (y0 - y2)) / den : 0);
  const offset = ((((peak / BINS) % 1) + 1) % 1) * (60 / bpm);
  return { bpm: Math.round(bpm * 1000) / 1000, offset };
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, half = len >> 1;
    for (let k = 0; k < half; k++) {
      const c = Math.cos(ang * k), s = Math.sin(ang * k);
      for (let i = k; i < n; i += len) {
        const j = i + half;
        const tr = re[j] * c - im[j] * s, ti = re[j] * s + im[j] * c;
        re[j] = re[i] - tr; im[j] = im[i] - ti;
        re[i] += tr; im[i] += ti;
      }
    }
  }
}

export function detectKey(l, r, sr) {
  const dec = Math.max(1, Math.round(sr / 5500));
  const rate = sr / dec, N = 4096;
  const total = Math.floor(l.length / dec);
  if (total < N * 2) return null;
  const chroma = new Float64Array(12);
  const steps = Math.min(160, Math.floor(total / N));
  const stride = Math.floor((total - N) / steps);
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let s = 0; s < steps; s++) {
    for (let i = 0; i < N; i++) {
      let x = 0;
      const base = (s * stride + i) * dec;
      for (let d = 0; d < dec; d++) x += l[base + d] + r[base + d];
      re[i] = x * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
      im[i] = 0;
    }
    fft(re, im);
    const m = (k) => Math.hypot(re[k], im[k]);
    const frame = new Float64Array(12);
    let norm = 1e-9;
    for (let k = Math.ceil((100 * N) / rate); k < (1800 * N) / rate; k++) {
      const v = m(k);
      if (v > m(k - 1) && v > m(k + 1)) {
        const pc = (((Math.round(12 * Math.log2((k * rate) / N / 440)) + 9) % 12) + 12) % 12;
        frame[pc] += Math.sqrt(v);
        norm += Math.sqrt(v);
      }
    }
    for (let i = 0; i < 12; i++) chroma[i] += frame[i] / norm;
  }
  const corr = (profile, root) => {
    const mc = chroma.reduce((a, b) => a + b) / 12;
    const mp = profile.reduce((a, b) => a + b) / 12;
    let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i < 12; i++) {
      const x = chroma[(i + root) % 12] - mc, y = profile[i] - mp;
      xy += x * y; xx += x * x; yy += y * y;
    }
    return xy / Math.sqrt(xx * yy || 1);
  };
  let best = -2, key = null;
  for (let p = 0; p < 12; p++) {
    const cam = (pc) => ((((pc * 7) % 12) + 7) % 12) + 1;
    const maj = corr(MAJOR, p), min = corr(MINOR, p);
    if (maj > best) (best = maj), (key = { camelot: cam(p) + 'B', name: NOTES[p] + '-Dur' });
    if (min > best) (best = min), (key = { camelot: cam((p + 3) % 12) + 'A', name: NOTES[p] + '-Moll' });
  }
  return key;
}
