// ALG-048 to ALG-050 (TEST_PLAN §4.1): the sample photos, printSize, snapK and fitK.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../src/js/core.js')();

test('ALG-048 The four sample photos', (t) => {
  assert.deepEqual(core.SAMPLES.map((s) => s.name), ['Harbour', 'Test chart', 'Gradient', 'Fern']);
  assert.equal(new Set(core.SAMPLES.map((s) => s.id)).size, 4, 'unique ids');
  for (const { id } of core.SAMPLES) for (const [w, h] of [[64, 48], [1, 1], [7, 3], [1024, 768]]) {
    const a = core.makeSample(id, w, h), tag = `${id} ${w}×${h}`;
    assert.ok(a instanceof Uint8ClampedArray && a.length === w * h * 4, `${tag}: a Uint8ClampedArray of w·h·4`);
    for (let i = 3; i < a.length; i += 4) if (a[i] !== 255) assert.fail(`${tag}: alpha ${a[i]} at pixel ${(i - 3) / 4}`);
    assert.deepEqual(core.makeSample(id, w, h), a, `${tag}: deterministic`);
  }
  const big = core.resize(core.makeSample('gradient', 320, 240), 320, 240, 32, 24), small = core.makeSample('gradient', 32, 24);
  const diff = big.reduce((m, v, i) => Math.max(m, Math.abs(v - small[i])), 0);
  assert.ok(diff <= 12, `gradient differs by ${diff}`);
  const h = core.makeSample('harbour', 320, 240), seen = new Set();
  for (let i = 0; i < h.length; i += 4) seen.add((h[i] << 16) | (h[i + 1] << 8) | h[i + 2]);
  t.diagnostic(`ALG-048 gradient largest channel difference ${diff}; harbour 320×240 has ${seen.size} distinct RGB triples`);
  assert.ok(seen.size >= 1000, `harbour has ${seen.size} distinct colours`);
});

test('ALG-049 printSize: height follows the photo', () => {
  const cases = [[4032, 3024, 320, 240], [3024, 4032, 320, 427], [1024, 768, 640, 480], [768, 1024, 640, 853], [2048, 1536, 480, 360],
    [300, 200, 256, 171], [1024, 768, 128, 96], [4000, 1, 16, 1], [1000, 1, 128, 1]];
  for (const [pw, ph, width, h] of cases) assert.deepEqual(core.printSize(pw, ph, width), { w: width, h }, `${pw}×${ph} at ${width}`);
  // never taller than the 2048-row working copy (R3-07: 1 × 70000 would be past Chrome's 65,535 px canvas limit)
  for (const [pw, ph] of [[1, 70000], [1, 1_000_000], [1, 2049]]) assert.deepEqual(core.printSize(pw, ph, 1), { w: 1, h: 2048 }, `${pw}×${ph} at 1`);
});

test('ALG-050 snapK and fitK', () => {
  const golden = { 1: [[1, 100], [2, 200], [4, 400]], 1.25: [[1, 80], [3, 240], [5, 400]], 1.5: [[2, 133], [3, 200], [6, 400]], 2: [[2, 100], [4, 200], [8, 400]], 3: [[3, 100], [6, 200], [12, 400]] };
  for (const [dpr, ks] of Object.entries(golden)) [1, 2, 4].forEach((z, i) => {
    const k = core.snapK(z, Number(dpr));
    assert.equal(k, ks[i][0], `snapK(${z}, ${dpr})`);
    assert.equal(Math.round((100 * k) / Number(dpr)), ks[i][1], `label for ${z} at ${dpr}`);
  });
  assert.equal(core.snapK(0.1, 1), 1);
  const fits = [[[640, 480, 1, 320, 240], 2], [[343, 257, 3, 320, 240], 3], [[100, 100, 1, 640, 480], 1], [[944, 700, 1.25, 320, 240], 3],
    [[256, 192, 1.25, 320, 240], 1], [[640, 480, 1.5, 320, 240], 3], [[944, 700, 1, 640, 480], 1]];
  for (const [args, k] of fits) assert.equal(core.fitK(...args), k, `fitK(${args})`);
});
