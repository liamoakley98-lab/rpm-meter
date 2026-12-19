// Writes a simulated rotor video as a .y4m file that Chromium can use as a
// fake camera (--use-file-for-fake-video-capture). Usage:
//   node tests/make-y4m.mjs out.y4m <rpm> <seconds> [fps]
import { makeScene, makePhase, renderFrame } from './sim.mjs';
import { openSync, writeSync, closeSync } from 'node:fs';
const [out, rpmArg, durArg, fpsArg] = process.argv.slice(2);
const rpm = Number(rpmArg || 180);
const dur = Number(durArg || 10);
const fps = Number(fpsArg || 30);
const W = 240, H = 428;
const phase = makePhase(() => rpm, dur + 1);
const sc = makeScene({ W, H, phase, seed: 3 });
const rgba = new Uint8ClampedArray(W * H * 4);
const fd = openSync(out, 'w');
writeSync(fd, `YUV4MPEG2 W${W} H${H} F${fps}:1 Ip A1:1 C420jpeg\n`);
const Y = Buffer.alloc(W * H), U = Buffer.alloc((W / 2) * (H / 2)), V = Buffer.alloc((W / 2) * (H / 2));
for (let k = 0; k < Math.round(dur * fps); k++) {
  renderFrame(sc, k / fps, rgba);
  for (let i = 0; i < W * H; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    Y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  for (let y = 0; y < H / 2; y++)
    for (let x = 0; x < W / 2; x++) {
      let r = 0, g = 0, b = 0;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const p = ((2 * y + dy) * W + 2 * x + dx) * 4;
        r += rgba[p]; g += rgba[p + 1]; b += rgba[p + 2];
      }
      r /= 4; g /= 4; b /= 4;
      U[y * (W / 2) + x] = Math.max(0, Math.min(255, 128 - 0.168736 * r - 0.331264 * g + 0.5 * b));
      V[y * (W / 2) + x] = Math.max(0, Math.min(255, 128 + 0.5 * r - 0.418688 * g - 0.081312 * b));
    }
  writeSync(fd, 'FRAME\n');
  writeSync(fd, Y); writeSync(fd, U); writeSync(fd, V);
}
closeSync(fd);
console.log('wrote', out);
