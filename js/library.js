// Eigene Musik: Dateien liegen lokal in IndexedDB und verlassen das Gerät nie.
import { runAnalysis } from './engine.js';

const open = () =>
  new Promise((resolve, reject) => {
    const r = indexedDB.open('pulsedeck', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('tracks', { keyPath: 'id' });
      r.result.createObjectStore('files');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

function readString(bytes, enc) {
  const name = ['iso-8859-1', 'utf-16', 'utf-16be', 'utf-8'][enc] || 'utf-8';
  return new TextDecoder(name).decode(bytes).split('\0')[0].trim();
}

// Liest Titel und Interpret aus ID3v2.3/2.4-Tags
export function parseId3(buf) {
  const b = new Uint8Array(buf);
  const out = {};
  if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33 || b[3] < 3) return out;
  const v4 = b[3] === 4;
  const safe = (i) => (b[i] << 21) | (b[i + 1] << 14) | (b[i + 2] << 7) | b[i + 3];
  const plain = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const end = Math.min(b.length, 10 + safe(6));
  let i = 10;
  if (b[5] & 0x40) i += v4 ? safe(10) : 4 + plain(10);
  while (i + 10 < end && b[i]) {
    const id = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
    const size = v4 ? safe(i + 4) : plain(i + 4);
    const field = { TIT2: 'title', TPE1: 'artist' }[id];
    if (field && size > 1 && i + 10 + size <= b.length) {
      out[field] = readString(b.subarray(i + 11, i + 10 + size), b[i + 10]);
    }
    i += 10 + size;
  }
  return out;
}

export function nameFromFile(name) {
  const base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const m = base.match(/^(?:\d+[\s.-]+)?(.+?)\s+[-–]\s+(.+)$/);
  return m ? { artist: m[1], title: m[2] } : { artist: '', title: base };
}

export class Library extends EventTarget {
  tracks = [];
  queue = [];
  busy = false;

  async init() {
    this.db = await open();
    this.tracks = await this.req('tracks', 'readonly', (s) => s.getAll());
    navigator.storage?.persist?.();
    this.queue = this.tracks.filter((t) => !t.analysed);
    this.pump();
  }

  req(store, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, mode);
      const r = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(r?.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  changed() {
    this.dispatchEvent(new Event('change'));
  }

  async add(files) {
    const list = [...files].filter(
      (f) => f.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|flac|ogg|opus|aiff?|mp4)$/i.test(f.name),
    );
    let added = 0;
    for (const file of list) {
      if (this.tracks.some((t) => t.file === file.name && t.size === file.size)) continue;
      const head = await file.slice(0, 10).arrayBuffer();
      const h = new Uint8Array(head);
      const tagSize = h[0] === 0x49 ? 10 + ((h[6] << 21) | (h[7] << 14) | (h[8] << 7) | h[9]) : 0;
      const tags = tagSize ? parseId3(await file.slice(0, tagSize).arrayBuffer()) : {};
      const guess = nameFromFile(file.name);
      const track = {
        id: globalThis.crypto.randomUUID(),
        file: file.name,
        size: file.size,
        title: tags.title || guess.title,
        artist: tags.artist || guess.artist,
        added: Date.now(),
      };
      await this.req('files', 'readwrite', (s) => s.put(file, track.id));
      await this.req('tracks', 'readwrite', (s) => s.put(track));
      this.tracks.push(track);
      this.queue.push(track);
      added++;
      this.changed();
    }
    this.pump();
    return { added, skipped: files.length - list.length, duplicate: list.length - added };
  }

  file(id) {
    return this.req('files', 'readonly', (s) => s.get(id));
  }

  async update(track, patch) {
    Object.assign(track, patch);
    if (this.tracks.includes(track)) await this.req('tracks', 'readwrite', (s) => s.put(track));
    this.changed();
  }

  async remove(track) {
    this.tracks = this.tracks.filter((t) => t !== track);
    this.queue = this.queue.filter((t) => t !== track);
    this.changed();
    await this.req('tracks', 'readwrite', (s) => s.delete(track.id));
    await this.req('files', 'readwrite', (s) => s.delete(track.id));
  }

  // Analysiert neue Tracks nacheinander im Hintergrund (22 kHz spart Speicher)
  async pump() {
    if (this.busy) return;
    this.busy = true;
    while (this.queue.length) {
      const track = this.queue.shift();
      if (track.analysed) continue;
      try {
        const blob = await this.file(track.id);
        const ctx = new OfflineAudioContext(1, 1, 22050);
        const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
        const a = await runAnalysis(buffer, { tempo: true, pcm: false });
        const patch = { duration: a.duration, analysed: true };
        // Wurde der Track inzwischen geladen, gelten dessen Werte
        if (!track.bpm) Object.assign(patch, { bpm: a.bpm, offset: a.offset, key: a.key });
        await this.update(track, patch);
      } catch {
        await this.update(track, { analysed: true, broken: true }).catch(() => {});
      }
    }
    this.busy = false;
    this.changed();
  }
}

// ---- Demo-Tracks: rein synthetisch erzeugt, damit man sofort loslegen kann ----
export function makeDemo({ bpm, root, title }) {
  const sr = 44100, bars = 40, beat = (60 / bpm) * sr;
  const n = Math.ceil(bars * 4 * beat);
  const out = new Float32Array(n);
  const add = (at, len, fn) => {
    const s = Math.round(at);
    for (let i = 0; i < len && s + i < n; i++) out[s + i] += fn(i / sr, i / len);
  };
  const tri = (x) => 4 * Math.abs((x % 1) - 0.5) - 1;
  const hz = (semi) => root * 2 ** (semi / 12);
  const prog = [0, -4, 3, -2]; // i – VI – III – VII
  const shape = [[0, 3, 7], [0, 4, 7], [0, 4, 7], [0, 4, 7]];
  for (let bar = 0; bar < bars; bar++) {
    const full = bar >= 8 && bar < 32 && !(bar >= 18 && bar < 20);
    const chord = prog[bar % 4];
    for (let q = 0; q < 4; q++) {
      const t = (bar * 4 + q) * beat;
      if (!(bar >= 18 && bar < 20))
        add(t, 0.28 * sr, (s, p) => 0.8 * Math.sin(2 * Math.PI * (48 * s + 5.5 * (1 - Math.exp(-s * 32)))) * (1 - p) ** 2);
      if (bar >= 4) add(t + beat / 2, 0.05 * sr, (_, p) => 0.16 * (Math.random() * 2 - 1) * (1 - p) ** 3);
      if (bar >= 6 && q % 2) add(t, 0.14 * sr, (_, p) => 0.22 * (Math.random() * 2 - 1) * (1 - p) ** 4);
      if (full)
        for (const o of [0.5, 0.75])
          add(t + o * beat, beat * 0.22, (s, p) => 0.3 * tri(hz(chord) * s) * (1 - p));
      if (bar >= 12 || bar < 4)
        for (const o of [0, 0.75])
          for (const c of shape[bar % 4])
            add(t + o * beat, beat * 0.6, (s, p) => 0.055 * tri(hz(chord + c) * 4 * s) * (1 - p) ** 2);
    }
  }
  const wav = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, s) => [...s].forEach((c, i) => wav.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); wav.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
  wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
  wav.setUint32(24, sr, true); wav.setUint32(28, sr * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
  str(36, 'data'); wav.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) wav.setInt16(44 + i * 2, Math.tanh(out[i]) * 30000, true);
  return new File([wav.buffer], `PulseDeck - ${title}.wav`, { type: 'audio/wav' });
}
