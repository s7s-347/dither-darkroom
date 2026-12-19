# Algorithms

Everything here lives in `src/js/core.js` unless noted. Timings were measured in Node 26 on the harbour sample
(the worker uses the same code), for a 640 × 480 print unless stated.

## 1. Colour

**sRGB and linear light.** Screen values are sRGB-encoded. Light adds up only in linear values, so mixing and
averaging happen there:

```
linear = v ≤ 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055)^2.4
sRGB   = v ≤ 0.0031308 ? 12.92·v : 1.055·v^(1/2.4) − 0.055
```

A 256-entry table (`LIN`) turns bytes into linear values. sRGB byte 188 is linear 0.5: half the light.

**OKLab** (Björn Ottosson, 2020) is a perceptual space. Equal distances there look roughly equally different,
which RGB distances don't. Linear RGB goes through a 3 × 3 matrix to LMS cone responses, a cube root, then a second
3 × 3 matrix to L (lightness), a (green–red) and b (blue–yellow). `oklabToLinear` inverts it.

## 2. Resizing the photo to the print

The photo's working copy (at most 2048 px on the long side) is resized to the print width with an **area average in
linear light**: each output pixel is the mean of the source pixels it covers, with fractional weights for partly
covered ones. It's done as two separable passes (horizontal, then vertical). The print's height follows the original
photo's aspect ratio (`printSize(w0, h0, width)`), not the working copy's, whose sides were rounded: a 600 × 4000 photo
is worked at 307 × 2048, and its 256-wide print is 256 × 1707 (256 · 4000 / 600), not 256 × 1708. The print is never
taller than 2048 rows, the working copy's limit: a 1 × 70000 strip is worked at 1 × 2048 and prints 1 × 2048, not
1 × 70000, which no canvas could show (Chrome's limit is 65,535 px a side).

- Averaging in sRGB would darken fine detail: black and white checks average to sRGB 128 (a 21% grey) instead of the
  correct 188 (50%). A test checks exactly this.
- Cost: O(source pixels + output pixels). 2048 × 1536 → 640 × 480 takes about 70 ms; the result is cached per width.

## 3. Exposure

A 256-entry table maps each sRGB byte `v` (as 0..1) to the working space:

```
v ← v + brightness/200                       brightness −100..100
v ← (v − ½)·f + ½,  f = 1 + c/25 (c ≥ 0) or 1 + c/100 (c < 0)      contrast −100..100
v ← clamp(v)^(2^(−midtones/50))              midtones −100..100: a power curve
```

The defaults are the identity. Midtones +50 gives `v^0.5`, which lifts the mid-tones and keeps black and white fixed.

## 4. Choosing a colour

Each pixel gets the nearest palette colour.

| Method | Space | Why |
| --- | --- | --- |
| Threshold, Floyd–Steinberg, Atkinson | OKLab (Perceptual, the default) or the working space (RGB) | perceptual matching picks the colour that looks nearest |
| Bayer, blue noise | always the working space | their threshold offsets live there; matching in OKLab moves the threshold and clumps the dots |

For 1-bit Threshold with the paper-and-ink palette (`#0e0d0c`, `#f4f1ea`), the cut is at sRGB 117 in OKLab and 177 in
linear RGB. The tests check both.

Values are clamped to 0..1 before matching, and the error is measured from the clamped value. This stops error
"running away" when a palette can't reach a colour (e.g. Pocket green has no white).

**Perceptual matching trades tone for perceived colour.** In error diffusion it picks, pixel by pixel, the colour that
looks nearest, but the error it passes on is measured in the working space, so a flat grey no longer comes out with
exactly its own share of light. With a black-and-white palette, Floyd–Steinberg's white share drifts by up to about
0.15 (worst near sRGB 160); with the 1-bit paper and ink, by up to about 0.07. RGB matching keeps the tone within
0.01. Perceptual stays the default because colour prints look closer to the photo; switch to RGB in Fine-tune when
exact tone matters more than colour.

## 5. Error diffusion

Scan the image; for each pixel, add the error carried to it, pick the nearest colour, and pass the difference
(value − chosen colour, per channel, in the working space) to unvisited neighbours:

```
Floyd–Steinberg (/16)        Atkinson (/8)
      ·  ★  7                      ·  ★  1  1
   3  5  1                      1  1  1
                                   1
```

- **Atkinson** passes on only 6/8 of the error. The lost quarter is why it looks crisp and contrasty: flat areas
  near black or white snap to them, and mid-tones lean toward the nearer end.
- **Strength** scales the passed-on error (0 gives Threshold).
- **Alternate row direction** (serpentine scanning) runs odd rows right to left with the kernel mirrored, which
  breaks up the diagonal "worms" of one-way scanning.
- **Memory**: only three rows of error are kept (a rolling buffer with 2 pixels of padding each side for Atkinson's
  reach), not a full float copy of the image.
- Cost: O(pixels × (palette size + taps)). About 50 ms for 1-bit, and about the same for Retro 16 in OKLab, where
  the cube roots dominate.

The page's tests check that, with RGB matching, a flat linear-50% grey gives half white dots and sRGB mode gives half
at byte 128, and that Atkinson comes out darker than Floyd–Steinberg just below mid-light.

## 6. Ordered dithering

Each pixel gets a fixed offset from a threshold map that tiles the image, then it is matched to the nearest colour.
No error is carried, so it is fast and stable (a pixel never changes because its neighbour did), and the patterns
are regular.

```
value' = value + t(x mod n, y mod n) · strength / (colours − 1),    t in (−½, ½)
```

The spread `1/(colours − 1)` is the gap between neighbouring levels for an evenly spaced palette, so one tile spans
exactly one step.

**Bayer matrices** are built by recursion, `M₂ₙ = [[4M, 4M+2], [4M+3, 4M+1]]`, starting from `[0]`. Each step
spreads consecutive ranks as far apart as possible. 4 × 4 gives 17 tone levels, 8 × 8 gives 65, at the same dot pitch.
The tests check the classic 4 × 4 layout and that a flat tone over one 8 × 8 tile has exactly the right number of white
dots. 2 × 2 (5 levels, very coarse) and 16 × 16 (no visible gain over 8 × 8 at these print widths) are left out.

**Blue noise** is a 64 × 64 rank texture made by **void-and-cluster** (Ulichney, 1993), in `tools/blue-noise.js`:

1. *Initial pattern.* Scatter 10% of the pixels at random. Each point casts a Gaussian "energy" (σ = 1.5) over the
   torus. Repeatedly move the point in the tightest cluster (highest energy) to the largest void (lowest), until
   they are the same pixel.
2. *Phase 1.* From that pattern, remove the tightest-cluster point one at a time, giving ranks from ones − 1 down to 0.
3. *Phases 2 and 3.* From the initial pattern again, fill the largest void one at a time, giving ranks up to N − 1.
   Ulichney's phase 3 looks for the tightest cluster of the remaining zeros. With one Gaussian over the whole torus,
   that is the same pixel as the largest void of the ones, so one loop does both.

Energy is updated incrementally: one O(N) splat per change. With N = 4096 the whole run is O(N²) and takes a fraction of
a second. The ranks are quantised to 256 levels and embedded as base64 (5,464 characters). The tests check that every
level occurs exactly 16 times, that the sparsest tenth has no touching points, and that the embedded string equals
what the generator produces.

Blue noise has no low-frequency structure, so it reads as even grain instead of Bayer's cross-hatch.

## 7. A palette from the photo

Both methods run in OKLab on a fixed sample of the working copy, inside the worker: every pixel up to 50,000, and
exactly 50,000 evenly spaced ones above that (sample s is pixel ⌊s · total / 50,000⌋, so a 316 × 316 photo gives
50,000 rather than every pixel or every second one). Results are cached per algorithm and size, then converted back to
sRGB bytes, deduplicated, and sorted dark to light by the OKLab L of those bytes (two centres can swap places in
lightness when they are rounded).

**k-means.** *Seeding (k-means++)*: the first centre is a random sample; each next one is drawn with probability
proportional to its squared distance to the nearest existing centre. That spreads the centres out and avoids most
bad local minima. The generator is seeded, so the same photo always gives the same palette. If every remaining sample
sits on a centre, seeding stops early, so a 3-colour image never gets 8 "colours". *Lloyd iterations*: assign each
sample to its nearest centre, move each centre to its samples' mean, and repeat until nothing moves (at most 24
rounds). Cost: O(samples × k × rounds), about 150 ms for 32 colours on a 2048 px photo.

**Median cut** (Heckbert, 1982). Start with one box holding every sample. Repeatedly take the box with the largest
range on any axis, sort it along that axis, and split it at the median, until there are k boxes or none can split.
The cut moves to the nearest place where the value changes, so equal values never end up in two boxes: a photo with
no more colours than k gets exactly its own colours, never a blend of two of them. Each colour is its box's mean.
It is faster than k-means (about 50 ms for 32) and deterministic, but it ignores how far apart colours actually are.

## 8. The indexed PNG

Canvas `toBlob` always writes 32-bit RGBA. A palette image can be far smaller, so the encoder writes one directly:

1. **Bit depth**: the smallest of 1, 2, 4 or 8 bits that holds the palette size.
2. **Scanlines**: each row is a filter byte (0, "None", which suits palette images) followed by the indices packed
   most significant bit first, with the last byte zero-padded. Scaling by ×s repeats each index s times, and each row
   is built once and then copied s − 1 times.
3. **Compression**: `CompressionStream('deflate')` produces the zlib stream that IDAT expects.
4. **Chunks**: signature, `IHDR` (size, depth, colour type 3), `PLTE` (the RGB triples), `IDAT`, `IEND`. Each chunk ends
   with a CRC-32 over its type and data, computed from a 256-entry table (polynomial `0xEDB88320`).

The 320 × 240 1-bit harbour print at ×4 (1280 × 960) is about 8 KB. Where `CompressionStream` is missing, it falls back
to `OffscreenCanvas.convertToBlob`. The tests inflate the IDAT and check the exact bytes, for 4-bit with ×2 scaling and
for 1-bit padding.

## 9. Pixel-exact zoom

A dither pattern must never be resampled. With `dpr` device pixels per CSS pixel:

```
k     = max(1, round(zoom × dpr))              100% / 200% / 400%, and pinch
k_fit = max(1, floor(min(availW·dpr / w, availH·dpr / h)))
CSS size = dots × k / dpr                      image-rendering: pixelated
```

So each dot is exactly k device pixels. The label shows the real percentage `k / dpr`: 200% at 125% Windows scaling is
k = 3, shown as "240%".

## 10. The sample photos

Four photos drawn by code, so there is always something to develop:

- **Harbour**: a dusk sky, a sun with glow, its reflection, hills and a striped lighthouse with a beam, plus noise.
- **Test chart**: grey, red, green and blue ramps with a concentric-ring target.
- **Gradient**: a two-axis colour gradient.
- **Fern**: Barnsley's fern, an iterated function system of four affine maps.

They are defined in a 320 × 240 coordinate space and sampled at any size (1024 × 768 when developed). The point
count of the fern scales with the area.
