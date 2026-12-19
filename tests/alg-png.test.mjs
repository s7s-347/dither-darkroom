// ALG-042 to ALG-047 (TEST_PLAN §4.1): the indexed PNG encoder, checked with the decoder in alg-ref.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inflateSync } from 'node:zlib';
import { mulberry32, seedOf, seedTag, int, BW, P1, crc32Ref, pngChunks, blobBytes, decodeIndexed } from './alg-ref.mjs';

const require = createRequire(import.meta.url);
const core = require('../src/js/core.js')();

/** Golden bit depth (§2.4): 1 for ≤ 2 colours, 2 for ≤ 4, 4 for ≤ 16, 8 otherwise. */
const depthOf = (n) => (n <= 2 ? 1 : n <= 4 ? 2 : n <= 16 ? 4 : 8);
const palette = (rnd, n) => Array.from({ length: n }, () => [int(rnd, 0, 255), int(rnd, 0, 255), int(rnd, 0, 255)]);
const png = async (idx, w, h, pal, s) => blobBytes(await core.encodePng(idx, w, h, pal, s));
const rawOf = (buf) => [...inflateSync(pngChunks(buf).find((c) => c.type === 'IDAT').data)];
const dummy = (n) => Array.from({ length: n }, (_, i) => [i, i, i]);

test('ALG-042 PNG bit depth and IHDR fields', async () => {
  assert.deepEqual([1, 2, 3, 4, 5, 16, 17, 32, 256].map(core.bitDepth), [1, 1, 2, 2, 4, 4, 8, 8, 8]);
  const rnd = mulberry32(42);
  for (const [w, h, n, s] of [[3, 2, 5, 2], [5, 1, 4, 1], [3, 1, 17, 1], [1, 1, 1, 8], [320, 240, 2, 4]]) {
    const idx = Uint8Array.from({ length: w * h }, () => int(rnd, 0, n - 1));
    const ihdr = pngChunks(await png(idx, w, h, palette(rnd, n), s))[0], tag = `${w}×${h}, ${n} colours, ×${s}`;
    assert.equal(ihdr.type, 'IHDR', tag);
    assert.equal(ihdr.len, 13, tag);
    const d = ihdr.data;
    assert.deepEqual([d.readUInt32BE(0), d.readUInt32BE(4), d[8], d[9], d[10], d[11], d[12]], [w * s, h * s, depthOf(n), 3, 0, 0, 0], tag);
  }
});

test('ALG-043 PNG scanline packing, exact bytes', async () => {
  const rows = (row, times) => Array.from({ length: times }, () => row).flat();
  const cases = [
    ['A', Uint8Array.of(0, 1, 2, 3, 4, 0), 3, 2, 5, 2, [0, 0x00, 0x11, 0x22, 0, 0x00, 0x11, 0x22, 0, 0x33, 0x44, 0x00, 0, 0x33, 0x44, 0x00]],
    ['B', Uint8Array.from({ length: 10 }, (_, i) => i % 2), 10, 1, 2, 1, [0, 0x55, 0x40]],
    ['C', Uint8Array.of(0, 1, 2, 3, 1), 5, 1, 4, 1, [0, 0x1b, 0x40]],
    ['D', Uint8Array.of(16, 0, 5), 3, 1, 17, 1, [0, 16, 0, 5]],
    ['E', Uint8Array.of(5, 15, 1), 3, 1, 16, 1, [0, 0x5f, 0x10]],
    ['F', Uint8Array.of(1, 0, 1), 3, 1, 2, 3, rows([0, 0xe3, 0x80], 3)],
    ['G', Uint8Array.of(1), 1, 1, 2, 8, rows([0, 0xff], 8)],
  ];
  for (const [name, idx, w, h, n, s, want] of cases) assert.deepEqual(rawOf(await png(idx, w, h, dummy(n), s)), want, `case ${name}`);
});

test('ALG-044 PNG chunks, CRC, zlib stream and blob size', async () => {
  const A = [[0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
  for (const [name, idx, w, h, pal, s] of [['A', Uint8Array.of(0, 1, 2, 3, 4, 0), 3, 2, A, 2], ['1-colour', new Uint8Array(4), 2, 2, [[14, 13, 12]], 1]]) {
    const blob = await core.encodePng(idx, w, h, pal, s), buf = await blobBytes(blob), cs = pngChunks(buf);
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${name}: signature`);
    assert.deepEqual(cs.map((c) => c.type), ['IHDR', 'PLTE', 'IDAT', 'IEND'], `${name}: chunk order`);
    assert.deepEqual([...cs[1].data], pal.flat(), `${name}: PLTE`);
    assert.equal(cs[1].len, 3 * pal.length, `${name}: PLTE length`);
    for (const c of cs) assert.equal(c.crc, crc32Ref(c.typeAndData), `${name}: ${c.type} CRC`);
    assert.equal(cs[3].len, 0, `${name}: IEND length`);
    assert.equal(cs[3].crc, 0xae426082, `${name}: IEND CRC`);
    const z = cs[2].data;
    assert.equal(z[0], 0x78, `${name}: CMF`);
    assert.equal((z[0] * 256 + z[1]) % 31, 0, `${name}: FCHECK`);
    assert.doesNotThrow(() => inflateSync(z), `${name}: zlib stream with a valid Adler-32`);
    assert.equal(blob.type, 'image/png', `${name}: type`);
    assert.equal(blob.size, 69 + 3 * pal.length + cs[2].len, `${name}: size`);
    if (name === '1-colour') {
      assert.equal(cs[0].data[8], 1, '1-colour: depth 1');
      assert.deepEqual([...inflateSync(z)], [0, 0x00, 0, 0x00], '1-colour: raw rows');
    }
  }
});

const S45 = seedOf(5);
test(`ALG-045 PNG round trip through an independent decoder (${seedTag(5)})`, async () => {
  const rnd = mulberry32(S45), scales = [1, 2, 4, 8];
  for (let c = 0; c < 300; c++) {
    const w = int(rnd, 1, 37), h = int(rnd, 1, 37), n = int(rnd, 1, 32), s = scales[int(rnd, 0, 3)];
    const pal = palette(rnd, n), idx = Uint8Array.from({ length: w * h }, () => int(rnd, 0, n - 1)), tag = `case ${c} (${w}×${h}, n ${n}, ×${s})`;
    const d = decodeIndexed(await png(idx, w, h, pal, s)), depth = depthOf(n);
    assert.deepEqual([d.W, d.H, d.depth, d.colourType], [w * s, h * s, depth, 3], `${tag}: IHDR`);
    assert.deepEqual([...d.plte], pal.flat(), `${tag}: PLTE`);
    assert.ok(d.filters.every((f) => f === 0), `${tag}: filter bytes`);
    assert.ok(d.padZero, `${tag}: pad bits`);
    assert.equal(d.raw.length, h * s * (1 + Math.ceil((w * s * depth) / 8)), `${tag}: inflated length`);
    for (let Y = 0; Y < h * s; Y++) for (let X = 0; X < w * s; X++) {
      if (d.idx[Y * w * s + X] !== idx[Math.floor(Y / s) * w + Math.floor(X / s)]) assert.fail(`${tag}: index at (${X},${Y})`);
    }
  }
});

test('ALG-046 Export size of the Harbour print', async (t) => {
  const src = core.resize(core.makeSample('harbour', 1024, 768), 1024, 768, 320, 240);
  const idx = await core.dither(src, 320, 240, P1, { method: 'fs' });
  const x4 = await core.encodePng(idx, 320, 240, P1, 4), x1 = await core.encodePng(idx, 320, 240, P1, 1);
  const d = decodeIndexed(await blobBytes(x4));
  assert.deepEqual([d.W, d.H, d.depth], [1280, 960, 1]);
  assert.equal(d.raw.length, 154560, 'inflated IDAT: 960 rows × 161');
  t.diagnostic(`ALG-046 ×4 blob ${x4.size} bytes, ×1 blob ${x1.size} bytes`);
  assert.ok(x4.size <= 10240, `×4 blob is ${x4.size} bytes (budget 10,240)`);
  assert.ok(x1.size < x4.size, `×1 ${x1.size} bytes, ×4 ${x4.size} bytes`);
});

test('ALG-047 PNG fallback when CompressionStream is missing', async () => {
  const names = ['CompressionStream', 'ImageData', 'OffscreenCanvas'];
  const saved = Object.fromEntries(names.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const log = [], blobs = [];
  class ImageDataStub { constructor(data, width, height) { Object.assign(this, { data, width, height }); } }
  class CanvasStub {
    constructor(width, height) {
      Object.assign(this, { width, height });
      const cv = this;
      this.ctx = {
        imageSmoothingEnabled: true,
        putImageData(img, x, y) { log.push({ cv, op: 'put', img, x, y }); },
        drawImage(...args) { log.push({ cv, op: 'draw', args, smoothing: this.imageSmoothingEnabled }); },
      };
    }
    getContext(type) { return type === '2d' ? this.ctx : null; }
    convertToBlob(opts) { blobs.push({ cv: this, opts }); return Promise.resolve('BLOB'); }
  }
  let result;
  try {
    delete globalThis.CompressionStream;
    globalThis.ImageData = ImageDataStub;
    globalThis.OffscreenCanvas = CanvasStub;
    result = await core.encodePng(Uint8Array.of(0, 1, 1, 0, 1, 0), 3, 2, BW, 4);
  } finally {
    for (const k of names) { if (saved[k]) Object.defineProperty(globalThis, k, saved[k]); else delete globalThis[k]; }
  }
  assert.equal(typeof globalThis.CompressionStream, 'function', 'CompressionStream restored');
  assert.equal(result, 'BLOB');
  assert.equal(blobs.length, 1, 'convertToBlob is called once');
  assert.deepEqual(blobs[0].opts, { type: 'image/png' });
  assert.deepEqual([blobs[0].cv.width, blobs[0].cv.height], [12, 8]);
  // Replay the 2d calls on plain pixel arrays, in the order they were made.
  const pix = new Map(), buf = (cv) => { if (!pix.has(cv)) pix.set(cv, new Uint8ClampedArray(cv.width * cv.height * 4)); return pix.get(cv); };
  for (const c of log) {
    const dst = buf(c.cv);
    if (c.op === 'put') {
      for (let y = 0; y < c.img.height; y++) for (let x = 0; x < c.img.width; x++) {
        const X = c.x + x, Y = c.y + y;
        if (X >= 0 && Y >= 0 && X < c.cv.width && Y < c.cv.height) dst.set(c.img.data.subarray((y * c.img.width + x) * 4, (y * c.img.width + x) * 4 + 4), (Y * c.cv.width + X) * 4);
      }
      continue;
    }
    const [src, ...a] = c.args;
    assert.ok(src instanceof CanvasStub, 'drawImage source is a canvas');
    const [sx, sy, sw, sh, dx, dy, dw, dh] = a.length === 8 ? a : a.length === 4 ? [0, 0, src.width, src.height, ...a] : [0, 0, src.width, src.height, a[0], a[1], src.width, src.height];
    if (sw !== dw || sh !== dh) assert.equal(c.smoothing, false, 'a resizing drawImage runs with imageSmoothingEnabled false');
    const sp = buf(src);
    for (let Y = 0; Y < dh; Y++) for (let X = 0; X < dw; X++) {
      const u = Math.floor(sx + ((X + 0.5) * sw) / dw), v = Math.floor(sy + ((Y + 0.5) * sh) / dh), o = ((dy + Y) * c.cv.width + dx + X) * 4;
      dst.set(sp.subarray((v * src.width + u) * 4, (v * src.width + u) * 4 + 4), o);
    }
  }
  const out = buf(blobs[0].cv), rows = [[0, 255, 255], [0, 255, 0]];
  for (let Y = 0; Y < 8; Y++) for (let X = 0; X < 12; X++) {
    const g = rows[Y >> 2][X >> 2];
    assert.deepEqual([...out.subarray((Y * 12 + X) * 4, (Y * 12 + X) * 4 + 4)], [g, g, g, 255], `pixel (${X},${Y})`);
  }
});
