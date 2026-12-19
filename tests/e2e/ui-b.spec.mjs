// Area UI-B of docs/TEST_PLAN.md §4.3: UI-039 to UI-077, except UI-075 (a manual check on real phones).
// Every expected value comes from the plan's Expected column and the spec it cites (§1). src/ was read only for
// selectors and for how to drive a feature. Tags: @phone (phone project), @a11y, @perf (timing runs are the lead's),
// @big (the 48 MP fixture: run alone, with free memory).
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { test, expect, F, payload, PHONE, SMALL_PHONE } from './fixtures.mjs';
import { installWorkerSpy, workerLog, clearWorkerLog } from './helpers/worker-spy.mjs';
import { touch } from './helpers/touch.mjs';

/* ---------------- helpers (this area only) ---------------- */

/** Real time. Used only where a case is about elapsed time (gesture gaps, drag pacing, "no download within 2 s"). */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
const textOf = async (loc) => norm(await loc.textContent());
const INK = [[0x0e, 0x0d, 0x0c], [0xf4, 0xf1, 0xea]]; // 1-bit: #0e0d0c, #f4f1ea (§2.4)
const hexOf = (a, i) => '#' + [a[i], a[i + 1], a[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('');
const isInk = (a, i, tol = 2) => INK.some(([r, g, b]) => Math.abs(a[i] - r) <= tol && Math.abs(a[i + 1] - g) <= tol && Math.abs(a[i + 2] - b) <= tol);
function colourSet(rgba) { const s = new Set(); for (let i = 0; i < rgba.length; i += 4) s.add(hexOf(rgba, i)); return s; }
const bitDepthFor = (n) => (n <= 2 ? 1 : n <= 4 ? 2 : n <= 16 ? 4 : 8); // §2.4 PNG bit depth

/** Independent PNG decoder (8-bit grey/RGB/RGBA, indexed 1/2/4/8-bit). Returns IHDR fields, PLTE and RGBA. */
function decodePng(buf) {
  let p = 8, w = 0, h = 0, depth = 0, ctype = 0, plte = null;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; ctype = d[9]; }
    else if (type === 'PLTE') plte = Buffer.from(d);
    else if (type === 'IDAT') idat.push(d);
    p += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype], bpp = Math.max(1, (ch * depth) >> 3), stride = Math.ceil((w * ch * depth) / 8);
  const raw = inflateSync(Buffer.concat(idat)), rgba = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), cur = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      cur[i] = (line[i] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]) & 255;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (ctype === 3 || ctype === 0) {
        const bit = x * depth, v = (cur[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
        if (ctype === 3) { rgba[o] = plte[3 * v]; rgba[o + 1] = plte[3 * v + 1]; rgba[o + 2] = plte[3 * v + 2]; }
        else rgba[o] = rgba[o + 1] = rgba[o + 2] = Math.round((v * 255) / ((1 << depth) - 1));
        rgba[o + 3] = 255;
      } else { rgba[o] = cur[x * ch]; rgba[o + 1] = cur[x * ch + 1]; rgba[o + 2] = cur[x * ch + 2]; rgba[o + 3] = ch === 4 ? cur[x * ch + 3] : 255; }
    }
    prev = cur;
  }
  return { w, h, depth, ctype, plte, rgba, size: buf.length, tail: buf.subarray(buf.length - 4) };
}
const pngOf = async (download) => decodePng(readFileSync(await download.path()));

/** A canvas's own pixels (getImageData). */
const pixels = (loc) => loc.evaluate((cv) => {
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  let s = '';
  for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode.apply(null, d.subarray(i, i + 0x8000));
  return { w: cv.width, h: cv.height, b64: btoa(s) };
}).then(({ w, h, b64 }) => ({ w, h, rgba: new Uint8Array(Buffer.from(b64, 'base64')) }));

/** Wait until the newest render or sheet job has replied (worker spy), then §2.3 Developed. */
async function settled(page, dd, timeout = 60_000) {
  await expect.poll(async () => {
    const log = await workerLog(page);
    const out = log.filter((e) => e.dir === 'out' && (e.type === 'render' || e.type === 'sheet')).pop();
    return !!out && log.some((e) => e.dir === 'in' && e.id === out.id && (e.type === out.type || e.type === 'error'));
  }, { timeout, message: 'the newest render or sheet job replied' }).toBe(true);
  await dd.developed(timeout);
}

/** The #well content box (clientWidth/Height minus padding), as the plan measures it for Fit. */
const wellContent = (page) => page.evaluate(() => {
  const w = document.getElementById('well'), cs = getComputedStyle(w);
  return { w: w.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), h: w.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) };
});
const rectOf = (loc) => loc.evaluate((e) => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, r: b.right, b: b.bottom }; });
const labelOf = (page, name, value) => page.locator('label').filter({ has: page.locator(`input[name="${name}"][value="${value}"]`) });
const dockBtn = (page, tab) => page.locator(`#dock button[data-tab="${tab}"]`);
const lastToast = (page) => page.locator('#toasts .toast').last();

/** Phone sheet fully up (its transition over) / fully down. */
async function sheetUp(page, dd) {
  await expect(dd.app).toHaveClass(/sheet-open/);
  await expect.poll(() => dd.panel.evaluate((p) => Math.round(p.getBoundingClientRect().bottom - innerHeight))).toBeLessThanOrEqual(0);
}
async function sheetDown(page, dd) {
  await expect(dd.app).not.toHaveClass(/sheet-open/);
  await expect(dd.panel).toBeHidden();
}

/** UI drawn over the easel (split line, knob with its glow, the ORIGINAL / DITHERED tags, and the well's rounded corners
 *  that clip an overflowing print), in easel CSS px. */
const easelOverlays = (page) => page.evaluate(() => {
  const e = document.getElementById('easel').getBoundingClientRect(), wrap = document.getElementById('wellWrap'), ww = wrap.getBoundingClientRect();
  const box = (el, pad) => { const b = el.getBoundingClientRect(); return [b.left - e.left - pad, b.top - e.top - pad, b.right - e.left + pad, b.bottom - e.top + pad]; };
  const rad = parseFloat(getComputedStyle(wrap).borderTopLeftRadius) + 2;
  const corners = [[ww.left, ww.top], [ww.right - rad, ww.top], [ww.left, ww.bottom - rad], [ww.right - rad, ww.bottom - rad]].map(([x, y]) => [x - e.left, y - e.top, x - e.left + rad, y - e.top + rad]);
  return { split: box(document.querySelector('#easel .split'), 2), masks: [box(document.querySelector('#easel .knob'), 22), ...[...document.querySelectorAll('#easel .etag')].map((t) => box(t, 2)), ...corners] };
});
/** Screenshot of the visible part of the easel (inside the well), at device pixels; ox/oy = its offset in the easel. */
async function easelShot(page) {
  const v = await page.evaluate(() => {
    const d = devicePixelRatio, e = document.getElementById('easel').getBoundingClientRect(), w = document.getElementById('well').getBoundingClientRect();
    // whole device pixels: a clip starting on a fractional device pixel is resampled by the capture
    const x = Math.floor(Math.max(e.left, w.left) * d) / d, y = Math.floor(Math.max(e.top, w.top) * d) / d;
    const r = Math.ceil(Math.min(e.right, w.right, innerWidth) * d) / d, b = Math.ceil(Math.min(e.bottom, w.bottom, innerHeight) * d) / d;
    return { x, y, width: r - x, height: b - y, ox: x - e.left, oy: y - e.top, dpr: d };
  });
  const img = decodePng(await page.screenshot({ clip: { x: v.x, y: v.y, width: v.width, height: v.height }, scale: 'device' }));
  return { img, ...v };
}
/** Pixels right of the split that are not 1-bit ink (±2), and distinct colours left of it; overlays and a 1 px rim skipped. */
function splitStats({ img, ox, oy, dpr }, ov) {
  const masked = (x, y) => ov.masks.some(([l, t, r, b]) => x >= l && x <= r && y >= t && y <= b);
  let right = 0, rightOff = 0;
  const left = new Set(), all = new Set(), off = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, colours: new Set() };
  for (let py = dpr; py < img.h - dpr; py++) for (let px = dpr; px < img.w - dpr; px++) {
    const x = ox + (px + 0.5) / dpr, y = oy + (py + 0.5) / dpr, i = (py * img.w + px) * 4;
    all.add(hexOf(img.rgba, i));
    if (masked(x, y)) continue;
    if (x > ov.split[2]) {
      right++;
      if (!isInk(img.rgba, i)) { rightOff++; Object.assign(off, { x0: Math.min(off.x0, x), y0: Math.min(off.y0, y), x1: Math.max(off.x1, x), y1: Math.max(off.y1, y) }); if (off.colours.size < 8) off.colours.add(hexOf(img.rgba, i)); }
    } else if (x < ov.split[0]) left.add(hexOf(img.rgba, i));
  }
  const where = rightOff ? `off-ink at easel x ${off.x0.toFixed(1)}–${off.x1.toFixed(1)}, y ${off.y0.toFixed(1)}–${off.y1.toFixed(1)} (${[...off.colours].join(' ')})` : '';
  return { right, rightOff, leftColours: left.size, allColours: all.size, where };
}
function inkStats({ img, dpr }) {
  let n = 0, off = 0;
  const all = new Set();
  for (let py = dpr; py < img.h - dpr; py++) for (let px = dpr; px < img.w - dpr; px++) {
    const i = (py * img.w + px) * 4;
    n++; if (!isInk(img.rgba, i)) off++;
    all.add(hexOf(img.rgba, i));
  }
  return { n, off, colours: all.size };
}

// UI-046 launches Chrome with --force-color-profile=srgb. Playwright only allows launchOptions per file, so the whole
// area uses it; it pins screenshot colour management, which the other screenshot checks (UI-045, UI-069, UI-070) want too.
test.use({ launchOptions: { args: ['--force-color-profile=srgb'] } });
test.beforeEach(async ({ page }) => { await installWorkerSpy(page); });

/* ---------------- undo ---------------- */

test('UI-039 Undo history cap 50 and partner focus @a11y', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.strength.focus();
  for (let i = 0; i < 55; i++) await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#strength-out')).toHaveText('45%');
  await dd.undo.focus();
  for (let i = 0; i < 50; i++) await page.keyboard.press('Enter');
  await expect(page.locator('#strength-out')).toHaveText('95%');
  await expect(dd.undo).toBeDisabled();
  await expect(dd.redo).toBeFocused();
  for (let i = 0; i < 50; i++) await page.keyboard.press('Enter');
  await expect(page.locator('#strength-out')).toHaveText('45%');
  await expect(dd.redo).toBeDisabled();
  await expect(dd.undo).toBeFocused();
});

test('UI-040 Undo and redo keys do not act in text fields', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('method', 'atkinson');
  await dd.choose('palette', 'custom');
  await dd.hexIn.click();
  await page.keyboard.type('abc');
  for (const key of ['Control+Z', 'Control+Y', 'Control+Shift+Z']) {
    await page.keyboard.press(key);
    await expect(dd.radio('palette', 'custom'), `${key} in #hexIn`).toBeChecked({ timeout: 1000 });
    await expect(dd.radio('method', 'atkinson'), `${key} in #hexIn`).toBeChecked({ timeout: 1000 });
  }
  // an empty part of #stage: the middle of the stage bar, between Compare / Undo / Redo and View
  const bar = await rectOf(page.locator('#barPreview'));
  const at = { x: bar.x + bar.w / 2, y: bar.y + bar.h / 2 };
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, at)).toBe('barPreview');
  await page.mouse.click(at.x, at.y);
  await expect(dd.hexIn).not.toBeFocused();
  await page.keyboard.press('Control+Z');
  await expect(dd.radio('palette', 'bit1')).toBeChecked();
  await expect(dd.radio('method', 'atkinson')).toBeChecked();
});

test('UI-041 Undo skips steps the new photo clamps away', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('width', 480);
  await dd.choose('method', 'atkinson');
  await dd.choose('width', 640);
  await settled(page, dd);
  await dd.openFile(F('narrow-300x200.png'));
  await expect(page.locator('#pName')).toHaveAttribute('title', 'narrow-300x200.png');
  await settled(page, dd);
  await expect(dd.radio('width', 256)).toBeChecked();
  await expect(dd.radio('method', 'atkinson')).toBeChecked();
  await page.keyboard.press('Control+Z');
  await expect(dd.radio('method', 'fs')).toBeChecked();
  await expect(dd.radio('width', 256)).toBeChecked();
  await expect.soft(dd.undo, '#undo disabled: the only step left clamps to the current settings').toBeDisabled({ timeout: 2000 });
  await page.keyboard.press('Control+Shift+Z');
  await expect(dd.radio('method', 'atkinson')).toBeChecked();
  await expect(dd.radio('width', 256)).toBeChecked();
});

/* ---------------- zoom, Fit, DPR, panning, Compare ---------------- */

test('UI-042 Zoom labels and k follow a DPR change without reload', async ({ page, dd }) => {
  // Chrome fires no 'change' on a resolution query under CDP emulation, so keep every MediaQueryList the page makes
  await page.addInitScript(() => {
    const mm = window.matchMedia;
    window.__mql = [];
    window.matchMedia = (q) => { const m = mm.call(window, q); window.__mql.push(m); return m; };
  });
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('zoom', 2);
  const cdp = await page.context().newCDPSession(page);
  const atDpr = async (d) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: d, mobile: false });
    // as a real zoom or a move to another screen does (filter() is a snapshot: a listener may add a list)
    await page.evaluate(() => { for (const m of window.__mql.filter((l) => /resolution:.*dppx/.test(l.media))) m.dispatchEvent(new MediaQueryListEvent('change', { media: m.media, matches: m.matches })); });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // the plan's 2 frames
    return page.evaluate(() => ({
      dpr: devicePixelRatio,
      labels: [...document.querySelectorAll('#zoomSeg label')].map((l) => l.textContent.replace(/\s+/g, ' ').trim()),
      checked: document.querySelector('input[name=zoom]:checked')?.value,
      width: document.getElementById('cvOut').getBoundingClientRect().width,
      status: document.getElementById('status').textContent.replace(/\s+/g, ' ').trim(),
    }));
  };
  let v = await atDpr(1.25);
  expect(v.dpr).toBe(1.25);
  expect.soft(v.labels.slice(1), 'dpr 1.25 labels').toEqual(['80%', '240%', '400%']);
  expect.soft(v.checked, 'dpr 1.25 checked').toBe('2');
  expect.soft(v.width, 'dpr 1.25 width (k 3)').toBeCloseTo(768, 1);
  expect.soft(v.status, 'dpr 1.25 status').toContain('shown at 240%');
  v = await atDpr(1.5);
  expect.soft(v.labels.slice(1), 'dpr 1.5 labels').toEqual(['133%', '200%', '400%']);
  expect.soft(v.checked, 'dpr 1.5 checked').toBe('2');
  expect.soft(v.width, 'dpr 1.5 width (k 3)').toBeCloseTo(640, 1);
  v = await atDpr(1);
  expect.soft(v.labels.slice(1), 'dpr 1 labels').toEqual(['100%', '200%', '400%']);
  expect.soft(v.checked, 'dpr 1 checked').toBe('2');
  expect.soft(v.width, 'dpr 1 width (k 2)').toBeCloseTo(640, 1);
  await dd.choose('zoom', 'fit');
  v = await atDpr(2);
  const box = await wellContent(page);
  const k = Math.max(1, Math.floor(Math.min((box.w * 2) / 320, (box.h * 2) / 240)));
  expect.soft(v.labels[0], `Fit at dpr 2 for a ${box.w} × ${box.h} box`).toBe(`Fit (${Math.round((100 * k) / 2)}%)`);
});

test('UI-043 Fit follows the well when the window is resized', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  const fit = () => page.evaluate(() => {
    const well = document.getElementById('well'), cs = getComputedStyle(well), cv = document.getElementById('cvOut');
    return {
      aw: well.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
      ah: well.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
      dots: [cv.width, cv.height], width: cv.getBoundingClientRect().width,
      label: document.querySelector('#zoomSeg label').textContent.replace(/\s+/g, ' ').trim(),
      sw: well.scrollWidth, cw: well.clientWidth, reduced: document.getElementById('reduced').hidden,
    };
  });
  const kOf = (f) => Math.max(1, Math.floor(Math.min(f.aw / f.dots[0], f.ah / f.dots[1])));
  const holds = (f) => Math.abs(f.width - f.dots[0] * kOf(f)) < 0.01 && f.label === `Fit (${100 * kOf(f)}%)`;
  // 1280×800
  await expect.poll(async () => holds(await fit()), { message: 'Fit formula at 1280×800' }).toBe(true);
  // 1040×700 without reload
  await page.setViewportSize({ width: 1040, height: 700 });
  await expect.poll(async () => { const f = await fit(); return f.aw < 700 && holds(f); }, { message: 'Fit formula at 1040×700' }).toBe(true);
  let f = await fit();
  expect(Math.abs(f.aw - 614) <= 4 && Math.abs(f.ah - 480) <= 4, `box ${f.aw} × ${f.ah} is about 614 × 480`).toBe(true);
  expect(kOf(f)).toBe(1);
  expect(f.label).toBe('Fit (100%)');
  expect(f.width).toBeCloseTo(320, 1);
  // a 640 print
  await dd.choose('width', 640);
  await settled(page, dd);
  await expect.poll(async () => { const g = await fit(); return g.dots[0] === 640 && holds(g); }, { message: 'Fit formula for the 640 print' }).toBe(true);
  f = await fit();
  expect(kOf(f)).toBe(1);
  expect(f.label).toBe('Fit (100%)');
  expect(f.sw, '#well scrollWidth > clientWidth').toBeGreaterThan(f.cw);
  expect(f.reduced, '#reduced hidden (D6)').toBe(true);
});

test('UI-044 Panning a print larger than the well: wheel, scrollbar, keyboard @a11y', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('zoom', 4);
  await dd.developed();
  const sc = () => dd.well.evaluate((w) => ({ l: w.scrollLeft, t: w.scrollTop, maxL: w.scrollWidth - w.clientWidth, maxT: w.scrollHeight - w.clientHeight }));
  // A) wheel over the well centre
  const wb = await rectOf(dd.well);
  await page.mouse.move(wb.x + wb.w / 2, wb.y + wb.h / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await sc()).t, { message: 'wheel raises scrollTop' }).toBeGreaterThan(0);
  await page.mouse.wheel(300, 0);
  await expect.poll(async () => (await sc()).l, { message: 'wheel raises scrollLeft' }).toBeGreaterThan(0);

  /** Tab from the zoom group until focus is on #well or inside it (not #divider). */
  const tabToWell = async () => {
    await dd.radio('zoom', 4).focus();
    const path = [];
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      const where = await page.evaluate(() => {
        const a = document.activeElement, w = document.getElementById('well');
        return a === w ? 'well' : a && w.contains(a) && a.id !== 'divider' ? 'inside' : a?.id || a?.getAttribute?.('name') || a?.tagName;
      });
      path.push(where);
      if (where === 'well' || where === 'inside') return { ok: true, path };
    }
    return { ok: false, path };
  };
  /** ArrowDown ×5 then ArrowRight ×60: each raises the scroll until its end, and the right edge is reached. */
  const panKeys = async (label) => {
    for (let i = 0; i < 5; i++) {
      const before = await sc();
      await page.keyboard.press('ArrowDown');
      await expect.poll(async () => (await sc()).t, { timeout: 3000, message: `${label}: ArrowDown ${i + 1} raises scrollTop` }).toBeGreaterThan(before.t);
    }
    for (let i = 0; i < 60; i++) {
      const before = await sc();
      await page.keyboard.press('ArrowRight');
      if (before.l < before.maxL) await expect.poll(async () => (await sc()).l, { timeout: 3000, message: `${label}: ArrowRight ${i + 1} raises scrollLeft` }).toBeGreaterThan(before.l);
    }
    await expect.poll(async () => { const s = await sc(); return s.l - s.maxL; }, { timeout: 3000, message: `${label}: scrollLeft reaches scrollWidth − clientWidth` }).toBe(0);
  };
  // B) Compare off
  await dd.well.evaluate((w) => w.scrollTo(0, 0));
  const b = await tabToWell();
  expect(b.ok, `B: #well takes keyboard focus (Tab path: ${b.path.join(' → ')})`).toBe(true);
  await panKeys('B');
  // C) Compare on
  await dd.well.evaluate((w) => w.scrollTo(0, 0));
  await dd.cmp.check();
  const c = await tabToWell();
  expect.soft(c.ok, `C: with Compare on, #well (or an element inside it that is not #divider) takes keyboard focus (Q4). Tab path: ${c.path.join(' → ')}`).toBe(true);
  if (c.ok) {
    await panKeys('C');
    await expect.soft(dd.divider, 'C: #divider stays at 50 while the arrows pan').toHaveValue('50');
  }
  await dd.divider.focus();
  const s0 = await sc();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  await expect(dd.divider).toHaveValue('55');
  const s1 = await sc();
  expect([s1.l, s1.t], 'arrows on #divider leave the well scroll alone').toEqual([s0.l, s0.t]);
});

test('UI-045 Compare switch and divider: a click anywhere on the easel', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.cmp.click();
  await expect(dd.cmp).toHaveAttribute('role', 'switch');
  await expect(dd.cmp).toBeChecked();
  await expect(dd.divider).toHaveValue('50');
  let e = await rectOf(dd.easel);
  await page.mouse.click(e.x + 0.25 * e.w, e.y + e.h / 2);
  await expect.poll(async () => Math.abs(+(await dd.divider.inputValue()) - 25), { message: 'divider ≈ 25 after a click at 25%' }).toBeLessThanOrEqual(1);
  e = await rectOf(dd.easel);
  await page.mouse.click(e.x + 0.75 * e.w, e.b - 2);
  await expect.poll(async () => Math.abs(+(await dd.divider.inputValue()) - 75), { message: 'divider ≈ 75 after a click at 75%, 2 px above the bottom' }).toBeLessThanOrEqual(1);
  const st = splitStats(await easelShot(page), await easelOverlays(page));
  expect(st.right, 'pixels right of the split').toBeGreaterThan(1000);
  expect(st.rightOff, 'right of the split: only #0e0d0c / #f4f1ea (±2)').toBe(0);
  expect(st.leftColours, 'left of the split: the original (> 16 colours)').toBeGreaterThan(16);
});

/* ---------------- contact sheet ---------------- */

for (const d of [1, 1.25, 1.5, 2]) {
  test.describe(`UI-046 at dpr ${d}`, () => {
    test.use({ deviceScaleFactor: d });
    test(`UI-046 (dpr ${d}) Contact-sheet frames are pixel-exact (Detail and Whole frame)`, async ({ page, dd }) => {
      await dd.goto();
      await dd.sample('harbour');
      await dd.choose('view', 'sheet');
      await expect(dd.status).toHaveText(/sheet developed in/);
      await expect(dd.progress).toBeHidden();
      // Detail: k = snapK(2, d) = max(1, round(2d)). Whole frame at 320 dots (UI-049 rule, ~854 px well): at d = 1,
      // 3·320 > 854, so 2 columns at k 1; at d = 1.25, 1.5, 2, k 1 fits 3 columns (768, 640, 480 CSS plus gaps)
      // and k 2 does not (1536, 1280, 960), so k 1 everywhere.
      const result = {};
      for (const [mode, k] of [['detail', Math.max(1, Math.round(2 * d))], ['whole', 1]]) {
        if (mode === 'whole') {
          await dd.choose('sheetMode', 'whole');
          await expect.poll(() => page.locator('#csheet .cell canvas').first().evaluate((c) => c.width)).toBe(320);
        }
        const rows = [];
        for (let i = 0; i < 6; i++) {
          const cv = page.locator('#csheet .cell canvas').nth(i);
          await cv.scrollIntoViewIfNeeded();
          const dots = await pixels(cv);
          const r = await rectOf(cv), W = dots.w * k, H = dots.h * k;
          // A full-viewport screenshot at device pixels (no clip, so the capture never resamples), searched around the
          // canvas for where it landed: its origin may round to either neighbouring device pixel.
          const img = decodePng(await page.screenshot({ scale: 'device' }));
          const X0 = Math.floor(r.x * d) - 2, Y0 = Math.floor(r.y * d) - 2, at = (x, y) => (y * img.w + x) * 4;
          const same = (x, y, j) => { const p = at(x, y); return img.rgba[p] === dots.rgba[j] && img.rgba[p + 1] === dots.rgba[j + 1] && img.rgba[p + 2] === dots.rgba[j + 2]; };
          let best = { bad: Infinity, ox: 0, oy: 0 };
          for (let oy = Y0; oy <= Y0 + 4; oy++) for (let ox = X0; ox <= X0 + 4; ox++) {
            let bad = 0;
            for (let y = 0; y < H && bad < best.bad; y++) for (let x = 0; x < W; x++) if (!same(ox + x, oy + y, (Math.floor(y / k) * dots.w + Math.floor(x / k)) * 4)) bad++;
            if (bad < best.bad) best = { bad, ox, oy };
          }
          const where = new Set();
          for (let y = 0; y < H && where.size < 6; y++) for (let x = 0; x < W && where.size < 6; x++) if (!same(best.ox + x, best.oy + y, (Math.floor(y / k) * dots.w + Math.floor(x / k)) * 4)) where.add(`${x},${y}`);
          // exactly W × H: no print colour in the 1 device px ring around the matched area (the sheet behind is #050303)
          const ring = [];
          for (let x = best.ox - 1; x <= best.ox + W; x++) ring.push([x, best.oy - 1], [x, best.oy + H]);
          for (let y = best.oy; y < best.oy + H; y++) ring.push([best.ox - 1, y], [best.ox + W, y]);
          const ringInk = ring.filter(([x, y]) => isInk(img.rgba, at(x, y), 0)).length;
          rows.push({
            frame: i, device: `${(r.w * d).toFixed(3)}×${(r.h * d).toFixed(3)} (want ${W}×${H})`,
            sizeOk: Math.abs(r.w * d - W) < 0.05 && Math.abs(r.h * d - H) < 0.05, // CSS size × dpr, at LayoutUnit (1/64 px) precision
            mismatching: best.bad, ringInk, offPalette: [...colourSet(dots.rgba)].filter((c) => c !== '#0e0d0c' && c !== '#f4f1ea'),
            at: `css ${r.x},${r.y} = device ${r.x * d},${r.y * d} → drawn from ${best.ox},${best.oy}; first misses ${[...where].join(' ')}`,
          });
        }
        result[mode] = rows;
      }
      const want = (rows) => rows.map((x) => ({ ...x, sizeOk: true, mismatching: 0, ringInk: 0, offPalette: [] }));
      expect.soft(result.detail, 'Detail: (w·k)×(h·k) device px, every k×k block = its dot, 1-bit colours').toEqual(want(result.detail));
      expect.soft(result.whole, 'Whole frame: the same').toEqual(want(result.whole));
    });
  });
}

test('UI-047 Contact sheet arrows choose without re-developing', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('view', 'sheet');
  await expect(dd.status).toHaveText(/sheet developed in/);
  await expect(dd.progress).toBeHidden();
  await clearWorkerLog(page);
  await page.locator('#csheet .cell[aria-checked="true"]').focus();
  for (const [key, method] of [['ArrowRight', 'atkinson'], ['ArrowUp', 'bayer8'], ['ArrowDown', 'atkinson'], ['ArrowLeft', 'fs']]) {
    await page.keyboard.press(key);
    await expect(dd.radio('method', method), `${key} → ${method}`).toBeChecked();
  }
  await dd.choose('view', 'preview');
  await expect(dd.easel).toBeVisible();
  await expect(dd.radio('method', 'fs')).toBeChecked();
  await expect(dd.cvOut).toHaveAttribute('aria-label', /Floyd–Steinberg/);
  const posted = (await workerLog(page)).filter((e) => e.dir === 'out').map((e) => e.type);
  expect(posted.filter((t) => t === 'render' || t === 'sheet'), 'no render or sheet posted').toEqual([]);
  await page.keyboard.press('Control+Z');
  await expect(dd.radio('method', 'atkinson')).toBeChecked();
});

test('UI-048 Click only chooses; double-click opens in Preview (D15)', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('view', 'sheet');
  await expect(dd.status).toHaveText(/sheet developed in/);
  const cell = (m) => page.locator(`#csheet .cell[data-method="${m}"]`);
  await cell('bayer4').click();
  await sleep(1000); // the plan waits 1 s: a single click must not open the frame later either
  await expect(dd.radio('view', 'sheet')).toBeChecked();
  await expect(dd.csheet).toBeVisible();
  await expect(cell('bayer4')).toHaveAttribute('aria-checked', 'true');
  await expect(dd.radio('method', 'bayer4')).toBeChecked();
  await cell('blue').dblclick();
  await expect(dd.radio('view', 'preview')).toBeChecked();
  await expect(dd.easel).toBeVisible();
  await expect(dd.radio('method', 'blue')).toBeChecked();
  await expect(dd.cvOut).toHaveAttribute('aria-label', /Blue noise/);
});

const sheetLayout = (page) => page.evaluate(() => {
  const cells = [...document.querySelectorAll('#csheet .cell')], cvs = cells.map((c) => c.querySelector('canvas')), well = document.getElementById('well');
  const r2 = (v) => Math.round(v * 100) / 100;
  return {
    cols: new Set(cells.map((c) => Math.round(c.getBoundingClientRect().left))).size,
    css: [...new Set(cvs.map((c) => { const b = c.getBoundingClientRect(); return `${r2(b.width)}×${r2(b.height)}`; }))],
    intrinsic: [...new Set(cvs.map((c) => `${c.width}×${c.height}`))],
    reduced: document.getElementById('reduced').hidden ? null : document.getElementById('reduced').textContent.trim(),
    sw: well.scrollWidth, cw: well.clientWidth,
  };
});

test('UI-049 (A) Whole frame at dpr 1: columns rule, scrolling and the note (D6)', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('view', 'sheet');
  await settled(page, dd);
  await dd.choose('sheetMode', 'whole');
  for (const [width, cols, css] of [[128, 3, '256×192'], [320, 2, '320×240'], [640, 1, '640×480'], [1024, 1, '1024×768']]) {
    await dd.setWidth(width);
    const frame = `${width}×${width * 0.75}`;
    await expect.poll(async () => (await sheetLayout(page)).intrinsic.join(), { message: `frames redeveloped at ${width}` }).toBe(frame);
    await settled(page, dd);
    await expect.poll(async () => { const l = await sheetLayout(page); return `${l.cols} × ${l.css.join()}`; }, { message: `${width}: columns × CSS size` }).toBe(`${cols} × ${css}`);
    const l = await sheetLayout(page);
    expect.soft(l.intrinsic, `${width}: canvas intrinsic size = the whole frame`).toEqual([frame]);
    expect.soft(l.reduced, `${width}: #reduced hidden at dpr 1 (D6)`).toBeNull();
    if (width === 1024) expect.soft(l.sw, '1024: #well scrolls (scrollWidth > clientWidth)').toBeGreaterThan(l.cw);
  }
});

test.describe('UI-049 at dpr 2', () => {
  test.use({ deviceScaleFactor: 2 });
  test('UI-049 (B) Whole frame at dpr 2: 1024 dots and the Reduced view note (D6)', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    await dd.choose('view', 'sheet');
    await settled(page, dd);
    await dd.choose('sheetMode', 'whole');
    await dd.setWidth(1024);
    await expect.poll(async () => (await sheetLayout(page)).intrinsic.join()).toBe('1024×768');
    await settled(page, dd);
    await expect.poll(async () => { const l = await sheetLayout(page); return `${l.cols} × ${l.css.join()}`; }).toBe('1 × 512×384');
    expect((await sheetLayout(page)).reduced).toBe('Reduced view. Zoom to 100% to judge the pattern.');
  });
});

test('UI-050 Contact sheet status line (board D3)', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.contrast.focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
  await settled(page, dd);
  await dd.choose('view', 'sheet');
  await settled(page, dd);
  await expect(dd.status).toHaveText(/sheet developed in/);
  expect(await textOf(dd.status)).toMatch(/^sheet developed in \d+\.\d\d s · 1-bit · contrast \+12 · arrow keys choose a frame · Enter opens it in Preview$/);
});

/* ---------------- progress and live preview ---------------- */

test('UI-051 (A) Developing progress: no bar for a job under 150 ms', async ({ page, dd }) => {
  const runs = [];
  for (let run = 0; run < 3; run++) { // a run of 150 ms or more is inconclusive and repeated, at most 3 times
    await dd.goto();
    await dd.sample('harbour');
    await page.evaluate(() => {
      window.__barShown = false;
      const bar = document.getElementById('progress');
      new MutationObserver(() => { if (!bar.hidden) window.__barShown = true; }).observe(bar, { attributes: true });
    });
    await dd.choose('width', 128);
    await settled(page, dd);
    const n = +(await textOf(dd.status)).match(/developed in (\d+) ms/)[1];
    runs.push({ n, shown: await page.evaluate(() => window.__barShown) });
    if (n < 150) { expect(runs.at(-1).shown, `#progress shown for a ${n} ms job`).toBe(false); return; }
  }
  throw new Error(`inconclusive: every run took 150 ms or more ${JSON.stringify(runs)}`);
});

const startSampler = (page) => page.evaluate(() => {
  const S = (window.__S = []), $ = (id) => document.getElementById(id);
  window.__SI = setInterval(() => {
    const bar = $('progress'), b = $('exportBtn');
    S.push({ shown: !bar.hidden, role: bar.getAttribute('role'), now: bar.getAttribute('aria-valuenow'), text: b.textContent.replace(/\s+/g, ' ').trim(), aria: b.getAttribute('aria-disabled'), disabled: b.disabled, active: document.activeElement?.id ?? '', dlg: $('exportDlg').open, status: $('status').textContent.replace(/\s+/g, ' ').trim() });
  }, 16);
});
const stopSampler = (page) => page.evaluate(() => { clearInterval(window.__SI); return window.__S; });

test('UI-051 (B, C) Developing progress and busy Export (D14, D17) @big', async ({ page, dd }) => {
  test.setTimeout(480_000);
  await dd.goto();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  // B
  await dd.openFile(F('big-8064x6048.jpg'));
  await dd.developed(240_000);
  await dd.choose('palette', 'retro16');
  await settled(page, dd, 240_000);
  await dd.setWidth(2048);
  await settled(page, dd, 240_000);
  await dd.choose('width', 640);
  await settled(page, dd, 240_000);
  await dd.exportBtn.focus();
  await startSampler(page);
  await page.keyboard.press('Control+Z');
  await expect(dd.exportBtn).toHaveText(/Developing…/, { timeout: 60_000 });
  await page.keyboard.press('Enter');
  await settled(page, dd, 240_000);
  const B = await stopSampler(page);
  const busy = B.filter((x) => x.shown);
  expect(busy.length, 'B: #progress visible at least once').toBeGreaterThan(0);
  expect.soft(busy.filter((x) => x.role !== 'progressbar'), 'B: role=progressbar').toEqual([]);
  const nows = busy.map((x) => (x.now === null ? NaN : +x.now));
  expect.soft(nows.every((v, i) => v >= 0 && v <= 100 && (i === 0 || v >= nows[i - 1])), `B: aria-valuenow non-decreasing 0..100 (${nows.join(',')})`).toBe(true);
  expect.soft(busy.filter((x) => !/^Developing… \d{1,3}%$/.test(x.text)).map((x) => x.text), 'B: Export reads "Developing… N%"').toEqual([]);
  expect.soft(busy.filter((x) => x.aria !== 'true' || x.disabled || x.active !== 'exportBtn'), 'B: aria-disabled true, not disabled, still focused (D17)').toEqual([]);
  expect.soft(B.filter((x) => x.dlg).length, 'B: Enter opens nothing (D17)').toBe(0);
  await expect(dd.exportDlg).toBeHidden();
  await expect(dd.exportBtn).toHaveText('Export PNG');
  await expect(dd.exportBtn).toHaveAttribute('aria-disabled', 'false');
  // C
  await dd.choose('width', 640);
  await settled(page, dd, 240_000);
  await startSampler(page);
  await dd.choose('view', 'sheet');
  await settled(page, dd, 240_000);
  const C = await stopSampler(page);
  const counts = C.map((x) => x.status.match(/(\d+) of 6 developed/)).filter(Boolean).map((m) => +m[1]);
  expect(counts.length, 'C: "N of 6 developed" shown').toBeGreaterThan(0);
  expect.soft(counts.every((v, i) => v <= 6 && (i === 0 || v >= counts[i - 1])), `C: N non-decreasing ≤ 6 (${[...new Set(counts)].join(',')})`).toBe(true);
  expect.soft(C.filter((x) => /of 6 developed/.test(x.status) && !/^Developing… \d{1,3}%$/.test(x.text)).map((x) => x.text), 'C: Export reads "Developing… P%" (D14)').toEqual([]);
});

/** UI-052 / UI-053: a 2 s drag of the #contrast thumb (40 moves of +5 px every 50 ms), render posts timed by the spy. */
async function dragContrast(page, dd) {
  await dd.contrast.scrollIntoViewIfNeeded();
  const b = await rectOf(dd.contrast);
  const x0 = b.x + b.w / 2, y = b.y + b.h / 2; // the thumb at 0, the middle of −100..100
  await clearWorkerLog(page);
  await page.mouse.move(x0, y);
  const down = await page.evaluate(() => performance.now());
  await page.mouse.down();
  let mid = null;
  for (let i = 1; i <= 40; i++) {
    await sleep(50); // real time: the case is about renders per second of dragging
    await page.mouse.move(x0 + 5 * i, y);
    if (i === 10) mid = await textOf(page.locator('#contrast-out'));
  }
  const up = await page.evaluate(() => performance.now());
  await page.mouse.up();
  await settled(page, dd);
  const renders = (await workerLog(page)).filter((e) => e.dir === 'out' && e.type === 'render').map((e) => e.t);
  return { down, up, mid, during: renders.filter((t) => t >= down && t <= up), after: renders.filter((t) => t > up), value: +(await dd.contrast.inputValue()) };
}
const signed = (v) => (v > 0 ? `+${v}` : v < 0 ? new RegExp(`^[−-]${-v}$`) : '0');

test('UI-052 Live preview throttled while dragging @perf', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  const r = await dragContrast(page, dd);
  const rel = r.during.map((t) => Math.round(t - r.down));
  test.info().annotations.push({ type: 'renders', description: `during (ms from down): ${rel.join(', ')}; after up: ${r.after.length}; drag ${Math.round(r.up - r.down)} ms; final value ${r.value}` });
  expect.soft(r.during.length, `render posts during the drag (${rel.join(', ')})`).toBeGreaterThanOrEqual(5);
  expect.soft(r.during.length).toBeLessThanOrEqual(22);
  expect.soft(rel.some((t) => t >= 500 && t <= 1000), 'a render between 0.5 s and 1.0 s into the drag').toBe(true);
  const gaps = rel.slice(1).map((t, i) => t - rel[i]);
  expect.soft(gaps.filter((g) => g < 90), 'no two drag-time posts closer than 90 ms').toEqual([]);
  expect.soft(r.after.length, 'at most 1 more after mouse up').toBeLessThanOrEqual(1);
  const out = await textOf(page.locator('#contrast-out')), want = signed(r.value);
  if (typeof want === 'string') expect(out).toBe(want); else expect(out).toMatch(want);
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('UI-053 Reduced motion: render on change only @perf', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    const r = await dragContrast(page, dd);
    expect.soft(r.during.length, 'no render posts during the drag').toBe(0);
    expect.soft(r.after.length, 'exactly one after mouse up').toBe(1);
    expect.soft(r.mid, '#contrast-out updates during the drag').not.toBe('0');
  });
});

/* ---------------- export ---------------- */

test('UI-054 Export popover: focus and the PNG type line', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.exportBtn.click();
  await expect(dd.exportDlg).toBeVisible();
  await expect(dd.expInfo).toContainText('KB');
  expect(await dd.exportDlg.evaluate((d) => ({ open: d.open, modal: d.matches(':modal') }))).toEqual({ open: true, modal: false });
  await expect(dd.exportBtn).toHaveAttribute('aria-expanded', 'true');
  expect(await dd.exportDlg.evaluate((d) => d.contains(document.activeElement)), 'focus inside #exportDlg').toBe(true);
  await expect(dd.radio('scale', 4)).toBeChecked();
  await expect.soft(dd.radio('scale', 4), 'focus on the checked ×4 scale (proposed)').toBeFocused();
  expect.soft(await textOf(dd.expInfo)).toBe('2 colours · 1-bit indexed PNG · 8 KB');
  await page.keyboard.press('Escape');
  await expect(dd.exportDlg).toBeHidden();
  for (const [palette, n, depth] of [['silver4', 4, 2], ['retro16', 16, 4]]) {
    await dd.choose('palette', palette);
    await settled(page, dd);
    await dd.openExport();
    expect.soft(await textOf(dd.expInfo), palette).toMatch(new RegExp(`^${n} colours · ${depth}-bit indexed PNG · `));
    await page.keyboard.press('Escape');
    await expect(dd.exportDlg).toBeHidden();
  }
  await dd.choose('palette', 'photo');
  await settled(page, dd);
  await dd.kPlus.focus();
  for (let i = 0; i < 26; i++) await page.keyboard.press('Enter');
  await expect(dd.kOut).toHaveText('32');
  await settled(page, dd);
  const n = colourSet((await pixels(dd.cvOut)).rgba).size;
  await dd.openExport();
  expect.soft(await textOf(dd.expInfo), `From this photo, the print has ${n} colours`).toMatch(new RegExp(`^${n} colours · ${bitDepthFor(n)}-bit indexed PNG · `));
});

const scaleState = (page) => page.evaluate(() => {
  const out = [...document.querySelectorAll('#scaleOut span')].map((s) => s.textContent.trim());
  return [1, 2, 4, 8].map((k, i) => { const r = document.querySelector(`input[name=scale][value="${k}"]`); return { k, disabled: r.disabled, checked: r.checked, out: out[i] }; });
});

test('UI-055 (A) Scales over 16.7 MP disabled with reason', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('width', 640);
  await settled(page, dd);
  await dd.openExport();
  let s = await scaleState(page);
  expect.soft(s[3].disabled, '640: ×8 disabled').toBe(true);
  await expect.soft(dd.exportDlg.getByText(/too big for this device/i).first(), '640: a visible reason').toBeVisible();
  expect.soft(s.slice(0, 3).map((x) => [x.k, x.disabled, x.out]), '640: ×1–×4 enabled with their sizes').toEqual([[1, false, '640×480'], [2, false, '1280×960'], [4, false, '2560×1920']]);
  await page.keyboard.press('Escape');
  await dd.setWidth(591);
  await settled(page, dd);
  await dd.openExport();
  s = await scaleState(page);
  expect.soft([s[3].disabled, s[3].out], '591: ×8 enabled, 4728×3544').toEqual([false, '4728×3544']);
  await page.keyboard.press('Escape');
  await dd.setWidth(592);
  await settled(page, dd);
  await dd.openExport();
  s = await scaleState(page);
  expect.soft(s[3].disabled, '592: ×8 disabled (16,822,272 px)').toBe(true);
});

test('UI-055 (B) Scales over 16.7 MP disabled: a 2048-dot print @big', async ({ page, dd }) => {
  test.setTimeout(240_000);
  await dd.goto();
  await dd.openFile(F('big-8064x6048.jpg'));
  await dd.developed(120_000);
  await dd.setWidth(2048);
  await settled(page, dd, 120_000);
  await dd.openExport();
  const s = await scaleState(page);
  expect.soft([s[2].disabled, s[3].disabled], '2048: ×4 and ×8 disabled').toEqual([true, true]);
  expect.soft(s.filter((x) => x.checked).map((x) => x.disabled), 'the checked scale is an enabled one').toEqual([false]);
  expect.soft(s[1].out, '×2 shows 4096×3072').toBe('4096×3072');
});

test('UI-056 Size shown is the file; never a stale PNG', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.openExport();
  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  const x2 = await rectOf(labelOf(page, 'scale', 2)), sv = await rectOf(dd.saveBtn);
  await page.mouse.click(x2.x + x2.w / 2, x2.y + x2.h / 2);
  for (const t0 = Date.now(); !downloads.length && Date.now() - t0 < 3000;) { // the plan retries every 50 ms, up to 3 s
    await page.mouse.click(sv.x + sv.w / 2, sv.y + sv.h / 2);
    if (!downloads.length) await sleep(50);
  }
  await expect.poll(() => downloads.length, { message: 'a download fired within 3 s' }).toBeGreaterThan(0);
  await expect(dd.radio('scale', 2)).toBeChecked();
  for (const d of downloads) {
    const png = await pngOf(d);
    expect({ w: png.w, h: png.h, depth: png.depth, ctype: png.ctype, plte: png.plte?.toString('hex') }, 'the ×2 file').toEqual({ w: 640, h: 480, depth: 1, ctype: 3, plte: '0e0d0cf4f1ea' });
  }
  const size = readFileSync(await downloads[0].path()).length, kb = Math.round(size / 1024);
  await expect(lastToast(page)).toHaveText(`Saved ${downloads[0].suggestedFilename()} · 640 × 480 · ${kb} KB`, { useInnerText: false });
  expect(await textOf(dd.expInfo)).toBe(`2 colours · 1-bit indexed PNG · ${kb} KB`);
  await dd.choose('scale', 4);
  const png4 = await pngOf(await dd.save());
  expect([png4.w, png4.h]).toEqual([1280, 960]);
  expect(png4.size).toBeLessThanOrEqual(10_240);
  expect(png4.tail.toString('hex')).toBe('ae426082');
});

test('UI-057 Save PNG feedback (D4)', async ({ page, dd }) => {
  await page.clock.install();
  await dd.goto();
  await dd.sample('harbour');
  await dd.openExport();
  const fname = await dd.fname.inputValue();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  const [dl] = await Promise.all([page.waitForEvent('download'), dd.saveBtn.click()]);
  expect(dl.suggestedFilename()).toBe(`${fname}.png`);
  const toast = lastToast(page);
  await expect(toast).toHaveAttribute('role', 'status');
  expect(await textOf(toast)).toBe(`Saved ${fname}.png · 1280 × 960 · 8 KB`);
  await page.clock.runFor(200);
  await expect(dd.saveBtn, '0.2 s').toHaveText('Saved');
  await expect(dd.saveBtn.locator('use[href="#i-check"]'), '0.2 s: a check icon').toHaveCount(1);
  await page.clock.runFor(2300);
  await expect(dd.saveBtn, '2.5 s').toHaveText('Save PNG');
  await page.clock.runFor(2499);
  await expect(toast, 'present at 4.999 s').toBeAttached();
  await page.clock.runFor(1501);
  await expect(page.locator('#toasts .toast'), 'removed by 6.5 s (D4)').toHaveCount(0);
  // a toast that has focus stays
  await Promise.all([page.waitForEvent('download'), dd.saveBtn.click()]);
  const second = lastToast(page);
  await expect(second).toBeAttached();
  await page.clock.runFor(4000);
  await second.locator('button').focus();
  await page.clock.runFor(3000);
  await expect(second, 'the focused toast is present at 7 s').toBeAttached();
  await dd.exportBtn.focus();
  await page.clock.runFor(1500);
  await expect(page.locator('#toasts .toast'), 'removed within 1.5 s after focus leaves').toHaveCount(0);
});

/** Q7, derived from the rule: replace \ / : * ? " < > |, control and bidi characters with "-", collapse runs, trim
 *  spaces and dots, strip a typed ".png", keep at most 120 characters (code points), fall back to "print". */
const Q7_NAMES = [
  ['a/b\\c:d*e?f"g<h>i|j', 'a-b-c-d-e-f-g-h-i-j.png'],
  ['print.png', 'print.png'],
  ['', 'print.png'],
  ['  ..x.. ', 'x.png'],
  ['Photo.PnG', 'Photo.png'],
  ['a//b--c', 'a-b-c.png'],
  ['a\u0007b\u007Fc\u202Ed\u2066e', 'a-b-c-d-e.png'],
  ['x'.repeat(130), `${'x'.repeat(120)}.png`],
  [`${'x'.repeat(119)}\u{1F600}\u{1F600}`, `${'x'.repeat(119)}\u{1F600}.png`],
  // a typed ".png" still goes when spaces or dots follow it, and the stem is trimmed after it goes (Q7)
  ['photo.png ', 'photo.png'],
  ['photo.png.', 'photo.png'],
  ['photo .png', 'photo.png'],
  ['.png', 'print.png'], // Q7: the typed .png is stripped, then the fallback
  ['photo\u0009', 'photo-.png'], // Q7, NFR-035: a control character becomes "-" before the trim
];

test('UI-058 (A) File name: default, Enter saves, the sanitising rule (Q7)', async ({ page, dd }) => {
  await dd.goto();
  await dd.openFile(F('narrow-300x200.png'));
  await dd.developed();
  await dd.openExport();
  expect.soft(await dd.fname.inputValue(), 'default name (Q7)').toBe('narrow-300x200-dithered');
  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  for (const [i, [typed, want]] of Q7_NAMES.entries()) {
    // End first: Chrome blocks the 11th of a run of downloads that no mouse, touch or raw key event separates, and the
    // Enter that CDP sends is not a raw key event (measured: the 11th Enter in a row downloads nothing; End has no text,
    // so it is sent as one). A click would do too, but the stacked toasts cover the field after a few saves.
    await dd.fname.press('End');
    await dd.fname.fill(typed);
    if ((await dd.fname.inputValue()) !== typed) await dd.fname.evaluate((el, v) => { el.value = v; }, typed);
    expect(await dd.fname.inputValue(), `case ${i + 1}: the field holds the typed value`).toBe(typed);
    // older toasts are marked, so the new one is found even if some leave meanwhile (a success toast leaves after 5 s)
    await page.locator('#toasts .toast').evaluateAll((ts) => ts.forEach((t) => { t.dataset.seen = ''; }));
    const [dl] = await Promise.all([page.waitForEvent('download'), dd.fname.press('Enter')]);
    const fresh = page.locator('#toasts .toast:not([data-seen])');
    await expect(fresh).toHaveCount(1);
    const shown = (await fresh.locator('p').textContent()).replace(/^Saved /, '').split(' · ').slice(0, -2).join(' · ');
    expect.soft(dl.suggestedFilename(), `case ${i + 1} ${JSON.stringify(typed)}`).toBe(want);
    expect.soft(shown, `case ${i + 1}: the toast names the downloaded file`).toBe(dl.suggestedFilename());
  }
  expect(downloads.length, 'each Enter downloads exactly one file').toBe(Q7_NAMES.length);
});

test('UI-058 (B) File name: a sample uses its id (Q7)', async ({ dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.openExport();
  expect(await dd.fname.inputValue()).toBe('harbour-dithered');
});

test('UI-058 (C) File name: a pasted image uses "pasted" (Q7)', async ({ dd }) => {
  await dd.goto();
  await dd.pasteFile(payload('narrow-300x200.png', 'image.png', 'image/png'));
  await dd.developed();
  await dd.openExport();
  expect(await dd.fname.inputValue()).toBe('pasted-dithered');
});

test.describe('clipboard', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });
  test('UI-059 (A) Copy image', async ({ page, dd }) => {
    // the blob the page hands to clipboard.write (Chrome re-encodes clipboard images, so the read-back bytes differ)
    await page.addInitScript(() => {
      const write = Clipboard.prototype.write;
      Clipboard.prototype.write = async function (items) {
        window.__written = await Promise.all(items.map((it) => it.getType('image/png')));
        return write.call(this, items);
      };
    });
    await page.clock.install();
    await dd.goto();
    await dd.sample('harbour');
    await dd.openExport();
    await expect(dd.radio('scale', 4)).toBeChecked();
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
    await dd.copyBtn.click();
    await expect(dd.copyBtn).toHaveText('Copied');
    await page.clock.runFor(200);
    await expect(dd.copyBtn, '0.2 s').toHaveText('Copied');
    await expect(dd.copyBtn.locator('use[href="#i-check"]'), '0.2 s: a check icon').toHaveCount(1);
    await page.clock.runFor(2300);
    await expect(dd.copyBtn, '2.5 s').toHaveText('Copy image');
    await page.clock.resume();
    const clip = await page.evaluate(async () => {
      const b64 = (d) => { let s = ''; for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode.apply(null, d.subarray(i, i + 0x8000)); return btoa(s); };
      const items = await navigator.clipboard.read();
      const blob = await items[0].getType('image/png'), bmp = await createImageBitmap(blob);
      const c = new OffscreenCanvas(bmp.width, bmp.height), cx = c.getContext('2d');
      cx.drawImage(bmp, 0, 0);
      const d = cx.getImageData(0, 0, bmp.width, bmp.height).data;
      return { n: items.length, types: items[0].types, w: bmp.width, h: bmp.height, size: blob.size, b64: b64(d), written: b64(new Uint8Array(await window.__written[0].arrayBuffer())) };
    });
    const file = readFileSync(await (await dd.save()).path()), saved = decodePng(file);
    const px = Buffer.from(clip.b64, 'base64'), written = Buffer.from(clip.written, 'base64');
    let differ = 0;
    for (let i = 0; i < saved.rgba.length; i += 4) if (px[i] !== saved.rgba[i] || px[i + 1] !== saved.rgba[i + 1] || px[i + 2] !== saved.rgba[i + 2]) differ++;
    test.info().annotations.push({ type: 'clipboard', description: `written ${written.length} bytes; read back ${clip.size} bytes; Save ${file.length} bytes; pixels differing from the Save file: ${differ}` });
    expect.soft({ n: clip.n, types: clip.types, w: clip.w, h: clip.h }).toEqual({ n: 1, types: ['image/png'], w: 1280, h: 960 });
    expect.soft(written.equals(file), `the blob handed to clipboard.write is byte-identical to the ×4 Save download (${written.length} vs ${file.length} bytes)`).toBe(true);
    expect.soft(differ, 'read-back pixels that differ from the Save download').toBe(0);
  });
});

test('UI-059 (B) Copy image hidden without ClipboardItem', async ({ page, dd }) => {
  await page.addInitScript(() => { delete window.ClipboardItem; });
  await dd.goto();
  await dd.sample('harbour');
  await dd.openExport();
  await expect(dd.copyBtn).toBeHidden();
  await expect(dd.saveBtn).toBeVisible();
});

test('UI-060 Popover closes: Escape, ×, Tab out, light dismiss @a11y', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  // A) Escape
  await dd.openExport();
  await page.keyboard.press('Escape');
  await expect(dd.exportDlg).toBeHidden();
  await expect(dd.exportBtn).toBeFocused();
  await expect(dd.exportBtn).toHaveAttribute('aria-expanded', 'false');
  // B) ×
  await dd.openExport();
  await page.locator('#expClose').click();
  await expect(dd.exportDlg).toBeHidden();
  await expect(dd.exportBtn).toBeFocused();
  await expect(dd.exportBtn).toHaveAttribute('aria-expanded', 'false');
  // C) Tab out of the last control
  await dd.openExport();
  await dd.copyBtn.focus();
  await page.keyboard.press('Tab');
  await expect(dd.exportDlg).toBeHidden();
  await expect(dd.helpBtn).toBeFocused();
  // D) light dismiss on the panel
  await dd.openExport();
  await page.mouse.click(150, 500);
  await expect(dd.exportDlg).toBeHidden();
  await expect(dd.exportBtn).toHaveAttribute('aria-expanded', 'false');
});

test('UI-061 Any change to the print closes the export (D9)', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('method', 'atkinson');
  await settled(page, dd);
  await page.evaluate(() => document.getElementById('exportDlg').addEventListener('close', () => { window.__closedAt = performance.now(); }));
  const closesWithin500 = async (label, change) => {
    await page.evaluate(() => { window.__closedAt = null; });
    const t0 = await page.evaluate(() => performance.now());
    await change();
    await expect.poll(() => page.evaluate(() => window.__closedAt), { timeout: 5000, message: `${label}: the dialog closes` }).not.toBeNull();
    expect.soft((await page.evaluate(() => window.__closedAt)) - t0, `${label}: closed within 500 ms of the change`).toBeLessThanOrEqual(500);
  };
  // A) Control+Z
  await dd.openExport();
  await expect(dd.radio('scale', 4)).toBeFocused();
  await closesWithin500('A', () => page.keyboard.press('Control+Z'));
  await expect(dd.radio('method', 'fs')).toBeChecked();
  await settled(page, dd);
  await dd.openExport();
  const a = await pngOf(await dd.save());
  const fs = await pixels(dd.cvOut);
  let bad = 0;
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
    const i = (y * a.w + x) * 4, j = ((y >> 2) * fs.w + (x >> 2)) * 4;
    if (a.rgba[i] !== fs.rgba[j] || a.rgba[i + 1] !== fs.rgba[j + 1] || a.rgba[i + 2] !== fs.rgba[j + 2]) bad++;
  }
  expect.soft([a.w, a.h, bad], 'A: 1280×960 whose 4×4 blocks equal the FS preview').toEqual([1280, 960, 0]);
  await page.keyboard.press('Escape'); // Save leaves the popover open; close it before the next round
  await expect(dd.exportDlg).toBeHidden();
  // B) a paste
  await dd.openExport();
  await closesWithin500('B', () => dd.pasteFile(payload('narrow-300x200.png')));
  await expect.poll(() => dd.cvOut.evaluate((c) => `${c.width}×${c.height}`)).toBe('256×171');
  await settled(page, dd);
  await dd.openExport();
  const b = await pngOf(await dd.save());
  expect.soft([b.w, b.h], 'B: 1024×684').toEqual([1024, 684]);
  await page.keyboard.press('Escape');
  await expect(dd.exportDlg).toBeHidden();
  // C) a drop
  await dd.openExport();
  await closesWithin500('C', () => dd.dropFile(payload('tall-768x1024.png')));
  await expect.poll(() => dd.cvOut.evaluate((c) => `${c.width}×${c.height}`)).toBe('256×341');
  await settled(page, dd);
  await dd.openExport();
  const c = await pngOf(await dd.save());
  expect.soft([c.w, c.h], 'C: 1024×1364').toEqual([1024, 1364]);
});

test('UI-062 Help dialog', async ({ page, dd }) => {
  await dd.goto();
  await dd.helpBtn.click();
  await expect(dd.helpDlg).toBeVisible();
  expect(await dd.helpDlg.evaluate((d) => d.matches(':modal'))).toBe(true);
  await expect(dd.helpDlg.getByRole('heading', { level: 2 })).toHaveText('How it works');
  const rows = await dd.helpDlg.evaluate((d) => [...d.querySelectorAll('dt')].map((dt) => ({ key: dt.textContent.replace(/\s+/g, ' ').trim(), what: dt.nextElementSibling?.textContent.trim() ?? '' })));
  const all = rows.map((r) => `${r.key} — ${r.what}`).join(' | ');
  for (const k of ['Ctrl+O', 'Ctrl+V', 'Ctrl+Z', 'Ctrl+Shift+Z', 'Ctrl+Y']) expect.soft(all, k).toContain(k);
  const divider = rows.find((r) => /divider/i.test(r.what) && !/drag/i.test(r.key))?.key ?? '';
  for (const k of ['Arrows', 'Page Up', 'Page Down', 'Home', 'End']) expect.soft(divider, `divider keys list ${k}`).toMatch(new RegExp(`\\b${k}\\b`, 'i'));
  const sheet = rows.find((r) => /contact sheet/i.test(r.what))?.key ?? '';
  for (const k of ['Arrows', 'Enter']) expect.soft(sheet, `contact sheet keys list ${k}`).toMatch(new RegExp(`\\b${k}\\b`, 'i'));
  for (const k of [/double-click a slider/i, /pinch/i, /double-tap/i, /\bdrag\b/i, /press and hold/i]) expect.soft(all, String(k)).toMatch(k);
  await page.keyboard.press('Escape');
  await expect(dd.helpDlg).toBeHidden();
  await expect(dd.helpBtn).toBeFocused();
  await dd.helpBtn.click();
  await expect(dd.helpDlg).toBeVisible();
  const box = await rectOf(dd.helpDlg), at = [1270, 790];
  expect(at[0] >= box.x && at[0] <= box.r && at[1] >= box.y && at[1] <= box.b, `(1270, 790) is on the backdrop, outside #helpDlg's box (${box.x},${box.y} ${box.w}×${box.h})`).toBe(false);
  await page.mouse.click(...at);
  await expect(dd.helpDlg).toBeHidden();
});

/* ---------------- phone ---------------- */

test('UI-063 Phone dock opens a non-modal sheet @phone @a11y', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dockBtn(page, 'method').tap();
  await sheetUp(page, dd);
  const vp = page.viewportSize(), p = await rectOf(dd.panel);
  expect([Math.round(p.x), Math.round(p.w), Math.round(p.b)], '#panel is a bottom sheet across the screen').toEqual([0, vp.width, vp.height]);
  await expect(page.locator('#tab-method')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-method')).toBeFocused();
  expect(await dd.dock.evaluate((d) => d.inert), '#dock inert').toBe(true);
  expect(await page.evaluate(() => document.querySelectorAll(':modal').length), 'no :modal element').toBe(0);
  for (const b of [dd.cmpPh, dd.fitPh, dd.exportPh]) await expect(b).toBeHidden();
  await expect(dd.easel).toBeVisible();
  await expect.poll(async () => (await rectOf(dd.easel)).b - (await rectOf(dd.panel)).y, { message: '#easel bottom ≤ #panel top + 1' }).toBeLessThanOrEqual(1);
  await page.locator('#tab-palette').tap();
  await expect(page.locator('#sec-palette')).toBeVisible();
  await expect(page.locator('#sec-method')).toBeHidden();
});

test('UI-064 Done, Escape and the sheet\'s Undo @phone @a11y', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dockBtn(page, 'method').tap();
  await sheetUp(page, dd);
  await labelOf(page, 'method', 'atkinson').tap();
  await expect(dd.radio('method', 'atkinson')).toBeChecked();
  await expect(dd.undoPh).toBeEnabled();
  await dd.undoPh.tap();
  await expect(dd.radio('method', 'fs')).toBeChecked();
  await expect(dd.undoPh).toBeDisabled();
  expect(await page.evaluate(() => !!document.activeElement && document.activeElement !== document.body), 'focus not on body').toBe(true);
  await dd.sheetDone.tap();
  await sheetDown(page, dd);
  await expect(dockBtn(page, 'method')).toBeFocused();
  expect(await dd.dock.evaluate((d) => d.inert), '#dock not inert').toBe(false);
  await dockBtn(page, 'palette').tap();
  await sheetUp(page, dd);
  await page.keyboard.press('Escape');
  await sheetDown(page, dd);
  await expect(dockBtn(page, 'palette')).toBeFocused();
});

test('UI-065 Method sheet: choosing a method (D7, board M2) @phone', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dockBtn(page, 'method').tap();
  await sheetUp(page, dd);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('#methodTiles canvas')].map((c) => c.getContext('2d').getImageData(0, 0, 1, 1).data[3]).join()), { message: 'the six crops are drawn' }).toBe('255,255,255,255,255,255');
  await clearWorkerLog(page);
  const mdesc = page.locator('#mdesc');
  await labelOf(page, 'method', 'threshold').tap();
  await expect(dd.radio('method', 'threshold')).toBeChecked();
  await expect.poll(() => textOf(mdesc)).toMatch(/^Threshold: flat, no grain · \d+ ms$/);
  await expect(page.locator('#strengthRow')).toBeHidden();
  await labelOf(page, 'method', 'atkinson').tap();
  await expect(dd.radio('method', 'atkinson')).toBeChecked();
  await expect.poll(() => textOf(mdesc)).toMatch(/^Atkinson: crisp, high contrast · \d+ ms$/);
  await expect(page.locator('#strengthRow')).toBeVisible();
  const posted = (await workerLog(page)).filter((e) => e.dir === 'out').map((e) => e.type);
  expect(posted.filter((t) => t === 'render' || t === 'sheet'), 'no render or sheet for these taps').toEqual([]);
  await expect(dd.viewSet).toBeHidden();
  expect(await page.evaluate(() => [...document.querySelectorAll('#csheet .cell')].filter((c) => c.getClientRects().length).length), 'no #csheet cell rendered (D7)').toBe(0);
});

test('UI-066 Phone custom-palette page and Exposure sheet @phone', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dockBtn(page, 'palette').tap();
  await sheetUp(page, dd);
  const editCustom = page.locator('#editCustom'), back = page.locator('#edBack');
  await labelOf(page, 'palette', 'custom').tap();
  await expect(dd.radio('palette', 'custom')).toBeChecked();
  await expect.soft(editCustom, 'Custom: "Edit custom colours" visible').toBeVisible({ timeout: 3000 });
  await expect.soft(dd.palEditor, 'Custom: #palEditor hidden until asked for').toBeHidden({ timeout: 3000 });
  if (await editCustom.isVisible()) {
    await expect(editCustom).toHaveText('Edit custom colours');
    await editCustom.tap();
  }
  await expect(dd.palEditor).toBeVisible();
  await expect(page.locator('#paletteTiles')).toBeHidden();
  await expect(back).toBeVisible();
  await expect(back).toHaveText('Palettes');
  const focused = await page.evaluate(() => { const a = document.activeElement; return a === document.body ? 'body' : `${a.tagName} ${a.id || a.name || ''}=${a.value ?? ''} visible:${a.getClientRects().length > 0}`; });
  await expect.soft(page.locator('#swatches input').first(), `focus on the first swatch (focus is on ${focused})`).toBeFocused({ timeout: 3000 });
  await back.tap();
  await expect(dd.palEditor).toBeHidden();
  await expect(editCustom).toBeFocused();
  await page.locator('#tab-exposure').tap();
  const order = await page.evaluate(() => [...document.querySelectorAll('#sec-exposure .sl label, #sec-exposure details.fine > summary')].map((el) => ({ t: el.textContent.replace(/\s+/g, ' ').trim().replace(/^\d+/, ''), y: el.getBoundingClientRect().top })));
  expect(order.map((o) => o.t), 'Brightness, Contrast, Midtones, then Fine-tune').toEqual(['Brightness', 'Contrast', 'Midtones', 'Fine-tune']);
  expect(order.every((o, i) => i === 0 || o.y > order[i - 1].y), 'in that order on screen').toBe(true);
  expect(await page.evaluate(() => document.getElementById('sec-exposure').lastElementChild.matches('details.fine')), 'Fine-tune last').toBe(true);
  await dd.contrast.focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('#contrast-out')).toHaveText('+12');
  const reset = page.locator('#expReset');
  await expect(reset).toBeVisible();
  await expect(reset).toHaveText('Reset');
  const rb = await rectOf(reset);
  expect(rb.w >= 44 && rb.h >= 44, `Reset ${rb.w} × ${rb.h} ≥ 44 × 44`).toBe(true);
  expect(await reset.evaluate((r) => !!r.parentElement.querySelector('#h-exp')), 'Reset on the Exposure label row').toBe(true);
  await reset.tap();
  for (const id of ['brightness-out', 'contrast-out', 'midtones-out']) await expect(page.locator(`#${id}`)).toHaveText('0');
  await expect(reset).toBeHidden();
  await page.locator('#fine > summary').tap();
  await expect(dd.fine).toHaveAttribute('open', '');
  for (const [id, t] of [['#optLinear', 'Dither in linear light'], ['#matchSet', 'Colour match'], ['#optSerp', 'Alternate row direction']]) {
    await expect(page.locator(id), `Fine-tune shows ${t}`).toBeVisible();
    await expect(dd.fine.getByText(t).first()).toBeVisible();
  }
});

const SHARE = {
  A: () => { navigator.canShare = () => true; navigator.share = async (d) => { window.__shared = d; }; },
  B: () => { delete Navigator.prototype.canShare; delete navigator.canShare; },
  C: () => { navigator.canShare = () => true; navigator.share = async () => { throw new DOMException('Share canceled', 'AbortError'); }; },
};
async function phoneExport(page, dd, init) {
  await page.addInitScript(init);
  await dd.goto();
  await dd.openFile(F('narrow-300x200.png'));
  await dd.developed();
  await dd.exportPh.tap();
  await expect(dd.exportDlg).toBeVisible();
  await expect(dd.expInfo).toContainText('KB');
  await expect(dd.saveBtn, 'before Save (board M4)').toHaveText('Save or share PNG');
  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  await dd.saveBtn.tap();
  return downloads;
}

test('UI-067 (A) Phone export sheet: share @phone', async ({ page, dd }) => {
  const downloads = await phoneExport(page, dd, SHARE.A);
  await expect(dd.saveBtn).toHaveText('Done');
  const shared = await page.evaluate(() => window.__shared && [...window.__shared.files].map((f) => ({ name: f.name, type: f.type, isFile: f instanceof File })));
  expect(shared).toEqual([{ name: 'narrow-300x200-dithered.png', type: 'image/png', isFile: true }]);
  await sleep(2000); // the case: no download within 2 s
  expect(downloads).toHaveLength(0);
});

test('UI-067 (B) Phone export sheet: download where share is missing @phone', async ({ page, dd }) => {
  const downloads = await phoneExport(page, dd, SHARE.B);
  await expect.poll(() => downloads.length).toBe(1);
  expect(downloads[0].suggestedFilename()).toBe('narrow-300x200-dithered.png');
  await expect(dd.saveBtn).toHaveText('Saved');
});

test('UI-067 (C) Phone export sheet: a cancelled share @phone', async ({ page, dd }) => {
  const downloads = await phoneExport(page, dd, SHARE.C);
  await sleep(2000); // the case: no download within 2 s
  expect(downloads).toHaveLength(0);
  await expect(page.locator('#toasts .toast')).toHaveCount(0);
  await expect(dd.saveBtn).toHaveText('Save or share PNG');
  await page.keyboard.press('Escape');
  await expect(dd.exportDlg).toBeHidden();
  await expect(dd.exportPh).toBeFocused();
});

/** Width 640 from the phone dock, back on the print at Fit. */
async function phone640(page, dd) {
  await dd.goto();
  await dd.sample('harbour');
  await dockBtn(page, 'width').tap();
  await sheetUp(page, dd);
  await labelOf(page, 'width', 640).tap();
  await expect(dd.radio('width', 640)).toBeChecked();
  await dd.sheetDone.tap();
  await sheetDown(page, dd);
  await settled(page, dd);
  await expect.poll(() => dd.cvOut.evaluate((c) => c.width)).toBe(640);
}
const easelWidth = (dd) => dd.easel.evaluate((e) => e.getBoundingClientRect().width);
async function fitCycle(page, dd) {
  const seen = [];
  for (let i = 0; i < 4; i++) {
    await sleep(500); // the case taps 500 ms apart
    await dd.fitPh.tap();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    seen.push(`${await textOf(dd.fitPh)} ${Math.round(await easelWidth(dd))}`);
  }
  return seen;
}

test('UI-068 (A) Phone double-tap, pinch, pan, and the Fit button\'s zoom cycle (Q3) @phone', async ({ page, dd }) => {
  await phone640(page, dd);
  await expect(dd.fitPh).toHaveText('Fit');
  const t = await touch(page);
  const wb = await rectOf(dd.well), c = [wb.x + wb.w / 2, wb.y + wb.h / 2];
  await t.doubleTap(...c, 120);
  await expect(dd.fitPh).toHaveText('100%');
  expect(await easelWidth(dd)).toBeCloseTo(640, 1);
  await t.pinch(c, 100, 200, 10);
  await expect(dd.fitPh).toHaveText('200%');
  expect(await easelWidth(dd)).toBeCloseTo(1280, 1);
  const s0 = await dd.well.evaluate((w) => w.scrollLeft);
  await t.drag(c, [c[0] - 100, c[1]], 10);
  const s1 = await dd.well.evaluate((w) => w.scrollLeft);
  expect(Math.abs(s1 - s0 - 100), `scrollLeft ${s0} → ${s1}`).toBeLessThanOrEqual(2);
  await t.doubleTap(...c, 120);
  await expect(dd.fitPh).toHaveText('Fit');
  expect(await fitCycle(page, dd), 'Fit → 100% → 200% → 400% → Fit (Q3)').toEqual(['100% 640', '200% 1280', '400% 2560', expect.stringMatching(/^Fit /)]);
});

test.describe('phone at dpr 2', () => {
  test.use({ deviceScaleFactor: 2 });
  test('UI-068 (B) Phone Fit button cycle at dpr 2 (Q3) @phone', async ({ page, dd }) => {
    await phone640(page, dd);
    await expect(dd.fitPh).toHaveText('Fit');
    expect(await fitCycle(page, dd), 'Fit → 100% → 200% → 400% → Fit (Q3; k 2, 4, 8)').toEqual(['100% 640', '200% 1280', '400% 2560', expect.stringMatching(/^Fit /)]);
  });
});

test('UI-069 Phone Compare on: a tap or a drag from the line moves the divider; a drag elsewhere pans (Q3) @phone', async ({ page, dd }) => {
  test.setTimeout(90_000);
  await phone640(page, dd);
  const t = await touch(page);
  const wb = await rectOf(dd.well);
  await t.doubleTap(wb.x + wb.w / 2, wb.y + wb.h / 2, 120);
  await expect(dd.fitPh).toHaveText('100%');
  await dd.cmpPh.tap();
  await expect(dd.cmpPh).toHaveAttribute('aria-pressed', 'true');
  const value = async () => +(await dd.divider.inputValue());
  const geo = async () => {
    const e = await rectOf(dd.easel), w = await rectOf(dd.well);
    const vis = { l: Math.max(e.x, w.x), r: Math.min(e.r, w.r), t: Math.max(e.y, w.y), b: Math.min(e.b, w.b) };
    return { e, vis, line: e.x + (e.w * (await value())) / 100, mid: Math.min(Math.max(e.y + e.h / 2, vis.t + 10), vis.b - 10) };
  };
  const log = [];
  await sleep(1000); // 1 s between gestures, longer than any double-tap window (plan)
  // 1) a drag from the line
  let g = await geo();
  await t.drag([g.line, g.mid], [g.line + 60, g.mid], 10);
  const v1 = await value();
  log.push(`1) ${v1}`);
  expect.soft(Math.abs(v1 - 59), `1) drag from the line: divider ${v1}, want 59 ±1`).toBeLessThanOrEqual(1);
  await expect.soft(dd.divider).toHaveAttribute('aria-valuetext', `${v1}% original, ${100 - v1}% dithered`);
  await sleep(1000);
  // 2) a drag elsewhere pans
  g = await geo();
  const sl0 = await dd.well.evaluate((w) => w.scrollLeft);
  await t.drag([g.line - 100, g.mid], [g.line - 40, g.mid], 10);
  const sl1 = await dd.well.evaluate((w) => w.scrollLeft), v2 = await value();
  log.push(`2) ${v2}, scrollLeft ${sl0} → ${sl1}`);
  expect.soft(v2, '2) divider unchanged').toBe(v1);
  expect.soft(Math.abs(Math.abs(sl1 - sl0) - 60), `2) scrollLeft changed by 60 ±2 (${sl0} → ${sl1})`).toBeLessThanOrEqual(2);
  await sleep(1000);
  // 3) a single tap moves the divider to the tap's x (Q3)
  g = await geo();
  const xt = g.vis.l + 30;
  await t.down(xt, g.mid); await sleep(80); await t.up();
  await sleep(1000);
  const v3 = await value(), want3 = (100 * (xt - g.e.x)) / g.e.w;
  log.push(`3) ${v3}, want ${want3.toFixed(1)}`);
  expect.soft(Math.abs(v3 - want3), `3) single tap: divider ${v3}, want ${want3.toFixed(1)} ±1 (Q3)`).toBeLessThanOrEqual(1);
  await expect.soft(dd.fitPh, '3) still 100%').toHaveText('100%');
  // 4) a double-tap toggles Fit and leaves the divider
  g = await geo();
  const xd = g.vis.r - 30;
  log.push(`4) at x ${xd.toFixed(0)}, line at ${g.line.toFixed(0)}`);
  await t.doubleTap(xd, g.mid, 120);
  await sleep(1000);
  await expect.soft(dd.fitPh, '4) double-tap: Fit').toHaveText('Fit', { timeout: 3000 });
  const v4 = await value();
  expect.soft(v4, '4) divider unchanged from 3').toBe(v3);
  // 5) press and hold on the line: no hold with Compare on
  g = await geo();
  await t.down(g.line, g.mid);
  await sleep(700);
  const shot = await easelShot(page), ov = await easelOverlays(page);
  await t.up();
  const st = splitStats(shot, ov), v5 = await value();
  log.push(`5) ${v5}, zoom ${await textOf(dd.fitPh)}, right ${st.right} px, ${st.rightOff} off-ink ${st.where}`);
  expect.soft(Math.abs(v5 - v4), '5) divider unchanged ±1').toBeLessThanOrEqual(1);
  await expect.soft(dd.fitPh, '5) still Fit').toHaveText('Fit', { timeout: 3000 });
  expect.soft(st.rightOff, `5) right of the line only #0e0d0c / #f4f1ea (±2) (${st.right} px checked; ${st.where})`).toBe(0);
  // 5b, 5c) a tap (on the line, then at 25%), and 100 ms after its lift a drag from the line +60 px in 10 moves, so the
  // drag starts inside the tap's 350 ms window: the later gesture's result stands. #divider is read every animation frame.
  // 5b's moves go back to back, so the drag mostly ends inside the window (measured 230-530 ms after the lift); 5c's are
  // 40 ms apart, so the window ends mid-drag (measured 600-750 ms). Either way a tap that fires late shows in the frames.
  for (const [step, at, stepMs] of [['5b', null, 0], ['5c', 0.25, 40]]) {
    await sleep(1000);
    g = await geo();
    const xt = at === null ? g.line : g.e.x + g.e.w * at, vt = (100 * (xt - g.e.x)) / g.e.w, want = (100 * (g.line + 60 - g.e.x)) / g.e.w;
    await page.evaluate(() => { window.__dv = []; (function f() { window.__dv.push(+document.getElementById('divider').value); window.__dvF = requestAnimationFrame(f); })(); });
    await t.down(xt, g.mid); await sleep(80); await t.up();
    const lift = Date.now();
    await sleep(100);
    await t.drag([g.line, g.mid], [g.line + 60, g.mid], 10, stepMs);
    const ms = Date.now() - lift, now = await value();
    await sleep(1000);
    const later = await value(), seen = await page.evaluate(() => { cancelAnimationFrame(window.__dvF); return window.__dv; });
    // the drag goes right: once a frame is past the tap's value, none may be back at it
    const past = seen.findIndex((v) => v > vt + 1), back = past < 0 ? 0 : seen.slice(past).filter((v) => Math.abs(v - vt) <= 1).length;
    const path = seen.filter((v, i) => v !== seen[i - 1]).join(',');
    log.push(`${step}) tap ${vt.toFixed(1)}, drag ended ${ms} ms after the lift: ${now}, 1 s later ${later}, want ${want.toFixed(1)}, frames ${path}`);
    expect.soft(Math.abs(now - want), `${step}) right after the drag: divider ${now}, want ${want.toFixed(1)} ±1`).toBeLessThanOrEqual(1);
    expect.soft(Math.abs(later - want), `${step}) 1 s later: divider ${later}, want ${want.toFixed(1)} ±1 (the tap must not undo the drag)`).toBeLessThanOrEqual(1);
    expect.soft(back, `${step}) frames back at the tap's ${vt.toFixed(1)} after the divider passed it (values per frame: ${path})`).toBe(0);
  }
  console.log(`UI-069 gestures: ${log.join(' | ')}`);
  // 6) the same state on desktop
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(dd.cmp).toHaveAttribute('role', 'switch');
  await expect(dd.cmp).toBeChecked();
  test.info().annotations.push({ type: 'gestures', description: log.join(' | ') });
});

test('UI-070 Phone Compare off: press and hold shows the original @phone', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await expect(dd.cmpPh).toHaveAttribute('aria-pressed', 'false');
  const t = await touch(page);
  const e = await rectOf(dd.easel), c = [e.x + e.w / 2, e.y + e.h / 2];
  await t.down(...c);
  await sleep(700); // the hold (plan: 700 ms)
  const held = inkStats(await easelShot(page));
  await t.up();
  const lifted = inkStats(await easelShot(page));
  await t.down(...c); await sleep(100); await t.up(); // a short tap
  const tapped = inkStats(await easelShot(page));
  expect.soft(held.colours, 'while held: the original (> 16 colours)').toBeGreaterThan(16);
  expect.soft(lifted.off, 'after lift: only #0e0d0c / #f4f1ea (±2)').toBe(0);
  expect.soft(tapped.off, 'after a short tap: only #0e0d0c / #f4f1ea (±2)').toBe(0);
  // a tap at 25% with Compare off, then #cmpPh tapped inside the tap's 350 ms window: the divider stays at 50
  await sleep(1000); // longer than the double-tap window
  const b = await rectOf(dd.cmpPh);
  await t.down(e.x + e.w / 4, c[1]); await sleep(100); await t.up();
  await t.tap(b.x + b.w / 2, b.y + b.h / 2);
  await sleep(1000);
  await expect.soft(dd.cmpPh, 'Compare turned on').toHaveAttribute('aria-pressed', 'true');
  expect.soft(await dd.divider.inputValue(), 'the Compare-off tap moved nothing: divider still 50').toBe('50');
});

/* ---------------- layout, live region, transparency, names, keys ---------------- */

test('UI-071 Phone/desktop switch at 760/761 px (D12)', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await page.setViewportSize({ width: 761, height: 800 });
  await expect(dd.dock).toBeHidden();
  const p = await rectOf(dd.panel), st = await rectOf(page.locator('#stage'));
  expect([p.x, p.w], '761: #panel at x 0, 336 wide').toEqual([0, 336]);
  expect(st.x, '761: the stage beside the panel').toBeGreaterThanOrEqual(p.r);
  await expect(dd.openIcon).toBeHidden();
  await expect(dd.openBtn).toBeVisible();
  const t = await rectOf(dd.openBtn.locator('.btxt'));
  expect(t.w <= 1 && t.h <= 1, `761: #openBtn icon only (its text box ${t.w} × ${t.h})`).toBe(true);
  await expect(dd.openBtn).toHaveAccessibleName('Open photo');
  await page.setViewportSize({ width: 760, height: 800 });
  await expect(dd.dock).toBeVisible();
  await expect(dd.openIcon).toBeVisible();
  await expect(dd.openBtn).toBeHidden();
  await expect(page.locator('#barPreview')).toBeHidden();
  await expect(dd.viewSet).toBeHidden();
});

test('UI-072 Status live region updates 750 ms after it settles @a11y', async ({ page, dd }) => {
  await page.clock.install();
  await dd.goto();
  await dd.sample('harbour');
  await expect(dd.live).toHaveAttribute('role', 'status');
  const lb = await rectOf(dd.live);
  expect(lb.w <= 1 && lb.h <= 1 && (await dd.live.evaluate((l) => getComputedStyle(l).display)) !== 'none', '#live visually hidden, still in the accessibility tree').toBe(true);
  await expect.poll(() => page.evaluate(() => document.getElementById('live').textContent === document.getElementById('status').textContent)).toBe(true);
  await page.evaluate(() => {
    const rec = (window.__rec = []);
    for (const id of ['status', 'live']) {
      const el = document.getElementById(id);
      new MutationObserver(() => rec.push({ id, t: performance.now(), text: el.textContent })).observe(el, { childList: true, characterData: true, subtree: true });
    }
  });
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  await dd.choose('method', 'atkinson');
  await expect.poll(() => textOf(dd.status), { message: 'the Atkinson print arrives' }).toMatch(/developed in .*Atkinson/);
  await page.clock.runFor(699);
  const at699 = await page.evaluate(() => window.__rec);
  await page.clock.runFor(151);
  const rec = await page.evaluate(() => window.__rec), statusText = await dd.status.textContent();
  const lastStatus = rec.filter((r) => r.id === 'status').at(-1), lives = rec.filter((r) => r.id === 'live');
  expect(lastStatus, '#status changed').toBeTruthy();
  expect(at699.filter((r) => r.id === 'live'), '#live unchanged until ≥ 700 ms after #status last changed').toEqual([]);
  expect(lives.length, '#live updated by 850 ms').toBeGreaterThan(0);
  const dt = lives[0].t - lastStatus.t;
  expect(dt >= 700 && dt <= 850, `#live changed ${dt} ms after #status`).toBe(true);
  expect(lives.at(-1).text).toBe(statusText);
});

test('UI-073 Transparent areas print as white (D10)', async ({ page, dd }) => {
  await dd.goto();
  await dd.openFile(F('transparent.png'));
  await dd.developed();
  await dd.choose('method', 'threshold');
  await settled(page, dd);
  const { w, h, rgba } = await pixels(dd.cvOut);
  let bad = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < Math.floor(w / 2) - 1; x++) if (hexOf(rgba, (y * w + x) * 4) !== '#f4f1ea') bad++;
  expect(bad, `pixels left of x ${Math.floor(w / 2) - 1} that are not #f4f1ea (${w}×${h})`).toBe(0);
});

test('UI-074 Hostile file name is shown as text', async ({ page, dd }) => {
  const NAME = '<img src=x onerror=window.__xss=1>.png', HEIC = '<img src=x onerror=window.__xss=2>.heic';
  const safe = async (when) => {
    expect(await page.evaluate(() => window.__xss), `${when}: window.__xss`).toBeUndefined();
    expect(await page.locator('#app img, #toasts img, #replace img').count(), `${when}: no img element`).toBe(0);
  };
  await dd.goto();
  await dd.openFile(payload('narrow-300x200.png', NAME, 'image/png'));
  await dd.developed();
  await safe('open');
  await expect(page.locator('#pName')).toHaveAttribute('title', NAME);
  const dt = await page.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'other.png', { type: 'image/png' })); return d; });
  await dd.well.dispatchEvent('dragenter', { dataTransfer: dt });
  await expect(page.locator('#replace')).toBeVisible();
  expect(await page.locator('#replaceName').textContent()).toContain('<img');
  await safe('drag');
  await dd.well.dispatchEvent('dragleave', { dataTransfer: dt });
  await dd.openExport();
  expect(await dd.fname.inputValue()).toBe('<img src=x onerror=window.__xss=1>-dithered');
  const dl = await dd.save();
  expect(dl.suggestedFilename(), 'the saved name').not.toMatch(/[<>]/);
  await safe('save');
  await dd.openFile(payload('fake.heic', HEIC, 'image/heic'));
  const err = page.locator('#toasts .toast[role=alert]');
  await expect(err).toHaveCount(1);
  expect(await err.textContent()).toContain(HEIC);
  await safe('error toast');
});

const KEYS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => `Key${c}`).concat([...'0123456789'].map((d) => `Digit${d}`));
const PUNCT = ['Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash', 'Backslash'];

test('UI-076 No global single-key shortcuts @a11y', async ({ page, dd }) => {
  test.setTimeout(180_000);
  await dd.goto();
  await dd.sample('harbour');
  let fired = 0;
  page.on('filechooser', () => fired++);
  page.on('download', () => fired++);
  const record = () => page.evaluate(() => ({
    radios: [...document.querySelectorAll('input[type=radio]:checked')].map((r) => `${r.name}=${r.value}`).sort().join(' '),
    cmp: document.getElementById('cmp').checked,
    status: document.getElementById('status').textContent,
    photo: document.getElementById('pName').title,
    dialogs: document.querySelectorAll('dialog[open]').length,
    undoDisabled: document.getElementById('undo').disabled,
    csheet: !document.getElementById('csheet').hidden,
  }));
  const base = await record();
  await page.evaluate(() => document.activeElement.blur());
  for (const k of [...KEYS, ...PUNCT]) for (const key of [k, `Shift+${k}`]) {
    await page.keyboard.press(key);
    expect(await record(), `after ${key} on body`).toEqual(base);
  }
  expect(fired, 'no filechooser or download').toBe(0);
  await dd.choose('view', 'sheet');
  await expect(dd.status).toHaveText(/sheet developed in/);
  await expect(dd.progress).toBeHidden();
  const base2 = await record();
  await page.locator('#csheet .cell[aria-checked="true"]').focus();
  for (const key of KEYS) {
    await page.keyboard.press(key);
    expect(await record(), `after ${key} on the chosen contact-sheet cell`).toEqual(base2);
  }
  expect(fired, 'no filechooser or download').toBe(0);
});

for (const [name, device] of [['Phone', PHONE], ['Small phone', SMALL_PHONE]]) {
  test.describe(`UI-077 ${name}`, () => {
    test.use(device);
    test(`UI-077 (${name}) Phone: the print re-fits above an open sheet and back @phone`, async ({ page, dd }) => {
      await dd.goto();
      await dd.sample('harbour');
      const m = () => page.evaluate(() => {
        const well = document.getElementById('well'), cs = getComputedStyle(well), cv = document.getElementById('cvOut').getBoundingClientRect();
        return { aw: well.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), ah: well.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom), w: cv.width, bottom: cv.bottom, panelTop: document.getElementById('panel').getBoundingClientRect().top };
      });
      const kOf = (s) => Math.max(1, Math.floor(Math.min((s.aw * 3) / 320, (s.ah * 3) / 240)));
      const fits = async () => { const s = await m(); return Math.abs(s.w - (320 * kOf(s)) / 3) < 1 / 64; }; // getBoundingClientRect is in 1/64 px
      await expect(dd.fitPh).toHaveText('Fit');
      await expect.poll(fits, { message: 'closed: width = 320·k/3' }).toBe(true);
      const closed = await m();
      await dockBtn(page, 'method').tap();
      await sheetUp(page, dd);
      await settled(page, dd);
      await expect.poll(fits, { message: 'open: width = 320·k/3' }).toBe(true);
      const open = await m();
      expect(open.bottom, 'the whole print above the sheet').toBeLessThanOrEqual(open.panelTop);
      expect(kOf(open), 'k_open ≤ k_closed').toBeLessThanOrEqual(kOf(closed));
      await dd.sheetDone.tap();
      await sheetDown(page, dd);
      await expect.poll(fits, { message: 'after Done: width = 320·k/3' }).toBe(true);
      const back = await m();
      expect([kOf(back), back.w], 'k and width back to the first values').toEqual([kOf(closed), closed.w]);
      await expect(dd.fitPh).toHaveText('Fit');
    });
  });
}
