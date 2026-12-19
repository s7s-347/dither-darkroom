# Dither Darkroom

Turn a photo into a dithered print: Floyd–Steinberg, Atkinson, Bayer and blue noise, with classic palettes or
colours taken from the photo, then export a crisp PNG. It runs entirely on your device, and nothing is uploaded.

## Features

- **Six methods.** Threshold, Bayer 4×4 and 8×8, blue noise (a void-and-cluster texture), Floyd–Steinberg and
  Atkinson. Dithering runs in linear light, so a 50% dot pattern looks as bright as the grey it stands for.
- **Palettes.** 1-bit, Silver 4, Sepia 4, Pocket green and Retro 16; a custom palette (colour pickers, or paste hex
  codes and `.hex` lines); or 2–32 colours from the photo by k-means or median cut, both in OKLab.
- **Contact sheet.** The same photo through all six methods side by side, as whole frames or as a detail at 200%,
  with the time each took. Arrow keys choose a frame; Enter opens it.
- **Pixel-exact preview.** Every dot is drawn as a whole number of device pixels (Fit, 100%, 200%, 400%), so the
  pattern on screen is the pattern in the file. A before/after divider compares it with the original.
- **Print width and exposure.** 128–640 dots, or any width from 16 up to the working copy's (at most 2048), plus
  Brightness, Contrast and Midtones. Fine-tune switches linear light, perceptual or RGB colour matching, and
  alternate row direction.
- **Export.** An indexed PNG at the smallest bit depth (a 1280 × 960 1-bit print is about 8 KB), scaled ×1–×8 with
  hard edges. Save, share (phone) or copy. The size shown is the real file size.
- **Any photo.** Open, drop or paste (Ctrl+V). Big photos are reduced to 2048 px on the long side first. Four
  procedural samples if you have none to hand.
- **Undo and redo** for every setting (Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y).
- **Desktop and phone.** A side panel on desktop; on phones, a dock that opens bottom sheets, with pinch, pan,
  double-tap, tap-to-move the Compare divider and press-and-hold on the print.
- **Offline, no build step.** Double-click `index.html` and it works, `file://` included. Hosted copies also work
  offline through a service worker.

## Screenshots

![Desktop: the harbour sample in Floyd–Steinberg 1-bit at 200%, with the before/after divider](docs/screenshots/desktop.png)

![Desktop: the contact sheet, six methods side by side](docs/screenshots/desktop-sheet.png)

| Phone | Phone, Method sheet |
| --- | --- |
| ![Phone: the harbour sample with colours from the photo](docs/screenshots/phone.png) | ![Phone: the Method sheet with a crop of each method](docs/screenshots/phone-method.png) |

The approved design is in [`docs/design/`](docs/design/): open [`mockups.html`](docs/design/mockups.html), or see
the frames in [`docs/design/screens/`](docs/design/screens/) (D1–D4 desktop at 1280×800, M1–M5 phone at 375×812).
[`DESIGN_NOTES.md`](docs/design/DESIGN_NOTES.md) has the behaviour the screens can't show.

## Run it

Open `index.html` in a browser. That's all: there is nothing to install or build.

To serve it instead (any static server works):

```sh
python -m http.server 8000      # then open http://localhost:8000
```

### Tests

Unit tests need Node 22 or later and no packages:

```sh
npm test                 # algorithm core, worker protocol and worker harness (node:test)
npm run test:coverage    # the same, with coverage gates: core.js 95% lines / 90% branches, worker.js 90% lines
npm run blue-noise       # regenerate the blue-noise texture embedded in core.js
```

Browser tests drive your installed Google Chrome through Playwright and serve the app with Python 3 on port 4174.
Run `npm install` once, then:

```sh
npm run fixtures           # make the test photos (the 48 MP JPEG and the 400 MP PNG are not committed)
npm run test:e2e           # end to end, desktop 1280×800 and phone 375×812
npm run test:a11y          # accessibility: axe, keyboard, focus, target size, reflow
npm run test:perf          # timing budgets, one worker at a time; run it on an idle machine
npm run test:e2e:coverage  # the browser suite with app.js line coverage (at least 80%)
npm run test:all           # unit, coverage, end to end and accessibility
```

[`docs/TEST_PLAN.md`](docs/TEST_PLAN.md) has the 259 cases behind these.

## Deploy to GitHub Pages

[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) runs the tests and publishes `index.html`, `sw.js`
and `src/` on every push to `main`.

1. Push the repo to GitHub.
2. In the repo, open **Settings → Pages** and set **Source: GitHub Actions**.
3. Push to `main`. The site appears at `https://<user>.github.io/<repo>/`.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Ctrl+O` | open a photo |
| `Ctrl+V` | paste a photo |
| `Ctrl+Z` | undo a setting |
| `Ctrl+Shift+Z`, `Ctrl+Y` | redo |
| `←` `→`, `Page Up` `Page Down`, `Home` `End` | on the Compare divider: move 1%, 10%, to the ends |
| arrows | on the easel, when the print is bigger than it: pan |
| arrows, `Enter` | on the contact sheet: choose a frame, open it in Preview |
| double-click a slider | reset it |

Undo and redo do nothing while focus is in a text field. There are no single-key shortcuts.

## Project structure

```
dither-darkroom/
├── index.html              markup, icon sprite, dialogs
├── sw.js                   offline cache for the hosted copy (network first)
├── src/
│   ├── js/
│   │   ├── core.js         ddCore(): colour, resize, exposure, dithering, palettes, PNG, samples, view math
│   │   ├── worker.js       ddWorker(): photo store and jobs (render, sheet, export), newest request wins
│   │   └── app.js          state, undo, controls, preview, contact sheet, input, export, phone sheets, gestures
│   ├── css/app.css         darkroom tokens, layout, components, phone layout, motion and contrast preferences
│   └── fonts/              Big Shoulders Stencil, IBM Plex Sans and Mono (woff2, OFL)
├── tools/blue-noise.js     void-and-cluster generator for the embedded texture
├── tests/
│   ├── *.test.mjs          unit tests: colour, dithering, palettes, PNG, view math, the worker (node:test)
│   ├── e2e/                Playwright specs, page object, helpers and the app.js coverage report
│   ├── fixtures/           test photos and make-fixtures.mjs, which generates them
│   └── perf/               core timings against ALGORITHMS.md
├── docs/
│   ├── ARCHITECTURE.md     files, data flow, worker protocol, state, layout, accessibility, decisions
│   ├── ALGORITHMS.md       every algorithm, with formulas, complexity and measured timings
│   ├── TEST_PLAN.md        the test cases, each with steps, expected result and the spec it checks
│   ├── design/             approved mockups and design notes
│   └── screenshots/        README images
└── .github/workflows/deploy.yml
```

## Tech stack

Plain HTML, CSS and JavaScript (ES2023), as classic scripts so the page works from `file://`. A Web Worker built
from a Blob URL does the heavy work. PNGs are written by hand and compressed with the browser's
`CompressionStream`. No runtime libraries and no build tools. Unit tests use Node's built-in runner; the browser
tests use Playwright and axe-core, as development dependencies only.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the file map, how a setting change becomes pixels, the worker
  protocol and cancellation, state and undo, pixel-exact layout, accessibility, testing and the key decisions.
- [docs/ALGORITHMS.md](docs/ALGORITHMS.md): sRGB and linear light, OKLab, resizing, exposure, error diffusion,
  Bayer matrices, void-and-cluster blue noise, k-means++ and median cut, and the indexed PNG encoder.
- [docs/TEST_PLAN.md](docs/TEST_PLAN.md): every test case with its steps, expected result and the spec or decision
  it checks.

## Credits

Retro 16 is the Sweetie 16 palette by GrafxKid. Fonts: Big Shoulders Stencil Display (Patric King) and IBM Plex
(IBM), both under the SIL Open Font License; the licences are in [`src/fonts/`](src/fonts/).

## License

[MIT](LICENSE) © 2026 Dither Darkroom authors
