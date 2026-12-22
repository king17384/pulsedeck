// node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyse } from '../js/analysis.js';
import { makeDemo, nameFromFile, parseId3 } from '../js/library.js';

const SR = 48000;

test('BPM und Beatgrid', () => {
  for (const [bpm, start] of [[128, 0.2], [123.4, 0.05], [92, 0.41], [174, 0.1]]) {
    const n = SR * 90;
    const x = new Float32Array(n);
    for (let b = 0; ; b++) {
      const s = Math.round((start + (b * 60) / bpm) * SR);
      if (s >= n) break;
      for (let i = 0; i < 6000 && s + i < n; i++) x[s + i] += Math.sin(i * 0.0072) * (1 - i / 6000) ** 2 * 0.8;
      const h = Math.round(s + (30 / bpm) * SR);
      for (let i = 0; i < 1500 && h + i < n; i++) x[h + i] += (Math.random() - 0.5) * 0.2 * (1 - i / 1500);
    }
    const a = analyse(x, x, SR);
    assert.ok(Math.abs(a.bpm - bpm) < 0.02, `${bpm} → ${a.bpm}`);
    const beat = 60 / bpm;
    let d = (a.offset - start) % beat;
    d = Math.min(Math.abs(d), beat - Math.abs(d));
    assert.ok(d < 0.012, `${bpm}: Grid um ${(d * 1000).toFixed(1)} ms daneben`);
  }
});

test('Demo-Track: Tempo und Tonart', async () => {
  const f = makeDemo({ bpm: 124, root: 55, title: 'x' });
  const pcm = new Int16Array((await f.arrayBuffer()).slice(44));
  const x = Float32Array.from(pcm, (v) => v / 32768);
  const a = analyse(x, x, 44100);
  assert.equal(a.bpm, 124);
  assert.equal(a.key.camelot, '8A'); // a-Moll
});

test('Dateinamen und ID3', () => {
  assert.deepEqual(nameFromFile('01 - Foo - Bar_Baz.mp3'), { artist: 'Foo', title: 'Bar Baz' });
  assert.deepEqual(nameFromFile('Solo.mp3'), { artist: '', title: 'Solo' });
  const frame = (id, s) => [...Buffer.from(id), 0, 0, 0, s.length + 1, 0, 0, 3, ...Buffer.from(s)];
  const body = [...frame('TIT2', 'Titel'), ...frame('TPE1', 'Wer')];
  const tag = Uint8Array.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, body.length, ...body]);
  assert.deepEqual(parseId3(tag.buffer), { title: 'Titel', artist: 'Wer' });
});

// ---- Audio-Thread mit nachgebauter Umgebung ----
async function processor() {
  let Cls;
  globalThis.AudioWorkletProcessor = class { port = { postMessage() {} }; };
  globalThis.registerProcessor = (_, c) => (Cls = c);
  globalThis.sampleRate = SR;
  globalThis.currentTime = 0;
  await import('../js/deck-processor.js?' + Math.random());
  return Cls;
}
const run = (decks, blocks) => {
  const outs = decks.map(() => new Float32Array(blocks * 128));
  for (let b = 0; b < blocks; b++)
    decks.forEach((d, k) => {
      const o = [new Float32Array(128), new Float32Array(128)];
      d.process([], [o]);
      outs[k].set(o[0], b * 128);
    });
  return outs;
};
const sine = (hz, sec) => Int16Array.from({ length: sec * SR }, (_, i) => 16000 * Math.sin((2 * Math.PI * hz * i) / SR));
const freq = (x) => {
  let c = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) c++;
  return (c * SR) / x.length;
};

test('Tempo, Keylock, Loop und Scratch', async () => {
  const P = await processor();
  const make = (id) => new P({ processorOptions: { id } });
  const d = make('A');
  const s = sine(440, 20);
  d.onMessage({ type: 'load', l: s, r: s, pos: 0 });
  d.onMessage({ type: 'rate', rate: 1.1 });
  d.onMessage({ type: 'play' });
  let [o] = run([d], 750);
  assert.ok(Math.abs(freq(o) - 440) < 4, 'Keylock hält Tonhöhe: ' + freq(o));
  assert.ok(Math.abs(d.pos - 96000 * 1.1) < 5, 'Tempo stimmt');
  let jump = 0;
  for (let i = 1; i < o.length; i++) jump = Math.max(jump, Math.abs(o[i] - o[i - 1]));
  assert.ok(jump < 0.06, 'keine Knackser: ' + jump);

  d.onMessage({ type: 'keylock', on: false });
  [o] = run([d], 750);
  assert.ok(Math.abs(freq(o) - 484) < 4, 'ohne Keylock steigt die Tonhöhe: ' + freq(o));

  d.onMessage({ type: 'seek', pos: 48000 });
  d.onMessage({ type: 'loop', loop: { start: 48000, end: 60000 } });
  run([d], 2000);
  assert.ok(d.pos >= 48000 && d.pos < 60000, 'bleibt im Loop');
  d.onMessage({ type: 'loop', loop: null });

  d.onMessage({ type: 'seek', pos: 200000 });
  d.onMessage({ type: 'scratch', on: true });
  d.onMessage({ type: 'scratchMove', delta: -20000 });
  run([d], 200);
  assert.ok(Math.abs(d.pos - 180000) < 200, 'Scratch rückwärts: ' + d.pos);
});

test('Sync legt Beats sample-genau übereinander', async () => {
  const P = await processor();
  const a = new P({ processorOptions: { id: 'A' } }), b = new P({ processorOptions: { id: 'B' } });
  const s = sine(200, 30);
  for (const d of [a, b]) d.onMessage({ type: 'load', l: s, r: s, pos: 0 });
  const ga = { beat: (60 / 124) * SR, offset: 900 }, gb = { beat: (60 / 128) * SR, offset: 5000 };
  a.onMessage({ type: 'play' });
  run([a, b], 333);
  b.onMessage({ type: 'rate', rate: 124 / 128 });
  b.onMessage({ type: 'play', align: { other: 'A', mine: gb, theirs: ga } });
  run([a, b], 3000);
  const phase = (d, g) => (((d.pos - g.offset) / g.beat) % 1 + 1) % 1;
  let diff = Math.abs(phase(a, ga) - phase(b, gb));
  diff = Math.min(diff, 1 - diff);
  assert.ok((diff * 60000) / 124 < 1, `${(diff * 60000) / 124} ms`);
});
