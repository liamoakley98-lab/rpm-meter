// The app screen: start page, big RPM number, confidence, messages, STOP.
// Shared by the real camera app and the laptop demo.
import { RpmTracker } from './tracker.js';

const TEMPLATE = `
  <div class="feed"></div>
  <canvas class="overlay"></canvas>
  <section class="start">
    <h1>Wind Speed<br>RPM Meter</h1>
    <ol>
      <li><span>Stop the rotor. Put a <span class="sticker">bright pink or red sticker</span> near the tip of <b>one</b> blade.</span></li>
      <li><span>Tap <b>START</b>.</span></li>
      <li><span>Point the phone at the spinning rotor. <b>Tap the wind generator</b> on the screen to zoom in. Through a window, hold the phone close to the glass.</span></li>
    </ol>
    <div class="error" role="alert"></div>
    <button class="big-btn go" type="button">START</button>
  </section>
  <div class="hud" aria-live="polite">
    <div class="reading"><span class="num">--</span><span class="unit">RPM</span></div>
    <div class="conf"><span class="dot"></span><span class="conf-text"></span></div>
    <div class="bar"><i></i></div>
  </div>
  <div class="msg"></div>
  <button class="big-btn stop" type="button">STOP</button>
  <button class="big-btn zoom-out" type="button" hidden>Zoom out</button>
`;

function roundTo(v, step) {
  return Math.round(v / step) * step;
}

export function formatRpm(rpm) {
  if (rpm < 20) return rpm.toFixed(1);
  return String(Math.round(rpm));
}

// Plain-English status for a tracker result. Returns {band, number, conf, msg, warn, progress}
export function describe(res) {
  const out = { band: 'none', number: '--', conf: '', msg: '', warn: false, progress: null };
  switch (res.status) {
    case 'searching':
      if (res.hint === 'dark') out.msg = 'Too dark. More light is needed.';
      else if (res.hint === 'no-marker') out.msg = 'I can’t see a pink or red sticker. Point at the rotor and tap it to zoom in.';
      else out.msg = 'Looking for the sticker… Tap the wind generator to zoom in.';
      break;
    case 'counting':
      out.msg = 'Sticker found. Counting the first turn…';
      out.progress = res.progress;
      break;
    case 'lost':
      out.msg = 'Sticker lost — adjust your camera.';
      out.warn = true;
      break;
    case 'slowing':
      out.msg = 'Slowing down or stopped…';
      break;
    case 'too-fast': {
      const lim = res.maxMeasurableRpm ? roundTo(res.maxMeasurableRpm, 50) : null;
      out.msg = lim
        ? `Spinning too fast for the camera to count (over about ${lim} RPM).`
        : 'Spinning too fast for the camera to count.';
      out.warn = true;
      break;
    }
    case 'measuring': {
      const pct = Math.round(res.confidence * 100);
      out.number = formatRpm(res.rpm);
      out.conf = `${pct}% confidence`;
      if (pct < 50) {
        // too unsure to show a number at all
        out.band = 'low';
        out.number = '--';
        out.msg = 'Not sure yet. Hold the phone steady.';
        out.warn = true;
      } else if (pct >= 90) {
        out.band = 'good';
      } else if (pct >= 75) {
        out.band = 'fair';
        out.msg = 'Fair reading. Hold the phone steady.';
      } else {
        out.band = 'low';
        out.msg = 'This reading may be wrong. Hold steady or move closer.';
        out.warn = true;
      }
      break;
    }
  }
  return out;
}

export function mountMeter(root, { onStart, onStop, onTap, onZoomOut }) {
  root.classList.add('rpm-app');
  root.innerHTML = TEMPLATE;
  const $ = (sel) => root.querySelector(sel);
  const els = {
    feed: $('.feed'),
    overlay: $('.overlay'),
    num: $('.num'),
    confText: $('.conf-text'),
    bar: $('.bar i'),
    msg: $('.msg'),
    error: $('.error'),
    go: $('.go'),
    stop: $('.stop'),
    zoomOut: $('.zoom-out'),
  };
  els.go.addEventListener('click', () => onStart());
  els.stop.addEventListener('click', () => onStop());
  els.zoomOut.addEventListener('click', (e) => {
    e.stopPropagation();
    if (onZoomOut) onZoomOut();
  });
  // Tap on the picture (not on a button) = zoom in there.
  root.addEventListener('click', (e) => {
    if (!root.classList.contains('running') || !onTap) return;
    if (e.target.closest('button')) return;
    const r = root.getBoundingClientRect();
    onTap(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
  });
  let last = {};

  function setText(el, key, text) {
    if (last[key] !== text) {
      el.textContent = text;
      last[key] = text;
    }
  }

  return {
    feed: els.feed,
    root,
    setRunning(on) {
      root.classList.toggle('running', on);
      els.zoomOut.hidden = true;
      root.classList.remove('zoomed');
      const f = els.feed.firstElementChild;
      if (f) f.style.transform = '';
      last = {};
      if (on) {
        els.error.textContent = '';
        root.dataset.band = 'none';
        setText(els.num, 'num', '--');
        setText(els.msg, 'msg', 'Starting camera…');
      }
      clearOverlay(els.overlay);
    },
    showError(text) {
      els.error.textContent = text;
    },
    // res: tracker result; view: {srcW, srcH, scale} for drawing the overlay
    update(res, view) {
      const d = describe(res);
      if (root.dataset.band !== d.band) root.dataset.band = d.band;
      setText(els.num, 'num', d.number);
      setText(els.confText, 'conf', d.conf);
      els.bar.style.width = res.confidence != null ? `${Math.round(res.confidence * 100)}%` : '0';
      const msgKey = d.msg + '|' + (d.progress != null ? Math.round(d.progress * 20) : '');
      if (last.msg !== msgKey) {
        last.msg = msgKey;
        els.msg.textContent = d.msg;
        if (d.progress != null) {
          const p = document.createElement('span');
          p.className = 'progress';
          p.innerHTML = '<i></i>';
          p.firstChild.style.width = `${Math.round(d.progress * 100)}%`;
          els.msg.appendChild(p);
        }
        els.msg.classList.toggle('warn', d.warn);
      }
      applyView(els.feed.firstElementChild, view);
      const zoomed = !!view && view.zoom > 1;
      if (els.zoomOut.hidden === zoomed) {
        els.zoomOut.hidden = !zoomed;
        root.classList.toggle('zoomed', zoomed);
      }
      drawOverlay(els.overlay, res, view, d.band);
    },
  };
}

function clearOverlay(cv) {
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
}

// Show the zoomed part of the picture full-screen (the element itself is
// laid out with object-fit: cover, which shows view.V).
function applyView(el, view) {
  if (!el || !view) return;
  const { V, C, k, zoom } = view;
  const tx = -(C.x - V.x) * k * zoom;
  const ty = -(C.y - V.y) * k * zoom;
  const tf = zoom > 1 ? `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${zoom})` : '';
  if (el.dataset.tf !== tf) {
    el.style.transformOrigin = '0 0';
    el.style.transform = tf;
    el.dataset.tf = tf;
  }
}

// Ring around the tracked sticker and a faint outline of its path.
function drawOverlay(cv, res, view, band) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = cv.clientWidth;
  const ch = cv.clientHeight;
  if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) {
    cv.width = Math.round(cw * dpr);
    cv.height = Math.round(ch * dpr);
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (!view || !res.centre) return;
  // processing pixels -> screen points
  const m = (view.k * view.zoom) / view.scale;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const colour = { good: '#34c759', fair: '#ffcc00', low: '#ff453a' }[band] || '#ffffff';
  if (res.radius && res.status !== 'lost') {
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.setLineDash([6, 8]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(res.centre.x * m, res.centre.y * m, res.radius * m, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (res.marker) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(res.marker.x * m, res.marker.y * m, Math.max(14, 0.06 * cw), 0, Math.PI * 2);
    ctx.stroke();
  }
}

// Takes the part of the camera picture shown on screen (or the zoomed-in
// part), draws it small, reads its pixels and runs the tracker.
export const MAX_ZOOM = 4;

export class FrameProcessor {
  constructor() {
    this.tracker = new RpmTracker();
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.short = 240; // processing resolution (short side, pixels)
    this.ms = null;
    this.frames = 0;
    this.prevSig = -1;
    this.zoom = 1;
    this.centre = null; // zoom centre, in camera pixels
    this.lastView = null;
  }
  reset() {
    this.tracker.reset();
    this.frames = 0;
    this.ms = null;
    this.prevSig = -1;
  }
  zoomOut() {
    this.zoom = 1;
    this.centre = null;
    this.reset();
  }
  // Tap on the generator. If the rotor has already been found, zoom so the
  // whole rotor fits nicely on screen, centred on it. Otherwise zoom in x2
  // where tapped (up to x4).
  tapZoom(sx, sy) {
    const v = this.lastView;
    if (!v) return;
    const r = this.lastRes;
    const minSide = Math.min(v.V.w, v.V.h);
    if (r && r.centre && r.radius && r.status !== 'lost') {
      const cx = v.C.x + r.centre.x / v.scale;
      const cy = v.C.y + r.centre.y / v.scale;
      const tipR = (r.radius / v.scale) * 1.35; // blade tips reach beyond the sticker
      const fit = Math.max(1, Math.min(MAX_ZOOM, (0.75 * minSide) / (2 * tipR)));
      if (fit <= v.zoom * 1.1) return; // already as close as is useful
      this.centre = { x: cx, y: cy };
      this.zoom = fit;
    } else {
      this.centre = { x: v.C.x + sx / (v.k * v.zoom), y: v.C.y + sy / (v.k * v.zoom) };
      this.zoom = Math.min(MAX_ZOOM, v.zoom * 2);
    }
    this.reset();
  }
  // Which part of the camera picture is shown (V) and measured (C).
  _view(srcW, srcH, screenW, screenH) {
    const kCover = Math.max(screenW / srcW, screenH / srcH);
    const vw = screenW / kCover;
    const vh = screenH / kCover;
    const V = { x: (srcW - vw) / 2, y: (srcH - vh) / 2, w: vw, h: vh };
    const zoom = this.zoom;
    let C = V;
    if (zoom > 1 && this.centre) {
      const cw = vw / zoom;
      const chh = vh / zoom;
      const x = Math.min(srcW - cw, Math.max(0, this.centre.x - cw / 2));
      const y = Math.min(srcH - chh, Math.max(0, this.centre.y - chh / 2));
      C = { x, y, w: cw, h: chh };
    }
    return { V, C, k: kCover, zoom: C === V ? 1 : zoom };
  }
  // Returns null when the frame is a repeat of the previous one.
  process(src, srcW, srcH, t, { dedupe = false, screenW, screenH } = {}) {
    const view = this._view(srcW, srcH, screenW || srcW, screenH || srcH);
    const { C } = view;
    const scale = this.short / Math.min(C.w, C.h);
    const pw = Math.round(C.w * scale);
    const ph = Math.round(C.h * scale);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    const t0 = performance.now();
    this.ctx.drawImage(src, C.x, C.y, C.w, C.h, 0, 0, pw, ph);
    const img = this.ctx.getImageData(0, 0, pw, ph);
    if (dedupe) {
      let sig = 0;
      const d = img.data;
      for (let i = 0; i < d.length; i += 4 * 97) sig = (sig * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) | 0;
      if (sig === this.prevSig) return null;
      this.prevSig = sig;
    }
    const res = this.tracker.process(img, t);
    this.lastRes = res;
    const ms = performance.now() - t0;
    this.ms = this.ms == null ? ms : 0.95 * this.ms + 0.05 * ms;
    this.frames++;
    // Older phones: if processing is too slow, use a smaller picture.
    if (this.frames === 60 && this.ms > 18 && this.short > 180) {
      this.short = 180;
      this.tracker.reset();
    }
    view.scale = scale;
    view.srcW = srcW;
    view.srcH = srcH;
    this.lastView = view;
    return { res, view };
  }
}
