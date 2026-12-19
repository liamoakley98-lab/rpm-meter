// Synthetic camera for testing the tracker: renders a rotor with a coloured
// marker on one blade, at an exactly known angle for every row of every frame.
//
// Models: perspective (rotor seen at an angle -> ellipse), motion blur
// (exposure time), rolling shutter (rows captured at different times), sensor
// noise, dim light, camera shake, things passing in front of the marker,
// a static red object in the scene, timestamp jitter and dropped frames.

const TAU = Math.PI * 2;

// Seeded PRNG so every run is identical.
export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

export function gaussFactory(rand) {
  return () => {
    let u = 0;
    for (let i = 0; i < 6; i++) u += rand();
    return (u - 3) * Math.SQRT2; // approx N(0,1)
  };
}

// Phase table: integrate rpm(t) finely so the true angle is known exactly.
export function makePhase(rpmFn, duration, dt = 0.0005) {
  const n = Math.ceil(duration / dt) + 2;
  const revs = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const tm = (i - 0.5) * dt;
    revs[i] = revs[i - 1] + (rpmFn(tm) / 60) * dt;
  }
  const revAt = (t) => {
    if (t <= 0) return (rpmFn(0) / 60) * t;
    const x = t / dt;
    const i = Math.min(n - 2, Math.floor(x));
    const f = x - i;
    return revs[i] + (revs[i + 1] - revs[i]) * f;
  };
  return { revAt, rpmAt: rpmFn };
}

export function makeScene(o = {}) {
  const W = o.W ?? 240;
  const H = o.H ?? 427;
  const rand = rng(o.seed ?? 7);
  const scene = {
    W,
    H,
    hubX: o.hubX ?? W * 0.5,
    hubY: o.hubY ?? H * 0.42,
    nBlades: o.nBlades ?? 3,
    bladeLen: o.bladeLen ?? 95,
    bladeWidth: o.bladeWidth ?? 14,
    hubR: o.hubR ?? 9,
    markerDist: o.markerDist ?? 0.82, // fraction of blade length
    markerR: o.markerR ?? 4.5,
    markerColor: o.markerColor ?? [255, 45, 150],
    bladeColor: o.bladeColor ?? [215, 215, 205],
    hubColor: o.hubColor ?? [70, 70, 75],
    axisRatio: o.axisRatio ?? 1, // 1 = facing the rotor squarely
    axisAngle: o.axisAngle ?? 0,
    exposure: o.exposure ?? 0.002,
    subsamples: o.subsamples ?? (o.exposure && o.exposure > 0.004 ? 8 : 3),
    readout: o.readout ?? 0.015, // rolling shutter, top-to-bottom (s)
    gain: o.gain ?? 1,
    noise: o.noise ?? 3,
    shake: o.shake ?? null, // (t) => {dx, dy}
    occluders: o.occluders ?? [], // {x,y,w,h,color,from,to}
    phase: o.phase,
  };
  // static background
  const bg = new Float32Array(W * H * 3);
  const ground = H * 0.72;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      let c;
      if (y < ground) {
        const k = y / ground;
        c = [110 + 60 * k, 160 + 35 * k, 225 - 5 * k];
      } else {
        const k = (y - ground) / (H - ground);
        c = [70 - 20 * k, 120 - 30 * k, 50 - 10 * k];
      }
      // tower (behind rotor)
      if (Math.abs(x - scene.hubX) < 4 && y > scene.hubY) c = [120, 120, 125];
      bg[i] = c[0] + (rand() - 0.5) * 6;
      bg[i + 1] = c[1] + (rand() - 0.5) * 6;
      bg[i + 2] = c[2] + (rand() - 0.5) * 6;
    }
  }
  // scenery: bushes, fence posts, sheds, clouds (not red/pink)
  if (o.texture !== false) {
    const palette = [
      [60, 95, 45], [85, 120, 60], [110, 105, 95], [150, 150, 140], [230, 235, 240], [90, 80, 70], [40, 60, 35],
    ];
    for (let k = 0; k < 45; k++) {
      const c = palette[Math.floor(rand() * palette.length)];
      const bw = 4 + Math.floor(rand() * 30);
      const bh = 4 + Math.floor(rand() * 40);
      const bx = Math.floor(rand() * (W - bw));
      const by = Math.floor(rand() * (H - bh));
      for (let y = by; y < by + bh; y++)
        for (let x = bx; x < bx + bw; x++) {
          const i = (y * W + x) * 3;
          bg[i] = c[0];
          bg[i + 1] = c[1];
          bg[i + 2] = c[2];
        }
    }
  }
  for (const d of o.distractors ?? []) {
    for (let y = d.y; y < d.y + d.h; y++)
      for (let x = d.x; x < d.x + d.w; x++) {
        const i = (y * W + x) * 3;
        bg[i] = d.color[0];
        bg[i + 1] = d.color[1];
        bg[i + 2] = d.color[2];
      }
  }
  scene.bg = bg;
  const gauss = gaussFactory(rng((o.seed ?? 7) + 101));
  scene.noiseTable = new Float32Array(1 << 20);
  for (let i = 0; i < scene.noiseTable.length; i++) scene.noiseTable[i] = gauss();
  scene.rand = rng((o.seed ?? 7) + 202);
  return scene;
}

// Render the frame whose exposure starts its first row at time t.
export function renderFrame(sc, t, out) {
  const { W, H, nBlades, bladeLen, bladeWidth, hubR, markerR } = sc;
  const S = sc.subsamples;
  const sh = sc.shake ? sc.shake(t) : { dx: 0, dy: 0 };
  const hx = sc.hubX + sh.dx;
  const hy = sc.hubY + sh.dy;
  const ca = Math.cos(sc.axisAngle);
  const sa = Math.sin(sc.axisAngle);
  const ar = sc.axisRatio;
  const reach = bladeLen + 4;
  // bounding box of the rotor (ellipse) in image space
  const x0 = Math.max(0, Math.floor(hx - reach - 2));
  const x1 = Math.min(W - 1, Math.ceil(hx + reach + 2));
  const y0 = Math.max(0, Math.floor(hy - reach - 2));
  const y1 = Math.min(H - 1, Math.ceil(hy + reach + 2));
  const md = sc.markerDist * bladeLen;
  const hw = bladeWidth / 2;
  const mr2 = markerR * markerR;
  const acc = new Float32Array(3);
  const cosB = new Float64Array(S * nBlades);
  const sinB = new Float64Array(S * nBlades);

  // background (moves with the camera too; bilinear sampling)
  const fx = Math.floor(sh.dx);
  const fy = Math.floor(sh.dy);
  const ax = sh.dx - fx;
  const ay = sh.dy - fy;
  const bg = sc.bg;
  for (let y = 0, p = 0; y < H; y++) {
    const sy0 = Math.min(H - 1, Math.max(0, y - fy - 1));
    const sy1 = Math.min(H - 1, Math.max(0, y - fy));
    for (let x = 0; x < W; x++, p += 4) {
      const sx0 = Math.min(W - 1, Math.max(0, x - fx - 1));
      const sx1 = Math.min(W - 1, Math.max(0, x - fx));
      const i00 = (sy0 * W + sx0) * 3;
      const i01 = (sy0 * W + sx1) * 3;
      const i10 = (sy1 * W + sx0) * 3;
      const i11 = (sy1 * W + sx1) * 3;
      for (let c = 0; c < 3; c++) {
        const top = bg[i00 + c] * ax + bg[i01 + c] * (1 - ax);
        const bot = bg[i10 + c] * ax + bg[i11 + c] * (1 - ax);
        out[p + c] = top * ay + bot * (1 - ay);
      }
      out[p + 3] = 255;
    }
  }

  for (let y = y0; y <= y1; y++) {
    const rowT = t + (y / H) * sc.readout;
    for (let s = 0; s < S; s++) {
      const ts = rowT + sc.exposure * ((s + 0.5) / S - 0.5);
      const th = sc.phase.revAt(ts) * TAU;
      for (let j = 0; j < nBlades; j++) {
        const a = th + (TAU * j) / nBlades;
        cosB[s * nBlades + j] = Math.cos(a);
        sinB[s * nBlades + j] = Math.sin(a);
      }
    }
    for (let x = x0; x <= x1; x++) {
      const ix = x + 0.5 - hx;
      const iy = y + 0.5 - hy;
      // image -> rotor plane
      const a1 = ix * ca + iy * sa;
      const a2 = (-ix * sa + iy * ca) / ar;
      const u = a1;
      const v = a2;
      const rr = u * u + v * v;
      if (rr > reach * reach) continue;
      const p = (y * W + x) * 4;
      acc[0] = acc[1] = acc[2] = 0;
      for (let s = 0; s < S; s++) {
        let col = null;
        if (rr <= hubR * hubR) col = sc.hubColor;
        else {
          // marker (blade 0)
          const mx = md * cosB[s * nBlades];
          const my = md * sinB[s * nBlades];
          if ((u - mx) * (u - mx) + (v - my) * (v - my) <= mr2) col = sc.markerColor;
          else {
            for (let j = 0; j < nBlades; j++) {
              const c = cosB[s * nBlades + j];
              const sn = sinB[s * nBlades + j];
              const along = u * c + v * sn;
              if (along < 0 || along > bladeLen) continue;
              const perp = -u * sn + v * c;
              const taper = hw * (1 - 0.35 * (along / bladeLen));
              if (Math.abs(perp) <= taper) {
                col = sc.bladeColor;
                break;
              }
            }
          }
        }
        if (col) {
          acc[0] += col[0];
          acc[1] += col[1];
          acc[2] += col[2];
        } else {
          acc[0] += out[p];
          acc[1] += out[p + 1];
          acc[2] += out[p + 2];
        }
      }
      out[p] = acc[0] / S;
      out[p + 1] = acc[1] / S;
      out[p + 2] = acc[2] / S;
    }
  }

  // things in front of the rotor
  for (const oc of sc.occluders) {
    if (oc.from != null && (t < oc.from || t > oc.to)) continue;
    for (let y = Math.max(0, oc.y); y < Math.min(H, oc.y + oc.h); y++)
      for (let x = Math.max(0, oc.x); x < Math.min(W, oc.x + oc.w); x++) {
        const p = (y * W + x) * 4;
        out[p] = oc.color[0];
        out[p + 1] = oc.color[1];
        out[p + 2] = oc.color[2];
      }
  }

  // light level + sensor noise
  const g = sc.gain;
  const nz = sc.noise;
  const tbl = sc.noiseTable;
  const mask = tbl.length - 1;
  let k = Math.floor(sc.rand() * tbl.length);
  for (let p = 0; p < W * H * 4; p += 4) {
    out[p] = out[p] * g + nz * tbl[k++ & mask];
    out[p + 1] = out[p + 1] * g + nz * tbl[k++ & mask];
    out[p + 2] = out[p + 2] * g + nz * tbl[k++ & mask];
  }
  return out;
}
