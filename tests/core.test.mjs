// Unit tests for the algorithm core. Run: npm test   (Node's built-in runner, no dependencies)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../src/js/core.js')();
const { makeBlueNoise, toBase64 } = require('../tools/blue-noise.js');

const BW = [[0, 0, 0], [255, 255, 255]];
/** A flat w × h RGBA image of one sRGB grey. */
const flat = (w, h, v) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : v));
const whiteShare = (idx) => idx.reduce((a, v) => a + v, 0) / idx.length;
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b} ± ${tol}, got ${a}`);

test('sRGB transfer: ends, mid-grey and round trip', () => {
  assert.equal(core.LIN[0], 0);
  assert.equal(core.LIN[255], 1);
  close(core.srgbToLinear(188 / 255), 0.5, 0.003, 'byte 188 is half the light');
  for (let i = 0; i <= 255; i += 17) close(Math.round(255 * core.linearToSrgb(core.LIN[i])), i, 0);
});

test('OKLab: white, black, grey axis and round trip', () => {
  const [L, a, b] = core.oklab(1, 1, 1);
  close(L, 1, 1e-4); close(a, 0, 1e-4); close(b, 0, 1e-4);
  assert.deepEqual([...core.oklab(0, 0, 0)], [0, 0, 0]);
  const g = core.oklab(0.2, 0.2, 0.2);
  close(g[1], 0, 1e-4, 'grey has no chroma');
  const back = core.oklabToLinear(...core.oklab(0.8, 0.3, 0.1));
  [0.8, 0.3, 0.1].forEach((v, i) => close(back[i], v, 1e-5));
});

test('parseHexList reads hex codes and .hex lines, and skips longer runs', () => {
  assert.deepEqual(core.parseHexList('#0E0D0C #f4f1ea'), ['#0e0d0c', '#f4f1ea']);
  assert.deepEqual(core.parseHexList('1a1c2c\n5d275d\r\nb13e53\n'), ['#1a1c2c', '#5d275d', '#b13e53']);
  assert.deepEqual(core.parseHexList('#1234567 #abc 12345'), []);
  assert.deepEqual(core.parseHexList(''), []);
});

test('Bayer 4×4 is the classic recursive matrix, thresholds centred on 0', () => {
  const ranks = [...core.bayer(4)].map((t) => Math.round((t + 0.5) * 16 - 0.5));
  assert.deepEqual(ranks, [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]);
  close(core.bayer(8).reduce((a, b) => a + b, 0), 0, 1e-4);
  assert.equal(new Set(core.bayer(8)).size, 64);
});

test('blue noise: the embedded texture is what tools/blue-noise.js generates', () => {
  assert.equal(core.BLUE_NOISE_B64, toBase64(makeBlueNoise()));
});

test('blue noise: 256 levels, 16 pixels each; the sparsest tenth has no touching pixels', () => {
  const t = core.blueNoise(), counts = new Map();
  for (const v of t) counts.set(v, (counts.get(v) ?? 0) + 1);
  assert.equal(t.length, 4096);
  assert.equal(counts.size, 256);
  assert.ok([...counts.values()].every((c) => c === 16));
  const on = (x, y) => t[((y + 64) % 64) * 64 + ((x + 64) % 64)] < -0.4; // lowest ~10% of ranks
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    if (on(x, y)) assert.ok(!on(x + 1, y) && !on(x, y + 1), `points touch at ${x},${y}`);
  }
});

test('Floyd–Steinberg in linear light keeps the light: byte 188 → half the dots white', async () => {
  const idx = await core.dither(flat(64, 64, 188), 64, 64, BW, { method: 'fs' });
  close(whiteShare(idx), core.LIN[188], 0.012); // a little error falls off the right and bottom edges
});

test('in sRGB values instead, byte 128 → half the dots white', async () => {
  const idx = await core.dither(flat(64, 64, 128), 64, 64, BW, { method: 'fs', linear: false });
  close(whiteShare(idx), 0.5, 0.01);
});

test('Atkinson drops a quarter of the error, so mid-tones lean to the nearer colour', async () => {
  const fs = whiteShare(await core.dither(flat(64, 64, 120), 64, 64, BW, { method: 'fs' }));
  const at = whiteShare(await core.dither(flat(64, 64, 120), 64, 64, BW, { method: 'atkinson' }));
  assert.ok(at < fs, `atkinson ${at} should be darker than fs ${fs} below mid-light`);
});

test('Threshold 1-bit cut: perceptual near byte 117, RGB-in-linear near byte 177 (design notes)', async () => {
  const pal = ['#0e0d0c', '#f4f1ea'].map(core.hexToRgb);
  const cut = async (perceptual) => {
    for (let v = 0; v < 256; v++) {
      const [i] = await core.dither(flat(1, 1, v), 1, 1, pal, { method: 'threshold', perceptual });
      if (i === 1) return v;
    }
  };
  close(await cut(true), 117, 2, 'perceptual');
  close(await cut(false), 177, 3, 'RGB');
});

test('ordered methods reproduce flat tones exactly over one tile', async () => {
  for (let v = 0; v < 256; v += 15) {
    const idx = await core.dither(flat(8, 8, v), 8, 8, BW, { method: 'bayer8' });
    close(whiteShare(idx), core.LIN[v], 1 / 64 + 1e-9, `byte ${v}`);
  }
  const blue = await core.dither(flat(64, 64, 137), 64, 64, BW, { method: 'blue' }); // linear ≈ 0.25
  close(whiteShare(blue), core.LIN[137], 1 / 256 + 1e-3);
});

test('strength 0 turns every method into Threshold (ordered ones always match in RGB)', async () => {
  const src = core.makeSample('harbour', 64, 48);
  const th = (perceptual) => core.dither(src, 64, 48, BW, { method: 'threshold', perceptual });
  for (const method of ['fs', 'atkinson']) assert.deepEqual(await core.dither(src, 64, 48, BW, { method, strength: 0 }), await th(true), method);
  for (const method of ['bayer4', 'bayer8', 'blue']) assert.deepEqual(await core.dither(src, 64, 48, BW, { method, strength: 0 }), await th(false), method);
});

test('alternate row direction changes the pattern but not the tone', async () => {
  const a = await core.dither(flat(64, 64, 160), 64, 64, BW, { method: 'fs', serpentine: true });
  const b = await core.dither(flat(64, 64, 160), 64, 64, BW, { method: 'fs', serpentine: false });
  assert.notDeepEqual(a, b);
  close(whiteShare(a), whiteShare(b), 0.01);
});

test('dither picks only palette indices and calls tick once per row; a throwing tick cancels', async () => {
  const pal = core.PALETTES.find((p) => p.id === 'retro16').colors.map(core.hexToRgb);
  let rows = 0;
  const idx = await core.dither(core.makeSample('gradient', 40, 30), 40, 30, pal, { method: 'atkinson' }, () => { rows++; });
  assert.equal(rows, 30);
  assert.ok(idx.every((v) => v < 16));
  await assert.rejects(core.dither(flat(8, 8, 9), 8, 8, BW, { method: 'fs' }, () => { throw new Error('cancelled'); }), /cancelled/);
});

test('toRgba paints palette colours, fully opaque', () => {
  assert.deepEqual([...core.toRgba(Uint8Array.of(1, 0), [[1, 2, 3], [4, 5, 6]])], [4, 5, 6, 255, 1, 2, 3, 255]);
});

test('exposure: defaults are identity; brightness, contrast and midtones move the right way', () => {
  const id = core.exposureLut({}, true);
  for (let i = 0; i < 256; i++) close(id[i], core.LIN[i], 1e-6);
  const g = core.exposureLut({}, false);
  close(g[128], 128 / 255, 1e-6);
  assert.ok(core.exposureLut({ brightness: 50 })[100] > id[100]);
  const flatContrast = core.exposureLut({ contrast: -100 }, false);
  assert.ok(flatContrast.every((v) => Math.abs(v - 0.5) < 1e-6), 'contrast −100 is flat grey');
  assert.ok(core.exposureLut({ midtones: 50 })[128] > id[128] && core.exposureLut({ midtones: 50 })[255] === 1);
});

test('resize averages light, not sRGB numbers, and keeps flat colours flat', () => {
  const checker = Uint8ClampedArray.of(0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255);
  assert.deepEqual([...core.resize(checker, 2, 2, 1, 1)], [188, 188, 188, 255]);
  const out = core.resize(flat(10, 7, 90), 10, 7, 3, 2);
  assert.ok(out.every((v, i) => (i % 4 === 3 ? v === 255 : v === 90)));
  assert.deepEqual(core.resize(checker, 2, 2, 2, 2), checker);
});

test('k-means finds the clusters, sorted dark to light, and never returns more colours than exist', async () => {
  const rgba = new Uint8ClampedArray(300 * 4);
  for (let i = 0; i < 300; i++) rgba.set(i < 100 ? [200, 30, 30, 255] : i < 200 ? [20, 20, 20, 255] : [240, 240, 230, 255], i * 4);
  const s = core.samplePixels(rgba, 300, 1);
  const two = await core.kmeans(s, 3);
  assert.deepEqual(two, [[20, 20, 20], [200, 30, 30], [240, 240, 230]]);
  assert.equal((await core.kmeans(s, 8)).length, 3);
  assert.deepEqual(await core.kmeans(s, 3), two, 'seeded: same input, same palette');
});

test('median cut splits the widest box and returns box means', () => {
  const rgba = new Uint8ClampedArray(400 * 4);
  const cols = [[0, 0, 0], [255, 0, 0], [0, 0, 255], [255, 255, 255]];
  for (let i = 0; i < 400; i++) rgba.set([...cols[i % 4], 255], i * 4);
  const pal = core.medianCut(core.samplePixels(rgba, 400, 1), 4);
  assert.equal(pal.length, 4);
  for (const c of cols) assert.ok(pal.some((p) => p.every((v, i) => Math.abs(v - c[i]) <= 1)), `missing ${c}`);
  assert.equal(core.medianCut(core.samplePixels(flat(5, 5, 50), 5, 5), 4).length, 1);
});

test('samplePixels takes about 50,000 pixels from a big photo', () => {
  const n = core.samplePixels(new Uint8ClampedArray(2048 * 1536 * 4), 2048, 1536).length / 3;
  assert.ok(n >= 50000 && n < 52000, `${n}`);
});

test('PNG bit depth is the smallest that holds the palette', () => {
  assert.deepEqual([2, 3, 4, 5, 16, 17, 32].map(core.bitDepth), [1, 2, 2, 4, 4, 8, 8]);
});

test('CRC-32 of IEND matches the PNG spec', () => {
  assert.equal(core.crc32(new TextEncoder().encode('IEND')), 0xae426082);
});

/** Split a PNG into its chunks. */
function chunks(buf) {
  const out = [];
  for (let p = 8; p < buf.length;) {
    const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8);
    out.push({ type, data: buf.subarray(p + 8, p + 8 + len) });
    p += 12 + len;
  }
  return out;
}

test('encodePng writes a valid indexed PNG, scaled with hard edges', async () => {
  const pal = [[0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]]; // 5 colours → 4-bit
  const idx = Uint8Array.of(0, 1, 2, 3, 4, 0);                                       // 3 × 2
  const buf = Buffer.from(await (await core.encodePng(idx, 3, 2, pal, 2)).arrayBuffer());
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const cs = chunks(buf);
  assert.deepEqual(cs.map((c) => c.type), ['IHDR', 'PLTE', 'IDAT', 'IEND']);
  const ihdr = cs[0].data;
  assert.deepEqual([ihdr.readUInt32BE(0), ihdr.readUInt32BE(4), ihdr[8], ihdr[9]], [6, 4, 4, 3]);
  assert.deepEqual([...cs[1].data], pal.flat());
  const raw = inflateSync(cs[2].data); // 4 rows × (filter byte + 3 bytes of 4-bit pixels)
  assert.deepEqual([...raw], [0, 0x00, 0x11, 0x22, 0, 0x00, 0x11, 0x22, 0, 0x33, 0x44, 0x00, 0, 0x33, 0x44, 0x00]);
});

test('encodePng: 1-bit rows pack MSB first and pad the last byte', async () => {
  const idx = Uint8Array.from({ length: 10 }, (_, i) => i % 2); // 10 × 1
  const raw = inflateSync(chunks(Buffer.from(await (await core.encodePng(idx, 10, 1, BW)).arrayBuffer()))[2].data);
  assert.deepEqual([...raw], [0, 0b01010101, 0b01000000]);
});

test('a 320 × 240 1-bit print exports at ×4 in under 12 KB (the board says 8 KB)', async () => {
  const src = core.resize(core.makeSample('harbour', 1024, 768), 1024, 768, 320, 240);
  const idx = await core.dither(src, 320, 240, core.PALETTES[0].colors.map(core.hexToRgb), { method: 'fs' });
  const size = (await core.encodePng(idx, 320, 240, core.PALETTES[0].colors.map(core.hexToRgb), 4)).size;
  assert.ok(size < 12 * 1024, `${size} bytes`);
});

test('samples are opaque, deterministic and the same picture at any size', () => {
  for (const { id } of core.SAMPLES) {
    const a = core.makeSample(id, 64, 48);
    assert.ok(a.every((v, i) => i % 4 !== 3 || v === 255), id);
    assert.deepEqual(a, core.makeSample(id, 64, 48), id);
  }
  const big = core.resize(core.makeSample('gradient', 320, 240), 320, 240, 32, 24), small = core.makeSample('gradient', 32, 24);
  const diff = big.reduce((m, v, i) => Math.max(m, Math.abs(v - small[i])), 0);
  assert.ok(diff <= 12, `gradient differs by ${diff}`);
});

test('size and view: print height follows the photo; zoom snaps to whole device pixels', () => {
  assert.deepEqual(core.printSize(4032, 3024, 320), { w: 320, h: 240 });
  assert.deepEqual(core.printSize(1000, 1, 128), { w: 128, h: 1 });
  assert.equal(core.snapK(2, 1.25), 3);              // 200% at 125% scaling shows as 240%
  assert.equal(core.snapK(1, 1.25), 1);
  assert.equal(core.snapK(0.1, 1), 1);               // never below one device pixel per dot
  assert.equal(core.fitK(640, 480, 1, 320, 240), 2); // the board's D1: 320 × 240 at 200%
  assert.equal(core.fitK(343, 500, 3, 320, 240), 3);
  assert.equal(core.fitK(100, 100, 1, 640, 480), 1); // does not fit even at 1: show 1, pan
});
