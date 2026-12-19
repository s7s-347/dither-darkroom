// ALG-011 to ALG-029 and ALG-051 to ALG-053 (TEST_PLAN §4.1): error diffusion, Threshold, ordered dithering,
// the blue-noise texture and its generator, and the dither invariants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mulberry32, seedOf, seedTag, int, LINREF, rgbOf, PAL_HEX, BW, P1, R16, METHOD_IDS, flat, setGrey, share } from './alg-ref.mjs';

const require = createRequire(import.meta.url);
const core = require('../src/js/core.js')();
const { makeBlueNoise, toBase64 } = require('../tools/blue-noise.js');
const ROOT = fileURLToPath(new URL('..', import.meta.url));

const close = (got, want, tol, msg = '') => assert.ok(Math.abs(got - want) <= tol, `${msg} expected ${want} ± ${tol}, got ${got}`);
const dither = (img, w, h, pal, o, tick) => core.dither(img, w, h, pal, o, tick);
const counts = (idx, n) => idx.reduce((c, v) => { c[v]++; return c; }, new Array(n).fill(0));

/* The impulse harness of ALG-011: W × H grey 0, a source pixel and one receiver. */
const impulse = (W, H, [sx, sy, sv], [rx, ry, rv]) => setGrey(setGrey(flat(W, H, 0), W, sx, sy, sv), W, rx, ry, rv);
const RAW = { method: 'fs', linear: false, perceptual: false, serpentine: false };
const indexAt = async (W, H, src, [x, y, v], o) => (await dither(impulse(W, H, src, [x, y, v]), W, H, BW, o))[y * W + x];
async function expectTaps(W, H, src, rows, o) {
  for (const [x, y, v, want] of rows) assert.equal(await indexAt(W, H, src, [x, y, v], o), want, `${o.method} receiver (${x},${y}) grey ${v}`);
}

test('ALG-011 Floyd–Steinberg taps, exact (an impulse test)', async () => {
  await expectTaps(5, 3, [2, 0, 191], [
    [3, 0, 156, 1], [3, 0, 155, 0], // (1,0) 7/16
    [1, 1, 140, 1], [1, 1, 139, 0], // (−1,1) 3/16
    [2, 1, 148, 1], [2, 1, 147, 0], // (0,1) 5/16
    [3, 1, 132, 1], [3, 1, 131, 0], // (1,1) 1/16
    [0, 1, 129, 1], [4, 1, 129, 1], [2, 2, 129, 1], // not taps
  ], RAW);
});

test('ALG-012 Atkinson taps, exact, with 2/8 of the error dropped', async () => {
  const o = { ...RAW, method: 'atkinson' }, taps = [[1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [0, 2]], none = [[2, 1], [-2, 1], [1, 2], [-1, 2]];
  await expectTaps(5, 3, [2, 0, 191], [
    ...taps.flatMap(([dx, dy]) => [[2 + dx, dy, 136, 1], [2 + dx, dy, 135, 0]]),
    ...none.map(([dx, dy]) => [2 + dx, dy, 129, 1]),
  ], o);
});

test('ALG-013 (a) Strength scales the diffused error: the impulse', async () => {
  await expectTaps(5, 3, [2, 0, 191], [[3, 0, 142, 1], [3, 0, 141, 0]], { ...RAW, strength: 50 });
  await expectTaps(5, 3, [2, 0, 191], [[3, 0, 128, 1], [3, 0, 127, 0]], { ...RAW, strength: 0 });
});

test('ALG-013 (b) Strength scales the diffused error: greys 188, 210 in linear light', async () => {
  const img = Uint8ClampedArray.of(188, 188, 188, 255, 210, 210, 210, 255);
  for (const [strength, want] of [[100, 0], [50, 1], [0, 1]]) {
    assert.equal((await dither(img, 2, 1, BW, { method: 'fs', perceptual: false, strength }))[1], want, `strength ${strength}`);
  }
});

test('ALG-014 Strength 0 turns every method into Threshold', async () => {
  const src = core.makeSample('harbour', 64, 48);
  const th = (perceptual) => dither(src, 64, 48, BW, { method: 'threshold', perceptual });
  for (const method of ['fs', 'atkinson']) assert.deepEqual(await dither(src, 64, 48, BW, { method, strength: 0 }), await th(true), method);
  for (const method of ['bayer4', 'bayer8', 'blue']) assert.deepEqual(await dither(src, 64, 48, BW, { method, strength: 0 }), await th(false), method);
  assert.deepEqual(await dither(src, 64, 48, R16, { method: 'threshold', strength: 0 }), await dither(src, 64, 48, R16, { method: 'threshold', strength: 100 }), 'Threshold ignores Strength');
});

test('ALG-015 Alternate row direction mirrors the kernel on odd rows', async () => {
  const o = (serpentine) => ({ method: 'fs', linear: false, perceptual: false, serpentine });
  await expectTaps(5, 2, [2, 1, 191], [[1, 1, 156, 1], [1, 1, 155, 0], [3, 1, 129, 1]], o(true));
  await expectTaps(5, 2, [2, 1, 191], [[1, 1, 155, 1], [3, 1, 156, 1], [3, 1, 155, 0]], o(false));
  const on = await dither(flat(64, 64, 160), 64, 64, BW, { method: 'fs', perceptual: false, serpentine: true });
  const off = await dither(flat(64, 64, 160), 64, 64, BW, { method: 'fs', perceptual: false, serpentine: false });
  assert.notDeepEqual(on, off, 'serpentine changes the pattern');
  close(share(on), share(off), 0.01, 'shares on/off');
  close(share(on), LINREF[160], 0.01, 'serpentine on vs LIN[160]');
  close(share(off), LINREF[160], 0.01, 'serpentine off vs LIN[160]');
  const src = core.makeSample('harbour', 64, 48);
  for (const method of ['bayer8', 'blue', 'threshold']) {
    assert.deepEqual(await dither(src, 64, 48, BW, { method, serpentine: true }), await dither(src, 64, 48, BW, { method, serpentine: false }), method);
  }
});

test('ALG-016 Clamping stops runaway error (Pocket green has no white)', async (t) => {
  const PG = PAL_HEX['Pocket green'].map(rgbOf);
  const a = await dither(flat(32, 32, 255), 32, 32, PG, { method: 'fs' });
  assert.ok(a.every((i) => i === 3), `flat white: indices ${[...new Set(a)]}`);
  const img = flat(32, 32, 0);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 16; x++) setGrey(img, 32, x, y, 255);
  const b = await dither(img, 32, 32, PG, { method: 'fs' });
  let nonZero = 0, firstAllZero = -1;
  for (let x = 16; x < 32; x++) {
    let col = 0;
    for (let y = 0; y < 32; y++) col += b[y * 32 + x] !== 0;
    nonZero += col;
    if (col === 0 && firstAllZero < 0) firstAllZero = x;
    if (x >= 24) assert.equal(col, 0, `column ${x} has ${col} non-zero indices`);
  }
  t.diagnostic(`ALG-016 (b) ${nonZero} non-zero indices in columns 16–31; all 0 from x = ${firstAllZero}`);
  assert.ok(nonZero <= 80, `${nonZero} non-zero indices in columns 16–31 (all 0 from x = ${firstAllZero})`);
});

test('ALG-017 Working space: linear light on and off', async (t) => {
  for (const perceptual of [true, false]) {
    const s188 = share(await dither(flat(64, 64, 188), 64, 64, BW, { method: 'fs', perceptual }));
    assert.ok(s188 >= 0.5 && s188 <= 0.52, `FS 188 linear on, perceptual ${perceptual}: ${s188}`);
    const s128 = share(await dither(flat(64, 64, 128), 64, 64, BW, { method: 'fs', perceptual, linear: false }));
    assert.ok(s128 >= 0.49 && s128 <= 0.51, `FS 128 linear off, perceptual ${perceptual}: ${s128}`);
    t.diagnostic(`ALG-017 perceptual ${perceptual}: FS 188 linear ${s188.toFixed(4)}, FS 128 sRGB ${s128.toFixed(4)}`);
  }
  const white = async (linear) => counts(await dither(flat(8, 8, 128), 8, 8, BW, { method: 'bayer8', linear }), 2)[1];
  assert.equal(await white(true), 14, 'Bayer8 at 128, linear on');
  assert.equal(await white(false), 32, 'Bayer8 at 128, linear off');
});

test('ALG-018 Floyd–Steinberg keeps the tone over the grey range (RGB match)', async (t) => {
  let worst = 0, at = 0;
  for (let v = 5; v <= 250; v += 5) {
    const d = Math.abs(share(await dither(flat(64, 64, v), 64, 64, BW, { method: 'fs', perceptual: false })) - LINREF[v]);
    if (d > worst) { worst = d; at = v; }
    assert.ok(d <= 0.01, `grey ${v}: |share − LIN| = ${d.toFixed(4)}`);
  }
  t.diagnostic(`ALG-018 worst |share − LIN[v]| = ${worst.toFixed(4)} at v = ${at}`);
});

test('ALG-019 Floyd–Steinberg tone drift with Perceptual match, measured and reported (Q2)', async (t) => {
  const lo = LINREF[13], hi = LINREF[241], clamp = (v) => Math.min(1, Math.max(0, v));
  const pals = [['BW', BW, (v) => LINREF[v]], ['1-bit', P1, (v) => clamp((LINREF[v] - lo) / (hi - lo))]];
  for (const [name, pal, target] of pals) {
    let worst = -1, at = 0, runs = 0, got = 0, want = 0;
    for (let v = 5; v <= 250; v += 5) {
      const s = share(await dither(flat(64, 64, v), 64, 64, pal, { method: 'fs' })), d = Math.abs(s - target(v));
      runs++;
      if (d > worst) { worst = d; at = v; got = s; want = target(v); }
    }
    assert.equal(runs, 50);
    t.diagnostic(`ALG-019 ${name}: worst |share − target| = ${worst.toFixed(4)} at v = ${at} (share ${got.toFixed(4)}, target ${want.toFixed(4)})`);
  }
});

test('ALG-020 Atkinson is not tone-preserving', async (t) => {
  const sh = async (method, v, o = {}, pal = BW) => share(await dither(flat(64, 64, v), 64, 64, pal, { method, ...o }));
  const at188 = await sh('atkinson', 188), fs188 = await sh('fs', 188);
  assert.ok(at188 >= 0.55, `(a) Atkinson at 188: ${at188} (FS ${fs188})`);
  const notes = [`(a) Atkinson ${at188.toFixed(3)} FS ${fs188.toFixed(3)}`];
  for (const v of [120, 170]) {
    const at = await sh('atkinson', v, { perceptual: false }), fs = await sh('fs', v, { perceptual: false });
    notes.push(`(b) ${v}: Atkinson ${at.toFixed(3)} FS ${fs.toFixed(3)}`);
    assert.ok(at < fs, `(b) grey ${v}: Atkinson ${at} should be darker than FS ${fs}`);
  }
  const c = await sh('atkinson', 220, {}, P1);
  notes.push(`(c) 1-bit 220: ${c.toFixed(3)}`);
  assert.ok(c >= 0.98, `(c) Atkinson 1-bit at 220: ${c}`);
  t.diagnostic(notes.join('; '));
});

test('ALG-021 Threshold cut points for 1-bit, exact', async () => {
  for (const [perceptual, linear, want] of [[true, true, 117], [false, true, 177], [false, false, 127], [true, false, 117]]) {
    const out = [];
    for (let v = 0; v < 256; v++) out.push((await dither(flat(1, 1, v), 1, 1, P1, { method: 'threshold', perceptual, linear }))[0]);
    const cut = out.indexOf(1);
    assert.equal(cut, want, `perceptual ${perceptual}, linear ${linear}`);
    out.forEach((i, v) => assert.equal(i, v < want ? 0 : 1, `perceptual ${perceptual}, linear ${linear}: grey ${v} gives ${i}`));
  }
});

test('ALG-022 Colour choice per method family', async () => {
  const th = (perceptual) => dither(flat(4, 4, 150), 4, 4, P1, { method: 'threshold', perceptual });
  assert.ok((await th(true)).every((i) => i === 1), '(a) Perceptual: all 1');
  assert.ok((await th(false)).every((i) => i === 0), '(a) RGB: all 0');
  const src = core.makeSample('harbour', 64, 48), run = (method, perceptual) => dither(src, 64, 48, R16, { method, perceptual });
  for (const method of ['bayer4', 'bayer8', 'blue']) assert.deepEqual(await run(method, true), await run(method, false), `(b) ${method}`);
  for (const method of ['fs', 'atkinson', 'threshold']) assert.notDeepEqual(await run(method, true), await run(method, false), `(c) ${method}`);
  assert.equal(new Set(await dither(flat(16, 16, 90), 16, 16, R16, { method: 'threshold' })).size, 1, '(d) one index');
});

/** The recursion M₂ₙ = [[4M, 4M+2], [4M+3, 4M+1]] from [0] (ALGORITHMS §6), as rows of ranks. */
function bayerRef(n) {
  let m = [[0]];
  while (m.length < n) {
    const s = m.length;
    m = Array.from({ length: 2 * s }, (_, y) => Array.from({ length: 2 * s }, (_, x) => 4 * m[y % s][x % s] + [[0, 2], [3, 1]][y < s ? 0 : 1][x < s ? 0 : 1]));
  }
  return m;
}

test('ALG-023 Bayer matrices built by recursion', () => {
  for (const [n, rows, lim] of [[4, [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]], 0.46875], [8, [[0, 32, 8, 40, 2, 34, 10, 42], [48, 16, 56, 24, 50, 18, 58, 26]], 0.4921875]]) {
    const t = core.bayer(n), N = n * n;
    assert.ok(t instanceof Float32Array && t.length === N, `bayer(${n}) is a Float32Array of ${N}`);
    const r = [...t].map((v) => Math.round((v + 0.5) * N - 0.5));
    rows.forEach((row, y) => assert.deepEqual(r.slice(y * n, y * n + n), row, `bayer(${n}) row ${y}`));
    assert.deepEqual(r, bayerRef(n).flat(), `bayer(${n}) equals the recursion`);
    assert.deepEqual([...r].sort((a, b) => a - b), Array.from({ length: N }, (_, i) => i), 'ranks are a permutation');
    t.forEach((v, i) => assert.equal(v, (r[i] + 0.5) / N - 0.5, `t[${i}] exact`));
    assert.equal(Math.min(...t), -lim);
    assert.equal(Math.max(...t), lim);
    close(t.reduce((a, b) => a + b, 0), 0, 1e-5, 'sum');
  }
});

test('ALG-024 Ordered tone is exact over one tile', async () => {
  for (const [method, size, tol, at188, levels] of [['bayer4', 4, 1 / 32, 8, 17], ['bayer8', 8, 1 / 128, 32, 65], ['blue', 64, 1 / 512, 2064, null]]) {
    const whites = [];
    for (let v = 0; v < 256; v++) {
      const idx = await dither(flat(size, size, v), size, size, BW, { method, linear: true, strength: 100 });
      const white = counts(idx, 2)[1];
      whites.push(white);
      assert.ok(Math.abs(white / (size * size) - LINREF[v]) <= tol + 1e-6, `${method} grey ${v}: ${white} white of ${size * size}, LIN ${LINREF[v]}`);
    }
    assert.equal(whites[188], at188, `${method} at grey 188`);
    assert.equal(whites[0], 0, `${method} at grey 0`);
    assert.equal(whites[255], size * size, `${method} at grey 255`);
    for (let v = 1; v < 256; v++) assert.ok(whites[v] >= whites[v - 1], `${method}: white count drops at grey ${v}`);
    if (levels) assert.equal(new Set(whites).size, levels, `${method}: distinct tone levels`);
  }
});

test('ALG-025 Ordered Strength scales the spread 1/(colours − 1)', async () => {
  const G3 = [[0, 0, 0], [128, 128, 128], [255, 255, 255]];
  const g3 = async (v, strength) => dither(flat(8, 8, v), 8, 8, G3, { method: 'bayer8', linear: false, strength });
  assert.deepEqual(counts(await g3(96, 100), 3), [16, 48, 0], 'grey 96, strength 100');
  assert.deepEqual(counts(await g3(96, 50), 3), [0, 64, 0], 'grey 96, strength 50');
  const i64 = await g3(64, 100);
  assert.deepEqual(counts(i64, 3), [32, 32, 0], 'grey 64, strength 100');
  assert.equal(i64.reduce((a, i) => a + G3[i][0], 0) / 64, 64, 'grey 64: the mean reproduces 64/255');
  const bw = async (strength) => counts(await dither(flat(8, 8, 137), 8, 8, BW, { method: 'bayer8', strength }), 2)[1];
  assert.equal(await bw(100), 16, 'BW 137, strength 100');
  assert.equal(await bw(50), 0, 'BW 137, strength 50');
});

test('ALG-026 Blue-noise texture format', () => {
  const b64 = core.BLUE_NOISE_B64, q = Buffer.from(b64, 'base64');
  assert.equal(b64.length, 5464);
  assert.equal(q.length, 4096);
  assert.equal(q.toString('base64'), b64, 'canonical base64');
  const t = core.blueNoise();
  assert.ok(t instanceof Float32Array && t.length === 4096, 'Float32Array of 4,096');
  t.forEach((v, i) => assert.equal(v, (q[i] + 0.5) / 256 - 0.5, `texel ${i}`));
  assert.ok(t.every((v) => v >= -0.498046875 && v <= 0.498046875), 'range');
  const levels = counts(q, 256);
  assert.ok(levels.every((c) => c === 16), `level counts ${[...new Set(levels)]}`);
  close(t.reduce((a, v) => a + v, 0) / 4096, 0, 1e-6, 'mean');
  assert.deepEqual(core.blueNoise(), t, 'two calls are deep-equal');
});

test('ALG-027 Blue noise equals the generator\'s output', (t) => {
  assert.equal(toBase64(makeBlueNoise()), core.BLUE_NOISE_B64, 'makeBlueNoise()');
  const cli = execFileSync(process.execPath, ['tools/blue-noise.js'], { cwd: ROOT }).toString().trim();
  assert.equal(cli, core.BLUE_NOISE_B64, '`node tools/blue-noise.js`');
  const ms = [];
  for (let i = 0; i < 3; i++) { const t0 = performance.now(); makeBlueNoise(); ms.push(performance.now() - t0); } // warmed up above (§2.1)
  const med = ms.sort((a, b) => a - b)[1];
  t.diagnostic(`ALG-027 makeBlueNoise() median ${med.toFixed(0)} ms`);
  assert.ok(med <= 1000, `generation took ${med.toFixed(0)} ms (budget 1,000 ms)`);
});

test('ALG-028 Blue-noise spacing and spectrum', (t) => {
  const q = Buffer.from(core.BLUE_NOISE_B64, 'base64'), n = 64;
  const p10 = [];
  for (let i = 0; i < 4096; i++) if (q[i] <= 25) p10.push([i % n, (i / n) | 0]);
  assert.equal(p10.length, 416);
  const on = new Set(p10.map(([x, y]) => y * n + x)), wrap = (v) => (v + n) % n;
  for (const [x, y] of p10) assert.ok(!on.has(y * n + wrap(x + 1)) && !on.has(wrap(y + 1) * n + x), `4-neighbours at ${x},${y}`);
  let min = Infinity;
  for (let i = 0; i < p10.length; i++) for (let j = i + 1; j < p10.length; j++) {
    const dx = Math.abs(p10[i][0] - p10[j][0]), dy = Math.abs(p10[i][1] - p10[j][1]);
    min = Math.min(min, Math.hypot(Math.min(dx, n - dx), Math.min(dy, n - dy)));
  }
  assert.ok(min >= 2, `minimum toroidal distance ${min}`);
  const B = Float64Array.from(q, (v) => (v <= 127 ? 1 : 0)), p = B.reduce((a, b) => a + b, 0) / 4096;
  let power = 0, freqs = 0;
  for (let u = -4; u <= 4; u++) for (let v = -4; v <= 4; v++) {
    const r2 = u * u + v * v;
    if (r2 === 0 || r2 > 16) continue;
    let re = 0, im = 0;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const a = (-2 * Math.PI * (u * x + v * y)) / n, d = B[y * n + x] - p;
      re += d * Math.cos(a); im += d * Math.sin(a);
    }
    power += (re * re + im * im) / 4096; freqs++;
  }
  const ratio = power / freqs / (p * (1 - p));
  t.diagnostic(`ALG-028 P10 ${p10.length} px, minimum toroidal distance ${min.toFixed(3)}; B50 p ${p}, low-frequency power ratio ${ratio.toFixed(4)} (${freqs} frequencies)`);
  assert.ok(ratio <= 0.1, `low-frequency power ratio ${ratio.toFixed(4)} over ${freqs} frequencies`);
});

/** ALG-029: check the three void-and-cluster phases of makeBlueNoise(n) with a brute-force energy. */
function checkPhases(n, onesWant) {
  const rank = makeBlueNoise(n), N = n * n, ones = Math.round(N / 10), sigma = 1.5;
  assert.deepEqual([...rank].sort((a, b) => a - b), Array.from({ length: N }, (_, i) => i), `n ${n}: ranks are a permutation`);
  assert.equal(ones, onesWant);
  const K = new Float64Array(N); // energy of a point at toroidal offset (dx, dy)
  for (let dy = 0; dy < n; dy++) for (let dx = 0; dx < n; dx++) {
    const a = Math.min(dx, n - dx), b = Math.min(dy, n - dy);
    K[dy * n + dx] = Math.exp(-(a * a + b * b) / (2 * sigma * sigma));
  }
  const order = new Int32Array(N);
  rank.forEach((r, i) => { order[r] = i; });
  const E = (i, set) => {
    const x = i % n, y = (i / n) | 0;
    let e = 0;
    for (const j of set) e += K[(((y - ((j / n) | 0)) + n) % n) * n + (((x - (j % n)) + n) % n)];
    return e;
  };
  for (let r = 0; r < ones; r++) { // phase 1: rank r is the tightest cluster of {rank ≤ r}
    const set = order.subarray(0, r + 1), mine = E(order[r], set);
    let max = -Infinity;
    for (const j of set) max = Math.max(max, E(j, set));
    assert.ok(mine >= max - 1e-9, `n ${n} phase 1, rank ${r}: E ${mine} < max ${max}`);
  }
  const inSet = new Uint8Array(N);
  for (let r = 0; r < ones; r++) inSet[order[r]] = 1;
  for (let r = ones; r < N; r++) { // phases 2 and 3: rank r is the largest void among the pixels not yet set
    const set = order.subarray(0, r), mine = E(order[r], set);
    let min = Infinity;
    for (let i = 0; i < N; i++) if (!inSet[i]) min = Math.min(min, E(i, set));
    assert.ok(mine <= min + 1e-9, `n ${n} phase 2/3, rank ${r}: E ${mine} > min ${min}`);
    inSet[order[r]] = 1;
  }
  const initial = [...order.subarray(0, ones)]; // stable: its tightest cluster is also the largest void once removed
  let c = -1, cMax = -Infinity;
  for (const j of initial) { const e = E(j, initial); if (e > cMax) { cMax = e; c = j; } }
  const rest = initial.filter((j) => j !== c), restSet = new Set(rest);
  let vMin = Infinity;
  for (let i = 0; i < N; i++) if (!restSet.has(i)) vMin = Math.min(vMin, E(i, rest));
  assert.ok(E(c, rest) <= vMin + 1e-9, `n ${n}: the initial pattern is not stable`);
}

test('ALG-029 Void-and-cluster phases hold', (t) => {
  const t0 = performance.now();
  checkPhases(16, 26);
  checkPhases(32, 102);
  const s = (performance.now() - t0) / 1000;
  t.diagnostic(`ALG-029 both sizes checked in ${s.toFixed(1)} s`);
  assert.ok(s <= 30, `took ${s.toFixed(1)} s (budget 30 s)`);
});

const S51 = seedOf(42);
test(`ALG-051 Dither invariants over random inputs (${seedTag(42)})`, async () => {
  const rnd = mulberry32(S51), fixed = Object.values(PAL_HEX).map((p) => p.map(rgbOf)), bool = () => rnd() < 0.5;
  for (let c = 0; c < 500; c++) {
    const w = int(rnd, 1, 48), h = int(rnd, 1, 48);
    const pal = bool() ? fixed[int(rnd, 0, fixed.length - 1)] : Array.from({ length: int(rnd, 1, 32) }, () => [int(rnd, 0, 255), int(rnd, 0, 255), int(rnd, 0, 255)]);
    const n = pal.length;
    const o = { method: METHOD_IDS[int(rnd, 0, 5)], strength: int(rnd, 0, 100), linear: bool(), perceptual: bool(), serpentine: bool(), brightness: int(rnd, -100, 100), contrast: int(rnd, -100, 100), midtones: int(rnd, -100, 100) };
    const img = Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : int(rnd, 0, 255)));
    const tag = `case ${c} (${w}×${h}, n ${n}, ${JSON.stringify(o)})`;
    const runs = [];
    for (let k = 0; k < 2; k++) {
      const ticks = [];
      const idx = await dither(img, w, h, pal, o, (f) => { ticks.push(f); });
      assert.ok(idx instanceof Uint8Array && idx.length === w * h, `${tag}: a Uint8Array of w·h`);
      assert.ok(idx.every((i) => Number.isInteger(i) && i < n), `${tag}: index out of the palette`);
      if (n === 1) assert.ok(idx.every((i) => i === 0), `${tag}: n = 1 gives all 0`);
      assert.deepEqual(ticks, Array.from({ length: h }, (_, y) => (y + 1) / h), `${tag}: tick once per row with (y+1)/h`);
      runs.push(idx);
    }
    assert.deepEqual(runs[1], runs[0], `${tag}: deterministic`);
  }
  await assert.rejects(dither(flat(8, 8, 9), 8, 8, BW, { method: 'fs' }, () => { throw new Error('cancelled'); }), /cancelled/);
});

const S52 = seedOf(9);
test(`ALG-052 Ordered and Threshold output is local and periodic (${seedTag(9)})`, async () => {
  const rnd = mulberry32(S52), px = () => [int(rnd, 0, 255), int(rnd, 0, 255), int(rnd, 0, 255), 255];
  const randomImage = (w, h) => { const a = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) a.set(px(), i * 4); return a; };
  for (let c = 0; c < 100; c++) {
    const pal = Array.from({ length: int(rnd, 2, 16) }, () => [int(rnd, 0, 255), int(rnd, 0, 255), int(rnd, 0, 255)]);
    const o = { strength: int(rnd, 0, 100), linear: rnd() < 0.5, perceptual: rnd() < 0.5, brightness: int(rnd, -100, 100), contrast: int(rnd, -100, 100), midtones: int(rnd, -100, 100) };
    for (const [method, n] of [['bayer4', 4], ['bayer8', 8], ['blue', 64]]) {
      const w = int(rnd, n + 1, 70), h = int(rnd, n + 1, 70), I = randomImage(w, h), W = w + n, J = new Uint8ClampedArray(W * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < n; x++) J.set(px(), (y * W + x) * 4);
        J.set(I.subarray(y * w * 4, (y + 1) * w * 4), (y * W + n) * 4);
      }
      const a = await dither(I, w, h, pal, { ...o, method }), b = await dither(J, W, h, pal, { ...o, method });
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (b[y * W + x + n] !== a[y * w + x]) assert.fail(`case ${c} ${method} ${w}×${h}: (${x},${y}) is ${a[y * w + x]} alone, ${b[y * W + x + n]} after ${n} columns`);
      }
    }
    const w = int(rnd, 2, 70), h = int(rnd, 2, 70), I = randomImage(w, h), N = w * h, perm = Array.from({ length: N }, (_, i) => i);
    for (let i = N - 1; i > 0; i--) { const j = int(rnd, 0, i); [perm[i], perm[j]] = [perm[j], perm[i]]; }
    const P = new Uint8ClampedArray(N * 4);
    for (let i = 0; i < N; i++) P.set(I.subarray(i * 4, i * 4 + 4), perm[i] * 4);
    const a = await dither(I, w, h, pal, { ...o, method: 'threshold' }), b = await dither(P, w, h, pal, { ...o, method: 'threshold' });
    for (let i = 0; i < N; i++) if (b[perm[i]] !== a[i]) assert.fail(`case ${c} threshold ${w}×${h}: pixel ${i} moved to ${perm[i]} changed ${a[i]} → ${b[perm[i]]}`);
  }
});

test('ALG-053 Contact-sheet detail crops differ between methods (D8)', async () => {
  const print = core.resize(core.makeSample('harbour', 1024, 768), 1024, 768, 320, 240), crops = [];
  for (const method of METHOD_IDS) {
    const idx = await dither(print, 320, 240, P1, { method }), crop = new Uint8Array(128 * 96);
    for (let y = 0; y < 96; y++) crop.set(idx.subarray((72 + y) * 320 + 96, (72 + y) * 320 + 96 + 128), y * 128);
    crops.push([method, crop]);
  }
  let pairs = 0;
  for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) {
    pairs++;
    assert.notDeepEqual(crops[i][1], crops[j][1], `${crops[i][0]} and ${crops[j][0]} give the same crop`);
  }
  assert.equal(pairs, 15);
});
