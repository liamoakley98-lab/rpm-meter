// End-to-end: real index.html in desktop Chromium with a fake camera playing a
// simulated rotor at a known speed. Usage: node tests/e2e-camera.cjs file.y4m <trueRpm>
const { chromium } = require('playwright');
const [file, trueRpm] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`],
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['camera'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://localhost:8123/index.html');
  await page.click('.go');
  const rows = [];
  for (let i = 0; i < 24; i++) {
    await page.waitForTimeout(500);
    rows.push(await page.evaluate(() => ({
      num: document.querySelector('.num').textContent,
      conf: document.querySelector('.conf-text').textContent,
      msg: document.querySelector('.msg').textContent,
    })));
  }
  await page.screenshot({ path: process.env.SHOT || 'e2e.png' });
  const sw = await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration()));
  await page.click('.stop');
  const camOff = await page.evaluate(() => !document.querySelector('video'));
  for (const r of rows) console.log(JSON.stringify(r));
  const nums = rows.map((r) => parseFloat(r.num)).filter((v) => !Number.isNaN(v));
  const errs = nums.map((v) => Math.abs(v - trueRpm) / trueRpm);
  console.log(`readings=${nums.length}/${rows.length} maxErr=${(Math.max(...errs) * 100).toFixed(2)}% serviceWorker=${sw} cameraOffAfterStop=${camOff} pageErrors=${errors.length}`);
  errors.forEach((e) => console.log('ERR', e));
  await browser.close();
})();
