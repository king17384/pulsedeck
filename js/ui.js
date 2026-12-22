// Bausteine der Oberfläche: Regler, Knöpfe, Wellenformen

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const ICONS = {
  play: 'M7 4v16l13-8z', pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
  playpause: 'M3 5h3v14H3zM8 5h3v14H8zM13 5v14l9-7z',
  phones: 'M12 3a9 9 0 0 0-9 9v6a3 3 0 0 0 3 3h2v-8H5v-1a7 7 0 0 1 14 0v1h-3v8h2a3 3 0 0 0 3-3v-6a9 9 0 0 0-9-9z',
  gear: 'M10 2h4l.6 2.9 1.9.8 2.5-1.6 2.8 2.8-1.6 2.5.8 1.9L22 10v4l-2.9.6-.8 1.9 1.6 2.5-2.8 2.8-2.5-1.6-1.9.8L14 22h-4l-.6-2.9-1.9-.8L5 19.900l-2.800-2.800 1.600-2.500-.8-1.900L2 14v-4l2.900-.6.8-1.900L4.100 5l2.800-2.800 2.500 1.600 1.900-.8zM12 8.500a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7z',
  left: 'M15 4 7 12l8 8 2-2-6-6 6-6z', right: 'M9 4l8 8-8 8-2-2 6-6-6-6z',
  prev: 'M5 4h3v16H5zM20 4v16L9 12z', next: 'M16 4h3v16h-3zM4 4v16l11-8z',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3h2v11H5V10zm2.500 0h5V7a2.500 2.500 0 0 0-5 0z',
  music: 'M9 4l11-2v14a3.500 3.500 0 1 1-2-3.200V7L11 8.200V18a3.500 3.500 0 1 1-2-3.200z',
  heart: 'M12 21C5 15 2 12 2 8a5 5 0 0 1 10-1 5 5 0 0 1 10 1c0 4-3 7-10 13z',
  search: 'M10 3a7 7 0 1 0 4.200 12.600L20 21.500l1.500-1.500-5.900-5.800A7 7 0 0 0 10 3zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10z',
  trash: 'M9 3h6l1 2h4v2H4V5h4zM6 9h12l-1 12H7z',
  midi: 'M3 6h18v12H3zm3 2v5h2V8zm4 0v5h2V8zm4 0v5h2V8zm3.500 0v8H19V8z',
};
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(s.namespaceURI, 'path');
  p.setAttribute('d', ICONS[name]);
  p.setAttribute('fill-rule', 'evenodd');
  s.append(p);
  return s;
}

// Knopf, der eine Aktion auslöst (Drücken und Loslassen, mehrere Finger gleichzeitig möglich)
export function actionButton(action, content, cls = '') {
  const el = h('button', { type: 'button', class: cls, title: action.label, 'aria-label': action.label }, content);
  let down = false;
  const set = (v) => {
    if (v === down) return;
    down = v;
    el.classList.toggle('down', v);
    action.press(v);
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    el.setPointerCapture(e.pointerId);
    set(true);
  });
  for (const t of ['pointerup', 'pointercancel', 'blur']) el.addEventListener(t, () => set(false));
  el.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); e.stopPropagation(); set(true); }
  });
  el.addEventListener('keyup', () => set(false));
  el.refresh = () => {
    const on = !!action.lit?.();
    el.classList.toggle('on', on);
    if (action.lit) el.setAttribute('aria-pressed', on);
  };
  return el;
}

// Drehregler oder Fader. kind: 'knob' | 'v' (oben = 1) | 'tempo' (unten = 1) | 'h'
export function rangeControl(action, kind, label, def = 0.5) {
  const thumb = h('i');
  const el = h('div', {
    class: `ctl ${kind === 'knob' ? 'knob' : `fader ${kind}`}`, role: 'slider', tabIndex: 0,
    'aria-label': action.label, 'aria-valuemin': 0, 'aria-valuemax': 100, title: `${action.label} (Doppelklick: zurücksetzen)`,
  }, thumb);
  const wrap = h('div', { class: 'ctl-wrap' }, el, label && h('span', { class: 'lbl' }, label));
  const set = (v) => action.set(Math.max(0, Math.min(1, v)));
  let start = null, lastTap = 0;
  el.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault();
    el.focus({ preventScroll: true });
    if (e.timeStamp - lastTap < 300) { set(def); lastTap = 0; return; }
    lastTap = e.timeStamp;
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    start = { x: e.clientX, y: e.clientY, v: action.get(), len: kind === 'knob' ? 160 : (kind === 'h' ? r.width : r.height) - 26 };
  });
  el.addEventListener('pointermove', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = start.y - e.clientY;
    if (Math.hypot(dx, dy) > 4) lastTap = 0;
    set(start.v + (kind === 'h' ? dx : kind === 'tempo' ? -dy : dy) / start.len);
  });
  for (const t of ['pointerup', 'pointercancel']) el.addEventListener(t, () => (start = null));
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    set(action.get() + (e.deltaY < 0 ? 0.02 : -0.02) * (kind === 'tempo' ? -0.25 : 1));
  }, { passive: false });
  el.addEventListener('keydown', (e) => {
    const s = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (!s) return;
    e.preventDefault();
    e.stopPropagation();
    set(action.get() + s * 0.02 * (kind === 'tempo' ? -0.25 : 1));
  });
  let shown;
  wrap.refresh = () => {
    const v = action.get();
    if (v === shown) return;
    shown = v;
    el.style.setProperty('--v', v);
    el.setAttribute('aria-valuenow', Math.round(v * 100));
  };
  return wrap;
}

function fit(canvas) {
  const dpr = Math.min(2, devicePixelRatio || 1);
  const w = canvas.clientWidth, hh = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hh * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hh * dpr);
    canvas.dirty = true;
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return [g, w, hh];
}

export const COLORS = {
  A: ['#0f6f92', '#27b1dc', '#d3f3ff'],
  B: ['#9c2430', '#ec4f5b', '#ffdcdc'],
};
export const CUE_COLORS = ['#ff9f1c', '#2ec4b6', '#e05cff', '#ffe14d', '#5ad15a', '#4d8dff', '#ff5d8f', '#c9c9c9'];

// Laufende Wellenform mit Beatgrid. Beide Decks teilen sich eine Zeitachse, passende Beats stehen übereinander.
export function drawWave(canvas, deck, secondsVisible) {
  const [g, w, H] = fit(canvas);
  g.clearRect(0, 0, w, H);
  const mid = w / 2;
  if (deck.wave) {
    const spp = (secondsVisible / w) * deck.rate; // Trackzeit pro Pixel
    const pos = deck.position();
    const x = (t) => mid + (t - pos) / spp;
    if (deck.loop?.end) {
      g.fillStyle = deck.loop.on ? 'rgba(90,209,90,.28)' : 'rgba(200,200,200,.12)';
      g.fillRect(x(deck.loop.start), 0, (deck.loop.end - deck.loop.start) / spp, H);
    }
    if (deck.bpm) {
      const beat = 60 / deck.bpm;
      let b = Math.ceil((pos - mid * spp - deck.offset) / beat);
      for (; ; b++) {
        const t = deck.offset + b * beat, px = x(t);
        if (px > w) break;
        if (t < 0 || t > deck.duration) continue;
        const bar = b % 4 === 0;
        g.fillStyle = bar ? 'rgba(255,255,255,.55)' : 'rgba(255,255,255,.2)';
        g.fillRect(Math.round(px), 0, 1, H);
      }
    }
    // Spalten an festen Trackpositionen verankern, damit die Wellenform beim Laufen nicht flimmert
    const step = Math.max(1, Math.round(spp * deck.pps));
    const first = Math.floor(((pos - mid * spp) * deck.pps) / step) * step;
    const colW = step / deck.pps / spp + 0.3;
    deck.wave.forEach((band, i) => {
      g.fillStyle = COLORS[deck.id][i];
      const scale = (H / 2 - 2) * [1, 0.8, 0.55][i] / 255;
      g.beginPath();
      for (let f = first; ; f += step) {
        const px = x(f / deck.pps);
        if (px > w) break;
        if (f < 0 || f >= band.length) continue;
        let m = 0;
        for (let k = f; k < f + step && k < band.length; k++) if (band[k] > m) m = band[k];
        const y = m * scale;
        g.rect(px, H / 2 - y, colW, 2 * y + 0.5);
      }
      g.fill();
    });
    deck.hot.forEach((t, i) => {
      if (t !== null) marker(g, x(t), H, CUE_COLORS[i], i + 1);
    });
    marker(g, x(deck.cue), H, '#fff', 'C');
  }
  g.fillStyle = '#fff';
  g.fillRect(Math.round(mid), 0, 1, H);
}

function marker(g, x, H, color, text) {
  g.fillStyle = color;
  g.fillRect(x, 0, 1.5, H);
  g.fillRect(x, 0, 12, 12);
  g.fillStyle = '#111';
  g.font = 'bold 9px system-ui';
  g.fillText(text, x + 3, 9);
}

export function drawOverview(canvas, deck) {
  const [g, w, H] = fit(canvas);
  const sig = `${deck.track?.id}|${deck.duration}|${w}|${H}|${deck.hot}|${deck.cue}|${deck.loop?.start}|${deck.loop?.end}`;
  const px = Math.round((deck.position() / (deck.duration || 1)) * w);
  if (canvas.sig === sig && canvas.px === px && !canvas.dirty) return;
  Object.assign(canvas, { sig, px, dirty: false });
  g.clearRect(0, 0, w, H);
  if (!deck.wave) return;
  const n = deck.wave[0].length;
  for (const [i, band] of deck.wave.entries()) {
    g.fillStyle = COLORS[deck.id][i];
    g.beginPath();
    for (let c = 0; c < w; c++) {
      const a = Math.floor((c / w) * n), b = Math.max(a + 1, Math.floor(((c + 1) / w) * n));
      let s = 0;
      for (let k = a; k < b; k++) s += band[k];
      const y = (s / (b - a) / 255) * H * [1.3, 1.1, 0.9][i];
      g.rect(c, H - Math.min(H, y), 1, y);
    }
    g.fill();
  }
  g.fillStyle = 'rgba(0,0,0,.55)';
  g.fillRect(0, 0, px, H);
  const at = (t) => (t / deck.duration) * w;
  if (deck.loop?.end) {
    g.fillStyle = 'rgba(90,209,90,.4)';
    g.fillRect(at(deck.loop.start), 0, Math.max(2, at(deck.loop.end - deck.loop.start)), H);
  }
  deck.hot.forEach((t, i) => {
    if (t === null) return;
    g.fillStyle = CUE_COLORS[i];
    g.fillRect(at(t), 0, 2, H);
  });
  g.fillStyle = '#fff';
  g.fillRect(px, 0, 2, H);
}

export const time = (s) => {
  s = Math.max(0, s || 0);
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};
