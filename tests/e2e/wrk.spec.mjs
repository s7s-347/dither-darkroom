// WRK-016 to WRK-026 (TEST_PLAN §4.2): the worker and job pipeline in Chrome.
// Expected values come from the plan's Expected column. The relay shim (WRK-017) and the decode gate (WRK-021) are
// defined here as the plan describes them; tests/e2e/helpers/worker-spy.mjs releases only in bulk, and these cases
// need release(i) and inject(data).
import { readFileSync } from 'node:fs';
import { test, expect, F, FILE_URL, DESKTOP } from './fixtures.mjs';
import { Darkroom } from './pages/darkroom.mjs';

/* ---------------- relay shim (WRK-017) and decode gate (WRK-021) ---------------- */

const RELAY = () => {
  const Real = window.Worker;
  const wk = (window.__wk = {
    sent: [], got: [], held: [], hold: null, workers: 0,
    /** Deliver held[i] to the page (once). */
    release(i) { const e = wk.held[i]; if (!e || e.done) return false; e.done = true; wk.app.call(wk.worker, e.ev); return true; },
    /** Deliver a synthetic reply. */
    inject(data) { wk.app.call(wk.worker, new MessageEvent('message', { data })); },
  });
  window.Worker = class RelayWorker extends Real {
    constructor(...a) { super(...a); wk.worker = this; wk.workers++; }
    postMessage(m, transfer) {
      const e = { type: m?.type, id: m?.id, width: m?.s?.width, strength: m?.s?.strength, method: m?.s?.method, scale: m?.scale, w: m?.w, h: m?.h, t: performance.now() };
      const buf = m?.type === 'photo' ? (m.rgba instanceof ArrayBuffer ? m.rgba : m.rgba?.buffer) : null;
      if (buf) Object.assign(e, { bytes: buf.byteLength, inTransfer: Array.isArray(transfer) && transfer.includes(buf) });
      const out = super.postMessage(m, transfer);
      if (buf) e.bytesAfter = buf.byteLength;
      if (transfer) e.transferAfter = [...transfer].map((b) => b.byteLength);
      wk.sent.push(e);
      return out;
    }
    set onmessage(fn) {
      wk.app = fn;
      super.onmessage = (ev) => {
        const m = ev.data;
        wk.got.push({ type: m?.type, id: m?.id, f: m?.f, done: m?.done, job: m?.job, w: m?.w, h: m?.h, t: performance.now() });
        if (typeof wk.hold === 'function' && wk.hold(m)) wk.held.push({ ev, type: m.type, id: m.id, palette: m.palette, done: false });
        else fn.call(this, ev);
      };
    }
    get onmessage() { return wk.app; }
  };
};

const GATE = () => {
  const real = window.createImageBitmap.bind(window);
  let resolve = null, armed = false;
  const g = (window.__gate = {
    reached: false, reachedAt: 0,
    arm() { armed = true; g.reached = false; g.p = new Promise((r) => (resolve = r)); },
    open() { armed = false; resolve?.(); },
  });
  g.arm();
  window.createImageBitmap = async (...a) => {
    if (armed) { g.reached = true; g.reachedAt = performance.now(); await g.p; }
    const out = await real(...a);
    g.decoded = performance.now(); // the working copy of the big photo exists
    return out;
  };
};
/** Pass-through: record when the big photo's working copy is made, and when each <img>.decode() settles. */
const BITMAP_PROBE = () => {
  const real = window.createImageBitmap.bind(window), decode = HTMLImageElement.prototype.decode;
  window.__decoded = [];
  window.__decodes = [];
  window.createImageBitmap = async (...a) => { const out = await real(...a); window.__decoded.push(performance.now()); return out; };
  HTMLImageElement.prototype.decode = function () {
    const e = { t0: performance.now() };
    window.__decodes.push(e);
    return decode.call(this).finally(() => { e.t1 = performance.now(); e.size = `${this.naturalWidth}x${this.naturalHeight}`; });
  };
};

/* ---------------- helpers ---------------- */

const wk = (page, fn, arg) => page.evaluate(fn, arg);
const holdTypes = (page, types) => page.evaluate((t) => { window.__wk.hold = t ? (m) => t.includes(m?.type) : null; }, types);
const heldCount = (page) => page.evaluate(() => window.__wk.held.length);
const waitHeld = (page, n) => expect.poll(() => heldCount(page), { message: `held replies reach ${n}` }).toBe(n);
const release = (page, i) => page.evaluate((j) => window.__wk.release(j), i);
const sent = (page) => page.evaluate(() => window.__wk.sent);
const got = (page) => page.evaluate(() => window.__wk.got);
/** The case is about elapsed time (a stale reply must not take effect, a toast must not leave): a real wait. */
const elapse = (ms) => new Promise((r) => setTimeout(r, ms));

/** Record an observed value on the test (shown in the JSON report). */
const observed = (what) => test.info().annotations.push({ type: 'observed', description: typeof what === 'string' ? what : JSON.stringify(what) });
/** FNV-1a of a canvas's pixels, with its size. */
const hashOf = (page, sel) => page.evaluate((q) => [...document.querySelectorAll(q)].map((c) => {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let h = 0x811c9dc5;
  for (let i = 0; i < d.length; i++) { h ^= d[i]; h = Math.imul(h, 16777619); }
  return `${c.width}x${c.height}:${(h >>> 0).toString(16)}`;
}), sel);
const canvasSize = (page) => page.evaluate(() => { const c = document.getElementById('cvOut'); return [c.width, c.height]; });
/** Wait until the newest render or sheet request has its reply (or error) back, then for Developed. */
async function settled(page, dd) {
  await expect.poll(() => page.evaluate(() => {
    const w = window.__wk, last = w.sent.filter((e) => e.type === 'render' || e.type === 'sheet').at(-1);
    return !last || w.got.some((g) => g.id === last.id && (g.type === last.type || g.type === 'error'));
  }), { message: 'the newest request has its reply' }).toBe(true);
  await dd.developed();
}
/** Wait until the n-th photo has been sent and its print is back (the status can still describe the old print). */
async function printOfNewPhoto(page, dd, n) {
  await expect.poll(async () => (await sent(page)).filter((e) => e.type === 'photo').length, { timeout: 60_000, message: `photo ${n} sent` }).toBe(n);
  await settled(page, dd);
}
/** A MutationObserver log of #status text (whitespace collapsed), stamped with performance.now(). */
const watchStatus = (page) => page.evaluate(() => {
  const el = document.getElementById('status'), log = (window.__statusLog = []);
  const push = () => { const t = el.textContent.replace(/\s+/g, ' ').trim(); if (log.at(-1)?.text !== t) log.push({ t: performance.now(), text: t }); };
  push();
  new MutationObserver(push).observe(el, { childList: true, subtree: true, characterData: true });
});
const statusLog = (page) => page.evaluate(() => window.__statusLog);
const runningAnimations = (page) => page.evaluate(() => document.querySelector('#progress b').getAnimations().filter((a) => a.playState === 'running').length);
const toHex = (rgb) => '#' + rgb.match(/\d+/g).slice(0, 3).map((v) => (+v).toString(16).padStart(2, '0')).join('');
const swatches = (page) => page.evaluate(() => [...document.querySelectorAll('#photoSw i')].map((i) => getComputedStyle(i).backgroundColor));
/** Collect console and page errors on a page the shared fixture does not watch. */
function watchErrors(pg) {
  const errors = [];
  pg.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  pg.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  pg.on('crash', () => errors.push('crash'));
  return errors;
}
/** Set files on #file from the page, `gap` ms apart, as setInputFiles does (files, then input and change events). */
const burst = (page, names, gap) => page.evaluate(async ({ files, gap }) => {
  const input = document.getElementById('file'), at = [];
  const made = files.map((f) => new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type })); // before the first open
  for (const [i, file] of made.entries()) {
    if (i) await new Promise((r) => setTimeout(r, gap));
    at.push(performance.now());
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return at;
}, { gap, files: names.map((n) => ({ name: n, type: n.endsWith('.png') ? 'image/png' : 'image/jpeg', b64: readFileSync(F(n)).toString('base64') })) });

async function start(page, dd, { gate = false } = {}) {
  await page.addInitScript(RELAY);
  if (gate) await page.addInitScript(GATE);
  await dd.goto();
}

/* ---------------- cases ---------------- */

test('WRK-016 The Blob-built worker runs from file:// and over http', async ({ page, dd, browser }) => {
  const run = async (pg, d, url) => {
    const workers = [], errors = watchErrors(pg);
    pg.on('worker', (w) => workers.push(w));
    await d.goto(url);
    await pg.locator('[data-sample="harbour"]').click();
    await d.developed(10_000); // proposed budget: Developed within 10 s
    expect(workers, `${url}: exactly 1 worker`).toHaveLength(1);
    expect(workers[0].url(), `${url}: the worker comes from a Blob URL`).toMatch(/^blob:/);
    expect(await workers[0].evaluate(() => [typeof ddCore, typeof ddWorker])).toEqual(['function', 'function']);
    expect(await d.cvOut.evaluate((c) => [c.width, c.height])).toEqual([320, 240]);
    expect(errors, `${url}: console errors`).toEqual([]);
  };
  await run(page, dd, 'http://localhost:4174/index.html');
  const ctx = await browser.newContext({ ...DESKTOP, serviceWorkers: 'block' });
  try {
    const pg = await ctx.newPage();
    await run(pg, new Darkroom(pg), FILE_URL);
  } finally {
    await ctx.close();
  }
});

test('WRK-017 The page ignores stale render and sheet replies', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  const before = (await hashOf(page, '#cvOut'))[0];

  await holdTypes(page, ['render']);
  await dd.radio('width', 480).check({ force: true });
  await waitHeld(page, 1);
  await dd.radio('width', 640).check({ force: true });
  await waitHeld(page, 2);
  expect(await wk(page, () => window.__wk.held.map((h) => h.id))).toEqual((await sent(page)).filter((e) => e.type === 'render').slice(-2).map((e) => e.id));

  await release(page, 0); // the 480 reply, older
  await elapse(500); // the case is about elapsed time: the stale 480 reply must not take effect within 500 ms
  expect.soft(await canvasSize(page), 'step 3: #cvOut is still 320 × 240').toEqual([320, 240]);
  expect.soft((await hashOf(page, '#cvOut'))[0], 'step 3: #cvOut pixels unchanged').toBe(before);
  // the newest (640) request has shown its bar for over 300 ms, and board S names the print being developed
  await expect.soft(dd.status, 'step 3: #status does not show the stale 480 × 360 print').not.toContainText('480 × 360', { timeout: 1 });
  await expect.soft(dd.status, 'step 3: #status names the newest request (board S)').toContainText('640 × 480', { timeout: 1 });

  await release(page, 1);
  await expect.poll(() => canvasSize(page), { message: 'step 4: #cvOut 640 × 480' }).toEqual([640, 480]);
  await dd.developed();

  await holdTypes(page, null);
  await dd.radio('view', 'sheet').check({ force: true });
  await settled(page, dd);
  await wk(page, () => { window.__wk.held.length = 0; });
  await holdTypes(page, ['sheet']);
  await dd.radio('width', 480).check({ force: true });
  await waitHeld(page, 1);
  await dd.radio('width', 320).check({ force: true });
  await waitHeld(page, 2);
  await release(page, 1); // the 320 sheet, newest
  await dd.developed();
  const sheetBefore = { hashes: await hashOf(page, '.csheet canvas'), status: await dd.status.textContent() };
  expect(sheetBefore.hashes).toHaveLength(6);
  await release(page, 0); // the 480 sheet, stale
  await elapse(500); // the case is about elapsed time: the stale 480 sheet must not take effect within 500 ms
  expect.soft({ hashes: await hashOf(page, '.csheet canvas'), status: await dd.status.textContent() }, 'step 5: unchanged by the stale sheet').toEqual(sheetBefore);

  await holdTypes(page, null);
  await dd.radio('view', 'preview').check({ force: true });
  await dd.developed();
  expect.soft(await canvasSize(page), 'step 6: #cvOut 320 × 240').toEqual([320, 240]);
  await expect.soft(dd.status, 'step 6: #status contains "320 × 240"').toContainText('320 × 240');
});

test('WRK-018 The photo-palette tile never shows an earlier photo\'s palette', async ({ page, dd }) => {
  await start(page, dd);
  await holdTypes(page, ['photoPalette']);
  await dd.sample('harbour');
  await waitHeld(page, 1);
  await dd.openFile(F('narrow-300x200.png'));
  await dd.developed();
  await waitHeld(page, 2);

  const harbourPal = await wk(page, () => window.__wk.held[0].palette);
  await release(page, 0); // harbour's palette
  await elapse(300); // the case is about elapsed time: harbour's late palette must not reach the tile within 300 ms
  const after3 = (await swatches(page)).map(toHex);
  const harbourHex = harbourPal.map((c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join(''));
  expect.soft(after3, 'step 3: #photoSw does not show harbour\'s palette').not.toEqual(harbourHex);
  expect.soft(after3, 'step 3: an empty tile until the new palette arrives (proposed)').toHaveLength(0);

  await release(page, 1);
  await expect.poll(async () => (await swatches(page)).length, { message: 'step 4: swatches appear' }).toBeGreaterThan(0);
  const after4 = (await swatches(page)).map(toHex);
  expect(after4.length).toBeGreaterThanOrEqual(2);
  expect(after4.length).toBeLessThanOrEqual(6);

  const pg = await page.context().newPage();
  try {
    const errors = watchErrors(pg), d = new Darkroom(pg);
    await d.goto();
    await d.openFile(F('narrow-300x200.png'));
    await d.developed();
    await expect.poll(async () => (await swatches(pg)).length).toBeGreaterThan(0);
    expect(after4, 'step 4 equals a fresh page\'s palette, in order').toEqual((await swatches(pg)).map(toHex));
    expect(errors).toEqual([]);
  } finally {
    await pg.close();
  }
});

test('WRK-019 Determinate progress only for jobs over 150 ms', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await page.evaluate(() => {
    const rec = (window.__rec = { mut: [], raf: [] });
    const pg = document.getElementById('progress'), eb = document.getElementById('exportBtn'), cv = document.getElementById('cvOut'), st = document.getElementById('status');
    const snap = () => rec.mut.push({ t: performance.now(), hidden: pg.hidden, now: pg.getAttribute('aria-valuenow'), role: pg.getAttribute('role'), dis: eb.getAttribute('aria-disabled'), text: eb.textContent.trim(), status: st.textContent });
    snap();
    new MutationObserver(snap).observe(pg, { attributes: true, attributeFilter: ['hidden', 'aria-valuenow'] });
    new MutationObserver(snap).observe(eb, { attributes: true, attributeFilter: ['aria-disabled'], childList: true, subtree: true, characterData: true });
    new MutationObserver(snap).observe(st, { childList: true, subtree: true, characterData: true });
    const tick = () => { rec.raf.push({ t: performance.now(), op: getComputedStyle(cv).opacity, hidden: pg.hidden }); requestAnimationFrame(tick); };
    tick();
  });
  const rec = () => page.evaluate(() => window.__rec);
  const lastRender = async () => (await sent(page)).filter((e) => e.type === 'render').at(-1);

  // Step 1: fast
  const t1 = await page.evaluate(() => performance.now());
  await dd.radio('method', 'threshold').check({ force: true });
  await settled(page, dd);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const fast = await lastRender(), fastReply = (await got(page)).find((g) => g.type === 'render' && g.id === fast.id);
  observed({ fastReplyMs: +(fastReply.t - fast.t).toFixed(1) });
  expect(fastReply.t - fast.t, 'precondition: the fast reply arrived within 120 ms').toBeLessThan(120);
  const r1 = await rec(), t1end = await page.evaluate(() => performance.now());
  const m1 = r1.mut.filter((e) => e.t >= t1), f1 = r1.raf.filter((e) => e.t >= t1 && e.t <= t1end);
  expect.soft(m1.filter((e) => !e.hidden), 'step 1: #progress never shows').toEqual([]);
  expect.soft(m1.filter((e) => e.dis === 'true' || e.text !== 'Export PNG'), 'step 1: Export stays "Export PNG"').toEqual([]);
  expect.soft(f1.filter((e) => e.op !== '1').map((e) => e.op), 'step 1: #cvOut opacity stays 1').toEqual([]);

  // Step 2: slow (held)
  await holdTypes(page, ['render']);
  const t2 = await page.evaluate(() => performance.now());
  await dd.radio('method', 'bayer4').check({ force: true });
  await waitHeld(page, 1);
  await elapse(600); // the case is about elapsed time: the bar must appear at 150 ms, not before
  const tRelease = await page.evaluate(() => { const t = performance.now(); window.__wk.release(0); return t; });
  await elapse(300); // keep sampling 300 ms after the release
  const slow = await lastRender(), r2 = await rec();
  const m2 = r2.mut.filter((e) => e.t >= t2), f2 = r2.raf.filter((e) => e.t >= t2);
  const shown = m2.find((e) => !e.hidden);
  expect(shown, 'step 2: #progress shows').toBeTruthy();
  const at = shown.t - slow.t;
  observed({ barShownAfterPostMs: +at.toFixed(1), shown });
  expect.soft(at, 'step 2: #progress shows 150–200 ms after the postMessage').toBeGreaterThanOrEqual(150);
  expect.soft(at, 'step 2: #progress shows 150–200 ms after the postMessage').toBeLessThanOrEqual(200);
  expect.soft([...m2, ...f2].filter((e) => !e.hidden && e.t < slow.t + 150), 'step 2: never before 150 ms').toEqual([]);
  expect.soft([shown.role, shown.now], 'step 2: determinate progressbar at 0').toEqual(['progressbar', '0']);
  expect.soft(shown.text, 'step 2: Export reads "Developing… 0%"').toBe('Developing… 0%');
  const hidden = m2.find((e) => e.t >= tRelease && e.hidden && /developed in/.test(e.status));
  expect(hidden, 'step 2: after release, #progress hidden and Developed').toBeTruthy();
  observed({ hiddenAfterReleaseMs: +(hidden.t - tRelease).toFixed(1) });
  expect.soft(hidden.t - tRelease, 'step 2: within 100 ms of the release').toBeLessThanOrEqual(100);
  expect.soft(f2.filter((e) => e.t < shown.t && e.op !== '1').map((e) => e.op), 'step 2: opacity 1 before the bar shows').toEqual([]);
  const late = f2.filter((e) => e.t >= hidden.t + 250);
  expect(late.length, 'samples from 250 ms after the bar hides').toBeGreaterThan(0);
  expect.soft(late.filter((e) => e.op !== '1').map((e) => e.op), 'step 2: opacity 1 from 250 ms after the bar hides').toEqual([]);
});

test('WRK-020 The previous print stays on screen, dimmed to 55%, while a progress bar shows (Q9)', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await expect(dd.radio('zoom', 'fit')).toBeChecked();
  const dots = await page.evaluate(() => {
    const cv = document.getElementById('cvOut'), d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data, r = document.getElementById('easel').getBoundingClientRect(), k = r.width / cv.width;
    const is = (x, y, c) => { const i = (y * cv.width + x) * 4; return d[i] === c[0] && d[i + 1] === c[1] && d[i + 2] === c[2]; };
    const pick = (c) => { // a dot inside a 3 × 3 block of its colour, more than 8 px above the easel's bottom edge
      for (let y = 1; y < cv.height - 1; y++) for (let x = 1; x < cv.width - 1; x++) {
        if ((y + 0.5) * k > r.height - 8) continue;
        let ok = true;
        for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1 && ok; dx++) ok = is(x + dx, y + dy, c);
        if (ok) return { x: Math.floor(r.left + (x + 0.5) * k), y: Math.floor(r.top + (y + 0.5) * k) };
      }
      return null;
    };
    return { white: pick([244, 241, 234]), black: pick([14, 13, 12]) };
  });
  expect(dots.white && dots.black, 'a white and a black dot to read').toBeTruthy();
  const hash0 = (await hashOf(page, '#cvOut'))[0];

  await holdTypes(page, ['render']);
  await dd.radio('method', 'atkinson').check({ force: true });
  await waitHeld(page, 1);
  await elapse(450); // the bar at 150 ms + the 200 ms fade + margin
  await expect(dd.progress, 'precondition: a progress bar shows').toBeVisible();
  expect.soft(await dd.cvOut.evaluate((c) => getComputedStyle(c).opacity)).toBe('0.55');
  expect.soft((await hashOf(page, '#cvOut'))[0], 'the previous print stays').toBe(hash0);
  await expect.soft(dd.easel).toBeVisible();
  const shot = (await page.screenshot()).toString('base64');
  const px = await page.evaluate(async ({ b64, dots }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const at = ({ x, y }) => [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)];
    return { white: at(dots.white), black: at(dots.black) };
  }, { b64: shot, dots });
  observed({ dots, onScreen: px });
  const near = (got, want) => got.every((v, i) => Math.abs(v - want[i]) <= 2);
  expect.soft(near(px.white, [151, 150, 146]), `white dot on screen ${px.white}, expected (151,150,146) ±2`).toBe(true);
  expect.soft(near(px.black, [25, 24, 24]), `black dot on screen ${px.black}, expected (25,24,24) ±2`).toBe(true);
  await release(page, 0);
  await dd.developed();
  await expect.soft(dd.cvOut).toHaveCSS('opacity', '1');

  await holdTypes(page, null);
  await dd.radio('view', 'sheet').check({ force: true });
  await settled(page, dd);
  await wk(page, () => { window.__wk.held.length = 0; });
  await holdTypes(page, ['sheet']);
  await dd.radio('palette', 'silver4').check({ force: true });
  await waitHeld(page, 1);
  await expect(dd.progress, 'precondition: the sheet shows a bar').toBeVisible();
  await expect.soft(page.locator('.csheet canvas').first(), 'contact sheet: frames dimmed while held').toHaveCSS('opacity', '0.55');
  await release(page, 0);
  await dd.developed();
});

test('WRK-021 "Opening photo…" is indeterminate while a photo decodes @big', async ({ page, dd }) => {
  test.setTimeout(180_000);
  await start(page, dd, { gate: true });
  await watchStatus(page);
  const BIG = F('big-8064x6048.jpg'), M1 = 'Opening photo… · 8064 × 6048 · Floyd–Steinberg · 1-bit', NAMED = 'Opening photo… · big-8064x6048.jpg';
  const reached = () => expect.poll(() => page.evaluate(() => window.__gate.reached), { timeout: 60_000, message: 'the decode reaches the gate' }).toBe(true);
  const checkForms = async (step) => {
    const first = (await statusLog(page)).find((e) => e.text.includes('Opening photo…'));
    expect.soft(first?.text, `${step}: the first "Opening photo…" text names the file (Q8)`).toBe(NAMED);
    await expect.soft(dd.status, `${step}: within 1 s of the gate, the M1 form (Q8)`).toHaveText(M1, { timeout: 1000 });
    const log = await statusLog(page), iM1 = log.findIndex((e) => e.text === M1);
    expect.soft(iM1 >= 0 && log.slice(iM1 + 1).every((e) => e.text !== NAMED), `${step}: the file-name form is not logged after the M1 form`).toBe(true);
  };
  const busyBits = async (step) => {
    await expect.soft(dd.progress, `${step}: #progress visible`).toBeVisible();
    await expect.soft(dd.progress).toHaveAttribute('role', 'progressbar');
    expect.soft(await dd.progress.getAttribute('aria-valuenow'), `${step}: indeterminate`).toBeNull();
    await expect.soft(dd.exportBtn).toHaveText('Opening photo…');
  };

  // Step 1
  await dd.openFile(BIG);
  await reached();
  await busyBits('step 1');
  expect.soft(await runningAnimations(page), 'step 1: the moving segment runs').toBeGreaterThanOrEqual(1);
  expect.soft(await dd.exportBtn.evaluate((b) => b.disabled || b.getAttribute('aria-disabled') === 'true'), 'step 1: Export can\'t be activated').toBe(true);
  await checkForms('step 1');
  // Step 2
  await page.evaluate(() => window.__gate.open());
  await printOfNewPhoto(page, dd, 1);
  expect(await canvasSize(page)).toEqual([320, 240]);
  await expect(page.locator('#pWork')).toHaveText('worked at 2048×1536');

  const reopen = async (step, reduced) => {
    const hash0 = (await hashOf(page, '#cvOut'))[0], photos = (await sent(page)).filter((e) => e.type === 'photo').length;
    await page.evaluate(() => { window.__statusLog.length = 0; window.__gate.arm(); });
    await dd.openFile(BIG);
    await reached();
    await busyBits(step);
    if (reduced) expect.soft(await runningAnimations(page), `${step}: static under reduced motion`).toBe(0);
    else expect.soft(await runningAnimations(page), `${step}: the moving segment runs`).toBeGreaterThanOrEqual(1);
    await checkForms(step);
    const samples = await page.evaluate(() => new Promise((done) => { // sample for 1 s
      const out = [], t0 = performance.now(), b = document.getElementById('exportBtn'), cv = document.getElementById('cvOut');
      const tick = () => { out.push({ dis: b.disabled, aria: b.getAttribute('aria-disabled'), op: getComputedStyle(cv).opacity }); performance.now() - t0 < 1000 ? requestAnimationFrame(tick) : done(out); };
      tick();
    }));
    expect.soft(samples.filter((e) => e.aria !== 'true' || e.dis).length, `${step}: Export aria-disabled "true", not disabled (D17)`).toBe(0);
    expect.soft((await hashOf(page, '#cvOut'))[0], `${step}: the previous print stays`).toBe(hash0);
    await expect.soft(dd.cvOut, `${step}: dimmed while the bar shows (Q9)`).toHaveCSS('opacity', '0.55');
    await page.evaluate(() => window.__gate.open());
    await printOfNewPhoto(page, dd, photos + 1);
  };
  await reopen('step 3');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await reopen('step 5', true);
});

test('WRK-022 While developing, Export keeps focus, shows the same text and does nothing (D14, D17) @a11y @big', async ({ page, dd }) => {
  test.setTimeout(180_000);
  await start(page, dd); // the relay only passes messages through here; it tells the test when the newest reply is back
  await dd.openFile(F('big-8064x6048.jpg'));
  await printOfNewPhoto(page, dd, 1);
  await dd.radio('palette', 'photo').check({ force: true });
  for (let i = 0; i < 26; i++) await dd.kPlus.click();
  await expect(dd.kOut).toHaveText('32');
  await settled(page, dd);
  await dd.setWidth(640);
  await settled(page, dd);

  await page.evaluate(() => {
    const out = (window.__samples = []), $ = (id) => document.getElementById(id);
    const tick = () => {
      const b = $('exportBtn'), p = $('progress');
      out.push({ status: $('status').textContent.replace(/\s+/g, ' ').trim(), text: b.textContent.trim(), aria: b.getAttribute('aria-disabled'), dis: b.disabled, active: document.activeElement?.id, now: p.getAttribute('aria-valuenow'), busy: !p.hidden, open: $('exportDlg').open });
      window.__sampling = requestAnimationFrame(tick);
    };
    tick();
  });
  await dd.radio('view', 'sheet').check({ force: true });
  await page.focus('#exportBtn');
  // "The Enter while busy": the develop is busy from 150 ms, so wait for it before pressing.
  await expect(dd.exportBtn).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await dd.developed(60_000);
  const samples = await page.evaluate(() => { cancelAnimationFrame(window.__sampling); return window.__samples; });
  const busy = samples.filter((e) => e.busy);
  expect(busy.length, 'precondition: at least 3 busy samples').toBeGreaterThanOrEqual(3);
  let lastN = -1, lastP = -1;
  const bad = [];
  for (const e of busy) {
    const n = e.status.match(/^(\d+) of 6 developed/), p = e.text.match(/^Developing… (\d+)%$/);
    if (!n || +n[1] > 5 || +n[1] < lastN) bad.push(`status "${e.status}"`); else lastN = +n[1];
    if (!p || +p[1] > 100 || +p[1] < lastP || p[1] !== e.now) bad.push(`export "${e.text}" with aria-valuenow ${e.now}`); else lastP = +p[1];
    if (e.aria !== 'true' || e.dis || e.active !== 'exportBtn') bad.push(`aria-disabled ${e.aria}, disabled ${e.dis}, focus ${e.active}`);
    if (e.open) bad.push('#exportDlg opened while busy');
  }
  observed({ busySamples: busy.length, badSamples: bad.length, statuses: [...new Set(busy.map((e) => e.status.replace(/ ·.*/, '')))] });
  expect.soft([...new Set(bad)], 'busy samples (D14, D17)').toEqual([]);
  await expect(dd.exportBtn).toHaveText('Export PNG');
  await expect(dd.exportBtn).toHaveAttribute('aria-disabled', 'false');
  expect(await dd.exportDlg.evaluate((d) => d.open), 'the Enter while busy did nothing').toBe(false);
  await expect(dd.exportBtn).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => dd.exportDlg.evaluate((d) => d.open)).toBe(true);
});

test('WRK-023 A worker error becomes a lasting alert; a stale error is ignored', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await holdTypes(page, ['render']);
  await dd.radio('method', 'atkinson').check({ force: true });
  await waitHeld(page, 1);
  const N = (await sent(page)).filter((e) => e.type === 'render').at(-1).id;
  await expect(dd.progress).toBeVisible(); // settle the 150 ms state first, so "unchanged" compares like with like
  const snap = () => page.evaluate(() => ({ hidden: document.getElementById('progress').hidden, now: document.getElementById('progress').getAttribute('aria-valuenow'), status: document.getElementById('status').textContent }));
  const s0 = await snap();

  await page.evaluate((id) => window.__wk.inject({ type: 'error', id, job: 'render', message: 'stale' }), N - 1);
  await elapse(300); // the case is about elapsed time: the stale error must not take effect within 300 ms
  await expect.soft(dd.toasts.locator('> *'), 'step 1: no toast').toHaveCount(0);
  expect.soft(await snap(), 'step 1: #progress and #status unchanged').toEqual(s0);

  await page.evaluate((id) => window.__wk.inject({ type: 'error', id, job: 'render', message: 'Test failure' }), N);
  const toast = dd.toasts.locator('> *');
  await expect(toast).toHaveCount(1);
  await expect.soft(toast).toHaveAttribute('role', 'alert');
  await expect.soft(toast).toContainText('Test failure');
  const dismiss = toast.getByRole('button', { name: 'Dismiss' });
  await expect.soft(dismiss).toBeVisible();
  const box = await dismiss.boundingBox();
  expect.soft(box && box.width >= 44 && box.height >= 44, `Dismiss is ${box?.width} × ${box?.height}, at least 44 × 44`).toBe(true);
  await expect.soft(dd.progress).toBeHidden();
  await expect.soft(dd.status).not.toContainText('Developing');
  await elapse(7000); // the case is about elapsed time: an error toast never leaves by itself
  await expect.soft(toast, 'step 2: still present after 7 s').toHaveCount(1);

  await holdTypes(page, null);
  const n0 = (await sent(page)).length;
  await dd.radio('method', 'fs').check({ force: true });
  await expect.poll(async () => (await sent(page)).slice(n0).filter((e) => e.type === 'render').length, { message: 'step 3: a new render is sent' }).toBe(1);
  await settled(page, dd);
  expect(await canvasSize(page)).toEqual([320, 240]);
});

test.describe('WRK-024 Overlapping opens: the one started last wins', () => {
  const noToasts = (dd) => expect.soft(dd.toasts.locator('> *'), '0 toasts').toHaveCount(0);

  test('WRK-024 (a) A small photo opened during a 48 MP decode wins, and stays @big', async ({ page, dd }) => {
    test.setTimeout(180_000);
    await start(page, dd, { gate: true });
    await watchStatus(page);
    await dd.openFile(F('big-8064x6048.jpg'));
    await expect(dd.status).toContainText('Opening photo…');
    await dd.openFile(F('narrow-300x200.png'));
    await dd.developed();
    expect.soft(await canvasSize(page), 'before the gate opens').toEqual([256, 171]);
    const tDeveloped = await page.evaluate(() => performance.now());
    await expect.poll(() => page.evaluate(() => window.__gate.reached), { timeout: 60_000 }).toBe(true);
    await page.evaluate(() => window.__gate.open());
    await elapse(3000); // the case is about elapsed time: the older, bigger decode finishes later and must not win
    expect(await page.evaluate(() => window.__gate.decoded ?? 0), 'precondition: the 48 MP decode finished within the 3 s').toBeGreaterThan(tDeveloped);
    const photos = (await sent(page)).filter((e) => e.type === 'photo');
    expect.soft(photos.map((e) => [e.w, e.h]), 'exactly one photo sent, 300 × 200').toEqual([[300, 200]]);
    expect.soft(await canvasSize(page), 'after the gate opens').toEqual([256, 171]);
    await expect.soft(page.locator('#pName')).toHaveAttribute('title', 'narrow-300x200.png');
    await expect.soft(dd.status).toHaveText(/developed in/);
    const later = (await statusLog(page)).filter((e) => e.t > tDeveloped && e.text.includes('Opening photo…'));
    expect.soft(later, '"Opening photo…" never shows again').toEqual([]);
    await noToasts(dd);
    await dd.openExport();
    await dd.choose('scale', 1);
    await expect(dd.expInfo).toHaveText(/\d+(\.\d+)? (KB|MB|bytes)/);
    const download = await dd.save();
    const png = readFileSync(await download.path());
    expect([png.readUInt32BE(16), png.readUInt32BE(20)], 'IHDR').toEqual([256, 171]);
  });

  for (const [part, order, want] of [
    ['(b)', ['big-8064x6048.jpg', 'tall-768x1024.png', 'exif-orient6.jpg', 'narrow-300x200.png'], 'narrow'],
    ['(c)', ['tall-768x1024.png', 'exif-orient6.jpg', 'narrow-300x200.png', 'big-8064x6048.jpg'], 'big'],
  ]) {
    test(`WRK-024 ${part} A burst of four opens: the last one wins @big`, async ({ page, dd }) => {
      test.setTimeout(180_000);
      await page.addInitScript(BITMAP_PROBE);
      await start(page, dd);
      await dd.sample('harbour');
      const at = await burst(page, order, 50);
      observed({ opensStartedAt: at.map((t) => Math.round(t - at[0])) });
      await expect(page.locator('#pName')).toHaveAttribute('title', order.at(-1), { timeout: 60_000 });
      await dd.developed(60_000);
      const read = () => page.evaluate(() => ({ name: document.getElementById('pName').title, dims: document.getElementById('pDims').textContent, work: document.getElementById('pWork').textContent, readout: document.getElementById('readout').textContent.replace(/\s+/g, ' ').trim() }));
      const now = await read();
      if (want === 'narrow') {
        expect.soft(now).toEqual({ name: 'narrow-300x200.png', dims: '300 × 200 px', work: now.work, readout: '300 × 200 photo → 256 × 171 print' });
      } else {
        expect.soft([now.dims, now.work]).toEqual(['8064 × 6048 px', 'worked at 2048×1536']);
      }
      await elapse(3000); // the case is about elapsed time: a slower, earlier open must not replace the last one
      expect.soft(await read(), 'unchanged 3 s later').toEqual(now);
      const decoded = await page.evaluate(() => window.__decoded), lastPhoto = (await sent(page)).filter((e) => e.type === 'photo').at(-1);
      const decodes = await page.evaluate(() => window.__decodes.map((e) => ({ size: e.size, t0: Math.round(e.t0), t1: Math.round(e.t1) })));
      observed({ bigDecodeDoneMsAfterLastPhotoSent: decoded.map((t) => +(t - lastPhoto.t).toFixed(0)), lastPhoto: [lastPhoto.w, lastPhoto.h], decodes });
      expect(decoded.length, 'precondition: the 48 MP decode finished within the window').toBe(1);
      await noToasts(dd);
    });
  }
});

test('WRK-025 The page hands the worker a working copy of at most 2048 px, transferred @big', async ({ page, dd }) => {
  test.setTimeout(180_000);
  await start(page, dd);
  await dd.sample('harbour');
  await dd.openFile(F('big-8064x6048.jpg'));
  await expect(page.locator('#pName')).toHaveAttribute('title', 'big-8064x6048.jpg', { timeout: 60_000 });
  await settled(page, dd);
  await dd.openFile(F('tall-768x1024.png'));
  await expect(page.locator('#pName')).toHaveAttribute('title', 'tall-768x1024.png');
  await settled(page, dd);
  const photos = (await sent(page)).filter((e) => e.type === 'photo');
  expect(photos.map((e) => [e.w, e.h]), 'harbour, big, tall').toEqual([[1024, 768], [2048, 1536], [768, 1024]]);
  for (const p of photos) {
    expect.soft(p.bytes, `${p.w} × ${p.h}: w·h·4 bytes`).toBe(p.w * p.h * 4);
    expect.soft(p.inTransfer, `${p.w} × ${p.h}: in the transfer list`).toBe(true);
    expect.soft(p.bytesAfter, `${p.w} × ${p.h}: detached after postMessage`).toBe(0);
    expect.soft(Math.max(p.w, p.h), `${p.w} × ${p.h}: no side over 2048`).toBeLessThanOrEqual(2048);
  }
});

test('WRK-026 Requests are keyed: no repeats, and the sheet\'s frames serve frame choice and Preview', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  const clear = () => page.evaluate(() => { window.__wk.sent.length = 0; });
  const posts = async (type) => (await sent(page)).filter((e) => !type || e.type === type);
  await clear();

  // 1) the checked method again
  await dd.radio('method', 'fs').click({ force: true });
  await elapse(500); // the case is about elapsed time: no request within the window
  expect.soft(await posts(), 'step 1: 0 posts').toEqual([]);

  // 2) strength 99, then back to 100
  await dd.strength.focus();
  await page.keyboard.press('ArrowLeft');
  await settled(page, dd);
  await page.keyboard.press('ArrowRight');
  await settled(page, dd);
  expect.soft((await posts()).map((e) => [e.type, e.strength]), 'step 2: two renders, 99 then 100').toEqual([['render', 99], ['render', 100]]);

  // 3) the contact sheet
  await dd.radio('view', 'sheet').check({ force: true });
  await settled(page, dd);
  expect.soft((await posts('sheet')).length, 'step 3: exactly 1 sheet').toBe(1);
  await clear();

  // 4) choose Blue noise from the sheet and open it in Preview
  await page.locator('.csheet [role=radio][aria-checked=true]').focus();
  await expect(page.locator('.csheet [role=radio][aria-checked=true]')).toHaveAttribute('data-method', 'fs');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.csheet [role=radio][aria-checked=true]')).toHaveAttribute('data-method', 'blue');
  await page.keyboard.press('Enter');
  await expect(dd.easel).toBeVisible();
  await elapse(500); // the case is about elapsed time: no request within the window
  expect.soft((await posts()).filter((e) => e.type === 'render' || e.type === 'sheet'), 'step 4: 0 render and 0 sheet posts').toEqual([]);
  await expect.soft(dd.status).toContainText('Blue noise');
  const h4 = (await hashOf(page, '#cvOut'))[0];

  // 5) strength 99, then back to 100
  await dd.strength.focus();
  await page.keyboard.press('ArrowLeft');
  await settled(page, dd);
  await page.keyboard.press('ArrowRight');
  await settled(page, dd);
  expect.soft((await hashOf(page, '#cvOut'))[0], 'step 5: the cached frame is the same print as a fresh render').toBe(h4);
});
