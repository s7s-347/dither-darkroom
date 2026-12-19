# Dither Darkroom: design notes

These notes go with [mockups.html](mockups.html) (revision 2) and the PNGs in [screens/](screens/). They cover what the screens can't show: behaviour, the size model, and the build rules agreed in the two design review rounds.

## Identity

- **The room and the print.** The interface is a darkroom under a red safelight. The print sits on a neutral grey easel (`--well:#262626`, border `#363636`, 12% white outline on the canvas), so its colours are true.
- **Solid red** fills only the main action button: Export PNG, Save, Choose photo.
  - Switches show "on" with a red ring and a red knob on a quiet track.
  - Selection has two styles:
    - tiles: red border plus a check badge;
    - segmented controls: quiet fill plus a 3 px red underline.
  - Colour is never the only signal.
- **Keyboard focus** is a 3 px amber ring with a dark halo (`box-shadow: 0 0 0 2px ink, 0 0 0 7px ink`). It shows on the dark panel and on top of any photo. Inside segmented controls, the ring is inset (`outline-offset:-5px`) because the group clips overflow.
- **Type:**
  - Big Shoulders Stencil only for the wordmark and large titles.
  - IBM Plex Sans for every word.
  - IBM Plex Mono only for numbers (weight 400 or 500; no faux bold).
- **Fonts** ship under the app's own folder (see Offline).

Tokens (contrast as normal / protanopia):

| Token | Value | Use | Contrast |
|---|---|---|---|
| `--paper` | `#f2e3dc` | text | 15.6:1 |
| `--dim` | `#b99d95` | secondary text | 7.7:1 |
| `--red` | `#ff5a4a` | accent, primary fill | 6.3 / 4.7 on the panel; ink on red 6.5 / 4.8 |
| `--amber` | `#ffb547` | focus, timer, progress | 11:1 |
| `--line-2` | `#a8574c` | borders of inputs, buttons and segmented controls; slider tracks; the scrollbar thumb | 3.8 / 3.3 |
| `--tile` | `rgba(255,110,92,.26)` | tile borders at rest | tiles are identified by their text |

## One size model

**Print width** is the number of dots across: 128, 256, 320, 480 or 640, plus a number field in the build.
- Height follows the photo's aspect ratio.
- Readout: `4032 × 3024 photo → 320 × 240 print`.
- Widths wider than the photo are disabled, with the reason "Photo is 256 px wide."

**View** zooms in %: Fit, 100%, 200%, 400%.

**Snapping.** Every zoom, Fit and fixed crop is snapped to whole device pixels:
- `k = max(1, round(z × devicePixelRatio))` device pixels per dot.
- CSS size = `dots × k / dpr`.
- Fit uses `k = floor(avail × dpr / dots)`.
- The label shows the real %: "Fit (200%)", or "240%" at 125% Windows scaling.
- If even k = 1 does not fit, show 1:1 with panning and the note "Reduced view. Zoom to 100% to judge the pattern."

**Export scale** is the only place `×` appears: ×1, ×2, ×4, ×8, each showing its output size.
- Scales over 16.7 MP are disabled with the reason "Too big for this device". iOS Safari's canvas limit is 16,777,216 px.

**Pixel-exact.** Every dithered image (preview, contact-sheet crop, method crop) is drawn this way with `image-rendering: pixelated`. A dither pattern is never resampled. Photo thumbnails and sample frames are originals and can scale smoothly.

## Desktop

**Layout.** The panel column is 336 px, so a scrollbar never squeezes the controls. It scrolls with `overflow-y:auto` and a thin scrollbar (`scrollbar-width:thin; scrollbar-color: var(--line-2) transparent`). A bottom fade shows while more content is below, which matters with macOS overlay scrollbars.

**Panel sections:**

1. **Photo.** Thumbnail, file name (middle ellipsis that keeps the extension, full name in `title`), photo size, "worked at 2048×1536", and an icon button "Change photo".
2. **Print width** (above).
3. **Method.** Six tiles:
   - Threshold: flat, no grain
   - Bayer 4×4: cross-hatch, visible steps
   - Bayer 8×8: cross-hatch, smoother tones (same dot pitch as 4×4, but 65 tone levels against 17)
   - Blue noise: even grain
   - Floyd–Steinberg: fine detail, natural
   - Atkinson: crisp, high contrast

   **Strength** (0–100%) sits under the tiles and is hidden for Threshold.
4. **Palette.**
   - Tiles: 1-bit, Silver 4, Sepia 4, Pocket green, Retro 16, and Custom +.
   - **From this photo** opens a sub-row: "Median cut | k-means" and Colours (2–32), plus an "Edit" button that copies its colours into Custom.
   - **Custom palette editor:** opens inline under the palette grid on desktop, and as a sheet page on phones. It has:
     - a row of `<input type="color">` swatches (44 × 44) with add and remove;
     - a "Paste hex codes" field that accepts `#0e0d0c #f4f1ea` or `.hex` lines;
     - storage in `localStorage`.
5. **Exposure.** Brightness, Contrast, Midtones.
   - "Reset" appears on the label row only when a value is not at its default.
   - Double-clicking a slider resets that slider.
6. **Fine-tune.** A `<details>`, closed by default:
   - **Dither in linear light** (on).
   - **Colour match: RGB | Perceptual** (Perceptual). It applies to Threshold and the diffusion methods with any palette, 1-bit included: for 1-bit Threshold the black/white cut is sRGB grey 117 in OKLab against 177 in linear RGB. It is greyed out, with its reason, for ordered methods, which always match in the working space.
   - **Alternate row direction** (on). Diffusion methods only; greyed out otherwise.

**Stage bar:**
- Compare switch.
- Undo / Redo.
- View: Fit, 100%, 200%, 400%.
- On the contact sheet: "Whole frame | Detail 200%".

**Contact sheet:**
- **Detail** shows the same 128 × 96-dot crop from each method, at 200% (snapped). The crop includes the sky gradient, so all six frames differ.
- **Whole frame** shows each frame at the largest whole k ≥ 1 that fits in 3 columns. Below that it drops to 2 columns, then 1, then scrolls. At 640 dots it is 1 column. Below 1:1 the same "Reduced view" note as Fit appears.
- The chosen frame is circled in grease pencil, and its caption reads "· chosen".

**Export popover** (380 px, under Export PNG):
- Focus moves into it when it opens. Escape closes it and returns focus to Export PNG. Enter in the file-name field saves.

## Algorithms (the board runs these in miniature)

**Working space.** Dithering runs in linear light. sRGB is decoded to linear, the error is diffused in linear, and the output is the chosen palette colour in sRGB.

**Colour choice:**
- Error diffusion and Threshold pick the nearest colour in OKLab (Perceptual) or in RGB.
- Ordered methods pick in the working space, which is where their threshold offsets live. Choosing perceptually there moves the threshold and clumps the dots.

**Error diffusion:**

| Method | Kernel | Notes |
|---|---|---|
| Floyd–Steinberg | 7/16, 3/16, 5/16, 1/16 | |
| Atkinson | six taps of 1/8 | 2/8 of the error is dropped on purpose, which gives the contrast |

Strength scales the diffused error. Alternate row direction is serpentine scanning.

**Ordered dithering:**
- **Bayer:** 4×4 and 8×8, built by recursion.
- **Blue noise:** a 64 × 64 void-and-cluster rank texture (initial pattern, phase 1, phase 2, phase 3).
  - Precomputed and embedded as base64 Uint8 ranks, about 5.5 KB, with no build step.
  - The board uses a simplified largest-void ranking with jittered tie-breaking.
- **Strength** scales the threshold spread `1/(colours − 1)`.
- Bayer 2×2 and 16×16 are deliberately left out (noted in ALGORITHMS.md).

**Palette from the photo:**
- **k-means:** k-means++ seeding, then Lloyd iterations in OKLab.
- **Median cut:** splits the box with the largest OKLab range.
- Both run on a fixed sample of about 50,000 pixels, inside the worker. Colours are sorted dark to light.

**Exposure** is applied before dithering. Midtones is a power curve applied to each channel's sRGB value (ALGORITHMS.md §3), so strong settings also shift saturation a little (decision D11).

## Pipeline, progress and errors

**Decode** with `createImageBitmap(file, {resizeWidth, resizeQuality:'high'})` to a working size of at most 2048 on the long side. Never create a full-size canvas. Any size the browser can decode is accepted.

**Worker:**
- A Web Worker created from a Blob URL, using classic scripts.
- The newest request wins and cancels older ones.
- The previous print stays on screen, dimmed to 55%, while a progress bar shows: while a photo opens, or while a develop runs past 150 ms. Quick renders are not dimmed, so dragging a slider doesn't flicker (decision Q9).

**Progress has two kinds:**
- **Opening photo (indeterminate).** Decoding a big photo has no progress events. Shows a moving amber segment on the easel, "Opening photo…" in the status line, and the Export button disabled with the same text.
- **Developing (determinate).** Only for jobs over 150 ms: k-means, the contact sheet ("3 of 6 developed") and big prints with many colours. Shows a 4 px amber bar, "Developing… 62%", and Export disabled with the same text.

**Live preview** while a slider is dragged is throttled to about 10 renders per second. Under `prefers-reduced-motion`:
- it renders only on `change`, because a re-dithered 1-bit frame flickers;
- sheets and popovers appear without sliding;
- the lamp does not pulse;
- the indeterminate bar is static.

**Errors:**
- Before a photo is loaded, errors show inline in the drop zone. The message names the file, the cause and what to do, e.g. "Couldn't read “IMG_2041.HEIC”. This browser can't open HEIC photos. Try a JPG, PNG, GIF, WebP, AVIF or BMP."
- After that, errors are toasts that stay until dismissed, e.g. "Couldn't open IMG_7731.jpg. It's too large for this browser to decode. Try a smaller copy or a screenshot of it."
- Settings are kept when a new photo is opened.

## Export

**Where it opens.** A desktop popover, or a phone modal sheet (`<dialog>.showModal()`).

**Contents:**
- the scale, with each option's output;
- the colour count and PNG type;
- the file name, with a fixed `.png` suffix;
- Save PNG and Copy image;
- "Nothing is uploaded."

**File format.** For palettes of 256 colours or fewer, write an indexed PNG at the smallest bit depth that fits (1, 2, 4 or 8). It has PLTE and IDAT chunks, is deflated through `CompressionStream`, and uses CRC32. For example, the 1280 × 960 1-bit print is about 8 KB. The size shown is the real `blob.size`. Fall back to `canvas.toBlob`.

**Phone save.** "Save or share PNG" uses `navigator.share({files})` where `canShare` allows it, and falls back to a download. After a share the button says "Done", not "Saved", because the file may have gone to another app.

**Feedback.** After a save the button reads "Saved ✓" for 2 s, and a toast shows the file name, size and bytes. "Copy image" becomes "Copied ✓", and the button is hidden where `ClipboardItem` is unsupported.

## Input

**Open photo** uses a file input. On phones it also offers the camera.

**Drag and drop.** When a photo is already loaded, dropping shows a "Drop to replace" overlay.

**Paste:**
- Ctrl+V uses the `paste` event, which needs no permission.
- The Paste button uses `navigator.clipboard.read()`, which can show a permission prompt or the iOS paste callout. It is hidden where that API is missing.

**Samples.** Four procedural samples (Harbour, Test chart, Gradient, Fern) are drawn by code and shown in colour on a film strip.

**Shortcuts:** Ctrl+O and Ctrl+V. Ctrl+Z undoes; Ctrl+Shift+Z and Ctrl+Y redo. These do not act while focus is in a text field.

**Undo history.** A snapshot of the settings (about 100 bytes) is pushed on `change`, capped at 50. Undo and Redo sit in the desktop stage bar, and Undo sits in the phone sheet header.

## Accessibility (WCAG 2.2 AA)

**Compare divider:**
- A real `<input type="range">` over the easel, labelled "Before/after divider", with `aria-valuetext` "50% original, 50% dithered".
- Arrows move it 1%, PageUp/PageDown 10%, and Home/End go to the ends.
- On desktop, a click anywhere on the easel moves it. The hit area is the full height.
- The easel canvas is `role="img"`, with a label naming the method, palette and size. Compare is a `role="switch"` on desktop and `aria-pressed` on phone; both drive the same state.

**Choice groups:**
- Every segmented control and tile group is a native radio group in a `fieldset` with a `legend`: method, palette, Print width, View, Scale, Colour match, Median cut / k-means, Whole frame / Detail, and the header Preview / Contact sheet.
- The phone sheet tabs are a `tablist`.
- The stepper's − and + are `<button>`s named "Fewer colours" and "More colours".

**Contact sheet:**
- `role="radiogroup"` with a roving tabindex and arrow keys in 2D.
- Each cell's name is "Method, N ms", and its canvas is `aria-hidden`.
- Enter opens the frame in Preview and announces "Floyd–Steinberg chosen, showing preview".
- There are no global single-key shortcuts.

**Status and errors:**
- "Developed in …" is `role="status"`, debounced by 750 ms.
- Progress is a `role="progressbar"`.
- Error toasts are `role="alert"`, with a real Dismiss `<button>` (44 px) and no auto-dismiss.

**Inert areas:**
- With no photo, every panel section except the first is `inert`. The first carries the instruction.
- On the phone empty screen, the dock is `inert`.
- While a phone sheet is open, the dock is `inert`. Done or Escape closes the sheet and returns focus to the dock button.

**Targets** are at least 44 px on touch layouts, including sheet tabs, steppers, segments, slider rows, Done and Dismiss.

**Reflow.** Easels use `width:100%; aspect-ratio`, with whole-number snapping, so nothing overflows at 320 px.

**Windows high contrast** has a `forced-colors` block, as in R2.

## Phone

**Dock:** Width, Method, Palette, Exposure.
- It opens sheets and has no resting active state.
- The words match the desktop: "Width" for Print width and "Compare" on both layouts.

**Sheets:**
- They are non-modal, so the print stays visible, and the print is fitted into the space above the sheet.
- Fine-tune sits at the bottom of the Exposure sheet.
- The Method sheet shows 50 × 37-dot crops of the user's photo at 200% (the phone's contact sheet), the selected method's description, and Strength.

**Gestures** (no conflicts):
- **Compare on:**
  - A drag that starts on the divider line or knob moves the divider.
  - A drag elsewhere pans when zoomed past Fit.
  - Pinch zooms.
  - Double-tap toggles Fit / 100%.
  - There is no press-and-hold. A tap anywhere on the easel moves the divider there, on phones too. It moves once the double-tap window has passed, so a double-tap never moves it (decision Q3).
- **Compare off:**
  - Press and hold shows the original.
  - One-finger drag pans.
  - Pinch zooms.
  - Double-tap toggles Fit / 100%.
- The Compare and Fit buttons are the visible alternatives. The Fit button shows the current zoom, and each tap steps Fit → 100% → 200% → 400% → Fit; after a pinch it steps to the next of those above the current zoom (decision Q3).

## Offline

**No build step.** The app uses classic scripts only, so it runs from a double-clicked `index.html` on `file://`. The worker is created from a Blob URL. Fonts sit in the app's own folder, because Firefox blocks `file://` loads from parent folders.

**Hosted copy (GitHub Pages).** Add a service worker, so the app also works offline when hosted.
