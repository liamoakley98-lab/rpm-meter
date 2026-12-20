// End-to-end: real index.html, fake camera showing a small distant generator.
// Checks it can't be measured un-zoomed, then taps it twice to zoom in.
// Usage: node tests/e2e-zoom.cjs far.y4m <trueRpm> [shotPrefix]
const { chromium } = require('playwright');
const [file, trueRpm, shot] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`] });
  const ctx = await browser.newContext({ viewport: { width: 414, height: 896 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://localhost:8123/index.html');
  await page.tap('.go');
  const read = () => page.evaluate(() => ({ num: document.querySelector('.num').textContent, conf: document.querySelector('.conf-text').textContent, msg: document.querySelector('.msg').textContent }));
  await page.waitForTimeout(4000);
  console.log('before zoom:', JSON.stringify(await read()));
  if (shot) await page.screenshot({ path: shot + '-before.png' });
  // generator hub at camera pixel (351,336) of 540x960 -> screen point
  const k = Math.max(414 / 540, 896 / 960), vx = (540 - 414 / k) / 2;
  await page.tap('#app', { position: { x: (351 - vx) * k, y: 336 * k } });
  await page.waitForTimeout(300);
  await page.tap('#app', { position: { x: 207, y: 448 } });
  const rows = [];
  for (let i = 0; i < 14; i++) { await page.waitForTimeout(500); rows.push(await read()); }
  rows.forEach((r) => console.log('zoomed:', JSON.stringify(r)));
  if (shot) await page.screenshot({ path: shot + '-zoomed.png' });
  const zoomBtn = await page.isVisible('.zoom-out');
  await page.tap('.zoom-out');
  await page.waitForTimeout(300);
  const tf = await page.evaluate(() => document.querySelector('video').style.transform);
  const nums = rows.map((r) => parseFloat(r.num)).filter((v) => !Number.isNaN(v));
  const errs = nums.map((v) => Math.abs(v - trueRpm) / trueRpm);
  console.log(`zoomed readings=${nums.length}/${rows.length} maxErr=${nums.length ? (Math.max(...errs) * 100).toFixed(2) + '%' : '-'} zoomOutShown=${zoomBtn} transformAfterZoomOut="${tf}" pageErrors=${errors.length}`);
  errors.forEach((e) => console.log('ERR', e));
  await browser.close();
})();
