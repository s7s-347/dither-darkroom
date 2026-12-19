# Architecture

Dither Darkroom is three classic scripts, one stylesheet and one HTML page. There is no build step, so the page runs
from a double-clicked `index.html` (`file://`) exactly as it runs from a server.

## Files

| File | Role | Touches the DOM |
| --- | --- | --- |
| `src/js/core.js` | `ddCore()`: pure functions. Colour science, resize, exposure, dithering, palette extraction, PNG encoding, the sample photos and view math | no |
| `src/js/worker.js` | `ddWorker(core)`: holds the photo and runs jobs off the main thread | no |
| `src/js/app.js` | the page: state, undo, controls, drawing, input, export, phone sheets and gestures | yes |
| `src/css/app.css` | design tokens, desktop layout, the phone layout (one media query at 760 px), 44 px targets (that width or a coarse pointer), motion and forced-colour rules | |
| `index.html` | markup for both layouts, the icon sprite, the export and help dialogs | |
| `sw.js` | offline cache for a hosted copy | |

### Why classic scripts, and how the worker is built

Browsers refuse ES modules and `importScripts` from `file://`. So `core.js` and `worker.js` each define a single
function that refers to nothing outside itself, and `app.js` builds the worker from their source text:

```js
new Worker(URL.createObjectURL(new Blob([`${ddCore}\n${ddWorker}\nddWorker(ddCore());`])));
```

`Function.prototype.toString` returns a function's exact source, so the worker gets the same code the page and the
tests use. Node tests load `core.js` through a one-line `module.exports` at its end.

## From a setting to pixels

```
control change ──► s (settings) ──► commit() ──► undo history
                         │
                         └─► request() ──► key = JSON of the job settings
                                 │          same as the last request? stop
                                 ▼
                        worker: render | sheet ─► resize (cached per width)
                                 │               ─► photo palette (cached per algorithm and k)
                                 │               ─► dither ─► palette colours ─► RGBA
                                 ▼
                     main: drawResult() ─► two canvases (print and original) at k device px per dot
```

- **Live sliders** send a request at most every 100 ms while dragging (a trailing throttle). With
  `prefers-reduced-motion` they wait for `change`, because a re-dithered 1-bit frame flickers.
- **The contact sheet** is one `sheet` job that dithers all six methods with the same settings. Choosing another
  frame doesn't need the worker: the request key leaves the method out, so a change of method redraws from the
  cached frames. Leaving the sheet reuses them for the preview too.

## Worker protocol

| Message | From → to | Payload | Notes |
| --- | --- | --- | --- |
| `photo` | page → worker | working-size RGBA (transferred), `w`, `h`, and the original size `w0`, `h0` | clears the print, sample and palette caches; the print's height follows `w0 × h0` (falls back to `w × h`) |
| `render` | page → worker | `id`, settings (with palette colours, or `palette: 'photo'`) | cancellable |
| `sheet` | page → worker | as `render` | all six methods; cancellable |
| `export` | page → worker | `id`, settings, `scale` | answers with a PNG `Blob`; the newest export wins |
| `progress` | worker → page | `id`, fraction `f`, and `done` (frames finished; 0 while the photo's palette is worked out) for sheets | at most every 25 ms |
| `render` / `sheet` | worker → page | RGBA of the print and of the resized original (transferred), palette, timings | |
| `photoPalette` | worker → page | the photo's own palette, for its tile | sent after a print that used a fixed palette |
| `error` | worker → page | `id`, `job`, message | |

**Newest request wins.** Every render or sheet request carries a rising `id`, and the worker remembers the newest.
Long loops call a `tick` once per row; every 25 ms the tick posts progress, yields to the event loop with
`setTimeout(0)` (so a newer message can arrive) and then throws `'cancelled'` if a newer job has started. The page
also ignores any result whose `id` isn't the newest it sent.

Exports keep their own "newest" counter, so a preview never cancels an export and an export never cancels a preview;
the two interleave at the ticks. The dithered print is cached per settings and photo, so changing the scale only
re-encodes the PNG. The worker refuses any scale over 16.7 MP even if the page asked for it.

**Nothing stale is offered.** Any change to the print (an undo, a paste, a drop) closes the export popover or sheet,
so Save can't write a PNG that no longer matches the screen. When two opens overlap, the one started last wins, even
if an earlier, bigger photo finishes decoding later.

**Progress, two kinds.** Decoding a photo has no progress events, so "Opening photo…" is indeterminate; the status
line names the file until the size is known, then shows the size, method and palette (board M1). Developing shows a
determinate bar only when a job takes longer than 150 ms; quick re-renders while dragging show nothing. A contact sheet
counts frames from its first moment ("0 of 6 developed") while Export shows the percentage. While either is shown,
the previous print stays on screen dimmed to 55%, and Export is disabled with the same text. The dim is immediate, not
a fade, and an open waits one frame before decoding, so the dim is painted before a big photo's resize holds the main
thread.

## State

| State | Where | Undoable |
| --- | --- | --- |
| Print width, method, strength, palette, photo-palette algorithm and size, custom colours, exposure, fine-tune switches | `s` in `app.js` | yes: a JSON snapshot on every `change`, 50 deep |
| View (Preview or Contact sheet), sheet mode, zoom, Compare and divider, phone sheet and tab | `ui` | no |
| Photo (name, original and working sizes) | `photo` | no |
| The print on the easel, the six frames, the photo's palette | `result`, `frames`, `photoPal` | no |

Opening another photo keeps the settings. If the print width is wider than the new photo, it drops to the widest
preset that fits; that clamp is not an undo step, and Undo skips past older steps that the new photo would clamp to
the same settings, so every press makes a visible change. When only such steps are left, Undo is disabled (Redo
likewise). The custom palette is saved to `localStorage` (when storage is available); nothing else is persisted.

## Pixel-exact layout

A dithered image must never be resampled, or the pattern on screen is not the pattern in the file. Every dithered
canvas is drawn at `k` whole device pixels per dot, with `image-rendering: pixelated`:

- the CSS size is `dots × k / devicePixelRatio`;
- Fit uses `k = floor(available × dpr / dots)`, but never less than 1; when even 1 doesn't fit, the well scrolls;
- 100%, 200% and 400% use `k = round(zoom × dpr)`, so their labels show the real figure ("240%" at 125% scaling);
- a pinch gives a continuous zoom, and `k` snaps to it.

The right size is not enough: the canvas must also land on whole device pixels. Blink rounds a box to whole CSS px
before it paints it. On a real screen it lays the page out in device px, but under DevTools or automation device
emulation it lays out in CSS px and scales afterwards, so at 125% only every 4th CSS px is a device pixel. Every
dithered canvas (the print, each contact-sheet frame, each phone method crop) is therefore placed in two steps:

- **Size** (`sizeCanvas`): the layout box is a whole number of grid steps (the fewest whole CSS px that are also
  whole device px: 1 at 100%, 200% and 300%, 4 at 125%, 2 at 150%), and a `transform: scale()` from the top-left
  corner takes it the rest of the way to `dots × k / dpr`. A transform is never snapped; a 746.67 px box at 300%
  (k 7) would otherwise paint 2238 or 2241 device px. When `dots × k / dpr` is already whole there is no transform.
- **Position** (`onGrid`): the top-left corner is nudged (`position: relative`, at most half a step) onto a whole
  CSS px, so Blink's rounding leaves it where layout says (20.5 px at 300% would paint 1.5 device px away), and
  where layout is in CSS px (`cssPxLayout`: one device px, `1/dpr` CSS px, does not survive layout) onto a whole
  grid step. It runs after every layout and on every scroll of the well or the phone sheet, and at the end of the
  sheet's slide.

Both steps apply only where layout is in CSS px, i.e. under device emulation at a DPR other than 1. `devPxLayout`
tells a real screen (or DPR 1) by a box `1/(64·dpr)` CSS px wide, one device LayoutUnit, which keeps its width only
there (emulation at DPR 2 keeps `1/dpr` but not that). A real screen gets the exact `dots × k / dpr` box, no transform
and no nudge: it is already exact, a pan follows the scroll 1:1, and a frame or crop never paints past its box over
its caption.

The phone method crops keep board M2's rounded corners (4 px) and the selected tile's check badge over the crop's
corner: both are masks drawn over it, so every dot they leave uncovered is still k whole device pixels. Known limit: under
device emulation at 125% or 150%, a print zoomed past the well can still be resampled at some scroll offsets,
because Chrome then puts the well's scrolled content on its own layer half a device pixel off. Real screens were
checked exact at 125%, 150% and 300% (`--force-device-scale-factor`), scrolled or not.

The page re-lays out on well resize (a `ResizeObserver`) and when `devicePixelRatio` changes (a `resolution`
media query), which covers browser zoom and moving the window to another screen.

## Desktop and phone

One DOM serves both layouts; a 760 px media query switches them.

- **Desktop**: a 336 px panel of numbered sections beside the stage. With no photo the well drops its top and
  bottom padding, so the drop zone (624 px tall with an inline error) fits and centres at 1280×800, as on board D2.
  The export dialog opens non-modally as a popover under Export PNG (Escape or a click outside closes it). As on
  board D4, its right edge lines up with the button's and its top sits 9 px under the header, so its arrow's tip
  meets the header's edge. Its height is capped
  to the window and its content (`.exp-in`) scrolls instead of the dialog, which would clip the arrow; every child
  keeps its height (`flex: none`), since Save and Copy clip their overflow and would otherwise shrink to nothing.
- **Phone**: the same panel becomes a non-modal bottom sheet. Its sections become tab panels behind a `tablist`,
  and the print is fitted into the space above. The dock opening the sheets is `inert` while one is open. Export
  is a modal sheet (`showModal()`) whose content scrolls the same way. The Method tab shows a crop of each method
  instead of the contact sheet. In a very short window (landscape, 400% zoom) the stage scrolls, and the easel keeps
  at least 120 px for Compare, Fit and a strip of the print (64 px under a sheet, for the "Reduced view" note).
- **Touch on the phone print** (Q3): one finger pans; two pinch; a double-tap switches Fit and 100%. With Compare on,
  a tap (under 10 px and 300 ms) moves the divider to it, and a drag that starts within 24 px of the line or knob
  moves it. A tap acts only once the double-tap window (350 ms) has passed with no second tap, so a double-tap never
  moves the divider. With Compare off, press and hold shows the original. The phone Fit button steps Fit → 100% →
  200% → 400% → Fit (after a pinch, to the next figure up); its label is the real figure (`snapK`) and its name says
  the next step. On desktop the divider is a real `<input type="range">` laid over the print, so a click anywhere moves it.

## Input and errors

Photos come from the file picker, drag and drop, the `paste` event (no permission needed) or the Paste button
(`navigator.clipboard.read`, hidden where missing).

Decoding makes a working copy of at most 2048 px on the long side, and never a full-size canvas or bitmap:

- An `<img>`'s load event gives the size from the header, so the status line shows it at once; `img.decode()` then
  decodes off the main thread. For a photo of 2048 px or less, which is drawn as it is, that is the whole check.
- A bigger photo is reduced by `createImageBitmap(file, {resizeWidth, resizeHeight, resizeQuality: 'high'})`. Chrome
  decodes the file off the main thread (EXIF orientation applied) and runs only its final resize on it: about 150 ms
  for 48 MP and 0.7–0.9 s for 400 MP on the test machine. The page then draws the bitmap in a later task.
- If `createImageBitmap` refuses a file the `<img>` decoded (it refuses every SVG), the `<img>` is drawn at the working
  size instead, unless a raster file counts as too large (below). An SVG is never refused as too large: the `<img>`
  has already decoded it.

Transparent areas print as white. Errors name the file, the cause and the fix. When a decode fails, the cause is the
size if the file is over 40 MB, the decoder ran out of room (a `RangeError`), or its PNG IHDR or JPEG SOF header gives
more than 100,000,000 px (D16); otherwise the file is called damaged or unsupported. Before a photo is loaded, errors
sit in the drop zone; after that they are toasts that stay until dismissed.

File names are only ever shown as text. An export is named after the photo's file name without its extension (a
sample's id, "pasted" for a pasted image) plus "-dithered". On save (Q7) spaces and dots are trimmed from the ends and
a typed ".png" is dropped ("photo.png " gives photo.png); `\ / : * ? " < > |`, control characters (C0 and C1) and bidi
controls (`U+061C`, `U+200E`, `U+200F`, `U+202A`–`U+202E`, `U+2066`–`U+2069`) become "-", one per run (a hyphen already
there included); the ends are trimmed again ("photo .png" gives photo.png); at most 120 code points are kept (never half a surrogate pair); an empty name becomes "print";
then ".png" is added. The photo card's middle ellipsis also splits the name by code point.

## Accessibility

- Every choice is a native radio group in a `fieldset` with a `legend`; switches are checkboxes with
  `role="switch"`; the phone sheet tabs are a real `tablist`.
- The contact sheet is a `radiogroup` of `role="radio"` cells with a roving `tabindex` and 2-D arrow keys; Enter
  opens the frame and announces it.
- The print canvas is `role="img"`, named by method, palette and size. The Compare divider has
  `aria-valuetext` ("50% original, 50% dithered").
- The status line feeds a separate `role="status"` region, updated 750 ms after it settles, so screen readers
  don't hear every progress tick. Progress is a `role="progressbar"`; error toasts are `role="alert"`.
- With no photo, the panel sections after the first and the phone dock are `inert`. The panel then scrolls nothing
  but inert content (board D2 draws it scrolling), so until a photo opens the panel itself, the "Print settings"
  landmark, is a Tab stop (`tabindex="0"`): a scroll region the keyboard cannot reach fails WCAG 2.1.1. Its inset
  ring is drawn by `.app::after` over the panel's grid area, so the content scrolling under it never covers it.
- A print bigger than the well (`role="region"`, named "Easel") makes the well a Tab stop: `tabindex` 0 while the
  print overflows, −1 otherwise, so focus already there is kept. The arrow keys then scroll it natively, Compare on
  or off; they move the divider only while the divider has focus (Q4).
- Focus is a 3 px amber ring with a dark halo, visible on the panel and on top of any photo. The well's ring is drawn
  inset by `.well-wrap::after`, above the print: the wrap clips anything outside the well, and the print covers the
  well's own outline. A focused button is raised (`z-index: 1`) so a neighbour's glow never covers its ring, and the
  contact sheet's grease-pencil ring sits under the chosen cell's ring and frame. Touch targets are at
  least 44 px on the phone layout, and at any width under a coarse pointer (Q5: segments, slider rows, the stepper,
  Reset). `prefers-reduced-motion` and `forced-colors` each have a block of rules.
- Reflow and text spacing (WCAG 1.4.10, 1.4.12): only the photo's name is ever cut with an ellipsis. Tile names and
  the "Reduced view" note wrap; the slider label column, the header row and Colour match's label grow or wrap with
  wider spacing; the film strip's frames shrink in a narrow well rather than scroll sideways. The display face's
  glyph box is 1.23 em, so at the board's line height of 1 the wordmark and dialog titles carry the 0.12 em it hangs
  below the line as padding, with a matching negative margin that keeps the board's spacing.
- A state never takes a hover fill: the developing and "Saved" looks of Export and Save show at once (no
  transition) and keep their colours under the pointer.
- Focus is never dropped: while busy, Export uses `aria-disabled` instead of `disabled`; a control that hides or
  disables itself hands focus on. A button with a partner (the colour stepper at 2 or 32, Undo and Redo at the end of
  history, Add and Remove last) gives it to the partner; anything else to the next control in its group (Fine-tune or
  its section; a phone tab to its panel), else to the group's first control, else to Export PNG or Open photo. A `focusout`
  listener does the same when Chrome blurs the control first (a style read between a resize and the layout's
  `change` event already hides the phone tabs). Dismissing a toast returns focus to where it was. The export popover
  sits right after its button in the DOM, and tabbing out closes it.
- Slider values are read through `aria-valuetext` ("+12", "100%"); the visible numbers are not live regions.
- From 761 to 1100 px wide (a laptop at 150% scaling, a small window) the header drops its subtitle, then the Open
  button becomes an icon and the stage bar wraps, so no label is ever clipped.

## Offline

On `file://` everything is local: fonts sit in `src/fonts/` (inside the page's folder, which Firefox requires), and the
worker comes from a Blob URL. A hosted copy registers `sw.js`, which serves network first and falls back to its
cache, so updates show at once and the app still opens with no connection. "At once" needs two caches told to ask
again, since GitHub Pages sends `max-age=600`: the worker's own fetch uses `cache: 'no-cache'` (the HTTP cache
revalidates), and every response it hands the page carries `Cache-Control: no-cache`, so the page's memory cache
doesn't reuse a stylesheet or script on reload without coming back through the worker.

## Testing

[`TEST_PLAN.md`](TEST_PLAN.md) lists the 259 cases (ALG, WRK, UI, VIS, NFR), each with its steps, expected result
and the spec it checks.

- **Unit (`node:test`, no packages).** `tests/alg-*.test.mjs` and `tests/core.test.mjs` cover the core: colour
  transfer and OKLab, resize and exposure, every dithering method (tone in linear light, the Threshold cut points,
  serpentine, cancellation), k-means++ and median cut, the PNG encoder (bit depths, scaling, CRC) and the view math
  (`printSize`, `snapK`, `fitK`). `tests/worker.test.mjs` and `tests/wrk.test.mjs` run the real worker code in Node
  with a stand-in `self`: the message protocol, newest-wins cancellation, sheet progress and the export cache.
  `npm run test:coverage` gates `core.js` at 95% lines and 90% branches and `worker.js` at 90% lines.
- **Browser (Playwright, installed Chrome).** `tests/e2e/*.spec.mjs` drive the page at 1280×800 DPR 1 and, for
  tests tagged `@phone`, 375×812 DPR 3 with touch, through a page object (`tests/e2e/pages/darkroom.mjs`). Any
  console error fails a test. A spy on the worker's messages checks the protocol from the page's side. Cases that
  depend on how the screen lays out (pixel-exact crops and frames, panning) also run on a real device scale factor
  (`--force-device-scale-factor`), because CDP emulation lays out in CSS px and a real screen in device px. Focus
  rings next to scrollbars run with classic scrollbars shown. `@a11y` cases add axe-core, keyboard order, target
  sizes and reflow; `@perf` cases time the budgets one at a time; `@big` cases open the 48 MP photo.
- **Coverage of `app.js`.** `npm run test:e2e:coverage` collects V8 coverage from every browser test and fails
  under 80% of lines.
- **People.** The look-and-feel sign-off page (`tests/e2e/signoff.spec.mjs`, written to
  `test-results/signoff/index.html`), screen readers, real phones, Firefox and Safari, and the hosted copy are
  checked by hand; the plan's §7 lists each step.

## Decisions

| Decision | Why |
| --- | --- |
| Classic scripts, worker from source text | runs from `file://`, needs no build |
| Dither in linear light by default | a 50% dot pattern then has the brightness of the grey it replaces |
| Ordered methods match in the working space | their offsets live there; matching in OKLab moves the threshold and clumps dots |
| Resize by area average in linear light | averaging sRGB numbers darkens fine detail |
| Working copy capped at 2048 px | bounds memory and time; print widths are far smaller |
| Big photos reduced with `createImageBitmap(file)`, not `createImageBitmap(img)` (D2 revisited) | Chrome decodes a file off the main thread; from an `<img>` it decoded and resized the whole photo on it (about 300 ms for 48 MP) |
| Hand-written indexed PNG | 1-, 2- and 4-bit files are a fraction of a canvas PNG's size, and the size shown is the real `blob.size` |
| Exports over 16.7 MP refused | iOS Safari's canvas limit; the same cap everywhere keeps behaviour predictable |
| One DOM for both layouts | one set of controls, one state, no duplicated event wiring |
| The export dialog scrolls an inner box (`.exp-in`), not itself | a scrolling dialog clips its own arrow (a `::before` above its top edge); capping its height to the window is what keeps Save and Copy reachable in a short window (812×375) |
| Dithered canvases laid out at whole grid steps, scaled by a transform, and nudged onto the grid, under device emulation only | Blink rounds boxes to whole CSS px, and under device emulation scales them to the screen only afterwards, so a size like 746.67 px or a position like 20.5 px resamples the pattern; a transform is never rounded. A real screen lays out in device px and is exact with the plain box, which never paints over a caption and pans 1:1 |
