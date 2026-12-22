// DJ-Pult per Web MIDI: fertige Belegung für Pioneer DDJ-400 / DDJ-FLX4,
// Lernmodus für alle anderen Controller, LED-Rückmeldung.

const hex = (n) => n.toString(16).padStart(2, '0');
const key = (status, data) => hex(status) + hex(data);

function pioneerMap() {
  const m = {};
  ['A', 'B'].forEach((d, i) => {
    const note = (data, id) => (m[key(0x90 + i, data)] = `${d}.${id}`);
    const cc = (data, id) => (m[key(0xb0 + i, data)] = `${d}.${id}`);
    note(0x0b, 'play'); note(0x0c, 'cue'); note(0x48, 'start'); note(0x58, 'sync'); note(0x60, 'range');
    note(0x10, 'loopIn'); note(0x11, 'loopOut'); note(0x4d, 'loop'); note(0x51, 'loopHalf'); note(0x53, 'loopDouble');
    note(0x54, 'pfl'); note(0x36, 'jogTouch');
    cc(0x22, 'jogScratch'); cc(0x23, 'jogBend'); cc(0x21, 'jogBend'); cc(0x29, 'jogSearch');
    cc(0x00, 'tempo'); cc(0x04, 'trim'); cc(0x07, 'high'); cc(0x0b, 'mid'); cc(0x0f, 'low'); cc(0x13, 'volume');
    m[key(0xb6, 0x17 + i)] = `${d}.filter`;
    m[key(0x96, 0x46 + i)] = `${d}.load`;
    const pads = 0x97 + i * 2;
    for (let p = 0; p < 8; p++) {
      m[key(pads, p)] = `${d}.hot${p + 1}`;
      m[key(pads + 1, p)] = `${d}.hotClear${p + 1}`;
      m[key(pads, 0x20 + p)] = `${d}.jump${[-1, 1, -4, 4, -8, 8, -32, 32][p]}`;
      m[key(pads, 0x60 + p)] = `${d}.beatLoop${[0.25, 0.5, 1, 2, 4, 8, 16, 32][p]}`;
      m[key(pads, 0x30 + p)] = `sample${p + 1}`;
    }
  });
  m[key(0xb6, 0x1f)] = 'xfader';
  m[key(0xb6, 0x40)] = 'browse';
  return m;
}

const isPioneer = (name) => /DDJ-?(400|FLX4)/i.test(name);

export class Midi extends EventTarget {
  devices = [];
  learnId = null;
  lsb = {};
  hw = {};
  ledState = {};
  last = '';

  constructor(actions) {
    super();
    this.actions = actions;
    this.maps = JSON.parse(localStorage.getItem('midiMaps') || '{}');
  }

  get supported() {
    return !!navigator.requestMIDIAccess;
  }

  async connect() {
    if (!this.supported) throw new Error('Dieser Browser unterstützt kein MIDI.');
    this.access ??= await navigator.requestMIDIAccess({ sysex: false });
    this.access.onstatechange = () => this.scan();
    this.scan();
  }

  scan() {
    this.devices = [...this.access.inputs.values()].filter((i) => i.state === 'connected');
    for (const input of this.devices) input.onmidimessage = (e) => this.onMessage(input.name || 'MIDI', e.data);
    this.outputs = [...this.access.outputs.values()].filter((o) => o.state === 'connected');
    this.ledState = {};
    this.updateLeds();
    this.dispatchEvent(new Event('change'));
  }

  mapFor(name) {
    return (this.cache ??= {})[name] ??= { ...(isPioneer(name) ? pioneerMap() : {}), ...this.maps[name] };
  }

  mappingsOf(id) {
    return this.devices.flatMap((d) =>
      Object.entries(this.mapFor(d.name)).filter(([, v]) => v === id).map(([k]) => k),
    );
  }

  learn(id) {
    this.learnId = this.learnId === id ? null : id;
    this.dispatchEvent(new Event('change'));
  }

  store(name, k, id) {
    (this.maps[name] ??= {})[k] = id;
    localStorage.setItem('midiMaps', JSON.stringify(this.maps));
    this.cache = {};
  }

  clear(id) {
    for (const d of this.devices)
      for (const [k, v] of Object.entries(this.mapFor(d.name))) if (v === id) this.store(d.name, k, null);
    this.dispatchEvent(new Event('change'));
  }

  reset() {
    this.maps = {};
    this.cache = {};
    localStorage.removeItem('midiMaps');
    this.dispatchEvent(new Event('change'));
  }

  onMessage(name, data) {
    let [status, d1, v = 0] = data;
    const kind = status & 0xf0;
    if (kind === 0x80) { status += 0x10; v = 0; } // Note Off
    else if (kind !== 0x90 && kind !== 0xb0 && kind !== 0xe0) return;
    if (kind === 0xe0) { v = ((v << 7) | d1) / 16383; d1 = 0; } // Pitch Bend als 14-Bit-Regler
    const k = key(status, d1);
    this.last = `${name}: ${k.toUpperCase()} = ${kind === 0xe0 ? v.toFixed(2) : v}`;
    this.dispatchEvent(new Event('activity'));

    const map = this.mapFor(name);
    if (this.learnId) {
      const wantsNote = this.actions.get(this.learnId).type === 'button';
      if (kind === 0x80 || (kind === 0x90 && !v) || (!wantsNote && kind === 0x90)) return;
      this.store(name, k, this.learnId);
      this.learnId = null;
      this.dispatchEvent(new Event('change'));
      return;
    }

    let id = map[k];
    if (!id && kind === 0xb0 && d1 >= 32 && d1 < 64) {
      // Feinwert (LSB) eines 14-Bit-Reglers
      const msb = key(status, d1 - 32);
      if (this.actions.get(map[msb])?.type === 'range') {
        this.lsb[name + msb] = v;
        if (this.hw[name + msb]) this.applyRange(name + msb, map[msb], (this.hw[name + msb].msb << 7 | v) / 16383);
      }
      return;
    }
    const action = this.actions.get(id);
    if (!action) return;
    if (action.type === 'button') action.press(v > (kind === 0xb0 ? 63 : 0));
    else if (action.type === 'turn') {
      // Relativ-Regler: Mitte 64 oder Zweierkomplement (1 = vor, 127 = zurück)
      const n = v >= 32 && v <= 96 ? v - 64 : v < 32 ? v : v - 128;
      if (n) action.move(n);
    } else if (kind === 0xe0) this.applyRange(name + k, id, v);
    else {
      const low = this.lsb[name + k];
      (this.hw[name + k] ??= {}).msb = v;
      this.applyRange(name + k, id, low === undefined ? v / 127 : ((v << 7) | low) / 16383);
    }
  }

  // Abholfunktion: Wurde der Wert in der App geändert (z. B. durch Sync), greift der
  // Regler am Pult erst wieder, wenn er den aktuellen Wert erreicht. So springt nichts.
  applyRange(slot, id, v) {
    const action = this.actions.get(id);
    const hw = (this.hw[slot] ??= {});
    const cur = action.get(), prev = hw.v;
    hw.v = v;
    if (prev !== undefined && Math.abs(cur - prev) > 0.03 && Math.abs(v - cur) > 0.03 && (prev - cur) * (v - cur) > 0) return;
    action.set(v);
    hw.v = v;
  }

  updateLeds() {
    for (const out of this.outputs || []) {
      if (!this.devices.some((d) => d.name === out.name)) continue;
      for (const [k, id] of Object.entries(this.mapFor(out.name))) {
        const status = parseInt(k.slice(0, 2), 16);
        const action = this.actions.get(id);
        if ((status & 0xf0) !== 0x90 || !action?.lit || id.endsWith('jogTouch')) continue;
        const on = action.lit() ? 127 : 0;
        if (this.ledState[out.name + k] === on) continue;
        this.ledState[out.name + k] = on;
        try { out.send([status, parseInt(k.slice(2), 16), on]); } catch {}
      }
    }
  }
}
