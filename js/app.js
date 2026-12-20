// RPM Meter — the real app: rear camera -> measuring engine -> screen.
// Everything runs on the phone. No pictures are stored or sent anywhere.
import { mountMeter, FrameProcessor } from './ui.js';

const screen = document.getElementById('app');
const proc = new FrameProcessor();
let stream = null;
let video = null;
let running = false;
let wakeLock = null;
let timeSource = null; // 'capture' | 'media' | 'clock'
let lastMediaTime = -1;

const ui = mountMeter(screen, {
  onStart: start,
  onStop: stop,
  onTap: (x, y) => proc.tapZoom(x, y),
  onZoomOut: () => proc.zoomOut(),
});

async function start() {
  if (running) return;
  if (!window.isSecureContext) {
    ui.showError('This page must be opened with an address starting https:// for the camera to work.');
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    ui.showError('This browser cannot use the camera. Please open the page in Safari.');
    return;
  }
  try {
    stream = await openCamera();
  } catch (err) {
    ui.showError(cameraErrorText(err));
    return;
  }
  video = document.createElement('video');
  video.setAttribute('playsinline', '');
  video.setAttribute('muted', '');
  video.muted = true;
  video.autoplay = true;
  video.srcObject = stream;
  ui.feed.replaceChildren(video);
  try {
    await video.play();
  } catch (err) {
    stopCamera();
    ui.showError('The camera could not start. Please tap START again.');
    return;
  }
  running = true;
  proc.zoomOut();
  timeSource = null;
  lastMediaTime = -1;
  ui.setRunning(true);
  keepScreenOn();
  scheduleNext();
}

function stop() {
  running = false;
  stopCamera();
  ui.setRunning(false);
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

function stopCamera() {
  if (stream) for (const tr of stream.getTracks()) tr.stop();
  stream = null;
  if (video) {
    video.srcObject = null;
    video.remove();
  }
  video = null;
}

async function openCamera() {
  // Ask for 60 frames a second where the phone allows it (it doubles the
  // fastest speed that can be measured) and a sharp picture (for zooming in
  // on a small, distant generator).
  const tries = [
    { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } },
    { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
    { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    { facingMode: 'environment' },
    true,
  ];
  let lastErr;
  for (const video of tries) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (err) {
      lastErr = err;
      if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) throw err;
    }
  }
  throw lastErr;
}

function cameraErrorText(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'The camera is not allowed. On the iPhone open Settings, then Safari, then Camera, and choose Allow. Then tap START again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device.';
  if (name === 'NotReadableError') return 'The camera is being used by another app. Close it and tap START again.';
  return 'The camera could not start. Please tap START again.';
}

// --- frame loop -------------------------------------------------------------
function scheduleNext() {
  if (!running || !video) return;
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    video.requestVideoFrameCallback(onVideoFrame);
  } else {
    requestAnimationFrame((now) => onFrame(now / 1000, true));
  }
}

// One call per new camera frame, with its own timestamp where available.
function onVideoFrame(now, meta) {
  if (!running) return;
  let t = now / 1000;
  if (timeSource == null) {
    if (meta && typeof meta.captureTime === 'number' && meta.captureTime > 0) timeSource = 'capture';
    else if (meta && typeof meta.mediaTime === 'number' && meta.mediaTime > 0) timeSource = 'media';
    else timeSource = 'clock';
  }
  if (timeSource === 'capture' && meta.captureTime > 0) t = meta.captureTime / 1000;
  else if (timeSource === 'media') {
    if (meta.mediaTime > lastMediaTime) {
      t = meta.mediaTime;
      lastMediaTime = meta.mediaTime;
    } else {
      timeSource = 'clock'; // media time not usable on this device
      proc.reset();
    }
  }
  onFrame(t, false);
}

function onFrame(t, dedupe) {
  if (!running || !video) return;
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (w && h) {
    const out = proc.process(video, w, h, t, { dedupe, screenW: screen.clientWidth, screenH: screen.clientHeight });
    if (out) ui.update(out.res, out.view);
  }
  scheduleNext();
}

// --- keep the screen awake while measuring ----------------------------------
async function keepScreenOn() {
  try {
    if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    wakeLock = null;
  }
}

// The camera stops when the app is put away; turn everything off cleanly.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && running) stop();
});

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
