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
      <li><span>Point the phone at the spinning rotor so it fills most of the screen. Hold it steady.</span></li>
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
      else if (res.hint === 'no-marker') out.msg = 'I can’t see a pink or red sticker. Point at the rotor.';
      else out.msg = 'Looking for the sticker…';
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

export function mountMeter(root, { onStart, onStop }) {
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
  };
  els.go.addEventListener('click', () => onStart());
  els.stop.addEventListener('click', () => onStop());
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
      drawOverlay(els.overlay, res, view, d.band);
    },
  };
}

function clearOverlay(cv) {
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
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
  // processing coords -> source pixels -> screen (object-fit: cover)
  const S = Math.max(cw / view.srcW, ch / view.srcH);
  const ox = (cw - view.srcW * S) / 2;
  const oy = (ch - view.srcH * S) / 2;
  const k = S / view.scale;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const colour = { good: '#34c759', fair: '#ffcc00', low: '#ff453a' }[band] || '#ffffff';
  if (res.radius && res.status !== 'lost') {
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.setLineDash([6, 8]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(res.centre.x * k + ox, res.centre.y * k + oy, res.radius * k, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (res.marker) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(res.marker.x * k + ox, res.marker.y * k + oy, Math.max(14, 0.06 * cw), 0, Math.PI * 2);
    ctx.stroke();
  }
}

// Draws a video/canvas frame small, reads its pixels and runs the tracker.
export class FrameProcessor {
  constructor() {
    this.tracker = new RpmTracker();
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.short = 240; // processing resolution (short side, pixels)
    this.ms = null;
    this.frames = 0;
    this.prevSig = -1;
  }
  reset() {
    this.tracker.reset();
    this.frames = 0;
    this.ms = null;
    this.prevSig = -1;
  }
  // Returns null when the frame is a repeat of the previous one.
  process(src, srcW, srcH, t, { dedupe = false } = {}) {
    const scale = this.short / Math.min(srcW, srcH);
    const pw = Math.round(srcW * scale);
    const ph = Math.round(srcH * scale);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    const t0 = performance.now();
    this.ctx.drawImage(src, 0, 0, pw, ph);
    const img = this.ctx.getImageData(0, 0, pw, ph);
    if (dedupe) {
      let sig = 0;
      const d = img.data;
      for (let i = 0; i < d.length; i += 4 * 97) sig = (sig * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) | 0;
      if (sig === this.prevSig) return null;
      this.prevSig = sig;
    }
    const res = this.tracker.process(img, t);
    const ms = performance.now() - t0;
    this.ms = this.ms == null ? ms : 0.95 * this.ms + 0.05 * ms;
    this.frames++;
    // Older phones: if processing is too slow, use a smaller picture.
    if (this.frames === 60 && this.ms > 18 && this.short > 180) {
      this.short = 180;
      this.tracker.reset();
    }
    return { res, view: { srcW, srcH, scale } };
  }
}
