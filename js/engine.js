// Audio-Engine: zwei Decks, Mixer, Effekte, Kopfhörer-Vorhören, Aufnahme.
// Zeiten sind hier in Sekunden, Regler laufen von 0 bis 1.

let worker, nextJob = 1;
const jobs = new Map();

export function runAnalysis(buffer, { tempo, pcm }) {
  worker ??= Object.assign(new Worker(new URL('./analysis-worker.js', import.meta.url), { type: 'module' }), {
    onmessage: ({ data }) => {
      const job = jobs.get(data.id);
      jobs.delete(data.id);
      data.error ? job.reject(new Error(data.error)) : job.resolve(data.result);
    },
    onerror: (e) => {
      for (const job of jobs.values()) job.reject(new Error(e.message || 'Analyse fehlgeschlagen'));
      jobs.clear();
    },
  });
  return new Promise((resolve, reject) => {
    const id = nextJob++;
    jobs.set(id, { resolve, reject });
    const l = buffer.getChannelData(0).slice();
    const r = buffer.numberOfChannels > 1 ? buffer.getChannelData(1).slice() : null;
    worker.postMessage({ id, l, r, sampleRate: buffer.sampleRate, tempo, pcm }, r ? [l.buffer, r.buffer] : [l.buffer]);
  });
}

const dB = (x) => 10 ** (x / 20);
const eqGain = (v) => (v < 0.5 ? -40 * (1 - v * 2) ** 1.5 : (v - 0.5) * 18);
const RANGES = [0.08, 0.16, 0.5];

export class Deck {
  constructor(engine, id) {
    Object.assign(this, {
      engine, id,
      track: null, duration: 0, bpm: 0, offset: 0, key: null, wave: null, pps: 150,
      playing: false, loading: false, scratching: false, synced: false,
      rate: 1, range: 0.08, keylock: true,
      cue: 0, previewing: false, hot: Array(8).fill(null), loop: null, loopBeats: 4,
      pfl: false, fxType: 'echo', fxOn: false, fxAmount: 0.5,
      values: { trim: 0.5, high: 0.5, mid: 0.5, low: 0.5, filter: 0.5, volume: 0.8 },
      epoch: 0, report: { pos: 0, v: 0, time: 0 },
    });
    this.buildGraph();
  }

  get other() {
    return this.engine.decks[this.id === 'A' ? 'B' : 'A'];
  }

  buildGraph() {
    const { ctx, master, cueBus } = this.engine;
    const gain = (v = 1) => new GainNode(ctx, { gain: v });
    const node = (this.node = new AudioWorkletNode(ctx, 'deck', {
      numberOfInputs: 0,
      outputChannelCount: [2],
      processorOptions: { id: this.id },
    }));
    node.port.onmessage = ({ data }) => this.onReport(data);
    this.trim = gain();
    this.low = new BiquadFilterNode(ctx, { type: 'lowshelf', frequency: 220 });
    this.mid = new BiquadFilterNode(ctx, { type: 'peaking', frequency: 1000, Q: 0.6 });
    this.high = new BiquadFilterNode(ctx, { type: 'highshelf', frequency: 3200 });
    this.lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 22000, Q: 0.7 });
    this.hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 10, Q: 0.7 });
    const post = (this.post = gain());
    [node, this.trim, this.low, this.mid, this.high, this.lp, this.hp, post].reduce((a, b) => (a.connect(b), b));

    // Effekte liegen parallel. Beim Ausschalten klingt der Hall/Echo-Schwanz natürlich aus.
    const send = (into) => {
      const g = gain(0);
      this.hp.connect(g).connect(into);
      return g;
    };
    const wet = gain(1);
    wet.connect(post);
    this.echo = new DelayNode(ctx, { maxDelayTime: 3, delayTime: 0.375 });
    this.echoFb = gain(0.5);
    this.echo.connect(this.echoFb).connect(this.echo);
    this.echo.connect(wet);
    const reverb = new ConvolverNode(ctx, { buffer: this.engine.impulse });
    reverb.connect(wet);
    const flange = new DelayNode(ctx, { maxDelayTime: 0.05, delayTime: 0.004 });
    const flangeFb = gain(0.6);
    flange.connect(flangeFb).connect(flange);
    flange.connect(wet);
    const lfo = new OscillatorNode(ctx, { frequency: 0.25 });
    const depth = gain(0.003);
    lfo.connect(depth).connect(flange.delayTime);
    lfo.start();
    this.sends = { echo: send(this.echo), reverb: send(reverb), flanger: send(flange) };

    this.pflGain = gain(0);
    post.connect(this.pflGain).connect(cueBus);
    this.fader = gain();
    this.xf = gain();
    this.meter = new AnalyserNode(ctx, { fftSize: 512 });
    post.connect(this.fader).connect(this.xf).connect(master);
    this.fader.connect(this.meter);
    for (const [k, v] of Object.entries(this.values)) this.setValue(k, v);
  }

  smooth(param, v) {
    param.setTargetAtTime(v, this.engine.ctx.currentTime, 0.012);
  }

  send(msg, transfer = []) {
    this.node.port.postMessage(msg, transfer);
  }

  onReport(m) {
    if (m.type === 'ended') {
      this.playing = false;
      this.engine.changed();
    } else if (m.epoch === this.epoch) {
      const sr = this.engine.ctx.sampleRate;
      this.report = { pos: m.pos / sr, v: m.v, time: m.time };
    }
  }

  // Aktuelle Position in Sekunden, zwischen den Meldungen des Audio-Threads hochgerechnet
  position() {
    const { pos, v, time } = this.report;
    let p = pos;
    if (v) p += Math.max(-0.1, Math.min(0.1, this.engine.ctx.currentTime - time)) * v;
    if (this.loop?.on && !this.scratching && p > this.loop.end) p -= this.loop.end - this.loop.start;
    return Math.min(p, this.duration);
  }

  async load(track, blob) {
    if (this.playing) throw new Error(`Deck ${this.id} läuft gerade. Erst stoppen, dann laden.`);
    const ticket = (this.ticket = Symbol());
    this.loading = true;
    this.engine.changed();
    try {
      const { ctx } = this.engine;
      const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
      const a = await runAnalysis(buffer, { tempo: !track.bpm, pcm: true });
      if (this.ticket !== ticket) return null; // inzwischen wurde ein anderer Track geladen
      this.playing = false;
      this.report = { pos: 0, v: 0, time: 0 };
      this.track = track;
      this.duration = a.duration;
      this.wave = a.wave;
      this.pps = a.pps;
      this.bpm = track.bpm || a.bpm;
      this.offset = track.bpm ? track.offset || 0 : a.offset;
      this.key = track.key || a.key;
      this.hot = Array.from({ length: 8 }, (_, i) => track.hot?.[i] ?? null);
      this.loop = null;
      this.synced = false;
      this.cue = track.cue ?? (this.bpm ? this.offset : 0);
      this.send(
        { type: 'load', l: a.l, r: a.r, pos: this.cue * ctx.sampleRate, epoch: ++this.epoch },
        a.l === a.r ? [a.l.buffer] : [a.l.buffer, a.r.buffer],
      );
      this.report.pos = this.cue;
      this.setRate(1);
      return { bpm: this.bpm, offset: this.offset, key: this.key, duration: this.duration };
    } finally {
      if (this.ticket === ticket) this.loading = false;
      this.engine.changed();
    }
  }

  // ---- Transport ----
  alignInfo() {
    const o = this.other;
    if (!this.synced || !this.bpm || !o.bpm || !o.playing) return undefined;
    const sr = this.engine.ctx.sampleRate;
    const grid = (d) => ({ beat: (60 / d.bpm) * sr, offset: d.offset * sr });
    return { other: o.id, mine: grid(this), theirs: grid(o) };
  }

  play() {
    if (!this.track || this.playing) return;
    this.engine.resume();
    this.engine.onDeckStart?.();
    if (this.position() >= this.duration - 0.01) this.seek(this.cue);
    this.playing = true;
    this.send({ type: 'play', align: this.previewing ? undefined : this.alignInfo() });
    this.engine.changed();
  }

  pause() {
    if (!this.playing) return;
    this.report = { pos: this.position(), v: 0, time: 0 };
    this.playing = false;
    this.send({ type: 'pause' });
    this.engine.changed();
  }

  toggle() {
    if (this.previewing) {
      // CUE halten und PLAY drücken: Track läuft weiter
      this.previewing = false;
      this.engine.changed();
    } else this.playing ? this.pause() : this.play();
  }

  seek(sec, align = true) {
    if (!this.track) return;
    const pos = Math.max(0, Math.min(this.duration, sec));
    if (this.loop?.on && (pos < this.loop.start || pos >= this.loop.end)) this.setLoop(null);
    this.report = { pos, v: 0, time: 0 };
    this.send({
      type: 'seek',
      pos: pos * this.engine.ctx.sampleRate,
      align: align ? this.alignInfo() : undefined,
      epoch: ++this.epoch,
    });
    this.engine.changed();
  }

  // CUE wie am CD-Player: setzen, halten zum Vorhören, im Lauf zurückspringen
  cueButton(down) {
    if (!this.track) return;
    if (!down) {
      if (this.previewing) {
        this.previewing = false;
        this.pause();
        this.seek(this.cue, false);
      }
      return;
    }
    if (this.playing) {
      this.pause();
      this.seek(this.cue, false);
    } else if (Math.abs(this.position() - this.cue) < 0.02) {
      this.previewing = true;
      this.play();
    } else {
      this.cue = this.position();
      this.save();
    }
    this.engine.changed();
  }

  hotCue(i) {
    if (!this.track) return;
    if (this.hot[i] === null) {
      this.hot[i] = this.position();
      this.save();
      this.engine.changed();
    } else {
      this.seek(this.hot[i]);
      this.play();
    }
  }

  clearHot(i) {
    this.hot[i] = null;
    this.save();
    this.engine.changed();
  }

  save() {
    this.engine.onSave?.(this.track, {
      cue: this.cue, hot: [...this.hot], bpm: this.bpm, offset: this.offset,
    });
  }

  beatJump(beats) {
    if (this.bpm) this.seek(this.position() + (beats * 60) / this.bpm);
  }

  // ---- Loops ----
  setLoop(loop) {
    this.loop = loop;
    const sr = this.engine.ctx.sampleRate;
    this.send({ type: 'loop', loop: loop?.on ? { start: loop.start * sr, end: loop.end * sr } : null });
    this.engine.changed();
  }

  snap(sec) {
    if (!this.bpm) return sec;
    const beat = 60 / this.bpm;
    return this.offset + Math.round((sec - this.offset) / beat) * beat;
  }

  beatLoop(beats) {
    if (!this.track || !this.bpm) return;
    const same = this.loop?.on && this.loop.beats === beats;
    if (same) return this.setLoop(null);
    this.loopBeats = beats;
    const start = this.loop?.on ? this.loop.start : beats < 1 ? this.position() : Math.max(0, this.snap(this.position()));
    this.setLoop({ start, end: start + (beats * 60) / this.bpm, on: true, beats });
  }

  loopIn() {
    if (this.track) this.setLoop({ start: this.snap(this.position()), end: null, on: false });
  }

  loopOut() {
    if (!this.loop) return;
    const end = this.snap(this.position());
    if (end > this.loop.start + 0.02) this.setLoop({ start: this.loop.start, end, on: true });
  }

  loopToggle() {
    if (this.loop?.end) this.setLoop({ ...this.loop, on: !this.loop.on });
    else this.beatLoop(this.loopBeats);
  }

  loopScale(f) {
    if (this.loop?.end) {
      const { start, end, on, beats } = this.loop;
      const len = (end - start) * f;
      if (len < 0.02 || len > 60) return;
      if (beats) this.loopBeats = beats * f;
      this.setLoop({ start, end: start + len, on, beats: beats && beats * f });
    } else {
      this.loopBeats = Math.max(1 / 8, Math.min(32, this.loopBeats * f));
      this.engine.changed();
    }
  }

  // ---- Tempo & Sync ----
  setRate(rate) {
    this.rate = rate;
    this.send({ type: 'rate', rate });
    this.updateEcho();
    if (this.other?.synced) this.other.matchTempo();
    this.engine.changed();
  }

  setTempo(v) {
    this.synced = false;
    this.setRate(Math.abs(v - 0.5) < 0.004 ? 1 : 1 + (v - 0.5) * 2 * this.range);
  }

  get tempo() {
    return Math.max(0, Math.min(1, 0.5 + (this.rate - 1) / (2 * this.range)));
  }

  cycleRange() {
    const next = RANGES[(RANGES.indexOf(this.range) + 1) % RANGES.length];
    if (Math.abs(this.rate - 1) > next) this.setRate(1 + Math.sign(this.rate - 1) * next);
    this.range = next;
    this.engine.changed();
  }

  matchTempo() {
    const o = this.other;
    let r = (o.bpm * o.rate) / this.bpm;
    while (r > 1.42) r /= 2;
    while (r < 0.7) r *= 2;
    this.range = Math.max(this.range, RANGES.find((x) => Math.abs(r - 1) <= x + 1e-6) ?? 0.5);
    this.rate = r;
    this.send({ type: 'rate', rate: r });
    this.updateEcho();
  }

  sync() {
    if (this.synced) this.synced = false;
    else if (this.bpm && this.other.bpm) {
      this.other.synced = false;
      this.synced = true;
      this.matchTempo();
      const align = this.alignInfo();
      if (align && this.playing) this.send({ type: 'align', align });
    }
    this.engine.changed();
  }

  setKeylock(on) {
    this.keylock = on;
    this.send({ type: 'keylock', on });
    this.engine.changed();
  }

  setGrid(bpm, offset) {
    if (!(bpm > 20 && bpm < 400)) return;
    const beat = 60 / bpm;
    this.bpm = bpm;
    this.offset = ((offset % beat) + beat) % beat;
    if (this.synced) this.matchTempo();
    this.save();
    this.engine.changed();
  }

  // ---- Jogwheel ----
  jogTouch(on) {
    if (!this.track || this.scratching === on) return;
    this.scratching = on;
    if (on) this.engine.resume();
    this.send({ type: 'scratch', on });
    this.engine.changed();
  }

  jogMove(sec) {
    if (this.scratching) this.send({ type: 'scratchMove', delta: sec * this.engine.ctx.sampleRate });
    else this.jogBend(sec);
  }

  jogBend(sec) {
    if (this.playing) this.send({ type: 'bend', amount: sec * 1.5 });
    else this.seek(this.position() + sec, false);
  }

  // ---- Mixer ----
  setValue(name, v) {
    this.values[name] = v;
    if (name === 'trim') this.smooth(this.trim.gain, dB((v - 0.5) * 24));
    else if (name === 'volume') this.smooth(this.fader.gain, v * v);
    else if (name === 'filter') {
      const x = (v - 0.5) * 2;
      const dead = Math.abs(x) < 0.04;
      this.smooth(this.lp.frequency, !dead && x < 0 ? 20000 * (120 / 20000) ** -x : 22000);
      this.smooth(this.hp.frequency, !dead && x > 0 ? 20 * (8000 / 20) ** x : 10);
      this.smooth(this.lp.Q, !dead && x < 0 ? 4 : 0.7);
      this.smooth(this.hp.Q, !dead && x > 0 ? 4 : 0.7);
    } else this.smooth(this[name].gain, eqGain(v));
    this.engine.changed();
  }

  setPfl(on) {
    this.pfl = on;
    this.smooth(this.pflGain.gain, on ? 1 : 0);
    this.engine.changed();
  }

  setFx({ type = this.fxType, on = this.fxOn, amount = this.fxAmount }) {
    Object.assign(this, { fxType: type, fxOn: on, fxAmount: amount });
    for (const [k, g] of Object.entries(this.sends)) this.smooth(g.gain, on && k === type ? amount : 0);
    this.smooth(this.echoFb.gain, 0.25 + amount * 0.5);
    this.updateEcho();
    this.engine.changed();
  }

  updateEcho() {
    const beat = this.bpm ? 60 / (this.bpm * this.rate) : 0.5;
    this.smooth(this.echo.delayTime, Math.min(2.9, beat * 0.75));
  }

  level() {
    return this.engine.level(this.meter);
  }
}

export class Engine extends EventTarget {
  async init() {
    try {
      // iPhone/iPad: Ton auch bei aktiviertem Stummschalter
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch {}
    const ctx = (this.ctx = new AudioContext({ latencyHint: 'interactive' }));
    await ctx.audioWorklet.addModule(new URL('./deck-processor.js', import.meta.url));
    this.impulse = this.makeImpulse(2.2);
    this.master = new GainNode(ctx);
    this.limiter = new DynamicsCompressorNode(ctx, { threshold: -2, knee: 0, ratio: 20, attack: 0.002, release: 0.12 });
    this.masterMeter = new AnalyserNode(ctx, { fftSize: 512 });
    this.master.connect(this.limiter).connect(this.masterMeter);
    this.cueBus = new GainNode(ctx);
    this.cueOut = new GainNode(ctx);
    this.cueMaster = new GainNode(ctx, { gain: 0 });
    this.cueBus.connect(this.cueOut);
    this.limiter.connect(this.cueMaster).connect(this.cueOut);
    this.xfader = 0.5;
    this.masterVol = 0.8;
    this.phonesVol = 0.7;
    this.phonesMix = 0;
    this.decks = {};
    this.decks.A = new Deck(this, 'A');
    this.decks.B = new Deck(this, 'B');
    this.setXfader(0.5);
    this.setMaster(0.8);
    this.setPhones({ vol: 0.7, mix: 0 });
    this.route('off');
  }

  changed() {
    this.dispatchEvent(new Event('change'));
  }

  resume() {
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  makeImpulse(sec) {
    const { sampleRate } = this.ctx;
    const buf = new AudioBuffer({ numberOfChannels: 2, length: sec * sampleRate, sampleRate });
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < d.length; i++) {
        lp += 0.45 * (Math.random() * 2 - 1 - lp);
        d[i] = lp * (1 - i / d.length) ** 3;
      }
    }
    return buf;
  }

  setXfader(v) {
    this.xfader = v;
    const t = this.ctx.currentTime;
    this.decks.A.xf.gain.setTargetAtTime(Math.cos((v * Math.PI) / 2), t, 0.008);
    this.decks.B.xf.gain.setTargetAtTime(Math.sin((v * Math.PI) / 2), t, 0.008);
    this.changed();
  }

  setMaster(v) {
    this.masterVol = v;
    this.master.gain.setTargetAtTime(v * v * 1.4, this.ctx.currentTime, 0.012);
    this.changed();
  }

  setPhones({ vol = this.phonesVol, mix = this.phonesMix }) {
    Object.assign(this, { phonesVol: vol, phonesMix: mix });
    const t = this.ctx.currentTime;
    this.cueOut.gain.setTargetAtTime(vol * vol * 1.4, t, 0.012);
    this.cueBus.gain.setTargetAtTime(Math.cos((mix * Math.PI) / 2), t, 0.012);
    this.cueMaster.gain.setTargetAtTime(Math.sin((mix * Math.PI) / 2), t, 0.012);
    this.changed();
  }

  // Ausgabe: 'off' = nur Master, 'split' = links Master / rechts Kopfhörer, 'quad' = Kanäle 1/2 + 3/4
  route(mode) {
    const { ctx, limiter, cueOut, masterMeter } = this;
    const dest = ctx.destination;
    if (mode === 'quad' && dest.maxChannelCount < 4) throw new Error('Das gewählte Audiogerät hat keine 4 Ausgänge.');
    for (const n of this.routeNodes || []) n.disconnect();
    masterMeter.disconnect();
    try { cueOut.disconnect(); } catch {}
    this.routeNodes = [];
    dest.channelCount = mode === 'quad' ? 4 : Math.min(2, dest.maxChannelCount || 2);
    dest.channelInterpretation = mode === 'quad' ? 'discrete' : 'speakers';
    if (mode === 'off') masterMeter.connect(dest);
    else {
      const merger = new ChannelMergerNode(ctx, { numberOfInputs: mode === 'quad' ? 4 : 2 });
      this.routeNodes.push(merger);
      [masterMeter, cueOut].forEach((src, i) => {
        if (mode === 'split') {
          const mono = new GainNode(ctx, { channelCount: 1, channelCountMode: 'explicit' });
          src.connect(mono).connect(merger, 0, i);
          this.routeNodes.push(mono);
        } else {
          const stereo = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' });
          const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
          src.connect(stereo).connect(split);
          split.connect(merger, 0, i * 2);
          split.connect(merger, 1, i * 2 + 1);
          this.routeNodes.push(stereo, split);
        }
      });
      merger.connect(dest);
    }
    this.phonesMode = mode;
    this.changed();
  }

  level(analyser) {
    const buf = (analyser._buf ??= new Float32Array(analyser.fftSize));
    analyser.getFloatTimeDomainData(buf);
    let peak = 0;
    for (const x of buf) peak = Math.max(peak, Math.abs(x));
    return Math.max(0, Math.min(1, 1 + Math.log10(peak + 1e-6) / 2.2));
  }

  startRecording() {
    if (!window.MediaRecorder) throw new Error('Dieser Browser kann nicht aufnehmen.');
    this.recDest ??= new MediaStreamAudioDestinationNode(this.ctx);
    this.limiter.connect(this.recDest);
    const mime = ['audio/webm;codecs=opus', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
    const rec = (this.recorder = new MediaRecorder(this.recDest.stream, { mimeType: mime, audioBitsPerSecond: 256000 }));
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.start(1000);
    this.recStart = Date.now();
    this.changed();
    return new Promise((resolve) => {
      rec.onstop = () => {
        this.limiter.disconnect(this.recDest);
        this.recorder = null;
        this.changed();
        resolve(new Blob(chunks, { type: rec.mimeType }));
      };
    });
  }

  stopRecording() {
    this.recorder?.stop();
  }
}
