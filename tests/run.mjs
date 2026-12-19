// Runs every scenario through the real tracker and checks the readings against
// the known true speed.  Usage: node tests/run.mjs [scenario-id ...]
import { RpmTracker } from '../js/tracker.js';
import { makeScene, makePhase, renderFrame, rng, gaussFactory } from './sim.mjs';
import { SCENARIOS } from './scenarios.mjs';
import { writeFileSync } from 'node:fs';

const BANDS = [
  { name: 'high (>=90%)', lo: 0.9, hi: 1.01 },
  { name: 'fair (75-89%)', lo: 0.75, hi: 0.9 },
  { name: 'low (<75%)', lo: 0, hi: 0.75 },
];

const pct = (arr, p) => {
  if (!arr.length) return null;
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))];
};

export function runScenario(sc, { verbose = false } = {}) {
  const phase = makePhase(sc.rpm, sc.dur + 1);
  const scene = makeScene({ ...(sc.scene || {}), phase, seed: sc.seed ?? 11 });
  const tracker = new RpmTracker();
  const buf = new Uint8ClampedArray(scene.W * scene.H * 4);
  const img = { data: buf, width: scene.W, height: scene.H };
  const rand = rng(sc.seed ?? 5);
  const gauss = gaussFactory(rng((sc.seed ?? 5) + 9));
  const rows = [];
  const nFrames = Math.floor(sc.dur * sc.fps);
  const t0 = performance.now();
  for (let k = 0; k < nFrames; k++) {
    const tc = k / sc.fps;
    if (sc.drop && rand() < sc.drop) continue;
    renderFrame(scene, tc, buf);
    const ts = tc + (sc.jitter ? sc.jitter * gauss() : 0);
    const r = tracker.process(img, ts);
    const row = { t: tc, status: r.status, rpm: r.rpm, conf: r.confidence, trueInst: sc.rpm(tc) };
    if (r.window) {
      const { t0: a, t1: b } = r.window;
      row.trueWin = sc.rpm(b); // true speed at the time of the newest data used
    }
    rows.push(row);
    if (verbose && k % Math.round(sc.fps / 2) === 0)
      console.log(
        tc.toFixed(1).padStart(5),
        r.status.padEnd(10),
        r.rpm ? r.rpm.toFixed(1).padStart(7) : '      -',
        r.confidence != null ? (r.confidence * 100).toFixed(0).padStart(3) + '%' : '    ',
        'true',
        sc.rpm(tc).toFixed(1),
        r.factors ? Object.entries(r.factors).map(([k, v]) => k.slice(0, 4) + '=' + v.toFixed(2)).join(' ') : ''
      );
  }
  const ms = (performance.now() - t0) / Math.max(1, rows.length);
  return summarise(sc, rows, ms);
}

function summarise(sc, rows, ms) {
  const meas = rows.filter((r) => r.status === 'measuring');
  const first = meas.length ? meas[0].t : null;
  const after = first == null ? [] : rows.filter((r) => r.t >= first);
  // For coverage, ignore times when the true speed is genuinely unmeasurable
  // (rotor stopped, or beyond the camera limit).
  const statusCounts = {};
  for (const r of rows) statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
  const bands = BANDS.map((b) => {
    const inB = meas.filter((r) => r.conf >= b.lo && r.conf < b.hi);
    const ew = inB.filter((r) => r.trueWin > 0).map((r) => Math.abs(r.rpm - r.trueWin) / r.trueWin);
    const ei = inB.filter((r) => r.trueInst > 0.5).map((r) => Math.abs(r.rpm - r.trueInst) / r.trueInst);
    return {
      band: b.name,
      n: inB.length,
      p50Win: pct(ew, 0.5),
      p95Win: pct(ew, 0.95),
      maxWin: ew.length ? Math.max(...ew) : null,
      p95Inst: pct(ei, 0.95),
      maxInst: ei.length ? Math.max(...ei) : null,
    };
  });
  // "confidently wrong": shown with >=75% confidence but >5% away from the true
  // speed at the time of the newest data used, or >15% from the true speed at
  // the moment it is on screen.
  const wrongConfident = meas.filter(
    (r) =>
      r.conf >= 0.75 &&
      (Math.abs(r.rpm - r.trueWin) / Math.max(r.trueWin, 0.1) > 0.05 ||
        Math.abs(r.rpm - r.trueInst) / Math.max(r.trueInst, 0.1) > 0.15)
  ).length;
  const shownWhenStopped = meas.filter((r) => r.trueInst < 0.5).length;
  return {
    id: sc.id,
    desc: sc.desc,
    expect: sc.expect,
    frames: rows.length,
    msPerFrame: ms,
    firstReading: first,
    coverage: after.length ? meas.length / after.length : 0,
    statusCounts,
    bands,
    wrongConfident,
    shownWhenStopped,
    rows,
  };
}

function verdict(res) {
  const problems = [];
  if (res.expect === 'measure') {
    if (res.firstReading == null) problems.push('never produced a reading');
    if (res.coverage < 0.6) problems.push(`reading shown only ${(res.coverage * 100).toFixed(0)}% of the time`);
  }
  if (res.wrongConfident > 0) problems.push(`${res.wrongConfident} confident-but-wrong frames`);
  if (res.shownWhenStopped > 0) problems.push(`${res.shownWhenStopped} readings while rotor stopped`);
  const hi = res.bands[0];
  if (hi.n && hi.p95Win > 0.02) problems.push(`high-confidence p95 error ${(hi.p95Win * 100).toFixed(1)}% > 2%`);
  return problems;
}

const f = (v, d = 1) => (v == null ? '-' : (v * 100).toFixed(d) + '%');

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const verbose = args.includes('-v');
  const ids = args.filter((a) => !a.startsWith('-'));
  const list = ids.length ? SCENARIOS.filter((s) => ids.includes(s.id)) : SCENARIOS;
  const results = [];
  let failed = 0;
  for (const sc of list) {
    const res = runScenario(sc, { verbose });
    const problems = verdict(res);
    res.pass = problems.length === 0;
    res.problems = problems;
    if (!res.pass) failed++;
    results.push(res);
    const hi = res.bands[0];
    const fa = res.bands[1];
    console.log(
      `${res.pass ? 'PASS' : 'FAIL'} ${sc.id.padEnd(20)} first=${res.firstReading == null ? '-' : res.firstReading.toFixed(1) + 's'} ` +
        `shown=${f(res.coverage, 0)} hi:n=${hi.n} p95=${f(hi.p95Win, 2)} inst95=${f(hi.p95Inst)} ` +
        `fair:n=${fa.n} p95=${f(fa.p95Win, 2)} low:n=${res.bands[2].n} ` +
        `status=${JSON.stringify(res.statusCounts)} ${res.msPerFrame.toFixed(1)}ms` +
        (problems.length ? `\n     -> ${problems.join('; ')}` : '')
    );
  }
  // pooled calibration: error vs confidence band across all scenarios
  const pooled = BANDS.map((b) => {
    const ew = [];
    const ei = [];
    for (const r of results)
      for (const row of r.rows)
        if (row.status === 'measuring' && row.conf >= b.lo && row.conf < b.hi) {
          if (row.trueWin > 0) ew.push(Math.abs(row.rpm - row.trueWin) / row.trueWin);
          if (row.trueInst > 0.5) ei.push(Math.abs(row.rpm - row.trueInst) / row.trueInst);
        }
    return { band: b.name, n: ew.length, p50Win: pct(ew, 0.5), p95Win: pct(ew, 0.95), p99Win: pct(ew, 0.99), p95Inst: pct(ei, 0.95) };
  });
  console.log('\nPooled error by confidence band (vs true speed at newest data / vs true speed at the moment shown):');
  for (const p of pooled)
    console.log(`  ${p.band.padEnd(14)} n=${String(p.n).padStart(6)}  median=${f(p.p50Win, 2)}  p95=${f(p.p95Win, 2)}  p99=${f(p.p99Win, 2)}  p95(instant)=${f(p.p95Inst)}`);
  console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
  if (!ids.length) {
    const slim = results.map(({ rows, ...r }) => r);
    writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify({ when: new Date().toISOString(), results: slim, pooled }, null, 2));
  }
  process.exit(failed ? 1 : 0);
}
