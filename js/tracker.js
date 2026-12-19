// RPM Meter — measurement engine.
//
// Pure JavaScript, no DOM. Feed it small RGBA frames ({data, width, height})
// with an accurate timestamp in seconds, and it returns the current reading.
//
// How it works (short version):
//  1. Detector: find pixels of a bright pink / red / orange marker. Pixels that
//     stay marker-coloured for a long time are treated as background (a red
//     bucket, a brick wall) and ignored, so only the moving marker remains.
//  2. Lock: collect marker positions until they trace a large part of a circle
//     (or an ellipse, when the rotor is seen at an angle) and fit its centre.
//  3. Track: every frame, the marker's angle around that centre is "unwrapped"
//     into a continuously increasing angle. A step bigger than ~1/3 of a turn
//     between frames is ambiguous, so it is reported as "too fast" instead of
//     being guessed.
//  4. Count: each time the angle passes one of 12 fixed reference angles, the
//     time is recorded. The time between passing the SAME reference angle one
//     (or more) whole turns apart is an exact revolution time, even if the
//     rotor is viewed at an angle. RPM = 60 x turns / time.
//  5. Confidence: built from measured signals (detection rate, steps per
//     frame, turn-to-turn consistency, freshness, marker size/strength,
//     lighting). Never 100%.

const TAU = Math.PI * 2;
const wrap = (a) => {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
};
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
// 0 at a, 1 at b (works for a > b too)
const ramp = (v, a, b) => clamp01((v - a) / (b - a));

export const SETTINGS = {
  // detector
  occTau: 2.0, // s, memory of "this pixel is always marker-coloured"
  occThreshold: 0.5,
  occInit: 0.6,
  minMax: 45, // darkest allowed brightest channel (0-255)
  minChroma: 40, // max-min channel difference
  minSat: 0.42, // (max-min)/max
  minArea: 3, // pixels at processing resolution
  maxComponents: 24,
  // tracker
  phases: 12, // reference angles per turn
  fitWindows: [0.4, 0.8, 1.6], // s, candidate fit windows (at least ~1 turn is always used)
  warnStepRev: 0.25, // turns per frame where confidence starts to drop
  maxStepRev: 0.38, // turns per frame above which we refuse to measure
  // (half a turn per frame is the hard limit where direction is ambiguous)
  reverseStepRev: 0.08, // apparent backwards motion this fast = aliasing
  maxBridgeRev: 0.6, // largest gap (in predicted turns) we bridge
  bootWindows: [3, 6, 12], // s, windows tried when looking for the circle
  minCoverageDeg: 210, // how much of the circle must be seen before locking
  lostAfter: 0.5, // s (plus a quarter turn) without the marker => "lost"
  unlockAfter: 2.0, // s (plus one turn, max 6 s) => search again from scratch
};

// ---------------------------------------------------------------------------
// Marker detector
// ---------------------------------------------------------------------------
export class MarkerDetector {
  constructor(settings = SETTINGS) {
    this.s = settings;
    this.w = 0;
    this.h = 0;
    this.lastT = null;
  }

  reset() {
    this.w = 0;
    this.h = 0;
    this.lastT = null;
  }

  _alloc(w, h) {
    const n = w * h;
    this.w = w;
    this.h = h;
    this.occ = new Float32Array(n);
    this.mask = new Uint8Array(n);
    this.chroma = new Uint8Array(n);
    this.labels = new Int32Array(n);
    this.stack = new Int32Array(n);
    this.first = true;
  }

  // Returns { components, meanLuma, matchFraction, profiles }
  // exclude: optional {x0,y0,x1,y1} box left out of the brightness profiles
  // (the rotor itself, so its moving blades don't look like camera shake).
  detect(img, t, exclude = null) {
    const { data, width: w, height: h } = img;
    const s = this.s;
    if (w !== this.w || h !== this.h) this._alloc(w, h);
    const dt = this.lastT == null ? 0 : Math.min(0.25, Math.max(0, t - this.lastT));
    this.lastT = t;
    const a = this.first ? 0 : 1 - Math.exp(-dt / s.occTau);
    const { occ, mask, chroma } = this;
    const colSum = new Float32Array(w);
    const colCnt = new Float32Array(w);
    const rowSum = new Float32Array(h);
    const rowCnt = new Float32Array(h);
    const ex0 = exclude ? exclude.x0 : 1e9;
    const ex1 = exclude ? exclude.x1 : -1e9;
    const ey0 = exclude ? exclude.y0 : 1e9;
    const ey1 = exclude ? exclude.y1 : -1e9;
    const thr = s.occThreshold;
    const first = this.first;
    const minMax = s.minMax;
    const minChroma = s.minChroma;
    const minSat = s.minSat;
    let lumaSum = 0;
    let lumaN = 0;
    let matchCount = 0;
    const n = w * h;
    for (let i = 0, p = 0, x = 0, y = 0; i < n; i++, p += 4, x++) {
      if (x === w) {
        x = 0;
        y++;
      }
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      let mx = r > g ? r : g;
      if (b > mx) mx = b;
      let mn = r < g ? r : g;
      if (b < mn) mn = b;
      const d = mx - mn;
      let match = 0;
      if (mx >= minMax && d >= minChroma && d >= minSat * mx) {
        if (mx === r) {
          // hue between -60 and +20 degrees: pink, red (not orange/brown,
          // which would match wooden blades)
          if (g - b <= 0.3333 * d) match = 1;
        } else if (mx === b) {
          // hue between 290 and 300 degrees: magenta / hot pink
          if (r - g >= 0.8333 * d) match = 1;
        }
      }
      const lum = (r * 77 + g * 150 + b * 29) >> 8;
      if ((i & 7) === 0) {
        lumaSum += lum;
        lumaN++;
      }
      if (x < ex0 || x > ex1 || y < ey0 || y > ey1) {
        colSum[x] += lum;
        colCnt[x]++;
        rowSum[y] += lum;
        rowCnt[y]++;
      }
      if (first) {
        occ[i] = match ? s.occInit : 0;
        mask[i] = 0;
      } else {
        mask[i] = match && occ[i] < thr ? 1 : 0;
        occ[i] += a * (match - occ[i]);
      }
      chroma[i] = d;
      matchCount += match;
    }
    this.first = false;
    return {
      components: first ? [] : this._label(w, h),
      meanLuma: lumaSum / Math.max(1, lumaN),
      matchFraction: matchCount / n,
      profiles: { col: profile(colSum, colCnt), row: profile(rowSum, rowCnt) },
    };
  }

  _label(w, h) {
    const { mask, labels, stack, chroma } = this;
    const s = this.s;
    labels.fill(0);
    const comps = [];
    let next = 1;
    const n = w * h;
    for (let i = 0; i < n; i++) {
      if (!mask[i] || labels[i]) continue;
      let sp = 0;
      stack[sp++] = i;
      labels[i] = next;
      let cnt = 0;
      let sx = 0;
      let sy = 0;
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      let sw = 0;
      let swx = 0;
      let swy = 0;
      while (sp) {
        const j = stack[--sp];
        const x = j % w;
        const y = (j - x) / w;
        cnt++;
        sx += x;
        sy += y;
        sxx += x * x;
        syy += y * y;
        sxy += x * y;
        const c = chroma[j];
        sw += c;
        swx += c * x;
        swy += c * y;
        const x0 = x > 0 ? -1 : 0;
        const x1 = x < w - 1 ? 1 : 0;
        const y0 = y > 0 ? -1 : 0;
        const y1 = y < h - 1 ? 1 : 0;
        for (let dy = y0; dy <= y1; dy++) {
          const row = j + dy * w;
          for (let dx = x0; dx <= x1; dx++) {
            const k = row + dx;
            if (mask[k] && !labels[k]) {
              labels[k] = next;
              stack[sp++] = k;
            }
          }
        }
      }
      next++;
      if (cnt < s.minArea) continue;
      const mx = sx / cnt;
      const my = sy / cnt;
      comps.push({
        x: swx / sw + 0.5,
        y: swy / sw + 0.5,
        area: cnt,
        chroma: sw / cnt,
        cxx: sxx / cnt - mx * mx + 1 / 12,
        cyy: syy / cnt - my * my + 1 / 12,
        cxy: sxy / cnt - mx * my,
      });
    }
    comps.sort((p, q) => q.area - p.area);
    if (comps.length > s.maxComponents) comps.length = s.maxComponents;
    return comps;
  }
}

// Mean brightness per column (or row), turned into a gradient so that overall
// brightness changes (auto exposure) matter less.
function profile(sum, cnt) {
  const n = sum.length;
  const m = new Float32Array(n);
  for (let i = 0; i < n; i++) m[i] = cnt[i] > 0 ? sum[i] / cnt[i] : NaN;
  const g = new Float32Array(n);
  for (let i = 1; i < n - 1; i++) {
    const d = m[i + 1] - m[i - 1];
    g[i] = Number.isNaN(d) ? NaN : d;
  }
  g[0] = g[n - 1] = NaN;
  return g;
}

// Best shift (sub-pixel) of profile b relative to profile a.
// Returns {shift, quality} where quality is 0..1 (how distinct the match is).
function matchShift(a, b, maxShift) {
  const n = a.length;
  const costs = [];
  for (let sft = -maxShift; sft <= maxShift; sft++) {
    let sum = 0;
    let cnt = 0;
    for (let i = Math.max(0, sft); i < Math.min(n, n + sft); i++) {
      const va = a[i - sft];
      const vb = b[i];
      if (Number.isNaN(va) || Number.isNaN(vb)) continue;
      sum += Math.abs(va - vb);
      cnt++;
    }
    costs.push(cnt > n * 0.3 ? sum / cnt : Infinity);
  }
  let bi = 0;
  for (let i = 1; i < costs.length; i++) if (costs[i] < costs[bi]) bi = i;
  let shift = bi - maxShift;
  if (bi > 0 && bi < costs.length - 1 && Number.isFinite(costs[bi - 1]) && Number.isFinite(costs[bi + 1])) {
    const c0 = costs[bi - 1];
    const c1 = costs[bi];
    const c2 = costs[bi + 1];
    const den = c0 - 2 * c1 + c2;
    if (den > 0) shift += Math.max(-0.5, Math.min(0.5, (0.5 * (c0 - c2)) / den));
  }
  const sorted = costs.filter(Number.isFinite).sort((x, y) => x - y);
  const med = sorted[sorted.length >> 1] || 1;
  const quality = med > 0 ? clamp01(1 - costs[bi] / med) : 0;
  return { shift, quality };
}

// Tracks how far the camera has moved since the rotor was found, using the
// background (rotor area excluded).
class ShakeTracker {
  constructor() {
    this.ref = null;
    this.base = { x: 0, y: 0 };
    this.off = { x: 0, y: 0 };
    this.quality = 1;
  }
  update(profiles) {
    if (!this.ref) {
      this.ref = profiles;
      return this.off;
    }
    const mx = Math.max(4, Math.round(profiles.col.length * 0.07));
    const my = Math.max(4, Math.round(profiles.row.length * 0.07));
    const sx = matchShift(this.ref.col, profiles.col, mx);
    const sy = matchShift(this.ref.row, profiles.row, my);
    this.quality = Math.min(sx.quality, sy.quality);
    if (this.quality < 0.15) return this.off; // no usable background texture
    this.off = { x: this.base.x + sx.shift, y: this.base.y + sy.shift };
    // re-key when the view has drifted far from the reference
    if (Math.abs(sx.shift) > mx * 0.6 || Math.abs(sy.shift) > my * 0.6) {
      this.base = { ...this.off };
      this.ref = profiles;
    }
    return this.off;
  }
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

// Algebraic (Kasa) circle fit. Works for ellipses too in the sense that the
// returned centre lies well inside the path, which is all revolution counting
// needs.
export function fitCircle(pts) {
  const n = pts.length;
  if (n < 3) return null;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;
  let suu = 0;
  let svv = 0;
  let suv = 0;
  let suuu = 0;
  let svvv = 0;
  let suvv = 0;
  let svuu = 0;
  for (const p of pts) {
    const u = p.x - mx;
    const v = p.y - my;
    suu += u * u;
    svv += v * v;
    suv += u * v;
    suuu += u * u * u;
    svvv += v * v * v;
    suvv += u * v * v;
    svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;
  const b1 = 0.5 * (suuu + suvv);
  const b2 = 0.5 * (svvv + svuu);
  const uc = (b1 * svv - b2 * suv) / det;
  const vc = (suu * b2 - suv * b1) / det;
  const x = uc + mx;
  const y = vc + my;
  let rs = 0;
  const radii = new Array(n);
  for (let i = 0; i < n; i++) {
    const r = Math.hypot(pts[i].x - x, pts[i].y - y);
    radii[i] = r;
    rs += r;
  }
  const r = rs / n;
  let e = 0;
  for (const ri of radii) e += (ri - r) * (ri - r);
  return { x, y, r, rmsRel: Math.sqrt(e / n) / Math.max(r, 1e-6) };
}

// Largest angular gap (radians) between points as seen from centre c.
function largestGap(pts, c) {
  const a = pts.map((p) => Math.atan2(p.y - c.y, p.x - c.x)).sort((p, q) => p - q);
  let gap = a[0] + TAU - a[a.length - 1];
  for (let i = 1; i < a.length; i++) gap = Math.max(gap, a[i] - a[i - 1]);
  return gap;
}

function median(arr) {
  if (!arr.length) return NaN;
  const a = [...arr].sort((p, q) => p - q);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : 0.5 * (a[m - 1] + a[m]);
}

// ---------------------------------------------------------------------------
// Tracker
// ---------------------------------------------------------------------------
export class RpmTracker {
  constructor(settings = SETTINGS) {
    this.s = settings;
    this.detector = new MarkerDetector(settings);
    this.reset();
  }

  reset() {
    this.detector.reset();
    this.frames = []; // per-frame log for confidence
    this.boot = []; // detections while searching
    this.locked = false;
    this.lastFrameT = null;
    this.fdt = null; // typical frame interval (s)
    this.lastCompSeenT = null;
    this.startT = null;
    this.latch = false; // "too fast" latch (aliasing suspected)
    this.region = 'normal';
    this.revCount = 0;
    this.smearHits = [];
    this._unlock();
  }

  _unlock() {
    this.locked = false;
    this.centre = null;
    this.hist = [];
    this.last = null;
    this.phi = 0;
    this.dir = 1;
    this.omega = 0;
    this.seg = null;
    this.meas = null;
    this.lockT = null;
    this.box = null;
    this.shake = null;
    this.off = { x: 0, y: 0 };
  }

  _newSegment(t) {
    const step = TAU / this.s.phases;
    this.seg = {
      tStart: t,
      phiStart: this.phi,
      hi: Math.floor(this.phi / step),
      crossings: [], // {t, bridged}
    };
    this.meas = null;
    this.innov = null;
  }

  // Main entry point. img: {data, width, height}; t: seconds.
  process(img, t) {
    if (this.startT == null) this.startT = t;
    if (this.lastFrameT != null) {
      const dtf = t - this.lastFrameT;
      if (dtf > 0 && dtf < 0.5) this.fdt = this.fdt == null ? dtf : 0.95 * this.fdt + 0.05 * dtf;
    }
    this.lastFrameT = t;
    this.img = { w: img.width, h: img.height };

    const det = this.detector.detect(img, t, this.locked ? this.box : null);
    this.lastDet = det;
    if (det.components.length) this.lastCompSeenT = t;
    // Camera shake compensation: once locked, work in "steadied" coordinates.
    if (this.locked) {
      const off = this.shake.update(det.profiles);
      this.off = off;
      det.components = det.components.map((k) => ({ ...k, x: k.x - off.x, y: k.y - off.y }));
    }

    let comp = null;
    if (this.locked) {
      comp = this._select(det.components, t);
      if (comp) this._advance(comp, t, false);
      else {
        const miss = t - this.last.t;
        const period = this._period();
        const unlockAfter = Math.min(6, this.s.unlockAfter + (period || 0));
        if (miss > unlockAfter) {
          this._unlock();
          this.boot = [];
        }
      }
    } else {
      comp = this._bootSelect(det.components, t);
      if (comp) {
        this.boot.push({ t, x: comp.x, y: comp.y, comp });
        this._tryLock(t);
      }
      const maxW = this.s.bootWindows[this.s.bootWindows.length - 1];
      while (this.boot.length && t - this.boot[0].t > maxW) this.boot.shift();
      if (this.boot.length > 400) this.boot.splice(0, this.boot.length - 400);
    }

    this.frames.push({ t, found: !!comp && this.locked, comp: comp && this.locked ? comp : null });
    while (this.frames.length && t - this.frames[0].t > 8) this.frames.shift();

    return this._report(t, det, comp);
  }

  _period() {
    if (this.meas) return 60 / this.meas.rpm;
    if (this.locked && Math.abs(this.omega) > 1e-3) return TAU / Math.abs(this.omega);
    return null;
  }

  // ---- searching -----------------------------------------------------------
  _bootSelect(comps, t) {
    if (!comps.length) return null;
    const prev = this.boot.length ? this.boot[this.boot.length - 1] : null;
    const diag = Math.hypot(this.img.w, this.img.h);
    let best = null;
    let bestScore = -Infinity;
    for (const c of comps) {
      let score = c.area * c.chroma;
      if (prev && t - prev.t < 0.5) {
        const d = Math.hypot(c.x - prev.x, c.y - prev.y);
        score /= 1 + d / (0.15 * diag);
      }
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }

  _tryLock(t) {
    const s = this.s;
    for (const W of s.bootWindows) {
      const pts = this.boot.filter((p) => t - p.t <= W);
      if (pts.length < 8) continue;
      const fit = fitCircle(pts);
      if (!fit) continue;
      const minDim = Math.min(this.img.w, this.img.h);
      if (fit.r < 4 || fit.r > 0.75 * minDim) continue;
      if (fit.rmsRel > 0.35) continue;
      if (largestGap(pts, fit) > TAU - (s.minCoverageDeg * Math.PI) / 180) continue;
      // sequential steps must mostly go one way
      let sum = 0;
      let pos = 0;
      let neg = 0;
      let prevA = Math.atan2(pts[0].y - fit.y, pts[0].x - fit.x);
      for (let i = 1; i < pts.length; i++) {
        const a = Math.atan2(pts[i].y - fit.y, pts[i].x - fit.x);
        const d = wrap(a - prevA);
        prevA = a;
        sum += d;
        if (d > 0) pos += d;
        else neg -= d;
      }
      if (Math.abs(sum) < Math.PI) continue;
      if (Math.max(pos, neg) < 0.8 * (pos + neg)) continue;
      // lock and replay
      this.locked = true;
      this.lockT = t;
      this.centre = { x: fit.x, y: fit.y };
      this.dir = sum >= 0 ? 1 : -1;
      this.omega = sum / Math.max(1e-3, pts[pts.length - 1].t - pts[0].t);
      this.phi = 0;
      this.hist = [{ t: pts[0].t, x: pts[0].x, y: pts[0].y }];
      this.last = { t: pts[0].t, x: pts[0].x, y: pts[0].y, comp: pts[0].comp };
      this.stepLog = [];
      this._newSegment(pts[0].t);
      for (let i = 1; i < pts.length; i++) this._advance(pts[i].comp, pts[i].t, true);
      // keep frame log consistent: mark the replayed frames as found
      const found = new Set(pts.map((p) => p.t));
      for (const f of this.frames) if (found.has(f.t)) f.found = true;
      this.boot = [];
      // area left out of the shake estimate: the rotor (blades reach beyond
      // the marker)
      let rMax = 0;
      for (const p of pts) rMax = Math.max(rMax, Math.hypot(p.x - fit.x, p.y - fit.y));
      const half = rMax * 1.5 + 8;
      this.box = { x0: fit.x - half, x1: fit.x + half, y0: fit.y - half, y1: fit.y + half };
      this.shake = new ShakeTracker();
      this.off = { x: 0, y: 0 };
      return true;
    }
    return false;
  }

  // ---- tracking ------------------------------------------------------------
  _radiusRange() {
    const c = this.centre;
    let lo = Infinity;
    let hi = 0;
    for (const p of this.hist) {
      const r = Math.hypot(p.x - c.x, p.y - c.y);
      if (r < lo) lo = r;
      if (r > hi) hi = r;
    }
    if (!this.hist.length) return [0, Infinity, 1];
    return [Math.max(0, lo * 0.7 - 3), hi * 1.3 + 3, 0.5 * (lo + hi)];
  }

  _select(comps, t) {
    if (!comps.length) return null;
    const c = this.centre;
    const dtSince = t - this.last.t;
    const thLast = Math.atan2(this.last.y - c.y, this.last.x - c.x);
    const thPred = thLast + this.omega * dtSince;
    const gate = Math.min(Math.PI, 0.5 + 0.35 * Math.abs(this.omega * dtSince));
    const [rLo, rHi, rMid] = this._radiusRange();
    let best = null;
    let bestCost = Infinity;
    for (const k of comps) {
      const r = Math.hypot(k.x - c.x, k.y - c.y);
      if (r < rLo || r > rHi) continue;
      const da = Math.abs(wrap(Math.atan2(k.y - c.y, k.x - c.x) - thPred));
      if (da > gate) continue;
      const cost = da / gate + Math.abs(r - rMid) / Math.max(rMid, 1) - 0.1 * Math.min(1, k.area / 20);
      if (cost < bestCost) {
        bestCost = cost;
        best = k;
      }
    }
    return best;
  }

  _advance(comp, t, replay) {
    const s = this.s;
    const c = this.centre;
    const last = this.last;
    const thPrev = Math.atan2(last.y - c.y, last.x - c.x);
    const thNow = Math.atan2(comp.y - c.y, comp.x - c.x);
    let d = wrap(thNow - thPrev);
    const gap = t - last.t;
    if (gap <= 0) return;
    const fdt = this.fdt || gap;
    const nFrames = Math.max(1, Math.round(gap / fdt));
    let bridged = false;
    let broken = false;
    if (nFrames > 1) {
      const pred = this.omega * gap;
      if (Math.abs(pred) / TAU > s.maxBridgeRev) {
        broken = true;
      } else {
        const k = Math.round((pred - d) / TAU);
        d += k * TAU;
        bridged = k !== 0 || nFrames > 2;
      }
    }

    const stepRev = d / TAU / nFrames; // signed, raw direction
    const fwd = this.dir * stepRev;
    if (!broken) {
      this._updateAliasState(fwd, t);
      // angular speed estimate (raw direction)
      const a = 1 - Math.exp(-gap / 0.25);
      this.omega += a * (d / gap - this.omega);
    }

    // smear (motion blur) check: a blur streak longer than the movement
    // between frames is physically impossible unless we are aliased.
    this._smearCheck(comp, c, Math.abs(d) / nFrames, t);

    if (broken) {
      this.phi += this.dir * d;
      this._newSegment(t);
    } else {
      const phiNew = this.phi + this.dir * d;
      const step = TAU / s.phases;
      const seg = this.seg;
      while ((seg.hi + 1) * step <= phiNew) {
        const L = (seg.hi + 1) * step;
        const tc = last.t + ((L - this.phi) / (phiNew - this.phi)) * gap;
        seg.crossings.push({ t: tc, bridged });
        seg.hi++;
        if (seg.crossings.length > 2000) {
          seg.crossings.splice(0, 1000 - (1000 % s.phases));
        }
        this._measure();
      }
      this.phi = phiNew;
    }

    this.stepLog.push({ t, fwd, bridged });
    while (this.stepLog.length && t - this.stepLog[0].t > 6) this.stepLog.shift();

    this.last = { t, x: comp.x, y: comp.y, comp };
    this.hist.push({ t, x: comp.x, y: comp.y });
    const period = this._period() || 2;
    const keep = Math.min(12, Math.max(1.5, 1.6 * period));
    while (this.hist.length > 12 && t - this.hist[0].t > keep) this.hist.shift();
    if (this.hist.length > 240) this.hist.splice(0, this.hist.length - 240);
    if (!replay) this._refit();
  }

  _refit() {
    if (this.hist.length < 10) return;
    const fit = fitCircle(this.hist);
    if (!fit || fit.rmsRel > 0.4) return;
    if (largestGap(this.hist, fit) > Math.PI * 0.75) return; // need >= 225 deg coverage
    const a = 0.25;
    this.centre.x += a * (fit.x - this.centre.x);
    this.centre.y += a * (fit.y - this.centre.y);
  }

  _smearCheck(comp, c, stepAngle, t) {
    const rx = comp.x - c.x;
    const ry = comp.y - c.y;
    const r = Math.hypot(rx, ry);
    if (r < 3) return;
    const ux = rx / r;
    const uy = ry / r;
    // variance along radial (u) and tangential (v = perpendicular) directions
    const vr = comp.cxx * ux * ux + 2 * comp.cxy * ux * uy + comp.cyy * uy * uy;
    const vt = comp.cxx * uy * uy - 2 * comp.cxy * ux * uy + comp.cyy * ux * ux;
    const smear = Math.max(0, Math.sqrt(12 * Math.max(vt, 0)) - Math.sqrt(12 * Math.max(vr, 0)));
    const smearAngle = smear / r;
    const hit = smear >= 3 && smearAngle > stepAngle + 0.15;
    this.smearHits.push({ t, hit });
    while (this.smearHits.length > 8) this.smearHits.shift();
    const hits = this.smearHits.filter((h) => h.hit).length;
    if (hits >= 4) {
      this.latch = true;
      this.region = 'rev';
    }
  }

  // Frequency "unwrapping": track which side of the camera's speed limit the
  // rotor is on. Turbines don't spin backwards, so fast apparent backwards
  // motion means the true speed is beyond what the camera can follow.
  _updateAliasState(fwd, t) {
    const s = this.s;
    let region;
    if (fwd > s.maxStepRev) region = 'high';
    else if (fwd > s.warnStepRev + 0.07) region = this.latch && this.region === 'rev' ? 'rev' : 'high';
    else if (fwd < -s.reverseStepRev) region = 'rev';
    else region = 'normal';

    if (region === 'rev') {
      this.revCount++;
      if (this.revCount >= 3) {
        this.latch = true;
        this.region = 'rev';
      }
      return;
    }
    this.revCount = 0;
    if (region === 'high') {
      if (fwd > s.maxStepRev) this.latch = true;
      if (this.latch) this.region = 'high';
      this.normalSince = null;
      return;
    }
    // normal
    if (this.latch) {
      if (this.region === 'high') {
        if (this.normalSince == null) this.normalSince = t;
        if (t - this.normalSince > 1.0) {
          this.latch = false;
          this.region = 'normal';
          this.smearHits = [];
          if (this.locked) this._newSegment(t);
        }
      }
    }
  }

  // Called each time a reference angle is passed. Every crossing gives one
  // exact single-turn time (same reference angle, one turn earlier). A straight
  // line is fitted through the recent single-turn speeds and evaluated at the
  // newest crossing, so the reading follows speed changes without lagging.
  // The fit window adapts: the longest window whose straight line still
  // matches the data is used (steady speed -> calmer reading; changing speed
  // -> faster response).
  _measure() {
    const s = this.s;
    const K = s.phases;
    const cr = this.seg.crossings;
    const j = cr.length - 1;
    if (j < K) return;
    const tj = cr[j].t;
    const Plast = tj - cr[j - K].t;
    // Innovation: how well did the previous estimate predict this newest
    // single-turn time? Large surprises = speed changing unpredictably or
    // measurement noise; either way the reading deserves less trust.
    const vNew = 60 / Plast;
    if (this.meas && this.meas.segId === this.seg.tStart) {
      const pm = this.meas;
      const pred = pm.rpm + pm.slope * (tj - Plast / 2 - pm.t1);
      const e = (vNew - pred) / Math.max(pred, 0.01);
      const a = 2 / (K + 1);
      if (this.innov == null) this.innov = { sq: e * e, mean: e };
      else {
        this.innov.sq += a * (e * e - this.innov.sq);
        this.innov.mean += 0.3 * (e - this.innov.mean); // reacts within ~3 crossings
      }
    } else {
      this.innov = null;
    }
    // Half-turn speeds of the latest turn (only used to judge if the speed
    // is changing when there is too little data for a trend).
    const half = K >> 1;
    const v1 = 30 / (cr[j - half].t - cr[j - K].t);
    const v2 = 30 / (tj - cr[j - half].t);
    const fits = [];
    for (const Wbase of s.fitWindows) {
      const W = Math.max(Wbase, 0.75 * Plast);
      const f = this._fit(cr, j, K, W, Plast);
      fits.push(f);
      if (f.reachedStart) break;
    }
    const noise = Math.max(0.002, fits[0].rel);
    let best = fits[0];
    for (const f of fits) if (f.rel <= 1.5 * noise + 0.003 && f.n >= best.n) best = f;
    const revs = (tj - best.t0) / Plast;
    this.meas = {
      rpm: best.rpm,
      slope: best.slope,
      t0: best.t0,
      t1: tj,
      revs,
      rel: fits[0].rel,
      // systematic surprise counts fully; random surprise is averaged down
      innov: this.innov == null ? null : Math.sqrt(this.innov.mean ** 2 + this.innov.sq / (1 + 2 * revs)),
      // fractional speed change per turn
      change: Math.max(Math.abs(best.rawSlope) * Plast / best.rpm, revs < 1.5 ? Math.abs(v2 - v1) / vNew : 0),
      bridgedFrac: best.bridgedFrac,
      segId: this.seg.tStart,
    };
  }

  _fit(cr, j, K, W, Plast) {
    const tj = cr[j].t;
    const C = [];
    const V = [];
    let bridged = 0;
    let i = j;
    for (; i >= K; i--) {
      if (tj - cr[i].t > W && C.length) break;
      const P = cr[i].t - cr[i - K].t;
      C.push(cr[i].t - P / 2 - tj);
      V.push(60 / P);
      if (cr[i].bridged) bridged++;
    }
    const n = V.length;
    let mc = 0;
    let mv = 0;
    for (let k = 0; k < n; k++) {
      mc += C[k];
      mv += V[k];
    }
    mc /= n;
    mv /= n;
    let scc = 0;
    let scv = 0;
    for (let k = 0; k < n; k++) {
      scc += (C[k] - mc) ** 2;
      scv += (C[k] - mc) * (V[k] - mv);
    }
    const span = n > 1 ? C[0] - C[n - 1] : 0;
    let rawSlope = 0;
    if (n >= 4 && span >= 0.25 * Plast && scc > 0) rawSlope = scv / scc;
    let e = 0;
    for (let k = 0; k < n; k++) e += (V[k] - (mv + rawSlope * (C[k] - mc))) ** 2;
    // Shrink slopes that are not clearly real (neighbouring single-turn
    // times share most of their data, so count about 2 independent values
    // per turn).
    let slope = rawSlope;
    if (rawSlope !== 0) {
      const nEff = 1 + (2 * span) / Plast;
      const se = nEff > 2.5 ? Math.sqrt(e / n / Math.max(0.5, nEff - 2) / (scc / n)) : Infinity;
      const tt = se === Infinity ? 0 : (rawSlope / se) ** 2;
      slope = rawSlope * (tt / (tt + 4));
    }
    const rpm = Math.max(0.01, mv - slope * mc); // value at time tj
    return {
      rpm,
      slope,
      rawSlope,
      n,
      rel: n >= 3 ? Math.sqrt(e / n) / mv : 0,
      t0: cr[i + 1 - K].t,
      bridgedFrac: bridged / n,
      reachedStart: i < K,
    };
  }

  // ---- reporting -----------------------------------------------------------
  _report(t, det, comp) {
    const s = this.s;
    const out = {
      t,
      status: 'searching',
      rpm: null,
      confidence: null,
      progress: 0,
      factors: null,
      marker: null,
      centre: null,
      radius: null,
      window: null,
      fps: this.fdt ? 1 / this.fdt : null,
      maxMeasurableRpm: this.fdt ? (s.maxStepRev / this.fdt) * 60 : null,
      meanLuma: det.meanLuma,
      hint: null,
    };

    if (!this.locked) {
      if (det.meanLuma < 18) out.hint = 'dark';
      else if (this.lastCompSeenT == null || t - this.lastCompSeenT > 2) out.hint = t - this.startT > 2 ? 'no-marker' : null;
      return out;
    }

    const [, , rMid] = this._radiusRange();
    const off = this.off;
    out.centre = { x: this.centre.x + off.x, y: this.centre.y + off.y };
    out.radius = rMid;
    if (comp) out.marker = { x: comp.x + off.x, y: comp.y + off.y };

    const period = this._period() || 2;
    const miss = t - this.last.t;
    const lostAfter = s.lostAfter + Math.min(1.5, 0.25 * period);
    if (miss > lostAfter) {
      out.status = 'lost';
      return out;
    }

    // --- signals over a recent window
    const W = Math.min(4, Math.max(1, 1.5 * period));
    let nF = 0;
    let nFound = 0;
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const f = this.frames[i];
      if (t - f.t > W) break;
      if (f.t < this.lockT - 0) continue;
      nF++;
      if (f.found) nFound++;
    }
    const detRate = nF ? nFound / nF : 0;
    let maxFwd = 0;
    const chromas = [];
    const areas = [];
    for (let i = this.stepLog.length - 1; i >= 0; i--) {
      const st = this.stepLog[i];
      if (t - st.t > W) break;
      if (st.fwd > maxFwd) maxFwd = st.fwd;
    }
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const f = this.frames[i];
      if (t - f.t > W) break;
      if (f.comp) {
        chromas.push(f.comp.chroma);
        areas.push(f.comp.area);
      }
    }

    if (this.latch || maxFwd > s.maxStepRev) {
      out.status = 'too-fast';
      return out;
    }

    const m = this.meas;
    if (!m) {
      out.status = 'counting';
      out.progress = clamp01((this.phi - this.seg.phiStart) / TAU);
      return out;
    }

    // freshness: an upper bound on the current speed from the time since the
    // last reference angle was passed.
    const lastCross = m.t1;
    let fresh0 = 1;
    const tau = Math.max(1e-3, t - lastCross - (this.fdt || 0.033));
    const rpmUpper = (60 / s.phases) / tau;
    const fresh = clamp01(rpmUpper / m.rpm);
    // live angular speed (smoothed over ~1/4 s); a stopped rotor shows ~0
    const liveRpm = (Math.abs(this.omega) * 60) / TAU;
    if (liveRpm < 0.3 * m.rpm && t - lastCross > 1.5 * (60 / m.rpm / s.phases)) fresh0 = 0;
    if (fresh < 0.6 || fresh0 === 0) {
      out.status = 'slowing';
      return out;
    }

    const f = {
      detection: ramp(detRate, 0.45, 0.92),
      speed: 1 - 0.15 * ramp(maxFwd, s.warnStepRev, 0.33) - 0.85 * ramp(maxFwd, 0.33, s.maxStepRev),
      consistency: 1 - ramp(m.rel, 0.01, 0.06),
      steadiness: 1 - 0.5 * ramp(m.change, 0.04, 0.25),
      data: (0.85 + 0.15 * ramp(m.revs, 1, 2.5)) * (1 - 0.4 * m.bridgedFrac),
      predictability: m.innov == null ? 0.9 : 1 - ramp(m.innov, 0.006, 0.04),
      freshness: fresh >= 1 ? 1 : 0.4 + 0.6 * ramp(fresh, 0.6, 1),
      marker:
        0.8 +
        0.2 * Math.min(ramp(median(chromas) || 0, 45, 90), ramp(median(areas) || 0, 3, 10), ramp(rMid, 5, 18)),
      light: 0.85 + 0.15 * ramp(det.meanLuma, 15, 40),
    };
    let conf = 1;
    for (const k in f) conf *= f[k];
    conf = Math.min(0.99, conf);

    out.status = 'measuring';
    out.rpm = m.rpm;
    out.confidence = conf;
    out.factors = f;
    out.window = { t0: m.t0, t1: m.t1, revs: m.revs };
    return out;
  }
}
