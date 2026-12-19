// TEST_PLAN §4.5 NFR, the perf-level cases: NFR-001 to NFR-003 and NFR-005 to NFR-013. Tagged @perf (and @big
// where a case opens big-8064x6048.jpg). Run with --workers=1 on an idle machine (§9.1 stage 5); each test logs
// its numbers ("NFR-0xx …") so a run records one set of measurements. Budgets are the plan's proposed budgets.
import { test, expect, F } from './fixtures.mjs';
import { installWorkerSpy } from './helpers/worker-spy.mjs';
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const METHODS = ['threshold', 'bayer4', 'bayer8', 'blue', 'fs', 'atkinson'];
const MB = 2 ** 20;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const r1 = (v) => Math.round(v * 10) / 10;
const norm = (t) => (t ?? '').replace(/\s+/g, ' ').trim();

// ---- worker probe (the shared spy logs {dir, type, id, t}); reads kept small (no pixel buffers) ------------------
const countOut = (page, type) => page.evaluate((t) => window.__spy.log.filter((e) => e.dir === 'out' && e.type === t).length, type);
const countIn = (page, type) => page.evaluate((t) => window.__spy.log.filter((e) => e.dir === 'in' && e.type === t).length, type);
/** The newest posted job of `type` and its reply: {id, ms = t(in) − t(out), tIn, frames}, or null while it runs. */
const lastJob = (page, type) => page.evaluate((type) => {
  const log = window.__spy.log;
  let out = null;
  for (const e of log) if (e.dir === 'out' && e.type === type) out = e;
  if (!out) return null;
  const rep = log.find((e) => e.dir === 'in' && (e.type === type || e.type === 'error') && e.id === out.id);
  return rep ? { id: out.id, ms: rep.t - out.t, tOut: out.t, tIn: rep.t, type: rep.type, frames: Array.isArray(rep.frames) ? rep.frames.length : undefined } : null;
}, type);
/** Wait for a job of `type` posted after `n` were, and for its reply. */
async function jobAfter(page, type, n, timeout = 60_000) {
  await expect.poll(() => countOut(page, type), { timeout }).toBeGreaterThan(n);
  let r = null;
  await expect.poll(async () => (r = await lastJob(page, type)) !== null, { timeout }).toBe(true);
  expect(r.type, `${type} job replied without an error`).toBe(type);
  return r;
}
/** Change a radio (if it isn't already) and return the render it caused, once developed. */
async function change(page, dd, name, value) {
  if (await dd.radio(name, value).isChecked()) return null;
  const n = await countOut(page, 'render');
  await dd.choose(name, value);
  const r = await jobAfter(page, 'render', n);
  await dd.developed();
  return r;
}
/** Open a file and return the first render after its photo message, once developed. */
async function openAndRender(page, dd, file, timeout = 60_000) {
  const photos = await countOut(page, 'photo');
  await dd.openFile(file);
  await expect.poll(() => countOut(page, 'photo'), { timeout }).toBeGreaterThan(photos);
  const r = await page.evaluate(() => {
    const log = window.__spy.log, i = log.findLastIndex((e) => e.dir === 'out' && e.type === 'photo');
    return log.slice(i).find((e) => e.dir === 'out' && e.type === 'render')?.id;
  });
  let job = null;
  await expect.poll(async () => (job = await page.evaluate((id) => {
    const log = window.__spy.log, out = log.find((e) => e.dir === 'out' && e.type === 'render' && e.id === id), rep = log.find((e) => e.dir === 'in' && e.type === 'render' && e.id === id);
    return out && rep ? { id, ms: rep.t - out.t, tOut: out.t, tIn: rep.t } : null;
  }, r)) !== null, { timeout }).toBe(true);
  await dd.developed();
  return job;
}
/** After a print with a fixed palette the worker works out the photo's palette for its tile; wait for it. */
const photoPaletteDone = (page) => expect.poll(() => countIn(page, 'photoPalette'), { timeout: 30_000 }).toBeGreaterThan(0);

/** CDP metrics for the page. */
async function cdpFor(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  return {
    cdp,
    async heap() { return (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'JSHeapUsedSize').value; },
    async gc() { await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage'); },
    async dom() { return cdp.send('Memory.getDOMCounters'); },
  };
}

/** One record per test in the reporter output (the lead repeats the timings on an idle machine). */
function report(testInfo, id, data) {
  console.log(`${id} ${JSON.stringify(data)}`);
  testInfo.annotations.push({ type: 'perf', description: JSON.stringify(data) });
}

// ================================================================================================================
// NFR-001 Worker render time per method and palette (P1)
// ================================================================================================================
test('NFR-001 Worker render time per method and palette @perf', async ({ page, dd }, testInfo) => {
  test.setTimeout(300_000);
  await installWorkerSpy(page);
  await dd.goto();
  await dd.sample('harbour');
  await photoPaletteDone(page);
  const cells = {};
  for (let run = 0; run < 3; run++) {
    for (const w of [320, 640]) {
      await change(page, dd, 'width', w); // warm-up: the resize for this width is cached from here on
      for (const p of ['bit1', 'retro16']) {
        await change(page, dd, 'palette', p);
        for (const m of METHODS) {
          const r = await change(page, dd, 'method', m);
          expect(r, `${w}/${p}/${m}: a render reply`).not.toBeNull();
          (cells[`${w}/${p}/${m}`] ??= []).push(r.ms);
        }
      }
    }
  }
  const med = Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, r1(median(v))]));
  report(testInfo, 'NFR-001', { medians: med, runs: Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, v.map(r1)])) });
  expect(Object.keys(med), '24 medians').toHaveLength(24);
  for (const [k, v] of Object.entries(med)) expect.soft(v, `${k} median ≤ ${k.startsWith('320') ? 40 : 120} ms`).toBeLessThanOrEqual(k.startsWith('320') ? 40 : 120);
});

// ================================================================================================================
// NFR-002 2048 working copy: resize and photo palette (P1)
// ================================================================================================================
test('NFR-002 2048 working copy: resize and photo palette @perf @big', async ({ page, dd }, testInfo) => {
  test.setTimeout(300_000);
  await installWorkerSpy(page);
  const big = F('big-8064x6048.jpg');
  const t = { resize640: [], kmeans: [], median: [], bit1: [] };
  let tile = 0;
  for (let run = 0; run < 3; run++) {
    await dd.goto();
    await openAndRender(page, dd, big);
    await expect.soft(dd.$('pWork')).toHaveText('worked at 2048×1536');
    await photoPaletteDone(page);
    t.resize640.push((await change(page, dd, 'width', 640)).ms); // cold resize of the working copy
    await change(page, dd, 'palette', 'photo');
    await expect(dd.radio('algo', 'kmeans')).toBeChecked();
    while ((await dd.kOut.textContent()) !== '32') await dd.kPlus.click();
    const n = await countOut(page, 'render');
    if (n) await expect.poll(async () => (await lastJob(page, 'render')) !== null, { timeout: 60_000 }).toBe(true);
    await dd.developed();
    tile = await page.locator('#photoSw i').count();
    t.kmeans.push((await openAndRender(page, dd, big)).ms); // new photo: caches cleared, settings kept
    await change(page, dd, 'algo', 'median');
    t.median.push((await openAndRender(page, dd, big)).ms);
    await change(page, dd, 'palette', 'bit1');
    t.bit1.push((await openAndRender(page, dd, big)).ms);
  }
  const m = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, r1(median(v))]));
  const d = { kmeansMinusBit1: r1(m.kmeans - m.bit1), medianMinusBit1: r1(m.median - m.bit1) };
  report(testInfo, 'NFR-002', { medians: m, ...d, runs: t, tileColours: tile });
  expect.soft(m.resize640, 'step 2 (cold resize to 640) ≤ 250 ms').toBeLessThanOrEqual(250);
  expect.soft(d.kmeansMinusBit1, 'k-means 32 − bit1 ≤ 350 ms').toBeLessThanOrEqual(350);
  expect.soft(d.medianMinusBit1, 'median cut 32 − bit1 ≤ 150 ms').toBeLessThanOrEqual(150);
  expect.soft(tile, 'From this photo tile ≤ 32 colours').toBeLessThanOrEqual(32);
  expect.soft(tile).toBeGreaterThan(0);
});

// ================================================================================================================
// NFR-003 Contact sheet time (P2)
// ================================================================================================================
test('NFR-003 Contact sheet time @perf', async ({ page, dd }, testInfo) => {
  test.setTimeout(180_000);
  await installWorkerSpy(page);
  await dd.goto();
  await dd.sample('harbour');
  await photoPaletteDone(page);
  async function sheet() {
    const n = await countOut(page, 'sheet');
    await dd.choose('view', 'sheet');
    const r = await jobAfter(page, 'sheet', n);
    expect.soft(r.frames, 'the sheet reply carries 6 frames').toBe(6);
    await dd.developed();
    await dd.choose('view', 'preview');
    return r.ms;
  }
  async function strength(v) {
    const n = await countOut(page, 'render');
    await dd.strength.fill(String(v));
    await jobAfter(page, 'render', n);
    await dd.developed();
  }
  const t = { '320 1-bit': [], '640 Retro 16': [] };
  t['320 1-bit'].push(await sheet());
  for (const v of [99, 98]) { await strength(v); t['320 1-bit'].push(await sheet()); }
  await change(page, dd, 'width', 640);
  await change(page, dd, 'palette', 'retro16');
  t['640 Retro 16'].push(await sheet());
  for (const v of [97, 96]) { await strength(v); t['640 Retro 16'].push(await sheet()); }
  const m = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, r1(median(v))]));
  report(testInfo, 'NFR-003', { medians: m, runs: t });
  expect.soft(m['320 1-bit'], '320×240 1-bit sheet ≤ 300 ms').toBeLessThanOrEqual(300);
  expect.soft(m['640 Retro 16'], '640×480 Retro 16 sheet ≤ 900 ms').toBeLessThanOrEqual(900);
});

// ================================================================================================================
// NFR-005 Export encode time (P2)
// ================================================================================================================
test('NFR-005 Export encode time @perf', async ({ page, dd }, testInfo) => {
  test.setTimeout(180_000);
  await installWorkerSpy(page);
  await dd.goto();
  await dd.sample('harbour');
  await photoPaletteDone(page);
  async function job(act) {
    const n = await countOut(page, 'export');
    await act();
    const r = await jobAfter(page, 'export', n);
    await expect(dd.expInfo).toHaveText(/\d+(\.\d+)? (KB|MB|bytes)$/);
    await expect.soft(dd.saveBtn, '#saveBtn is enabled once the size is shown').toBeEnabled();
    return r.ms;
  }
  const open = async () => { await dd.exportBtn.click(); await expect(dd.exportDlg).toBeVisible(); };
  const t = { '1-bit ×4': [], '1-bit ×8': [], 'Retro 16 640 ×4': [] };
  for (let run = 0; run < 3; run++) {
    await change(page, dd, 'width', 320);
    await change(page, dd, 'palette', 'bit1');
    t['1-bit ×4'].push(await job(open));
    await expect(dd.radio('scale', 4)).toBeChecked();
    t['1-bit ×8'].push(await job(() => dd.choose('scale', 8)));
    await page.keyboard.press('Escape');
    await change(page, dd, 'width', 640);
    await change(page, dd, 'palette', 'retro16');
    t['Retro 16 640 ×4'].push(await job(open));
    await expect(dd.radio('scale', 4)).toBeChecked();
    await expect(dd.expInfo).toContainText('4-bit');
    await page.keyboard.press('Escape');
  }
  const m = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, r1(median(v))]));
  report(testInfo, 'NFR-005', { medians: m, runs: t });
  expect.soft(m['1-bit ×4'], '1-bit ×4 ≤ 200 ms').toBeLessThanOrEqual(200);
  expect.soft(m['1-bit ×8'], '1-bit ×8 ≤ 400 ms').toBeLessThanOrEqual(400);
  expect.soft(m['Retro 16 640 ×4'], 'Retro 16 640×480 ×4 ≤ 700 ms').toBeLessThanOrEqual(700);
});

// ================================================================================================================
// NFR-006 Export at exactly the pixel limit (P1)
// ================================================================================================================
function squarePng() { // square-2048.png: 2048×2048 sRGB diagonal grey gradient (8-bit greyscale)
  const T = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = T[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const o = Buffer.alloc(12 + data.length); o.writeUInt32BE(data.length, 0); o.write(type, 4, 'latin1'); data.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + data.length)), 8 + data.length); return o; };
  const W = 2048, raw = Buffer.alloc((W + 1) * W);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) raw[y * (W + 1) + 1 + x] = Math.round(((x + y) * 255) / (2 * W - 2));
  const hd = Buffer.alloc(13); hd.writeUInt32BE(W, 0); hd.writeUInt32BE(W, 4); hd[8] = 8; hd[9] = 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', hd), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('NFR-006 Export at exactly the pixel limit @perf', async ({ page, dd }, testInfo) => {
  test.setTimeout(120_000);
  const file = testInfo.outputPath('square-2048.png');
  writeFileSync(file, squarePng());
  await installWorkerSpy(page);
  await dd.goto();
  await openAndRender(page, dd, file);
  const n = await countOut(page, 'render');
  const t0 = Date.now();
  await dd.widthNum.fill('2048');
  await dd.widthNum.press('Enter');
  const render = await jobAfter(page, 'render', n, 10_000);
  await dd.developed(10_000);
  const developedMs = Date.now() - t0;
  await expect.soft(dd.readout).toHaveText('2048 × 2048 photo → 2048 × 2048 print');
  const ex = await countOut(page, 'export');
  await dd.exportBtn.click();
  await expect(dd.exportDlg).toBeVisible();
  if (!(await dd.radio('scale', 2).isChecked())) await dd.choose('scale', 2);
  const exportJob = await jobAfter(page, 'export', ex, 30_000);
  await expect(dd.expInfo).toHaveText(/\d+(\.\d+)? (KB|MB|bytes)$/);
  const outs = await page.locator('#scaleOut span').allTextContents();
  expect.soft(outs.slice(0, 2), 'scale outputs ×1 and ×2').toEqual(['2048×2048', '4096×4096']);
  await expect.soft(dd.radio('scale', 1), '×1 enabled').toBeEnabled();
  await expect.soft(dd.radio('scale', 2), '×2 enabled (exactly 16,777,216 px)').toBeEnabled();
  await expect.soft(dd.radio('scale', 4), '×4 disabled').toBeDisabled();
  await expect.soft(dd.radio('scale', 8), '×8 disabled').toBeDisabled();
  await expect.soft(page.locator('#scaleWhy'), 'the reason is shown').toBeVisible();
  await expect.soft(page.locator('#scaleWhy'), 'reason: "Too big for this device" (spec)').toHaveText(/too big for this device/i);
  const download = await dd.save();
  const buf = await (await import('node:fs')).promises.readFile(await download.path());
  const ih = { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), depth: buf[24] };
  expect.soft(ih, 'IHDR').toEqual({ w: 4096, h: 4096, depth: 1 });
  const decoded = await page.evaluate(async (b64) => {
    try { const b = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))])); return [b.width, b.height]; } catch (e) { return String(e); }
  }, buf.toString('base64'));
  expect.soft(decoded, 'createImageBitmap decodes it').toEqual([4096, 4096]);
  report(testInfo, 'NFR-006', { renderMs: r1(render.ms), developedMs, exportMs: r1(exportJob.ms), bytes: buf.length });
  expect.soft(exportJob.ms, 'export job ≤ 5 s').toBeLessThanOrEqual(5000);
});

// ================================================================================================================
// NFR-007 Main thread stays responsive while dragging (P1) and NFR-008 live preview cadence (P1)
// ================================================================================================================
const OBSERVERS = () => {
  window.__lt = [];
  window.__ev = [];
  new PerformanceObserver((l) => window.__lt.push(...l.getEntries().map((e) => ({ s: e.startTime, d: e.duration })))).observe({ type: 'longtask' });
  new PerformanceObserver((l) => window.__ev.push(...l.getEntries().map((e) => ({ n: e.name, s: e.startTime, d: e.duration })))).observe({ type: 'event', durationThreshold: 16 });
  document.addEventListener('pointerdown', () => { window.__down = performance.now(); }, true);
  document.addEventListener('pointerup', () => { window.__up = performance.now(); }, true);
};
/** Drag a slider's thumb from its centre (value 0 for −100..100) along `dirs` (one entry per 1 px move), paced to
 *  one move every `stepMs` of wall time (the case is about elapsed time). */
async function drag(page, slider, dirs, stepMs) {
  await slider.scrollIntoViewIfNeeded();
  const box = await slider.boundingBox();
  let x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  const t0 = Date.now();
  for (const [i, d] of dirs.entries()) {
    x += d;
    await page.mouse.move(x, y);
    const wait = t0 + (i + 1) * stepMs - Date.now();
    if (wait > 0) await sleep(wait);
  }
  await page.mouse.up();
  return Date.now() - t0;
}
const sign = (v) => (v > 0 ? `\\+${v}` : v < 0 ? `[−-]${-v}` : '0'); // as a RegExp source; UI-035 accepts either minus

test('NFR-007 Main thread stays responsive while dragging @perf', async ({ page, dd }, testInfo) => {
  test.setTimeout(120_000);
  await installWorkerSpy(page);
  await dd.goto();
  await dd.sample('harbour');
  await photoPaletteDone(page);
  await change(page, dd, 'width', 640);
  await change(page, dd, 'palette', 'retro16');
  await dd.choose('zoom', '2');
  await dd.developed();
  await page.evaluate(OBSERVERS);
  const dirs = Array.from({ length: 120 }, (_, i) => (Math.floor(i / 40) % 2 ? -1 : 1));
  const dragMs = await drag(page, dd.brightness, dirs, 16);
  await sleep(1_000); // "wait 1 s": the second after the drag is part of the measurement
  await expect.poll(() => lastJob(page, 'render'), { timeout: 10_000 }).not.toBeNull();
  const last = await lastJob(page, 'render');
  const m = await page.evaluate(() => ({ down: window.__down, up: window.__up, lt: window.__lt, ev: window.__ev }));
  const longtasks = m.lt.filter((e) => e.s >= m.down && e.s <= m.up + 1000);
  const evs = m.ev.filter((e) => ['pointerdown', 'pointermove', 'pointerup', 'input', 'change'].includes(e.n));
  const maxEvent = Math.max(0, ...evs.map((e) => e.d));
  const afterUp = last.tIn - m.up;
  const value = +(await dd.brightness.inputValue());
  report(testInfo, 'NFR-007', { dragMs, longtasks, maxEvent, events: evs.length, newestRenderAfterUpMs: r1(afterUp), value });
  expect.soft(longtasks, '0 long tasks during the drag and the second after').toEqual([]);
  expect.soft(maxEvent, 'largest Event Timing duration ≤ 100 ms').toBeLessThanOrEqual(100);
  expect.soft(afterUp, 'newest render reply ≤ 300 ms after mouse.up').toBeLessThanOrEqual(300);
  await expect.soft(page.locator('#brightness-out'), '#brightness-out shows the final value').toHaveText(new RegExp(`^${sign(value)}$`));
});

const CONTRAST_DIRS = [30, -30, 30, -30, 60].flatMap((n) => Array(Math.abs(n)).fill(Math.sign(n))); // 180 moves, net +60 px
async function cadence(page, dd) {
  await installWorkerSpy(page);
  await dd.goto();
  await dd.sample('harbour');
  await photoPaletteDone(page);
  await page.evaluate(OBSERVERS);
  const dragMs = await drag(page, dd.contrast, CONTRAST_DIRS, 16.7);
  await sleep(1_000); // collect the post that follows mouse.up
  const m = await page.evaluate(() => ({ down: window.__down, up: window.__up, posts: window.__spy.log.filter((e) => e.dir === 'out' && e.type === 'render').map((e) => e.t) }));
  const during = m.posts.filter((t) => t >= m.down && t <= m.up), after = m.posts.filter((t) => t > m.up);
  const gaps = during.slice(1).map((t, i) => t - during[i]);
  return { dragMs, during: during.length, after: after.length, firstAfterUpMs: after.length ? r1(after[0] - m.up) : null, minGap: gaps.length ? r1(Math.min(...gaps)) : null, gaps: gaps.map(r1) };
}

test('NFR-008 (normal) Live preview cadence @perf', async ({ page, dd }, testInfo) => {
  test.setTimeout(120_000);
  const c = await cadence(page, dd);
  report(testInfo, 'NFR-008 (normal)', c);
  expect.soft(c.during, 'renders posted during the drag ≥ 20').toBeGreaterThanOrEqual(20);
  expect.soft(c.during, 'renders posted during the drag ≤ 31').toBeLessThanOrEqual(31);
  expect.soft(c.minGap, 'every gap between consecutive posts ≥ 90 ms').toBeGreaterThanOrEqual(90);
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('NFR-008 (reduced motion) Live preview cadence @perf', async ({ page, dd }, testInfo) => {
    test.setTimeout(120_000);
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
    const c = await cadence(page, dd);
    report(testInfo, 'NFR-008 (reduced motion)', c);
    expect.soft(c.during, '0 posts during the drag').toBe(0);
    expect.soft(c.after, 'exactly 1 post after mouse.up').toBe(1);
    expect.soft(c.firstAfterUpMs, 'posted ≤ 100 ms after mouse.up').toBeLessThanOrEqual(100);
  });
});

// ================================================================================================================
// NFR-009 Opening a 48 MP photo (P0)
// ================================================================================================================
const OPEN_PROBE = () => {
  window.__sizes = [];
  for (const prop of ['width', 'height']) {
    const d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, prop);
    Object.defineProperty(HTMLCanvasElement.prototype, prop, { configurable: true, get: d.get, set(v) { window.__sizes.push({ kind: `canvas.${prop}`, v: +v }); d.set.call(this, v); } });
  }
  const OC = window.OffscreenCanvas;
  window.OffscreenCanvas = class extends OC { constructor(w, h) { window.__sizes.push({ kind: 'OffscreenCanvas', w, h }); super(w, h); } };
  const cib = window.createImageBitmap;
  window.createImageBitmap = async function (...a) { const b = await cib.apply(this, a); window.__sizes.push({ kind: 'ImageBitmap', w: b.width, h: b.height }); return b; };
  window.__st = [];
  window.__exp = [];
  window.__lt = [];
  new PerformanceObserver((l) => window.__lt.push(...l.getEntries().map((e) => ({ s: e.startTime, d: e.duration })))).observe({ type: 'longtask' });
  document.addEventListener('DOMContentLoaded', () => {
    const st = document.getElementById('status'), ex = document.getElementById('exportPh');
    new MutationObserver(() => window.__st.push({ t: performance.now(), text: st.textContent.replace(/\s+/g, ' ').trim() })).observe(st, { childList: true, subtree: true, characterData: true });
    new MutationObserver(() => window.__exp.push({ t: performance.now(), text: ex.textContent.replace(/\s+/g, ' ').trim() })).observe(ex, { childList: true, subtree: true, characterData: true });
  });
};
const tooBig = (sizes) => sizes.filter((s) => (s.v ?? 0) > 2048 || (s.w ?? 0) > 2048 || (s.h ?? 0) > 2048);

test('NFR-009 Opening a 48 MP photo @perf @big', async ({ page, dd }, testInfo) => {
  test.setTimeout(240_000);
  await installWorkerSpy(page);
  await page.addInitScript(OPEN_PROBE);
  const m = await cdpFor(page);
  const runs = [];
  for (let run = 0; run < 3; run++) {
    await dd.goto();
    await dd.sample('harbour');
    await photoPaletteDone(page);
    const baseline = await m.heap();
    const photos = await countOut(page, 'photo');
    const t0 = await page.evaluate(() => performance.now());
    await dd.openFile(F('big-8064x6048.jpg'));
    let peak = baseline, job = null;
    for (const until = Date.now() + 60_000; Date.now() < until;) {
      peak = Math.max(peak, await m.heap());
      job = await page.evaluate((n) => {
        const log = window.__spy.log, outs = log.filter((e) => e.dir === 'out' && e.type === 'photo');
        if (outs.length <= n) return null;
        const i = log.indexOf(outs[n]), out = log.slice(i).find((e) => e.dir === 'out' && e.type === 'render');
        const rep = out && log.find((e) => e.dir === 'in' && e.type === 'render' && e.id === out.id);
        return rep ? { tIn: rep.t } : null;
      }, photos);
      if (job) break;
      await sleep(100); // Performance.getMetrics is polled every 100 ms (case step 2)
    }
    expect(job, 'the 48 MP photo developed').not.toBeNull();
    await dd.developed();
    const p = await page.evaluate((t0) => ({ st: window.__st.filter((e) => e.t >= t0), lt: window.__lt.filter((e) => e.s >= t0), sizes: window.__sizes }), t0);
    const opening = p.st.filter((e) => e.text.includes('Opening photo…'));
    const before = p.st.filter((e) => e.t <= job.tIn);
    const m1 = 'Opening photo… · 8064 × 6048 · Floyd–Steinberg · 1-bit', named = 'Opening photo… · big-8064x6048.jpg';
    const iM1 = before.findIndex((e) => e.text === m1);
    runs.push({
      firstOpening: opening[0]?.text ?? null, firstOpeningMs: opening[0] ? r1(opening[0].t - t0) : null,
      m1Logged: iM1 >= 0, namedAfterM1: iM1 >= 0 && before.slice(iM1 + 1).some((e) => e.text === named),
      developedMs: r1(job.tIn - t0), heapDeltaMB: r1((peak - baseline) / MB), longestLongTask: r1(Math.max(0, ...p.lt.filter((e) => e.s <= job.tIn).map((e) => e.d))),
      tooBig: tooBig(p.sizes), statuses: [...new Set(opening.map((e) => e.text))],
    });
    await expect.soft(dd.$('pName')).toHaveAttribute('title', 'big-8064x6048.jpg');
    await expect.soft(dd.$('pDims')).toHaveText('8064 × 6048 px');
    await expect.soft(dd.$('pWork')).toHaveText('worked at 2048×1536');
    await expect.soft(dd.readout).toHaveText('8064 × 6048 photo → 320 × 240 print');
  }
  const med = (k) => r1(median(runs.map((r) => r[k])));
  const summary = { developedMs: med('developedMs'), firstOpeningMs: med('firstOpeningMs'), heapDeltaMB: med('heapDeltaMB'), longestLongTask: med('longestLongTask') };
  report(testInfo, 'NFR-009', { medians: summary, runs });
  for (const r of runs) {
    expect.soft(r.firstOpening, 'first "Opening photo…" status (Q8)').toBe('Opening photo… · big-8064x6048.jpg');
    expect.soft(r.m1Logged, 'before Developed the log holds "Opening photo… · 8064 × 6048 · Floyd–Steinberg · 1-bit" (Q8, board M1)').toBe(true);
    expect.soft(r.namedAfterM1, 'no file-name form after it').toBe(false);
    expect.soft(r.tooBig, 'no canvas, OffscreenCanvas or ImageBitmap over 2048').toEqual([]);
  }
  expect.soft(summary.firstOpeningMs, 'first status logged ≤ 100 ms after setInputFiles').toBeLessThanOrEqual(100);
  expect.soft(summary.developedMs, 'Developed ≤ 3,000 ms').toBeLessThanOrEqual(3000);
  expect.soft(summary.heapDeltaMB, 'peak JSHeapUsedSize − baseline ≤ 100 MB').toBeLessThanOrEqual(100);
  expect.soft(summary.longestLongTask, 'longest long task ≤ 200 ms').toBeLessThanOrEqual(200);
});

// ================================================================================================================
// NFR-010 Big photo on a throttled phone (P2)
// ================================================================================================================
test('NFR-010 Big photo on a throttled phone @perf @big @phone', async ({ page, dd }, testInfo) => {
  test.setTimeout(180_000);
  await installWorkerSpy(page);
  await page.addInitScript(OPEN_PROBE);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await dd.goto();
  await expect(dd.drop).toBeVisible(); // M5, the phone empty state
  await dd.sample('harbour');
  await photoPaletteDone(page);
  await page.evaluate(() => {
    window.__gap = 0;
    let last = performance.now();
    const f = (t) => { window.__gap = Math.max(window.__gap, t - last); last = t; if (!window.__stopRaf) requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
  const t0 = await page.evaluate(() => performance.now());
  const rts = [];
  let on = true;
  const loop = (async () => {
    while (on) {
      const s = Date.now();
      await page.evaluate(() => 1);
      rts.push(Date.now() - s);
      await sleep(500); // the case times an evaluate every 500 ms
    }
  })();
  const job = await openAndRender(page, dd, F('big-8064x6048.jpg'), 30_000).finally(async () => { on = false; await loop; });
  const p = await page.evaluate((t0) => { window.__stopRaf = true; return { gap: window.__gap, exp: window.__exp.filter((e) => e.t >= t0).map((e) => e.text) }; }, t0);
  const developedMs = r1(job.tIn - t0);
  report(testInfo, 'NFR-010', { developedMs, maxFrameGap: r1(p.gap), maxEvaluateMs: Math.max(...rts), evaluates: rts.length, exportPh: [...new Set(p.exp)] });
  expect.soft(p.exp, '#exportPh reads "Opening photo…" while decoding (M1)').toContain('Opening photo…');
  expect.soft(developedMs, 'Developed ≤ 10 s').toBeLessThanOrEqual(10_000);
  expect.soft(p.gap, 'largest frame gap ≤ 1,000 ms').toBeLessThanOrEqual(1000);
  expect.soft(Math.max(...rts), 'every evaluate round trip ≤ 1 s').toBeLessThanOrEqual(1000);
});

// ================================================================================================================
// NFR-011 Memory stays flat over 30 opens (P1)
// ================================================================================================================
test('NFR-011 Memory stays flat over 30 opens @perf @big', async ({ page, dd }, testInfo) => {
  test.setTimeout(400_000);
  await installWorkerSpy(page);
  await page.addInitScript(() => {
    window.__blobs = { mark: false, live: new Set() };
    const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
    URL.createObjectURL = function (o) { const u = create.call(URL, o); if (window.__blobs.mark) window.__blobs.live.add(u); return u; };
    URL.revokeObjectURL = function (u) { window.__blobs.live.delete(u); return revoke.call(URL, u); };
  });
  const m = await cdpFor(page);
  await dd.goto();
  const cycle = ['tall-768x1024.png', 'narrow-300x200.png', 'transparent.png', 'exif-orient6.jpg', 'cmyk.jpg'];
  const order = [];
  for (let i = 1, c = 0; i <= 30; i++) order.push(i % 10 === 0 ? 'big-8064x6048.jpg' : cycle[c++ % cycle.length]);
  const workers = [];
  let base = null;
  for (const [i, name] of order.entries()) {
    await openAndRender(page, dd, F(name));
    workers.push(page.workers().length);
    await page.evaluate(() => window.__spy.clear()); // keep the probe's own log out of the heap figures
    if (i === 0) {
      await m.gc();
      base = { heap: await m.heap(), dom: await m.dom() };
      await page.evaluate(() => { window.__blobs.mark = true; });
    }
  }
  await sleep(3_000); // "final after open 30 + 3 s"
  await m.gc();
  const fin = { heap: await m.heap(), dom: await m.dom() };
  const blobs = await page.evaluate(() => window.__blobs.live.size);
  const d = { heapMB: r1((fin.heap - base.heap) / MB), nodes: fin.dom.nodes - base.dom.nodes, listeners: fin.dom.jsEventListeners - base.dom.jsEventListeners, liveBlobUrls: blobs };
  report(testInfo, 'NFR-011', { ...d, base: { heapMB: r1(base.heap / MB), ...base.dom }, final: { heapMB: r1(fin.heap / MB), ...fin.dom }, workers: [...new Set(workers)] });
  expect.soft(d.heapMB, 'JSHeapUsedSize ≤ +8 MB').toBeLessThanOrEqual(8);
  expect.soft(d.nodes, 'DOM nodes ≤ +50').toBeLessThanOrEqual(50);
  expect.soft(d.listeners, 'jsEventListeners ≤ +10').toBeLessThanOrEqual(10);
  expect.soft(blobs, 'unrevoked blob URLs created after the baseline ≤ 1').toBeLessThanOrEqual(1);
  expect.soft([...new Set(workers)], 'page.workers().length is 1 throughout').toEqual([1]);
  await expect.soft(dd.toasts.locator('> *'), '#toasts has 0 children').toHaveCount(0);
  await expect.soft(dd.$('pName')).toHaveAttribute('title', order[29]);
});

// ================================================================================================================
// NFR-012 Undo history capped at 50 (P1)
// ================================================================================================================
test('NFR-012 Undo history capped at 50 @perf', async ({ page, dd }, testInfo) => {
  test.setTimeout(240_000);
  await installWorkerSpy(page);
  const m = await cdpFor(page);
  await dd.goto();
  await dd.sample('harbour');
  await photoPaletteDone(page);
  await dd.brightness.focus();
  for (let i = 0; i < 60; i++) await page.keyboard.press('ArrowRight');
  await expect(dd.brightness).toHaveValue('60');
  await page.evaluate(() => document.activeElement.blur());
  const undo = [];
  for (let k = 1; k <= 60; k++) {
    await page.keyboard.press('Control+z');
    undo.push(await dd.brightness.inputValue());
    if (k === 50) await expect.soft(dd.undo, '#undo disabled after 50 undos').toBeDisabled();
  }
  for (let k = 1; k <= 50; k++) expect.soft(undo[k - 1], `after undo ${k}`).toBe(String(60 - k));
  expect.soft(undo.slice(50), 'undos 51–60 leave "10"').toEqual(Array(10).fill('10'));
  const redo = [];
  for (let k = 1; k <= 60; k++) {
    await page.keyboard.press('Control+y');
    redo.push(await dd.brightness.inputValue());
    if (k === 50) await expect.soft(dd.redo, '#redo disabled after 50 redos').toBeDisabled();
  }
  expect.soft(redo[49], 'after 50 redos').toBe('60');
  expect.soft(redo.slice(50), 'redos 51–60 change nothing').toEqual(Array(10).fill('60'));
  const settle = async () => {
    await expect.poll(async () => (await lastJob(page, 'render')) !== null, { timeout: 60_000 }).toBe(true);
    await dd.developed();
    await page.evaluate(() => window.__spy.clear());
    await m.gc();
    return m.heap();
  };
  const h4 = await settle();
  await dd.brightness.focus();
  for (let i = 0; i < 500; i++) await page.keyboard.press(i % 2 ? 'ArrowLeft' : 'ArrowRight');
  await page.evaluate(() => document.activeElement.blur());
  const h5 = await settle();
  report(testInfo, 'NFR-012', { heapGrowthKB: r1((h5 - h4) / 1024), h4MB: r1(h4 / MB), h5MB: r1(h5 / MB) });
  expect.soft(h5 - h4, 'heap growth over 500 commits ≤ 1 MB').toBeLessThanOrEqual(MB);
});

// ================================================================================================================
// NFR-013 Cold load weight and speed (P2)
// ================================================================================================================
test('NFR-013 Cold load weight and speed @perf', async ({ page }, testInfo) => {
  const responses = [];
  page.on('response', (r) => responses.push(r));
  await page.addInitScript(() => {
    window.__strip = null;
    const painted = (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < d.length; i++) if (d[i]) return true; return false; };
    const check = () => {
      const cs = document.querySelectorAll('[data-sample] canvas');
      if (cs.length === 4 && [...cs].every(painted)) { window.__strip = performance.now(); return; }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
  await page.goto('http://localhost:4174/');
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => page.evaluate(() => window.__strip)).not.toBeNull();
  const t = await page.evaluate(() => ({ dcl: performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd, strip: window.__strip }));
  const http = responses.filter((r) => /^https?:/.test(r.url()));
  let bytes = 0;
  const rows = [];
  for (const r of http) { const n = (await r.body()).length; bytes += n; rows.push(`${r.status()} ${n} ${r.url().replace('http://localhost:4174', '')}`); }
  report(testInfo, 'NFR-013', { bytes, requests: http.length, domContentLoadedMs: r1(t.dcl), stripPaintedMs: r1(t.strip), rows });
  expect.soft(bytes, 'total response bytes ≤ 320 KB (320,000)').toBeLessThanOrEqual(320_000);
  expect.soft(http.length, '≤ 16 requests').toBeLessThanOrEqual(16);
  expect.soft(t.dcl, 'domContentLoaded ≤ 300 ms').toBeLessThanOrEqual(300);
  expect.soft(t.strip, 'film strip painted ≤ 800 ms').toBeLessThanOrEqual(800);
  expect.soft(http.filter((r) => r.status() !== 200).map((r) => `${r.status()} ${r.url()}`), 'every response is 200').toEqual([]);
});
