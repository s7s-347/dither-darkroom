// ALG-030 to ALG-041 (TEST_PLAN §4.1): resize, exposure, sampling, k-means, median cut and toRgba.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mulberry32, seedOf, seedTag, int, LINREF, oklabRef, R16, BW, flat } from './alg-ref.mjs';

const require = createRequire(import.meta.url);
const core = require('../src/js/core.js')();

const close = (got, want, tol, msg = '') => assert.ok(Math.abs(got - want) <= tol, `${msg} expected ${want} ± ${tol}, got ${got}`);
/** An RGBA image from a list of [r, g, b] pixels, opaque. */
const pixels = (list) => Uint8ClampedArray.from(list.flatMap(([r, g, b]) => [r, g, b, 255]));
const repeat = (n, c) => Array.from({ length: n }, () => c);

test('ALG-030 Resize is an area average in linear light', () => {
  const checker = pixels([[0, 0, 0], [255, 255, 255], [255, 255, 255], [0, 0, 0]]);
  assert.deepEqual([...core.resize(checker, 2, 2, 1, 1)], [188, 188, 188, 255]);
  const same = core.resize(checker, 2, 2, 2, 2);
  assert.deepEqual([...same], [...checker]);
  assert.notEqual(same, checker, 'identity returns a new array');
  for (let v = 0; v < 256; v++) {
    const out = core.resize(flat(10, 7, v), 10, 7, 3, 2);
    assert.equal(out.length, 3 * 2 * 4);
    assert.ok(out.every((c, i) => c === (i % 4 === 3 ? 255 : v)), `flat ${v} → ${[...out.subarray(0, 4)]}`);
  }
  assert.deepEqual([...core.resize(pixels([[0, 0, 0], [255, 255, 255], [0, 0, 0]]), 3, 1, 2, 1)], [156, 156, 156, 255, 156, 156, 156, 255]);
});

const S31 = seedOf(3);
test(`ALG-031 Resize preserves the mean light (${seedTag(3)})`, (t) => {
  const rnd = mulberry32(S31), mean = (a, c) => { let s = 0; for (let i = c; i < a.length; i += 4) s += LINREF[a[i]]; return s / (a.length / 4); };
  let worst = 0, copies = 0;
  for (let k = 0; k < 200; k++) {
    const sw = int(rnd, 1, 64), sh = int(rnd, 1, 64), dw = int(rnd, 1, sw), dh = int(rnd, 1, sh);
    const src = Uint8ClampedArray.from({ length: sw * sh * 4 }, (_, i) => (i % 4 === 3 ? 255 : int(rnd, 0, 255)));
    const out = core.resize(src, sw, sh, dw, dh), tag = `case ${k}: ${sw}×${sh} → ${dw}×${dh}`;
    assert.equal(out.length, dw * dh * 4, tag);
    for (let i = 3; i < out.length; i += 4) assert.equal(out[i], 255, `${tag}: alpha`);
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(mean(out, c) - mean(src, c));
      worst = Math.max(worst, d);
      assert.ok(d <= 0.0045, `${tag}: channel ${c} mean moved by ${d}`);
    }
    if (dw === sw && dh === sh) { copies++; assert.deepEqual([...out], [...src], `${tag}: exact copy`); }
  }
  t.diagnostic(`ALG-031 worst mean shift ${worst.toFixed(5)}; ${copies} same-size cases`);
});

test('ALG-032 Exposure formulas', () => {
  const lut = (e, linear = false) => core.exposureLut(e, linear), E = 1e-5;
  const id = lut({}), idLin = lut({}, true);
  for (let i = 0; i < 256; i++) { close(id[i], i / 255, 1e-6, `{} [${i}]`); close(idLin[i], LINREF[i], 1e-6, `{} linear [${i}]`); }
  close(lut({ brightness: 100 })[0], 0.5, E, 'b+100 [0]');
  close(lut({ brightness: 100 }, true)[0], 0.21404, E, 'b+100 linear [0]');
  close(lut({ brightness: 100 })[255], 1, E, 'b+100 [255]');
  close(lut({ brightness: -100 })[255], 0.5, E, 'b−100 [255]');
  close(lut({ brightness: -100 })[0], 0, E, 'b−100 [0]');
  close(lut({ contrast: 25 })[191], 0.99804, E, 'c+25 [191]');
  close(lut({ contrast: 25 })[64], 0.00196, E, 'c+25 [64]');
  close(lut({ contrast: 100 })[128], 0.5098, E, 'c+100 [128]');
  close(lut({ contrast: -50 })[0], 0.25, E, 'c−50 [0]');
  close(lut({ contrast: -50 })[255], 0.75, E, 'c−50 [255]');
  lut({ contrast: -100 }).forEach((v, i) => close(v, 0.5, E, `c−100 [${i}]`));
  lut({ contrast: -100 }, true).forEach((v, i) => close(v, 0.21404, E, `c−100 linear [${i}]`));
  close(lut({ midtones: 50 })[64], 0.50098, E, 'm+50 [64]');
  close(lut({ midtones: -100 })[128], 0.06349, E, 'm−100 [128]');
  for (let m = -100; m <= 100; m++) {
    const l = lut({ midtones: m });
    assert.equal(l[0], 0, `m ${m} [0]`);
    assert.equal(l[255], 1, `m ${m} [255]`);
  }
  close(lut({ brightness: 20, contrast: 25, midtones: 50 })[102], 0.70711, E, 'combined [102]');
  close(lut({ brightness: 20, contrast: 25, midtones: 50 }, true)[102], 0.45818, E, 'combined linear [102]');
});

test('ALG-033 Exposure is monotone and stays in 0..1', () => {
  const V = [-100, -50, -1, 0, 1, 50, 100];
  for (const linear of [true, false]) {
    const L = V.map((b) => V.map((c) => V.map((m) => core.exposureLut({ brightness: b, contrast: c, midtones: m }, linear))));
    V.forEach((b, bi) => V.forEach((c, ci) => V.forEach((m, mi) => {
      const l = L[bi][ci][mi], tag = `linear ${linear} b ${b} c ${c} m ${m}`;
      assert.ok(l instanceof Float32Array && l.length === 256, tag);
      for (let i = 0; i < 256; i++) {
        assert.ok(l[i] >= 0 && l[i] <= 1, `${tag} [${i}] = ${l[i]}`);
        if (i) assert.ok(l[i] >= l[i - 1], `${tag}: decreases at ${i}`);
        if (bi) assert.ok(l[i] >= L[bi - 1][ci][mi][i], `${tag}: [${i}] drops as brightness grows`);
        if (mi) assert.ok(l[i] >= L[bi][ci][mi - 1][i], `${tag}: [${i}] drops as midtones grows`);
      }
    })));
  }
});

test('ALG-034 Exposure applies per channel before dithering (D11)', async () => {
  const l = core.exposureLut({ midtones: 50 }, false);
  [[200, 0.88561], [100, 0.62622], [50, 0.44281]].forEach(([i, v]) => close(l[i], v, 1e-5, `(a) [${i}]`));
  const px = pixels([[200, 100, 50]]), pal = [[226, 160, 113], [200, 100, 50]];
  const th = async (midtones) => (await core.dither(px, 1, 1, pal, { method: 'threshold', perceptual: false, linear: false, midtones }))[0];
  assert.equal(await th(50), 0, '(b) midtones 50');
  assert.equal(await th(0), 1, '(b) midtones 0');
  const harbour = core.makeSample('harbour', 4, 4);
  const c = (perceptual) => core.dither(harbour, 4, 4, BW, { method: 'threshold', contrast: -100, perceptual });
  assert.ok((await c(true)).every((i) => i === 1), '(c) Perceptual: all 1');
  assert.ok((await c(false)).every((i) => i === 0), '(c) RGB: all 0');
  const d = await core.dither(flat(8, 8, 0), 8, 8, BW, { method: 'bayer8', brightness: 100 });
  assert.equal(d.reduce((a, v) => a + v, 0), 14, '(d) white dots');
});

const sampleCount = (w, h) => {
  const s = core.samplePixels(new Uint8ClampedArray(w * h * 4), w, h);
  assert.ok(s instanceof Float32Array && s.length % 3 === 0, `${w}×${h}: a Float32Array of 3n`);
  return s.length / 3;
};

test('ALG-035 (A) samplePixels takes about 50,000 pixels', () => {
  for (const [w, h] of [[2048, 1536], [2048, 2048], [1024, 768]]) {
    const n = sampleCount(w, h);
    assert.ok(n >= 47000 && n <= 53000, `${w}×${h}: ${n} samples`);
  }
  assert.equal(sampleCount(223, 224), 49952);
  assert.equal(sampleCount(300, 1), 300);
  const s = core.samplePixels(pixels([[255, 255, 255], [255, 0, 0]]), 2, 1);
  assert.ok(s instanceof Float32Array && s.length === 6, 'a Float32Array of 3n');
  [1, 0, 0, 0.62796, 0.22486, 0.12585].forEach((v, i) => close(s[i], v, 1e-4, `2×1 [${i}]`));
});

test('ALG-035 (B) samplePixels on 316 × 316 takes 47,000–53,000 pixels (row open, §5.4 #12)', () => {
  const n = sampleCount(316, 316);
  assert.ok(n >= 47000 && n <= 53000, `316×316 (99,856 px): ${n} samples`);
});

const threeColours = () => pixels([...repeat(100, [200, 30, 30]), ...repeat(100, [20, 20, 20]), ...repeat(100, [240, 240, 230])]);
const blackWhite = (n) => pixels([...repeat(n, [0, 0, 0]), ...repeat(n, [255, 255, 255])]);

test('ALG-036 k-means: clusters, order, seed, OKLab mean', async () => {
  const s = core.samplePixels(threeColours(), 300, 1), want = [[20, 20, 20], [200, 30, 30], [240, 240, 230]];
  const k3 = await core.kmeans(s, 3);
  assert.deepEqual(k3, want);
  assert.deepEqual(await core.kmeans(s, 8), want, 'k = 8 gives the 3 that exist');
  assert.deepEqual(await core.kmeans(s, 3), k3, 'seeded: the same palette again');
  assert.deepEqual(await core.kmeans(core.samplePixels(blackWhite(50), 100, 1), 1), [[99, 99, 99]]);
  assert.equal((await core.kmeans(core.samplePixels(pixels([[90, 60, 30]]), 1, 1), 6)).length, 1, '1×1 gives 1 colour');
});

test('ALG-037 k-means rounds, tick and cancel', async () => {
  const s = core.samplePixels(threeColours(), 300, 1), ticks = [];
  await core.kmeans(s, 3, (f) => { ticks.push(f); });
  assert.equal(ticks.length, 1, `(a) ${ticks.length} tick calls`);
  assert.ok(ticks[0] > 0 && ticks[0] <= 1, `(a) tick ${ticks[0]}`);
  const h = core.samplePixels(core.makeSample('harbour', 256, 192), 256, 192), hs = [];
  const plain = await core.kmeans(h, 32, (f) => { hs.push(f); });
  assert.ok(hs.length >= 1 && hs.length <= 24, `(b) ${hs.length} rounds`);
  hs.forEach((f, i) => assert.ok(f > 0 && f <= 1 && (i === 0 || f > hs[i - 1]), `(b) tick ${i}: ${f}`));
  await assert.rejects(core.kmeans(s, 3, () => { throw new Error('cancelled'); }), /cancelled/, '(c)');
  let calls = 0;
  const t0 = performance.now();
  const slow = await core.kmeans(h, 32, () => { calls++; return new Promise((r) => setTimeout(r, 20)); });
  const ms = performance.now() - t0;
  assert.ok(ms >= 20 * calls, `(d) ${ms.toFixed(1)} ms for ${calls} ticks`);
  assert.deepEqual(slow, await core.kmeans(h, 32), '(d) same palette without a tick');
  assert.deepEqual(plain, slow, '(d) and with the recording tick');
});

const S38 = seedOf(11);
test(`ALG-038 Photo palettes: invariants for k-means and median cut (${seedTag(11)})`, async () => {
  const rnd = mulberry32(S38), L = ([r, g, b]) => oklabRef(LINREF[r], LINREF[g], LINREF[b])[0];
  const check = (pal, k, D, tag) => {
    assert.ok(pal.length >= 1 && pal.length <= Math.min(k, D), `${tag}: ${pal.length} colours for k ${k}, D ${D}`);
    assert.ok(pal.every((c) => c.length === 3 && c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)), `${tag}: bytes`);
    assert.equal(new Set(pal.map(String)).size, pal.length, `${tag}: duplicate entries`);
    for (let i = 1; i < pal.length; i++) assert.ok(L(pal[i]) >= L(pal[i - 1]) - 0.005, `${tag}: L drops from ${pal[i - 1]} to ${pal[i]}`);
  };
  for (let c = 0; c < 100; c++) {
    const w = int(rnd, 1, 64), h = int(rnd, 1, 64), D = int(rnd, 1, 40), k = int(rnd, 2, 32), seen = new Set(), cols = [];
    while (cols.length < D) { const col = [int(rnd, 0, 255), int(rnd, 0, 255), int(rnd, 0, 255)]; if (!seen.has(String(col))) { seen.add(String(col)); cols.push(col); } }
    const img = pixels(Array.from({ length: w * h }, () => cols[int(rnd, 0, D - 1)]));
    const tag = `case ${c} (${w}×${h}, D ${D}, k ${k})`;
    const km = await core.kmeans(core.samplePixels(img, w, h), k), mc = core.medianCut(core.samplePixels(img, w, h), k);
    check(km, k, D, `${tag} k-means`);
    check(mc, k, D, `${tag} median cut`);
    assert.deepEqual(await core.kmeans(core.samplePixels(img, w, h), k), km, `${tag} k-means twice`);
    assert.deepEqual(core.medianCut(core.samplePixels(img, w, h), k), mc, `${tag} median cut twice`);
  }
});

test('ALG-039 Centres that round to one colour are listed once', async () => {
  const s = new Float32Array(300);
  for (let i = 0; i < 100; i++) s[i * 3] = i < 50 ? 0.5 : 0.5001;
  assert.deepEqual(await core.kmeans(s, 2), [[99, 99, 99]], 'k-means');
  assert.deepEqual(core.medianCut(s, 2), [[99, 99, 99]], 'median cut');
});

test('ALG-040 Median cut: widest box, box means, degenerate input', () => {
  const a = Float32Array.from([0.2, 0.2, 0.3, 0.3, 0.8, 0.8, 1, 1].flatMap((l) => [l, 0, 0]));
  const ra = core.medianCut(a, 3);
  assert.deepEqual(ra, [[34, 34, 34], [190, 190, 190], [255, 255, 255]], '(a)');
  const four = [[0, 0, 0], [255, 0, 0], [0, 0, 255], [255, 255, 255]];
  const rb = core.medianCut(core.samplePixels(pixels(Array.from({ length: 400 }, (_, i) => four[i % 4])), 400, 1), 4);
  assert.equal(rb.length, 4, `(b) ${JSON.stringify(rb)}`);
  const within = (p, q) => p.every((v, i) => Math.abs(v - q[i]) <= 1);
  for (const c of four) assert.ok(rb.some((p) => within(p, c)), `(b) missing ${c}: ${JSON.stringify(rb)}`);
  assert.equal(core.medianCut(core.samplePixels(flat(5, 5, 50), 5, 5), 4).length, 1, '(c)');
  assert.deepEqual(core.medianCut(core.samplePixels(blackWhite(2), 4, 1), 3), [[0, 0, 0], [255, 255, 255]], '(d)');
  assert.deepEqual(core.medianCut(core.samplePixels(blackWhite(50), 100, 1), 1), [[99, 99, 99]], '(e)');
  assert.deepEqual(core.medianCut(a, 3), ra, '(f)');
});

test('ALG-041 toRgba paints palette colours, opaque', async () => {
  assert.deepEqual([...core.toRgba(Uint8Array.of(1, 0), [[1, 2, 3], [4, 5, 6]])], [4, 5, 6, 255, 1, 2, 3, 255]);
  assert.equal(core.toRgba(new Uint8Array(0), [[1, 2, 3]]).length, 0);
  const idx = await core.dither(core.makeSample('gradient', 7, 5), 7, 5, R16, { method: 'fs' }), out = core.toRgba(idx, R16);
  assert.ok(out instanceof Uint8ClampedArray && out.length === 140, 'a Uint8ClampedArray of 140');
  idx.forEach((j, i) => assert.deepEqual([...out.subarray(i * 4, i * 4 + 4)], [...R16[j], 255], `pixel ${i}`));
});
