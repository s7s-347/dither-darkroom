// ALG-054 (TEST_PLAN §4.1, perf, P2): core timings against ALGORITHMS.md. Not picked up by `npm test`.
// Run alone on an idle machine: node --test tests/perf/alg-054.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PAL_HEX, rgbOf } from '../alg-ref.mjs';

const require = createRequire(import.meta.url);
const core = require('../../src/js/core.js')();

/** Median of 5 runs after one warm-up. */
async function median5(fn) {
  await fn();
  const ms = [];
  for (let i = 0; i < 5; i++) { const t0 = performance.now(); await fn(); ms.push(performance.now() - t0); }
  return ms.sort((a, b) => a - b)[2];
}

test('ALG-054 Core timings against ALGORITHMS.md', async (t) => {
  const P1 = PAL_HEX['1-bit'].map(rgbOf), R16 = PAL_HEX['Retro 16'].map(rgbOf);
  const big = core.makeSample('harbour', 2048, 1536), print = core.resize(big, 2048, 1536, 640, 480);
  const samples = core.samplePixels(big, 2048, 1536), r16 = await core.dither(print, 640, 480, R16, { method: 'fs', perceptual: true });
  // [name, ALGORITHMS.md figure (ms) or null, budget (ms), job]
  const jobs = [
    ['resize 2048×1536 → 640×480', 70, 210, () => core.resize(big, 2048, 1536, 640, 480)],
    ['Floyd–Steinberg 1-bit 640×480', 50, 150, () => core.dither(print, 640, 480, P1, { method: 'fs' })],
    ['Floyd–Steinberg Retro 16 Perceptual 640×480', 50, 150, () => core.dither(print, 640, 480, R16, { method: 'fs', perceptual: true })],
    ['k-means k = 32 (2048×1536 samples)', 150, 450, () => core.kmeans(samples, 32)],
    ['median cut k = 32 (2048×1536 samples)', 50, 150, () => core.medianCut(samples, 32)],
    ['encodePng 640×480 Retro 16 ×4', null, 500, () => core.encodePng(r16, 640, 480, R16, 4)],
  ];
  const over = [];
  for (const [name, doc, budget, fn] of jobs) {
    const ms = await median5(fn);
    t.diagnostic(`ALG-054 ${name}: median ${ms.toFixed(1)} ms (budget ${budget} ms${doc ? `; ALGORITHMS.md about ${doc} ms, ratio ${(ms / doc).toFixed(2)}` : ''})`);
    if (ms > budget) over.push(`${name}: ${ms.toFixed(1)} ms > ${budget} ms`);
  }
  t.diagnostic(`samples ${samples.length / 3}; node ${process.version}`);
  assert.deepEqual(over, []);
});
