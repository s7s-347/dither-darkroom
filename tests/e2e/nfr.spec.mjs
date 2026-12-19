// TEST_PLAN §4.5 NFR: robustness, offline, security and export correctness (NFR-004, NFR-014 to NFR-028,
// NFR-030 to NFR-032, NFR-034 to NFR-038). The perf-level cases are in nfr-perf.spec.mjs.
// Expected values come from the plan's Expected column only (§1: the code is never the oracle).
import { test, expect, F, payload, DESKTOP, FILE_URL, ROOT } from './fixtures.mjs';
import { Darkroom } from './pages/darkroom.mjs';
import { installWorkerSpy } from './helpers/worker-spy.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const FORMATS = 'Try a JPG, PNG, GIF, WebP, AVIF or BMP.';
const TOO_LARGE = "It's too large for this browser to decode. Try a smaller copy or a screenshot of it.";
const SIG_HEX = '89504e470d0a1a0a';
const BIT1 = ['#0e0d0c', '#f4f1ea'];
// §2.4 palettes (plan text, not the code)
const SWEETIE16 = ['#1a1c2c', '#5d275d', '#b13e53', '#ef7d57', '#ffcd75', '#a7f070', '#38b764', '#257179', '#29366f', '#3b5dc9', '#41a6f6', '#73eff7', '#f4f4f4', '#94b0c2', '#566c86', '#333c57'];
const METHODS = ['threshold', 'bayer4', 'bayer8', 'blue', 'fs', 'atkinson'];
const PALETTES = ['bit1', 'silver4', 'sepia4', 'pocket', 'retro16', 'custom', 'photo'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (t) => (t ?? '').replace(/\s+/g, ' ').trim();
const units = (s) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

// ---- local helpers (no shared file is changed) ------------------------------------------------------------------

/** IHDR of a PNG buffer. */
const ihdr = (buf) => ({ sig: buf.subarray(0, 8).toString('hex'), w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), depth: buf[24], colorType: buf[25] });

/** A whole PNG with Node's zlib (colour type 0 or 2, depth 8 or 16); px(x, y) gives the channel values. */
function pngBytes(w, h, colorType, depth, px) {
  const T = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = T[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const o = Buffer.alloc(12 + data.length); o.writeUInt32BE(data.length, 0); o.write(type, 4, 'latin1'); data.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + data.length)), 8 + data.length); return o; };
  const ch = colorType === 2 ? 3 : 1, bpc = depth / 8, stride = 1 + w * ch * bpc, raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = px(x, y), o = y * stride + 1 + x * ch * bpc;
    for (let c = 0; c < ch; c++) depth === 16 ? raw.writeUInt16BE(v[c], o + c * 2) : (raw[o + c] = v[c]);
  }
  const hd = Buffer.alloc(13); hd.writeUInt32BE(w, 0); hd.writeUInt32BE(h, 4); hd[8] = depth; hd[9] = colorType;
  return Buffer.concat([Buffer.from(SIG_HEX, 'hex'), chunk('IHDR', hd), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** #cvOut: intrinsic size, CSS size and RGBA. */
const readPrint = (page) => page.evaluate(() => {
  const c = document.getElementById('cvOut'), r = c.getBoundingClientRect();
  return { w: c.width, h: c.height, cssW: r.width, cssH: r.height, data: Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data) };
});
const printDigest = async (page) => { const p = await readPrint(page); return `${p.w}x${p.h}:` + createHash('sha256').update(Buffer.from(p.data)).digest('hex'); };
const hex = (r, g, b) => '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');
/** Distinct colours of the columns (or rows, byRow) from..to of a print. */
function coloursIn(p, from, to, byRow = false) {
  const set = new Set();
  for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
    const v = byRow ? y : x;
    if (v < from || v > to) continue;
    const i = (y * p.w + x) * 4;
    set.add(hex(p.data[i], p.data[i + 1], p.data[i + 2]));
  }
  return [...set].sort();
}

/** Time page.evaluate(() => 1) every 500 ms until stop() (NFR-016). */
function roundTrips(page) {
  const rts = [];
  let on = true;
  const loop = (async () => {
    while (on) {
      const t = Date.now();
      try { await page.evaluate(() => 1); } catch { break; }
      rts.push(Date.now() - t);
      await sleep(500); // the case samples responsiveness every 500 ms (elapsed time is its subject)
    }
  })();
  return { rts, async stop() { on = false; await loop; return Math.max(0, ...rts); } };
}

/** Errors for pages in contexts this spec makes itself (the shared fixture only watches its own page). */
function watch(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  page.on('crash', () => errors.push('crash: the renderer crashed'));
  return errors;
}

const outCount = (page, type) => page.evaluate((t) => window.__spy.log.filter((e) => e.dir === 'out' && e.type === t).length, type);
/** §2.3 Developed for the newest request: its reply arrived (worker spy), then #status and #progress say so. */
async function settled(page, dd) {
  await expect.poll(() => page.evaluate(() => {
    const log = window.__spy.log;
    let last = null;
    for (const e of log) if (e.dir === 'out' && (e.type === 'render' || e.type === 'sheet')) last = e;
    return !!last && log.some((e) => e.dir === 'in' && (e.type === last.type || e.type === 'error') && e.id === last.id);
  }), { timeout: 30_000 }).toBe(true);
  await dd.developed();
}
/** Open a file (or drop it) and wait until the new photo has developed. */
async function openAndSettle(page, dd, files, how = 'file') {
  const n = await outCount(page, 'photo');
  if (how === 'drop') await dd.dropFile(files); else await dd.openFile(files);
  await expect.poll(() => outCount(page, 'photo'), { timeout: 30_000 }).toBeGreaterThan(n);
  await settled(page, dd);
}
async function pick(page, dd, name, value) {
  if (await dd.radio(name, value).isChecked()) return;
  await dd.choose(name, value);
  await settled(page, dd);
}

/** Export at `scale` (opening the popover if needed) and Save; returns the download and its bytes. */
async function exportPng(dd, scale) {
  if (!(await dd.exportDlg.isVisible())) await dd.openExport();
  if (scale && !(await dd.radio('scale', scale).isChecked())) {
    await dd.choose('scale', scale);
    await expect(dd.expInfo).toHaveText(/\d+(\.\d+)? (KB|MB|bytes)/);
  }
  await expect(dd.saveBtn).toBeEnabled();
  const download = await dd.save();
  return { download, buf: readFileSync(await download.path()) };
}

/** Keep P = #cvOut's pixels in the page (NFR-024, NFR-036, NFR-037). */
const snapPrint = (page) => page.evaluate(() => {
  const c = document.getElementById('cvOut');
  window.__P = { w: c.width, h: c.height, d: c.getContext('2d').getImageData(0, 0, c.width, c.height).data };
  return { w: c.width, h: c.height };
});
/** Decode a PNG in Chrome (createImageBitmap, no colour conversion), read it back through an OffscreenCanvas and
 *  compare every pixel with P(⌊X/s⌋, ⌊Y/s⌋), alpha 255. Also returns the distinct colours and a CRC-32 of the RGB. */
const chromeDecode = (page, buf, s) => page.evaluate(async ({ b64, s }) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const oc = new OffscreenCanvas(bmp.width, bmp.height), g = oc.getContext('2d');
  g.drawImage(bmp, 0, 0);
  const d = g.getImageData(0, 0, bmp.width, bmp.height).data, P = window.__P;
  const T = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let mismatches = 0, crc = 0xffffffff, first = null;
  const colours = new Set();
  for (let Y = 0; Y < bmp.height; Y++) for (let X = 0; X < bmp.width; X++) {
    const i = (Y * bmp.width + X) * 4, j = (Math.floor(Y / s) * P.w + Math.floor(X / s)) * 4;
    if (d[i] !== P.d[j] || d[i + 1] !== P.d[j + 1] || d[i + 2] !== P.d[j + 2] || d[i + 3] !== 255) { mismatches++; first ??= { X, Y }; }
    colours.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    for (let k = 0; k < 3; k++) crc = T[(crc ^ d[i + k]) & 0xff] ^ (crc >>> 8);
  }
  return { w: bmp.width, h: bmp.height, mismatches, first, crc: (crc ^ 0xffffffff) >>> 0, colours: [...colours].map((v) => '#' + v.toString(16).padStart(6, '0')).sort() };
}, { b64: buf.toString('base64'), s });
/** Decode a PNG in the page: its size, or the error. */
const decodeSize = (page, buf) => page.evaluate(async (b64) => {
  try {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    return { w: bmp.width, h: bmp.height };
  } catch (e) { return { error: String(e) }; }
}, buf.toString('base64'));

/** The used FontFaces: [{family, weight, status}] (status 'unloaded' faces are not used). */
const fontFaces = (page) => page.evaluate(async () => {
  await document.fonts.ready;
  return [...document.fonts].map((f) => ({ family: f.family.replace(/["']/g, ''), weight: String(f.weight), status: f.status }));
});
function expectFontsLoaded(faces, label = '') {
  const used = faces.filter((f) => f.status !== 'unloaded');
  expect.soft(used.length, `${label} at least one FontFace is used`).toBeGreaterThan(0);
  expect.soft(used.filter((f) => f.status !== 'loaded'), `${label} every used FontFace is "loaded"`).toEqual([]);
}

/** A static server for the cases that need their own origin (python -m http.server, as §2.2). */
async function startServer(port, cwd) {
  const free = await fetch(`http://127.0.0.1:${port}/`).then(() => false, () => true);
  if (!free) throw new Error(`port ${port} is already in use`);
  const proc = spawn('python', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd, stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)) return proc;
    await sleep(100); // polling for the server to listen
  }
  proc.kill();
  throw new Error(`server on ${port} did not start`);
}
async function stopServer(proc) {
  if (!proc || proc.exitCode !== null) return;
  const gone = new Promise((r) => proc.once('exit', r));
  proc.kill();
  await gone;
}
/** The deploy publish set (deploy.yml: cp -r index.html sw.js src _site/) copied into dir. */
function copyPublishSet(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(join(ROOT, 'index.html'), join(dir, 'index.html'));
  cpSync(join(ROOT, 'sw.js'), join(dir, 'sw.js'));
  cpSync(join(ROOT, 'src'), join(dir, 'src'), { recursive: true });
}
const cachedUrls = (page) => page.evaluate(async () => {
  const out = [];
  for (const name of await caches.keys()) out.push(...(await (await caches.open(name)).keys()).map((r) => r.url));
  return out;
});

/** Offline flow used by NFR-004 and NFR-027: fonts, S(harbour), Developed, Export, Save → a valid PNG. */
async function developAndSave(page, dd, label) {
  expectFontsLoaded(await fontFaces(page), label);
  await expect(page).toHaveTitle('Dither Darkroom');
  await dd.sample('harbour');
  const { buf } = await exportPng(dd);
  const h = ihdr(buf);
  expect.soft(h.sig, `${label} PNG signature`).toBe(SIG_HEX);
  expect.soft([h.w, h.h], `${label} PNG size`).toEqual([1280, 960]);
  expect.soft(await decodeSize(page, buf), `${label} the PNG decodes`).toEqual({ w: 1280, h: 960 });
}

// ================================================================================================================
// NFR-004 Hosted under a sub-path, as on GitHub Pages, and offline there (P1)
// ================================================================================================================
test.describe('NFR-004', () => {
  const PAGES = join(ROOT, 'test-results', 'nfr-004', 'pages');
  let server;
  test.beforeAll(async () => {
    copyPublishSet(join(PAGES, 'dither-darkroom'));
    server = await startServer(4176, PAGES);
  });
  test.afterAll(async () => { await stopServer(server); });

  test('NFR-004 Hosted under a sub-path, as on GitHub Pages, and offline there', async ({ browser }) => {
    const BASE = 'http://localhost:4176/dither-darkroom/';
    const context = await browser.newContext({ ...DESKTOP, serviceWorkers: 'allow' });
    const log = [];
    context.on('request', (r) => log.push({ url: r.url(), sw: !!r.serviceWorker() }));
    const statuses = [];
    context.on('response', (r) => statuses.push({ url: r.url(), status: r.status() }));
    const page = await context.newPage();
    const errors = watch(page);
    const dd = new Darkroom(page);
    try {
      await page.goto(BASE);
      const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
      expect.soft(scope, 'registration scope').toBe(BASE);
      await page.reload();
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
      await context.setOffline(true);
      const doc = await page.reload();
      expect.soft(doc.fromServiceWorker(), 'offline: the document comes from the service worker').toBe(true);
      await developAndSave(page, dd, 'offline under the sub-path:');
      const http = log.filter((e) => /^https?:/.test(e.url));
      expect.soft(http.filter((e) => !e.url.startsWith(BASE)).map((e) => e.url), 'every request is under the sub-path').toEqual([]);
      expect.soft(statuses.filter((s) => s.status === 404).map((s) => s.url), 'no request returns 404').toEqual([]);
      expect.soft(errors, 'no page errors').toEqual([]);
      console.log(`NFR-004: scope ${scope}; ${http.length} http requests (${http.filter((e) => e.sw).length} from the service worker); offline document from SW ${doc.fromServiceWorker()}`);
    } finally {
      await context.close();
    }
  });
});

// ================================================================================================================
// NFR-014 Undecodable bytes: empty, random, truncated (P0)
// ================================================================================================================
test('NFR-014 Undecodable bytes: empty, random, truncated', async ({ page, dd }, testInfo) => {
  test.setTimeout(120_000);
  await installWorkerSpy(page);
  await dd.goto();
  // trunc.jpg: the first 50% of a valid 1024×768 baseline JPEG (made in Chrome, written to this test's folder)
  const full = Buffer.from(await page.evaluate(async () => {
    const c = new OffscreenCanvas(1024, 768), g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 1024, 768);
    gr.addColorStop(0, '#203050'); gr.addColorStop(0.5, '#c05030'); gr.addColorStop(1, '#f0d090');
    g.fillStyle = gr; g.fillRect(0, 0, 1024, 768);
    g.fillStyle = '#fff'; for (let i = 0; i < 40; i++) g.fillRect(i * 26, (i * 37) % 700, 12, 60);
    const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
    let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return btoa(s);
  }), 'base64');
  let sof = -1;
  for (let i = 2; i < full.length - 1; i++) if (full[i] === 0xff && full[i + 1] >= 0xc0 && full[i + 1] <= 0xc2) { sof = full[i + 1]; break; }
  expect(sof, 'the source JPEG is baseline (SOF0)').toBe(0xc0);
  const trunc = testInfo.outputPath('trunc.jpg');
  writeFileSync(trunc, full.subarray(0, Math.floor(full.length / 2)));
  const files = [['zero.png', F('zero.png')], ['broken.jpg', F('broken.jpg')], ['trunc.jpg', trunc]];
  const timings = {};

  // 1) empty state
  let truncOpened = false;
  for (const [name, path] of files) {
    const t0 = Date.now();
    await dd.openFile(path);
    let kind;
    await expect.poll(async () => {
      if (await dd.dropErr.isVisible()) return (kind = 'error');
      if ((await dd.app.getAttribute('data-state')) === 'ready' && /developed in/.test(await dd.status.textContent())) return (kind = 'opened');
      return 'pending';
    }, { timeout: 5_000, message: `${name} settles ≤ 5 s` }).not.toBe('pending');
    timings[`empty ${name}`] = Date.now() - t0;
    if (kind === 'opened') {
      expect.soft(name, 'only trunc.jpg may open').toBe('trunc.jpg');
      await dd.developed();
      await expect.soft(dd.$('pDims')).toHaveText('1024 × 768 px');
      truncOpened = true;
      continue;
    }
    await expect.soft(dd.dropErr).toHaveAttribute('role', 'alert');
    await expect.soft(dd.dropErr).toContainText(name);
    await expect.soft(dd.dropErr).toContainText(FORMATS);
    await dd.dropErr.getByRole('button', { name: 'Dismiss' }).click();
    await expect(dd.dropErr).toBeHidden();
    // #dropOpen still works (it opens the file picker) and the film strip is still there
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#dropOpen').click()]);
    expect.soft(chooser.isMultiple()).toBe(false);
    await expect.soft(page.locator('[data-sample="harbour"]')).toBeEnabled();
  }

  // 2) with a photo
  if (truncOpened) await dd.goto();
  await dd.sample('harbour'); // the samples still work after the errors
  const before = { print: await printDigest(page), name: await dd.$('pName').getAttribute('title'), dims: await dd.$('pDims').textContent() };
  const errToasts = page.locator('#toasts .toast[role=alert]');
  let expectedToasts = 0;
  for (const [name, path] of files) {
    const t0 = Date.now();
    const photos = await outCount(page, 'photo');
    await dd.openFile(path);
    let kind;
    await expect.poll(async () => {
      if (await errToasts.count() > expectedToasts) return (kind = 'error');
      if (await outCount(page, 'photo') > photos && /developed in/.test(await dd.status.textContent()) && await dd.progress.isHidden()) return (kind = 'opened');
      return 'pending';
    }, { timeout: 5_000, message: `${name} settles ≤ 5 s` }).not.toBe('pending');
    timings[`photo ${name}`] = Date.now() - t0;
    if (kind === 'opened') {
      expect.soft(name, 'only trunc.jpg may open').toBe('trunc.jpg');
      await settled(page, dd);
      await expect.soft(dd.$('pDims')).toHaveText('1024 × 768 px');
      continue;
    }
    expectedToasts++;
    const toast = errToasts.nth(expectedToasts - 1);
    await expect.soft(toast).toContainText(name);
    await expect.soft(toast).toContainText(FORMATS);
    if (name !== 'trunc.jpg' || kind === 'error') {
      expect.soft(await printDigest(page), `${name}: the previous print is unchanged`).toBe(before.print);
      await expect.soft(dd.$('pName')).toHaveAttribute('title', before.name);
      await expect.soft(dd.$('pDims')).toHaveText(before.dims);
    }
  }
  await sleep(10_000); // spec: error toasts stay until dismissed; the case checks them 10 s later (elapsed time)
  await expect.soft(errToasts).toHaveCount(expectedToasts);
  for (let i = 0; i < expectedToasts; i++) await expect.soft(errToasts.nth(i)).toBeVisible();
  // Export still works
  const { buf } = await exportPng(dd);
  expect.soft(ihdr(buf).sig, 'Export still works').toBe(SIG_HEX);
  console.log(`NFR-014 settle times (ms): ${JSON.stringify(timings)}; trunc opened in empty state: ${truncOpened}`);
  testInfo.annotations.push({ type: 'timings', description: JSON.stringify(timings) });
});

// ================================================================================================================
// NFR-015 Files that aren't photos (P1)
// ================================================================================================================
test("NFR-015 Files that aren't photos", async ({ page, dd }) => {
  test.setTimeout(60_000);
  await installWorkerSpy(page);
  await dd.goto();
  // 1) HEIC in the empty state
  await dd.openFile(F('fake.heic'));
  await expect(dd.dropErr).toBeVisible();
  await expect.soft(dd.dropErr).toHaveText(`Couldn't read “fake.heic”. This browser can't open HEIC photos. ${FORMATS}`);
  await dd.dropErr.getByRole('button', { name: 'Dismiss' }).click();
  await expect(dd.dropErr).toBeHidden();
  // 2) notes.txt via the picker, then dropped
  for (const how of ['picker', 'drop']) {
    if (how === 'picker') await dd.openFile(F('notes.txt')); else await dd.dropFile(payload('notes.txt'));
    await expect(dd.dropErr).toBeVisible();
    await expect.soft(dd.dropErr, `notes.txt (${how}) names the file`).toContainText('“notes.txt”');
    expect.soft(norm(await dd.dropErr.textContent()).endsWith(FORMATS), `notes.txt (${how}) ends with the fix`).toBe(true);
    await expect.soft(dd.app).toHaveAttribute('data-state', 'empty');
    await dd.dropErr.getByRole('button', { name: 'Dismiss' }).click();
  }
  expect.soft(await outCount(page, 'photo'), 'no photo message is posted to the worker').toBe(0);
  // 3) HEIC after a photo
  await dd.sample('harbour');
  await dd.openFile(F('fake.heic'));
  const toast = page.locator('#toasts .toast[role=alert]');
  await expect(toast).toHaveCount(1);
  await expect.soft(toast).toContainText('“fake.heic”');
  await expect.soft(toast).toContainText(`This browser can't open HEIC photos. ${FORMATS}`);
  await sleep(10_000); // spec: errors stay until dismissed; checked 10 s later (elapsed time)
  await expect.soft(toast).toBeVisible();
});

// ================================================================================================================
// NFR-016 400 MP photo never crashes or hangs (P0). @big: run alone, with > 3 GB free (R5).
// ================================================================================================================
test.describe('NFR-016', () => {
  test.setTimeout(120_000);

  /** Wait (≤ 30 s) for exactly one outcome: 'A' opened reduced and developed, or 'B' an error. */
  async function outcome(dd, page, errLocator) {
    const t0 = Date.now();
    let kind = 'pending';
    await expect.poll(async () => {
      if (await errLocator.count() && await errLocator.first().isVisible()) return (kind = 'B');
      const dims = await dd.$('pDims').textContent();
      if (dims === '20000 × 20000 px' && /developed in/.test(await dd.status.textContent()) && await dd.progress.isHidden()) return (kind = 'A');
      return 'pending';
    }, { timeout: 30_000, intervals: [100] }).not.toBe('pending');
    return { kind, ms: Date.now() - t0 };
  }

  test('NFR-016 (empty state) 400 MP photo never crashes or hangs @big', async ({ page, dd }) => {
    await dd.goto();
    const rt = roundTrips(page);
    await dd.openFile(F('huge-20000x20000.png'));
    const { kind, ms } = await outcome(dd, page, dd.dropErr);
    const maxRt = await rt.stop();
    console.log(`NFR-016 (empty) outcome ${kind} after ${ms} ms; max evaluate round trip ${maxRt} ms`);
    if (kind === 'A') {
      await expect.soft(dd.$('pDims')).toHaveText('20000 × 20000 px');
      await expect.soft(dd.$('pWork')).toHaveText('worked at 2048×2048');
      await expect.soft(dd.readout).toHaveText('20000 × 20000 photo → 320 × 320 print');
      await expect.soft(dd.dropErr).toBeHidden();
    } else {
      const text = norm(await dd.dropErr.textContent());
      console.log(`NFR-016 (empty) error text: ${text}`);
      await expect.soft(dd.dropErr).toHaveAttribute('role', 'alert');
      expect.soft(text, 'names the file').toContain('huge-20000x20000.png');
      expect.soft(text, 'the cause is the size (D16)').toContain(TOO_LARGE);
      expect.soft(text, 'never the damaged/unsupported message').not.toMatch(/damaged|can't open its format/);
      await expect.soft(dd.app).toHaveAttribute('data-state', 'empty');
    }
    await expect.soft(dd.status).not.toContainText('Opening photo…');
    expect.soft(maxRt, 'every evaluate round trip ≤ 1 s').toBeLessThanOrEqual(1000);
  });

  test('NFR-016 (after a photo) 400 MP photo never crashes or hangs @big', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    const before = { print: await printDigest(page), name: await dd.$('pName').getAttribute('title'), dims: await dd.$('pDims').textContent() };
    const rt = roundTrips(page);
    await dd.openFile(F('huge-20000x20000.png'));
    const toast = page.locator('#toasts .toast[role=alert]');
    const { kind, ms } = await outcome(dd, page, toast);
    const maxRt = await rt.stop();
    console.log(`NFR-016 (after) outcome ${kind} after ${ms} ms; max evaluate round trip ${maxRt} ms`);
    if (kind === 'A') {
      await expect.soft(dd.$('pDims')).toHaveText('20000 × 20000 px');
      await expect.soft(dd.$('pWork')).toHaveText('worked at 2048×2048');
      await expect.soft(dd.readout).toHaveText('20000 × 20000 photo → 320 × 320 print');
      await expect.soft(toast).toHaveCount(0);
    } else {
      const text = norm(await toast.first().textContent());
      console.log(`NFR-016 (after) toast text: ${text}`);
      expect.soft(text, 'names the file').toContain('huge-20000x20000.png');
      expect.soft(text, 'the cause is the size (D16)').toContain(TOO_LARGE);
      expect.soft(text, 'never the damaged/unsupported message').not.toMatch(/damaged|can't open its format/);
      expect.soft(await printDigest(page), 'previous print unchanged').toBe(before.print);
      await expect.soft(dd.$('pName')).toHaveAttribute('title', before.name);
      await expect.soft(dd.$('pDims')).toHaveText(before.dims);
    }
    await expect.soft(dd.status).not.toContainText('Opening photo…');
    expect.soft(maxRt, 'every evaluate round trip ≤ 1 s').toBeLessThanOrEqual(1000);
  });
});

// ================================================================================================================
// NFR-017 Extreme dimensions: 1×1, 4000×1, 768×1024, 1×70000 (P0). The files open in turn, with a reload before each, so each
// opens with the Defaults: the derived 320-wide prints assume them, and a 1-px photo clamps the kept width to 1.
// ================================================================================================================
test.describe('NFR-017', () => {
  /** Reload, open; ≤ 5 s to Developed or a named error. */
  async function openExtreme(page, dd, file) {
    await page.reload();
    await page.evaluate(() => document.fonts.ready);
    await dd.openFile(F(file));
    let kind;
    await expect.poll(async () => {
      if (await dd.dropErr.isVisible()) return (kind = 'error');
      if (await outCount(page, 'photo') && /developed in/.test(await dd.status.textContent()) && await dd.progress.isHidden()) return (kind = 'developed');
      return 'pending';
    }, { timeout: 5_000, message: `${file} settles ≤ 5 s` }).not.toBe('pending');
    return kind;
  }
  /** Export at the largest enabled scale; returns {scale, ihdr}. */
  async function exportLargest(dd) {
    await dd.openExport();
    const enabled = [];
    for (const k of [1, 2, 4, 8]) if (await dd.radio('scale', k).isEnabled()) enabled.push(k);
    const scale = Math.max(...enabled);
    const { buf } = await exportPng(dd, scale);
    return { scale, ihdr: ihdr(buf) };
  }

  test('NFR-017 Extreme dimensions', async ({ page, dd }) => {
    await installWorkerSpy(page);
    await dd.goto();
    await test.step('1×1', async () => {
      const kind = await openExtreme(page, dd, 'tiny-1x1.png');
      if (kind === 'error') {
        await expect.soft(dd.dropErr).toContainText('tiny-1x1.png');
        return;
      }
      await expect.soft(dd.$('pDims')).toHaveText('1 × 1 px');
      for (const w of [128, 256, 320, 480, 640]) await expect.soft(dd.radio('width', w), `preset ${w} disabled`).toBeDisabled();
      await expect.soft(dd.widthReason).toBeVisible();
      await expect.soft(dd.widthReason).toHaveText('Photo is 1 px wide.');
      const m = norm(await dd.readout.textContent()).match(/→ (\d+) × (\d+) print/);
      expect(m, '#readout gives the print size').not.toBeNull();
      const { scale, ihdr: h } = await exportLargest(dd);
      expect.soft([h.w, h.h], 'IHDR = #readout print size × scale').toEqual([+m[1] * scale, +m[2] * scale]);
    });
    await test.step('4000×1', async () => {
      expect(await openExtreme(page, dd, 'strip-4000x1.png')).toBe('developed');
      await expect.soft(dd.$('pWork')).toHaveText('worked at 2048×1');
      await expect.soft(dd.readout).toHaveText('4000 × 1 photo → 320 × 1 print');
      for (const w of [128, 256, 320, 480, 640]) await expect.soft(dd.radio('width', w), `preset ${w} enabled`).toBeEnabled();
      const { scale, ihdr: h } = await exportLargest(dd);
      expect.soft(scale).toBe(8);
      expect.soft([h.w, h.h], '×8 IHDR').toEqual([2560, 8]);
    });
    await test.step('768×1024', async () => {
      expect(await openExtreme(page, dd, 'tall-768x1024.png')).toBe('developed');
      await expect.soft(dd.readout).toHaveText('768 × 1024 photo → 320 × 427 print');
      await expect.soft(dd.radio('zoom', 'fit')).toBeChecked();
      await expect.soft(dd.reduced).toBeHidden();
      const { cssH, wellH } = await page.evaluate(() => ({ cssH: document.getElementById('cvOut').getBoundingClientRect().height, wellH: document.getElementById('well').clientHeight }));
      expect.soft(cssH, "#cvOut's CSS height ≤ #well clientHeight").toBeLessThanOrEqual(wellH);
      const { ihdr: h } = await exportLargest(dd);
      expect.soft(h.sig).toBe(SIG_HEX);
    });
    await test.step('1×70000', async () => {
      expect(await openExtreme(page, dd, 'strip-1x70000.png')).toBe('developed');
      await expect.soft(dd.readout).toHaveText('1 × 70000 photo → 1 × 2048 print');
      const p = await readPrint(page);
      expect.soft([p.w, p.h], '#cvOut size').toEqual([1, 2048]);
      expect.soft(p.data.filter((v, i) => i % 4 === 3 && v === 255).length, 'opaque dots in #cvOut (a blank canvas has none)').toBe(p.w * p.h);
      const { buf } = await exportPng(dd, 1);
      expect.soft([ihdr(buf).w, ihdr(buf).h], '×1 IHDR').toEqual([1, 2048]);
    });
  });
});

// ================================================================================================================
// NFR-018 to NFR-022: decoder edge cases, read from #cvOut at Threshold and 100%
// ================================================================================================================
async function thresholdAt100(page, dd) {
  await pick(page, dd, 'method', 'threshold');
  await dd.choose('zoom', '1');
  await settled(page, dd);
  return readPrint(page);
}

test('NFR-018 Transparent pixels print as paper', async ({ page, dd }) => {
  await installWorkerSpy(page);
  await dd.goto();
  await openAndSettle(page, dd, F('transparent.png'));
  const p = await thresholdAt100(page, dd);
  expect([p.w, p.h, Math.round(p.cssW), Math.round(p.cssH)], '320×240 at k = 1').toEqual([320, 240, 320, 240]);
  expect.soft(coloursIn(p, 0, 159), 'dots x 0–159').toEqual(['#f4f1ea']);
  expect.soft(coloursIn(p, 160, 319), 'dots x 160–319').toEqual(['#0e0d0c']);
  const px = await page.evaluate(() => { const t = document.getElementById('thumb'); return Array.from(t.getContext('2d').getImageData(Math.floor(t.width / 4), Math.floor(t.height / 2), 1, 1).data); });
  for (const c of px.slice(0, 3)) expect.soft(Math.abs(c - 255), `#thumb pixel ${px} is white ± 2`).toBeLessThanOrEqual(2);
});

test('NFR-019 EXIF orientation is honoured', async ({ page, dd }) => {
  await installWorkerSpy(page);
  await dd.goto();
  await openAndSettle(page, dd, F('exif-orient6.jpg'));
  await expect.soft(dd.$('pDims')).toHaveText('768 × 1024 px');
  await expect.soft(dd.readout).toHaveText('768 × 1024 photo → 320 × 427 print');
  const p = await thresholdAt100(page, dd);
  expect([p.w, p.h]).toEqual([320, 427]);
  expect.soft(coloursIn(p, 0, 200, true), 'dot rows 0–200').toEqual(['#0e0d0c']);
  expect.soft(coloursIn(p, 230, 426, true), 'dot rows 230–426').toEqual(['#f4f1ea']);
});

test('NFR-020 Animated GIF prints its first frame', async ({ page, dd }) => {
  await installWorkerSpy(page);
  await dd.goto();
  await openAndSettle(page, dd, F('animated.gif'));
  const a = await thresholdAt100(page, dd);
  expect([a.w, a.h]).toEqual([320, 240]);
  expect.soft(coloursIn(a, 0, 319), 'first read: all 76,800 dots').toEqual(['#0e0d0c']);
  await sleep(1_500); // the GIF's 500 ms frames would have advanced by now (elapsed time is the subject)
  const b = await readPrint(page);
  expect.soft(coloursIn(b, 0, 319), 'second read: all 76,800 dots').toEqual(['#0e0d0c']);
});

test('NFR-021 SVG with and without an intrinsic size', async ({ page, dd }, testInfo) => {
  await installWorkerSpy(page);
  const sized = testInfo.outputPath('sized.svg');
  writeFileSync(sized, '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect x="80" y="60" width="480" height="360" fill="#ff0000"/></svg>\n');
  // F(no-size.svg) as shipped (it has a viewBox), and a copy with no width, height or viewBox, as the case describes
  const variants = [['no-size.svg', readFileSync(F('no-size.svg'))],
    ['no-size.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="200" height="100" fill="#2b5d9b"/><circle cx="100" cy="50" r="40" fill="#f4c542"/></svg>\n')]];
  const seen = [];
  for (const [i, [name, bytes]] of variants.entries()) {
    await dd.goto();
    await dd.openFile({ name, mimeType: 'image/svg+xml', buffer: bytes });
    let kind;
    await expect.poll(async () => {
      if (await dd.dropErr.isVisible()) return (kind = 'A');
      if (await outCount(page, 'photo') && /developed in/.test(await dd.status.textContent()) && await dd.progress.isHidden()) return (kind = 'B');
      return 'pending';
    }, { timeout: 10_000 }).not.toBe('pending');
    const natural = await page.evaluate(async (t) => {
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([t], { type: 'image/svg+xml' }));
      try { await img.decode(); } catch (e) { return { error: String(e) }; }
      return { w: img.naturalWidth, h: img.naturalHeight };
    }, bytes.toString());
    seen.push({ variant: i ? 'no viewBox' : 'shipped (viewBox)', kind, natural, dims: kind === 'B' ? await dd.$('pDims').textContent() : null });
    if (kind === 'A') {
      await expect.soft(dd.dropErr).toHaveAttribute('role', 'alert');
      await expect.soft(dd.dropErr).toContainText('“no-size.svg”');
      await expect.soft(dd.dropErr).toContainText(FORMATS);
      await expect.soft(dd.app).toHaveAttribute('data-state', 'empty');
    } else {
      await expect.soft(dd.$('pDims')).toHaveText(`${natural.w} × ${natural.h} px`);
      expect.soft((await readPrint(page)).h, 'never a print with 0 rows').toBeGreaterThan(0);
    }
  }
  console.log(`NFR-021 no-size outcomes: ${JSON.stringify(seen)}`);
  testInfo.annotations.push({ type: 'outcomes', description: JSON.stringify(seen) });
  await openAndSettle(page, dd, sized);
  await expect.soft(dd.$('pDims')).toHaveText('640 × 480 px');
  // Over 2048 px and over 40 MB in either unit (45,000,000 bytes, as UI-015): the <img> decodes it, so it opens reduced.
  // A path, not a buffer: setInputFiles refuses buffers over 50 MB.
  const big = testInfo.outputPath('big-4000x3000.svg');
  const head = '<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="3000"><rect width="4000" height="3000" fill="#2b5d9b"/><!--', tail = '--></svg>\n';
  writeFileSync(big, head + 'x'.repeat(45_000_000 - head.length - tail.length) + tail);
  await dd.goto();
  await dd.openFile(big);
  let bigKind;
  await expect.poll(async () => {
    if (await dd.dropErr.isVisible()) return (bigKind = norm(await dd.dropErr.textContent()));
    if (await outCount(page, 'photo') && /developed in/.test(await dd.status.textContent()) && await dd.progress.isHidden()) return (bigKind = 'developed');
    return 'pending';
  }, { timeout: 30_000 }).not.toBe('pending');
  expect(bigKind, 'big-4000x3000.svg (45 MB) develops, no "too large" message').toBe('developed');
  await expect.soft(dd.$('pDims')).toHaveText('4000 × 3000 px');
  await expect.soft(dd.$('pWork')).toHaveText('worked at 2048×1536');
});

test('NFR-022 CMYK JPEG and 16-bit PNG', async ({ page, dd }, testInfo) => {
  await installWorkerSpy(page);
  // gray16 as NFR-022 states it: x < 512 value 48316 (188·257), x ≥ 512 value 25700 (100·257). The shared
  // F(gray16.png) is a horizontal ramp instead, so the case's own halves are written here.
  const gray16 = testInfo.outputPath('gray16.png');
  writeFileSync(gray16, pngBytes(1024, 768, 0, 16, (x) => [x < 512 ? 48316 : 25700]));
  await dd.goto();
  await openAndSettle(page, dd, F('cmyk.jpg'));
  await expect.soft(dd.$('pDims')).toHaveText('1024 × 768 px');
  const c = await thresholdAt100(page, dd);
  expect.soft(coloursIn(c, 0, 150), 'cmyk dots x 0–150').toEqual(['#f4f1ea']);
  expect.soft(coloursIn(c, 170, 319), 'cmyk dots x 170–319').toEqual(['#0e0d0c']);
  await openAndSettle(page, dd, gray16);
  await expect.soft(dd.$('pDims')).toHaveText('1024 × 768 px');
  await expect.soft(dd.radio('match', 'perceptual'), 'Threshold (Perceptual)').toBeChecked();
  const g = await readPrint(page);
  expect.soft(coloursIn(g, 0, 159), 'gray16 dots x 0–159 (188 ≥ 117)').toEqual(['#f4f1ea']);
  expect.soft(coloursIn(g, 160, 319), 'gray16 dots x 160–319 (100 < 117)').toEqual(['#0e0d0c']);
});

// ================================================================================================================
// NFR-023 Long and Unicode file names (P1)
// ================================================================================================================
const ANCHOR_PROBE = () => {
  window.__dl = [];
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { window.__dl.push(this.download); return click.call(this); };
};
const lastDl = (page) => page.evaluate(() => { const s = window.__dl.at(-1) ?? ''; return Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)); });

test('NFR-023 Long and Unicode file names', async ({ page, dd }) => {
  test.setTimeout(90_000);
  await installWorkerSpy(page);
  await page.addInitScript(ANCHOR_PROBE);
  const tall = readFileSync(F('tall-768x1024.png'));
  const cases = [
    ['a'.repeat(251) + '.png', 'a'.repeat(120) + '.png'],
    ['صورة-البحر.png', 'صورة-البحر-dithered.png'],
    ['🌅🌅🌅x.png', '🌅🌅🌅x-dithered.png'],
    ['写真 2026.png', '写真 2026-dithered.png'],
  ];
  expect(cases[0][0].length).toBe(255);
  await dd.goto();
  for (const [name, saved] of cases) {
    await openAndSettle(page, dd, { name, mimeType: 'image/png', buffer: tall });
    const card = await page.evaluate(() => {
      const pn = document.getElementById('pName'), panel = document.getElementById('panel');
      const cu = (s) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
      return { title: cu(pn.title), a: cu(pn.querySelector('.a').textContent), b: cu(pn.querySelector('.b').textContent), sw: panel.scrollWidth, cw: panel.clientWidth };
    });
    const str = (u) => String.fromCharCode(...u);
    const label = JSON.stringify(name.slice(0, 20));
    expect.soft(card.title, `${label}: #pName title`).toEqual(units(name));
    expect.soft([...card.a, ...card.b], `${label}: the two spans joined`).toEqual(units(name));
    for (const part of ['a', 'b']) {
      expect.soft(LONE.test(str(card[part])), `${label}: span .${part} holds no lone surrogate`).toBe(false);
      expect.soft(str(card[part]).includes('�'), `${label}: span .${part} holds no U+FFFD`).toBe(false);
    }
    expect.soft(str([...card.a, ...card.b]).endsWith('.png'), `${label}: ends ".png"`).toBe(true);
    expect.soft(card.sw, `${label}: #panel scrollWidth = clientWidth`).toBe(card.cw);
    await dd.openExport();
    const fname = await page.evaluate(() => { const s = document.getElementById('fname').value; return Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)); });
    expect.soft(fname, `${label}: #fname`).toEqual(units(name.replace(/\.png$/, '') + '-dithered'));
    await dd.save();
    expect.soft(await lastDl(page), `${label}: saved name`).toEqual(units(saved));
    await page.keyboard.press('Escape');
    await expect(dd.exportDlg).toBeHidden();
  }
  // (a) with broken bytes, from the empty state
  await dd.goto();
  await dd.openFile({ name: cases[0][0], mimeType: 'image/png', buffer: readFileSync(F('broken.jpg')) });
  await expect(dd.dropErr).toBeVisible();
  await expect.soft(dd.dropErr).toContainText(cases[0][0]);
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
  expect.soft(sw, 'documentElement.scrollWidth ≤ innerWidth').toBeLessThanOrEqual(iw);
});

// ================================================================================================================
// NFR-024 PNG fallback when the worker has no CompressionStream (P2)
// ================================================================================================================
test('NFR-024 PNG fallback when the worker has no CompressionStream', async ({ page, dd }) => {
  await installWorkerSpy(page);
  await page.addInitScript(() => {
    const RealBlob = window.Blob;
    window.Blob = class extends RealBlob {
      constructor(parts, opts) {
        if (Array.isArray(parts) && typeof parts[0] === 'string' && parts[0].includes('ddWorker(ddCore())')) parts = ['delete self.CompressionStream;\n', ...parts];
        super(parts, opts);
      }
    };
  });
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('zoom', '1');
  expect(await snapPrint(page)).toEqual({ w: 320, h: 240 });
  await expect.poll(() => page.workers().length).toBeGreaterThan(0);
  expect.soft(await page.workers()[0].evaluate(() => [typeof CompressionStream, typeof OffscreenCanvas])).toEqual(['undefined', 'function']);
  const { buf } = await exportPng(dd, 4);
  expect.soft(ihdr(buf).sig, 'PNG signature').toBe(SIG_HEX);
  const d = await chromeDecode(page, buf, 4);
  expect.soft([d.w, d.h], 'decoded size').toEqual([1280, 960]);
  expect.soft(d.mismatches, `pixels ≠ P(⌊X/4⌋, ⌊Y/4⌋) (first ${JSON.stringify(d.first)})`).toBe(0);
  await expect.soft(page.locator('#toasts .toast.err')).toHaveCount(0);
});

// ================================================================================================================
// NFR-025 Blocked or corrupt localStorage (P1)
// ================================================================================================================
test.describe('NFR-025', () => {
  const variants = {
    '(a) blocked': () => Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('The operation is insecure.', 'SecurityError'); } }),
    '(b) corrupt': () => window.localStorage.setItem('dither-darkroom.custom', 'not a palette'),
    '(c) quota': () => { Storage.prototype.setItem = function () { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); }; },
  };
  for (const [label, init] of Object.entries(variants)) {
    test(`NFR-025 ${label} Blocked or corrupt localStorage`, async ({ page, dd }) => {
      await installWorkerSpy(page);
      await page.addInitScript(init);
      await dd.goto();
      await dd.sample('harbour');
      await pick(page, dd, 'palette', 'custom');
      await expect(dd.palEditor).toBeVisible();
      const n0 = +(await dd.$('swCount').textContent());
      await dd.$('swAdd').click();
      await settled(page, dd);
      const n1 = +(await dd.$('swCount').textContent());
      const sw = page.locator('#swatches input[type=color]');
      await expect.soft(sw).toHaveCount(n1);
      expect.soft(n1, 'Custom has 2–32 swatches').toBeGreaterThanOrEqual(2);
      expect.soft(n1).toBeLessThanOrEqual(32);
      const lastPal = () => page.evaluate(() => window.__spy.log.filter((e) => e.dir === 'in' && e.type === 'render').at(-1)?.palette?.length);
      if (label !== '(b) corrupt') {
        expect.soft(n1, '#swCount goes up by 1').toBe(n0 + 1);
        expect.soft(await lastPal(), 'the print uses it').toBe(n1);
        // for the session: away and back
        await pick(page, dd, 'palette', 'bit1');
        await pick(page, dd, 'palette', 'custom');
        expect.soft(+(await dd.$('swCount').textContent()), 'still there for the session').toBe(n1);
        expect.soft(await lastPal(), 'the print still uses it').toBe(n1);
      } else {
        for (const v of await sw.evaluateAll((els) => els.map((e) => e.value))) expect.soft(v).toMatch(/^#[0-9a-f]{6}$/);
        expect.soft(await lastPal(), 'develops with the custom palette').toBe(n1);
      }
    });
  }
});

// ================================================================================================================
// NFR-026 file:// works with zero network (P0)
// ================================================================================================================
test('NFR-026 file:// works with zero network', async ({ page, dd }) => {
  const requests = [];
  page.context().on('request', (r) => requests.push(r.url()));
  await dd.goto(FILE_URL);
  await dd.sample('harbour');
  await expect(dd.status).toHaveText(/developed in/);
  const faces = await fontFaces(page);
  const loaded = (fam, w) => faces.some((f) => f.family === fam && f.status === 'loaded' && (!w || f.weight === w));
  expect.soft(loaded('IBM Plex Sans', '400'), 'IBM Plex Sans 400 loaded').toBe(true);
  expect.soft(loaded('IBM Plex Mono'), 'an IBM Plex Mono face loaded').toBe(true);
  expect.soft(loaded('Big Shoulders Stencil Display'), 'a Big Shoulders Stencil Display face loaded').toBe(true);
  expect.soft(faces.filter((f) => f.status === 'error'), 'no FontFace in error').toEqual([]);
  await dd.choose('view', 'sheet');
  await expect(dd.csheet).toBeVisible();
  await expect(dd.status).toHaveText(/sheet developed in/, { timeout: 30_000 });
  await dd.choose('view', 'preview');
  const { buf } = await exportPng(dd);
  expect.soft(ihdr(buf).sig).toBe(SIG_HEX);
  expect.soft(await decodeSize(page, buf)).toEqual({ w: 1280, h: 960 });
  expect.soft(requests.filter((u) => !/^(file|blob|data):/.test(u)), 'only file:, blob: and data: URLs').toEqual([]);
  expect.soft(requests.filter((u) => /sw\.js/.test(u)), 'no request for sw.js').toEqual([]);
  const sw = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return 'absent';
    try { return JSON.stringify(await navigator.serviceWorker.getRegistrations()); } catch { return 'rejects'; }
  });
  expect.soft(['absent', '[]', 'rejects'], `service worker: ${sw}`).toContain(sw);
  const schemes = requests.reduce((a, u) => ({ ...a, [u.split(':')[0]]: (a[u.split(':')[0]] ?? 0) + 1 }), {});
  console.log(`NFR-026: ${requests.length} requests by scheme ${JSON.stringify(schemes)}; service worker ${sw}`);
});

// ================================================================================================================
// NFR-027 Hosted copy works offline (P1), on its own server on 4177 (python -m http.server 4177 --bind 127.0.0.1
// from the project root), because step 3b stops it. The shared 4174 server is never touched.
// ================================================================================================================
test.describe('NFR-027', () => {
  let server = null;
  test.afterEach(async () => { await stopServer(server); server = null; }); // always: a failure or a timeout included

  test('NFR-027 Hosted copy works offline', async ({ browser }) => {
    test.setTimeout(120_000);
    const ORIGIN = 'http://localhost:4177';
    server = await startServer(4177, ROOT);
    const context = await browser.newContext({ ...DESKTOP, serviceWorkers: 'allow' });
    const failed = [];
    context.on('requestfailed', (r) => { if (r.url().startsWith(ORIGIN) && !r.serviceWorker()) failed.push(`${r.url()} ${r.failure()?.errorText}`); });
    const page = await context.newPage();
    const errors = watch(page);
    const dd = new Darkroom(page);
    try {
      await page.goto(`${ORIGIN}/`);
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload();
      expect.soft(await page.evaluate(() => !!navigator.serviceWorker.controller), 'controller after step 1').toBe(true);
      await page.evaluate(() => document.fonts.ready);
      const fonts = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((u) => u.endsWith('.woff2')));
      const cached = await cachedUrls(page);
      const need = ['index.html', 'src/css/app.css', 'src/js/core.js', 'src/js/worker.js', 'src/js/app.js'].map((p) => `${ORIGIN}/${p}`).concat(fonts);
      expect.soft(fonts.length, 'the page used woff2 fonts').toBeGreaterThan(0);
      expect.soft(need.filter((u) => !cached.includes(u)), 'the cache holds all the app needs').toEqual([]);
      // a) offline
      await context.setOffline(true);
      let doc = await page.reload();
      expect.soft(doc.fromServiceWorker(), 'a) document from the service worker').toBe(true);
      await developAndSave(page, dd, 'a)');
      // b) online, the 4177 server stopped
      await context.setOffline(false);
      await stopServer(server);
      server = null;
      doc = await page.reload();
      expect.soft(doc.fromServiceWorker(), 'b) document from the service worker').toBe(true);
      await developAndSave(page, dd, 'b)');
      // c) offline, another URL of the app
      await context.setOffline(true);
      doc = await page.goto(`${ORIGIN}/?from=home`);
      expect.soft(doc.fromServiceWorker(), 'c) document from the service worker').toBe(true);
      await developAndSave(page, dd, 'c)');
      expect.soft(failed, 'no same-origin request from the page fails').toEqual([]);
      expect.soft(errors, 'no page errors').toEqual([]);
    } finally {
      await context.close();
    }
  });
});

// ================================================================================================================
// NFR-028 A new version shows up online (network first) (P1)
// ================================================================================================================
test('NFR-028 A new version shows up online (network first)', async ({ browser }) => {
  test.setTimeout(90_000);
  const SITE = join(ROOT, 'test-results', 'nfr-028', 'site');
  const own = () => ['index.html', 'src/css/app.css'].map((p) => createHash('sha256').update(readFileSync(join(ROOT, p))).digest('hex'));
  const before = own();
  copyPublishSet(SITE);
  const server = await startServer(4175, SITE);
  const context = await browser.newContext({ ...DESKTOP, serviceWorkers: 'allow' });
  const page = await context.newPage();
  const errors = watch(page);
  const read = () => page.evaluate(() => [document.querySelector('meta[name=dd-build]')?.content ?? null, getComputedStyle(document.documentElement).getPropertyValue('--dd-build').trim()]);
  try {
    await page.goto('http://localhost:4175/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.reload();
    expect(await read()).toEqual([null, '']);
    // 2) a new version of the copy
    const html = readFileSync(join(SITE, 'index.html'), 'utf8');
    writeFileSync(join(SITE, 'index.html'), html.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="dd-build" content="2">'));
    appendFileSync(join(SITE, 'src', 'css', 'app.css'), '\n:root{--dd-build:2}\n');
    // 3) reload once online
    await page.reload();
    expect.soft(await read(), 'after one online reload').toEqual(['2', '2']);
    // 4) offline
    await context.setOffline(true);
    await page.reload();
    expect.soft(await read(), 'offline after the update').toEqual(['2', '2']);
    expect.soft(errors, 'no page errors').toEqual([]);
  } finally {
    await context.close();
    await stopServer(server);
  }
  expect(own(), "the project's own files are unchanged").toEqual(before);
});

// ================================================================================================================
// NFR-030 One origin, no uploads, no silent clipboard reads (P0); the tour is reused by NFR-034
// ================================================================================================================
const CALL_PROBE = () => {
  window.__calls = { beacon: 0, read: 0 };
  const sb = navigator.sendBeacon?.bind(navigator);
  navigator.sendBeacon = function (...a) { window.__calls.beacon++; return sb ? sb(...a) : false; };
  if (navigator.clipboard?.read) {
    const rd = navigator.clipboard.read.bind(navigator.clipboard);
    navigator.clipboard.read = function (...a) { window.__calls.read++; return rd(...a); };
  }
};

/** The NFR-030 tour. Returns what it saw (downloads, copy result). */
async function tour(page, dd) {
  const seen = { downloads: [], copy: '' };
  await dd.sample('harbour');
  for (const m of METHODS) await pick(page, dd, 'method', m);
  for (const p of PALETTES) await pick(page, dd, 'palette', p); // ends on From this photo
  await pick(page, dd, 'palette', 'custom');
  await expect(dd.palEditor).toBeVisible();
  await dd.$('swAdd').click();
  await settled(page, dd);
  await dd.hexIn.fill('#112233 #ddeeff');
  await dd.hexApply.click();
  await settled(page, dd);
  await dd.choose('view', 'sheet');
  await settled(page, dd);
  await expect(dd.status).toHaveText(/sheet developed in/);
  await dd.choose('sheetMode', 'whole');
  await dd.choose('sheetMode', 'detail');
  await dd.choose('view', 'preview');
  await settled(page, dd);
  for (const k of [1, 2, 4, 8]) {
    const { buf } = await exportPng(dd, k);
    seen.downloads.push(ihdr(buf));
  }
  await dd.copyBtn.click();
  await expect.poll(async () => (/Copied/.test(await dd.copyBtn.textContent()) ? 'copied'
    : await page.locator('#toasts .toast.err').count() ? 'refused' : ''), { timeout: 10_000 }).not.toBe('');
  seen.copy = /Copied/.test(await dd.copyBtn.textContent()) ? 'copied' : 'refused';
  for (const x of await page.locator('#toasts .toast.err .x').all()) await x.click();
  await dd.helpBtn.click();
  await expect(dd.helpDlg).toBeVisible();
  await dd.helpDlg.locator('[data-close]').click();
  await expect(dd.helpDlg).toBeHidden();
  await openAndSettle(page, dd, F('tall-768x1024.png'));
  await openAndSettle(page, dd, payload('narrow-300x200.png'), 'drop');
  await expect(dd.$('pName')).toHaveAttribute('title', 'narrow-300x200.png');
  return seen;
}

test('NFR-030 One origin, no uploads, no silent clipboard reads', async ({ page, dd, context }) => {
  test.setTimeout(120_000);
  await context.grantPermissions(['clipboard-write'], { origin: 'http://localhost:4174' });
  const requests = [];
  context.on('request', (r) => requests.push({ url: r.url(), method: r.method(), body: r.postDataBuffer() }));
  const sockets = [];
  page.on('websocket', (w) => sockets.push(w.url()));
  await installWorkerSpy(page);
  await page.addInitScript(CALL_PROBE);
  await dd.goto();
  const seen = await tour(page, dd);
  const calls = await page.evaluate(() => window.__calls);
  const bad = requests.filter((r) => !(r.url.startsWith('http://localhost:4174/') && r.method === 'GET') && !/^(blob|data):/.test(r.url));
  expect.soft(bad.map((r) => `${r.method} ${r.url}`), 'every request is a GET to the origin, or blob:/data:').toEqual([]);
  expect.soft(requests.filter((r) => r.body?.length).map((r) => r.url), 'no request has a body').toEqual([]);
  expect.soft(sockets, 'no websockets').toEqual([]);
  expect.soft(calls, 'no sendBeacon and no clipboard.read calls').toEqual({ beacon: 0, read: 0 });
  const names = ['tall-768x1024', 'narrow-300x200'];
  expect.soft(requests.filter((r) => names.some((n) => r.url.includes(n) || r.url.includes(encodeURIComponent(n)))).map((r) => r.url), 'no request URL has a photo name').toEqual([]);
  expect.soft(seen.downloads.map((h) => h.sig), 'four PNGs saved').toEqual(Array(4).fill(SIG_HEX));
  console.log(`NFR-030: ${requests.length} requests; copy ${seen.copy}`);
});

// ================================================================================================================
// NFR-031 File names are shown as text everywhere (P0)
// ================================================================================================================
test('NFR-031 File names are shown as text everywhere', async ({ page, dd, context }) => {
  test.setTimeout(120_000);
  const NAMES = ['<img src=x onerror=window.__xss=1>.png', '&lt;b&gt;R&amp;D.png', '"><svg onload=window.__xss=2>.png'];
  const EXPECTED_DL = ['-img src=x onerror=window.__xss=1-dithered.png', '&lt;b&gt;R&amp;D-dithered.png', '-svg onload=window.__xss=2-dithered.png'];
  const random = readFileSync(F('broken.jpg'));
  const tall = readFileSync(F('tall-768x1024.png'));
  const xRequests = [];
  context.on('request', (r) => { if (/^http:\/\/localhost:4174\/x(\b|$)/.test(r.url())) xRequests.push(r.url()); });
  await installWorkerSpy(page);
  await page.addInitScript(ANCHOR_PROBE);
  await page.addInitScript(() => {
    window.__statusLog = [];
    window.__scriptsAdded = 0;
    document.addEventListener('DOMContentLoaded', () => {
      const st = document.getElementById('status');
      new MutationObserver(() => window.__statusLog.push(st.textContent.replace(/\s+/g, ' ').trim())).observe(st, { childList: true, subtree: true, characterData: true });
      new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeName === 'SCRIPT' || n.querySelector?.('script')) window.__scriptsAdded++; })
        .observe(document.documentElement, { childList: true, subtree: true });
    });
  });
  const injected = () => page.evaluate(() => ({
    xss: typeof window.__xss,
    imgX: document.querySelectorAll('img[src="x"]').length,
    onAttrs: [...document.querySelectorAll('*')].flatMap((el) => [...el.attributes].filter((a) => /^on/i.test(a.name)).map((a) => `${el.tagName}.${a.name}`)),
    scriptsAdded: window.__scriptsAdded,
    scripts: document.scripts.length,
  }));
  const saved = [];
  for (const X of NAMES) {
    const label = JSON.stringify(X);
    await dd.goto();
    // 1) empty state, random bytes: inline error
    await dd.openFile({ name: X, mimeType: 'image/png', buffer: random });
    await expect(dd.dropErr).toBeVisible();
    expect.soft(await dd.dropErr.textContent(), `${label}: #dropErr shows the name as text`).toContain(X);
    await dd.dropErr.getByRole('button', { name: 'Dismiss' }).click();
    // 2) a real photo with that name: photo card and the opening status
    await openAndSettle(page, dd, { name: X, mimeType: 'image/png', buffer: tall });
    await expect.soft(dd.$('pName')).toHaveAttribute('title', X);
    expect.soft(await dd.$('pName').textContent(), `${label}: #pName text`).toContain(X);
    const log = await page.evaluate(() => window.__statusLog);
    expect.soft(log.filter((t) => t.startsWith('Opening photo…')).some((t) => t === norm(`Opening photo… · ${X}`)), `${label}: status while opening (${JSON.stringify(log.filter((t) => t.startsWith('Opening')))})`).toBe(true);
    // 3) dragenter a File with that name over the loaded photo: "Drop to replace"
    const dt = await page.evaluateHandle((n) => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array([1, 2, 3])], n, { type: 'image/png' })); return d; }, X);
    await dd.well.dispatchEvent('dragenter', { dataTransfer: dt });
    await expect(page.locator('#replace')).toBeVisible();
    await expect.soft(page.locator('#replace')).toContainText('Drop to replace');
    expect.soft(await page.locator('#replaceName').textContent(), `${label}: #replaceName`).toContain(X);
    await dd.well.dispatchEvent('dragleave', { dataTransfer: dt });
    await expect(page.locator('#replace')).toBeHidden();
    await dt.dispose();
    // 4) random bytes again: error toast
    await dd.openFile({ name: X, mimeType: 'image/png', buffer: random });
    const toast = page.locator('#toasts .toast[role=alert]').last();
    await expect(toast).toBeVisible();
    expect.soft(await toast.textContent(), `${label}: error toast shows the name as text`).toContain(X);
    await toast.locator('.x').click();
    // 5) export: #fname and the saved toast
    await dd.openExport();
    if (X === NAMES[0]) expect.soft(await dd.fname.inputValue(), '#fname value').toBe('<img src=x onerror=window.__xss=1>-dithered');
    else expect.soft(await dd.fname.inputValue(), `${label}: #fname value`).toBe(X.replace(/\.png$/, '') + '-dithered');
    await dd.save();
    const dl = await page.evaluate(() => window.__dl.at(-1));
    saved.push(dl);
    const ok = page.locator('#toasts .toast.ok').last();
    await expect(ok).toBeVisible();
    expect.soft(await ok.textContent(), `${label}: the saved toast shows the saved name as text`).toContain(dl);
    if (X === NAMES[1]) {
      const all = await page.evaluate(() => document.body.innerText);
      expect.soft(all.includes('<b>R&D'), '&lt;b&gt;R&amp;D.png is not decoded').toBe(false);
      expect.soft(all.includes('&lt;b&gt;R&amp;D'), '&lt;b&gt;R&amp;D.png is shown as typed').toBe(true);
    }
    await page.keyboard.press('Escape');
    const inj = await injected();
    expect.soft(inj, `${label}: nothing injected`).toEqual({ xss: 'undefined', imgX: 0, onAttrs: [], scriptsAdded: 0, scripts: 3 });
  }
  expect.soft(saved, '__dl, in order (Q7)').toEqual(EXPECTED_DL);
  expect.soft(xRequests, 'no request to http://localhost:4174/x').toEqual([]);
});

// ================================================================================================================
// NFR-032 Hex field and stored palette can't inject markup (P0)
// ================================================================================================================
const swatchValues = (page) => page.locator('#swatches input[type=color]').evaluateAll((els) => els.map((e) => e.value));
const noInjection = async (page, label) => {
  const r = await page.evaluate(() => ({ xss: typeof window.__xss, imgX: document.querySelectorAll('img[src="x"]').length, inj: !!document.getElementById('inj'), scripts: document.scripts.length, hexMsgEls: document.getElementById('hexMsg').children.length }));
  expect.soft(r, `${label}: nothing injected`).toEqual({ xss: 'undefined', imgX: 0, inj: false, scripts: 3, hexMsgEls: 0 });
};
async function openCustomEditor(page, dd) {
  await pick(page, dd, 'palette', 'custom');
  if (await dd.$('editCustom').isVisible()) await dd.$('editCustom').click(); // phone only; on desktop the editor opens inline (DESIGN_NOTES)
  await expect(dd.palEditor).toBeVisible();
}

test('NFR-032 (a, b, e) Hex field cannot inject markup', async ({ page, dd }) => {
  await installWorkerSpy(page);
  await dd.goto();
  await dd.sample('harbour');
  await openCustomEditor(page, dd);
  // a)
  const before = await swatchValues(page);
  await dd.hexIn.fill('<img src=x onerror="window.__xss=3"><script>window.__xss=4</script>');
  await dd.hexApply.click();
  await expect(dd.hexMsg).not.toBeEmpty();
  expect.soft(await swatchValues(page), 'a) the custom palette is unchanged').toEqual(before);
  console.log(`NFR-032 a) #hexMsg: ${await dd.hexMsg.textContent()}`);
  await noInjection(page, 'a)');
  // b)
  await dd.hexIn.fill('#0e0d0c <b id=inj>#f4f1ea</b>');
  await dd.hexApply.click();
  await settled(page, dd);
  expect.soft(await swatchValues(page), 'b) only the six-digit codes are read').toEqual(['#0e0d0c', '#f4f1ea']);
  await noInjection(page, 'b)');
  // e)
  await dd.hexIn.fill('#fff<img src=x onerror=window.__xss=6> #112233 #ddeeff');
  await dd.hexApply.click();
  await settled(page, dd);
  expect.soft(await swatchValues(page), 'e) valid codes in order').toEqual(['#112233', '#ddeeff']);
  const msg = await dd.hexMsg.textContent();
  console.log(`NFR-032 e) #hexMsg: ${msg}`);
  if (msg.includes('fff')) expect.soft(msg, 'e) a rejected code is named as plain text').toContain('#fff');
  await noInjection(page, 'e)');
});

for (const [label, stored] of [
  ['(c)', '#000"><img src=x onerror=window.__xss=5>#ffffff #000000'],
  ['(d)', Array.from({ length: 1000 }, (_, i) => '#' + ((i * 2654435761) >>> 8 & 0xffffff).toString(16).padStart(6, '0')).join(' ')],
]) {
  test(`NFR-032 ${label} Stored palette cannot inject markup`, async ({ page, dd }) => {
    await installWorkerSpy(page);
    await page.addInitScript((v) => window.localStorage.setItem('dither-darkroom.custom', v), stored);
    await dd.goto();
    await dd.sample('harbour');
    await openCustomEditor(page, dd);
    const values = await swatchValues(page);
    if (label === '(c)') {
      for (const v of values) expect.soft(v).toMatch(/^#[0-9a-f]{6}$/);
      const bgs = await page.locator('#customSw i').evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor));
      expect.soft(bgs.length).toBeGreaterThan(0);
      for (const b of bgs) expect.soft(b, 'every #customSw i has an rgb() background').toMatch(/^rgb\(/);
    } else {
      expect.soft(values.length, '≤ 32 swatches').toBeLessThanOrEqual(32);
    }
    await noInjection(page, label);
  });
}

// ================================================================================================================
// NFR-034 Runs under a strict Content Security Policy (P1)
// ================================================================================================================
test.describe('NFR-034', () => {
  const policy = (worker) => `default-src 'self'; script-src 'self'; worker-src ${worker}; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self'`;
  for (const worker of ['blob:', "'self' blob:"]) {
    test(`NFR-034 (worker-src ${worker}) Runs under a strict Content Security Policy`, async ({ browser }) => {
      test.setTimeout(150_000);
      const context = await browser.newContext({ ...DESKTOP, serviceWorkers: 'allow', permissions: ['clipboard-write'] });
      await context.route((url) => url.origin === 'http://localhost:4174' && (url.pathname === '/' || url.pathname === '/index.html'), async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy(worker) } });
      });
      const page = await context.newPage();
      const errors = watch(page);
      const cspConsole = [];
      page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) cspConsole.push(m.text()); });
      await installWorkerSpy(page);
      await page.addInitScript(() => {
        window.__csp = [];
        document.addEventListener('securitypolicyviolation', (e) => window.__csp.push({ directive: e.effectiveDirective, blocked: e.blockedURI }));
      });
      const dd = new Darkroom(page);
      try {
        await dd.goto('http://localhost:4174/');
        expectFontsLoaded(await fontFaces(page), 'fonts:');
        const seen = await tour(page, dd);
        expect.soft(seen.downloads.map((h) => h.sig), 'valid PNG downloads').toEqual(Array(4).fill(SIG_HEX));
        const violations = await page.evaluate(() => window.__csp);
        console.log(`NFR-034 (${worker}) violations: ${JSON.stringify(violations)}; CSP console: ${JSON.stringify(cspConsole)}`);
        if (worker === 'blob:') {
          expect.soft(violations.length, 'the sw.js violation is reported').toBeGreaterThan(0);
          expect.soft(violations.filter((v) => !(v.directive === 'worker-src' && v.blocked === 'http://localhost:4174/sw.js')), 'the only violation is worker-src for sw.js').toEqual([]);
        } else {
          expect.soft(violations, 'no violations').toEqual([]);
          expect.soft(await page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then(() => 'ready'), new Promise((r) => setTimeout(() => r('timeout'), 10_000))])), 'navigator.serviceWorker.ready resolves').toBe('ready');
        }
        expect.soft(errors.filter((e) => !cspConsole.some((c) => e.includes(c))), 'no other page errors').toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});

// ================================================================================================================
// NFR-035 Export file names are sanitised (P1)
// ================================================================================================================
test('NFR-035 Export file names are sanitised', async ({ page, dd }) => {
  test.setTimeout(120_000);
  await page.addInitScript(ANCHOR_PROBE);
  await dd.goto();
  await dd.sample('harbour');
  await dd.openExport();
  const cases = [
    ['a\\b/c:d*e?f"g<h>i|j', 'a-b-c-d-e-f-g-h-i-j.png'],
    ['x\u0009y', 'x-y.png'], ['x\u001By', 'x-y.png'], ['x\u007Fy', 'x-y.png'], ['x‮y', 'x-y.png'], ['x⁦y', 'x-y.png'],
    ['x\u0085y', 'x-y.png'], ['x\u061Cy', 'x-y.png'], ['x\u200Fy', 'x-y.png'], // a C1 control, Arabic letter mark, RLM
    ['b'.repeat(200), 'b'.repeat(120) + '.png'],
    ['🌅'.repeat(130), '🌅'.repeat(120) + '.png'],
    ['', 'print.png'],
    ['../../evil', '-..-evil.png'],
    ['print.png', 'print.png'],
    ['x.PNG', 'x.png'],
    ['  ..x.. ', 'x.png'],
  ];
  const rows = [];
  for (const [value, want] of cases) {
    await dd.fname.evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
    expect(units(await dd.fname.inputValue())).toEqual(units(value));
    const [download] = await Promise.all([page.waitForEvent('download'), dd.saveBtn.click()]);
    const dl = String.fromCharCode(...await lastDl(page));
    const toast = await page.evaluate(() => { const t = [...document.querySelectorAll('#toasts .toast.ok')].at(-1); return t ? t.querySelector('p').textContent : ''; });
    const m = toast.match(/^Saved (.*) · \d+ × \d+ · /s);
    const shown = m ? m[1] : `(toast: ${toast})`;
    const suggested = download.suggestedFilename();
    rows.push({ value: JSON.stringify(value), want, dl: JSON.stringify(dl), toast: JSON.stringify(shown), suggested: JSON.stringify(suggested) });
    const label = [...JSON.stringify(value)].slice(0, 30).join(''); // by code point, so the label holds no half emoji
    expect.soft(units(dl), `${label}: __dl`).toEqual(units(want));
    expect.soft(units(shown), `${label}: saved toast`).toEqual(units(want));
    expect.soft(units(suggested), `${label}: suggestedFilename()`).toEqual(units(want));
    expect.soft(LONE.test(dl) || dl.includes('�'), `${label}: no lone surrogate or U+FFFD`).toBe(false);
  }
  console.log('NFR-035 names:\n' + rows.map((r) => `${r.value} -> dl ${r.dl} | toast ${r.toast} | suggested ${r.suggested} (want ${JSON.stringify(r.want)})`).join('\n'));
});

// ================================================================================================================
// NFR-036 / NFR-037 Exported PNG equals the preview ×s, in Chrome and in an independent decoder (P0)
// ================================================================================================================
const CONFIGS = {
  a: { label: '(a) Defaults ×4', scale: 4, size: [1280, 960], async set() {} },
  b: { label: '(b) Atkinson + Retro 16 ×8', scale: 8, size: [2560, 1920], async set(page, dd) { await pick(page, dd, 'method', 'atkinson'); await pick(page, dd, 'palette', 'retro16'); } },
  c: { label: '(c) Bayer 8×8 + From this photo (k-means, 6) ×2', scale: 2, size: [640, 480], async set(page, dd) { await pick(page, dd, 'method', 'bayer8'); await pick(page, dd, 'palette', 'photo'); await expect(dd.radio('algo', 'kmeans')).toBeChecked(); await expect(dd.kOut).toHaveText('6'); } },
  d: { label: '(d) Floyd–Steinberg + custom #ff0000 #00ff00 #0000ff ×1', scale: 1, size: [320, 240], async set(page, dd) { await pick(page, dd, 'palette', 'custom'); await dd.hexIn.fill('#ff0000 #00ff00 #0000ff'); await dd.hexApply.click(); await settled(page, dd); } },
  e: { label: '(e) Defaults, width 321 ×1', scale: 1, size: [321, 241], async set(page, dd) { await dd.widthNum.fill('321'); await dd.widthNum.press('Enter'); await settled(page, dd); } },
};
/** S(harbour), 100% (k = 1), Compare off, the configuration; P; export at its scale. */
async function exportConfig(page, dd, cfg) {
  await installWorkerSpy(page);
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('zoom', '1');
  await expect(dd.cmp).not.toBeChecked();
  await cfg.set(page, dd);
  await settled(page, dd);
  const P = await snapPrint(page);
  const ofPhoto = await page.locator('#photoSw i').evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor));
  const { buf } = await exportPng(dd, cfg.scale);
  const info = norm(await dd.expInfo.textContent());
  return { P, buf, info, photoTile: ofPhoto.map((c) => hex(...c.match(/\d+/g).slice(0, 3).map(Number))).sort() };
}
const subset = (got, allowed) => got.filter((c) => !allowed.includes(c));

for (const key of ['a', 'b', 'c', 'd']) {
  const cfg = CONFIGS[key];
  test(`NFR-036 ${cfg.label} Exported PNG equals the preview ×s (Chrome decode)`, async ({ page, dd }) => {
    test.setTimeout(90_000);
    const { P, buf, photoTile } = await exportConfig(page, dd, cfg);
    expect(P, 'P is 320×240').toEqual({ w: 320, h: 240 });
    const d = await chromeDecode(page, buf, cfg.scale);
    expect.soft([d.w, d.h], 'decoded size').toEqual(cfg.size);
    expect.soft(d.mismatches, `pixels ≠ P(⌊X/s⌋, ⌊Y/s⌋) (first ${JSON.stringify(d.first)})`).toBe(0);
    const allowed = { a: BIT1, b: SWEETIE16, c: photoTile, d: ['#ff0000', '#00ff00', '#0000ff'] }[key];
    if (key === 'c') expect.soft(photoTile.length, 'the From this photo tile has swatches').toBeGreaterThan(0);
    expect.soft(subset(d.colours, allowed), `distinct colours ${d.colours.join(' ')} are within the palette`).toEqual([]);
  });
}

const PNG_CHECK = String.raw`# NFR-037 independent PNG checker: struct and zlib only, nothing from src/.
# usage: python -I png_check.py <file.png>  -> JSON on stdout, the decoded RGB in <file.png>.rgb
import json, struct, sys, zlib
path = sys.argv[1]
out = path + '.rgb'
b = open(path, 'rb').read()
r = {'sig': b[:8].hex(), 'chunks': [], 'bad_crc': []}
pos, idat, hdr, plte = 8, b'', None, b''
while pos + 12 <= len(b):
    n = struct.unpack('>I', b[pos:pos + 4])[0]
    t, d = b[pos + 4:pos + 8], b[pos + 8:pos + 8 + n]
    c = struct.unpack('>I', b[pos + 8 + n:pos + 12 + n])[0]
    if zlib.crc32(t + d) & 0xffffffff != c: r['bad_crc'].append(t.decode('latin1'))
    r['chunks'].append(t.decode('latin1'))
    if t == b'IHDR': hdr = d
    elif t == b'PLTE': plte = d
    elif t == b'IDAT': idat += d
    elif t == b'IEND': r['iend_crc'] = c
    pos += 12 + n
r['trailing'] = len(b) - pos
w, h, depth, ct, comp, filt, inter = struct.unpack('>IIBBBBB', hdr)
r['ihdr'] = dict(w=w, h=h, depth=depth, ct=ct, comp=comp, filt=filt, inter=inter)
r['plte_len'] = len(plte)
pal = [plte[i:i + 3] for i in range(0, len(plte), 3)]
r['plte'] = [p.hex() for p in pal]
raw = zlib.decompress(idat)
r['idat_len'] = len(raw)
stride = (w * depth + 7) // 8
per, mask, pad = 8 // depth, (1 << depth) - 1, stride * 8 - w * depth
table = [bytes((v >> (8 - depth * (k + 1))) & mask for k in range(per)) for v in range(256)]
filters, padok, row_breaks, index_breaks, bad_index, crc, prev = True, True, [], set(), 0, 0, None
with open(out, 'wb') as f:
    for y in range(h):
        line = raw[y * (stride + 1):(y + 1) * (stride + 1)]
        if line[0] != 0: filters = False
        row = line[1:]
        changed = row != prev
        if y and changed: row_breaks.append(y)
        prev = row
        if pad and row[-1] & ((1 << pad) - 1): padok = False
        idx = b''.join(table[v] for v in row)[:w]
        if changed: index_breaks.update(x for x in range(1, w) if idx[x] != idx[x - 1])
        try: rgb = b''.join(pal[i] for i in idx)
        except IndexError: bad_index += 1; rgb = bytes(3 * w)
        crc = zlib.crc32(rgb, crc)
        f.write(rgb)
# rows that differ from the one above, and columns where an index differs from its left neighbour
r.update(filters_zero=filters, padding_zero=padok, row_breaks=row_breaks, index_breaks=sorted(index_breaks), bad_index=bad_index, rgb_crc=crc & 0xffffffff)
print(json.dumps(r))
`;

for (const key of ['a', 'b', 'c', 'd', 'e']) {
  const cfg = CONFIGS[key];
  test(`NFR-037 ${cfg.label} Exported PNG passes an independent decoder`, async ({ page, dd }, testInfo) => {
    test.setTimeout(90_000);
    const { P, buf, info } = await exportConfig(page, dd, cfg);
    const file = testInfo.outputPath(`export-${key}.png`), rgbFile = `${file}.rgb`, script = testInfo.outputPath('png_check.py');
    writeFileSync(file, buf);
    writeFileSync(script, PNG_CHECK);
    const py = spawnSync('python', ['-I', script, file], { encoding: 'utf8', maxBuffer: 1 << 26 });
    expect(py.status, `png_check.py: ${py.stderr}`).toBe(0);
    const r = JSON.parse(py.stdout);
    const n = +(info.match(/^(\d+) colours/)?.[1] ?? NaN);
    const depthOf = (k) => (k <= 2 ? 1 : k <= 4 ? 2 : k <= 16 ? 4 : 8);
    const want = {
      a: { w: 1280, h: 960, depth: 1, plte: ['0e0d0c', 'f4f1ea'], idat: 154560 },
      b: { w: 2560, h: 1920, depth: 4, plte: SWEETIE16.map((c) => c.slice(1)), idat: 2459520 },
      c: { w: 640, h: 480, depth: depthOf(n), plte: null, idat: 480 * (1 + Math.ceil((640 * depthOf(n)) / 8)) },
      d: { w: 320, h: 240, depth: 2, plte: ['ff0000', '00ff00', '0000ff'], idat: 19440 },
      e: { w: 321, h: 241, depth: 1, plte: ['0e0d0c', 'f4f1ea'], idat: 10122 },
    }[key];
    console.log(`NFR-037 ${key}: ${JSON.stringify({ ...r, plte: r.plte.length > 4 ? `${r.plte.length} entries` : r.plte, row_breaks: r.row_breaks.length, index_breaks: r.index_breaks.length })} · #expInfo "${info}"`);
    expect.soft(r.sig, 'signature').toBe(SIG_HEX);
    expect.soft(r.chunks.join(','), 'chunk order').toMatch(/^IHDR,PLTE(,IDAT)+,IEND$/);
    expect.soft(r.bad_crc, 'every CRC = zlib.crc32(type + data)').toEqual([]);
    expect.soft(r.iend_crc, 'IEND CRC').toBe(0xae426082);
    expect.soft(r.trailing, 'nothing after IEND').toBe(0);
    expect.soft(r.ihdr, 'IHDR').toEqual({ w: want.w, h: want.h, depth: want.depth, ct: 3, comp: 0, filt: 0, inter: 0 });
    if (key === 'c') expect.soft(r.plte.length, 'PLTE has n entries (n from #expInfo)').toBe(n);
    else expect.soft([...r.plte].sort(), 'PLTE').toEqual([...want.plte].sort());
    expect.soft(r.plte_len, 'PLTE length 3n').toBe(3 * r.plte.length);
    expect.soft(r.idat_len, 'inflated IDAT bytes = h × (1 + ⌈w·depth/8⌉)').toBe(want.idat);
    expect.soft(r.filters_zero, 'every filter byte 0').toBe(true);
    if (key === 'e') expect.soft(r.padding_zero, 'the 7 padding bits of each row are 0').toBe(true);
    expect.soft(r.row_breaks.filter((y) => y % cfg.scale), `each row repeats ${cfg.scale} times (rows that differ from the one above)`).toEqual([]);
    expect.soft(r.index_breaks.filter((x) => x % cfg.scale), `each index repeats ${cfg.scale} times (columns where an index changes)`).toEqual([]);
    expect.soft(r.bad_index, 'no index outside PLTE').toBe(0);
    // RGB = Chrome decode: the same CRC-32 over the RGB, and both equal P(⌊X/s⌋, ⌊Y/s⌋)
    expect([P.w, P.h]).toEqual(key === 'e' ? [321, 241] : [320, 240]);
    const chrome = await chromeDecode(page, buf, cfg.scale);
    expect.soft(chrome.mismatches, 'Chrome decode vs P').toBe(0);
    expect.soft(r.rgb_crc, 'Python RGB = Chrome RGB (CRC-32)').toBe(chrome.crc);
    const rgb = readFileSync(rgbFile);
    const Pd = Buffer.from(await page.evaluate(() => { let s = ''; const d = window.__P.d; for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000)); return btoa(s); }), 'base64');
    let mismatches = 0;
    for (let Y = 0; Y < r.ihdr.h; Y++) for (let X = 0; X < r.ihdr.w; X++) {
      const i = (Y * r.ihdr.w + X) * 3, j = (Math.floor(Y / cfg.scale) * P.w + Math.floor(X / cfg.scale)) * 4;
      if (rgb[i] !== Pd[j] || rgb[i + 1] !== Pd[j + 1] || rgb[i + 2] !== Pd[j + 2]) mismatches++;
    }
    expect.soft(mismatches, 'Python RGB vs P(⌊X/s⌋, ⌊Y/s⌋)').toBe(0);
  });
}

// ================================================================================================================
// NFR-038 Size shown is the real file size; the 8 KB print (P1)
// ================================================================================================================
test('NFR-038 Size shown is the real file size; the 8 KB print', async ({ page, dd }) => {
  test.setTimeout(90_000);
  await installWorkerSpy(page);
  await dd.goto();
  await dd.sample('harbour');
  const shownMatches = (shown, B) => {
    const m = shown.match(/([\d.]+) (KB|MB|bytes)$/);
    if (!m) return false;
    const v = +m[1], unit = m[2];
    if (unit === 'bytes') return v === B;
    const div = unit === 'KB' ? 1024 : 1048576, dec = (m[1].split('.')[1] ?? '').length;
    return v === +(B / div).toFixed(dec);
  };
  const rows = [];
  async function measure(scale, size, oneBit) {
    if (!(await dd.exportDlg.isVisible())) await dd.openExport();
    if (!(await dd.radio('scale', scale).isChecked())) await dd.choose('scale', scale);
    await expect(dd.expInfo).toHaveText(/\d+(\.\d+)? (KB|MB|bytes)$/);
    const info = norm(await dd.expInfo.textContent());
    const download = await dd.save();
    const B = statSync(await download.path()).size;
    const toast = norm(await page.locator('#toasts .toast.ok').last().textContent());
    const shown = info.split(' · ').at(-1);
    rows.push({ scale, info, B, toast });
    if (oneBit) expect.soft(info, '#expInfo (board D4)').toBe(`2 colours · 1-bit indexed PNG · ${Math.round(B / 1024)} KB`);
    expect.soft(shownMatches(shown, B), `shown "${shown}" = ${B} bytes rounded to its unit`).toBe(true);
    expect.soft(toast, 'saved toast: size').toContain(`${size[0]} × ${size[1]}`);
    expect.soft(toast, 'saved toast: the same size text').toContain(shown);
    return B;
  }
  const B4 = await measure(4, [1280, 960], true);
  expect.soft(B4, 'Harbour ×4 ≤ 10,240 bytes').toBeLessThanOrEqual(10240);
  await measure(8, [2560, 1920], true);
  await page.keyboard.press('Escape');
  await pick(page, dd, 'width', 640);
  await pick(page, dd, 'palette', 'retro16');
  await dd.openExport();
  await measure(4, [2560, 1920], false);
  console.log(`NFR-038 exports: ${JSON.stringify(rows)}`);
});
