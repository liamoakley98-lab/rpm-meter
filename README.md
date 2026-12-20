# RPM Meter

An iPhone web app (PWA) that measures how fast a small wind generator spins.
Put a bright pink or red sticker on one blade, tap START, and point the phone
at the rotor. The camera picture is analysed on the phone. Nothing is
uploaded, stored or tracked, and there are no accounts or analytics.

- `index.html`, `js/app.js`: the app (rear camera, START/STOP, screen stays awake)
- `js/tracker.js`: the measuring engine (pure JavaScript, no libraries)
- `js/ui.js`, `css/app.css`: the screen (big RPM number, confidence, messages)
- `manifest.webmanifest`, `sw.js`, `icons/`: Home Screen install and offline use
- `demo.html`, `js/demo.js`: laptop practice version with a simulated rotor
- `tests/`: simulator, scenarios, automated tests

## Hosting (needed before it works on an iPhone)

The camera only works over **HTTPS**. Any static host works, for example GitHub
Pages or Netlify. Upload the folder as it is; there is no build step.
On the iPhone: open the address in Safari, tap Share, then **Add to Home Screen**.

## Tap to zoom

During measuring, tap the wind generator on the screen:
- if the rotor has already been found, the view zooms so the whole rotor fits
  the screen, centred on it;
- if not, it zooms in 2× where tapped (tap again for up to 4×).

Only the zoomed area is measured, so other pink/red things (and reflections
in window glass) outside it are ignored. The iPhone 11 has no zoom lens, so this is
a digital zoom: the app asks for a 1080p picture so that zooming keeps detail.
**Zoom out** returns to the full view. Safari doesn't let web apps choose the
camera's focus point, so focus is left to the phone.

Through a window: hold the phone close to the glass and turn off lamps or the
TV that reflect in it.

## How it measures

1. **Find the sticker.** Pixels with a strong pink/red colour are picked out.
   Orange and brown are deliberately excluded so wooden blades don't match.
   Anything that stays pink/red for about 2 s (a red bucket, bricks) counts as
   background and is ignored, so only the moving sticker is left.
2. **Find the centre.** Sticker positions are collected until they cover
   more than 210° of a circle. A circle is then fitted. A rotor seen at an
   angle traces an ellipse, which still works.
3. **Follow it.** Each frame, the sticker's angle around the centre is added to
   a running total. If the sticker moves more than 0.38 of a turn between two
   frames, the direction becomes ambiguous, so the app says "too fast" rather
   than guessing.
4. **Time whole turns.** The app notes the time whenever the sticker passes
   one of 12 fixed angles. Times taken at the same angle one turn apart give
   exact turn times, even when the rotor is seen at an angle. A trend line
   through recent turn times gives the current RPM. The window adapts: longer
   when the speed is steady (a calm number), shorter when it changes (quick
   response).
5. **Steady the picture.** Hand shake is estimated from the background (the
   rotor area is left out) and subtracted.

### Confidence

The percentage multiplies measured factors (see `_report` in `tracker.js`):
how often the sticker was found, sticker movement per frame (closeness to
the camera's limit), turn-to-turn consistency, how well the last estimate
predicted the next turn, how fast the speed is changing within a turn, the
amount of data, how recent the last update was, sticker size/strength and
light level. It is capped at 99%. Below 50% no number is shown.
When the sticker is lost, the rotor stops or it spins too fast, no number is shown.

## Test results: automated simulation only

Full table: [`tests/RESULTS.md`](tests/RESULTS.md). Run with `npm test`
(about 1 minute; Node 18+).

28 scenarios render a rotor at known, often changing, speeds. They include
motion blur, rolling shutter, dim light, noise, hand shake, viewing at an
angle, a post in front, a hand blocking the view, red objects in the scene,
dropped frames, timestamp jitter and speeds beyond the camera's limit.
24/28 pass. Pooled accuracy against the true speed:

| Confidence shown | 95% of readings within | 99% within |
|---|---|---|
| 90% or more | 0.8% | 2.2% |
| 75–89% | 3.0% | 5.2% |
| below 75% | 65% | 128% |

**Failing or weak cases (known limitations):**
- *Extreme gusts* (speed changing ±40% within about one turn): 95% of high-confidence readings are within 3.4%. A few frames were 5%+ off at ≥75% confidence.
- *Very shaky hands* (shake about 5% of the picture width): within 4.0%, with some confidently wrong frames. Resting the phone on something helps.
- *Sudden change in acceleration in the first turns*: for about 1 s the reading lags. This can happen at "fair" (75–89%) confidence.
- *Gusty wind*: 95% of high-confidence readings within 2.1%, just over the 2% target.

**Things it cannot do (by design it says so instead of guessing):**
- **Too fast:** the limit is about 0.38 turns per camera frame. At 30 frames/s
  that is about 680 RPM; at 60 frames/s about 1,370 RPM. The app asks the
  camera for 60 frames/s, but whether the iPhone delivers that **has not been
  checked**.
- **Already spinning above the limit when started:** if the rotor is already
  faster than about 1,200 RPM (30 frames/s) when measuring starts, the camera
  can see it as a slower speed. This is the wagon-wheel effect. If the rotor
  speeds up past the limit *while being watched*, it is caught (tested). If
  it starts above, it can be missed. Start measuring in lighter wind if the
  rotor is very fast.
- **Heavy motion blur / very dark:** the sticker smears or fades and can't be
  found. The app then shows no reading (tested).
- **Very slow:** a reading needs one full turn. At 3 RPM that is 20 seconds.
- **Rolling shutter:** I looked into it as a way to measure higher speeds. It
  wasn't used, because the phone's row-readout time isn't available to web
  pages. Its timing effect cancels out over whole turns (included in the simulation).

## Tested in a desktop browser (not an iPhone)

- `node tests/e2e-camera.cjs`: the real `index.html` in desktop Chromium
  (Playwright) with a fake camera playing simulated video at 180 RPM.
  All 24 readings showed 180 RPM; the offline service worker installed and STOP
  turned the camera off. This proves the camera → screen path in Chromium only.
- `node tests/e2e-zoom.cjs`: fake camera showing a **small, distant**
  generator off to one side at 400 RPM, plus a pink reflection. Before
  zooming it read 400 RPM at 86% (fair); after tapping it, 14/14 readings
  were 400 RPM at 99%. Zoom out restored the full view.
- `demo.html` was checked the same way, including tapping to zoom.

## Not yet tested on a physical iPhone

None of the following has been tried on a real iPhone. They are the first
things to check:
- camera start in Safari and in the Home Screen app (iOS sometimes asks for
  camera permission again each launch)
- the frame rate the iPhone 11 actually gives (30 or 60)
- processing speed (the app drops to a smaller picture if it's too slow)
- frame timestamps (`requestVideoFrameCallback`)
- sticker detection in real daylight with real stickers
- accuracy against a known speed (for example a turntable at 33⅓ / 45 RPM,
  or a drill with a speed readout)
