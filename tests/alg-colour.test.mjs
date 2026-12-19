// ALG-001 to ALG-010 (TEST_PLAN §4.1): transfer functions, LIN, OKLab, hex parsing, palettes, methods.
// Expected values come from the plan's Expected column; reference code lives in alg-ref.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mulberry32, seedOf, seedTag, LINREF, PAL_HEX } from './alg-ref.mjs';

const require = createRequire(import.meta.url);
const core = require('../src/js/core.js')();

const close = (got, want, tol, msg = '') => assert.ok(Math.abs(got - want) <= tol, `${msg} expected ${want} ± ${tol}, got ${got}`);
const HEX6 = /^#[0-9a-f]{6}$/;

test('ALG-001 sRGB transfer functions and the knee', () => {
  const s = (v) => core.srgbToLinear(v / 255);
  assert.equal(s(0), 0);
  close(s(10), 0.0030353, 1e-7, 'byte 10');
  close(s(11), 0.0033465, 1e-7, 'byte 11');
  close(s(117), 0.1779, 5e-5, 'byte 117');
  close(s(128), 0.2159, 5e-5, 'byte 128');
  close(s(188), 0.5029, 5e-5, 'byte 188');
  assert.equal(s(255), 1);
  const lo = core.srgbToLinear(0.04045 - 1e-9), hi = core.srgbToLinear(0.04045 + 1e-9);
  close(lo, 0.0031308, 1e-8, 'below the knee');
  close(hi, 0.0031308, 1e-8, 'above the knee');
  assert.ok(Math.abs(hi - lo) < 1e-8, `srgbToLinear jumps by ${hi - lo} at the knee`);
  const a = core.linearToSrgb(0.0031308 - 1e-10), b = core.linearToSrgb(0.0031308 + 1e-10);
  close(a, 0.04045, 2e-7, 'linearToSrgb below the knee');
  close(b, 0.04045, 2e-7, 'linearToSrgb above the knee');
  assert.ok(Math.abs(b - a) < 1e-7, `linearToSrgb jumps by ${b - a} at the knee`);
  close(core.linearToSrgb(0.0031308), 0.04045, 1e-6, 'linearToSrgb(0.0031308)');
  close(core.linearToSrgb(0.5), 0.73536, 1e-5, 'linearToSrgb(0.5)');
});

test('ALG-002 LIN table: 256 bytes to linear light', () => {
  const L = core.LIN;
  assert.ok(L instanceof Float32Array, 'Float32Array');
  assert.equal(L.length, 256);
  assert.equal(L[0], 0);
  assert.equal(L[255], 1);
  let maxStep = 0, at = -1;
  for (let i = 1; i < 256; i++) {
    assert.ok(L[i] > L[i - 1], `not strictly increasing at ${i}`);
    if (L[i] - L[i - 1] > maxStep) { maxStep = L[i] - L[i - 1]; at = i; }
  }
  for (let i = 0; i < 256; i++) close(L[i], LINREF[i], 1e-7, `LIN[${i}]`);
  for (let i = 0; i < 256; i++) assert.equal(Math.round(255 * core.linearToSrgb(L[i])), i, `round trip of byte ${i}`);
  close(L[255] - L[254], 0.0088979, 1e-6, 'LIN[255] − LIN[254]');
  assert.equal(at, 255, `largest step ends at ${at}`);
});

test('ALG-003 OKLab forward: reference values and out-parameter', () => {
  const want = [[[1, 0, 0], [0.62796, 0.22486, 0.12585]], [[0, 1, 0], [0.86644, -0.23389, 0.1795]], [[0, 0, 1], [0.45201, -0.03246, -0.31153]], [[1, 1, 1], [1, 0, 0]]];
  for (const [rgb, lab] of want) {
    const got = core.oklab(...rgb);
    lab.forEach((v, i) => close(got[i], v, 1e-4, `oklab(${rgb})[${i}]`));
  }
  assert.deepEqual([...core.oklab(0, 0, 0)], [0, 0, 0]);
  const L = core.LIN;
  close(core.oklab(L[14], L[13], L[12])[0], 0.1599, 1e-4, '#0e0d0c L');
  close(core.oklab(L[244], L[241], L[234])[0], 0.9585, 1e-4, '#f4f1ea L');
  const r = core.oklab(0.2, 0.5, 0.8);
  assert.ok(r instanceof Float32Array && r.length === 3, 'returns a Float32Array of 3');
  const buf = new Float32Array(6), ret = core.oklab(1, 1, 1, buf, 3);
  assert.equal(ret, buf, 'returns the out-parameter');
  [0, 0, 0, 1, 0, 0].forEach((v, i) => close(buf[i], v, 1e-4, `buf[${i}]`));
});

const S4 = seedOf(1);
test(`ALG-004 OKLab inverse round trip and grey axis (${seedTag(1)})`, () => {
  const rnd = mulberry32(S4);
  for (let k = 0; k < 10000; k++) {
    const v = [rnd(), rnd(), rnd()], back = core.oklabToLinear(...core.oklab(...v));
    for (let c = 0; c < 3; c++) if (!(Math.abs(back[c] - v[c]) <= 1e-5)) assert.fail(`draw ${k}: (${v}) came back as (${back})`);
  }
  let prev = -Infinity;
  for (let i = 0; i < 256; i++) {
    const [Lg, a, b] = core.oklab(core.LIN[i], core.LIN[i], core.LIN[i]);
    assert.ok(Math.abs(a) <= 1e-4 && Math.abs(b) <= 1e-4, `grey ${i}: a ${a}, b ${b}`);
    assert.ok(Lg > prev, `L does not increase at grey ${i}`);
    prev = Lg;
  }
  close(prev, 1, 1e-4, 'L(255)');
  core.oklabToLinear(0.5, 0, 0).forEach((v, i) => close(v, 0.125, 1e-6, `oklabToLinear(0.5,0,0)[${i}]`));
});

test('ALG-005 parseHexList: accepted forms ("Paste hex codes")', () => {
  const cases = [
    ['#0e0d0c #f4f1ea', ['#0e0d0c', '#f4f1ea']],
    ['#0E0D0C #F4F1EA', ['#0e0d0c', '#f4f1ea']],
    ['1a1c2c\n5d275d\r\nb13e53\n', ['#1a1c2c', '#5d275d', '#b13e53']],
    ['0e0d0c,f4f1ea;\tffffff', ['#0e0d0c', '#f4f1ea', '#ffffff']],
    ['color: #ABCDEF;', ['#abcdef']],
    ['##0e0d0c', ['#0e0d0c']],
    ['#0e0d0c 0e0d0c #0E0D0C', ['#0e0d0c', '#0e0d0c', '#0e0d0c']],
  ];
  for (const [t, want] of cases) {
    const got = core.parseHexList(t);
    assert.deepEqual(got, want, JSON.stringify(t));
    assert.ok(got.every((c) => HEX6.test(c)), JSON.stringify(got));
  }
});

test('ALG-006 parseHexList: rejects 3-digit and 7+-digit runs', () => {
  for (const t of ['#abc', '#fff #000', '#1234567', '12345', '#0e0d0cff', 'abc0e0d0c', '#0e0d0', '', null, undefined]) {
    assert.deepEqual(core.parseHexList(t), [], JSON.stringify(t) ?? 'undefined');
  }
  assert.deepEqual(core.parseHexList('#1234567 #abc 12345 #0e0d0c'), ['#0e0d0c']);
});

const S7 = seedOf(7);
test(`ALG-007 parseHexList equals an independent tokenizer (${seedTag(7)})`, () => {
  const rnd = mulberry32(S7), A = '0123456789abcdefABCDEF#,; \n\r\txg';
  const ref = (t) => t.split(/[^0-9a-fA-F]+/).filter((s) => s.length === 6).map((s) => '#' + s.toLowerCase());
  let codes = 0;
  for (let k = 0; k < 2000; k++) {
    let t = '';
    for (let n = Math.floor(rnd() * 81); n > 0; n--) t += A[Math.floor(rnd() * A.length)];
    const got = core.parseHexList(t);
    assert.deepEqual(got, ref(t), `string ${k}: ${JSON.stringify(t)}`);
    assert.ok(got.every((c) => HEX6.test(c)));
    codes += got.length;
  }
  assert.ok(codes > 100, `only ${codes} codes in 2,000 strings: the generator is too weak to test anything`);
});

test('ALG-008 parseHexList on 1 MB input does not backtrack', (t) => {
  // §2.1: Node timings are a warm-up, then the median of 3.
  const timed = (t) => {
    const got = core.parseHexList(t), ms = [];
    for (let i = 0; i < 3; i++) { const t0 = performance.now(); core.parseHexList(t); ms.push(performance.now() - t0); }
    return { got, ms: ms.sort((a, b) => a - b)[1] };
  };
  const t1 = timed('a'.repeat(1_000_000)), t2 = timed('#abcdef '.repeat(125_000)), t3 = timed('#'.repeat(1_000_000));
  assert.deepEqual(t1.got, []);
  assert.equal(t2.got.length, 125_000);
  assert.ok(t2.got.every((c) => c === '#abcdef'));
  assert.deepEqual(t3.got, []);
  t.diagnostic(`ALG-008 medians: t1 ${t1.ms.toFixed(1)} ms, t2 ${t2.ms.toFixed(1)} ms, t3 ${t3.ms.toFixed(1)} ms`);
  for (const [name, r] of [['t1', t1], ['t2', t2], ['t3', t3]]) assert.ok(r.ms <= 200, `${name} took ${r.ms.toFixed(1)} ms (budget 200 ms)`);
});

test('ALG-009 The five fixed palettes and the hex helpers', () => {
  assert.deepEqual(core.PALETTES.map((p) => p.name), Object.keys(PAL_HEX));
  for (const p of core.PALETTES) {
    assert.deepEqual(p.colors, PAL_HEX[p.name], p.name);
    assert.ok(p.colors.every((c) => HEX6.test(c)), `${p.name}: lowercase #rrggbb`);
    assert.equal(new Set(p.colors).size, p.colors.length, `${p.name}: duplicates`);
    for (const c of p.colors) assert.equal(core.rgbToHex(core.hexToRgb(c)), c, `round trip ${c}`);
  }
  assert.deepEqual(core.hexToRgb('#0e0d0c'), [14, 13, 12]);
  assert.deepEqual(core.hexToRgb('#F4F1EA'), [244, 241, 234]);
  assert.equal(core.rgbToHex([0, 0, 0]), '#000000');
  assert.equal(core.rgbToHex([244, 241, 234]), '#f4f1ea');
});

test('ALG-010 The six methods and their kernels', () => {
  const want = [['Threshold', 'flat, no grain'], ['Bayer 4×4', 'cross-hatch, visible steps'], ['Bayer 8×8', 'cross-hatch, smoother tones'],
    ['Blue noise', 'even grain'], ['Floyd–Steinberg', 'fine detail, natural'], ['Atkinson', 'crisp, high contrast']];
  assert.deepEqual(core.METHODS.map((m) => [m.name, m.desc]), want);
  const ids = core.METHODS.map((m) => m.id);
  assert.ok(ids.every((id) => typeof id === 'string' && id.length > 0), 'non-empty string ids');
  assert.equal(new Set(ids).size, 6, 'unique ids');
  const names = (pred) => core.METHODS.filter((m) => pred(m.id)).map((m) => m.name);
  assert.deepEqual(names(core.isOrdered), ['Bayer 4×4', 'Bayer 8×8', 'Blue noise']);
  assert.deepEqual(names(core.isDiffusion), ['Floyd–Steinberg', 'Atkinson']);
  const kmap = (m) => {
    const o = {};
    for (let t = 0; t < m.kernel.length; t += 3) o[`${m.kernel[t]},${m.kernel[t + 1]}`] = m.kernel[t + 2] / m.div;
    return o;
  };
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  const fs = kmap(core.METHODS.find((m) => m.name === 'Floyd–Steinberg'));
  assert.deepEqual(fs, { '1,0': 7 / 16, '-1,1': 3 / 16, '0,1': 5 / 16, '1,1': 1 / 16 });
  assert.equal(sum(fs), 1);
  const at = kmap(core.METHODS.find((m) => m.name === 'Atkinson'));
  assert.deepEqual(Object.keys(at).sort(), ['1,0', '2,0', '-1,1', '0,1', '1,1', '0,2'].sort());
  assert.ok(Object.values(at).every((w) => w === 1 / 8), 'each Atkinson tap is 1/8');
  assert.equal(sum(at), 6 / 8);
  assert.ok(!core.METHODS.some((m) => /2×2|16×16/.test(m.name)), 'no Bayer 2×2 or 16×16');
});
