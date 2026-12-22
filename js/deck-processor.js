// Audio-Thread: spielt einen Track mit variabler Geschwindigkeit, Scratching,
// Loops und Keylock (Tempo ändern ohne Tonhöhe zu ändern, per WSOLA).
// Alle Positionen sind hier in Samples.

const HOP = 1024; // Länge eines Keylock-Segments
const SEARCH = 400; // Suchbereich für die beste Überblendstelle
const SCRATCH_TC = 480; // Trägheit des Scratchens in Samples

// Beide Decks laufen im selben Audio-Thread. So kann Sync sample-genau rechnen.
const decks = (globalThis.__decks ??= {});

const frac = (x) => x - Math.floor(x);

class DeckProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    decks[options.processorOptions.id] = this;
    this.l = this.r = null;
    this.len = 0;
    this.pos = 0;
    this.v = 1; // aktuelle Geschwindigkeit (geglättet)
    this.rate = 1; // Zielgeschwindigkeit
    this.bend = 0;
    this.playing = false;
    this.scratch = false;
    this.target = 0;
    this.gate = 0;
    this.keylock = true;
    this.loop = null;
    this.epoch = 0;
    this.count = 0;
    this.lastL = this.lastR = this.cL = this.cR = 0;
    this.declick = false;
    this.olaL = new Float32Array(HOP);
    this.olaR = new Float32Array(HOP);
    this.hopIdx = HOP;
    this.prevEnd = -1;
    this.wasStretch = false;
    this.fade = new Float32Array(HOP);
    for (let i = 0; i < HOP; i++) this.fade[i] = 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / HOP);
    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  onMessage(m) {
    if (m.epoch !== undefined) this.epoch = m.epoch;
    switch (m.type) {
      case 'load':
        this.l = m.l;
        this.r = m.r;
        this.len = m.l.length;
        this.playing = this.scratch = false;
        this.gate = 0;
        this.loop = null;
        this.jumpTo(m.pos || 0);
        break;
      case 'unload':
        this.l = this.r = null;
        this.len = 0;
        this.playing = false;
        break;
      case 'play':
        if (!this.playing && !this.scratch) this.v = this.rate;
        this.playing = true;
        if (m.align) this.align(m.align);
        break;
      case 'pause':
        this.playing = false;
        break;
      case 'seek':
        this.jumpTo(m.pos);
        if (m.align && this.playing) this.align(m.align);
        break;
      case 'align':
        this.align(m.align);
        break;
      case 'rate':
        this.rate = m.rate;
        break;
      case 'keylock':
        this.keylock = m.on;
        break;
      case 'bend':
        this.bend = Math.max(-0.5, Math.min(0.5, this.bend + m.amount));
        break;
      case 'scratch':
        if (m.on && !this.scratch) {
          this.target = this.pos;
          if (!this.playing) this.v = 0;
        }
        this.scratch = m.on;
        break;
      case 'scratchMove':
        this.target += m.delta;
        break;
      case 'loop':
        this.loop = m.loop;
        break;
    }
  }

  jumpTo(pos) {
    this.pos = Math.min(pos, this.len);
    this.target = this.pos;
    this.declick = true;
    this.hopIdx = HOP;
    this.prevEnd = -1;
  }

  // Verschiebt die Position minimal, sodass die Beats beider Decks übereinander liegen.
  align({ other, mine, theirs }) {
    const o = decks[other];
    if (!o || !o.len || !o.playing) return;
    const pm = mine.beat / this.rate;
    const po = theirs.beat / o.rate;
    const beatM = mine.beat * Math.max(1, Math.round(po / pm));
    const beatO = theirs.beat * Math.max(1, Math.round(pm / po));
    let d = frac((o.pos - theirs.offset) / beatO) - frac((this.pos - mine.offset) / beatM);
    if (d > 0.5) d -= 1;
    if (d < -0.5) d += 1;
    if (Math.abs(d * beatM) > 32) this.jumpTo(this.pos + d * beatM);
  }

  read(buf, p) {
    const i = Math.floor(p);
    if (i < 1 || i > this.len - 3) return 0;
    const t = p - i;
    const a = buf[i - 1], b = buf[i], c = buf[i + 1], d = buf[i + 2];
    // kubische Hermite-Interpolation
    return (
      (b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))) / 32768
    );
  }

  makeGrain() {
    const { l, r, len, fade } = this;
    const ideal = Math.floor(this.pos);
    let nat = this.prevEnd < 0 ? ideal : this.prevEnd;
    let best = ideal;
    if (nat !== ideal && ideal > SEARCH && ideal < len - HOP - SEARCH && nat > 0 && nat < len - HOP) {
      let bestScore = -Infinity;
      const score = (c) => {
        let xy = 0, yy = 1;
        for (let i = 0; i < HOP; i += 8) {
          const y = l[c + i];
          xy += l[nat + i] * y;
          yy += y * y;
        }
        return xy / Math.sqrt(yy);
      };
      for (let d = -SEARCH; d <= SEARCH; d += 5) {
        const s = score(ideal + d);
        if (s > bestScore) (bestScore = s), (best = ideal + d);
      }
      const mid = best;
      for (let d = -4; d <= 4; d++) {
        const s = score(mid + d);
        if (s > bestScore) (bestScore = s), (best = mid + d);
      }
    }
    for (let i = 0; i < HOP; i++) {
      const w = fade[i], a = nat + i, b = best + i;
      const okA = a >= 0 && a < len, okB = b >= 0 && b < len;
      this.olaL[i] = ((okA ? l[a] : 0) * (1 - w) + (okB ? l[b] : 0) * w) / 32768;
      this.olaR[i] = ((okA ? r[a] : 0) * (1 - w) + (okB ? r[b] : 0) * w) / 32768;
    }
    this.prevEnd = best + HOP;
    this.hopIdx = 0;
  }

  process(_inputs, outputs) {
    const [L, R] = outputs[0];
    if (!this.len) return true;
    const n = L.length;
    for (let i = 0; i < n; i++) {
      const active = this.playing || this.scratch;
      this.gate = active ? Math.min(1, this.gate + 0.01) : Math.max(0, this.gate - 0.005);
      if (this.gate === 0) {
        this.lastL = this.lastR = this.cL = this.cR = 0;
        this.hopIdx = HOP;
        this.prevEnd = -1;
        continue;
      }
      const goal = this.scratch ? (this.target - this.pos) / SCRATCH_TC : this.rate + this.bend;
      this.v += (goal - this.v) * (this.scratch ? 0.02 : 0.004);
      this.bend *= 0.9998;

      const stretch =
        this.keylock && !this.scratch && Math.abs(this.v - goal) < 0.02 && Math.abs(this.v - 1) > 0.0005;
      if (stretch !== this.wasStretch) {
        this.wasStretch = stretch;
        this.declick = true;
        this.hopIdx = HOP;
        this.prevEnd = -1;
      }

      let sl, sr;
      if (stretch) {
        if (this.hopIdx >= HOP) this.makeGrain();
        sl = this.olaL[this.hopIdx];
        sr = this.olaR[this.hopIdx++];
      } else {
        sl = this.read(this.l, this.pos);
        sr = this.read(this.r, this.pos);
      }
      // Sprünge knackfrei machen: Differenz zum letzten Sample schnell ausblenden
      if (this.declick) {
        this.cL = this.lastL - sl;
        this.cR = this.lastR - sr;
        this.declick = false;
      }
      sl += this.cL;
      sr += this.cR;
      this.cL *= 0.985;
      this.cR *= 0.985;
      this.lastL = sl;
      this.lastR = sr;
      L[i] = sl * this.gate;
      R[i] = sr * this.gate;

      this.pos += this.v;
      const lp = this.loop;
      if (lp && !this.scratch && this.pos >= lp.end) {
        const size = lp.end - lp.start;
        this.jumpTo(lp.start + ((this.pos - lp.start) % size));
      }
      if (this.pos >= this.len && this.playing && !this.scratch) {
        this.playing = false;
        this.pos = this.len;
        this.port.postMessage({ type: 'ended' });
      }
    }
    if (++this.count % 6 === 0) {
      this.port.postMessage({
        type: 'pos',
        pos: this.pos,
        v: this.playing || this.scratch ? this.v : 0,
        time: currentTime + n / sampleRate,
        epoch: this.epoch,
      });
    }
    return true;
  }
}

registerProcessor('deck', DeckProcessor);
