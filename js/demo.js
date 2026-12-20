// Laptop demo: a drawn wind generator stands in for the iPhone camera.
// The picture is fed through exactly the same measuring code as the real app.
import { mountMeter, FrameProcessor } from './ui.js';

const TAU = Math.PI * 2;
const CAMERA_FPS = 30; // like an iPhone camera in its normal video mode

const $ = (id) => document.getElementById(id);
const phone = $('phone-screen');
const proc = new FrameProcessor();
let running = false;

const ui = mountMeter(phone, {
  onTap: (x, y) => proc.tapZoom(x, y),
  onZoomOut: () => proc.zoomOut(),
  onStart: () => {
    running = true;
    proc.zoomOut();
    ui.setRunning(true);
    lastProc = 0;
  },
  onStop: () => {
    running = false;
    ui.setRunning(false);
  },
});

// scene canvas = the "camera picture"
const scene = document.createElement('canvas');
ui.feed.appendChild(scene);
const sctx = scene.getContext('2d');

// --- simulated world ------------------------------------------------------
const sim = { rpm: 0, angle: 0, wind: Number($('wind').value), gusty: false, shaky: false, blockUntil: 0 };
const WIND_NAMES = ['Calm', 'Light air', 'Light breeze', 'Gentle breeze', 'Moderate breeze', 'Fresh breeze', 'Strong breeze', 'Near gale', 'Gale', 'Strong gale', 'Storm'];
const targetFor = (w) => 7 * w * w; // 0..700 RPM

function updateWindLabel() {
  $('wind-name').textContent = WIND_NAMES[sim.wind];
}
$('wind').addEventListener('input', (e) => {
  sim.wind = Number(e.target.value);
  updateWindLabel();
});
updateWindLabel();
function toggle(id, key) {
  const b = $(id);
  b.addEventListener('click', () => {
    sim[key] = !sim[key];
    b.setAttribute('aria-pressed', String(sim[key]));
  });
}
toggle('gusty', 'gusty');
toggle('shaky', 'shaky');
$('block').addEventListener('click', () => {
  sim.blockUntil = performance.now() / 1000 + 2.5;
});

const gust = (t) => 0.5 * Math.sin(t / 2.9) + 0.3 * Math.sin(t / 1.6 + 2) + 0.2 * Math.sin(t / 0.95 + 4);
const shake = (t) => ({
  x: 0.022 * (Math.sin(t * 1.9) * 0.7 + Math.sin(t * 13.1 + 1) * 0.3 + Math.sin(t * 0.4) * 0.8),
  y: 0.018 * (Math.sin(t * 1.5 + 2) * 0.7 + Math.sin(t * 11.3 + 3) * 0.3 + Math.sin(t * 0.33 + 1) * 0.8),
});

// --- drawing --------------------------------------------------------------
function drawWorld(ctx, w, h, t) {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.7);
  sky.addColorStop(0, '#5d9fe0');
  sky.addColorStop(1, '#bcd9f2');
  ctx.fillStyle = sky;
  ctx.fillRect(-w, -h, w * 3, h * 3);
  // clouds
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (const [cx, cy, r] of [[0.15, 0.12, 0.07], [0.22, 0.1, 0.06], [0.8, 0.2, 0.08], [0.88, 0.18, 0.05], [0.55, 0.06, 0.045]]) {
    ctx.beginPath();
    ctx.ellipse(cx * w, cy * h, r * w * 1.6, r * w * 0.8, 0, 0, TAU);
    ctx.fill();
  }
  // hills
  ctx.fillStyle = '#6f9a58';
  ctx.beginPath();
  ctx.moveTo(-w, h * 0.72);
  for (let x = -w; x <= 2 * w; x += w / 20) ctx.lineTo(x, h * (0.66 + 0.03 * Math.sin(x / w * 5)));
  ctx.lineTo(2 * w, 2 * h);
  ctx.lineTo(-w, 2 * h);
  ctx.fill();
  ctx.fillStyle = '#4f7d3c';
  ctx.fillRect(-w, h * 0.76, w * 3, h * 2);
  // hedge + shed
  ctx.fillStyle = '#3c6a30';
  for (let i = -2; i < 14; i++) {
    ctx.beginPath();
    ctx.arc(i * w * 0.09, h * 0.75, w * 0.06, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = '#8b8f94';
  ctx.fillRect(w * 0.68, h * 0.62, w * 0.24, h * 0.11);
  ctx.fillStyle = '#5c6066';
  ctx.beginPath();
  ctx.moveTo(w * 0.66, h * 0.62);
  ctx.lineTo(w * 0.8, h * 0.57);
  ctx.lineTo(w * 0.94, h * 0.62);
  ctx.fill();
  // fence posts
  ctx.fillStyle = '#a58a66';
  for (let i = 0; i < 9; i++) ctx.fillRect(w * (0.02 + i * 0.12), h * 0.79, w * 0.018, h * 0.07);
  ctx.fillRect(-w, h * 0.805, w * 3, h * 0.008);
  // pole + generator body + tail
  const hx = w * 0.5;
  const hy = h * 0.4;
  ctx.fillStyle = '#7d8288';
  ctx.fillRect(hx - w * 0.018, hy, w * 0.036, h * 0.5);
  ctx.fillStyle = '#9aa0a6';
  ctx.fillRect(hx - w * 0.01, hy - w * 0.04, w * 0.22, w * 0.07);
  ctx.fillStyle = '#c9ced3';
  ctx.beginPath();
  ctx.moveTo(hx + w * 0.2, hy - w * 0.06);
  ctx.lineTo(hx + w * 0.36, hy - w * 0.16);
  ctx.lineTo(hx + w * 0.36, hy + w * 0.05);
  ctx.closePath();
  ctx.fill();
}

function drawRotor(ctx, w, h, angle) {
  const hx = w * 0.5;
  const hy = h * 0.4;
  const L = w * 0.38;
  ctx.save();
  ctx.translate(hx, hy);
  for (let j = 0; j < 3; j++) {
    ctx.save();
    ctx.rotate(angle + (j * TAU) / 3);
    // blade: cut from grey drain pipe
    ctx.fillStyle = '#e4e6e3';
    ctx.strokeStyle = '#9fa3a0';
    ctx.lineWidth = w * 0.004;
    ctx.beginPath();
    ctx.moveTo(w * 0.03, -w * 0.035);
    ctx.quadraticCurveTo(L * 0.6, -w * 0.06, L, -w * 0.03);
    ctx.lineTo(L, w * 0.012);
    ctx.quadraticCurveTo(L * 0.6, w * 0.02, w * 0.03, w * 0.025);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    if (j === 0) {
      // the pink sticker
      ctx.fillStyle = '#ff2d8a';
      ctx.beginPath();
      ctx.arc(L * 0.84, -w * 0.012, w * 0.022, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.fillStyle = '#444a50';
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.04, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawHand(ctx, w, h) {
  ctx.fillStyle = '#d9a989';
  ctx.beginPath();
  ctx.ellipse(w * 0.45, h * 0.55, w * 0.75, h * 0.42, -0.3, 0, TAU);
  ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.12)';
  for (let i = 0; i < 4; i++) ctx.fillRect(w * (0.1 + i * 0.2), h * 0.12, w * 0.012, h * 0.3);
}

function render(t, w, h) {
  sctx.save();
  if (sim.shaky) {
    const s = shake(t);
    sctx.translate(s.x * w, s.y * w);
  }
  drawWorld(sctx, w, h, t);
  // a short camera exposure blurs a fast rotor slightly (1/250 s)
  const blur = (sim.rpm / 60) * TAU * (1 / 250);
  const n = Math.max(1, Math.min(5, Math.ceil(blur / 0.07)));
  for (let i = 0; i < n; i++) {
    sctx.globalAlpha = n === 1 ? 1 : 1 / (n - i);
    drawRotor(sctx, w, h, sim.angle - (blur * i) / n);
  }
  sctx.globalAlpha = 1;
  if (t < sim.blockUntil) drawHand(sctx, w, h);
  sctx.restore();
}

// --- main loop --------------------------------------------------------------
let lastT = performance.now() / 1000;
let lastProc = 0;
function frame(nowMs) {
  const t = nowMs / 1000;
  const dt = Math.min(0.1, t - lastT);
  lastT = t;
  let target = targetFor(sim.wind);
  if (sim.gusty) target *= Math.max(0, 1 + 0.35 * gust(t));
  sim.rpm += (target - sim.rpm) * (1 - Math.exp(-dt / 2.2)); // rotor inertia
  sim.angle += (sim.rpm / 60) * TAU * dt;
  $('true-rpm').textContent = sim.rpm < 20 ? sim.rpm.toFixed(1) : Math.round(sim.rpm);

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(phone.clientWidth * dpr);
  const h = Math.round(phone.clientHeight * dpr);
  if (scene.width !== w || scene.height !== h) {
    scene.width = w;
    scene.height = h;
  }
  // The demo "camera" takes 30 pictures a second, like the iPhone.
  if (t - lastProc >= 1 / CAMERA_FPS - 0.004) {
    lastProc = t;
    render(t, w, h);
    if (running) {
      const out = proc.process(scene, w, h, t, { screenW: phone.clientWidth, screenH: phone.clientHeight });
      if (out) ui.update(out.res, out.view);
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
