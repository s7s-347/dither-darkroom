// Independent reference code for the ALG suites (TEST_PLAN §1, §2.1). Written from the definitions in
// docs/ALGORITHMS.md, Ottosson (2020) and the PNG spec. It never imports src/js, so the code under test is
// never its own oracle. Not a test file itself (no .test.mjs suffix).
import { inflateSync } from 'node:zlib';

/** mulberry32: the plan's seeded PRNG (§2.4). */
export function mulberry32(a) {
  return () => {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** The case's fixed seed, or the fresh one in ALG_SEED (§2.4: every property suite also runs once on a fresh seed). */
export const seedOf = (fixed) => (process.env.ALG_SEED ? Number(process.env.ALG_SEED) >>> 0 : fixed);
export const seedTag = (fixed) => (process.env.ALG_SEED ? `fresh seed ${seedOf(fixed)}` : `seed ${fixed}`);
/** Integer in [lo, hi]. */
export const int = (rnd, lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

/* ALGORITHMS §1 sRGB → linear, in float64, for every byte. */
const srgbToLin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const LINREF = Float64Array.from({ length: 256 }, (_, i) => srgbToLin(i / 255));

/** OKLab from linear RGB, Ottosson's published matrices. */
export function oklabRef(r, g, b) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/* §2.4 palettes, as the plan lists them. */
export const PAL_HEX = {
  '1-bit': ['#0e0d0c', '#f4f1ea'],
  'Silver 4': ['#141414', '#5e5d5b', '#a9a7a2', '#f4f1ea'],
  'Sepia 4': ['#2b1d14', '#6b4a2e', '#b98c5e', '#f1dcb8'],
  'Pocket green': ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'],
  'Retro 16': ['#1a1c2c', '#5d275d', '#b13e53', '#ef7d57', '#ffcd75', '#a7f070', '#38b764', '#257179', '#29366f', '#3b5dc9', '#41a6f6', '#73eff7', '#f4f4f4', '#94b0c2', '#566c86', '#333c57'],
};
export const BW = [[0, 0, 0], [255, 255, 255]];
export const P1 = PAL_HEX['1-bit'].map(rgbOf);
export const R16 = PAL_HEX['Retro 16'].map(rgbOf);
export const METHOD_IDS = ['threshold', 'bayer4', 'bayer8', 'blue', 'fs', 'atkinson'];

/** w × h RGBA, every pixel sRGB grey v, opaque. */
export const flat = (w, h, v) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : v));
/** Set pixel (x, y) of a w-wide RGBA image to grey v. */
export const setGrey = (img, w, x, y, v) => { img.set([v, v, v, 255], (y * w + x) * 4); return img; };
/** Mean index: the white share with a black/white palette. */
export const share = (idx) => idx.reduce((a, v) => a + v, 0) / idx.length;

/* PNG: bitwise CRC-32 (no table), chunk split and an indexed-PNG decoder on zlib.inflateSync. */
export function crc32Ref(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}
export function pngChunks(buf) {
  const out = [];
  for (let p = 8; p + 12 <= buf.length;) {
    const len = buf.readUInt32BE(p);
    out.push({ type: buf.toString('latin1', p + 4, p + 8), len, data: buf.subarray(p + 8, p + 8 + len), crc: buf.readUInt32BE(p + 8 + len), typeAndData: buf.subarray(p + 4, p + 8 + len) });
    p += 12 + len;
  }
  return out;
}
export const blobBytes = async (blob) => Buffer.from(await blob.arrayBuffer());
/** Decode a colour-type-3 PNG whose rows use filter 0: indices MSB first, and whether every pad bit is 0. */
export function decodeIndexed(buf) {
  const chunks = pngChunks(buf), ihdr = chunks.find((c) => c.type === 'IHDR').data;
  const W = ihdr.readUInt32BE(0), H = ihdr.readUInt32BE(4), depth = ihdr[8];
  const raw = inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)));
  const stride = 1 + Math.ceil((W * depth) / 8), idx = new Uint8Array(W * H), filters = [];
  let padZero = true;
  for (let y = 0; y < H; y++) {
    const row = raw.subarray(y * stride, (y + 1) * stride);
    filters.push(row[0]);
    for (let X = 0; X < W; X++) {
      const bit = X * depth;
      idx[y * W + X] = (row[1 + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
    }
    for (let bit = W * depth; bit < (stride - 1) * 8; bit++) if ((row[1 + (bit >> 3)] >> (7 - (bit & 7))) & 1) padZero = false;
  }
  return { W, H, depth, colourType: ihdr[9], ihdr, plte: chunks.find((c) => c.type === 'PLTE')?.data, raw, stride, filters, idx, padZero, chunks };
}
