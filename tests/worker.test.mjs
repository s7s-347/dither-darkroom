// Tests for the worker's job protocol, run in Node with a stand-in for the worker's `self`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ddCore = require('../src/js/core.js'), ddWorker = require('../src/js/worker.js');
const core = ddCore();
const BW = [[14, 13, 12], [244, 241, 234]];

/** A fresh worker: send(msg) runs a job; posted messages collect in out. */
function makeWorker() {
  const out = [];
  globalThis.self = { postMessage: (m) => out.push(m) };
  ddWorker(core);
  const { onmessage } = globalThis.self;
  return { out, send: (data) => onmessage({ data }), of: (type) => out.filter((m) => m.type === type) };
}
const settings = (over = {}) => ({ width: 320, method: 'fs', strength: 100, palette: 'bit1', photoAlgo: 'kmeans', photoK: 6, brightness: 0, contrast: 0, midtones: 0, linear: true, perceptual: true, serpentine: true, colors: BW, ...over });
const photoMsg = (id, sample, w = 1024, h = 768) => ({ type: 'photo', id, w, h, rgba: core.makeSample(sample, w, h).buffer });
const bytes = async (blob) => Buffer.from(await blob.arrayBuffer());

test('render answers with the print, the resized original and the palette, then the photo palette for the tile', async () => {
  const wk = makeWorker();
  await wk.send(photoMsg(1, 'harbour'));
  await wk.send({ type: 'render', id: 2, s: settings() });
  const [r] = wk.of('render');
  assert.equal(r.id, 2);
  assert.deepEqual([r.w, r.h, r.rgba.length, r.original.length], [320, 240, 320 * 240 * 4, 320 * 240 * 4]);
  assert.deepEqual(r.palette, BW);
  const [p] = wk.of('photoPalette');
  assert.ok(p.palette.length >= 2 && p.palette.length <= 6);
});

test('the newest render wins: an older one stops at its next tick and never answers', async () => {
  const wk = makeWorker();
  await wk.send(photoMsg(1, 'harbour'));
  const slow = wk.send({ type: 'render', id: 2, s: settings({ width: 1024 }) }); // long enough to yield
  await new Promise((r) => setTimeout(r, 30));
  await wk.send({ type: 'render', id: 3, s: settings({ width: 128 }) });
  await slow;
  assert.deepEqual(wk.of('render').map((m) => m.id), [3]);
  assert.equal(wk.of('error').length, 0);
});

test('a sheet develops all six methods and its progress never runs backwards', async () => {
  const wk = makeWorker();
  await wk.send(photoMsg(1, 'gradient'));
  await wk.send({ type: 'sheet', id: 2, s: settings({ width: 640, palette: 'photo', colors: null }) });
  const [sheet] = wk.of('sheet');
  assert.deepEqual(sheet.frames.map((f) => f.method), core.METHODS.map((m) => m.id));
  const f = wk.of('progress').map((m) => m.f);
  assert.ok(f.every((v, i) => i === 0 || v >= f[i - 1]), `progress went backwards: ${f.map((v) => v.toFixed(2)).join(' ')}`);
});

test('export: the same settings at another scale reuse the dithered print; scales over 16.7 MP are refused', async () => {
  const wk = makeWorker();
  await wk.send(photoMsg(1, 'harbour'));
  await wk.send({ type: 'export', id: 2, s: settings(), scale: 1 });
  await wk.send({ type: 'export', id: 3, s: settings(), scale: 4 });
  const [a, b] = wk.of('export');
  assert.deepEqual([a.w, a.h, b.w, b.h, b.depth], [320, 240, 1280, 960, 1]);
  await wk.send({ type: 'export', id: 4, s: settings({ width: 1024 }), scale: 8 }); // 8192 × 6144
  const [err] = wk.of('error');
  assert.equal(err.job, 'export');
  assert.match(err.message, /16\.7 MP/);
});

test('a photo that arrives mid-export cancels it, and the next export is of the new photo', async () => {
  const wk = makeWorker();
  await wk.send(photoMsg(1, 'harbour'));
  const s = settings({ width: 1024 });
  const first = wk.send({ type: 'export', id: 2, s, scale: 1 });
  await new Promise((r) => setTimeout(r, 30)); // the export is dithering and yields at its next tick
  await wk.send(photoMsg(3, 'fern'));
  await first;
  assert.equal(wk.of('export').length, 0, 'the export of the replaced photo does not answer');
  await wk.send({ type: 'export', id: 4, s, scale: 1 });
  const [got] = wk.of('export');

  const fresh = makeWorker(); // the fern alone, for comparison
  await fresh.send(photoMsg(1, 'fern'));
  await fresh.send({ type: 'export', id: 2, s, scale: 1 });
  assert.ok((await bytes(got.blob)).equals(await bytes(fresh.of('export')[0].blob)), 'the PNG is the new photo, not a cached print of the old one');
});
