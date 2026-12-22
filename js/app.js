import { Engine } from './engine.js';
import { Library, makeDemo } from './library.js';
import { Sampler } from './sampler.js';
import { Midi } from './midi.js';
import { Spotify } from './spotify.js';
import { createActions } from './actions.js';
import { h, icon, actionButton, rangeControl, drawWave, drawOverview, time, CUE_COLORS } from './ui.js';

const $ = (id) => document.getElementById(id);
const engine = new Engine();
const library = new Library();
const spotify = new Spotify();
const refreshers = []; // Elemente, die sich bei jeder Zustandsänderung aktualisieren
let actions, midi, sampler;

const live = (el) => (refreshers.push(el), el);
const btn = (id, content, cls) => live(actionButton(actions.get(id), content ?? actions.get(id).label, cls));
const ctl = (id, kind, label, def) => live(rangeControl(actions.get(id), kind, label, def));

function toast(text, bad = false) {
  const el = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, text);
  $('toasts').append(el);
  setTimeout(() => el.remove(), bad ? 7000 : 3500);
}
const guard = (p) => Promise.resolve(p).catch((e) => toast(e.message || String(e), true));

// ======================== Decks ========================
const PAD_MODES = { hot: 'HOTCUES', loop: 'LOOPS', jump: 'SPRUNG', grid: 'GRID' };

function buildDeck(deck) {
  const D = deck.id;
  const title = h('div', { class: 'title' }), artist = h('div', { class: 'artist' });
  const bpm = h('b'), key = h('span', { class: 'key' }), elapsed = h('span'), remain = h('span');
  const overview = h('canvas', { class: 'overview' });
  const seekTo = (e) => {
    const r = overview.getBoundingClientRect();
    deck.seek(((e.clientX - r.left) / r.width) * deck.duration);
  };
  overview.addEventListener('pointerdown', seekTo);
  const head = h('header', { class: 'deck-head' },
    h('div', { class: 'badge' }, D),
    h('div', { class: 'meta' }, title, artist),
    h('div', { class: 'nums' }, h('div', {}, bpm, h('small', {}, ' BPM'), key), h('div', { class: 'times' }, elapsed, remain)),
    overview);

  // Effekte
  const fxSel = h('select', { 'aria-label': `Effekt Deck ${D}`, onchange: () => deck.setFx({ type: fxSel.value }) },
    h('option', { value: 'echo' }, 'ECHO'), h('option', { value: 'reverb' }, 'REVERB'), h('option', { value: 'flanger' }, 'FLANGER'));
  const fx = h('section', { class: 'grp fx' }, h('h3', {}, 'FX'),
    h('div', { class: 'row' }, fxSel, ctl(`${D}.fxAmount`, 'knob', 'STÄRKE'), btn(`${D}.fx`, 'AN', 'key')));

  // Pads
  let mode = 'hot', clearing = false, taps = [];
  const pads = h('div', { class: 'pads' });
  const tabs = h('div', { class: 'tabs' });
  const clr = h('button', { type: 'button', class: 'clr', title: 'Hot Cue löschen: erst hier, dann auf das Pad tippen', onclick: () => { clearing = !clearing; refresh(); } }, 'LÖSCHEN');
  const beatLen = () => 60 / deck.bpm;
  const gridPads = [
    ['BPM ÷2', () => deck.setGrid(deck.bpm / 2, deck.offset)],
    ['BPM ×2', () => deck.setGrid(deck.bpm * 2, deck.offset)],
    ['BPM −', () => deck.setGrid(deck.bpm - 0.05, deck.offset)],
    ['BPM +', () => deck.setGrid(deck.bpm + 0.05, deck.offset)],
    ['◀ GRID', () => deck.setGrid(deck.bpm, deck.offset - 0.005)],
    ['GRID ▶', () => deck.setGrid(deck.bpm, deck.offset + 0.005)],
    ['BEAT HIER', () => deck.setGrid(deck.bpm || 120, deck.position())],
    ['TAP', () => {
      const now = deck.position();
      if (taps.length && (now - taps.at(-1) > 2 || now < taps.at(-1))) taps = [];
      taps.push(now);
      if (taps.length >= 4) deck.setGrid((60 * (taps.length - 1)) / (now - taps[0]), taps[0]);
    }],
  ];
  const buildPads = () => {
    for (const c of pads.children) if (refreshers.includes(c)) refreshers.splice(refreshers.indexOf(c), 1);
    pads.replaceChildren(...Array.from({ length: 8 }, (_, i) => {
      if (mode === 'hot') {
        const base = actions.get(`${D}.hot${i + 1}`);
        const el = live(actionButton({
          ...base,
          press: (down) => {
            if (clearing && down) { clearing = false; deck.clearHot(i); } else base.press(down);
          },
        }, '', 'pad hot'));
        el.style.setProperty('--c', CUE_COLORS[i]);
        const inner = el.refresh;
        el.refresh = () => {
          inner();
          el.replaceChildren(h('b', {}, i + 1), h('small', {}, deck.hot[i] === null ? '+' : time(deck.hot[i])));
        };
        el.refresh();
        return el;
      }
      if (mode === 'grid')
        return actionButton({ label: gridPads[i][0], press: (d) => d && deck.track && gridPads[i][1]() }, gridPads[i][0], 'pad');
      const b = mode === 'loop' ? [0.25, 0.5, 1, 2, 4, 8, 16, 32][i] : [-1, 1, -4, 4, -8, 8, -32, 32][i];
      const label = mode === 'loop' ? { 0.25: '1/4', 0.5: '1/2' }[b] || String(b) : (b > 0 ? '+' : '−') + Math.abs(b);
      return btn(`${D}.${mode === 'loop' ? 'beatLoop' : 'jump'}${b}`, label, 'pad');
    }));
    tabs.replaceChildren(...Object.entries(PAD_MODES).map(([m, t]) =>
      h('button', { type: 'button', class: m === mode ? 'on' : '', onclick: () => { mode = m; clearing = false; buildPads(); refresh(); } }, t)));
    clr.hidden = mode !== 'hot';
  };
  const padSec = h('section', { class: 'grp' }, h('h3', {}, 'PADS', clr), tabs, pads);

  // Loop
  const size = btn(`${D}.loop`, '4', 'key size');
  const loop = h('section', { class: 'grp loop' }, h('h3', {}, 'LOOP'), h('div', { class: 'row' },
    btn(`${D}.loopIn`, 'IN', 'key'), btn(`${D}.loopOut`, 'AUS', 'key'),
    btn(`${D}.loopHalf`, icon('left'), 'key'), size, btn(`${D}.loopDouble`, icon('right'), 'key')));

  // Plattenteller
  const disc = h('div', { class: 'disc' }, h('div', { class: 'label' }, h('b', {}, D), h('i')));
  const platter = h('div', { class: 'platter', role: 'img', 'aria-label': `Plattenteller Deck ${D}: innen scratchen, außen anschieben` },
    disc, h('div', { class: 'arm' }, h('i')));
  let grab = null;
  const angle = (e) => {
    const r = platter.getBoundingClientRect();
    return [Math.atan2(e.clientY - r.top - r.height / 2, e.clientX - r.left - r.width / 2),
      Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2) / (r.width / 2)];
  };
  platter.addEventListener('pointerdown', (e) => {
    if (e.button || grab || !deck.track) return;
    e.preventDefault();
    platter.setPointerCapture(e.pointerId);
    const [a, dist] = angle(e);
    grab = { id: e.pointerId, a, scratch: dist < 0.86 };
    if (grab.scratch) deck.jogTouch(true);
  });
  platter.addEventListener('pointermove', (e) => {
    if (grab?.id !== e.pointerId) return;
    const [a] = angle(e);
    let d = a - grab.a;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    grab.a = a;
    const sec = (d / (2 * Math.PI)) * 1.8;
    grab.scratch ? deck.jogMove(sec) : deck.jogBend(sec);
  });
  for (const t of ['pointerup', 'pointercancel']) platter.addEventListener(t, (e) => {
    if (grab?.id !== e.pointerId) return;
    if (grab.scratch) deck.jogTouch(false);
    grab = null;
  });

  const pct = btn(`${D}.range`, '', 'pct');
  const tempo = h('div', { class: 'tempo' }, pct, ctl(`${D}.tempo`, 'tempo'), btn(`${D}.keylock`, icon('lock'), 'key small'));
  const transport = h('div', { class: 'transport' },
    btn(`${D}.cue`, 'CUE', 'key cue'), btn(`${D}.play`, icon('playpause'), 'key play'), btn(`${D}.sync`, 'SYNC', 'key'));

  const root = $('deck' + D);
  root.append(h('div', { class: 'deck-in' }, head,
    h('div', { class: 'deck-body' },
      h('div', { class: 'left' }, fx, padSec, loop),
      h('div', { class: 'plate' }, platter, transport), tempo)));

  // Dateien oder Listeneinträge auf das Deck ziehen
  root.addEventListener('dragover', (e) => { e.preventDefault(); root.classList.add('drop'); });
  root.addEventListener('dragleave', (e) => { if (!root.contains(e.relatedTarget)) root.classList.remove('drop'); });
  root.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    root.classList.remove('drop');
    const id = e.dataTransfer.getData('text/x-track');
    if (id) loadTrack(library.tracks.find((t) => t.id === id), D);
    else if (e.dataTransfer.files.length) {
      const f = e.dataTransfer.files[0];
      guard(importFiles(e.dataTransfer.files).then(() => loadTrack(library.tracks.find((t) => t.file === f.name && t.size === f.size), D)));
    }
  });

  buildPads();
  live({ refresh() {
    title.textContent = deck.loading ? 'Wird geladen …' : deck.track?.title || 'Track auf das Deck ziehen';
    artist.textContent = deck.track?.artist || '';
    bpm.textContent = deck.bpm ? (deck.bpm * deck.rate).toFixed(1) : '--';
    key.textContent = deck.key?.camelot || '';
    key.style.color = keyColor(deck.key);
    pct.textContent = `${deck.rate >= 1 ? '+' : '−'}${Math.abs((deck.rate - 1) * 100).toFixed(1)}%`;
    pct.title = `Tempo-Bereich ±${deck.range * 100}% (tippen zum Ändern)`;
    const b = deck.loop?.beats || deck.loopBeats;
    size.textContent = b >= 1 ? b : `1/${1 / b}`;
    clr.classList.toggle('on', clearing);
    fxSel.value = deck.fxType;
    root.classList.toggle('empty', !deck.track);
  } });

  return () => {
    const p = deck.position();
    disc.style.transform = `rotate(${((p / 1.8) * 360) % 360}deg)`;
    const el = time(p), re = '-' + time(deck.duration - p);
    if (elapsed.textContent !== el) elapsed.textContent = el;
    if (remain.textContent !== re) remain.textContent = re;
    remain.classList.toggle('warn', deck.playing && deck.duration - p < 30);
    drawOverview(overview, deck);
  };
}

// ======================== Mixer ========================
function buildMixer() {
  const meter = () => h('div', { class: 'meter' }, h('i'));
  const mA = meter(), mB = meter();
  const eq = (D) => h('div', { class: 'eq' },
    ctl(`${D}.high`, 'knob', 'HIGH'), ctl(`${D}.mid`, 'knob', 'MID'), ctl(`${D}.low`, 'knob', 'LOW'), ctl(`${D}.filter`, 'knob', 'FILTER'));
  const channel = (D) => h('div', { class: `chan ${D}` },
    ctl(`${D}.trim`, 'knob', 'GAIN'), ctl(`${D}.volume`, 'v', null, 1), btn(`${D}.pfl`, icon('phones'), 'key pfl'));
  $('mixer').append(
    h('div', { class: 'mix-top' }, eq('A'), channel('A'), h('div', { class: 'meters' }, mA, mB), channel('B'), eq('B')),
    h('div', { class: 'xf' }, h('b', { class: 'a' }, 'A'), ctl('xfader', 'h'), h('b', { class: 'b' }, 'B')),
    h('div', { class: 'outs' }, ctl('master', 'knob', 'MASTER', 0.8), ctl('phones', 'knob', 'KOPFHÖRER', 0.7), ctl('phonesMix', 'knob', 'CUE/MIX', 0)));
  return () => {
    mA.firstChild.style.transform = `scaleY(${1 - engine.decks.A.level()})`;
    mB.firstChild.style.transform = `scaleY(${1 - engine.decks.B.level()})`;
  };
}

function buildSampler() {
  const pads = sampler.names.map((name, i) => {
    const peaks = sampler.peaks(i, 40);
    const wave = h('span', { class: 'mini' }, peaks.map((p) => h('i', { style: `height:${Math.max(4, p * 100)}%` })));
    return btn(`sample${i + 1}`, [wave, h('b', {}, name)], 'sample');
  });
  $('sampler').append(h('header', {}, h('h2', {}, 'SAMPLER'), ctl('samplerVol', 'knob', '', 0.77)), h('div', { class: 'samples' }, pads));
}

// ======================== Musikliste ========================
const view = { source: 'local', q: '', sort: 'added', dir: -1, sel: null, rows: [], sp: [], next: null, loading: false, token: 0 };

const keyColor = (k) => (k ? `hsl(${(parseInt(k.camelot) * 30 + 180) % 360} 80% 68%)` : '');
// Harmonisch passend: gleiche Zahl oder ein Schritt auf dem Camelot-Rad
function keyFits(k) {
  const ref = Object.values(engine.decks).find((d) => d.playing && d.key)?.key;
  if (!ref || !k) return false;
  const [n, m] = [parseInt(ref.camelot), parseInt(k.camelot)];
  const step = Math.min((n - m + 12) % 12, (m - n + 12) % 12);
  return step === 0 || (step === 1 && ref.camelot.at(-1) === k.camelot.at(-1));
}

let listTimer;
const refreshList = () => (listTimer ??= setTimeout(() => ((listTimer = null), renderList()), 60));

function renderSources() {
  const item = (source, name, ic, cls = '') =>
    h('button', { type: 'button', class: `src ${cls} ${view.source === source ? 'on' : ''}`, onclick: () => openSource(source) }, icon(ic), h('span', {}, name));
  $('sources').replaceChildren(
    h('h2', {}, 'BIBLIOTHEK'), item('local', 'Alle Titel', 'music'),
    h('h2', { class: 'sp' }, 'SPOTIFY'),
    ...(spotify.connected
      ? [item('sp:search', 'Suche', 'search', 'sp'), item('sp:liked', 'Lieblingssongs', 'heart', 'sp'),
        ...spotify.playlists.map((p) => item('sp:' + p.id, p.name, 'music', 'sp'))]
      : [h('button', { type: 'button', class: 'src sp', onclick: () => openSettings('set-spotify') }, icon('music'), h('span', {}, 'Konto verknüpfen'))]));
}

async function openSource(source) {
  Object.assign(view, { source, q: '', sp: [], next: null, loading: false, token: view.token + 1 });
  $('search').value = '';
  renderSources();
  renderList();
  if (source === 'sp:search') $('search').focus();
  else if (source !== 'local') await fetchSpotify(source === 'sp:liked' ? { kind: 'liked' } : { kind: 'playlist', id: source.slice(3) });
}

async function fetchSpotify(src) {
  const token = src.next ? view.token : ++view.token;
  view.loading = true;
  if (!src.next) view.sp = [];
  renderList();
  try {
    const { list, next } = await spotify.tracks(src);
    if (token !== view.token) return;
    view.sp.push(...list);
    view.next = next;
  } catch (e) {
    if (token === view.token) toast(e.message, true);
  }
  if (token === view.token) { view.loading = false; renderList(); }
}

const COLS = [['title', 'Titel'], ['artist', 'Interpret'], ['bpm', 'BPM'], ['key', 'Tonart'], ['duration', 'Zeit']];

function renderList() {
  const local = view.source === 'local';
  $('list').classList.toggle('spotify', !local);
  $('localTools').hidden = !local;
  $('search').placeholder = local ? 'Titel oder Interpret suchen' : view.source === 'sp:search' ? 'Spotify durchsuchen' : 'In dieser Liste filtern';
  $('count').textContent = local
    ? `${library.tracks.length} Titel` + (library.busy ? `, ${library.queue.length + 1} in Analyse` : '')
    : `${view.sp.length} Titel`;
  const q = view.q.toLowerCase();
  const match = (t) => !q || view.source === 'sp:search' || `${t.artist} ${t.title}`.toLowerCase().includes(q);
  let rows = (local ? library.tracks : view.sp).filter(match);
  if (local) {
    const val = (t) => (view.sort === 'key' ? parseInt(t.key?.camelot) || 99 : t[view.sort] ?? '');
    rows = rows.toSorted((a, b) => {
      const x = val(a), y = val(b);
      return view.dir * (typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y, 'de') : (x || 0) - (y || 0));
    });
  }
  view.rows = rows;

  const headCells = COLS.map(([k, name]) =>
    h('th', { class: 'c-' + k, 'aria-sort': local && view.sort === k ? (view.dir > 0 ? 'ascending' : 'descending') : undefined },
      local
        ? h('button', { type: 'button', onclick: () => { view.dir = view.sort === k ? -view.dir : 1; view.sort = k; renderList(); } },
          name, view.sort === k ? (view.dir > 0 ? ' ▲' : ' ▼') : '')
        : name));
  $('thead').replaceChildren(h('tr', {}, h('th', { class: 'c-load' }, local ? 'Laden' : ''), headCells, h('th', { class: 'c-del' })));
  $('tbody').replaceChildren(...rows.slice(0, 500).map((t, i) => (local ? localRow(t) : spotifyRow(t, i))));

  const empty = $('empty');
  empty.hidden = rows.length > 0;
  if (!rows.length)
    empty.replaceChildren(...(view.loading ? ['Wird geladen …'] : local
      ? library.tracks.length ? ['Kein Titel gefunden.'] : [
        h('p', {}, 'Noch keine Musik. Füge eigene Dateien hinzu (MP3, M4A, WAV, FLAC) oder starte mit zwei Demo-Tracks.'),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'key wide', onclick: pickFiles }, 'Musik hinzufügen'),
          h('button', { type: 'button', class: 'key wide', onclick: addDemos }, 'Demo-Tracks laden'))]
      : [view.source === 'sp:search' ? 'Suchbegriff eingeben und Enter drücken.' : 'Keine Titel verfügbar.']));
  $('more').replaceChildren(...(view.next && !local
    ? [h('button', { type: 'button', class: 'key wide', disabled: view.loading, onclick: () => fetchSpotify({ next: view.next }) }, 'Mehr laden')]
    : rows.length > 500 ? [`500 von ${rows.length} angezeigt. Nutze die Suche.`] : []));
}

function localRow(t) {
  const loaded = Object.values(engine.decks).filter((d) => d.track === t).map((d) => d.id);
  const row = h('tr', {
    class: `${view.sel === t.id ? 'sel' : ''} ${loaded.length ? 'loaded' : ''}`, draggable: true, 'data-id': t.id,
    onclick: () => { view.sel = t.id; markSelection(); },
    ondblclick: () => loadTrack(t, freeDeck()),
    ondragstart: (e) => { e.dataTransfer.setData('text/x-track', t.id); e.dataTransfer.effectAllowed = 'copy'; },
  },
  h('td', { class: 'c-load' }, ['A', 'B'].map((D) =>
    h('button', { type: 'button', class: `ld ${D} ${loaded.includes(D) ? 'on' : ''}`, title: `Auf Deck ${D} laden`, onclick: (e) => { e.stopPropagation(); loadTrack(t, D); } }, D))),
  h('td', { class: 'c-title' }, t.title, t.broken && h('em', {}, ' (nicht lesbar)'), h('small', { class: 'sub' }, t.artist)),
  h('td', { class: 'c-artist' }, t.artist),
  h('td', { class: 'c-bpm' }, t.bpm ? t.bpm.toFixed(1) : t.analysed ? '–' : '…'),
  h('td', { class: 'c-key' + (keyFits(t.key) ? ' fits' : ''), style: `color:${keyColor(t.key)}`, title: t.key ? t.key.name + (keyFits(t.key) ? ', passt zum laufenden Track' : '') : '' }, t.key?.camelot || ''),
  h('td', { class: 'c-duration' }, t.duration ? time(t.duration) : ''),
  h('td', { class: 'c-del' }, h('button', {
    type: 'button', class: 'del', title: 'Aus der App entfernen', 'aria-label': `${t.title} entfernen`,
    onclick: (e) => { e.stopPropagation(); if (confirm(`„${t.title}“ aus PulseDeck entfernen? Die Originaldatei bleibt erhalten.`)) guard(library.remove(t)); },
  }, icon('trash'))));
  return row;
}

function spotifyRow(t, i) {
  const playing = spotify.state?.track_window?.current_track?.uri === t.uri;
  const play = () => guard(spotify.play(view.rows, i));
  return h('tr', { class: playing ? 'loaded' : '', ondblclick: play },
    h('td', { class: 'c-load' }, h('button', { type: 'button', class: 'ld S', title: 'In Spotify abspielen', 'aria-label': `${t.title} abspielen`, onclick: play }, icon('play')),
      t.cover && h('img', { src: t.cover, alt: '', loading: 'lazy' })),
    h('td', { class: 'c-title' }, t.title, h('small', { class: 'sub' }, t.artist)), h('td', { class: 'c-artist' }, t.artist),
    h('td', { class: 'c-bpm' }), h('td', { class: 'c-key' }), h('td', { class: 'c-duration' }, time(t.duration)),
    h('td', { class: 'c-del' }, t.link && h('a', { href: t.link, target: '_blank', rel: 'noopener', title: 'In Spotify öffnen' }, '↗')));
}

function markSelection() {
  for (const r of $('tbody').children) r.classList.toggle('sel', r.dataset.id === view.sel);
}
const freeDeck = () => (engine.decks.A.playing || (engine.decks.A.track && !engine.decks.B.track && !engine.decks.B.playing) ? 'B' : 'A');

const ui = {
  moveSelection(n) {
    if (view.source !== 'local' || !view.rows.length) return;
    const i = view.rows.findIndex((t) => t.id === view.sel);
    view.sel = view.rows[Math.max(0, Math.min(view.rows.length - 1, i + n))].id;
    markSelection();
    $('tbody').querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  },
  loadSelected(D) {
    const t = library.tracks.find((x) => x.id === view.sel);
    t ? loadTrack(t, D) : toast('Erst einen Titel in der Liste auswählen.');
  },
};

async function loadTrack(track, D) {
  if (!track) return;
  engine.resume();
  try {
    const blob = await library.file(track.id);
    if (!blob) throw new Error('Datei nicht gefunden. Bitte erneut hinzufügen.');
    const info = await engine.decks[D].load(track, blob);
    if (info) await library.update(track, { ...info, analysed: true, broken: false });
  } catch (e) {
    toast(e.name === 'EncodingError' ? `„${track.title}“ kann dieser Browser nicht lesen (Format oder Kopierschutz).` : e.message, true);
  }
}

async function importFiles(files) {
  try {
    const { added, skipped, duplicate } = await library.add(files);
    toast([added && `${added} Titel hinzugefügt`, duplicate && `${duplicate} schon vorhanden`, skipped && `${skipped} keine Audiodatei`].filter(Boolean).join(', ') || 'Keine Audiodateien gefunden');
  } catch (e) {
    throw e.name === 'QuotaExceededError' ? new Error('Der Speicher für diese App ist voll. Entferne Titel oder schaffe Platz.') : e;
  }
}
const pickFiles = () => $('files').click();
async function addDemos() {
  toast('Demo-Tracks werden erzeugt …');
  await new Promise((r) => setTimeout(r, 30));
  guard(importFiles([makeDemo({ bpm: 124, root: 55, title: 'Demo Nachtfahrt' }), makeDemo({ bpm: 128, root: 41.2, title: 'Demo Neonregen' })]));
}

// ======================== Spotify-Leiste ========================
function renderSpotifyBar() {
  const s = spotify.state, t = s?.track_window?.current_track;
  const bar = $('spbar');
  bar.hidden = !t;
  if (!t) return;
  bar.replaceChildren(
    h('img', { src: t.album.images[0]?.url || '', alt: '' }),
    h('div', { class: 'meta' }, h('b', {}, t.name), h('span', {}, t.artists.map((a) => a.name).join(', '))),
    h('button', { type: 'button', class: 'key', 'aria-label': 'Zurück', onclick: () => spotify.prev() }, icon('prev')),
    h('button', { type: 'button', class: 'key', 'aria-label': s.paused ? 'Abspielen' : 'Pause', onclick: () => spotify.toggle() }, icon(s.paused ? 'play' : 'pause')),
    h('button', { type: 'button', class: 'key', 'aria-label': 'Weiter', onclick: () => spotify.next() }, icon('next')),
    h('span', { class: 'via' }, 'Spotify'));
}

// ======================== Einstellungen ========================
const SHORTCUTS = {
  KeyQ: 'A.cue', KeyW: 'A.play', KeyE: 'A.sync', KeyR: 'A.loop', Digit1: 'A.hot1', Digit2: 'A.hot2', Digit3: 'A.hot3', Digit4: 'A.hot4',
  KeyU: 'B.cue', KeyI: 'B.play', KeyO: 'B.sync', KeyP: 'B.loop', Digit7: 'B.hot1', Digit8: 'B.hot2', Digit9: 'B.hot3', Digit0: 'B.hot4',
};

function openSettings(section) {
  renderMidi();
  renderSpotifySettings();
  $('settings').showModal();
  if (section) $(section).scrollIntoView();
}

function renderMidi() {
  const on = !!midi.access;
  $('midiState').textContent = !midi.supported
    ? 'Dieser Browser kann kein MIDI. Am PC: Chrome oder Edge verwenden. Auf iPhone/iPad erlaubt Apple MIDI in Safari nicht. Die App „Web MIDI Browser“ aus dem App Store kann diese Seite mit MIDI öffnen (nicht getestet).'
    : !on ? 'Pult per USB anschließen, dann verbinden.'
      : midi.devices.length ? 'Verbunden: ' + midi.devices.map((d) => d.name).join(', ')
        : 'MIDI ist aktiv, aber kein Gerät gefunden. Kabel prüfen und andere DJ-Programme schließen.';
  $('midiConnect').hidden = !midi.supported || on;
  $('midiMap').hidden = !on;
  $('midiBtn').classList.toggle('on', midi.devices.length > 0);
  if (!on) return;
  const group = $('midiGroup').value;
  $('midiRows').replaceChildren(...[...actions.values()].filter((a) => a.group === group).map((a) => {
    const keys = midi.mappingsOf(a.id);
    const learning = midi.learnId === a.id;
    return h('div', { class: 'maprow' }, h('span', {}, a.label), h('code', {}, learning ? 'Jetzt am Pult bewegen …' : keys.join(', ').toUpperCase() || '–'),
      h('button', { type: 'button', class: 'key small' + (learning ? ' on' : ''), disabled: !midi.devices.length, onclick: () => midi.learn(a.id) }, learning ? 'Abbrechen' : 'Lernen'),
      h('button', { type: 'button', class: 'key small', disabled: !keys.length, onclick: () => midi.clear(a.id) }, 'Löschen'));
  }));
}

async function connectMidi() {
  await midi.connect();
  localStorage.setItem('midiAuto', '1');
}

function renderSpotifySettings() {
  $('spClient').value = spotify.clientId;
  $('spRedirect').textContent = spotify.redirectUri;
  $('spState').textContent = spotify.connected ? `Verbunden als ${spotify.user.display_name || spotify.user.id}` : 'Nicht verbunden';
  $('spLogin').hidden = spotify.connected;
  $('spLogout').hidden = !spotify.connected;
}

async function listOutputs() {
  if (!engine.ctx.setSinkId) return toast('Dieser Browser kann den Ausgang nicht wählen. Stelle das Pult im System als Standardgerät ein.', true);
  // Browser zeigen Gerätenamen nur nach Mikrofon-Freigabe. Das Mikrofon wird sofort wieder geschlossen.
  const s = await navigator.mediaDevices.getUserMedia({ audio: true });
  s.getTracks().forEach((t) => t.stop());
  const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
  $('sink').replaceChildren(h('option', { value: '' }, 'Standardgerät'), ...outs.map((d) => h('option', { value: d.deviceId }, d.label || d.deviceId)));
  $('sinkRow').hidden = false;
}

function setRoute(mode) {
  try {
    engine.route(mode);
    localStorage.setItem('phonesMode', mode);
  } catch (e) {
    toast(e.message, true);
  }
  $('route').value = engine.phonesMode;
}

// ======================== Aufnahme ========================
async function toggleRecord() {
  if (engine.recorder) return engine.stopRecording();
  engine.resume();
  const blob = await engine.startRecording();
  const a = h('a', { href: URL.createObjectURL(blob), download: `PulseDeck-Mix-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.${blob.type.includes('mp4') ? 'm4a' : 'webm'}` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  toast('Mix gespeichert.');
}

// ======================== Start ========================
let dirty = true;
const refresh = () => (dirty = true);

async function main() {
  await engine.init();
  sampler = new Sampler(engine);
  actions = createActions(engine, sampler, ui);
  midi = new Midi(actions);

  const frames = [buildDeck(engine.decks.A), buildMixer(), buildDeck(engine.decks.B)];
  buildSampler();

  engine.onSave = (track, patch) => guard(library.update(track, patch));
  // Spotify und Decks laufen nie gleichzeitig (Vorgabe von Spotify)
  engine.onDeckStart = () => spotify.pause();
  spotify.onStart = () => Object.values(engine.decks).forEach((d) => d.pause());

  let wasPlaying = '', lock = null;
  engine.addEventListener('change', () => {
    refresh();
    midi.updateLeds();
    const sig = Object.values(engine.decks).map((d) => `${d.playing}${d.track?.id}`).join();
    if (sig !== wasPlaying) {
      wasPlaying = sig;
      refreshList();
      const active = sig.includes('true');
      if (active && !lock) navigator.wakeLock?.request('screen').then((l) => (lock = l), () => {});
      if (!active && lock) { lock.release(); lock = null; }
    }
  });
  library.addEventListener('change', refreshList);
  midi.addEventListener('change', renderMidi);
  midi.addEventListener('activity', () => ($('midiLast').textContent = midi.last));
  spotify.addEventListener('change', () => { renderSources(); renderSpotifyBar(); renderSpotifySettings(); if (view.source !== 'local') refreshList(); });
  spotify.addEventListener('error', (e) => toast(e.detail, true));

  // Browser geben Ton erst nach einer Berührung frei
  for (const t of ['pointerdown', 'pointerup', 'keydown']) addEventListener(t, () => engine.resume(), { capture: true });

  $('search').addEventListener('input', (e) => { view.q = e.target.value; if (view.source !== 'sp:search') refreshList(); });
  $('search').addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && view.source === 'sp:search' && view.q.trim()) fetchSpotify({ kind: 'search', q: view.q.trim() });
  });
  for (const id of ['files', 'folder']) $(id).addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; guard(importFiles(f)); });
  $('addFiles').onclick = pickFiles;
  $('addFolder').onclick = () => $('folder').click();
  $('addFolder').hidden = !('webkitdirectory' in $('folder')) || matchMedia('(pointer:coarse)').matches;
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files.length) guard(importFiles(e.dataTransfer.files)); });

  $('rec').onclick = () => guard(toggleRecord());
  $('gear').onclick = () => openSettings();
  $('midiBtn').onclick = () => openSettings('set-midi');
  $('closeSettings').onclick = () => $('settings').close();
  $('settings').addEventListener('close', () => { if (midi.learnId) midi.learn(midi.learnId); });
  $('midiConnect').onclick = () => guard(connectMidi().catch((e) => { throw new Error(e.name === 'NotAllowedError' || e.name === 'SecurityError' ? 'MIDI wurde nicht erlaubt. Gib es in den Website-Einstellungen des Browsers frei.' : e.message); }));
  $('midiGroup').replaceChildren(...[...new Set([...actions.values()].map((a) => a.group))].map((g) => h('option', {}, g)));
  $('midiGroup').onchange = renderMidi;
  $('midiReset').onclick = () => confirm('Eigene Pult-Belegung löschen?') && midi.reset();
  $('route').onchange = (e) => setRoute(e.target.value);
  $('sinkScan').onclick = () => guard(listOutputs());
  $('sink').onchange = (e) => guard(engine.ctx.setSinkId(e.target.value));
  $('spClient').onchange = (e) => (spotify.clientId = e.target.value);
  $('spLogin').onclick = () => { spotify.clientId = $('spClient').value; guard(spotify.login()); };
  $('spLogout').onclick = () => { spotify.logout(); openSource('local'); };
  setRoute(localStorage.getItem('phonesMode') || 'off');

  for (const b of $('nav').children) b.onclick = () => setView(b.dataset.view);
  const setView = (v) => {
    document.body.dataset.view = v;
    for (const b of $('nav').children) b.classList.toggle('on', b.dataset.view === v);
  };
  setView('music');

  const editing = (e) => $('settings').open || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName);
  addEventListener('keydown', (e) => {
    if (editing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const a = actions.get(SHORTCUTS[e.code]);
    if (a) { if (!e.repeat) a.press(true); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') ui.moveSelection(e.key === 'ArrowUp' ? -1 : 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (e.shiftKey) return ui.loadSelected(e.key === 'ArrowLeft' ? 'A' : 'B');
      engine.setXfader(Math.max(0, Math.min(1, engine.xfader + (e.key === 'ArrowLeft' ? -0.05 : 0.05))));
    } else return;
    e.preventDefault();
  });
  addEventListener('keyup', (e) => { if (!editing(e)) actions.get(SHORTCUTS[e.code])?.press(false); });
  addEventListener('beforeunload', (e) => {
    if (engine.recorder || Object.values(engine.decks).some((d) => d.playing)) e.preventDefault();
  });

  const waves = Object.values(engine.decks).map((d) => [$('wave' + d.id), d]);
  let zoom = Number(localStorage.getItem('zoom')) || 8;
  $('waves').addEventListener('wheel', (e) => {
    e.preventDefault();
    zoom = Math.max(2, Math.min(30, zoom * (e.deltaY > 0 ? 1.15 : 0.87)));
    localStorage.setItem('zoom', zoom);
  }, { passive: false });
  const frame = () => {
    if (dirty) {
      dirty = false;
      for (const r of refreshers) r.refresh();
      $('rec').classList.toggle('on', !!engine.recorder);
    }
    if (engine.recorder) $('recTime').textContent = time((Date.now() - engine.recStart) / 1000);
    else if ($('recTime').textContent !== 'REC') $('recTime').textContent = 'REC';
    for (const [c, d] of waves) drawWave(c, d, (zoom * Math.max(0.5, c.clientWidth / 1200)));
    for (const f of frames) f();
    $('masterMeter').style.transform = `scaleX(${1 - engine.level(engine.masterMeter)})`;
    requestAnimationFrame(frame);
  };
  frame();

  renderSources();
  renderList();
  await library.init().catch(() => { throw new Error('Der lokale Speicher ist gesperrt (privater Modus?). Musik kann nicht gespeichert werden.'); });
  renderList();
  if (localStorage.getItem('midiAuto') && midi.supported) midi.connect().catch(() => {});
  spotify.init().catch((e) => toast(e.message, true));
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
}

main().catch((e) => {
  console.error(e);
  toast(window.isSecureContext ? e.message : 'PulseDeck braucht eine sichere Adresse (https:// oder http://127.0.0.1).', true);
});

window.pulsedeck = { engine, library, spotify, get midi() { return midi; }, get actions() { return actions; } };
