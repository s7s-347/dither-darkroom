// WRK-001 to WRK-015 (TEST_PLAN §4.2): the worker protocol through the §2.3 worker harness.
// Expected values come from the plan's Expected column. The reference code below (sRGB → OKLab L from Ottosson's
// published matrices, CRC-32 from the polynomial 0xEDB88320, a PNG chunk reader on node:zlib) never calls src/js;
// the core is used only to make the input photos (photoMsg in tests/worker.test.mjs) and, in spy wrappers, to delegate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inflateSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const ddCore = require('../src/js/core.js'), ddWorker = require('../src/js/worker.js');
const core = ddCore();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- harness and inputs ---------------- */

/**
 * §2.3 worker harness. postMessage records {m, transfer, t}. The worker posts through globalThis.self, so only one
 * harness may have jobs in flight at a time (every test awaits a harness before making the next).
 */
function harness(c = core, onPost) {
  const log = [];
  globalThis.self = { postMessage: (m, transfer) => { const e = { m, transfer, t: performance.now() }; onPost?.(e); log.push(e); } };
  ddWorker(c);
  const { onmessage } = globalThis.self;
  const msgs = (from = 0) => log.slice(from).filter((e) => e.m).map((e) => e.m);
  const markAt = () => log.findIndex((e) => e.marker);
  return {
    log,
    send: (data) => onmessage({ data }),
    mark: () => log.push({ marker: true, t: performance.now() }),
    msgs,
    of: (type, id) => msgs().filter((m) => m.type === type && (id === undefined || m.id === id)),
    afterMark: () => msgs(markAt() + 1),
    beforeMark: () => log.slice(0, markAt()).filter((e) => e.m).map((e) => e.m),
  };
}

/** Defaults as job settings (§2.3, WRK-001 `s`). */
const BIT1 = [[14, 13, 12], [244, 241, 234]], BW = [[0, 0, 0], [255, 255, 255]];
const s = { width: 320, method: 'fs', strength: 100, palette: 'bit1', photoAlgo: 'kmeans', photoK: 6, brightness: 0, contrast: 0, midtones: 0, linear: true, perceptual: true, serpentine: true, colors: BIT1 };
const PHOTO_PAL = { ...s, palette: 'photo', colors: null };

const samples = new Map();
/** photo(id, name, w, h): as photoMsg in tests/worker.test.mjs (input only). A fresh buffer each time, as a transfer gives. */
function photo(id, name, w, h) {
  const key = `${name}:${w}x${h}`;
  if (!samples.has(key)) samples.set(key, core.makeSample(name, w, h));
  return { type: 'photo', id, w, h, rgba: samples.get(key).slice().buffer };
}
/** Flat RGBA, every pixel (v, v, v, 255). */
function flat(w, h, v = 188) {
  const a = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < a.length; i += 4) { a[i] = a[i + 1] = a[i + 2] = v; a[i + 3] = 255; }
  return a;
}
const G = () => flat(64, 64, 188); // WRK-001 `G`
/** WRK-002 `H`: 64×64, columns 0–31 black, 32–63 white. */
function Hfix() {
  const a = new Uint8ClampedArray(64 * 64 * 4);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const i = (y * 64 + x) * 4, v = x < 32 ? 0 : 255; a[i] = a[i + 1] = a[i + 2] = v; a[i + 3] = 255; }
  return a;
}

/* ---------------- reference code (independent of src/js) ---------------- */

const toLinear = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
/** OKLab L of an sRGB byte triple (Björn Ottosson, "A perceptual color space for image processing", 2020). */
function oklabL([r, g, b]) {
  const R = toLinear(r), Gr = toLinear(g), B = toLinear(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * Gr + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * Gr + 0.1073969566 * B);
  const sc = Math.cbrt(0.0883024619 * R + 0.2817188376 * Gr + 0.6299787005 * B);
  return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * sc;
}
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32ref(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
/** PNG bytes → signature, chunks (with CRC checks), IHDR fields, PLTE and the inflated IDAT. */
function parsePng(buf) {
  const chunks = [];
  for (let o = 8; o + 12 <= buf.length;) {
    const len = buf.readUInt32BE(o), type = buf.toString('latin1', o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len), crc = buf.readUInt32BE(o + 8 + len);
    chunks.push({ type, data, crc, ref: crc32ref(buf.subarray(o + 4, o + 8 + len)) });
    o += 12 + len;
  }
  const ihdr = chunks.find((c) => c.type === 'IHDR').data;
  return {
    sig: [...buf.subarray(0, 8)], chunks, last12: [...buf.subarray(buf.length - 12)],
    W: ihdr.readUInt32BE(0), H: ihdr.readUInt32BE(4), depth: ihdr[8], colourType: ihdr[9], interlace: ihdr[12],
    plte: chunks.find((c) => c.type === 'PLTE')?.data,
    raw: inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data))),
  };
}
/** Scanlines (filter byte + MSB-first packed indices) → filter bytes and one index per pixel. */
function unpack(raw, W, H, depth) {
  const stride = Math.ceil((W * depth) / 8) + 1, idx = new Uint8Array(W * H), filters = new Set();
  for (let y = 0; y < H; y++) {
    filters.add(raw[y * stride]);
    for (let x = 0; x < W; x++) {
      const bit = x * depth, byte = raw[y * stride + 1 + (bit >> 3)];
      idx[y * W + x] = (byte >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
    }
  }
  return { idx, filters, stride };
}
/** RGBA pixels → their index in pal (−1 when a pixel is not in it). */
function indicesOf(rgba, pal) {
  const at = new Map(pal.map((c, i) => [(c[0] << 16) | (c[1] << 8) | c[2], i])), out = new Int16Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = at.get((rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2]) ?? -1;
  return out;
}
/** Is big (W×H) small (w×h) with every dot repeated k×k? */
function isScaled(big, W, H, small, w, k) {
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) if (big[Y * W + X] !== small[((Y / k) | 0) * w + ((X / k) | 0)]) return false;
  return true;
}
const sameBytes = (a, b) => a.length === b.length && Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
const pngBytes = async (m) => Buffer.from(await m.blob.arrayBuffer());
const everyPixel = (rgba, ok) => { for (let i = 0; i < rgba.length; i += 4) if (!ok(rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3])) return false; return true; };

/** WRK-002: 2..kMax integer entries in 0..255, pairwise distinct, OKLab L non-decreasing (sorted dark to light). */
function checkPalette(pal, kMax, label) {
  assert.ok(Array.isArray(pal), `${label}: palette is an array`);
  assert.ok(pal.length >= 2 && pal.length <= kMax, `${label}: ${pal.length} entries, expected 2..${kMax}`);
  for (const c of pal) assert.ok(c.length === 3 && c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255), `${label}: entry ${JSON.stringify(c)}`);
  assert.equal(new Set(pal.map((c) => c.join())).size, pal.length, `${label}: entries are pairwise distinct`);
  const L = pal.map(oklabL);
  L.forEach((v, i) => assert.ok(i === 0 || v >= L[i - 1], `${label}: OKLab L falls at entry ${i}: ${L.map((x) => x.toFixed(4)).join(' ')}`));
}
const inPalette = (rgba, pal) => { const set = new Set(pal.map((c) => c.join())); return everyPixel(rgba, (r, g, b, a) => a === 255 && set.has(`${r},${g},${b}`)); };
/** Soft checks: a case runs every step and reports every deviation, then fails once at the end. */
function softly() {
  const fails = [];
  const check = (fn) => { try { fn(); } catch (e) { fails.push(e.message.split('\n')[0]); } };
  check.done = () => assert.equal(fails.length, 0, fails.join('\n'));
  return check;
}

/* ---------------- cases ---------------- */

test('WRK-001 Render reply: fields, pixels and transfers', async () => {
  const h = harness();
  await h.send({ type: 'photo', id: 1, w: 64, h: 64, rgba: G().buffer });
  assert.equal(h.log.length, 0, 'step 1: a photo posts nothing');

  const t0 = performance.now();
  await h.send({ type: 'render', id: 2, s: { ...s, width: 64, colors: BW } });
  const wall = performance.now() - t0;
  const renders = h.log.filter((e) => e.m.type === 'render');
  assert.equal(renders.length, 1, 'step 2: exactly one render message');
  const [{ m: r, transfer }] = renders;
  assert.deepEqual([r.id, r.w, r.h], [2, 64, 64]);
  assert.ok(r.rgba instanceof Uint8ClampedArray && r.original instanceof Uint8ClampedArray, 'rgba and original are Uint8ClampedArray');
  assert.deepEqual([r.rgba.length, r.original.length], [16384, 16384]);
  assert.ok(everyPixel(r.rgba, (R, Gn, B, A) => A === 255 && ((R === 0 && Gn === 0 && B === 0) || (R === 255 && Gn === 255 && B === 255))), 'every rgba pixel is black or white');
  let white = 0;
  for (let i = 0; i < r.rgba.length; i += 4) white += r.rgba[i] === 255;
  const share = white / 4096;
  assert.ok(share >= 0.5 && share <= 0.52, `white share ${share.toFixed(4)}, expected 0.50..0.52`);
  assert.ok(everyPixel(r.original, (R, Gn, B, A) => R === 188 && Gn === 188 && B === 188 && A === 255), 'every original pixel is (188,188,188,255)');
  assert.deepEqual(r.palette, BW);
  assert.ok(Number.isFinite(r.ms) && r.ms >= 0 && r.ms <= wall + 1, `ms ${r.ms} within 0..${wall + 1}`);
  assert.ok(Array.isArray(transfer) && transfer.length === 2 && transfer.every((b) => b instanceof ArrayBuffer), 'transfer is exactly 2 ArrayBuffers');
  assert.ok(transfer[0] === r.rgba.buffer && transfer[1] === r.original.buffer, 'transfer[0] is rgba.buffer, transfer[1] is original.buffer');

  const h3 = harness();
  await h3.send(photo(1, 'harbour', 1024, 768));
  await h3.send({ type: 'render', id: 2, s });
  const [r3] = h3.of('render', 2);
  assert.deepEqual([r3.w, r3.h, r3.rgba.length, r3.original.length], [320, 240, 307200, 307200]);
});

test('WRK-002 Render with the photo\'s own palette', async () => {
  const check = softly();
  const h = harness();
  await h.send(photo(1, 'harbour', 1024, 768));
  const runs = [[2, { ...PHOTO_PAL }, 6], [3, { ...PHOTO_PAL, photoK: 2 }, 2], [4, { ...PHOTO_PAL, photoK: 32 }, 32], [5, { ...PHOTO_PAL, photoAlgo: 'median', photoK: 6 }, 6]];
  for (const [id, st, k] of runs) {
    await h.send({ type: 'render', id, s: st });
    const [r] = h.of('render', id);
    assert.ok(r, `render ${id} answered`);
    check(() => checkPalette(r.palette, k, `render ${id} (k ${k})`));
    if (k === 2) check(() => assert.equal(r.palette.length, 2, 'exactly 2 entries for k = 2'));
    check(() => assert.ok(inPalette(r.rgba, r.palette), `render ${id}: every pixel is a palette entry with alpha 255`));
  }
  check(() => assert.equal(h.of('photoPalette').length, 0, 'no photoPalette for ids 2–5'));
  check(() => assert.equal(h.of('error').length, 0));

  // Step 3: a 2-colour image never gets 8 colours (Q12: the smaller palette is used as is).
  const h3 = harness();
  await h3.send({ type: 'photo', id: 1, w: 64, h: 64, rgba: Hfix().buffer });
  await h3.send({ type: 'render', id: 2, s: { ...PHOTO_PAL, width: 64, photoK: 8 } });
  await h3.send({ type: 'render', id: 3, s: { ...PHOTO_PAL, width: 64, photoK: 8, photoAlgo: 'median' } });
  for (const id of [2, 3]) {
    const [r] = h3.of('render', id);
    check(() => assert.equal(r.palette.length, 2, `step 3 render ${id}: exactly 2 entries, got ${JSON.stringify(r.palette)}`));
    const [dark, light] = r.palette;
    check(() => assert.ok(dark.every((v) => v <= 1) && light.every((v) => v >= 254), `step 3 render ${id}: ${JSON.stringify(r.palette)} within ±1 of black and white`));
  }

  // Step 4: a flat photo gives 1 colour, not padded (Q12).
  const h4 = harness();
  await h4.send({ type: 'photo', id: 1, w: 64, h: 64, rgba: G().buffer });
  await h4.send({ type: 'render', id: 2, s: { ...PHOTO_PAL, width: 64 } });
  await h4.send({ type: 'export', id: 3, s: { ...PHOTO_PAL, width: 64 }, scale: 1 });
  const [r4] = h4.of('render', 2), [x4] = h4.of('export', 3);
  check(() => assert.deepEqual(r4.palette, [[188, 188, 188]]));
  check(() => assert.ok(everyPixel(r4.rgba, (R, Gn, B, A) => R === 188 && Gn === 188 && B === 188 && A === 255), 'every pixel (188,188,188,255)'));
  check(() => assert.ok(x4, 'export 3 answered'));
  check(() => assert.deepEqual([x4?.colours, x4?.depth], [1, 1], 'export 3: colours 1, depth 1'));
  check(() => assert.equal(h4.of('error').length, 0));
  check.done();
});

test('WRK-003 photoPalette follows a fixed-palette print', async () => {
  const h = harness();
  await h.send(photo(1, 'harbour', 1024, 768));
  await h.send({ type: 'render', id: 2, s });
  const order = h.msgs().filter((m) => m.type === 'render' || m.type === 'photoPalette').map((m) => `${m.type}:${m.id}`);
  assert.deepEqual(order, ['render:2', 'photoPalette:2']);
  const [p2] = h.of('photoPalette', 2);
  checkPalette(p2.palette, 6, 'photoPalette 2');

  for (const [id, job] of [[3, { type: 'render', s: { ...s, method: 'atkinson' } }], [4, { type: 'sheet', s }]]) {
    const from = h.log.length;
    await h.send({ ...job, id });
    const seq = h.msgs(from).filter((m) => m.type !== 'progress').map((m) => `${m.type}:${m.id}`);
    assert.deepEqual(seq, [`${job.type}:${id}`, `photoPalette:${id}`], `step ${id - 1}: the ${job.type} is followed by one photoPalette`);
    assert.deepEqual(h.of('photoPalette', id)[0].palette, p2.palette, `photoPalette ${id} is the same palette`);
  }
  assert.equal(h.of('error').length, 0);

  const h4 = harness();
  await h4.send(photo(1, 'harbour', 1024, 768));
  await h4.send({ type: 'render', id: 2, s: PHOTO_PAL });
  assert.deepEqual(p2.palette, h4.of('render', 2)[0].palette, 'the tile palette is the palette that choosing it prints with');
});

test('WRK-004 A new photo clears the print, sample and palette caches', async () => {
  const A = harness();
  const quietPhoto = async (h, m) => { const n = h.log.length; await h.send(m); assert.equal(h.log.length, n, `photo ${m.id} posts nothing`); };
  await quietPhoto(A, photo(1, 'harbour', 1024, 768));
  await A.send({ type: 'render', id: 2, s });
  await A.send({ type: 'render', id: 3, s: PHOTO_PAL });
  await quietPhoto(A, photo(4, 'fern', 1024, 768));
  await A.send({ type: 'render', id: 5, s });
  await A.send({ type: 'render', id: 6, s: PHOTO_PAL });
  await quietPhoto(A, photo(7, 'harbour', 768, 1024));
  await A.send({ type: 'render', id: 8, s });

  const B = harness();
  await quietPhoto(B, photo(1, 'fern', 1024, 768));
  await B.send({ type: 'render', id: 2, s });
  await B.send({ type: 'render', id: 3, s: PHOTO_PAL });

  const [a2] = A.of('render', 2), [a5] = A.of('render', 5), [a6] = A.of('render', 6), [a8] = A.of('render', 8);
  const [b2] = B.of('render', 2), [b3] = B.of('render', 3);
  assert.ok(sameBytes(a5.rgba, b2.rgba), 'A#5 rgba equals B#2 (the fern, not a cached harbour print)');
  assert.ok(sameBytes(a5.original, b2.original), 'A#5 original equals B#2');
  assert.ok(!sameBytes(a5.original, a2.original), 'A#5 original differs from A#2');
  assert.deepEqual(A.of('photoPalette', 5)[0]?.palette, B.of('photoPalette', 2)[0]?.palette, 'the photoPalette after A#5 equals the one after B#2');
  assert.deepEqual(a6.palette, b3.palette, 'A#6 palette equals B#3 (palette cache cleared)');
  assert.ok(sameBytes(a6.rgba, b3.rgba), 'A#6 rgba equals B#3');
  assert.deepEqual([a8.w, a8.h], [320, 427]);
});

test('WRK-005 Print-size cache per width, palette cache per algorithm and k', async () => {
  const c = ddCore(), n = { resize: 0, samplePixels: 0, kmeans: 0, medianCut: 0 }, targets = [];
  const spy = {
    ...c,
    resize: (...a) => { n.resize++; targets.push(`${a[3]}x${a[4]}`); return c.resize(...a); },
    samplePixels: (...a) => { n.samplePixels++; return c.samplePixels(...a); },
    kmeans: (...a) => { n.kmeans++; return c.kmeans(...a); },
    medianCut: (...a) => { n.medianCut++; return c.medianCut(...a); },
  };
  const h = harness(spy);
  const r5 = { ...s, width: 480, palette: 'photo', colors: null }, r7 = { ...r5, photoAlgo: 'median' };
  const counts = {};
  const steps = [[1, photo(1, 'harbour', 1024, 768)], [2, { type: 'render', s }], [3, { type: 'render', s: { ...s, method: 'bayer4' } }], [4, { type: 'render', s: { ...s, width: 480 } }],
    [5, { type: 'render', s: r5 }], [6, { type: 'render', s: { ...r5, photoK: 8 } }], [7, { type: 'render', s: r7 }], [8, { type: 'render', s: r5 }],
    [9, { type: 'render', s: r7 }], [10, { type: 'render', s }], [11, photo(11, 'fern', 1024, 768)], [12, { type: 'render', s: r5 }]];
  for (const [id, m] of steps) {
    await h.send({ ...m, id });
    counts[id] = { ...n, targets: [...targets] };
  }
  assert.equal(h.of('error').length, 0);
  assert.deepEqual([counts[3].resize, counts[3].targets], [1, ['320x240']], 'resize: 1 after render 3 (320×240)');
  assert.deepEqual([counts[4].resize, counts[4].targets[1]], [2, '480x360'], 'resize: 2 after render 4 (480×360)');
  assert.equal(counts[9].resize, 2, 'resize: still 2 after render 9');
  assert.equal(counts[12].resize - counts[11].resize, 1, 'render 12 adds exactly 1 resize');
  assert.equal(counts[12].targets.at(-1), '480x360', 'render 12 resizes to 480×360');
  assert.deepEqual([2, 5, 6, 8, 12].map((i) => counts[i].kmeans), [1, 1, 2, 2, 3], 'kmeans after 2, 5, 6, 8, 12');
  assert.deepEqual([counts[7].medianCut, counts[9].medianCut], [1, 1], 'medianCut after 7 and 9');
  assert.deepEqual([counts[10].samplePixels, counts[12].samplePixels], [1, 2], 'samplePixels after 10 and 12');
  assert.ok(sameBytes(h.of('render', 10)[0].rgba, h.of('render', 2)[0].rgba), 'render 10 equals render 2');
});

test('WRK-006 Contact sheet: six frames in order, each equal to a single render', async () => {
  const A = harness();
  await A.send(photo(1, 'harbour', 1024, 768));
  await A.send({ type: 'sheet', id: 2, s });
  const sheets = A.log.filter((e) => e.m.type === 'sheet');
  assert.equal(sheets.length, 1, 'one sheet message');
  const [{ m: sh, transfer }] = sheets;
  assert.deepEqual([sh.id, sh.w, sh.h], [2, 320, 240]);
  const ORDER = ['threshold', 'bayer4', 'bayer8', 'blue', 'fs', 'atkinson'];
  assert.deepEqual(sh.frames.map((f) => f.method), ORDER);
  const after = A.msgs(A.log.indexOf(sheets[0]) + 1).filter((m) => m.type !== 'progress');
  assert.deepEqual(after.map((m) => `${m.type}:${m.id}`), ['photoPalette:2'], 'then one photoPalette id 2');

  const B = harness();
  await B.send(photo(1, 'harbour', 1024, 768));
  for (const [i, method] of ORDER.entries()) await B.send({ type: 'render', id: 2 + i, s: { ...s, method } });
  sh.frames.forEach((f, i) => {
    assert.equal(f.rgba.length, 307200, `${f.method}: 307,200 bytes`);
    assert.ok(sameBytes(f.rgba, B.of('render', 2 + i)[0].rgba), `${f.method}: frame equals a single render`);
    assert.ok(Number.isFinite(f.ms) && f.ms >= 0, `${f.method}: ms ${f.ms}`);
  });
  assert.ok(sameBytes(sh.original, B.of('render', 2)[0].original), 'original equals a render\'s original');
  for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) assert.ok(!sameBytes(sh.frames[i].rgba, sh.frames[j].rgba), `${ORDER[i]} and ${ORDER[j]} differ`);
  const sum = sh.frames.reduce((p, f) => p + f.ms, 0);
  assert.ok(sum <= sh.ms + 1, `sum of frame ms ${sum} <= sheet ms ${sh.ms} + 1`);
  assert.deepEqual(sh.palette, BIT1);
  assert.ok(Array.isArray(transfer) && transfer.length === 7 && transfer.every((b) => b instanceof ArrayBuffer), 'transfer is 7 ArrayBuffers');
  const want = [sh.original.buffer, ...sh.frames.map((f) => f.rgba.buffer)];
  assert.equal(new Set(transfer).size, 7, 'seven distinct buffers');
  assert.ok(want.every((b) => transfer.includes(b)), 'original.buffer and every frame\'s rgba.buffer are transferred');
});

test('WRK-007 Sheet progress is monotonic, paced, and counts frames finished', async () => {
  const run = async (st) => {
    const c = ddCore(), n = { started: 0, finished: 0 };
    const spy = { ...c, dither: async (...a) => { n.started++; try { return await c.dither(...a); } finally { n.finished++; } } };
    const h = harness(spy, (e) => { if (e.m.type === 'progress') e.at = { ...n }; });
    await h.send(photo(1, 'harbour', 2048, 1536));
    await h.send({ type: 'sheet', id: 2, s: st });
    const end = h.log.findIndex((e) => e.m.type === 'sheet');
    assert.ok(end > 0, 'the sheet answered');
    return h.log.slice(0, end).filter((e) => e.m.type === 'progress');
  };
  const check = (prog, label) => {
    let lastF = -Infinity, lastT = -Infinity, lastDone = -Infinity;
    for (const e of prog) {
      const { m } = e;
      assert.equal(m.id, 2, `${label}: progress id`);
      assert.ok(m.f >= 0 && m.f <= 1 && m.f >= lastF, `${label}: f ${m.f} after ${lastF}`);
      assert.ok(e.t - lastT >= 24, `${label}: progress ${(e.t - lastT).toFixed(1)} ms after the previous one`);
      if (e.at.started === 0) assert.ok(m.done === undefined || m.done === 0, `${label}: palette-phase done ${m.done}`);
      else {
        assert.equal(m.done, e.at.finished, `${label}: done ${m.done} = dither calls finished ${e.at.finished}`);
        assert.ok(Number.isInteger(m.done) && m.done >= 0 && m.done <= 5 && m.done >= lastDone, `${label}: done ${m.done} after ${lastDone}`);
        lastDone = m.done;
      }
      lastF = m.f; lastT = e.t;
    }
  };
  const p1 = await run({ ...s, width: 640, palette: 'photo', colors: null, photoK: 32 });
  assert.ok(p1.some((e) => e.at.started === 0), 'precondition: at least 1 progress in the palette phase');
  assert.ok(p1.length >= 6, `precondition: at least 6 progress messages, got ${p1.length}`);
  check(p1, 'step 1');
  const p2 = await run({ ...s, width: 640 });
  // No palette phase: started >= 1 on every progress (how many frames finish before the first 25 ms tick depends on the
  // machine). The length check only keeps that from passing on an empty list (4 to 9 messages measured).
  assert.ok(p2.length > 0, 'step 2: precondition, the sheet posted progress');
  assert.ok(p2.every((e) => e.at.started >= 1), `step 2: no palette phase (first progress posted with started = ${p2[0].at.started})`);
  check(p2, 'step 2');
});

test('WRK-008 The newest render or sheet wins; the older one never answers', async () => {
  for (const [A, B] of [['render', 'render'], ['render', 'sheet'], ['sheet', 'render'], ['sheet', 'sheet']]) {
    const label = `(${A}, ${B})`, h = harness();
    await h.send(photo(1, 'harbour', 2048, 1536));
    const first = h.send({ type: A, id: 2, s: { ...s, width: 1024 } });
    await sleep(30);
    h.mark();
    const second = h.send({ type: B, id: 3, s: { ...s, width: 128 } });
    await Promise.all([first, second]);
    assert.ok(h.beforeMark().some((m) => m.type === 'progress' && m.id === 2), `${label}: precondition, a progress id 2 before the marker`);
    assert.deepEqual(h.afterMark().filter((m) => m.id === 2).map((m) => m.type), [], `${label}: nothing with id 2 after the marker`);
    assert.equal(h.msgs().filter((m) => (m.type === 'render' || m.type === 'sheet') && m.id === 2).length, 0, `${label}: no render or sheet id 2`);
    assert.equal(h.of('error').length, 0, `${label}: no errors`);
    const replies = h.of(B, 3);
    assert.equal(replies.length, 1, `${label}: one ${B} id 3`);
    assert.deepEqual([replies[0].w, replies[0].h], [128, 96]);
  }
});

test('WRK-009 A photo arriving mid-render, mid-sheet or mid-palette', async () => {
  for (const J of ['render', 'sheet']) {
    const h = harness();
    await h.send(photo(1, 'harbour', 1024, 768));
    const fern = photo(3, 'fern', 1024, 768);
    const first = h.send({ type: J, id: 2, s: { ...s, width: 1024 } });
    await sleep(30);
    h.mark();
    await h.send(fern);
    await first;
    await h.send({ type: J, id: 4, s });
    assert.ok(h.beforeMark().some((m) => m.id === 2), `(${J}): precondition, job 2 was running at the marker`);
    assert.deepEqual(h.afterMark().filter((m) => m.id === 2).map((m) => m.type), [], `(${J}): nothing with id 2 after the marker`);
    assert.equal(h.of(J, 2).length, 0, `(${J}): no ${J} id 2`);
    assert.equal(h.of('error').length, 0, `(${J}): no errors`);
    const [got] = h.of(J, 4);
    const f = harness();
    await f.send(photo(1, 'fern', 1024, 768));
    await f.send({ type: J, id: 2, s });
    const [want] = f.of(J, 2);
    if (J === 'render') assert.ok(sameBytes(got.rgba, want.rgba), '(render): id 4 equals the fresh fern render');
    else got.frames.forEach((fr, i) => assert.ok(sameBytes(fr.rgba, want.frames[i].rgba), `(sheet): ${fr.method} frame equals the fresh fern sheet`));
    assert.ok(sameBytes(got.original, want.original), `(${J}): original equals the fresh fern one`);
  }

  // (c) mid-palette
  const c = ddCore();
  let h;
  const spy = { ...c, kmeans: async (...a) => { h.log.push({ kmeans: 'start' }); try { return await c.kmeans(...a); } finally { h.log.push({ kmeans: 'end' }); } } };
  h = harness(spy);
  const st = { ...s, palette: 'photo', colors: null, photoK: 32 };
  await h.send(photo(1, 'harbour', 2048, 1536));
  const fern = photo(3, 'fern', 2048, 1536);
  const first = h.send({ type: 'render', id: 2, s: st });
  await sleep(30);
  h.mark();
  await h.send(fern);
  await first;
  const iStart = h.log.findIndex((e) => e.kmeans === 'start'), iMark = h.log.findIndex((e) => e.marker), iEnd = h.log.findIndex((e) => e.kmeans === 'end');
  assert.ok(iStart >= 0 && iStart < iMark && iMark < iEnd, `(c) precondition: the marker (${iMark}) falls between kmeans start (${iStart}) and end (${iEnd})`);
  await h.send({ type: 'render', id: 4, s: st });
  assert.deepEqual(h.afterMark().filter((m) => (m.type === 'render' || m.type === 'photoPalette') && m.id === 2).length, 0, '(c) no render or photoPalette id 2 after the marker');
  assert.equal(h.of('error').length, 0, '(c) no errors');
  const [got] = h.of('render', 4);
  const f = harness();
  await f.send(photo(1, 'fern', 2048, 1536));
  await f.send({ type: 'render', id: 2, s: st });
  const [want] = f.of('render', 2);
  assert.deepEqual(got.palette, want.palette, '(c) render 4 palette equals the fresh fern palette');
  assert.ok(sameBytes(got.rgba, want.rgba), '(c) render 4 equals the fresh fern render');
});

test('WRK-010 Export reply and PNG bytes match the preview', async () => {
  const h = harness();
  await h.send(photo(1, 'harbour', 1024, 768));
  await h.send({ type: 'render', id: 2, s });
  await h.send({ type: 'export', id: 3, s, scale: 4 });
  const exports = h.of('export');
  assert.equal(exports.length, 1, 'one export message');
  const [x] = exports;
  assert.equal(x.id, 3);
  assert.ok(x.blob instanceof Blob, 'blob is a Blob');
  assert.equal(x.blob.type, 'image/png');
  assert.deepEqual([x.w, x.h, x.colours, x.depth], [1280, 960, 2, 1]);
  const buf = await pngBytes(x), png = parsePng(buf);
  assert.deepEqual(png.sig, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.deepEqual([png.W, png.H, png.depth, png.colourType, png.interlace], [1280, 960, 1, 3, 0]);
  assert.deepEqual([...png.plte], [0x0e, 0x0d, 0x0c, 0xf4, 0xf1, 0xea]);
  assert.deepEqual(png.last12, [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  for (const c of png.chunks) assert.equal(c.crc, c.ref, `${c.type} CRC`);
  assert.equal(png.raw.length, 154560, 'inflated IDAT is 960 × 161 bytes');
  const { idx, filters } = unpack(png.raw, 1280, 960, 1);
  assert.deepEqual([...filters], [0], 'filter byte 0 on every row');
  const [r] = h.of('render', 2), small = indicesOf(r.rgba, r.palette);
  assert.ok(isScaled(idx, 1280, 960, small, 320, 4), 'the indices are the preview\'s, each dot 4×4');
  assert.ok(x.blob.size <= 10240, `blob ${x.blob.size} bytes <= 10,240`);

  const DEPTH = { 2: 1, 3: 2, 4: 2, 5: 4, 16: 4, 17: 8 };
  for (const n of [2, 3, 4, 5, 16, 17]) {
    const greys = Array.from({ length: n }, (_, i) => { const v = Math.round((255 * i) / (n - 1)); return [v, v, v]; });
    await h.send({ type: 'export', id: 10 + n, s: { ...s, colors: greys }, scale: 1 });
    const [e] = h.of('export', 10 + n);
    assert.ok(e, `export ${10 + n} answered`);
    assert.deepEqual([e.colours, e.depth], [n, DEPTH[n]], `${n} greys`);
    const p = parsePng(await pngBytes(e));
    assert.equal(p.depth, DEPTH[n], `${n} greys: IHDR depth`);
    assert.equal(p.plte.length, 3 * n, `${n} greys: PLTE length`);
  }
  assert.equal(h.of('error').length, 0);
});

test('WRK-011 Export cache: a scale change only re-encodes (D18)', async () => {
  const c = ddCore(), n = { dither: 0, encodePng: 0 };
  const spy = { ...c, dither: (...a) => { n.dither++; return c.dither(...a); }, encodePng: (...a) => { n.encodePng++; return c.encodePng(...a); } };
  const h = harness(spy);
  await h.send(photo(1, 'harbour', 1024, 768));
  const counts = {};
  for (const [id, st, scale] of [[2, s, 1], [3, s, 4], [4, s, 8], [5, { ...s, method: 'atkinson' }, 1], [6, s, 1]]) {
    await h.send({ type: 'export', id, s: st, scale });
    counts[id] = { ...n };
  }
  assert.equal(h.of('error').length, 0);
  assert.deepEqual([2, 3, 4, 5].map((i) => counts[i].dither), [1, 1, 1, 2], 'dither calls after ids 2, 3, 4, 5');
  assert.equal(counts[6].encodePng, h.of('export').length, 'encodePng calls = exports answered');
  assert.equal(counts[6].encodePng, 5, '5 encodes after id 6');
  const [x2, x3, x4, x5, x6] = [2, 3, 4, 5, 6].map((i) => h.of('export', i)[0]);
  assert.deepEqual([[x2.w, x2.h], [x3.w, x3.h], [x4.w, x4.h]], [[320, 240], [1280, 960], [2560, 1920]]);
  const p2 = parsePng(await pngBytes(x2)), p3 = parsePng(await pngBytes(x3));
  assert.ok(isScaled(unpack(p3.raw, 1280, 960, 1).idx, 1280, 960, unpack(p2.raw, 320, 240, 1).idx, 320, 4), '×4 indices are the ×1 indices, each 4×4');
  const b2 = await pngBytes(x2);
  assert.ok(!b2.equals(await pngBytes(x5)), 'id 5 PNG differs from id 2');
  assert.ok(b2.equals(await pngBytes(x6)), 'id 6 PNG equals id 2');
});

test('WRK-012 Exports over 16,777,216 px are refused; the exact limit is allowed (D18)', async () => {
  const h = harness();
  await h.send({ type: 'photo', id: 1, w: 1024, h: 1024, rgba: flat(1024, 1024).buffer });
  await h.send({ type: 'export', id: 2, s: { ...s, width: 1024 }, scale: 4 });
  const [x2] = h.of('export', 2);
  assert.ok(x2, 'id 2 (exactly 16,777,216 px) is allowed');
  assert.deepEqual([x2.w, x2.h], [4096, 4096]);
  await h.send({ type: 'photo', id: 3, w: 1025, h: 1024, rgba: flat(1025, 1024).buffer });
  await h.send({ type: 'export', id: 4, s: { ...s, width: 1025 }, scale: 4 });
  assert.equal(h.of('export', 4).length, 0, 'no export id 4 (16,793,600 px)');
  const errs = h.of('error', 4);
  assert.equal(errs.length, 1, 'exactly one error id 4');
  assert.deepEqual(Object.keys(errs[0]).sort(), ['id', 'job', 'message', 'type']);
  assert.equal(errs[0].job, 'export');
  assert.ok(typeof errs[0].message === 'string' && errs[0].message.length > 0, 'non-empty message');
  assert.match(errs[0].message, /16\.7 MP|too big/i, 'proposed: the message names the limit');
  await h.send({ type: 'export', id: 5, s: { ...s, width: 1025 }, scale: 2 });
  const [x5] = h.of('export', 5);
  assert.ok(x5, 'the worker keeps serving after a refusal');
  assert.deepEqual([x5.w, x5.h], [2050, 2048]);
});

test('WRK-013 The newest export wins; previews and exports never cancel each other (D18)', async () => {
  const run = async (a, b) => {
    const h = harness();
    await h.send(photo(1, 'harbour', 2048, 1536));
    const first = h.send(a);
    await sleep(30);
    await Promise.all([first, h.send(b)]);
    return h;
  };
  const fresh = async (m) => { const f = harness(); await f.send(photo(1, 'harbour', 2048, 1536)); await f.send(m); return f.of(m.type, m.id)[0]; };
  const samePng = async (x, y) => (await pngBytes(x)).equals(await pngBytes(y));
  const W1024 = { ...s, width: 1024 };

  const ha = await run({ type: 'export', id: 2, s: W1024, scale: 1 }, { type: 'export', id: 3, s, scale: 1 });
  assert.deepEqual(ha.msgs().filter((m) => m.type === 'export' || m.type === 'error').map((m) => `${m.type}:${m.id}`), ['export:3'], '(a) only export 3 answers');
  const a3 = ha.of('export', 3)[0];
  assert.deepEqual([a3.w, a3.h], [320, 240]);
  assert.ok(await samePng(a3, await fresh({ type: 'export', id: 3, s, scale: 1 })), '(a) export 3 equals a fresh export');

  const hb = await run({ type: 'export', id: 4, s: W1024, scale: 1 }, { type: 'render', id: 5, s });
  const [b5] = hb.of('render', 5), [b4] = hb.of('export', 4);
  assert.ok(b5 && b4, `(b) both answer: render 5 ${!!b5}, export 4 ${!!b4}`);
  assert.deepEqual([b5.w, b5.h, b4.w, b4.h], [320, 240, 1024, 768]);
  const fb5 = await fresh({ type: 'render', id: 5, s });
  assert.ok(sameBytes(b5.rgba, fb5.rgba) && sameBytes(b5.original, fb5.original), '(b) render 5 equals a fresh render');
  assert.ok(await samePng(b4, await fresh({ type: 'export', id: 4, s: W1024, scale: 1 })), '(b) export 4 equals a fresh export');
  assert.equal(hb.of('error').length, 0);

  const hc = await run({ type: 'render', id: 6, s: W1024 }, { type: 'export', id: 7, s, scale: 1 });
  const [c6] = hc.of('render', 6), [c7] = hc.of('export', 7);
  assert.ok(c6 && c7, `(c) both answer: render 6 ${!!c6}, export 7 ${!!c7}`);
  assert.deepEqual([c6.w, c6.h, c7.w, c7.h], [1024, 768, 320, 240]);
  const fc6 = await fresh({ type: 'render', id: 6, s: W1024 });
  assert.ok(sameBytes(c6.rgba, fc6.rgba) && sameBytes(c6.original, fc6.original), '(c) render 6 equals a fresh render');
  assert.ok(await samePng(c7, await fresh({ type: 'export', id: 7, s, scale: 1 })), '(c) export 7 equals a fresh export');
  assert.equal(hc.of('error').length, 0);
});

test('WRK-014 A photo arriving mid-export, or after one', async () => {
  const freshPng = async (name, m) => { const f = harness(); await f.send(photo(1, name, 1024, 768)); await f.send(m); return pngBytes(f.of('export', m.id)[0]); };
  const W1024 = { ...s, width: 1024 };

  const h = harness();
  await h.send(photo(1, 'harbour', 1024, 768));
  const fern = photo(3, 'fern', 1024, 768);
  const first = h.send({ type: 'export', id: 2, s: W1024, scale: 1 });
  await sleep(30);
  h.mark();
  await h.send(fern);
  await first;
  await h.send({ type: 'export', id: 4, s: W1024, scale: 1 });
  assert.equal(h.of('error', 2).length, 0, '(a) no error id 2');
  const a2 = h.of('export', 2)[0], a4 = h.of('export', 4)[0];
  assert.ok(a4, '(a) export 4 answered');
  const a4png = await pngBytes(a4);
  if (a2) assert.ok((await pngBytes(a2)).equals(await freshPng('harbour', { type: 'export', id: 2, s: W1024, scale: 1 })), '(a) a late export 2 is the harbour, never fern or a mix');
  assert.ok(a4png.equals(await freshPng('fern', { type: 'export', id: 4, s: W1024, scale: 1 })), '(a) export 4 is the fern');

  const hb = harness();
  await hb.send(photo(1, 'harbour', 1024, 768));
  await hb.send({ type: 'export', id: 2, s, scale: 1 });
  await hb.send(photo(3, 'fern', 1024, 768));
  await hb.send({ type: 'export', id: 4, s, scale: 1 });
  const [b2, b4] = [hb.of('export', 2)[0], hb.of('export', 4)[0]];
  assert.ok(b2 && b4, '(b) both exports answered');
  const b4png = await pngBytes(b4);
  assert.ok(b4png.equals(await freshPng('fern', { type: 'export', id: 4, s, scale: 1 })), '(b) export 4 is the fern');
  assert.ok(!b4png.equals(await pngBytes(b2)), '(b) export 4 differs from export 2');
});

test('WRK-015 A job that throws posts an error, and the worker carries on', async () => {
  const c = ddCore();
  let arm = null;
  const spy = { ...c, dither: async (...a) => { if (arm !== null) throw arm; return c.dither(...a); } };
  const h = harness(spy);
  await h.send({ type: 'render', id: 1, s });
  await h.send({ type: 'sheet', id: 2, s });
  await h.send({ type: 'export', id: 3, s, scale: 1 });
  const step1 = h.msgs();
  assert.equal(step1.length, 3, `step 1: exactly three messages, got ${JSON.stringify(step1)}`);
  [[1, 'render'], [2, 'sheet'], [3, 'export']].forEach(([id, job], i) => {
    const m = step1[i];
    assert.deepEqual(Object.keys(m).sort(), ['id', 'job', 'message', 'type'], `step 1 #${i + 1}: keys`);
    assert.deepEqual([m.type, m.id, m.job], ['error', id, job]);
    assert.ok(typeof m.message === 'string' && m.message.length > 0, `step 1 #${i + 1}: non-empty message`);
  });

  await h.send(photo(4, 'harbour', 1024, 768));
  arm = new Error('boom');
  let from = h.log.length;
  await h.send({ type: 'render', id: 5, s });
  assert.deepEqual(h.msgs(from).filter((m) => m.type === 'error'), [{ type: 'error', id: 5, job: 'render', message: 'boom' }]);
  assert.equal(h.msgs(from).filter((m) => m.type === 'render').length, 0, 'step 2: no render');

  arm = 'boom2';
  from = h.log.length;
  await h.send({ type: 'sheet', id: 6, s });
  assert.deepEqual(h.msgs(from).filter((m) => m.type === 'error'), [{ type: 'error', id: 6, job: 'sheet', message: 'boom2' }]);

  arm = null;
  await h.send({ type: 'render', id: 7, s });
  const [r7] = h.of('render', 7);
  assert.ok(r7, 'step 4: a normal render id 7');
  assert.deepEqual([r7.w, r7.h], [320, 240]);
});
