// Sampler: acht synthetisch erzeugte Sounds
const noise = () => Math.random() * 2 - 1;
const saw = (x) => 2 * (x - Math.floor(x + 0.5));
const TAU = Math.PI * 2;

// fn(t, p, state) → Sample; t in Sekunden, p von 0 bis 1
const SOUNDS = [
  ['Air Horn', 1.3, (t, p) => {
    const f = 466 * (1 - 0.06 * Math.exp(-t * 25));
    const env = Math.min(1, t * 80) * (p > 0.8 ? (1 - p) * 5 : 1);
    return Math.tanh((saw(f * t) + saw(f * 1.26 * t) + saw(f * 1.505 * t)) * 0.9) * env * 0.5;
  }],
  ['Sirene', 2.4, (t, p, s) => {
    s.ph = (s.ph || 0) + (750 + 450 * Math.sin(TAU * 1.6 * t)) * s.dt;
    return Math.tanh(Math.sin(TAU * s.ph) * 2) * 0.4 * Math.min(1, (1 - p) * 8);
  }],
  ['Explosion', 2.2, (t, p, s) => {
    s.lp = (s.lp || 0) + (0.25 * Math.exp(-t * 3) + 0.01) * (noise() - (s.lp || 0));
    return Math.tanh(s.lp * 7 + Math.sin(TAU * (30 * t + 6 * (1 - Math.exp(-t * 9)))) * 0.8) * (1 - p) ** 1.5 * 0.9;
  }],
  ['Laser', 0.45, (t, p, s) => {
    s.ph = (s.ph || 0) + (180 + 3200 * Math.exp(-t * 12)) * s.dt;
    return saw(s.ph) * (1 - p) * 0.4;
  }],
  ['Clap', 0.35, (t, p) => {
    const e = t < 0.03 ? 1 - ((t * 100) % 1) * 0.8 : Math.exp(-(t - 0.03) * 22);
    return noise() * e * 0.55;
  }],
  ['Kick', 0.45, (t, p) => Math.sin(TAU * (46 * t + 6 * (1 - Math.exp(-t * 35)))) * (1 - p) ** 1.4 * 0.95],
  ['Riser', 3.8, (t, p, s) => {
    s.ph = (s.ph || 0) + 110 * 2 ** (p * 3.5) * s.dt;
    s.lp = (s.lp || 0) + (0.02 + p * 0.7) * (noise() - (s.lp || 0));
    return (s.lp * 0.7 + saw(s.ph) * 0.18) * p ** 1.3 * Math.min(1, (1 - p) * 60);
  }],
  ['Bass Drop', 2.4, (t, p, s) => {
    s.ph = (s.ph || 0) + (32 + 120 * Math.exp(-t * 1.8)) * s.dt;
    return Math.tanh(Math.sin(TAU * s.ph) * 1.8) * Math.min(1, (1 - p) * 4) * 0.8;
  }],
];

export class Sampler {
  constructor(engine) {
    this.engine = engine;
    this.out = new GainNode(engine.ctx, { gain: 0.6 });
    this.out.connect(engine.master);
    this.volume = 0.77;
    this.live = Array(8).fill(null);
    this.names = SOUNDS.map((s) => s[0]);
    this.buffers = [];
  }

  buffer(i) {
    if (this.buffers[i]) return this.buffers[i];
    const [, sec, fn] = SOUNDS[i];
    const { sampleRate } = this.engine.ctx;
    const buf = new AudioBuffer({ length: Math.ceil(sec * sampleRate), sampleRate });
    const d = buf.getChannelData(0), state = { dt: 1 / sampleRate };
    for (let k = 0; k < d.length; k++) d[k] = fn(k / sampleRate, k / d.length, state);
    return (this.buffers[i] = buf);
  }

  peaks(i, n) {
    const d = this.buffer(i).getChannelData(0), step = Math.floor(d.length / n);
    return Array.from({ length: n }, (_, k) => {
      let m = 0;
      for (let j = k * step; j < (k + 1) * step; j += 4) m = Math.max(m, Math.abs(d[j]));
      return m;
    });
  }

  play(i) {
    this.engine.resume();
    this.engine.onDeckStart?.();
    this.live[i]?.stop();
    const src = new AudioBufferSourceNode(this.engine.ctx, { buffer: this.buffer(i) });
    src.connect(this.out);
    src.onended = () => {
      if (this.live[i] === src) this.live[i] = null;
      this.engine.changed();
    };
    this.live[i] = src;
    src.start();
    this.engine.changed();
  }

  setVolume(v) {
    this.volume = v;
    this.out.gain.setTargetAtTime(v * v, this.engine.ctx.currentTime, 0.012);
    this.engine.changed();
  }
}
