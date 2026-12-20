// Fake-camera video of a small, distant generator (for testing tap-to-zoom).
// Usage: node tests/make-y4m-far.mjs out.y4m <rpm> <seconds>
import { makeScene, makePhase, renderFrame } from './sim.mjs';
import { openSync, writeSync, closeSync } from 'node:fs';
const [out, rpmArg, durArg] = process.argv.slice(2);
const rpm = Number(rpmArg || 400), dur = Number(durArg || 8), fps = 30;
const W = 540, H = 960;
const phase = makePhase(() => rpm, dur + 1);
const sc = makeScene({ W, H, phase, seed: 5, hubX: 351, hubY: 336, bladeLen: 45, bladeWidth: 7, hubR: 4, markerR: 2.5, noise: 2,
  // a faint lamp reflected in the window glass (static)
  distractors: [{ x: 60, y: 120, w: 26, h: 26, color: [235, 90, 120] }] });
const rgba = new Uint8ClampedArray(W * H * 4);
const fd = openSync(out, 'w');
writeSync(fd, `YUV4MPEG2 W${W} H${H} F${fps}:1 Ip A1:1 C420jpeg\n`);
const Y = Buffer.alloc(W * H), U = Buffer.alloc(W * H / 4), V = Buffer.alloc(W * H / 4);
for (let f = 0; f < dur * fps; f++) {
  renderFrame(sc, f / fps, rgba);
  for (let i = 0; i < W * H; i++) Y[i] = 0.299 * rgba[i*4] + 0.587 * rgba[i*4+1] + 0.114 * rgba[i*4+2];
  for (let y = 0; y < H / 2; y++) for (let x = 0; x < W / 2; x++) {
    let r = 0, g = 0, b = 0;
    for (const [dx, dy] of [[0,0],[1,0],[0,1],[1,1]]) { const p = ((2*y+dy) * W + 2*x+dx) * 4; r += rgba[p]; g += rgba[p+1]; b += rgba[p+2]; }
    r /= 4; g /= 4; b /= 4;
    U[y*(W/2)+x] = Math.max(0, Math.min(255, 128 - 0.1687*r - 0.3313*g + 0.5*b));
    V[y*(W/2)+x] = Math.max(0, Math.min(255, 128 + 0.5*r - 0.4187*g - 0.0813*b));
  }
  writeSync(fd, 'FRAME\n'); writeSync(fd, Y); writeSync(fd, U); writeSync(fd, V);
}
closeSync(fd);
console.log('wrote', out);
