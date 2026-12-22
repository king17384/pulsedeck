// Zentrale Liste aller Bedienelemente. Oberfläche, Tastatur und DJ-Pult
// steuern die App ausschließlich über diese Aktionen.
//   button: press(down), lit()      range: get(), set(0..1)      jog/turn: move(ticks)

export function createActions(engine, sampler, ui) {
  const all = new Map();
  const add = (id, group, label, def) => all.set(id, { id, group, label, ...def });
  const tap = (fn, lit) => ({ type: 'button', press: (down) => down && fn(), lit });
  const JOG = 1.8 / 720; // Sekunden pro Tick: 33⅓ U/min, 720 Ticks pro Umdrehung

  for (const d of Object.values(engine.decks)) {
    const g = `Deck ${d.id}`;
    const a = (id, label, def) => add(`${d.id}.${id}`, g, label, def);
    a('play', 'Play / Pause', tap(() => d.toggle(), () => d.playing));
    a('cue', 'Cue', { type: 'button', press: (down) => d.cueButton(down), lit: () => !!d.track && !d.playing });
    a('sync', 'Sync', tap(() => d.sync(), () => d.synced));
    a('pfl', 'Kopfhörer (Vorhören)', tap(() => d.setPfl(!d.pfl), () => d.pfl));
    a('keylock', 'Keylock', tap(() => d.setKeylock(!d.keylock), () => d.keylock));
    a('range', 'Tempo-Bereich', tap(() => d.cycleRange()));
    a('tempo', 'Tempo', { type: 'range', get: () => d.tempo, set: (v) => d.setTempo(v) });
    a('start', 'Zum Anfang', tap(() => d.seek(0)));
    a('loopIn', 'Loop In', tap(() => d.loopIn(), () => !!d.loop));
    a('loopOut', 'Loop Out', tap(() => d.loopOut(), () => !!d.loop?.on));
    a('loop', 'Loop an/aus', tap(() => d.loopToggle(), () => !!d.loop?.on));
    a('loopHalf', 'Loop halbieren', tap(() => d.loopScale(0.5)));
    a('loopDouble', 'Loop verdoppeln', tap(() => d.loopScale(2)));
    for (const [id, label] of [
      ['volume', 'Lautstärke'], ['trim', 'Gain'], ['high', 'EQ Höhen'], ['mid', 'EQ Mitten'],
      ['low', 'EQ Bässe'], ['filter', 'Filter'],
    ])
      a(id, label, { type: 'range', get: () => d.values[id], set: (v) => d.setValue(id, v) });
    a('fx', 'Effekt an/aus', tap(() => d.setFx({ on: !d.fxOn }), () => d.fxOn));
    a('fxAmount', 'Effekt-Stärke', { type: 'range', get: () => d.fxAmount, set: (v) => d.setFx({ amount: v }) });
    a('jogTouch', 'Jogwheel berühren', { type: 'button', press: (down) => d.jogTouch(down), lit: () => d.scratching });
    a('jogScratch', 'Jogwheel drehen (Scratch)', { type: 'turn', move: (n) => d.jogMove(n * JOG) });
    a('jogBend', 'Jogwheel drehen (Pitch Bend)', { type: 'turn', move: (n) => d.jogBend(n * JOG) });
    a('jogSearch', 'Jogwheel drehen (Spulen)', { type: 'turn', move: (n) => d.seek(d.position() + n * 0.15) });
    a('load', 'Track laden', tap(() => ui.loadSelected(d.id)));
    for (let i = 0; i < 8; i++) {
      a(`hot${i + 1}`, `Hot Cue ${i + 1}`, tap(() => d.hotCue(i), () => d.hot[i] !== null));
      a(`hotClear${i + 1}`, `Hot Cue ${i + 1} löschen`, tap(() => d.clearHot(i)));
    }
    for (const b of [0.25, 0.5, 1, 2, 4, 8, 16, 32])
      a(`beatLoop${b}`, `Beat-Loop ${b}`, tap(() => d.beatLoop(b), () => !!d.loop?.on && d.loop.beats === b));
    for (const b of [-1, 1, -4, 4, -8, 8, -32, 32])
      a(`jump${b}`, `Beat-Sprung ${b > 0 ? '+' : ''}${b}`, tap(() => d.beatJump(b)));
  }
  const range = (get, set) => ({ type: 'range', get, set });
  add('xfader', 'Mixer', 'Crossfader', range(() => engine.xfader, (v) => engine.setXfader(v)));
  add('master', 'Mixer', 'Master-Lautstärke', range(() => engine.masterVol, (v) => engine.setMaster(v)));
  add('phones', 'Mixer', 'Kopfhörer-Lautstärke', range(() => engine.phonesVol, (v) => engine.setPhones({ vol: v })));
  add('phonesMix', 'Mixer', 'Kopfhörer Cue/Master', range(() => engine.phonesMix, (v) => engine.setPhones({ mix: v })));
  add('browse', 'Musik', 'Liste blättern', { type: 'turn', move: (n) => ui.moveSelection(Math.sign(n)) });
  add('samplerVol', 'Sampler', 'Sampler-Lautstärke', range(() => sampler.volume, (v) => sampler.setVolume(v)));
  sampler.names.forEach((name, i) =>
    add(`sample${i + 1}`, 'Sampler', name, tap(() => sampler.play(i), () => !!sampler.live[i])),
  );
  return all;
}
