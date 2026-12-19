// Generates the 64 × 64 blue-noise rank texture embedded in src/js/core.js (BLUE_NOISE_B64).
// Void-and-cluster, Ulichney 1993: a relaxed initial pattern, then phase 1 (remove the tightest
// cluster), then phases 2 and 3 (fill the largest void). Run: node tools/blue-noise.js
'use strict';

/**
 * @param {number} n side of the square texture
 * @param {number} sigma Gaussian energy filter, in pixels (1.5 is Ulichney's value)
 * @returns {Int32Array} rank of every pixel, 0 … n*n-1
 */
function makeBlueNoise(n = 64, sigma = 1.5, seed = 1) {
  const N = n * n, K = new Float64Array(N);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const dx = Math.min(x, n - x), dy = Math.min(y, n - y); // toroidal distance
    K[y * n + x] = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
  }
  const energy = new Float64Array(N), on = new Uint8Array(N);
  const splat = (i, sign) => {
    on[i] = sign > 0 ? 1 : 0;
    const px = i % n, py = (i / n) | 0;
    for (let y = 0; y < n; y++) {
      const row = ((y - py + n) % n) * n;
      for (let x = 0; x < n; x++) energy[y * n + x] += sign * K[row + ((x - px + n) % n)];
    }
  };
  const tightest = () => { let b = -1, e = -Infinity; for (let i = 0; i < N; i++) if (on[i] && energy[i] > e) { e = energy[i]; b = i; } return b; };
  const largestVoid = () => { let b = -1, e = Infinity; for (let i = 0; i < N; i++) if (!on[i] && energy[i] < e) { e = energy[i]; b = i; } return b; };

  // Initial pattern: 10% random points, relaxed until the tightest cluster is also the largest void.
  let s = seed;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const ones = Math.round(N / 10);
  for (let k = 0; k < ones;) { const i = Math.floor(rnd() * N); if (!on[i]) { splat(i, 1); k++; } }
  for (;;) {
    const c = tightest(); splat(c, -1);
    const v = largestVoid();
    if (v === c) { splat(c, 1); break; }
    splat(v, 1);
  }
  const initial = on.slice(), initialEnergy = energy.slice(), rank = new Int32Array(N);

  // Phase 1: take points out of the tightest cluster; ranks ones-1 … 0.
  for (let r = ones - 1; r >= 0; r--) { const c = tightest(); splat(c, -1); rank[c] = r; }
  // Phases 2 and 3: from the initial pattern, fill the largest void; ranks ones … N-1.
  // With one Gaussian over the whole torus, phase 3's "tightest cluster of zeros" is the same pixel
  // as the largest void of ones, so one loop covers both.
  on.set(initial); energy.set(initialEnergy);
  for (let r = ones; r < N; r++) { const v = largestVoid(); splat(v, 1); rank[v] = r; }
  return rank;
}

/** Ranks quantised to 256 levels, as base64 (4096 ranks → 4096 bytes → 5464 characters). */
const toBase64 = (rank) => Buffer.from(Uint8Array.from(rank, (r) => Math.floor((r * 256) / rank.length))).toString('base64');

module.exports = { makeBlueNoise, toBase64 };
if (require.main === module) console.log(toBase64(makeBlueNoise()));
