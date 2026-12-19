/* Dither Darkroom core: colour science, dithering, palettes, PNG encoding and the sample photos.
 *
 * A classic script on purpose: the app runs from a double-clicked index.html (file://) with no
 * build step. The worker is built from ddCore's source text (see app.js), so nothing inside
 * ddCore may refer to anything outside it. Node tests load it through module.exports.
 */
function ddCore() {
  'use strict';

  /* ---------------- colour ---------------- */

  const srgbToLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const linearToSrgb = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const toByte = (v) => Math.round(255 * clamp01(v));
  /** sRGB byte → linear light. */
  const LIN = Float32Array.from({ length: 256 }, (_, i) => srgbToLinear(i / 255));

  /** Linear RGB (0..1) → OKLab (Björn Ottosson, 2020), written into out at offset o. */
  function oklab(r, g, b, out = new Float32Array(3), o = 0) {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    out[o] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    out[o + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    out[o + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return out;
  }
  /** OKLab → linear RGB (may fall outside 0..1). */
  function oklabToLinear(L, a, b) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  }
  const hexToRgb = (h) => { const v = parseInt(h.replace('#', ''), 16); return [v >> 16, (v >> 8) & 255, v & 255]; };
  const rgbToHex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
  /** Every 6-digit hex colour in a text ("#0e0d0c #f4f1ea", or the lines of a .hex file), as lowercase #rrggbb. */
  const parseHexList = (text) =>
    [...String(text).matchAll(/(?<![0-9a-f])#?([0-9a-f]{6})(?![0-9a-f])/gi)].map((m) => '#' + m[1].toLowerCase());

  /* ---------------- palettes and methods ---------------- */

  const PALETTES = [
    { id: 'bit1', name: '1-bit', colors: ['#0e0d0c', '#f4f1ea'] },
    { id: 'silver4', name: 'Silver 4', colors: ['#141414', '#5e5d5b', '#a9a7a2', '#f4f1ea'] },
    { id: 'sepia4', name: 'Sepia 4', colors: ['#2b1d14', '#6b4a2e', '#b98c5e', '#f1dcb8'] },
    { id: 'pocket', name: 'Pocket green', colors: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'] },
    { id: 'retro16', name: 'Retro 16', colors: ['#1a1c2c', '#5d275d', '#b13e53', '#ef7d57', '#ffcd75', '#a7f070', '#38b764', '#257179', '#29366f', '#3b5dc9', '#41a6f6', '#73eff7', '#f4f4f4', '#94b0c2', '#566c86', '#333c57'] },
  ];

  // kernel: [dx, dy, weight] triples; weights are over div. Atkinson spreads 6/8 of the error:
  // the other 2/8 is dropped on purpose, which is where its contrast comes from.
  const METHODS = [
    { id: 'threshold', name: 'Threshold', desc: 'flat, no grain' },
    { id: 'bayer4', name: 'Bayer 4×4', desc: 'cross-hatch, visible steps', size: 4 },
    { id: 'bayer8', name: 'Bayer 8×8', desc: 'cross-hatch, smoother tones', size: 8 },
    { id: 'blue', name: 'Blue noise', desc: 'even grain', size: 64 },
    { id: 'fs', name: 'Floyd–Steinberg', desc: 'fine detail, natural', kernel: [1, 0, 7, -1, 1, 3, 0, 1, 5, 1, 1, 1], div: 16 },
    { id: 'atkinson', name: 'Atkinson', desc: 'crisp, high contrast', kernel: [1, 0, 1, 2, 0, 1, -1, 1, 1, 0, 1, 1, 1, 1, 1, 0, 2, 1], div: 8 },
  ];
  const methodById = (id) => METHODS.find((m) => m.id === id) ?? METHODS[0];
  const isOrdered = (id) => !!methodById(id).size;
  const isDiffusion = (id) => !!methodById(id).kernel;

  /** Bayer index matrix by recursion, as thresholds in (-0.5, 0.5). */
  function bayer(n) {
    let m = [0], s = 1;
    while (s < n) {
      const next = new Array(4 * s * s);
      for (let y = 0; y < 2 * s; y++) for (let x = 0; x < 2 * s; x++) {
        next[y * 2 * s + x] = 4 * m[(y % s) * s + (x % s)] + [0, 2, 3, 1][(y < s ? 0 : 2) + (x < s ? 0 : 1)];
      }
      m = next; s *= 2;
    }
    return Float32Array.from(m, (v) => (v + 0.5) / (n * n) - 0.5);
  }

  // 64 × 64 void-and-cluster ranks quantised to 256 levels; regenerate with tools/blue-noise.js.
  const BLUE_NOISE_B64 = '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';
  const blueNoise = () => Float32Array.from(atob(BLUE_NOISE_B64), (ch) => (ch.charCodeAt(0) + 0.5) / 256 - 0.5);

  const maps = {};
  const thresholdMap = (id) => (maps[id] ??= id === 'bayer4' ? bayer(4) : id === 'bayer8' ? bayer(8) : id === 'blue' ? blueNoise() : null);

  /* ---------------- resampling and exposure ---------------- */

  /** For each output index: the first source index and the normalised coverage of each source cell. */
  function spans(sn, dn) {
    const k = sn / dn, out = [];
    for (let d = 0; d < dn; d++) {
      const a = d * k, b = a + k, first = Math.floor(a), w = [];
      for (let s = first; s < Math.min(sn, Math.ceil(b)); s++) w.push(Math.min(b, s + 1) - Math.max(a, s));
      const sum = w.reduce((p, q) => p + q, 0);
      out.push({ first, w: w.map((v) => v / sum) });
    }
    return out;
  }

  /**
   * Area-average resize in linear light: a box filter with exact fractional coverage, so a
   * downscaled photo keeps its brightness (averaging sRGB values would darken fine detail).
   * @returns {Uint8ClampedArray} RGBA, dw × dh
   */
  function resize(src, sw, sh, dw, dh) {
    if (sw === dw && sh === dh) return new Uint8ClampedArray(src);
    const xs = spans(sw, dw), ys = spans(sh, dh), tmp = new Float32Array(dw * sh * 3);
    for (let y = 0; y < sh; y++) for (let x = 0; x < dw; x++) {
      const { first, w } = xs[x];
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < w.length; i++) {
        const p = (y * sw + first + i) * 4;
        r += LIN[src[p]] * w[i]; g += LIN[src[p + 1]] * w[i]; b += LIN[src[p + 2]] * w[i];
      }
      const o = (y * dw + x) * 3;
      tmp[o] = r; tmp[o + 1] = g; tmp[o + 2] = b;
    }
    const out = new Uint8ClampedArray(dw * dh * 4);
    for (let y = 0; y < dh; y++) {
      const { first, w } = ys[y];
      for (let x = 0; x < dw; x++) {
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < w.length; i++) {
          const q = ((first + i) * dw + x) * 3;
          r += tmp[q] * w[i]; g += tmp[q + 1] * w[i]; b += tmp[q + 2] * w[i];
        }
        const o = (y * dw + x) * 4;
        out[o] = toByte(linearToSrgb(r)); out[o + 1] = toByte(linearToSrgb(g)); out[o + 2] = toByte(linearToSrgb(b)); out[o + 3] = 255;
      }
    }
    return out;
  }

  /**
   * Exposure as a lookup from sRGB byte to the working space (linear light, or sRGB 0..1).
   * Brightness shifts, contrast scales around mid-grey, Midtones is a power curve; all on sRGB values.
   * @param {{brightness?: number, contrast?: number, midtones?: number}} e each -100..100
   */
  function exposureLut({ brightness = 0, contrast = 0, midtones = 0 }, linear = true) {
    const f = contrast >= 0 ? 1 + contrast / 25 : 1 + contrast / 100, g = 2 ** (-midtones / 50), lut = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      let v = (i / 255 + brightness / 200 - 0.5) * f + 0.5;
      v = v <= 0 ? 0 : v >= 1 ? 1 : v ** g;
      lut[i] = linear ? srgbToLinear(v) : v;
    }
    return lut;
  }

  /* ---------------- dithering ---------------- */

  /**
   * Dither an RGBA image to palette indices.
   * Values live in the working space (linear light by default). Diffusion and Threshold pick the
   * nearest colour in OKLab (perceptual) or the working space; ordered methods always pick in the
   * working space, where their threshold offsets live.
   * @param {Uint8ClampedArray} rgba source pixels, sRGB
   * @param {number[][]} palette [[r, g, b], …] sRGB bytes
   * @param {{method: string, strength?: number, linear?: boolean, perceptual?: boolean, serpentine?: boolean,
   *          brightness?: number, contrast?: number, midtones?: number}} o
   * @param {(fraction: number) => (void | Promise<void>)} [tick] called after every row; may throw to cancel
   * @returns {Promise<Uint8Array>} palette index per pixel
   */
  async function dither(rgba, w, h, palette, o, tick) {
    const m = methodById(o.method), n = palette.length, linear = o.linear !== false, strength = (o.strength ?? 100) / 100;
    const lut = exposureLut(o, linear), pw = new Float32Array(n * 3), pl = new Float32Array(n * 3);
    palette.forEach(([r, g, b], j) => {
      pw[j * 3] = linear ? LIN[r] : r / 255; pw[j * 3 + 1] = linear ? LIN[g] : g / 255; pw[j * 3 + 2] = linear ? LIN[b] : b / 255;
      oklab(LIN[r], LIN[g], LIN[b], pl, j * 3);
    });
    const map = thresholdMap(m.id), size = m.size ?? 1, spread = map ? strength / Math.max(1, n - 1) : 0;
    const perceptual = o.perceptual !== false && !map, k = m.kernel, taps = k ? k.length / 3 : 0;
    const kw = k ? Float32Array.from({ length: taps }, (_, t) => (k[t * 3 + 2] / m.div) * strength) : null;
    const PAD = 2, rows = [0, 1, 2].map(() => new Float32Array((w + 2 * PAD) * 3)); // rolling error rows
    const out = new Uint8Array(w * h), lab = new Float32Array(3);
    for (let y = 0; y < h; y++) {
      const rev = !!k && o.serpentine !== false && (y & 1) === 1, e0 = rows[0];
      for (let i = 0; i < w; i++) {
        const x = rev ? w - 1 - i : i, p = (y * w + x) * 4, q = (x + PAD) * 3;
        let r = lut[rgba[p]] + e0[q], g = lut[rgba[p + 1]] + e0[q + 1], b = lut[rgba[p + 2]] + e0[q + 2];
        if (map) { const t = map[(y % size) * size + (x % size)] * spread; r += t; g += t; b += t; }
        r = r < 0 ? 0 : r > 1 ? 1 : r; g = g < 0 ? 0 : g > 1 ? 1 : g; b = b < 0 ? 0 : b > 1 ? 1 : b;
        let c = 0, best = Infinity;
        if (perceptual) {
          if (linear) oklab(r, g, b, lab); else oklab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b), lab);
          for (let j = 0, jj = 0; j < n; j++, jj += 3) {
            const dl = lab[0] - pl[jj], da = lab[1] - pl[jj + 1], db = lab[2] - pl[jj + 2], d = dl * dl + da * da + db * db;
            if (d < best) { best = d; c = j; }
          }
        } else {
          for (let j = 0, jj = 0; j < n; j++, jj += 3) {
            const dr = r - pw[jj], dg = g - pw[jj + 1], db = b - pw[jj + 2], d = dr * dr + dg * dg + db * db;
            if (d < best) { best = d; c = j; }
          }
        }
        out[y * w + x] = c;
        if (k) {
          const er = r - pw[c * 3], eg = g - pw[c * 3 + 1], eb = b - pw[c * 3 + 2];
          for (let t = 0; t < taps; t++) {
            const row = rows[k[t * 3 + 1]], qq = (x + (rev ? -k[t * 3] : k[t * 3]) + PAD) * 3, wt = kw[t];
            row[qq] += er * wt; row[qq + 1] += eg * wt; row[qq + 2] += eb * wt;
          }
        }
      }
      if (k) { const done = rows.shift(); done.fill(0); rows.push(done); }
      if (tick) await tick((y + 1) / h);
    }
    return out;
  }

  /** Palette indices → RGBA pixels. */
  function toRgba(idx, palette) {
    const out = new Uint8ClampedArray(idx.length * 4);
    for (let i = 0; i < idx.length; i++) {
      const c = palette[idx[i]];
      out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2]; out[i * 4 + 3] = 255;
    }
    return out;
  }

  /* ---------------- palette from the photo ---------------- */

  /** An evenly spaced sample of min(w·h, max) pixels (sample s is pixel floor(s · total / n)), as OKLab triples. */
  function samplePixels(rgba, w, h, max = 50000) {
    const total = w * h, n = Math.min(total, max), out = new Float32Array(n * 3);
    for (let s = 0; s < n; s++) {
      const i = Math.floor((s * total) / n);
      oklab(LIN[rgba[i * 4]], LIN[rgba[i * 4 + 1]], LIN[rgba[i * 4 + 2]], out, s * 3);
    }
    return out;
  }

  /** OKLab centres → sRGB bytes, duplicates removed, sorted dark to light by the OKLab L of those bytes. */
  function toPalette(centres) {
    const out = new Map(), L = ([r, g, b]) => oklab(srgbToLinear(r / 255), srgbToLinear(g / 255), srgbToLinear(b / 255), [])[0];
    for (const [l, a, b] of centres) {
      const rgb = oklabToLinear(l, a, b).map((v) => toByte(linearToSrgb(clamp01(v))));
      out.set(rgb.join(), rgb);
    }
    return [...out.values()].map((c) => [L(c), c]).sort((p, q) => p[0] - q[0]).map(([, c]) => c);
  }

  /**
   * k-means in OKLab: k-means++ seeding (seeded, so the same photo gives the same palette), then Lloyd.
   * @param {Float32Array} samples OKLab triples
   * @returns {Promise<number[][]>} up to k colours, sRGB bytes, dark to light
   */
  async function kmeans(samples, k, tick) {
    const n = samples.length / 3, c = [], d = new Float64Array(n).fill(Infinity);
    let seed = 3;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const add = (i) => {
      const L = samples[i * 3], A = samples[i * 3 + 1], B = samples[i * 3 + 2];
      c.push([L, A, B]);
      for (let p = 0, q = 0; p < n; p++, q += 3) {
        const dl = samples[q] - L, da = samples[q + 1] - A, db = samples[q + 2] - B, dd = dl * dl + da * da + db * db;
        if (dd < d[p]) d[p] = dd;
      }
    };
    add(Math.floor(rnd() * n));
    while (c.length < k) { // the next centre is drawn with probability ∝ squared distance to the nearest one
      let total = 0;
      for (let p = 0; p < n; p++) total += d[p];
      if (!(total > 1e-12)) break; // fewer distinct colours than k
      let t = rnd() * total, i = 0;
      while (i < n - 1 && (t -= d[i]) > 0) i++;
      add(i);
    }
    const m = c.length, sum = new Float64Array(m * 4), ITER = 24;
    for (let it = 0; it < ITER; it++) {
      sum.fill(0);
      for (let p = 0, q = 0; p < n; p++, q += 3) {
        let best = Infinity, j = 0;
        for (let x = 0; x < m; x++) {
          const dl = samples[q] - c[x][0], da = samples[q + 1] - c[x][1], db = samples[q + 2] - c[x][2], dd = dl * dl + da * da + db * db;
          if (dd < best) { best = dd; j = x; }
        }
        sum[j * 4] += samples[q]; sum[j * 4 + 1] += samples[q + 1]; sum[j * 4 + 2] += samples[q + 2]; sum[j * 4 + 3]++;
      }
      let moved = 0;
      for (let x = 0; x < m; x++) {
        const cnt = sum[x * 4 + 3];
        if (!cnt) continue;
        const next = [sum[x * 4] / cnt, sum[x * 4 + 1] / cnt, sum[x * 4 + 2] / cnt];
        moved = Math.max(moved, (next[0] - c[x][0]) ** 2 + (next[1] - c[x][1]) ** 2 + (next[2] - c[x][2]) ** 2);
        c[x] = next;
      }
      if (tick) await tick((it + 1) / ITER);
      if (moved < 1e-10) break;
    }
    return toPalette(c);
  }

  /** Median cut in OKLab: split the box with the largest range, at the value boundary nearest the median of its widest axis. */
  function medianCut(samples, k) {
    const n = samples.length / 3, idx = new Uint32Array(n).map((_, i) => i);
    const box = (start, end) => {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = start; i < end; i++) for (let a = 0; a < 3; a++) {
        const v = samples[idx[i] * 3 + a];
        if (v < lo[a]) lo[a] = v;
        if (v > hi[a]) hi[a] = v;
      }
      let axis = 0;
      for (let a = 1; a < 3; a++) if (hi[a] - lo[a] > hi[axis] - lo[axis]) axis = a;
      return { start, end, axis, range: hi[axis] - lo[axis] };
    };
    const boxes = [box(0, n)];
    while (boxes.length < k) {
      let pick = -1;
      boxes.forEach((b, i) => { if (b.end - b.start > 1 && b.range > 0 && (pick < 0 || b.range > boxes[pick].range)) pick = i; });
      if (pick < 0) break;
      const b = boxes[pick], ax = b.axis, mid = (b.start + b.end) >> 1, at = (i) => samples[idx[i] * 3 + ax];
      idx.subarray(b.start, b.end).sort((p, q) => samples[p * 3 + ax] - samples[q * 3 + ax]);
      // Cut where the value changes, never inside a run of equal values, so one colour never lands in two boxes.
      // A boundary exists: the box's range on this axis is above 0.
      let cut = mid;
      for (let d = 0; ; d++) {
        if (mid - d > b.start && at(mid - d - 1) !== at(mid - d)) { cut = mid - d; break; }
        if (mid + d < b.end && at(mid + d - 1) !== at(mid + d)) { cut = mid + d; break; }
      }
      boxes.splice(pick, 1, box(b.start, cut), box(cut, b.end));
    }
    return toPalette(boxes.map(({ start, end }) => {
      const mean = [0, 0, 0];
      for (let i = start; i < end; i++) for (let a = 0; a < 3; a++) mean[a] += samples[idx[i] * 3 + a];
      return mean.map((v) => v / (end - start));
    }));
  }

  /* ---------------- PNG ---------------- */

  const PNG_SIG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  function crc32(bytes) {
    let c = -1;
    for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  }
  function chunk(type, data) {
    const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  }
  /** Smallest PNG bit depth that holds n palette indices. */
  const bitDepth = (n) => (n <= 2 ? 1 : n <= 4 ? 2 : n <= 16 ? 4 : 8);

  /** Scanlines for an indexed PNG: filter byte 0, then indices packed MSB first; each dot becomes scale × scale. */
  function packRows(idx, w, h, scale, depth) {
    const W = w * scale, per = 8 / depth, stride = Math.ceil(W / per) + 1, raw = new Uint8Array(stride * h * scale);
    for (let y = 0; y < h; y++) {
      const o = y * scale * stride;
      for (let X = 0; X < W; X++) raw[o + 1 + ((X / per) | 0)] |= idx[y * w + ((X / scale) | 0)] << (8 - depth * (1 + (X % per)));
      for (let r = 1; r < scale; r++) raw.copyWithin(o + r * stride, o, o + stride);
    }
    return raw;
  }
  async function deflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  /**
   * Indexed PNG (colour type 3) at the smallest bit depth, scaled by whole numbers with hard edges.
   * Falls back to OffscreenCanvas where CompressionStream is missing.
   * @returns {Promise<Blob>}
   */
  async function encodePng(idx, w, h, palette, scale = 1) {
    if (typeof CompressionStream === 'undefined') {
      const small = new OffscreenCanvas(w, h), big = new OffscreenCanvas(w * scale, h * scale), ctx = big.getContext('2d');
      small.getContext('2d').putImageData(new ImageData(toRgba(idx, palette), w, h), 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, 0, 0, w * scale, h * scale);
      return big.convertToBlob({ type: 'image/png' });
    }
    const depth = bitDepth(palette.length), ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
    dv.setUint32(0, w * scale); dv.setUint32(4, h * scale); ihdr[8] = depth; ihdr[9] = 3;
    const idat = await deflate(packRows(idx, w, h, scale, depth));
    return new Blob([PNG_SIG, chunk('IHDR', ihdr), chunk('PLTE', Uint8Array.from(palette.flat())), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))], { type: 'image/png' });
  }

  /* ---------------- samples: four photos drawn by code ---------------- */

  const SAMPLES = [{ id: 'harbour', name: 'Harbour' }, { id: 'chart', name: 'Test chart' }, { id: 'gradient', name: 'Gradient' }, { id: 'fern', name: 'Fern' }];

  /** A harbour at dusk with a lighthouse, in a 320 × 240 coordinate space. */
  function harbour(x, y) {
    const w = 320, h = 240, horizon = h * 0.58, t = y / horizon;
    let r, g, b;
    if (y < horizon) {
      r = 40 + 215 * t ** 1.6; g = 30 + 120 * t ** 2.2; b = 90 + 40 * (1 - t);
      const d = Math.hypot(x - w * 0.27, y - horizon * 0.8);
      if (d < 20) { r = 255; g = 226; b = 160; } else { const gl = Math.max(0, 1 - d / 105); r += 60 * gl; g += 50 * gl; b += 20 * gl; }
    } else {
      const u = (y - horizon) / (h - horizon);
      r = 30 + 90 * (1 - u); g = 34 + 50 * (1 - u); b = 70 + 50 * (1 - u);
      const band = Math.sin(y * 1.15) * 0.5 + 0.5, near = Math.max(0, 1 - Math.abs(x - w * 0.27) / (33 + 60 * u));
      r += 170 * near * band; g += 110 * near * band; b += 40 * near * band;
    }
    const hill = horizon - 15 - 13 * Math.sin(x / 28) - 9 * Math.sin(x / 11 + 1);
    if (y > hill && y < horizon && x > w * 0.42) { r = r * 0.35 + 18; g = g * 0.35 + 14; b = b * 0.35 + 30; }
    const lx = w * 0.7, rockTop = horizon - 10 + 0.011 * (x - lx) ** 2;
    if (y > rockTop && y < horizon + 24 && Math.abs(x - lx) < 46) { const sh = 0.7 + 0.3 * Math.sin(x * 0.5 + y); r = 30 * sh; g = 24 * sh; b = 30 * sh; }
    const towerTop = horizon - 96, half = 8 + (y - towerTop) * 0.05;
    if (y > towerTop && y < rockTop + 2 && Math.abs(x - lx) < half) {
      const lit = x > lx ? 0.7 : 1;
      if (Math.floor((y - towerTop) / 16) % 2) { r = 225 * lit; g = 225 * lit; b = 215 * lit; } else { r = 190 * lit; g = 40 * lit; b = 36 * lit; }
    }
    if (y > towerTop - 14 && y <= towerTop && Math.abs(x - lx) < 9) { r = 255; g = 236; b = 170; }
    if (y > towerTop - 20 && y <= towerTop - 14 && Math.abs(x - lx) < 11) { r = 40; g = 30; b = 34; }
    const beam = (y - (towerTop - 7)) / Math.max(1, lx - x);
    if (x < lx - 9 && beam > -0.13 && beam < 0.02 && y < horizon) { const f = 0.35 * (1 - (lx - x) / w); r += 120 * f; g += 100 * f; b += 60 * f; }
    return [r, g, b];
  }

  /** @returns {Uint8ClampedArray} RGBA, w × h, the same picture at any size */
  function makeSample(id, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    let seed = id === 'fern' ? 11 : 7;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const put = (i, r, g, b) => { out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = 255; };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const X = ((x + 0.5) * 320) / w, Y = ((y + 0.5) * 240) / h, i = y * w + x;
      if (id === 'harbour') {
        const [r, g, b] = harbour(X, Y), n = (rnd() - 0.5) * 18;
        put(i, r + n, g + n, b + n);
      } else if (id === 'chart') {
        const ring = Math.hypot(X - 160, Y - 120), v = (255 * x) / Math.max(1, w - 1);
        if (ring < 52) { const q = (Math.sin(ring * 0.6) * 0.5 + 0.5) * 255; put(i, q, q, q); } else {
          const [r, g, b] = [[v, v, v], [v, 0, 0], [0, v, 0], [0, 0, v]][Math.min(3, Math.floor(Y / 60))];
          put(i, r, g, b);
        }
      } else if (id === 'gradient') put(i, (255 * x) / w, 255 * (1 - y / h) * 0.8, (255 * y) / h);
      else put(i, 18, 30 + (x / w) * 30, 22);
    }
    if (id === 'fern') { // Barnsley's fern, an iterated function system
      const sx = (22 * w) / 320, sy = (22 * h) / 240, base = h - (4 * h) / 240;
      let fx = 0, fy = 0;
      for (let k = Math.round((90000 * w * h) / 76800); k > 0; k--) {
        const r = rnd(), px = fx;
        if (r < 0.01) { fx = 0; fy = 0.16 * fy; }
        else if (r < 0.86) { fx = 0.85 * px + 0.04 * fy; fy = -0.04 * px + 0.85 * fy + 1.6; }
        else if (r < 0.93) { fx = 0.2 * px - 0.26 * fy; fy = 0.23 * px + 0.22 * fy + 1.6; }
        else { fx = -0.15 * px + 0.28 * fy; fy = 0.26 * px + 0.24 * fy + 0.44; }
        const qx = Math.round(w / 2 + fx * sx), qy = Math.round(base - fy * sy);
        if (qx >= 0 && qx < w && qy >= 0 && qy < h) put(qy * w + qx, 90, 200, 80);
      }
    }
    return out;
  }

  /* ---------------- size and view ---------------- */

  /** Print size for a print width: height follows the photo's aspect ratio, and is never taller than the working copy
   *  (2048, its limit): a 1 × 70000 strip prints 1 × 2048, not past a canvas's 65,535 px. */
  const printSize = (pw, ph, width) => ({ w: width, h: Math.min(2048, Math.max(1, Math.round((width * ph) / pw))) });
  /** Device pixels per dot for a zoom (1 = 100%): always a whole number, never below 1. */
  const snapK = (zoom, dpr) => Math.max(1, Math.round(zoom * dpr));
  /** Largest whole device pixels per dot that fits aw × ah CSS px; 1 if even that does not fit. */
  const fitK = (aw, ah, dpr, w, h) => Math.max(1, Math.floor(Math.min((aw * dpr) / w, (ah * dpr) / h)));

  return {
    srgbToLinear, linearToSrgb, LIN, oklab, oklabToLinear, hexToRgb, rgbToHex, parseHexList,
    PALETTES, METHODS, methodById, isOrdered, isDiffusion, bayer, blueNoise, BLUE_NOISE_B64,
    resize, exposureLut, dither, toRgba, samplePixels, kmeans, medianCut,
    crc32, bitDepth, packRows, encodePng, SAMPLES, makeSample, printSize, snapK, fitK,
  };
}
if (typeof module === 'object') module.exports = ddCore;
