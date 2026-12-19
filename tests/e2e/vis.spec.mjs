// VIS-A: visual fidelity cases VIS-001 to VIS-031 of docs/TEST_PLAN.md §4.4 (VIS-021 is a Node case elsewhere;
// VIS-014 is prepared by signoff.spec.mjs and needs the user). Every expected value comes from the plan's Expected
// column and the spec it cites (board geometry, tokens, DESIGN_NOTES), never from src/. Structural checks only:
// boxes, computed styles, canvas reads and device-scale screenshots decoded below; no screenshot baselines (§1).
import { test, expect, F, payload, PHONE, SMALL_PHONE } from './fixtures.mjs';
import { chromium } from '@playwright/test';
import { inflateSync } from 'node:zlib';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/* ------------------------------------------------------------------ helpers (local to this area) */

const RED = [255, 90, 74], AMBER = [255, 181, 71], INK = [11, 6, 6], PAPER = [242, 227, 220], DIM = [185, 157, 149];
const LINE2 = [168, 87, 76], SEL = [46, 24, 21];
const css = (c) => `rgb(${c.join(', ')})`;
const DPRS = [1, 1.25, 1.5, 2, 3];
const PHONE_D2 = { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

/** Rule 5: @big cases only with more than 2.5 GB free. */
const bigOk = () => freemem() / 2 ** 30 > 2.5;

/** "Init script that wraps window.Worker and keeps … replies": the newest render and sheet replies. */
const KEEP_REPLIES = () => {
  const Real = window.Worker;
  window.__dd = { render: null, sheet: null };
  window.Worker = class extends Real {
    set onmessage(fn) {
      super.onmessage = (ev) => {
        if (ev.data?.type === 'render' || ev.data?.type === 'sheet') window.__dd[ev.data.type] = ev.data;
        fn.call(this, ev);
      };
    }
  };
};

/** Minimal PNG decoder (8-bit RGB/RGBA, no interlace: what Chrome screenshots are). */
function decodePng(buf) {
  let pos = 8, width = 0, height = 0, depth = 0, ctype = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; if (data[12]) throw new Error('interlaced PNG'); }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (depth !== 8 || (ctype !== 2 && ctype !== 6)) throw new Error(`unsupported PNG depth ${depth} type ${ctype}`);
  const bpp = ctype === 6 ? 4 : 3, stride = width * bpp, raw = inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(width * height * 4), prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0, p = 0; y < height; y++) {
    const f = raw[p++];
    for (let x = 0; x < stride; x++, p++) {
      const a = x >= bpp ? cur[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let v = raw[p];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[x] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, i = x * bpp;
      out[o] = cur[i]; out[o + 1] = cur[i + 1]; out[o + 2] = cur[i + 2]; out[o + 3] = bpp === 4 ? cur[i + 3] : 255;
    }
    prev.set(cur);
  }
  return { width, height, data: out, px: (x, y) => { const o = (y * width + x) * 4; return [out[o], out[o + 1], out[o + 2]]; } };
}

const shot = async (page, clip, scale = 'device') => decodePng(await page.screenshot({ clip, scale, animations: 'disabled' }));
/** One device-scale screenshot of the whole viewport. A clip that does not start on a device pixel is resampled by
 *  the capture (it smears 1 px edges and adds colours), so pixel checks index this image in device pixels instead. */
async function snap(page) {
  const vw = page.viewportSize(), img = decodePng(await page.screenshot({ scale: 'device', animations: 'disabled' }));
  const d = img.width / vw.width;
  return { img, d, at: (x, y) => img.px(Math.floor(x * d), Math.floor(y * d)) };
}
/** Scroll an element to the middle of its scroller (clear of the panel's bottom fade). */
const centre = (loc) => loc.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
/** One Blink layout unit: CSS sizes are stored in 1/64 px, truncated (plan correction, see VIS-022/024/026/027). */
const LU = 1 / 64;
const near = (p, c, tol = 2) => Math.abs(p[0] - c[0]) <= tol && Math.abs(p[1] - c[1]) <= tol && Math.abs(p[2] - c[2]) <= tol;
const nums = (s) => (String(s).match(/-?[\d.]+/g) ?? []).map(Number);
const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const mix = (bg, fg, a) => bg.map((v, i) => v + (fg[i] - v) * a);
/** OKLab lightness from sRGB bytes (Björn Ottosson's matrices), written here so the code under test is not its own oracle. */
function oklabL([r, g, b]) {
  const R = lin(r), G = lin(g), B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
}
/** |actual − expected| ≤ tol, soft, with a readable message. */
const within = (actual, expected, tol, what) => expect.soft(Math.abs(actual - expected), `${what}: ${actual} vs ${expected} ±${tol}`).toBeLessThanOrEqual(tol);

const frames2 = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
/** Wait for CSS transitions and animations (finite ones) on an element and its pseudo-elements to finish. */
const settle = (page, sel) => page.evaluate((s) => Promise.all(document.querySelector(s).getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))), sel);

/**
 * §8 R2: a page at a real device scale factor. --force-device-scale-factor sets it without DSF emulation, so Blink lays
 * the page out in device px as a real screen does; CDP sets only the CSS viewport (deviceScaleFactor 0 keeps the real
 * one), because headless Chrome will not make a window narrower than about 490 px. Asserts that precondition first.
 */
async function realScreen(d, width, height, baseURL, mobile = false) {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--force-color-profile=srgb', `--force-device-scale-factor=${d}`, `--window-size=${width},${height}`] });
  // the project's emulation defaults are cleared: a null viewport takes no deviceScaleFactor or isMobile
  const context = await browser.newContext({ viewport: null, deviceScaleFactor: undefined, isMobile: false, hasTouch: mobile, baseURL, serviceWorkers: 'block' });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await (await context.newCDPSession(page)).send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile });
  const { Darkroom } = await import('./pages/darkroom.mjs');
  const dd = new Darkroom(page);
  await dd.goto();
  const env = await page.evaluate(() => {
    const el = document.body.appendChild(document.createElement('i'));
    el.style.cssText = `position:absolute;width:${1 / devicePixelRatio}px`; // one device px survives device-px layout only
    const w = el.getBoundingClientRect().width;
    el.remove();
    return { dpr: +devicePixelRatio.toFixed(5), size: [innerWidth, innerHeight], devicePxLayout: Math.abs(w - 1 / devicePixelRatio) < 1e-6 };
  });
  expect(env, 'environment: a real screen at this DPR and viewport, laid out in device px').toEqual({ dpr: d, size: [width, height], devicePxLayout: true });
  return { page, dd, errors, close: () => browser.close() };
}

/** Rects of several selectors (first match each), as {l,t,r,b,w,h}; null when absent. */
const boxes = (page, sels) => page.evaluate((sels) => Object.fromEntries(sels.map((s) => {
  const el = document.querySelector(s);
  if (!el) return [s, null];
  const r = el.getBoundingClientRect();
  return [s, { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }];
})), sels);
const box = async (page, sel) => (await boxes(page, [sel]))[sel];

/** Keyboard focus (so :focus-visible applies): focus it, step back and Tab forward again. */
async function keyFocus(page, locator) {
  await locator.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  expect(await locator.evaluate((el) => el === document.activeElement), 'keyboard focus landed on the element').toBe(true);
}
/** Press Tab until `locator` has focus (at most n presses). */
async function tabTo(page, locator, n = 120) {
  for (let i = 0; i < n; i++) {
    if (await locator.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${locator}`);
}

/** VIS-007's local fixture: 45,000,000 seeded random bytes named IMG_7731.jpg (over 40 MB in either unit). */
function tooLargeFile() {
  const p = join(tmpdir(), 'dd-vis-a', 'IMG_7731.jpg');
  if (existsSync(p) && statSync(p).size === 45_000_000) return p;
  mkdirSync(dirname(p), { recursive: true });
  const buf = Buffer.allocUnsafe(45_000_000);
  let a = 7731; // mulberry32
  for (let i = 0; i < buf.length; i += 4) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    buf.writeUInt32LE((t ^ (t >>> 14)) >>> 0, i);
  }
  writeFileSync(p, buf);
  return p;
}
const heic = () => payload('fake.heic', 'IMG_2041.HEIC', 'image/heic');

/** Wait for a new print with these words in its accessible name (Developed alone can still show the old status). */
async function newPrint(dd, re) {
  await expect(dd.cvOut).toHaveAttribute('aria-label', re);
  await dd.developed();
}
const cropsDrawn = (page) => page.evaluate(() => [...document.querySelectorAll('#methodTiles canvas.crop')].every((c) => {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i]) return true;
  return false;
}));

/**
 * The VIS-028 check script (also VIS-030, VIS-051): no horizontal scroll, no overlap in the header and the active
 * stage bar, popover and toasts inside the viewport, no clipped label. Returns a list of problems.
 * mode 'desk' adds the desktop rules (panel 336, .phone-only not rendered); 'phone' the phone rules (VIS-030).
 */
function layoutCheck({ mode, sheet, exportPh }) {
  const out = [];
  const rr = (el) => el.getBoundingClientRect();
  const srHidden = (el) => { for (let a = el; a; a = a.parentElement) if (getComputedStyle(a).clip === 'rect(0px, 0px, 0px, 0px)') return true; return false; };
  const shown = (el) => !!el && el.getClientRects().length > 0 && el.checkVisibility({ visibilityProperty: true }) && rr(el).width > 1 && rr(el).height > 1 && !srHidden(el);
  const nm = (el) => (el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`);
  const desc = (el) => `${nm(el)} "${(el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
  const area = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const inside = (a, b, tol = 1) => a.left >= b.left - tol && a.top >= b.top - tol && a.right <= b.right + tol && a.bottom <= b.bottom + tol;
  const vp = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const $ = (s) => document.querySelector(s);
  const de = document.documentElement;
  if (de.scrollWidth > innerWidth) out.push(`horizontal scroll: documentElement.scrollWidth ${de.scrollWidth} > innerWidth ${innerWidth}`);
  const y0 = scrollY;
  scrollBy(100, 0);
  if (scrollX !== 0) out.push(`scrollX ${scrollX} after scrollBy(100, 0)`);
  scrollTo(0, y0);
  const pairs = (els, what) => {
    const v = els.filter(shown);
    for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) {
      const a = area(rr(v[i]), rr(v[j]));
      if (a > 0.01) out.push(`${what}: ${nm(v[i])} and ${nm(v[j])} overlap by ${a.toFixed(1)} px²`);
    }
  };
  const word = $('h1.word'), range = document.createRange();
  range.selectNodeContents(word);
  const wordText = range.getBoundingClientRect();
  if (mode === 'desk') {
    pairs(['.lamp', '.brand', '#viewSet', '#openBtn', '#exportBtn', '#helpBtn'].map($), 'header');
    for (const id of ['#viewSet', '#openBtn', '#exportBtn', '#helpBtn']) if (shown($(id)) && area(wordText, rr($(id))) > 0.01) out.push(`header: the wordmark's text overlaps ${id}`);
    const bar = [...document.querySelectorAll('.stage-bar')].find(shown);
    if (bar) pairs(bar.id === 'barPreview' ? ['label.cmp', '#undo', '#redo', '#barPreview legend', '#zoomSeg'].map($) : bar.id === 'barSheet' ? ['#barSheet > .vlabel', '#sheetModeSeg'].map($) : [...bar.children], `stage bar ${bar.id}`);
    const p = rr($('#panel'));
    if (Math.abs(p.left) > 0.5 || Math.abs(p.width - 336) > 0.5) out.push(`#panel x ${p.left}, width ${p.width} (expected 0 and 336 ±0.5)`);
    for (const el of document.querySelectorAll('.phone-only')) if (el.getClientRects().length) out.push(`.phone-only rendered: ${desc(el)}`);
  } else {
    for (const s of ['#viewSet', '#openBtn', ...[...document.querySelectorAll('.stage-bar')].map((b) => `#${b.id}`)]) if ($(s).getClientRects().length) out.push(`phone layout renders ${s}`);
    for (const s of ['#dock', '#openIcon', ...(exportPh ? ['#exportPh'] : [])]) if (!shown($(s))) out.push(`phone layout: ${s} not visible`);
    const panelOn = shown($('#panel')) && rr($('#panel')).top < innerHeight - 1;
    if (panelOn !== !!sheet) out.push(`#panel ${panelOn ? 'shown' : 'hidden'} ${sheet ? 'with' : 'without'} a sheet open`);
    const dock = [...document.querySelectorAll('#dock button')];
    const dw = dock.map((b) => rr(b).width);
    if (dock.map((b) => b.textContent.trim()).join('|') !== 'Width|Method|Palette|Exposure') out.push(`dock labels ${dock.map((b) => b.textContent.trim()).join('|')}`);
    if (Math.max(...dw) - Math.min(...dw) > 1) out.push(`dock buttons unequal: ${dw.map((w) => w.toFixed(1)).join(', ')}`);
    const tabs = [...document.querySelectorAll('[role=tab]')].filter(shown).map((b) => rr(b).width);
    if (tabs.length && Math.max(...tabs) - Math.min(...tabs) > 1) out.push(`tabs unequal: ${tabs.map((w) => w.toFixed(1)).join(', ')}`);
    if (area(wordText, rr($('#openIcon'))) > 0.01) out.push('the wordmark overlaps #openIcon');
    if (sheet && shown($('#cvOut'))) {
      const c = rr($('#cvOut')), s = rr($('#panel'));
      if (c.bottom > s.top + 0.5 || c.top < 0) out.push(`print not wholly above the sheet: print ${c.top.toFixed(1)}–${c.bottom.toFixed(1)}, sheet top ${s.top.toFixed(1)}`);
    }
  }
  if (!inside(wordText, vp)) out.push(`h1.word not fully visible (text ${wordText.left.toFixed(1)}–${wordText.right.toFixed(1)})`);
  const dlg = $('#exportDlg');
  if (dlg.open && !inside(rr(dlg), vp)) out.push(`export ${dlg.matches(':modal') ? 'sheet' : 'popover'} outside the viewport: ${JSON.stringify(rr(dlg).toJSON())}`);
  for (const t of document.querySelectorAll('.toast')) if (!inside(rr(t), vp)) out.push(`toast outside the viewport: ${JSON.stringify(rr(t).toJSON())}`);
  // No clipped label: every visible element with its own text has scrollWidth ≤ clientWidth + 1 (and scrollHeight ≤
  // clientHeight + 1 where it clips its own overflow: plan correction, the board sets display type at line-height 1, whose
  // glyphs overhang a 26 px line box by 3 px without any clipping), and its painted text lies inside every clipping
  // ancestor up to the first scroll container (reachable by scrolling), or the viewport. Only #pName may ellipsise.
  for (const el of document.querySelectorAll('body *')) {
    if (!shown(el) || el.closest('#pName')) continue;
    const texts = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
    if (!texts.length) continue;
    const ecs = getComputedStyle(el), clipsSelf = ecs.overflowX !== 'visible' || ecs.overflowY !== 'visible';
    if (el.scrollWidth > el.clientWidth + 1 || (clipsSelf && el.scrollHeight > el.clientHeight + 1)) out.push(`clipped label ${desc(el)}: scroll ${el.scrollWidth}×${el.scrollHeight} > client ${el.clientWidth}×${el.clientHeight}`);
    const rects = texts.flatMap((n) => { const rg = document.createRange(); rg.selectNodeContents(n); return [...rg.getClientRects()]; }).filter((q) => q.width > 0);
    if (!rects.length) continue;
    const r = { left: Math.min(...rects.map((q) => q.left)), top: Math.min(...rects.map((q) => q.top)), right: Math.max(...rects.map((q) => q.right)), bottom: Math.max(...rects.map((q) => q.bottom)) };
    let scroller = false;
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (a !== el && /auto|scroll/.test(cs.overflowX + cs.overflowY)) { scroller = true; break; }
      if (a === el || !/hidden|clip/.test(cs.overflowX + cs.overflowY)) continue;
      const ar = rr(a), box = { left: ar.left + a.clientLeft, top: ar.top + a.clientTop, right: ar.left + a.clientLeft + a.clientWidth, bottom: ar.top + a.clientTop + a.clientHeight };
      if (!inside(r, box)) { out.push(`clipped label ${desc(el)} by ${nm(a)}: text ${r.left.toFixed(1)},${r.top.toFixed(1)}–${r.right.toFixed(1)},${r.bottom.toFixed(1)} outside ${box.left.toFixed(1)},${box.top.toFixed(1)}–${box.right.toFixed(1)},${box.bottom.toFixed(1)}`); scroller = true; break; }
    }
    if (!scroller && !inside(r, vp)) out.push(`label outside the viewport ${desc(el)}: text ${r.left.toFixed(1)},${r.top.toFixed(1)}–${r.right.toFixed(1)},${r.bottom.toFixed(1)}`);
  }
  return out;
}

/* ------------------------------------------------------------------ VIS-001 to VIS-008: desktop board frames */

test('VIS-001 Board D1 editor: elements, order and geometry', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.cmp.click();
  await expect(dd.cmp).toBeChecked();
  const b = await boxes(page, ['.hdr', '.lamp', 'h1.word', '.sub', '#viewSet', '#openBtn', '#exportBtn', '#helpBtn', '#panel', '#cmp', '#undo', '#redo',
    '#barPreview legend', '#zoomSeg', '#wellWrap', '#cvOut', '#easel', '.etag.l', '.etag.r', '.split', '.knob']);
  within(b['.hdr'].t, 0, 1, '.hdr top'); within(b['.hdr'].b, 64, 1, '.hdr bottom');
  // header, left to right (the subtitle sits under the wordmark in the same column)
  expect.soft(b['.lamp'].r, 'lamp before wordmark').toBeLessThanOrEqual(b['h1.word'].l + 0.5);
  expect.soft(b['.sub'].l, 'subtitle in the wordmark column').toBeGreaterThanOrEqual(b['h1.word'].l - 1);
  expect.soft(b['.sub'].t, 'subtitle under the wordmark').toBeGreaterThanOrEqual(b['h1.word'].b - 1);
  const seq = ['#viewSet', '#openBtn', '#exportBtn', '#helpBtn'];
  expect.soft(Math.max(b['h1.word'].r, b['.sub'].r), 'brand before #viewSet').toBeLessThanOrEqual(b['#viewSet'].l + 0.5);
  for (let i = 1; i < seq.length; i++) expect.soft(b[seq[i - 1]].r, `${seq[i - 1]} before ${seq[i]}`).toBeLessThanOrEqual(b[seq[i]].l + 0.5);
  const t = await page.evaluate(() => ({
    word: document.querySelector('h1.word').textContent, wordShown: document.querySelector('h1.word').innerText,
    wordTransform: getComputedStyle(document.querySelector('h1.word')).textTransform,
    sub: document.querySelector('.sub').textContent,
    view: [...document.querySelectorAll('#viewSet label')].map((l) => l.textContent.trim()),
    viewChecked: document.querySelector('input[name=view]:checked')?.value,
    open: document.querySelector('#openBtn').textContent.trim(), exp: document.querySelector('#exportBtn').textContent.trim(),
    expDisabled: document.querySelector('#exportBtn').disabled || document.querySelector('#exportBtn').getAttribute('aria-disabled') === 'true',
    cmpLabel: document.querySelector('#cmp').closest('label').textContent.trim(), legend: document.querySelector('#barPreview legend').textContent.trim(),
    zoom: [...document.querySelectorAll('#zoomSeg label')].map((l) => l.textContent.trim()), zoomChecked: document.querySelector('input[name=zoom]:checked')?.value,
    status: document.querySelector('#status').textContent,
    knobRadius: getComputedStyle(document.querySelector('.knob')).borderRadius,
  }));
  expect.soft(t.word).toBe('Dither Darkroom');
  expect.soft(t.wordTransform).toBe('uppercase');
  expect.soft(t.wordShown).toBe('DITHER DARKROOM');
  expect.soft(t.sub).toBe('photo → dithered print · nothing leaves this device');
  expect.soft(t.view).toEqual(['Preview', 'Contact sheet']);
  expect.soft(t.viewChecked).toBe('preview');
  expect.soft(t.open).toBe('Open photo');
  expect.soft(t.exp).toBe('Export PNG');
  expect.soft(t.expDisabled, '#exportBtn enabled').toBe(false);
  within(b['#exportBtn'].l, 1056, 4, '#exportBtn left'); within(b['#exportBtn'].r, 1206, 4, '#exportBtn right');
  within(b['#exportBtn'].t, 10, 4, '#exportBtn top'); within(b['#exportBtn'].b, 54, 4, '#exportBtn bottom');
  within(b['#helpBtn'].l, 1216, 4, '#helpBtn left'); within(b['#helpBtn'].r, 1260, 4, '#helpBtn right');
  within(b['#viewSet'].l, 618, 12, '#viewSet left'); within(b['#viewSet'].r, 882, 12, '#viewSet right');
  within(b['#openBtn'].l, 897, 12, '#openBtn left'); within(b['#openBtn'].r, 1046, 12, '#openBtn right');
  within(b['#panel'].l, 0, 0.5, '#panel left'); within(b['#panel'].r, 336, 0.5, '#panel right');
  within(b['#panel'].t, 64, 0.5, '#panel top'); within(b['#panel'].b, 800, 0.5, '#panel bottom');
  // stage bar, left to right
  expect.soft(t.cmpLabel).toBe('Compare');
  within(b['#cmp'].l, 356, 4, '#cmp left edge');
  const bar = ['#cmp', '#undo', '#redo', '#barPreview legend', '#zoomSeg'];
  for (let i = 1; i < bar.length; i++) expect.soft(b[bar[i - 1]].r, `${bar[i - 1]} before ${bar[i]}`).toBeLessThanOrEqual(b[bar[i]].l + 0.5);
  for (const s of ['#undo', '#redo']) { within(b[s].w, 44, 0.5, `${s} width`); within(b[s].h, 44, 0.5, `${s} height`); }
  expect.soft(t.legend).toBe('View');
  expect.soft(t.zoom).toEqual(['Fit (200%)', '100%', '200%', '400%']);
  expect.soft(t.zoomChecked).toBe('fit');
  within(b['#zoomSeg'].r, 1260, 4, '#zoomSeg right edge');
  within(b['#wellWrap'].l, 356, 4, '#wellWrap left'); within(b['#wellWrap'].r, 1260, 4, '#wellWrap right');
  within(b['#wellWrap'].t, 124, 4, '#wellWrap top'); within(b['#wellWrap'].b, 754, 4, '#wellWrap bottom');
  within(b['#cvOut'].l, 488, 2, '#cvOut x'); within(b['#cvOut'].t, 199, 2, '#cvOut y');
  within(b['#cvOut'].w, 640, 2, '#cvOut width'); within(b['#cvOut'].h, 480, 2, '#cvOut height');
  // Compare: ORIGINAL top-left, DITHERED top-right, split line and round knob at 50% of the print width
  const e = b['#easel'], mid = e.l + e.w / 2;
  for (const [s, left] of [['.etag.l', true], ['.etag.r', false]]) {
    const r = b[s];
    expect.soft(r && r.w > 0, `${s} shown`).toBe(true);
    if (!r) continue;
    expect.soft((r.l + r.r) / 2 < mid, `${s} in the ${left ? 'left' : 'right'} half`).toBe(left);
    expect.soft(r.t >= e.t && r.b <= e.t + e.h / 4, `${s} at the top`).toBe(true);
  }
  expect.soft(await page.locator('.etag.l').textContent()).toBe('ORIGINAL');
  expect.soft(await page.locator('.etag.r').textContent()).toBe('DITHERED');
  within((b['.split'].l + b['.split'].r) / 2, mid, 1, 'split line at 50%');
  within((b['.knob'].l + b['.knob'].r) / 2, mid, 1, 'knob at 50%');
  within(b['.knob'].w, b['.knob'].h, 0.5, 'knob is round (w = h)');
  expect.soft(t.knobRadius, 'knob is round').toBe('50%');
  expect.soft(t.status).toMatch(/^developed in \d+ ms · 320 × 240 print, shown at 200% · 2 colours · Floyd–Steinberg, linear light$/);
});

test.describe('1280×1400 (whole panel visible)', () => {
  test.use({ viewport: { width: 1280, height: 1400 } });
  test('VIS-002 P: full panel, section order and contents', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    await dd.contrast.focus();
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
    await page.locator('#fine summary').click();
    await expect(dd.fine).toHaveAttribute('open', '');
    await newPrint(dd, /Floyd–Steinberg/);
    await expect(page.locator('#photoSw i'), 'From this photo strip filled once the print develops').not.toHaveCount(0);
    const p = await page.evaluate(() => {
      const $ = (s) => document.querySelector(s), R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      const cs = (el) => getComputedStyle(el);
      const heads = ['#h-photo', '#sec-width legend', '#sec-method legend', '#sec-palette legend', '#h-exp', '#fine summary'].map((s) => {
        const el = $(s), i = el.querySelector('i');
        return { num: i.textContent, numFont: cs(i).fontFamily, numColor: cs(i).color, word: el.innerText.replace(/^\s*\d+\s*/, '').trim(), t: R(el).t };
      });
      const tiles = (sel) => [...document.querySelectorAll(`${sel} label.t`)].map((t) => ({
        n: t.querySelector('.n').textContent.trim(), d: t.querySelector('.d')?.textContent.trim(), r: R(t), checked: t.querySelector('input').checked,
        sw: [...t.querySelectorAll('.sw i')].map((i) => cs(i).backgroundColor), plus: t.querySelector('.n use')?.getAttribute('href') ?? null, border: cs(t).borderTopStyle,
        swShown: t.querySelector('.sw') ? R(t.querySelector('.sw')).w > 0 : false,
      }));
      const opt = (id) => { const row = $(id).closest('.opt'); return { main: row.querySelector('.ol').firstChild.textContent.trim(), hint: row.querySelector('.oh').textContent.trim(), on: $(id).checked }; };
      return {
        heads,
        thumb: R($('#thumb')), name: $('#pName').textContent, dims: $('#pDims').textContent, change: R($('#changeBtn')),
        widths: [...document.querySelectorAll('#widthSeg label')].map((l) => l.textContent.trim()), width: $('input[name=width]:checked')?.value, readout: $('#readout').textContent,
        methods: tiles('#methodTiles'), palettes: tiles('#paletteTiles'),
        strength: { label: $('label[for=strength]').textContent, out: $('#strength-out').textContent, t: R($('#strengthRow')).t, shown: !$('#strengthRow').hidden },
        exp: { b: $('#brightness-out').textContent, c: $('#contrast-out').textContent, m: $('#midtones-out').textContent, reset: $('#expReset').hidden ? null : { r: R($('#expReset')), text: $('#expReset').textContent.trim() }, head: R($('#h-exp')) },
        fine: { open: $('#fine').open, linear: opt('#optLinear'), serp: opt('#optSerp'), matchLbl: $('#matchLbl').firstChild.textContent.trim(), match: [...document.querySelectorAll('input[name=match]')].map((r) => [r.closest('label').textContent.trim(), r.checked]) },
      };
    });
    // sections, top to bottom, with mono red numbers
    expect.soft(p.heads.map((h) => `${h.num} ${h.word}`)).toEqual(['01 PHOTO', '02 PRINT WIDTH', '03 METHOD', '04 PALETTE', '05 EXPOSURE', '06 FINE-TUNE']);
    for (let i = 1; i < p.heads.length; i++) expect.soft(p.heads[i].t, `section ${i + 1} below section ${i}`).toBeGreaterThan(p.heads[i - 1].t);
    for (const h of p.heads) { expect.soft(h.numFont, `${h.num} in IBM Plex Mono`).toMatch(/^"?IBM Plex Mono/); expect.soft(h.numColor, `${h.num} red`).toBe(css(RED)); }
    // 01 Photo
    within(p.thumb.w, 64, 0.5, 'thumbnail width'); within(p.thumb.h, 48, 0.5, 'thumbnail height');
    expect.soft(p.name).toBe('Harbour (sample)');
    expect.soft(p.dims).toBe('1024 × 768 px');
    within(p.change.w, 44, 0.5, '#changeBtn width'); within(p.change.h, 44, 0.5, '#changeBtn height');
    await expect.soft(page.locator('#changeBtn')).toHaveAccessibleName('Change photo');
    // 02 Print width
    expect.soft(p.widths).toEqual(['128', '256', '320', '480', '640']);
    expect.soft(p.width).toBe('320');
    expect.soft(p.readout).toBe('1024 × 768 photo → 320 × 240 print');
    // 03 Method: 2 columns, in order, Floyd–Steinberg selected, then Strength
    expect.soft(p.methods.map((m) => [m.n, m.d])).toEqual([['Threshold', 'flat, no grain'], ['Bayer 4×4', 'cross-hatch, visible steps'], ['Bayer 8×8', 'cross-hatch, smoother tones'],
      ['Blue noise', 'even grain'], ['Floyd–Steinberg', 'fine detail, natural'], ['Atkinson', 'crisp, high contrast']]);
    expect.soft(p.methods.filter((m) => m.checked).map((m) => m.n)).toEqual(['Floyd–Steinberg']);
    const grid2 = (ts, what) => ts.forEach((m, i) => {
      within(m.r.l, ts[i % 2].r.l, 0.5, `${what} ${i + 1} column`);
      within(m.r.t, ts[i - (i % 2)].r.t, 0.5, `${what} ${i + 1} row`);
      if (i % 2) expect.soft(m.r.l, `${what} ${i + 1} in the second column`).toBeGreaterThan(ts[i - 1].r.r - 0.5);
      if (i >= 2) expect.soft(m.r.t, `${what} ${i + 1} below the row above`).toBeGreaterThanOrEqual(ts[i - 2].r.b - 0.5);
    });
    grid2(p.methods, 'method tile');
    expect.soft(p.strength.label).toBe('Strength');
    expect.soft(p.strength.out).toBe('100%');
    expect.soft(p.strength.t, 'Strength under the tiles').toBeGreaterThanOrEqual(p.methods[5].r.b);
    // 04 Palette
    const pal = p.palettes;
    expect.soft(pal.map((x) => x.n)).toEqual(['1-bit', 'Silver 4', 'Sepia 4', 'Pocket green', 'Retro 16', 'Custom', 'From this photo']);
    expect.soft(pal[0].sw).toEqual([css([14, 13, 12]), css([244, 241, 234])]);
    expect.soft(pal.slice(1, 4).map((x) => x.sw.length)).toEqual([4, 4, 4]);
    expect.soft(pal[4].sw.length).toBe(16);
    expect.soft(pal[0].checked, '1-bit selected').toBe(true);
    expect.soft(pal[5].plus, 'Custom has a plus icon').toBe('#i-plus');
    expect.soft(pal[5].border, 'Custom has a dashed border').toBe('dashed');
    grid2(pal.slice(0, 6), 'palette tile');
    within(pal[6].r.l, pal[0].r.l, 0.5, 'From this photo left (spans both columns)');
    within(pal[6].r.r, pal[1].r.r, 0.5, 'From this photo right (spans both columns)');
    expect.soft(pal[6].sw.length, 'From this photo strip filled').toBeGreaterThan(0);
    // 05 Exposure
    expect.soft([p.exp.b, p.exp.c, p.exp.m]).toEqual(['0', '+12', '0']);
    expect.soft(p.exp.reset?.text, 'Reset shown').toBe('Reset');
    if (p.exp.reset) expect.soft(p.exp.reset.r.t < p.exp.head.b && p.exp.reset.r.b > p.exp.head.t, 'Reset on the label row').toBe(true);
    // 06 Fine-tune
    expect.soft(p.fine.open).toBe(true);
    expect.soft(p.fine.linear).toEqual({ main: 'Dither in linear light', hint: 'mixes dots the way light mixes', on: true });
    expect.soft(p.fine.matchLbl).toBe('Colour match');
    expect.soft(p.fine.match).toEqual([['RGB', false], ['Perceptual', true]]);
    expect.soft(p.fine.serp).toEqual({ main: 'Alternate row direction', hint: 'reduces diagonal streaks', on: true });
    // double-click resets Contrast; Threshold hides Strength; Fine-tune is closed after a reload
    await dd.contrast.dblclick();
    await expect.soft(page.locator('#contrast-out')).toHaveText('0');
    await expect.soft(page.locator('#expReset')).toBeHidden();
    await dd.choose('method', 'threshold');
    await expect.soft(page.locator('#strengthRow')).toBeHidden();
    await page.reload();
    await page.evaluate(() => document.fonts.ready);
    await dd.sample('harbour');
    expect.soft(await dd.fine.getAttribute('open'), '#fine closed after reload').toBeNull();
  });
});

/** #viewSet label looks: text colour (with opacity applied) against the rendered background behind it. */
async function viewLabelLooks(page) {
  const info = await page.evaluate(() => [...document.querySelectorAll('#viewSet label')].map((l) => {
    let op = 1;
    for (let e = l; e; e = e.parentElement) op *= +getComputedStyle(e).opacity;
    const r = l.getBoundingClientRect();
    return { text: l.textContent.trim(), color: getComputedStyle(l).color, op, l: r.left, t: r.top };
  }));
  await page.mouse.move(1, 790);
  const img = await shot(page, { x: 0, y: 0, width: 1280, height: 64 }, 'css');
  return info.map((x) => {
    const bg = img.px(Math.round(x.l + 3), Math.round(x.t + 3)), c = nums(x.color), fg = mix(bg, c.slice(0, 3), (c[3] ?? 1) * x.op);
    return { ...x, bg, fg, contrast: contrast(fg, bg) };
  });
}

test('VIS-003 Board D2: empty state with the inline HEIC error', async ({ page, dd }) => {
  await dd.goto();
  await dd.openFile(heic());
  await expect(dd.dropErr).toBeVisible();
  const d = await page.evaluate(() => {
    const $ = (s) => document.querySelector(s), R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const cs = (el) => getComputedStyle(el), well = $('#well'), wc = cs(well), wr = well.getBoundingClientRect();
    const frames = [...document.querySelectorAll('#strip .fr')].map((f) => {
      const c = f.querySelector('canvas'), px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, set = new Set();
      for (let i = 0; i < px.length; i += 4) set.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
      return { canvas: R(c), caption: R(f.querySelector('span')), name: f.querySelector('span').textContent, colours: set.size };
    });
    return {
      drop: R($('#drop')), dropBorder: cs($('#drop')).borderTopStyle,
      wellBox: { l: wr.left + well.clientLeft + parseFloat(wc.paddingLeft), r: wr.left + well.clientLeft + well.clientWidth - parseFloat(wc.paddingRight), t: wr.top + well.clientTop + parseFloat(wc.paddingTop), b: wr.top + well.clientTop + well.clientHeight - parseFloat(wc.paddingBottom) },
      wellScroll: [well.scrollHeight, well.clientHeight],
      order: ['#drop .enlarger', '#drop h2', '#drop .grp > p', '#dropErr', '#dropOpen', '#drop .lead', '#strip', '#drop .privacy'].map((s) => [s, R($(s))]),
      paste: R($('#dropPaste')),
      h2: { font: cs($('#drop h2')).fontFamily, transform: cs($('#drop h2')).textTransform },
      errBold: { text: $('#dropErr p b')?.textContent, weight: $('#dropErr p b') ? cs($('#dropErr p b')).fontWeight : null },
      errIcon: { href: $('#dropErr > svg use')?.getAttribute('href'), color: cs($('#dropErr > svg')).color },
      dismiss: R($('#dropErr button')),
      openBg: cs($('#dropOpen')).backgroundColor,
      frames,
      lock: $('#drop .privacy use')?.getAttribute('href'),
      exportBtn: { bg: cs($('#exportBtn')).backgroundColor, disabled: $('#exportBtn').disabled },
      views: [...document.querySelectorAll('input[name=view]')].map((r) => { const before = document.activeElement; r.focus(); return { value: r.value, disabled: r.matches(':disabled'), checked: r.checked, focusUnchanged: document.activeElement === before }; }),
      hint: { shown: !$('#photoHint').hidden && R($('#photoHint')).h > 0 },
      secs: ['#sec-photo', '#sec-width', '#sec-method', '#sec-palette', '#sec-exposure'].map((s) => [s, +cs($(s)).opacity]),
    };
  });
  within(d.drop.w, 780, 4, '#drop width');
  within((d.drop.l + d.drop.r) / 2, (d.wellBox.l + d.wellBox.r) / 2, 1, '#drop centred horizontally in the well');
  within((d.drop.t + d.drop.b) / 2, (d.wellBox.t + d.wellBox.b) / 2, 1, `#drop centred vertically in the well (drop ${d.drop.h.toFixed(0)} tall, well content ${(d.wellBox.b - d.wellBox.t).toFixed(0)})`);
  expect.soft(d.dropBorder, 'dashed drop border').toBe('dashed');
  for (let i = 1; i < d.order.length; i++) expect.soft(d.order[i][1].t, `${d.order[i][0]} below ${d.order[i - 1][0]}`).toBeGreaterThanOrEqual(d.order[i - 1][1].b - 0.5);
  expect.soft(d.h2.font).toMatch(/^"?Big Shoulders Stencil/);
  expect.soft(d.h2.transform).toBe('uppercase');
  expect.soft(d.errBold.text, 'first sentence bold').toBe("Couldn't read “IMG_2041.HEIC”.");
  expect.soft(+d.errBold.weight, 'first sentence weight').toBeGreaterThanOrEqual(600);
  expect.soft(d.errIcon.href).toBe('#i-alert');
  expect.soft(d.errIcon.color, 'red alert icon').toBe(css(RED));
  within(d.dismiss.w, 44, 0.5, 'Dismiss width'); within(d.dismiss.h, 44, 0.5, 'Dismiss height');
  await expect.soft(page.locator('#dropErr button')).toHaveAccessibleName('Dismiss');
  expect.soft(d.openBg, '#dropOpen solid red').toBe(css(RED));
  expect.soft(d.order[4][1].r, '#dropOpen left of #dropPaste').toBeLessThanOrEqual(d.paste.l + 0.5);
  expect.soft(d.order[4][1].t < d.paste.b && d.order[4][1].b > d.paste.t, '#dropOpen and #dropPaste on one row').toBe(true);
  expect.soft(d.frames.map((f) => f.name)).toEqual(['Harbour', 'Test chart', 'Gradient', 'Fern']);
  for (const f of d.frames) {
    within(f.canvas.w, 112, 4, `${f.name} frame width`); within(f.canvas.h, 84, 4, `${f.name} frame height`);
    expect.soft(f.colours, `${f.name} frame in colour (distinct colours)`).toBeGreaterThan(16);
    expect.soft(f.caption.t, `${f.name} captioned below`).toBeGreaterThanOrEqual(f.canvas.b - 0.5);
  }
  expect.soft(d.lock, 'privacy line lock icon').toBe('#i-lock');
  expect.soft(d.exportBtn.disabled, '#exportBtn greyed').toBe(true);
  expect.soft(d.exportBtn.bg, '#exportBtn has no red fill').not.toBe(css(RED));
  // Q1: the view switch is disabled until a photo is open, Preview checked, focus() does nothing, labels drawn dim
  expect.soft(d.views).toEqual([{ value: 'preview', disabled: true, checked: true, focusUnchanged: true }, { value: 'sheet', disabled: true, checked: false, focusUnchanged: true }]);
  expect.soft(d.hint.shown, '01 Photo hint shown').toBe(true);
  expect.soft(d.secs[0][1], '#sec-photo not dimmed').toBe(1);
  for (const [s, o] of d.secs.slice(1)) expect.soft(o, `${s} dimmed`).toBeLessThan(1);
  const before = await viewLabelLooks(page);
  await dd.sample('harbour');
  const after = await viewLabelLooks(page);
  const views = await page.evaluate(() => [...document.querySelectorAll('input[name=view]')].map((r) => ({ value: r.value, disabled: r.matches(':disabled'), checked: r.checked })));
  expect.soft(views).toEqual([{ value: 'preview', disabled: false, checked: true }, { value: 'sheet', disabled: false, checked: false }]);
  for (let i = 0; i < before.length; i++) expect.soft(before[i].contrast, `"${before[i].text}" drawn dim: contrast ${before[i].contrast.toFixed(2)} before vs ${after[i].contrast.toFixed(2)} after a photo`).toBeLessThan(after[i].contrast);
});

test('VIS-004 Board D3: contact sheet, Detail 200%', async ({ page, dd }) => {
  await page.addInitScript(KEEP_REPLIES);
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('view', 'sheet');
  await expect(dd.status).toHaveText(/sheet developed in/);
  const s = await page.evaluate(() => {
    const $ = (q) => document.querySelector(q), R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const well = $('#well'), wc = getComputedStyle(well), wr = well.getBoundingClientRect();
    const cells = [...document.querySelectorAll('#csheet .cell')].map((c) => {
      const cv = c.querySelector('canvas'), em = c.querySelector('em');
      return {
        r: R(c), name: c.querySelector('.cn span').innerText.trim(), ms: c.querySelector('.ms').textContent, edge: [...c.querySelectorAll('.edge span')].map((x) => x.textContent),
        backing: [cv.width, cv.height], cssSize: [R(cv).w, R(cv).h], emColor: getComputedStyle(em).color, emShown: !em.hidden && em.getClientRects().length > 0,
        grease: getComputedStyle(c.querySelector('.grease')).display !== 'none',
      };
    });
    const px = [...document.querySelectorAll('#csheet canvas')].map((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data);
    const differ = [];
    for (let i = 0; i < px.length; i++) for (let j = i + 1; j < px.length; j++) {
      let n = 0;
      for (let k = 0; k < px[i].length; k += 4) if (px[i][k] !== px[j][k] || px[i][k + 1] !== px[j][k + 1] || px[i][k + 2] !== px[j][k + 2]) n++;
      differ.push([i, j, n]);
    }
    return {
      view: $('input[name=view]:checked')?.value, barText: $('#barSheet > .vlabel').textContent, modes: [...document.querySelectorAll('#sheetModeSeg label')].map((l) => l.textContent.trim()),
      mode: $('input[name=sheetMode]:checked')?.value, cells, differ, sheet: R($('#csheet')),
      content: { l: wr.left + well.clientLeft + parseFloat(wc.paddingLeft), r: wr.left + well.clientLeft + well.clientWidth - parseFloat(wc.paddingRight) },
    };
  });
  expect.soft(s.view).toBe('sheet');
  expect.soft(s.barText).toBe('One photo, six methods. Same palette, width and exposure.');
  expect.soft(s.modes).toEqual(['Whole frame', 'Detail 200%']);
  expect.soft(s.mode).toBe('detail');
  expect.soft(s.cells.length).toBe(6);
  const names = ['Threshold', 'Bayer 4×4', 'Bayer 8×8', 'Blue noise', 'Floyd–Steinberg', 'Atkinson'];
  expect.soft(s.cells.map((c) => c.name)).toEqual(names.map((n) => (n === 'Floyd–Steinberg' ? 'Floyd–Steinberg · chosen' : n)));
  s.cells.forEach((c, i) => {
    expect.soft(c.edge, `cell ${i + 1} edge`).toEqual([`▸ 0${i + 1}`, 'SAFETY FILM']);
    expect.soft(c.backing, `${names[i]} backing`).toEqual([128, 96]);
    within(c.cssSize[0], 256, LU, `${names[i]} CSS width`); within(c.cssSize[1], 192, LU, `${names[i]} CSS height`);
    expect.soft(c.ms, `${names[i]} caption time`).toMatch(/^\d+ ms$/);
    expect.soft(c.grease, `${names[i]} grease ring`).toBe(names[i] === 'Floyd–Steinberg');
    within(c.r.l, s.cells[i % 3].r.l, 0.5, `${names[i]} column`);
    within(c.r.t, s.cells[i - (i % 3)].r.t, 0.5, `${names[i]} row`);
  });
  expect.soft(s.cells[3].r.t, 'two rows').toBeGreaterThan(s.cells[0].r.b - 0.5);
  expect.soft(s.cells[4].emColor, '"· chosen" in red').toBe(css(RED));
  within(s.cells[1].r.l - s.cells[0].r.l, 278, 4, 'column pitch');
  within(s.sheet.l - s.content.l, s.content.r - s.sheet.r, 1, 'sheet centred (left gap vs right gap)');
  for (const [i, j, n] of s.differ) expect.soft(n, `${names[i]} and ${names[j]} crops differ`).toBeGreaterThan(0);
});

test('VIS-005 (A) Board D4: export popover', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.cmp.click();
  await dd.exportBtn.click();
  await expect(dd.exportDlg).toBeVisible();
  await expect(dd.expInfo).not.toContainText('measuring');
  await settle(page, '#saveBtn'); // Save fades in from disabled once the size is known
  const x = await page.evaluate(() => {
    const $ = (q) => document.querySelector(q), R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const dlg = $('#exportDlg'), arrow = getComputedStyle(dlg, '::before'), dr = R(dlg);
    return {
      open: dlg.open, modal: dlg.matches(':modal'), expanded: $('#exportBtn').getAttribute('aria-expanded'), r: dr, btn: R($('#exportBtn')),
      arrowTip: arrow.content === 'none' ? null : dr.r - parseFloat(getComputedStyle(dlg).borderRightWidth) - parseFloat(arrow.right) - parseFloat(arrow.width) / 2,
      order: ['#expTitle', '#exportDlg legend', '#scaleSeg', '#scaleOut', '#expInfo', 'label[for=fname]', '#exportDlg .field', '#saveBtn', '#copyBtn', '#exportDlg .note'].map((q) => [q, R($(q))]),
      close: R($('#expClose')), h2: { text: $('#expTitle').textContent, font: getComputedStyle($('#expTitle')).fontFamily },
      legend: $('#exportDlg legend').textContent, scales: [...document.querySelectorAll('#scaleSeg label')].map((l) => [l.textContent.trim(), l.querySelector('input').checked, R(l)]),
      outs: [...document.querySelectorAll('#scaleOut span')].map((sp) => [sp.textContent, getComputedStyle(sp).color, R(sp)]),
      info: $('#expInfo').textContent, fieldLabel: $('label[for=fname]').textContent, suf: { text: $('.field .suf').textContent, inInput: $('#fname').contains($('.field .suf')), r: R($('.field .suf')) }, fname: R($('#fname')),
      save: { text: $('#saveBtn').textContent.trim(), bg: getComputedStyle($('#saveBtn')).backgroundColor, icon: $('#saveBtn use')?.getAttribute('href') },
      copy: $('#copyBtn').textContent.trim(), note: { text: $('#exportDlg .note').textContent.trim(), icon: $('#exportDlg .note use')?.getAttribute('href') },
      focusInside: dlg.contains(document.activeElement),
    };
  });
  expect.soft(x.open).toBe(true);
  expect.soft(x.modal, 'popover, not :modal').toBe(false);
  expect.soft(x.expanded).toBe('true');
  within(x.r.w, 380, 1, 'popover width');
  // top edge y 73 (plan v1.1): board D4's 2 px #a8574c border is rows 73–74 at x 900, 1000 and 1180, row 72 is
  // background; the Export button spans rows 10–53 on D1 and D4 alike, so the frames align.
  within(x.r.t, 73, 8, 'popover top (board D4: 73)');
  within(x.r.r, 1206, 8, 'popover right edge (Export button right edge)');
  expect.soft(x.arrowTip, 'arrow shown').not.toBeNull();
  within(x.arrowTip ?? 0, 1131, 6, 'arrow tip x (under the Export button)');
  for (let i = 1; i < x.order.length; i++) expect.soft(x.order[i][1].t, `${x.order[i][0]} below ${x.order[i - 1][0]}`).toBeGreaterThanOrEqual(x.order[i - 1][1].b - 0.5);
  expect.soft(x.h2.text).toBe('Export PNG');
  expect.soft(x.h2.font).toMatch(/^"?Big Shoulders Stencil/);
  expect.soft(x.close.l, 'Close right of the title').toBeGreaterThan(x.order[0][1].r);
  expect.soft(x.close.t < x.order[0][1].b && x.close.b > x.order[0][1].t, 'Close on the title row').toBe(true);
  await expect.soft(page.locator('#expClose')).toHaveAccessibleName('Close');
  expect.soft(x.legend).toBe('Scale · hard pixel edges, no smoothing');
  expect.soft(x.scales.map(([t, c]) => [t, c])).toEqual([['×1', false], ['×2', false], ['×4', true], ['×8', false]]);
  expect.soft(x.outs.map((o) => o[0])).toEqual(['320×240', '640×480', '1280×960', '2560×1920']);
  x.outs.forEach((o, i) => expect.soft((o[2].l + o[2].r) / 2 >= x.scales[i][2].l && (o[2].l + o[2].r) / 2 <= x.scales[i][2].r, `${o[0]} under its option`).toBe(true));
  expect.soft(x.outs.filter((o, i) => i !== 2 && o[1] === x.outs[2][1]).length, '1280×960 highlighted (its colour differs)').toBe(0);
  expect.soft(x.info).toBe('2 colours · 1-bit indexed PNG · 8 KB');
  expect.soft(x.fieldLabel).toBe('File name');
  expect.soft(x.suf.text).toBe('.png');
  expect.soft(x.suf.inInput, '.png outside the input').toBe(false);
  expect.soft(x.suf.r.l, '.png right of the input').toBeGreaterThanOrEqual(x.fname.r - 1);
  expect.soft(x.save).toEqual({ text: 'Save PNG', bg: css(RED), icon: '#i-down' });
  expect.soft(x.copy).toBe('Copy image');
  expect.soft(x.note).toEqual({ text: 'Nothing is uploaded.', icon: '#i-lock' });
  expect.soft(x.focusInside, 'focus inside the popover').toBe(true);
});

test('VIS-005 (B) Board D4: export file name from a 48 MP photo @big', async ({ page, dd }) => {
  test.skip(!bigOk(), 'rule 5: needs more than 2.5 GB free');
  test.setTimeout(120_000);
  await dd.goto();
  await dd.sample('harbour');
  await dd.exportBtn.click();
  await expect(dd.exportDlg).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dd.exportDlg).toBeHidden();
  await dd.openFile(payload('big-8064x6048.jpg', 'harbour-dusk.jpg', 'image/jpeg'));
  await expect(page.locator('#pName')).toHaveAttribute('title', 'harbour-dusk.jpg', { timeout: 60_000 });
  await dd.developed(60_000);
  await dd.exportBtn.click();
  await expect(dd.fname).toHaveValue('harbour-dusk-dithered');
});

/** VIS-006 fallback ("held worker", §8 R3): while __slow.hold is set, the worker's progress messages arrive 200 ms late
 *  (after the 150 ms progress threshold, so the bar shows their real P) and render replies wait for a release. */
const SLOW_WORKER = () => {
  const Real = window.Worker;
  window.__slow = { hold: false, held: [] };
  window.Worker = class extends Real {
    set onmessage(fn) {
      super.onmessage = (ev) => {
        const t = ev.data?.type, deliver = () => fn.call(this, ev);
        if (window.__slow.hold && t === 'progress') setTimeout(deliver, 200);
        else if (window.__slow.hold && t === 'render') window.__slow.held.push(deliver);
        else deliver();
      };
    }
  };
};

/** Sample the Export button, progress bar, status and print every 16 ms (VIS-006 step 2). */
const SAMPLER_START = () => {
  const $ = (id) => document.getElementById(id);
  window.__samples = [];
  clearInterval(window.__sampler);
  window.__sampler = setInterval(() => {
    const btn = $('exportBtn'), bar = $('progress'), fill = bar.querySelector('b'), aft = getComputedStyle(btn, '::after');
    const br = btn.getBoundingClientRect(), pr = bar.getBoundingClientRect(), fr = fill.getBoundingClientRect();
    window.__samples.push({
      busy: !bar.hidden, btnText: btn.textContent.trim(), btnIcon: btn.querySelector('use')?.getAttribute('href'), btnBg: getComputedStyle(btn).backgroundColor, btnW: br.width, btnB: br.bottom,
      aft: { content: aft.content, w: parseFloat(aft.width), h: parseFloat(aft.height), bg: aft.backgroundColor, bottom: aft.bottom },
      barH: pr.height, barW: pr.width, fillW: fr.width, fillBg: getComputedStyle(fill).backgroundColor, now: bar.getAttribute('aria-valuenow'),
      status: $('status').textContent, opacity: +getComputedStyle($('cvOut')).opacity,
    });
  }, 16);
};
const SAMPLER_STOP = () => { clearInterval(window.__sampler); return window.__samples; };

test('VIS-006 Board S: Export button rest, developing and Saved looks', async ({ page, dd }) => {
  test.setTimeout(120_000);
  await page.addInitScript(SLOW_WORKER); // only used if CPU throttling never makes the job slow (see below)
  await dd.goto();
  await dd.sample('harbour');
  await dd.choose('width', 640);
  await newPrint(dd, /640 × 480/);
  await dd.choose('palette', 'retro16');
  await newPrint(dd, /Retro 16/);
  // (1) at rest, once the button has finished its transitions (read mid-fade it is rgb(254, 90, 74))
  await settle(page, '#exportBtn');
  const rest = await dd.exportBtn.evaluate((b) => ({ bg: getComputedStyle(b).backgroundColor, color: getComputedStyle(b).color, text: b.textContent.trim(), icon: b.querySelector('use')?.getAttribute('href') }));
  expect.soft(rest).toEqual({ bg: css(RED), color: css(INK), text: 'Export PNG', icon: '#i-down' });
  // (2) developing: throttle 6 (20 if #progress never shows), Ctrl+Z with focus on Export, sample every 16 ms
  const cdp = await page.context().newCDPSession(page);
  let samples = [], rate = 0;
  for (rate of [6, 20]) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    await page.evaluate(SAMPLER_START);
    await dd.exportBtn.focus();
    await page.keyboard.press('Control+Z');
    await newPrint(dd, /1-bit/);
    samples = await page.evaluate(SAMPLER_STOP);
    if (samples.some((x) => x.busy)) break;
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await page.keyboard.press('Control+Shift+Z');
    await newPrint(dd, /Retro 16/);
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  let how = `CPU rate ${rate}`;
  if (!samples.some((x) => x.busy)) {
    // env: CDP CPU throttling slows the page's main thread but not the worker thread, so this render never passes
    // the 150 ms progress threshold. Hold the render reply instead (§8 R3, the plan's "held worker").
    how = 'held worker: progress delivered after 150 ms, render reply held (CPU throttling does not reach the worker)';
    await page.evaluate(() => { window.__slow.hold = true; });
    await page.evaluate(SAMPLER_START);
    await dd.exportBtn.focus();
    await page.keyboard.press('Control+Z');
    await expect(dd.progress).toBeVisible();
    await expect.poll(() => page.evaluate(() => +getComputedStyle(document.getElementById('cvOut')).opacity)).toBeLessThan(0.551);
    await expect.poll(() => page.evaluate(() => window.__samples.filter((x) => x.busy).length)).toBeGreaterThan(30);
    await page.evaluate(() => { window.__slow.hold = false; for (const f of window.__slow.held.splice(0)) f(); });
    await newPrint(dd, /1-bit/);
    samples = await page.evaluate(SAMPLER_STOP);
  }
  const busy = samples.filter((x) => x.busy);
  test.info().annotations.push({ type: 'samples', description: `${how}: ${busy.length} busy of ${samples.length} samples; P seen ${[...new Set(busy.map((x) => x.btnText))].join(' | ')}` });
  expect(busy.length, `#progress showed while developing (${how})`).toBeGreaterThan(0);
  const bad = (what, f) => { const b = busy.filter((x) => !f(x)); expect.soft(b.length, `${what}; first bad sample: ${JSON.stringify(b[0])}`).toBe(0); };
  bad('busy Export shows a timer icon', (x) => x.btnIcon === '#i-timer');
  bad('busy Export background not red', (x) => x.btnBg !== css(RED));
  bad('busy Export has a 3 px amber bar on its bottom edge', (x) => x.aft.content !== 'none' && Math.abs(x.aft.h - 3) < 0.01 && x.aft.bg === css(AMBER) && x.aft.bottom === '0px');
  bad('busy Export bar width / button width = P/100 ±0.03', (x) => { const p = nums(x.btnText.match(/(\d+)%/)?.[1] ?? NaN)[0]; return Math.abs(x.aft.w / x.btnW - p / 100) <= 0.03; });
  bad('#progress 4 px tall', (x) => Math.abs(x.barH - 4) < 0.01);
  bad('#progress fill amber', (x) => x.fillBg === css(AMBER));
  bad('#progress fill width / bar width = aria-valuenow/100 ±0.02', (x) => x.now !== null && Math.abs(x.fillW / x.barW - +x.now / 100) <= 0.02);
  bad('#status while developing', (x) => /^Developing… \d{1,3}% · 640 × 480 print · (1-bit|Retro 16)$/.test(x.status));
  expect.soft(busy.some((x) => Math.abs(x.opacity - 0.55) < 0.005), `#cvOut opacity 0.55 while developing (seen ${[...new Set(busy.map((x) => x.opacity.toFixed(3)))].join(', ')})`).toBe(true);
  // (3) Saved
  await dd.exportBtn.click();
  await expect(dd.expInfo).toHaveText(/KB/);
  const [download] = await Promise.all([page.waitForEvent('download'), dd.saveBtn.click()]);
  await page.waitForTimeout(100); // the plan reads the button at 100 ms
  const saved = await dd.saveBtn.evaluate((b) => { const cs = getComputedStyle(b); return { text: b.textContent.trim(), icon: b.querySelector('use')?.getAttribute('href'), bw: cs.borderTopWidth, bc: cs.borderTopColor, color: cs.color, bg: cs.backgroundColor, hovered: b.matches(':hover') }; });
  expect.soft(download.suggestedFilename()).toMatch(/\.png$/);
  expect.soft(saved.text).toBe('Saved');
  expect.soft(saved.icon).toBe('#i-check');
  expect.soft(saved.bw).toBe('2px');
  const amber = (c) => near(nums(c), AMBER, 2) && (nums(c)[3] ?? 1) >= 0.99; // ±2 per channel: a transition 99.6% done at 100 ms
  expect.soft(amber(saved.bc), `amber border (${saved.bc})`).toBe(true);
  expect.soft(amber(saved.color), `amber text (${saved.color})`).toBe(true);
  expect.soft(nums(saved.bg)[3] === 0 || !/^rgba?\(255, (90|112), (74|98)/.test(saved.bg), `no red fill (background ${saved.bg}, pointer over it: ${saved.hovered})`).toBe(true);
});

test('VIS-007 Board S: error and success toasts', async ({ page, dd }) => {
  test.setTimeout(90_000);
  const big = tooLargeFile();
  await dd.goto();
  await dd.sample('harbour');
  await tabTo(page, dd.helpBtn);
  await dd.openFile(big);
  const toast = page.locator('.toast.err');
  await expect(toast).toBeVisible();
  const e = await toast.evaluate((t) => {
    const r = t.getBoundingClientRect(), cs = getComputedStyle(t), ic = t.querySelector(':scope > svg');
    return { role: t.getAttribute('role'), text: t.querySelector('p').textContent, bold: t.querySelector('p b')?.textContent, boldW: t.querySelector('p b') ? getComputedStyle(t.querySelector('p b')).fontWeight : null,
      bw: cs.borderTopWidth, bc: cs.borderTopColor, icon: ic?.querySelector('use')?.getAttribute('href'), iconColor: ic ? getComputedStyle(ic).color : null,
      inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
  });
  expect.soft(e.role).toBe('alert');
  expect.soft(e.text).toBe("Couldn't open IMG_7731.jpg. It's too large for this browser to decode. Try a smaller copy or a screenshot of it.");
  expect.soft(e.bold).toBe("Couldn't open IMG_7731.jpg.");
  expect.soft(+e.boldW).toBeGreaterThanOrEqual(600);
  expect.soft([e.bw, e.bc], '2 px red border').toEqual(['2px', css(RED)]);
  expect.soft([e.icon, e.iconColor], 'red alert icon').toEqual(['#i-alert', css(RED)]);
  expect.soft(e.inView, 'toast wholly inside the viewport').toBe(true);
  // (2) dismiss by keyboard: focus goes back to Help
  const dismiss = toast.locator('button');
  await tabTo(page, dismiss);
  await page.keyboard.press('Enter');
  await expect.soft(toast).toHaveCount(0);
  await expect.soft(dd.helpBtn).toBeFocused();
  // (3) success toast
  await dd.exportBtn.click();
  await expect(dd.expInfo).toHaveText(/KB/);
  await Promise.all([page.waitForEvent('download'), dd.saveBtn.click()]);
  const ok = page.locator('.toast.ok');
  await expect(ok).toBeVisible();
  const o = await ok.evaluate((t, red) => {
    const ic = t.querySelector(':scope > svg'), reds = [];
    for (const el of [t, ...t.querySelectorAll('*')]) {
      const cs = getComputedStyle(el);
      for (const p of ['color', 'backgroundColor', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'fill', 'stroke']) if (cs[p] === red && (p !== 'color' || el.textContent.trim() || el.tagName === 'svg')) reds.push(`${el.tagName}.${p}`);
    }
    return { icon: ic?.querySelector('use')?.getAttribute('href'), iconColor: ic ? getComputedStyle(ic).color : null, bw: getComputedStyle(t).borderTopWidth, bc: getComputedStyle(t).borderTopColor, reds };
  }, css(RED));
  expect.soft([o.icon, o.iconColor], 'amber check icon').toEqual(['#i-check', css(AMBER)]);
  expect.soft(o.bc, '--line-2 border').toBe(css(LINE2));
  expect.soft(o.reds, 'no red in the success toast').toEqual([]);
});

test('VIS-008 S: "Drop to replace" overlay', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  const print = () => page.evaluate(() => { const c = document.getElementById('cvOut'); return Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data.filter((_, i) => i % 97 === 0)).join(','); });
  const before = await print();
  const drag = (type) => page.evaluate((type) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(8)], 'harbour-dusk.jpg', { type: 'image/jpeg' }));
    window.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true }));
  }, type);
  await drag('dragenter');
  await expect(page.locator('#replace')).toBeVisible();
  const o = await page.evaluate(() => {
    const $ = (q) => document.querySelector(q), R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const inner = $('#replace > div'), cs = getComputedStyle(inner);
    return { rep: R($('#replace')), wrap: R($('#wellWrap')), inner: R(inner), border: [cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor], lines: inner.innerText.split('\n').map((x) => x.trim()).filter(Boolean),
      veil: getComputedStyle($('#replace')).backgroundColor, easel: R($('#easel')), printShown: !$('#easel').hidden };
  });
  for (const k of ['l', 't', 'r', 'b']) within(o.rep[k], o.wrap[k], 1, `#replace ${k} vs #wellWrap`);
  within((o.inner.l + o.inner.r) / 2, (o.rep.l + o.rep.r) / 2, 1, 'box centred (x)');
  within((o.inner.t + o.inner.b) / 2, (o.rep.t + o.rep.b) / 2, 1, 'box centred (y)');
  expect.soft(o.border).toEqual(['3px', 'dashed', css(AMBER)]);
  expect.soft(o.lines).toEqual(['Drop to replace', 'Harbour (sample)']);
  const veil = nums(o.veil);
  expect.soft(veil[3] > 0 && veil[3] < 1 && Math.max(...veil.slice(0, 3)) < 64, `a dark, see-through veil (${o.veil})`).toBe(true);
  // the print stays visible under the veil: its pixels still show more than one colour through it
  const img = await shot(page, { x: o.easel.l + 10, y: o.easel.t + o.easel.h * 0.6, width: Math.min(120, o.easel.w - 20), height: 40 }, 'css');
  const colours = new Set();
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) colours.add(img.px(x, y).join());
  expect.soft(o.printShown && colours.size > 1, `print visible under the veil (${colours.size} colours)`).toBe(true);
  await drag('dragleave');
  await expect.soft(page.locator('#replace')).toBeHidden();
  expect.soft(await print(), 'print unchanged').toBe(before);
});

/* ------------------------------------------------------------------ VIS-009 to VIS-013: phone board frames */

/** Hold the page in "Opening photo…" after the browser has decoded the image (the decode of a 48 MP photo blocks the
 *  page's main thread, so neither screenshots nor reads can run during it): like the plan's held worker (§8 R3). */
const HOLD_DECODE = () => {
  const real = HTMLImageElement.prototype.decode;
  window.__decode = { hold: false, release: null };
  HTMLImageElement.prototype.decode = function () {
    return real.call(this).then(() => window.__decode.hold && new Promise((r) => { window.__decode.release = r; }));
  };
};

test('VIS-009 M1: phone, opening a 48 MP photo over the previous print @phone @big', async ({ page, dd }) => {
  test.skip(!bigOk(), 'rule 5: needs more than 2.5 GB free');
  test.setTimeout(120_000);
  await page.addInitScript(HOLD_DECODE);
  await dd.goto();
  await dd.sample('harbour');
  await dd.cmpPh.click();
  await expect(dd.cmpPh).toHaveAttribute('aria-pressed', 'true');
  const pixels = () => page.evaluate(() => { const c = document.getElementById('cvOut'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 0; for (let i = 0; i < d.length; i++) h = (h * 31 + d[i]) | 0; return { w: c.width, h: c.height, hash: h }; });
  const before = await pixels();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  try {
    // env: the 48 MP decode blocks the main thread (a screenshot asked for at 99 ms came back at 1.7 s, after the open
    // had ended), so hold the open right after the decode, while it still shows "Opening photo…"
    await page.evaluate(() => { window.__decode.hold = true; });
    const opened = dd.openFile(F('big-8064x6048.jpg'));
    await expect.poll(() => dd.progress.isVisible(), { intervals: [16], timeout: 30_000 }).toBe(true);
    await expect.poll(() => page.evaluate(() => !!window.__decode.release), { timeout: 60_000 }).toBe(true);
    await expect(dd.progress).toBeVisible();
    await expect.poll(() => page.evaluate(() => +getComputedStyle(document.getElementById('cvOut')).opacity)).toBeLessThan(0.56);
    const s1 = await page.locator('#progress').screenshot({ scale: 'device' });
    await page.waitForTimeout(200); // the plan's two screenshots 200 ms apart
    const s2 = await page.locator('#progress').screenshot({ scale: 'device' });
    const m = await page.evaluate(() => {
      const $ = (q) => document.querySelector(q), R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      const ep = $('#exportPh'), aft = getComputedStyle(ep, '::after');
      return {
        opacity: +getComputedStyle($('#cvOut')).opacity, progressShown: !$('#progress').hidden, name: $('#progress').getAttribute('aria-label'), now: $('#progress').getAttribute('aria-valuenow'),
        ep: { icon: ep.querySelector('use')?.getAttribute('href'), bg: getComputedStyle(ep).backgroundColor, aft: [aft.content, aft.height, aft.backgroundColor, aft.bottom, parseFloat(aft.width)] },
        cmp: { text: $('#cmpPh').textContent.trim(), pressed: $('#cmpPh').getAttribute('aria-pressed'), r: R($('#cmpPh')) }, fit: { text: $('#fitPh').textContent.trim(), r: R($('#fitPh')) }, wrap: R($('#wellWrap')),
        tags: ['.etag.l', '.etag.r'].map((q) => $(q).checkVisibility() && R($(q)).w > 0),
        lamp: $('.lamp').getAnimations().some((a) => a.playState === 'running'),
        header: ['.lamp', 'h1.word', '#openIcon', '#helpBtn'].map((q) => [q, $(q).checkVisibility(), R($(q))]),
        dock: [...document.querySelectorAll('#dock button')].map((b) => b.textContent.trim()),
      };
    });
    const now = await pixels();
    await page.evaluate(() => { window.__decode.hold = false; window.__decode.release(); });
    await opened;
    expect.soft(now, 'previous print still shown, unchanged').toEqual(before);
    expect.soft([before.w, before.h]).toEqual([320, 240]);
    expect.soft(m.progressShown, 'still opening when measured').toBe(true);
    within(m.opacity, 0.55, 0.005, '#cvOut opacity');
    expect.soft(m.name, '#progress has an accessible name').toBeTruthy();
    expect.soft(m.now, 'indeterminate: no aria-valuenow').toBeNull();
    expect.soft(Buffer.compare(s1, s2) !== 0, 'amber segment moves between the screenshots').toBe(true);
    expect.soft(m.ep.icon, '#exportPh timer icon').toBe('#i-timer');
    expect.soft(m.ep.bg, '#exportPh no red fill').not.toBe(css(RED));
    expect.soft(m.ep.aft.slice(0, 4), '#exportPh amber segment on its bottom edge').toEqual(['""', '3px', css(AMBER), '0px']);
    expect.soft(m.ep.aft[4]).toBeGreaterThan(0);
    expect.soft([m.cmp.text, m.cmp.pressed]).toEqual(['Compare', 'true']);
    expect.soft(m.fit.text).toBe('Fit');
    within(m.cmp.r.h, 44, 0.5, '#cmpPh height'); within(m.fit.r.h, 44, 0.5, '#fitPh height');
    expect.soft(m.cmp.r.l - m.wrap.l >= 0 && m.cmp.r.l - m.wrap.l <= 16 && m.wrap.b - m.cmp.r.b >= 0 && m.wrap.b - m.cmp.r.b <= 16, `#cmpPh at the well's bottom-left (${JSON.stringify(m.cmp.r)} in ${JSON.stringify(m.wrap)})`).toBe(true);
    expect.soft(m.wrap.r - m.fit.r.r >= 0 && m.wrap.r - m.fit.r.r <= 16 && m.wrap.b - m.fit.r.b >= 0 && m.wrap.b - m.fit.r.b <= 16, `#fitPh at the well's bottom-right`).toBe(true);
    expect.soft(m.tags, 'ORIGINAL and DITHERED shown').toEqual([true, true]);
    expect.soft(m.lamp, '.lamp pulses').toBe(true);
    for (let i = 0; i < m.header.length; i++) {
      expect.soft(m.header[i][1], `${m.header[i][0]} shown`).toBe(true);
      if (i) expect.soft(m.header[i - 1][2].r, `${m.header[i - 1][0]} left of ${m.header[i][0]}`).toBeLessThanOrEqual(m.header[i][2].l + 0.5);
    }
    expect.soft(m.dock).toEqual(['Width', 'Method', 'Palette', 'Exposure']);
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }
  await dd.developed(90_000);
});

test('VIS-010 M2: phone Method sheet @phone', async ({ page, dd }) => {
  await page.addInitScript(KEEP_REPLIES);
  await dd.goto();
  await dd.sample('harbour');
  await dd.openSheet('method');
  await expect.poll(() => cropsDrawn(page)).toBe(true);
  await settle(page, '#panel');
  const m = await page.evaluate(() => {
    const $ = (q) => document.querySelector(q), R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const pcs = getComputedStyle($('#panel'));
    return {
      panel: R($('#panel')), radius: [pcs.borderTopLeftRadius, pcs.borderTopRightRadius], vw: innerWidth, vh: innerHeight,
      undo: { r: R($('#undoPh')), handle: R($('.sheet-bar .handle')), done: R($('#sheetDone')), doneText: $('#sheetDone').textContent.trim() },
      tabs: [...document.querySelectorAll('[role=tab]')].map((t) => [t.textContent.trim(), t.getAttribute('aria-selected')]),
      tiles: [...document.querySelectorAll('#methodTiles label.t')].map((t) => {
        const cv = t.querySelector('canvas.crop'), n = t.querySelector('.n'), a = getComputedStyle(t, '::after');
        return { n: n.textContent.trim(), r: R(t), crop: R(cv), nr: R(n), backing: [cv.width, cv.height], border: getComputedStyle(t).borderTopColor, badge: a.content !== 'none' && a.backgroundColor === 'rgb(255, 90, 74)' };
      }),
      mdesc: $('#mdesc').textContent, strength: [$('label[for=strength]').textContent, $('#strength-out').textContent, $('#strength').checkVisibility()],
      print: R($('#cvOut')), hidden: ['#cmpPh', '#fitPh', '#status', '#exportPh'].map((q) => [q, $(q).checkVisibility()]), dockInert: $('#dock').inert,
    };
  });
  within(m.panel.l, 0, 0.5, 'sheet left'); within(m.panel.r, m.vw, 0.5, 'sheet full width');
  within(m.panel.b, m.vh, 0.5, 'sheet bottom at the viewport bottom'); within(m.panel.h, 448, 8, 'sheet height');
  expect.soft(m.radius.every((r) => parseFloat(r) > 0), `rounded top corners ${m.radius}`).toBe(true);
  await expect.soft(dd.undoPh).toHaveAccessibleName('Undo');
  expect.soft(m.undo.r.r <= m.undo.handle.l && m.undo.handle.r <= m.undo.done.l, 'Undo left, handle, Done right').toBe(true);
  expect.soft(m.undo.doneText).toBe('Done');
  within(m.undo.done.h, 44, 0.5, 'Done height');
  expect.soft(m.tabs).toEqual([['Width', 'false'], ['Method', 'true'], ['Palette', 'false'], ['Exposure', 'false']]);
  const names = ['Threshold', 'Bayer 4×4', 'Bayer 8×8', 'Blue noise', 'Floyd–Steinberg', 'Atkinson'];
  expect.soft(m.tiles.map((t) => t.n)).toEqual(names);
  m.tiles.forEach((t, i) => {
    within(t.r.l, m.tiles[i % 3].r.l, 0.5, `${t.n} column`); within(t.r.t, m.tiles[i - (i % 3)].r.t, 0.5, `${t.n} row`);
    expect.soft(t.crop.b, `${t.n} crop above its name`).toBeLessThanOrEqual(t.nr.t + 0.5);
    expect.soft(t.backing, `${t.n} crop backing`).toEqual([50, 37]);
    within(t.crop.w, 100, LU, `${t.n} crop CSS width`); within(t.crop.h, 74, LU, `${t.n} crop CSS height`);
    expect.soft(t.border === css(RED) && t.badge, `${t.n} red border and check badge only when selected`).toBe(t.n === 'Floyd–Steinberg');
  });
  expect.soft(m.tiles[3].r.t, 'two rows').toBeGreaterThan(m.tiles[0].r.b - 0.5);
  expect.soft(m.mdesc).toMatch(/^Floyd–Steinberg: fine detail, natural · \d+ ms$/);
  expect.soft(m.strength).toEqual(['Strength', '100%', true]);
  expect.soft(m.print.b, 'whole print above the sheet').toBeLessThanOrEqual(m.panel.t);
  expect.soft(m.print.t, 'print top on screen').toBeGreaterThanOrEqual(0);
  expect.soft(m.hidden, 'Compare, Fit, status and Export hidden while the sheet is open (D7)').toEqual([['#cmpPh', false], ['#fitPh', false], ['#status', false], ['#exportPh', false]]);
  expect.soft(m.dockInert, '#dock inert').toBe(true);
});

test('VIS-010 (real DPR 2.625, 412×915) Each crop above its name and centred in its tile @phone', async ({ baseURL }) => {
  const { page, dd, errors, close } = await realScreen(2.625, 412, 915, baseURL, true);
  try {
    await dd.sample('harbour');
    await dd.openSheet('method');
    await expect.poll(() => cropsDrawn(page)).toBe(true);
    await settle(page, '#panel');
    const tiles = await page.evaluate(() => [...document.querySelectorAll('#methodTiles label.t')].map((t) => {
      const c = t.querySelector('canvas.crop').getBoundingClientRect(), n = t.querySelector('.n'), r = t.getBoundingClientRect(); // a rect includes the transform
      return { n: n.textContent.trim(), bottom: c.bottom, nameTop: n.getBoundingClientRect().top, off: (c.left + c.right - r.left - r.right) / 2 };
    }));
    test.info().annotations.push({ type: 'crops', description: tiles.map((t) => `${t.n}: name top − crop bottom ${(t.nameTop - t.bottom).toFixed(2)}, centre off ${t.off.toFixed(2)}`).join('; ') });
    expect.soft(tiles.length, 'six tiles').toBe(6);
    for (const t of tiles) {
      expect.soft(t.bottom, `${t.n}: the painted crop ends at or above its name (board M2)`).toBeLessThanOrEqual(t.nameTop);
      within(t.off, 0, 0.5, `${t.n}: painted crop centre minus tile centre (board M2)`);
    }
  } finally {
    await close();
  }
  expect(errors, 'page errors or console errors').toEqual([]);
});

test('VIS-011 M3: phone Palette sheet and custom editor page @phone', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.openSheet('palette');
  await page.locator('label').filter({ has: dd.radio('palette', 'photo') }).click();
  await newPrint(dd, /colours from the photo/);
  await settle(page, '#panel');
  const m = await page.evaluate(() => {
    const $ = (q) => document.querySelector(q), R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const panel = $('#panel'), pc = getComputedStyle(panel), pr = panel.getBoundingClientRect();
    return {
      tiles: [...document.querySelectorAll('#paletteTiles label.t')].map((t) => { const a = getComputedStyle(t, '::after'); return { n: t.querySelector('.n').textContent.trim(), r: R(t), checked: t.querySelector('input').checked, border: getComputedStyle(t).borderTopColor, style: getComputedStyle(t).borderTopStyle, badge: a.content !== 'none' && a.backgroundColor === 'rgb(255, 90, 74)' }; }),
      strip: [...document.querySelectorAll('#photoSw i')].map((i) => getComputedStyle(i).backgroundColor),
      algo: { r: R($('#algoSeg')), labels: [...document.querySelectorAll('#algoSeg label')].map((l) => [l.textContent.trim(), l.querySelector('input').checked, R(l).h]) },
      content: { l: pr.left + parseFloat(pc.paddingLeft), r: pr.left + panel.clientWidth - parseFloat(pc.paddingRight) },
      kLabel: $('#kLabel').innerText.replace(/\s+/g, ' ').trim(), kNum: getComputedStyle($('#kLabel .num')).fontFamily, kNumText: $('#kLabel .num').textContent,
      k: $('#kOut').textContent, steppers: ['#kMinus', '#kPlus'].map((q) => R($(q))), edit: [$('#editPhotoPal').checkVisibility(), $('#editPhotoPal').textContent.trim()],
    };
  });
  expect.soft(m.tiles.map((t) => t.n)).toEqual(['1-bit', 'Silver 4', 'Sepia 4', 'Pocket green', 'Retro 16', 'Custom', 'From this photo']);
  m.tiles.slice(0, 6).forEach((t, i) => { within(t.r.l, m.tiles[i % 3].r.l, 0.5, `${t.n} column`); within(t.r.t, m.tiles[i - (i % 3)].r.t, 0.5, `${t.n} row`); });
  expect.soft(m.tiles[1].r.l, '3 columns').toBeGreaterThan(m.tiles[0].r.r - 0.5);
  expect.soft(m.tiles[2].r.l, '3 columns').toBeGreaterThan(m.tiles[1].r.r - 0.5);
  expect.soft(m.tiles[5].style, 'Custom dashed').toBe('dashed');
  const photo = m.tiles[6];
  within(photo.r.l, m.tiles[0].r.l, 0.5, 'From this photo spans all 3 columns (left)'); within(photo.r.r, m.tiles[2].r.r, 0.5, 'From this photo spans all 3 columns (right)');
  expect.soft(photo.r.t, 'From this photo on its own row').toBeGreaterThanOrEqual(m.tiles[3].r.b - 0.5);
  expect.soft([photo.checked, photo.border, photo.badge], 'From this photo selected (red border + check)').toEqual([true, css(RED), true]);
  expect.soft(m.strip.length, 'strip has 6 cells').toBe(6);
  const L = m.strip.map((c) => oklabL(nums(c)));
  for (let i = 1; i < L.length; i++) expect.soft(L[i], `OKLab L of cell ${i + 1} (${m.strip[i]}) ≥ cell ${i} (${m.strip[i - 1]})`).toBeGreaterThanOrEqual(L[i - 1] - 1e-9);
  expect.soft(m.algo.labels.map(([t, c]) => [t, c])).toEqual([['Median cut', false], ['k-means', true]]);
  for (const [t, , h] of m.algo.labels) within(h, 44, 0.5, `${t} height`);
  within(m.algo.r.l, m.content.l, 1, '#algoSeg full width (left)'); within(m.algo.r.r, m.content.r, 1, '#algoSeg full width (right)');
  expect.soft(m.kLabel).toBe('Colours 2–32');
  expect.soft(m.kNumText).toBe('2–32');
  expect.soft(m.kNum, '"2–32" in IBM Plex Mono').toMatch(/^"?IBM Plex Mono/);
  expect.soft(m.k).toBe('6');
  await expect.soft(dd.kMinus).toHaveAccessibleName('Fewer colours');
  await expect.soft(dd.kPlus).toHaveAccessibleName('More colours');
  for (const r of m.steppers) expect.soft(r.w >= 44 && r.h >= 44, `stepper button ${r.w}×${r.h} ≥ 44×44`).toBe(true);
  expect.soft(m.edit, 'Edit button').toEqual([true, 'Edit']);
  // the custom editor page
  await page.locator('#editPhotoPal').click();
  await expect(dd.palEditor).toBeVisible();
  const ed = await page.evaluate(() => {
    const $ = (q) => document.querySelector(q);
    return { grid: $('#paletteTiles').checkVisibility(), back: [$('#edBack').checkVisibility(), $('#edBack').textContent.trim()],
      sw: [...document.querySelectorAll('#swatches input')].map((i) => [i.type, i.value, i.getBoundingClientRect().width, i.getBoundingClientRect().height]),
      add: $('#swAdd').textContent.trim(), remove: $('#swRemove').textContent.trim(), hex: [$('label[for=hexIn]').textContent.trim(), $('#hexIn').checkVisibility()] };
  });
  const hex = (c) => `#${nums(c).slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  expect.soft(ed.grid, 'palette grid replaced by the editor page').toBe(false);
  expect.soft(ed.back).toEqual([true, 'Palettes']);
  expect.soft(ed.sw.length).toBe(6);
  for (const [type, , w, h] of ed.sw) expect.soft([type, w, h]).toEqual(['color', 44, 44]);
  expect.soft(ed.sw.map((s) => s[1]), 'the photo palette').toEqual(m.strip.map(hex));
  expect.soft([ed.add, ed.remove]).toEqual(['Add', 'Remove last']);
  expect.soft(ed.hex).toEqual(['Paste hex codes', true]);
});

test('VIS-012 M4: phone Export sheet @phone', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.exportPh.click();
  await expect(dd.exportDlg).toBeVisible();
  await expect(dd.expInfo).toHaveText(/KB/);
  await settle(page, '#saveBtn'); // Save fades in from disabled once the size is known
  const x = await page.evaluate(() => {
    const $ = (q) => document.querySelector(q), R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const dlg = $('#exportDlg'), cs = getComputedStyle(dlg), close = getComputedStyle($('#expClose'));
    return {
      modal: dlg.matches(':modal'), backdrop: getComputedStyle(dlg, '::backdrop').backgroundColor, r: R(dlg), vw: innerWidth, vh: innerHeight, radius: [cs.borderTopLeftRadius, cs.borderTopRightRadius],
      h2: $('#expTitle').textContent, close: { r: R($('#expClose')), bw: close.borderTopWidth, bc: close.borderTopColor },
      scales: [...document.querySelectorAll('#scaleSeg label')].map((l) => [l.textContent.trim(), l.querySelector('input').checked, R(l).h]),
      outs: [...document.querySelectorAll('#scaleOut span')].map((s) => s.textContent).join(' '), info: $('#expInfo').textContent,
      fname: [$('label[for=fname]').textContent, $('.field .suf').textContent],
      save: { text: $('#saveBtn').textContent.trim(), icon: $('#saveBtn use')?.getAttribute('href'), bg: getComputedStyle($('#saveBtn')).backgroundColor, h: R($('#saveBtn')).h },
      copy: $('#copyBtn').textContent.trim(), note: $('#exportDlg .note').textContent.trim(), focusInside: dlg.contains(document.activeElement),
    };
  });
  expect.soft(x.modal, ':modal').toBe(true);
  expect.soft(nums(x.backdrop)[3] ?? 1, `page behind dimmed (${x.backdrop})`).toBeGreaterThan(0);
  within(x.r.w, 375, 0.5, 'sheet width'); within(x.r.l, 0, 0.5, 'sheet left'); within(x.r.b, x.vh, 0.5, 'sheet bottom at the viewport bottom');
  expect.soft(x.radius.every((r) => parseFloat(r) > 0), `rounded top corners ${x.radius}`).toBe(true);
  expect.soft(x.h2).toBe('Export PNG');
  within(x.close.r.w, 44, 0.5, 'Close width'); within(x.close.r.h, 44, 0.5, 'Close height');
  expect.soft(parseFloat(x.close.bw) > 0 && (nums(x.close.bc)[3] ?? 1) > 0, `Close (×) bordered (border ${x.close.bw} ${x.close.bc})`).toBe(true);
  await expect.soft(page.locator('#expClose')).toHaveAccessibleName('Close');
  expect.soft(x.scales.map(([t, c]) => [t, c])).toEqual([['×1', false], ['×2', false], ['×4', true], ['×8', false]]);
  for (const [t, , h] of x.scales) within(h, 44, 0.5, `${t} segment height`);
  expect.soft(x.outs).toBe('320×240 640×480 1280×960 2560×1920');
  expect.soft(x.info).toBe('2 colours · 1-bit indexed PNG · 8 KB');
  expect.soft(x.fname).toEqual(['File name', '.png']);
  expect.soft([x.save.text, x.save.icon, x.save.bg]).toEqual(['Save or share PNG', '#i-share', css(RED)]);
  within(x.save.h, 52, 2, '#saveBtn height');
  expect.soft(x.copy).toBe('Copy image');
  expect.soft(x.note).toBe('Nothing is uploaded.');
  expect.soft(x.focusInside, 'focus inside the dialog').toBe(true);
  await page.keyboard.press('Escape');
  await expect.soft(dd.exportDlg).toBeHidden();
  await expect.soft(dd.exportPh).toBeFocused();
});

test('VIS-013 M5: phone empty state, layout and type @phone', async ({ page, dd }) => {
  await dd.goto();
  const m = await page.evaluate(() => {
    const $ = (q) => document.querySelector(q), R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const drop = $('#drop'), dc = getComputedStyle(drop), dr = drop.getBoundingClientRect(), ww = getComputedStyle($('#wellWrap'));
    return {
      header: ['.lamp', 'h1.word', '#openIcon', '#helpBtn'].map((q) => [q, $(q).checkVisibility(), R($(q))]), sub: $('.sub').checkVisibility(),
      order: ['#drop .enlarger', '#drop h2', '#drop .grp > p', '#dropOpen', '#dropPaste', '#drop .lead', '#strip', '#drop .privacy'].map((q) => [q, R($(q))]),
      h2: [getComputedStyle($('#drop h2')).fontFamily, getComputedStyle($('#drop h2')).textTransform],
      openBg: getComputedStyle($('#dropOpen')).backgroundColor,
      content: { l: dr.left + parseFloat(dc.borderLeftWidth) + parseFloat(dc.paddingLeft), r: dr.right - parseFloat(dc.borderRightWidth) - parseFloat(dc.paddingRight) },
      frames: [...document.querySelectorAll('#strip canvas')].map(R), vw: innerWidth,
      dropBorder: [dc.borderTopStyle, dc.borderTopWidth], well: [ww.backgroundColor, ww.borderTopWidth],
      dock: [...document.querySelectorAll('#dock button')].map((b) => +getComputedStyle(b).opacity),
    };
  });
  for (let i = 0; i < m.header.length; i++) {
    expect.soft(m.header[i][1], `${m.header[i][0]} shown`).toBe(true);
    if (i) expect.soft(m.header[i - 1][2].r, `${m.header[i - 1][0]} left of ${m.header[i][0]}`).toBeLessThanOrEqual(m.header[i][2].l + 0.5);
  }
  for (const [q, , r] of m.header.slice(2)) { within(r.w, 44, 0.5, `${q} width`); within(r.h, 44, 0.5, `${q} height`); }
  expect.soft(m.sub, 'no subtitle').toBe(false);
  for (let i = 1; i < m.order.length; i++) expect.soft(m.order[i][1].t, `${m.order[i][0]} below ${m.order[i - 1][0]}`).toBeGreaterThanOrEqual(m.order[i - 1][1].b - 0.5);
  expect.soft(m.h2[0]).toMatch(/^"?Big Shoulders Stencil/);
  expect.soft(m.h2[1]).toBe('uppercase');
  expect.soft(m.openBg, '#dropOpen solid red').toBe(css(RED));
  const open = m.order[3][1], paste = m.order[4][1];
  within(open.l, m.content.l, 1, '#dropOpen full content width (left)'); within(open.r, m.content.r, 1, '#dropOpen full content width (right)');
  within(open.h, 52, 2, '#dropOpen height');
  within(paste.l, m.content.l, 1, '#dropPaste full width (left)'); within(paste.r, m.content.r, 1, '#dropPaste full width (right)');
  expect.soft(m.frames.length).toBe(4);
  for (const f of m.frames) {
    within(f.w, 68, 2, 'frame width'); within(f.h, 51, 2, 'frame height'); within(f.t, m.frames[0].t, 0.5, 'frames on one row');
    expect.soft(f.l >= 0 && f.r <= m.vw, 'frame inside the viewport').toBe(true);
  }
  expect.soft(m.dropBorder[0] === 'none' || m.dropBorder[1] === '0px', `no dashed drop border (${m.dropBorder})`).toBe(true);
  expect.soft((nums(m.well[0])[3] ?? 1) === 0 && m.well[1] === '0px', `no grey well (${m.well})`).toBe(true);
  expect.soft(m.dock.every((o) => o < 1), `dock dimmed (opacity ${m.dock})`).toBe(true);
});

/* ------------------------------------------------------------------ VIS-015 to VIS-020: the identity rules */

/** VIS-015 (a) elements with a red or hover-red background ≥ 400 px²; (b) solid regions of rgb(255,90,74) ±2 in a
 *  screenshot that hold a square larger than 22×22 px (rings, underlines, 20 px badges and 18 px knobs never do). */
async function solidRed(page, allowed) {
  await page.mouse.move(1, 1);
  const { a, rects } = await page.evaluate((allowed) => ({
    a: [...document.querySelectorAll('body *')].filter((el) => {
      const bg = getComputedStyle(el).backgroundColor, r = el.getBoundingClientRect();
      return (bg === 'rgb(255, 90, 74)' || bg === 'rgb(255, 112, 98)') && r.width * r.height >= 400 && el.checkVisibility();
    }).map((el) => ({ id: el.id || `${el.tagName}.${el.className}`, busy: el.classList.contains('busy'), disabled: el.disabled || el.getAttribute('aria-disabled') === 'true' })),
    rects: allowed.map((id) => document.getElementById(id)).filter((el) => el?.checkVisibility()).map((el) => { const r = el.getBoundingClientRect(); return [el.id, r.left, r.top, r.right, r.bottom]; }),
  }), allowed);
  const vw = page.viewportSize(), img = await shot(page, { x: 0, y: 0, width: vw.width, height: vw.height }, 'css');
  const W = img.width, H = img.height, sq = new Uint16Array(W * H), stray = new Map();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!near(img.px(x, y), RED, 2)) continue;
    const v = 1 + Math.min(x && y ? sq[(y - 1) * W + x - 1] : 0, y ? sq[(y - 1) * W + x] : 0, x ? sq[y * W + x - 1] : 0);
    sq[y * W + x] = v;
    if (v < 23) continue;
    const cx = x - 11, cy = y - 11; // centre of a solid red square larger than 22×22
    if (!rects.some(([, l, t, r, b]) => cx >= l - 1 && cx <= r + 1 && cy >= t - 1 && cy <= b + 1)) stray.set(`${Math.floor(cx / 40) * 40},${Math.floor(cy / 40) * 40}`, true);
  }
  return { a, b: [...stray.keys()] };
}
async function expectOnlyMainRed(page, state, allowed) {
  const { a, b } = await solidRed(page, allowed);
  expect.soft(a.map((x) => x.id).filter((id) => !allowed.includes(id)), `${state}: (a) red fills on other elements`).toEqual([]);
  for (const x of a) if (x.id === 'exportBtn' || x.id === 'exportPh') expect.soft(!x.busy && !x.disabled, `${state}: ${x.id} red only when idle and enabled`).toBe(true);
  expect.soft(b, `${state}: (b) solid red regions outside ${allowed.join(', ')} (40 px cells, CSS px)`).toEqual([]);
}

test('VIS-015 (desktop) Solid red only on the main action buttons', async ({ page, dd }) => {
  await dd.goto();
  await dd.openFile(heic());
  await expect(dd.dropErr).toBeVisible();
  await expectOnlyMainRed(page, 'board D2 empty', ['dropOpen']);
  await dd.sample('harbour');
  await dd.cmp.click();
  await expectOnlyMainRed(page, 'board D1 Preview', ['exportBtn']);
  await dd.choose('view', 'sheet');
  await expect(dd.status).toHaveText(/sheet developed in/);
  await expectOnlyMainRed(page, 'board D3 contact sheet', ['exportBtn']);
  await dd.choose('view', 'preview');
  await dd.openExport();
  await expectOnlyMainRed(page, 'board D4 popover', ['exportBtn', 'saveBtn']);
});

test('VIS-015 (phone) Solid red only on the main action buttons @phone', async ({ page, dd }) => {
  await dd.goto();
  await expectOnlyMainRed(page, 'M5', ['dropOpen']);
  await dd.sample('harbour');
  await expectOnlyMainRed(page, 'phone Preview', ['exportPh']);
  await dd.openExport();
  await expectOnlyMainRed(page, 'M4', ['exportPh', 'saveBtn']);
});

/** A switch's look from a device-scale screenshot: ring (top edge, middle), track (left part), knob (longest run of a colour on the middle row). */
async function switchLook(page, sel) {
  await centre(page.locator(sel));
  await settle(page, sel);
  const r = await box(page, sel), { img, d } = await snap(page);
  const X = (x) => Math.floor(x * d), my = X(r.t + r.h / 2), x0 = Math.ceil(r.l * d), x1 = Math.floor(r.r * d);
  const run = (c) => {
    let best = [0, -1], st = -1;
    for (let x = x0; x <= x1; x++) {
      const on = x < x1 && near(img.px(x, my), c, 8);
      if (on && st < 0) st = x;
      if (!on && st >= 0) { if (x - st > best[1] - best[0] + 1) best = [st, x - 1]; st = -1; }
    }
    return { centre: (best[0] + best[1] + 1) / 2 / d - r.l, len: (best[1] - best[0] + 1) / d, colour: img.px(Math.floor((best[0] + best[1]) / 2), my) };
  };
  const mx = X(r.l + r.w / 2), y0 = Math.ceil(r.t * d), ringColour = img.px(mx, X(r.t + 1));
  let ringRows = 0;
  while (ringRows < 20 && near(img.px(mx, y0 + ringRows), ringColour, 8)) ringRows++;
  return { ring: ringColour, ringPx: ringRows / d, track: img.px(X(r.l + 8), my), run };
}

test.describe('DPR 2', () => {
  test.use({ deviceScaleFactor: 2 });

  test('VIS-016 Switches: on = red ring + red knob on a quiet track', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    await page.locator('#fine summary').click();
    await keyFocus(page, dd.optLinear);
    const linOn = await switchLook(page, '#optLinear');
    await page.keyboard.press('Space');
    await expect(dd.optLinear).not.toBeChecked();
    const linOff = await switchLook(page, '#optLinear');
    await keyFocus(page, dd.cmp);
    const cmpOff = await switchLook(page, '#cmp');
    await page.keyboard.press('Space');
    await expect(dd.cmp).toBeChecked();
    const cmpOn = await switchLook(page, '#cmp');
    for (const [what, on, off] of [['#optLinear', linOn, linOff], ['#cmp', cmpOn, cmpOff]]) {
      expect.soft(near(on.ring, RED), `${what} on: ring ${on.ring} is rgb(255,90,74)`).toBe(true);
      within(on.ringPx, 2, 0.5, `${what} on: ring thickness (CSS px)`);
      expect.soft(near(on.track, SEL), `${what} on: track ${on.track} is rgb(46,24,21)`).toBe(true);
      const kOn = on.run(RED), kOff = off.run(DIM);
      expect.soft(kOn.len > 10 && near(kOn.colour, RED), `${what} on: knob red (${kOn.colour}, ${kOn.len} px)`).toBe(true);
      within(kOn.centre, 33, 1, `${what} on: knob centre from the left`);
      expect.soft(near(off.ring, LINE2), `${what} off: ring ${off.ring} is rgb(168,87,76)`).toBe(true);
      expect.soft(kOff.len > 10 && near(kOff.colour, DIM), `${what} off: knob rgb(185,157,149) (${kOff.colour}, ${kOff.len} px)`).toBe(true);
      within(kOff.centre, 13, 1, `${what} off: knob centre from the left`);
      within(kOn.centre - kOff.centre, 20, 0.5, `${what}: knob travel`);
    }
  });

  test('VIS-017 (desktop) Selection styles: tiles and segmented controls', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    await page.locator('#fine summary').click();
    await page.mouse.move(1, 1);
    // tiles: Floyd–Steinberg selected, Atkinson not; 1-bit selected, Silver 4 not
    for (const [sel, un] of [['fs', 'atkinson'], ['bit1', 'silver4']]) {
      const group = sel === 'fs' ? 'method' : 'palette';
      for (const [value, on] of [[sel, true], [un, false]]) {
        const tile = page.locator('label.t').filter({ has: dd.radio(group, value) });
        await centre(tile);
        const t = await tile.evaluate((el) => {
          const cs = getComputedStyle(el), a = getComputedStyle(el, '::after'), r = el.getBoundingClientRect();
          return { r: { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }, bw: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth], bc: cs.borderTopColor,
            a: { content: a.content, w: parseFloat(a.width), h: parseFloat(a.height), radius: a.borderRadius, bg: a.backgroundColor, top: parseFloat(a.top), right: parseFloat(a.right) } };
        });
        if (on) {
          expect.soft([t.bw, t.bc], `${value} tile: 2 px red border`).toEqual([['2px', '2px', '2px', '2px'], css(RED)]);
          expect.soft([t.a.content !== 'none', t.a.w, t.a.h, t.a.radius, t.a.bg], `${value} tile: 20 px red circular badge`).toEqual([true, 20, 20, '50%', css(RED)]);
          const cx = t.r.r - 2 - t.a.right - t.a.w / 2, cy = t.r.t + 2 + t.a.top + t.a.h / 2;
          expect.soft(Math.abs(cx - t.r.r) <= 4 && Math.abs(cy - t.r.t) <= 4, `${value} badge centre (${cx}, ${cy}) within 4 px of the top-right corner (${t.r.r}, ${t.r.t})`).toBe(true);
          const { img, d } = await snap(page);
          let ink = 0;
          for (let y = Math.floor((cy - 7) * d); y < Math.ceil((cy + 7) * d); y++) for (let x = Math.floor((cx - 7) * d); x < Math.ceil((cx + 7) * d); x++) if (near(img.px(x, y), INK, 12)) ink++;
          expect.soft(ink, `${value} badge holds an ink check`).toBeGreaterThan(0);
        } else {
          expect.soft(t.bc, `${value} tile: resting border`).toBe('rgba(255, 110, 92, 0.26)');
          const { at } = await snap(page), p = at(t.r.l + t.r.w / 2, t.r.t + 1);
          expect.soft(near(p, [88, 40, 34], 3), `${value} tile border rendered ≈ rgb(88,40,34): ${p}`).toBe(true);
          expect.soft(t.a.content, `${value} tile: no badge`).toBe('none');
        }
      }
    }
    // segmented groups: checked vs unchecked
    for (const [group, sel] of [['view', '#viewSet'], ['width', '#widthSeg'], ['zoom', '#zoomSeg'], ['match', '#matchSet']]) await segLooks(page, sel, group);
    await dd.openExport();
    await page.mouse.move(1, 1);
    await segLooks(page, '#scaleSeg', 'scale');
  });

  test('VIS-018 (desktop) Focus ring geometry, inset in segments and the stepper', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    const label = (name, value) => page.locator('label').filter({ has: dd.radio(name, value) });
    const cases = [
      ['#openBtn', dd.openBtn, dd.openBtn, 'outer'], ['#changeBtn', page.locator('#changeBtn'), page.locator('#changeBtn'), 'outer'],
      ['method tile', dd.radio('method', 'fs'), label('method', 'fs'), 'outer'], ['width segment', dd.radio('width', 320), label('width', 320), 'inset'],
      ['#cmp', dd.cmp, dd.cmp, 'outer'], ['#strength', dd.strength, dd.strength, 'thumb'], ['#widthNum', dd.widthNum, dd.widthNum, 'outer'],
      ['#fine summary', page.locator('#fine summary'), page.locator('#fine summary'), 'outer'],
    ];
    for (const c of cases) await focusRing(page, ...c);
    await dd.choose('palette', 'photo');
    await newPrint(dd, /colours from the photo/);
    await focusRing(page, '#kMinus', dd.kMinus, dd.kMinus, 'inset');
    await dd.choose('view', 'sheet');
    await expect(dd.status).toHaveText(/sheet developed in/);
    const cell = page.locator('#csheet .cell[tabindex="0"]');
    await focusRing(page, '.cell', cell, cell, 'outer');
  });

  test('VIS-018 (empty) Focus ring geometry on a sample frame', async ({ page, dd }) => {
    await dd.goto();
    const fr = page.locator('#strip .fr').first();
    await focusRing(page, '.fr', fr, fr, 'outer');
  });
});

/** VIS-017: a checked and an unchecked label of a segmented group. */
async function segLooks(page, sel, group) {
  const g = page.locator(sel);
  await centre(g);
  const labels = await g.locator('label').evaluateAll((ls) => ls.map((l, i, all) => {
    const cs = getComputedStyle(l), r = l.getBoundingClientRect();
    return { i, n: all.length, text: l.textContent.trim(), checked: l.querySelector('input').checked, bg: cs.backgroundColor, color: cs.color, weight: cs.fontWeight, bl: parseFloat(cs.borderLeftWidth), r: { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height } };
  }));
  const on = labels.find((l) => l.checked), off = labels.find((l) => !l.checked);
  for (const l of [on, off]) {
    const what = `${group} "${l.text}" (${l.checked ? 'checked' : 'unchecked'})`;
    if (l.checked) expect.soft([l.bg, l.color, l.weight], `${what}: quiet fill, paper text, weight 600`).toEqual([css(SEL), css(PAPER), '600']);
    else expect.soft([nums(l.bg)[3] === 0 ? 'none' : l.bg, l.color, l.weight], `${what}: no fill, dim text, weight 500`).toEqual(['none', css(DIM), '500']);
    expect.soft(await underline(page, l.r, { skipL: (l.i === 0 ? 8 : 0) + l.bl, skipR: l.i === l.n - 1 ? 8 : 0.5 }, l.checked), `${what}: bottom 3 px ${l.checked ? 'all red across the label' : 'without red'}`).toBe('');
  }
}
/** The red underline in the bottom of a box, from a device-scale screenshot. want true: a band of fully red rows,
 *  3 CSS px tall, ending at the inner bottom edge (bb = bottom border width; board M1 draws #cmpPh's band inside its
 *  2 px border), allowing one device pixel of paint snapping; want false: no red at all near the bottom. Skips the
 *  rounded corners and a 1 px divider at the left. Returns '' when the rule holds, else what was seen. */
async function underline(page, r, { skipL = 0, skipR = 0, bb = 0 }, want) {
  const { img, d } = await snap(page), x0 = Math.ceil((r.l + skipL) * d), x1 = Math.floor((r.r - skipR) * d);
  const y0 = Math.floor((r.b - bb - 4) * d), y1 = Math.ceil((r.b - bb + 1) * d), rows = [];
  for (let y = y0; y < y1; y++) { let n = 0; for (let x = x0; x < x1; x++) if (near(img.px(x, y), RED, 3)) n++; rows.push(n); }
  if (!want) return rows.some((n) => n) ? `red pixels per row near the bottom: ${rows.join(',')}` : '';
  const full = rows.map((n) => n >= x1 - x0 - 2), first = full.indexOf(true), last = full.lastIndexOf(true); // ±1 device px at each end
  const run = first < 0 ? 0 : last - first + 1, end = y0 + last + 1, edge = (r.b - bb) * d;
  const ok = first >= 0 && full.slice(first, last + 1).every(Boolean) && Math.abs(run - 3 * d) <= 1 && Math.abs(end - edge) <= 1;
  return ok ? '' : `fully red rows ${run} (want ${3 * d}), ending at device y ${end} (inner bottom edge ${edge}); red per row ${rows.join(',')} of ${x1 - x0}`;
}

const runsOf = (s) => (s.match(/(.)\1*/g) ?? []).map((m) => [m[0], m.length]);
const ringClass = (p) => (near(p, INK, 3) ? 'i' : near(p, AMBER, 12) ? 'a' : '.');

/** VIS-018: focus `target` by keyboard, then check the ring on `bearer` (computed style and a pixel profile). */
async function focusRing(page, what, target, bearer, kind) {
  await keyFocus(page, target);
  await centre(bearer);
  await page.mouse.move(1, 1);
  const st = await bearer.evaluate((el) => { const cs = getComputedStyle(el), r = el.getBoundingClientRect(); return { os: cs.outlineStyle, ow: cs.outlineWidth, oc: cs.outlineColor, oo: cs.outlineOffset, bs: cs.boxShadow, r: { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height } }; });
  if (kind !== 'thumb') {
    expect.soft([st.os, st.ow, st.oc], `${what}: outline 3px solid amber`).toEqual(['solid', '3px', css(AMBER)]);
    expect.soft(st.oo, `${what}: outline-offset`).toBe(kind === 'inset' ? '-5px' : '2px');
    if (kind === 'outer') expect.soft(st.bs, `${what}: dark halo`).toContain('rgb(11, 6, 6) 0px 0px 0px 2px, rgb(11, 6, 6) 0px 0px 0px 7px');
  }
  const r = st.r, { img, d } = await snap(page), X = (x) => Math.floor(x * d);
  if (kind === 'inset') {
    const my = X(r.t + r.h / 2), mx = X(r.l + r.w / 2), L = Math.ceil(r.l * d), R = Math.floor(r.r * d) - 1, T = Math.ceil(r.t * d), B = Math.floor(r.b * d) - 1;
    const line = (n, f) => [...Array(n).keys()].map(f);
    const sides = { right: line(R - L, (i) => img.px(R - i, my)), left: line(R - L, (i) => img.px(L + i, my)), top: line(B - T, (i) => img.px(mx, T + i)), bottom: line(B - T, (i) => img.px(mx, B - i)) };
    for (const [side, px] of Object.entries(sides)) {
      const s = px.map((p) => (near(p, AMBER, 12) ? 'a' : '.')).join(''), start = s.indexOf('a'), len = start < 0 ? 0 : s.slice(start).match(/^a*/)[0].length;
      within(start / d, 2, 0.5, `${what}: amber band starts inside the ${side} edge (CSS px; ${s.slice(0, 16)})`);
      within(len / d, 3, 0.5, `${what}: amber band thickness at the ${side} edge (CSS px)`);
    }
    return;
  }
  // outward profile through the vertical centre, from the right edge (of the thumb for a slider)
  const row = X(r.t + r.h / 2);
  let edge = Math.ceil(r.r * d);
  if (kind === 'thumb') { // the thumb is the paper-coloured run on the centre line
    let x = Math.floor(r.r * d) - 1;
    while (x > r.l * d && !near(img.px(x, row), PAPER, 16)) x--;
    edge = x + 1;
    expect.soft(edge, `${what}: thumb found`).toBeGreaterThan(Math.ceil(r.l * d));
  }
  let s = [...Array(Math.round(12 * d)).keys()].map((i) => ringClass(img.px(edge + i, row))).join('');
  const lead = s.match(/^\.*/)[0].length;
  if (lead <= Math.ceil(d)) s = s.slice(lead); // the element's own edge pixels (paint snapping), not the ring
  const runs = runsOf(s), bgIsInk = s[Math.round(8 * d)] === 'i';
  expect.soft(runs.slice(0, 3).map((x) => x[0]).join(''), `${what}: profile outward ink, amber, ink (${s})`).toBe('iai');
  within((runs[0]?.[1] ?? 0) / d, 2, 0.5, `${what}: inner halo width (CSS px) in ${s}`);
  within((runs[1]?.[1] ?? 0) / d, 3, 0.5, `${what}: amber ring width (CSS px) in ${s}`);
  if (bgIsInk) expect.soft((runs[2]?.[1] ?? 0) / d, `${what}: outer halo >= 1.5 CSS px (background is ink too) in ${s}`).toBeGreaterThanOrEqual(1.5);
  else within((runs[2]?.[1] ?? 0) / d, 2, 0.5, `${what}: outer halo width (CSS px) in ${s}`);
}

test.describe('phone at DPR 2', () => {
  test.use(PHONE_D2);
  test('VIS-018 (phone) Focus ring inset on a sheet tab @phone', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    await dd.openSheet('palette');
    await settle(page, '#panel');
    const tab = page.locator('#tab-palette');
    await focusRing(page, 'phone tab', tab, tab, 'inset');
  });
});

test('VIS-017 (phone) Selection styles: tabs and Compare @phone', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.openSheet('palette');
  await settle(page, '#panel');
  const tabs = await page.locator('[role=tab]').evaluateAll((ts) => ts.map((t, i) => { const cs = getComputedStyle(t), r = t.getBoundingClientRect(); return { i, text: t.textContent.trim(), on: t.getAttribute('aria-selected') === 'true', bg: cs.backgroundColor, color: cs.color, weight: cs.fontWeight, bl: parseFloat(cs.borderLeftWidth), r: { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height } }; }));
  for (const t of [tabs.find((x) => x.on), tabs.find((x) => !x.on)]) {
    const what = `tab "${t.text}" (${t.on ? 'selected' : 'not selected'})`;
    if (t.on) expect.soft([t.bg, t.color, t.weight], `${what}: quiet fill, paper text, 600`).toEqual([css(SEL), css(PAPER), '600']);
    else expect.soft([nums(t.bg)[3] === 0 ? 'none' : t.bg, t.color, t.weight], `${what}: no fill, dim text, 500`).toEqual(['none', css(DIM), '500']);
    expect.soft(await underline(page, t.r, { skipL: (t.i === 0 ? 8 : 0) + t.bl, skipR: t.i === tabs.length - 1 ? 8 : 0.5 }, t.on), `${what}: bottom 3 px`).toBe('');
  }
  expect.soft(tabs.find((x) => x.on)?.text).toBe('Palette');
  await dd.sheetDone.click();
  await dd.cmpPh.click();
  await expect(dd.cmpPh).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(1, 1);
  const c = await dd.cmpPh.evaluate((b) => { const cs = getComputedStyle(b), r = b.getBoundingClientRect(); return { bg: cs.backgroundColor, color: cs.color, weight: cs.fontWeight, bb: parseFloat(cs.borderBottomWidth), r: { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height } }; });
  expect.soft([c.bg, c.color, c.weight], '#cmpPh pressed: quiet fill, paper text, 600').toEqual([css(SEL), css(PAPER), '600']);
  // plan correction: board M1 draws #cmpPh's 3 px red band inside its 2 px border (rows 576–578 red, 579–580 #a8574c)
  expect.soft(await underline(page, c.r, { skipL: 10, skipR: 10, bb: c.bb }, true), '#cmpPh pressed: 3 px red band at the bottom, inside the border').toBe('');
});

/** VIS-019: every visible element with its own text (or a text field's value): font role checks. */
const TYPE_SCAN = () => [...document.querySelectorAll('body *')].flatMap((el) => {
  if (el.getClientRects().length === 0 || !el.checkVisibility({ visibilityProperty: true })) return [];
  const r = el.getBoundingClientRect();
  if (r.width <= 1 && r.height <= 1) return [];
  const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').replace(/\s+/g, ' ').trim();
  const val = el.matches('input[type=text], input[type=number], textarea') ? el.value.trim() : '';
  if (!own && !val) return [];
  const cs = getComputedStyle(el);
  return [{ id: el.id, tag: el.tagName.toLowerCase(), cls: typeof el.className === 'string' ? el.className : '', text: own || val, fam: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), weight: cs.fontWeight,
    display: !!(el.closest('h1.word') || el.closest('#drop h2') || el.matches('#expTitle, #helpTitle')), kbd: el.tagName === 'KBD', fname: el.matches('#fname, .field .suf'), hexIn: el.id === 'hexIn' }];
});
const MONO_NUM = /^[\s\d×.,:%+−–()▸-]*(\s?(px|ms|s|KB|MB|bytes|dots))?$/;
function typeProblems(items, state) {
  const out = [];
  for (const x of items) {
    const tag = `${state}: <${x.tag}${x.id ? `#${x.id}` : ''}${x.cls ? `.${x.cls.split(' ').join('.')}` : ''}> "${x.text.slice(0, 40)}" in ${x.fam} ${x.weight}`;
    if (x.fam === 'Big Shoulders Stencil Display') { if (!x.display) out.push(`${tag}: Big Shoulders outside the wordmark and large titles`); continue; }
    if (x.display) { out.push(`${tag}: a large title not in Big Shoulders`); continue; }
    if (x.fam === 'IBM Plex Mono') {
      if (!['400', '500'].includes(x.weight)) out.push(`${tag}: Mono weight must be 400 or 500`);
      const allowed = MONO_NUM.test(x.text) || x.text === 'SAFETY FILM' || /^worked at /.test(x.text) || x.kbd || ['Ctrl+O', 'Ctrl+V', '(Ctrl+V)'].includes(x.text)
        || x.hexIn || /^(#[0-9a-f]{6}\s*)+$/i.test(x.text) || x.fname;
      if (!allowed) out.push(`${tag}: Mono on words`);
      continue;
    }
    if (x.fam !== 'IBM Plex Sans') out.push(`${tag}: expected IBM Plex Sans`);
  }
  return out;
}

test('VIS-019 (desktop) Typography: three families in their roles', async ({ page, dd }) => {
  const fonts = [];
  page.on('request', (r) => { if (r.resourceType() === 'font') fonts.push(r.url()); });
  const problems = [];
  const scan = async (state) => problems.push(...typeProblems(await page.evaluate(TYPE_SCAN), state));
  await dd.goto();
  await dd.openFile(heic());
  await expect(dd.dropErr).toBeVisible();
  await scan('D2');
  await dd.sample('harbour');
  await dd.cmp.click();
  await scan('D1');
  await dd.openExport();
  await scan('D4');
  await page.keyboard.press('Escape');
  await dd.choose('view', 'sheet');
  await expect(dd.status).toHaveText(/sheet developed in/);
  await scan('D3');
  await dd.helpBtn.click();
  await expect(dd.helpDlg).toBeVisible();
  await scan('Help');
  const checks = await page.evaluate(() => ({
    '800 26px "Big Shoulders Stencil Display"': document.fonts.check('800 26px "Big Shoulders Stencil Display"'),
    ...Object.fromEntries([400, 500, 600].map((w) => [`${w} 16px "IBM Plex Sans"`, document.fonts.check(`${w} 16px "IBM Plex Sans"`)])),
    ...Object.fromEntries([400, 500].map((w) => [`${w} 13px "IBM Plex Mono"`, document.fonts.check(`${w} 13px "IBM Plex Mono"`)])),
  }));
  for (const [f, ok] of Object.entries(checks)) expect.soft(ok, `document.fonts.check('${f}')`).toBe(true);
  expect.soft(fonts.length, 'fonts were requested').toBeGreaterThan(0);
  expect.soft(fonts.filter((u) => !u.startsWith(new URL('/src/fonts/', page.url()).href)), 'every font from src/fonts/ on localhost').toEqual([]);
  expect.soft(problems).toEqual([]);
});

test('VIS-019 (phone) Typography in the M2 Method sheet @phone', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.openSheet('method');
  await expect.poll(() => cropsDrawn(page)).toBe(true);
  expect.soft(typeProblems(await page.evaluate(TYPE_SCAN), 'M2')).toEqual([]);
});

test('VIS-020 Tokens, neutral well and canvas outline', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  const t = await page.evaluate(() => {
    const $ = (q) => document.querySelector(q), cs = (q, p) => getComputedStyle($(q))[p], root = getComputedStyle(document.documentElement);
    return {
      tokens: Object.fromEntries(['--paper', '--dim', '--red', '--amber', '--line-2', '--tile'].map((k) => [k, root.getPropertyValue(k).trim().toLowerCase().replace(/\s+/g, '')])),
      well: [cs('#wellWrap', 'backgroundColor'), cs('#wellWrap', 'borderTopWidth'), cs('#wellWrap', 'borderTopColor'), cs('#wellWrap', 'borderTopStyle')],
      outline: [cs('#cvOut', 'outlineWidth'), cs('#cvOut', 'outlineStyle'), cs('#cvOut', 'outlineColor')], cv: (() => { const r = $('#cvOut').getBoundingClientRect(); return { l: r.left, t: r.top, h: r.height }; })(),
      body: getComputedStyle(document.body).color, sub: cs('.sub', 'color'), readout: cs('#readout', 'color'), labels: [...document.querySelectorAll('.panel .lbl')].map((l) => getComputedStyle(l).color),
      borders: Object.fromEntries(['#openBtn', '#helpBtn', '#widthSeg', '#widthNum', '#hexIn'].map((q) => [q, cs(q, 'borderTopColor')])),
      tile: getComputedStyle([...document.querySelectorAll('#methodTiles label.t')].find((l) => !l.querySelector('input').checked)).borderTopColor,
      timer: cs('#status .tm', 'color'), fill: cs('#progress b', 'backgroundColor'), slider: (() => { const r = $('#brightness').getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; })(),
    };
  });
  expect.soft(t.tokens).toEqual({ '--paper': '#f2e3dc', '--dim': '#b99d95', '--red': '#ff5a4a', '--amber': '#ffb547', '--line-2': '#a8574c', '--tile': 'rgba(255,110,92,.26)' });
  expect.soft(t.well).toEqual(['rgb(38, 38, 38)', '1px', 'rgb(54, 54, 54)', 'solid']);
  expect.soft(t.outline).toEqual(['1px', 'solid', 'rgba(255, 255, 255, 0.12)']);
  const { at } = await snap(page), outside = at(t.cv.l - 1, t.cv.t + t.cv.h / 2);
  expect.soft(near(outside, [64, 64, 64], 1), `pixel 1 px left of #cvOut is rgb(64,64,64) ±1: ${outside}`).toBe(true);
  expect.soft(t.body).toBe(css(PAPER));
  expect.soft([t.sub, t.readout]).toEqual([css(DIM), css(DIM)]);
  expect.soft(t.labels.every((c) => c === css(DIM)), `section labels ${[...new Set(t.labels)]}`).toBe(true);
  expect.soft(t.borders).toEqual({ '#openBtn': css(LINE2), '#helpBtn': css(LINE2), '#widthSeg': css(LINE2), '#widthNum': css(LINE2), '#hexIn': css(LINE2) });
  await centre(dd.brightness);
  const sl = await box(page, '#brightness'), track = (await snap(page)).at(sl.l + sl.w * 0.8, sl.t + sl.h / 2);
  expect.soft(near(track, LINE2, 1), `slider track (unfilled) is rgb(168,87,76): ${track}`).toBe(true);
  expect.soft(t.tile).toBe('rgba(255, 110, 92, 0.26)');
  expect.soft([t.timer, t.fill]).toEqual([css(AMBER), css(AMBER)]);
});

/* ------------------------------------------------------------------ VIS-022 to VIS-027: pixel-exact sizing */

const K = { 1: [1, 2, 4], 1.25: [1, 3, 5], 1.5: [2, 3, 6], 2: [2, 4, 8], 3: [3, 6, 12] };
const PCT = { 1: ['100%', '200%', '400%'], 1.25: ['80%', '240%', '400%'], 1.5: ['133%', '200%', '400%'], 2: ['100%', '200%', '400%'], 3: ['100%', '200%', '400%'] };

for (const d of DPRS) {
  test.describe(`DPR ${d}`, () => {
    test.use({ deviceScaleFactor: d });

    test(`VIS-022 (DPR ${d}) Preview: k, CSS size and real-% labels`, async ({ page, dd }) => {
      await dd.goto();
      await dd.sample('harbour');
      for (const [i, z] of [1, 2, 4].entries()) {
        await dd.choose('zoom', z);
        const k = K[d][i];
        const m = await page.evaluate(() => {
          const c = document.getElementById('cvOut'), r = c.getBoundingClientRect();
          return { w: c.width, h: c.height, cw: r.width, ch: r.height, ir: getComputedStyle(c).imageRendering, labels: [...document.querySelectorAll('#zoomSeg label')].map((l) => l.textContent.trim()), status: document.getElementById('status').textContent };
        });
        expect.soft([m.w, m.h], `zoom ${z * 100}%: backing`).toEqual([320, 240]);
        within(m.cw, (320 * k) / d, LU, `zoom ${z * 100}% (k ${k}): CSS width`);
        within(m.ch, (240 * k) / d, LU, `zoom ${z * 100}% (k ${k}): CSS height`);
        within(m.cw * d, 320 * k, LU * d, `zoom ${z * 100}%: device width`);
        within(m.ch * d, 240 * k, LU * d, `zoom ${z * 100}%: device height`);
        expect.soft(m.ir).toBe('pixelated');
        expect.soft(m.labels.slice(1), 'zoom labels show the real %').toEqual(PCT[d]);
        expect.soft(m.status, `#status says "shown at ${PCT[d][i]}"`).toContain(`shown at ${PCT[d][i]}`);
        expect.soft(m.labels.filter((l) => l.includes('×')), 'no × in a zoom label').toEqual([]);
      }
      await dd.choose('view', 'sheet');
      await expect(dd.status).toHaveText(/sheet developed in/);
      const sheet = await page.evaluate(() => ({ ir: [...document.querySelectorAll('#csheet canvas')].map((c) => getComputedStyle(c).imageRendering), modes: [...document.querySelectorAll('#sheetModeSeg label')].map((l) => l.textContent.trim()) }));
      expect.soft(sheet.ir).toEqual(Array(6).fill('pixelated'));
      expect.soft(sheet.modes.filter((l) => l.includes('×')), 'no × in Detail/Whole frame').toEqual([]);
    });

    test(`VIS-024 (DPR ${d}) Fit uses floor`, async ({ page, dd }) => {
      await dd.goto();
      await dd.sample('harbour');
      const m = await page.evaluate(() => {
        const w = document.getElementById('well'), cs = getComputedStyle(w), c = document.getElementById('cvOut');
        return { aw: w.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), ah: w.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
          cw: c.getBoundingClientRect().width, label: document.querySelector('#zoomSeg label').textContent.trim(), fit: document.querySelector('input[name=zoom][value=fit]').checked };
      });
      const k = Math.max(1, Math.floor(Math.min((m.aw * d) / 320, (m.ah * d) / 240)));
      test.info().annotations.push({ type: 'avail', description: `${m.aw}×${m.ah} → k ${k}` });
      expect.soft(m.fit).toBe(true);
      within(m.cw, (320 * k) / d, LU, `#cvOut CSS width for k = ${k}`);
      expect.soft(m.label).toBe(`Fit (${Math.round((k / d) * 100)}%)`);
      if (Math.abs(m.aw - 854) <= 2 && Math.abs(m.ah - 580) <= 2) expect.soft(m.label, 'the plan\'s label for 854×580').toBe({ 1: 'Fit (200%)', 1.25: 'Fit (240%)', 1.5: 'Fit (200%)', 2: 'Fit (200%)', 3: 'Fit (233%)' }[d]);
    });

    test(`VIS-026 (DPR ${d}) Contact sheet Detail: sizes and the centred crop`, async ({ page, dd }) => {
      await page.addInitScript(KEEP_REPLIES);
      await dd.goto();
      await dd.sample('harbour');
      await dd.choose('view', 'sheet');
      await expect(dd.status).toHaveText(/sheet developed in/);
      const k = Math.max(1, Math.round(2 * d));
      const m = await page.evaluate(() => {
        const sh = window.__dd.sheet;
        const cells = [...document.querySelectorAll('#csheet .cell')].map((cell) => {
          const c = cell.querySelector('canvas'), r = c.getBoundingClientRect(), px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          const f = sh.frames.find((x) => x.method === cell.dataset.method);
          let bad = 0;
          for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
            const o = (y * c.width + x) * 4, p = ((72 + y) * sh.w + 96 + x) * 4;
            if (px[o] !== f.rgba[p] || px[o + 1] !== f.rgba[p + 1] || px[o + 2] !== f.rgba[p + 2] || px[o + 3] !== f.rgba[p + 3]) bad++;
          }
          return { m: cell.dataset.method, w: c.width, h: c.height, cw: r.width, ch: r.height, x: Math.round(cell.getBoundingClientRect().left), bad };
        });
        return { cells, frame: [sh.w, sh.h], pct: document.getElementById('detailPct').textContent, reduced: document.getElementById('reduced').hidden };
      });
      expect.soft(m.frame).toEqual([320, 240]);
      for (const c of m.cells) {
        expect.soft([c.w, c.h], `${c.m} backing`).toEqual([128, 96]);
        within(c.cw, (128 * k) / d, LU, `${c.m} CSS width (k ${k})`);
        within(c.ch, (96 * k) / d, LU, `${c.m} CSS height (k ${k})`);
        expect.soft(c.bad, `${c.m}: canvas pixel (x,y) = frame pixel (96+x, 72+y)`).toBe(0);
      }
      expect.soft(m.pct).toBe({ 1: '200%', 1.25: '240%', 1.5: '200%', 2: '200%', 3: '200%' }[d]);
      const cols = new Set(m.cells.map((c) => c.x)).size;
      if (d === 1) expect.soft(cols, 'columns at DPR 1 (board D3)').toBe(3);
      if (d === 1.25) expect.soft(cols, 'columns at DPR 1.25').toBe(2);
      expect.soft(m.reduced, '#reduced hidden').toBe(true);
    });
  });
}

for (const d of [1.65, 1.1]) { // Windows 150% with Chrome at 110%, and Chrome at 110% alone
  test(`VIS-026 (real DPR ${d}) Contact sheet: every frame ends above its caption, Detail and Whole frame`, async ({ baseURL }) => {
    const { page, dd, errors, close } = await realScreen(d, 1280, 800, baseURL);
    try {
      await dd.sample('harbour');
      await dd.choose('view', 'sheet');
      await expect(dd.status).toHaveText(/sheet developed in/);
      for (const mode of ['detail', 'whole']) {
        await dd.choose('sheetMode', mode);
        await expect.poll(() => page.evaluate(() => document.querySelector('#csheet canvas').width)).toBe(mode === 'detail' ? 128 : 320);
        const cells = await page.evaluate(() => [...document.querySelectorAll('#csheet .cell')].map((c) => ({
          m: c.dataset.method, bottom: c.querySelector('canvas').getBoundingClientRect().bottom, capTop: c.querySelector('.cn').getBoundingClientRect().top, // a rect includes the transform
        })));
        test.info().annotations.push({ type: mode, description: `caption top − frame bottom: ${cells.map((c) => (c.capTop - c.bottom).toFixed(2)).join(', ')}` });
        expect.soft(cells.length, `${mode}: six frames`).toBe(6);
        for (const c of cells) expect.soft(c.bottom, `${mode}, ${c.m}: the painted frame ends at or above its caption (board D3)`).toBeLessThanOrEqual(c.capTop);
      }
    } finally {
      await close();
    }
    expect(errors, 'page errors or console errors').toEqual([]);
  });
}

test('VIS-022 (phone) Method crops are pixelated @phone', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.openSheet('method');
  await expect.poll(() => cropsDrawn(page)).toBe(true);
  const m = await page.evaluate(() => ({ ir: [...document.querySelectorAll('#methodTiles canvas.crop')].map((c) => getComputedStyle(c).imageRendering), fit: document.getElementById('fitPh').textContent.trim() }));
  expect.soft(m.ir).toEqual(Array(6).fill('pixelated'));
  expect.soft(m.fit.includes('×'), 'no × in the Fit label').toBe(false);
});

test.describe('VIS-023 with --force-color-profile=srgb', () => {
  let srgb;
  test.beforeAll(async () => { srgb = await chromium.launch({ channel: 'chrome', headless: !process.env.VIS_HEADED, args: ['--force-color-profile=srgb'] }); }); // VIS_HEADED=1: the §8 R1 headed run
  test.afterAll(async () => { await srgb?.close(); });
  for (const d of DPRS) {
    test(`VIS-023 (DPR ${d}) Never resampled: screen pixels equal the worker's dots`, async ({ baseURL }) => {
      test.setTimeout(120_000);
      const context = await srgb.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: d, baseURL });
      const page = await context.newPage(), errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
      await page.addInitScript(KEEP_REPLIES);
      const { Darkroom } = await import('./pages/darkroom.mjs');
      const dd = new Darkroom(page);
      try {
        await dd.goto();
        await dd.sample('harbour');
        for (const z of ['fit', 1, 2]) {
          await dd.choose('zoom', z);
          await frames2(page);
          const m = await page.evaluate(() => {
            const c = document.getElementById('cvOut'), px = c.getContext('2d').getImageData(0, 0, 320, 240).data, w = window.__dd.render.rgba;
            let bad = 0;
            for (let i = 0; i < px.length; i++) if (px[i] !== w[i]) bad++;
            const r = c.getBoundingClientRect(), dots = [];
            for (let i = 0; i < px.length; i += 4) dots.push((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
            return { bad, len: [px.length, w.length], r: { l: r.left, t: r.top, w: r.width, h: r.height }, dots };
          });
          const what = `zoom ${z}`;
          expect.soft(m.len[0], `${what}: worker print size`).toBe(m.len[1]);
          expect.soft(m.bad, `${what}: getImageData equals the worker's print RGBA`).toBe(0);
          const k = Math.round((m.r.w * d) / 320);
          // the canvas on screen: a device-scale screenshot of the viewport, indexed in device pixels from the
          // canvas's device origin (a fractional clip would be resampled by the capture itself)
          const img = decodePng(await page.screenshot({ scale: 'device' }));
          const ox = Math.round(m.r.l * d), oy = Math.round(m.r.t * d), PAL = [0x0e0d0c, 0xf4f1ea];
          const at = (x, y) => { const p = img.px(x, y); return (p[0] << 16) | (p[1] << 8) | p[2]; };
          const midX = ox + Math.floor(160 * k), midY = oy + Math.floor(120 * k);
          let x0 = midX, x1 = midX, y0 = midY, y1 = midY;
          while (PAL.includes(at(x0 - 1, midY))) x0--;
          while (PAL.includes(at(x1 + 1, midY))) x1++;
          while (PAL.includes(at(midX, y0 - 1))) y0--;
          while (PAL.includes(at(midX, y1 + 1))) y1++;
          expect.soft([x1 - x0 + 1, y1 - y0 + 1], `${what}: painted print is 320k × 240k device px (k ${k}; layout origin ${(m.r.l * d).toFixed(3)}, ${(m.r.t * d).toFixed(3)}; painted from ${x0}, ${y0})`).toEqual([320 * k, 240 * k]);
          let mismatch = 0;
          const colours = new Set();
          for (let y = 0; y < 240 * k; y++) for (let x = 0; x < 320 * k; x++) {
            const v = at(x0 + x, y0 + y);
            colours.add(v);
            if (v !== m.dots[Math.floor(y / k) * 320 + Math.floor(x / k)]) mismatch++;
          }
          expect.soft(mismatch, `${what}: device pixels that differ from their dot (k×k blocks)`).toBe(0);
          expect.soft([...colours].map((v) => `#${v.toString(16).padStart(6, '0')}`).sort(), `${what}: exactly the two palette colours`).toEqual(['#0e0d0c', '#f4f1ea']);
        }
      } finally {
        await context.close();
      }
      expect(errors, 'page errors or console errors').toEqual([]);
    });
  }
});

test('VIS-023 (real DPR 3) Panning at 400%: the print follows the scroll 1:1 and is never nudged', async ({ baseURL }) => {
  const d = 3, { page, dd, errors, close } = await realScreen(d, 1280, 800, baseURL);
  try {
    await dd.sample('harbour');
    await dd.choose('zoom', 4);
    // the print's position in the well's scrolled content (rect + scroll offset): constant while only the scroll moves
    const read = () => page.evaluate(() => {
      const w = document.getElementById('well'), e = document.getElementById('easel'), r = e.getBoundingClientRect();
      return { left: e.style.left, top: e.style.top, x: r.left + w.scrollLeft, y: r.top + w.scrollTop, sl: w.scrollLeft, st: w.scrollTop, over: w.scrollWidth > w.clientWidth && w.scrollHeight > w.clientHeight };
    });
    const s0 = await read(), steps = [];
    expect(s0.over, 'the 400% print overflows the well both ways').toBe(true);
    for (let i = 1; i <= 10; i++) { // a slow pan: one device px a step, as a precision touchpad or a finger moves
      await page.evaluate((d) => { const w = document.getElementById('well'); w.scrollLeft += 1 / d; w.scrollTop += 1 / d; }, d);
      await frames2(page); // the scroll event and its listener have run
      steps.push([`step ${i}`, await read()]);
    }
    await dd.well.focus();
    for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) {
      const before = steps.at(-1)[1];
      await page.keyboard.press(key);
      await page.evaluate(([sl, st]) => new Promise((res) => { // the keyboard scroll has moved and come to rest
        const w = document.getElementById('well');
        let last = '', same = 0;
        const f = () => { const k = `${w.scrollLeft},${w.scrollTop}`; same = k === last ? same + 1 : 0; last = k; if (same >= 3 && k !== `${sl},${st}`) res(true); else requestAnimationFrame(f); };
        requestAnimationFrame(f);
      }), [before.sl, before.st]);
      steps.push([key, await read()]);
    }
    test.info().annotations.push({ type: 'pan', description: `inline left/top ${[...new Set(steps.map(([, s]) => `${s.left || '-'} ${s.top || '-'}`))].join(' | ')} (start ${s0.left || '-'} ${s0.top || '-'}); worst drift ${(Math.max(...steps.map(([, s]) => Math.max(Math.abs(s.x - s0.x), Math.abs(s.y - s0.y)))) * d).toFixed(3)} device px` });
    steps.slice(0, 10).forEach(([what, s], i) => { within(s.sl - s0.sl, (i + 1) / d, 0.01, `${what}: scrollLeft moved by fractions of a CSS px`); within(s.st - s0.st, (i + 1) / d, 0.01, `${what}: scrollTop moved by fractions of a CSS px`); });
    for (const [what, s] of steps) {
      expect.soft([s.left, s.top], `${what} (scroll ${s.sl.toFixed(3)}, ${s.st.toFixed(3)}): #easel inline left/top unchanged`).toEqual([s0.left, s0.top]);
      within(s.x, s0.x, 0.5 / d, `${what}: the print's left edge moved with the scroll, 1:1 to half a device px`);
      within(s.y, s0.y, 0.5 / d, `${what}: the print's top edge moved with the scroll, 1:1 to half a device px`);
    }
  } finally {
    await close();
  }
  expect(errors, 'page errors or console errors').toEqual([]);
});

test.describe('1280×1000', () => {
  test.use({ viewport: { width: 1280, height: 1000 } });
  test('VIS-024 (widths 1060–1080) Fit never rounds k up', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    const rows = [];
    for (let w = 1060; w <= 1080; w++) {
      await page.setViewportSize({ width: w, height: 1000 });
      await frames2(page);
      rows.push(await page.evaluate((vw) => {
        const el = document.getElementById('well'), cs = getComputedStyle(el);
        return { vw, aw: el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), label: document.querySelector('#zoomSeg label').textContent.trim() };
      }, w));
    }
    test.info().annotations.push({ type: 'sweep', description: rows.map((r) => `${r.vw}:${r.aw}:${r.label}`).join(' ') });
    for (const r of rows) expect.soft(r.label, `viewport ${r.vw}, availW ${r.aw}`).toBe(r.aw < 640 ? 'Fit (100%)' : 'Fit (200%)');
    expect.soft(rows.some((r) => r.aw < 640) && rows.some((r) => r.aw >= 640), 'the sweep crosses availW 640').toBe(true);
  });
});

/* VIS-025: the "Reduced view" note (D6) */
const REDUCED = 'Reduced view. Zoom to 100% to judge the pattern.';
async function width1024(page, dd) {
  await dd.widthNum.fill('1024');
  await page.keyboard.press('Tab');
  await newPrint(dd, /1024 × 768/);
}
const wellScrolls = (page) => page.evaluate(() => { const w = document.getElementById('well'); return w.scrollWidth > w.clientWidth; });

test.describe('900×800 at DPR 2', () => {
  test.use({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 2 });
  test('VIS-025 (1, 3) Reduced view at DPR 2, then zoom 100%', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    await width1024(page, dd);
    await expect.soft(page.locator('#zoomSeg label').first()).toHaveText('Fit (50%)');
    await expect.soft(dd.reduced).toBeVisible();
    await expect.soft(dd.reduced).toHaveText(REDUCED);
    expect.soft(await wellScrolls(page), '#well scrolls').toBe(true);
    await dd.choose('zoom', 1);
    await expect.soft(dd.reduced).toBeHidden();
  });
});
test.describe('900×800 at DPR 1', () => {
  test.use({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  test('VIS-025 (2) No note at DPR 1 (D6)', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    await width1024(page, dd);
    await expect.soft(page.locator('#zoomSeg label').first()).toHaveText('Fit (100%)');
    await expect.soft(dd.reduced).toBeHidden();
    expect.soft(await wellScrolls(page), '#well scrolls').toBe(true);
  });
});
test.describe('1000×800 at DPR 2', () => {
  test.use({ viewport: { width: 1000, height: 800 }, deviceScaleFactor: 2 });
  test('VIS-025 (4) Whole frame below 1:1 shows the note (D6)', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    await width1024(page, dd);
    await dd.choose('view', 'sheet');
    await dd.choose('sheetMode', 'whole');
    await expect(dd.status).toHaveText(/sheet developed in/);
    const sizes = await page.locator('#csheet canvas').evaluateAll((cs) => cs.map((c) => [c.getBoundingClientRect().width, c.getBoundingClientRect().height]));
    for (const [w, h] of sizes) { within(w, 512, LU, 'frame CSS width (k 1, 50%)'); within(h, 384, LU, 'frame CSS height'); }
    await expect.soft(dd.reduced).toBeVisible();
  });
});
for (const [name, dev] of [['Phone', PHONE], ['Small phone', SMALL_PHONE]]) {
  test.describe(name, () => {
    test.use(dev);
    test(`VIS-025 (5, ${name}) Reduced view readable in full @phone`, async ({ page, dd }) => {
      await dd.goto();
      await dd.sample('harbour');
      await dd.openSheet('width');
      await dd.widthNum.fill('1024');
      await dd.sheetDone.click();
      await newPrint(dd, /1024 × 768/);
      await expect.soft(dd.reduced).toBeVisible();
      const m = await page.evaluate(() => {
        const r = document.getElementById('reduced'), rr = r.getBoundingClientRect(), w = document.getElementById('wellWrap').getBoundingClientRect();
        return { sw: r.scrollWidth, cw: r.clientWidth, inside: rr.left >= w.left - 0.5 && rr.right <= w.right + 0.5 && rr.top >= w.top - 0.5 && rr.bottom <= w.bottom + 0.5, text: r.textContent };
      });
      expect.soft(m.text).toBe(REDUCED);
      expect.soft(m.sw, `#reduced readable in full (scrollWidth ${m.sw} ≤ clientWidth ${m.cw})`).toBeLessThanOrEqual(m.cw);
      expect.soft(m.inside, '#reduced inside #wellWrap').toBe(true);
    });
  });
}

/* VIS-027: phone method crops */
const at371 = (dev) => ({ ...dev, viewport: { width: 371, height: 812 } }); // tiles 99.66 px wide inside: clientWidth rounds to 100
for (const [name, dev] of [['Phone', PHONE], ['375×812 DPR 2', PHONE_D2], ['Small phone', SMALL_PHONE], ['371×812 DPR 3', at371(PHONE)], ['371×812 DPR 2', at371(PHONE_D2)]]) {
  test.describe(name, () => {
    test.use(dev);
    test(`VIS-027 (${name}) Phone method crops: 50×37 dots at 200%, whole steps when narrow @phone`, async ({ page, dd }) => {
      await page.addInitScript(KEEP_REPLIES);
      await dd.goto();
      await dd.sample('harbour');
      await dd.openSheet('method');
      await expect.poll(() => cropsDrawn(page)).toBe(true);
      await settle(page, '#panel');
      const d = dev.deviceScaleFactor, k2 = Math.max(1, Math.round(2 * d));
      const tiles = await page.evaluate(() => {
        const sh = window.__dd.sheet;
        return [...document.querySelectorAll('#methodTiles label.t')].map((t) => {
          const cs = getComputedStyle(t), c = t.querySelector('canvas.crop'), r = c.getBoundingClientRect(), px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          const f = sh.frames.find((x) => x.method === c.dataset.method);
          let bad = 0;
          for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
            const o = (y * c.width + x) * 4, p = ((101 + y) * sh.w + 135 + x) * 4;
            if (px[o] !== f.rgba[p] || px[o + 1] !== f.rgba[p + 1] || px[o + 2] !== f.rgba[p + 2]) bad++;
          }
          // Masks drawn over the crop (board M2), as [l, t, r, b] in CSS px: the selected tile's check badge and the
          // crop's rounded corners (the radius scaled by the canvas's transform, if any).
          const masks = [], a = getComputedStyle(t, '::after'), tr = t.getBoundingClientRect();
          if (a.content !== 'none') {
            const right = tr.right - parseFloat(cs.borderRightWidth) - parseFloat(a.right), top = tr.top + parseFloat(cs.borderTopWidth) + parseFloat(a.top);
            masks.push([right - parseFloat(a.width), top, right, top + parseFloat(a.height)]);
          }
          const rad = parseFloat(getComputedStyle(c).borderTopLeftRadius) * (r.width / parseFloat(getComputedStyle(c).width));
          if (rad > 0) masks.push([r.left, r.top, r.left + rad, r.top + rad], [r.right - rad, r.top, r.right, r.top + rad], [r.left, r.bottom - rad, r.left + rad, r.bottom], [r.right - rad, r.bottom - rad, r.right, r.bottom]);
          // the content width unrounded: .t is border-box, and clientWidth rounds to whole px
          const content = parseFloat(cs.width) - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
          return { m: c.dataset.method, content, w: c.width, h: c.height, r: { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }, bad, masks, rad };
        });
      });
      for (const t of tiles) {
        const k = Math.min(k2, Math.floor((t.content * d) / 50));
        expect.soft([t.w, t.h], `${t.m} backing`).toEqual([50, 37]);
        within(t.r.w, (50 * k) / d, LU, `${t.m}: rendered width 50·k/d with k = min(${k2}, floor(${t.content.toFixed(2)}·${d}/50)) = ${k}`);
        within(t.r.h, (37 * k) / d, LU, `${t.m}: rendered height 37·k/d`);
        expect.soft(t.bad, `${t.m}: pixels = frame pixels at offset (135, 101)`).toBe(0);
        const kr = Math.round((t.r.w * d) / 50), { img } = await snap(page);
        // a block under the badge or in a rounded corner is not counted (as UI-045 and UI-069 mask the easel's overlays)
        const masked = (x0, y0) => t.masks.some(([l, tp, r, b]) => x0 / d < r && (x0 + kr) / d > l && y0 / d < b && (y0 + kr) / d > tp);
        const unevenAt = (ox, oy) => {
          let n = 0;
          for (let by = 0; by < 37; by++) for (let bx = 0; bx < 50; bx++) {
            if (masked(ox + bx * kr, oy + by * kr)) continue;
            const ref = img.px(ox + bx * kr, oy + by * kr);
            let ok = true;
            for (let y = 0; ok && y < kr; y++) for (let x = 0; ok && x < kr; x++) if (!near(img.px(ox + bx * kr + x, oy + by * kr + y), ref, 0)) ok = false;
            if (!ok) n++;
          }
          return n;
        };
        // the best block phase: the device origin rounded down, to nearest or up
        const phases = (v) => [...new Set([Math.floor(v), Math.round(v), Math.ceil(v)])];
        const uneven = Math.min(...phases(t.r.l * d).flatMap((ox) => phases(t.r.t * d).map((oy) => unevenAt(ox, oy))));
        const ox = Math.round(t.r.l * d), oy = Math.round(t.r.t * d);
        const seen = new Set(), inset = Math.ceil(5 * d);
        for (let y = oy + inset; y < oy + 37 * kr - inset; y++) for (let x = ox + inset; x < ox + 50 * kr - inset; x++) seen.add(img.px(x, y).join());
        test.info().annotations.push({ type: t.m, description: `crop at device (${(t.r.l * d).toFixed(3)}, ${(t.r.t * d).toFixed(3)}), ${50 * kr}×${37 * kr}: ${seen.size} distinct colours inside its rounded corners (a 1-bit crop has 2); masked: ${t.masks.length % 4 === 1 ? 'the check badge, ' : ''}corners of radius ${t.rad.toFixed(3)} px` });
        expect.soft(uneven, `${t.m}: k×k blocks (k ${kr}) outside the masks that are not uniform in a device-scale screenshot`).toBe(0);
      }
    });
  });
}

/* ------------------------------------------------------------------ VIS-028 to VIS-031: widths and the panel */

for (const [w, h] of [[1440, 900], [1280, 800], [1100, 800], [1000, 800], [900, 800], [800, 800], [761, 800]]) {
  test.describe(`${w}×${h}`, () => {
    test.use({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    test(`VIS-028 (${w}×${h}) Desktop widths: no overlap, no clipped label, no horizontal scroll`, async ({ page, dd }) => {
      test.setTimeout(120_000);
      const big = tooLargeFile(), problems = [];
      const check = async (state) => problems.push(...(await page.evaluate(layoutCheck, { mode: 'desk' })).map((p) => `${state}: ${p}`));
      // board D2: four equal frames on the film strip, so equal canvases (±0.5 px) and caption tops in line (±0.5 px)
      const strip = async (state) => {
        const fr = await page.evaluate(() => [...document.querySelectorAll('#strip .fr')].map((b) => { const c = b.querySelector('canvas').getBoundingClientRect(); return [c.width, c.height, b.querySelector('span').getBoundingClientRect().top]; }));
        const spread = (i) => Math.max(...fr.map((f) => f[i])) - Math.min(...fr.map((f) => f[i]));
        if (fr.length !== 4 || spread(0) > 0.5 || spread(1) > 0.5 || spread(2) > 0.5) problems.push(`${state}: film-strip frames not equal: ${fr.map((f) => `${f[0].toFixed(2)}×${f[1].toFixed(2)}, caption top ${f[2].toFixed(2)}`).join(' | ')}`);
      };
      await dd.goto();
      await strip('D2 without the error');
      await dd.openFile(heic());
      await expect(dd.dropErr).toBeVisible();
      await check('D2 with the HEIC error');
      await strip('D2 with the HEIC error');
      await dd.sample('harbour');
      await dd.cmp.click();
      await check('Preview, Compare on');
      await dd.choose('view', 'sheet');
      await expect(dd.status).toHaveText(/sheet developed in/);
      await check('Contact sheet Detail');
      await dd.choose('view', 'preview');
      await dd.openExport();
      await check('export popover');
      await page.keyboard.press('Escape');
      await expect(dd.exportDlg).toBeHidden();
      await dd.openFile(big);
      await expect(page.locator('.toast.err')).toBeVisible();
      await check('error toast');
      await page.locator('.toast.err button').click();
      await dd.helpBtn.click();
      await expect(dd.helpDlg).toBeVisible();
      await check('Help');
      expect(problems).toEqual([]);
    });
  });
}

test('VIS-029 Narrow desktop 761–1100 px (D12)', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await dd.cmp.click();
  const read = () => page.evaluate(() => {
    const $ = (q) => document.querySelector(q), R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const bar = [...document.querySelectorAll('.stage-bar')].find((b) => b.getClientRects().length);
    const sr = (el) => { for (let a = el; a; a = a.parentElement) if (getComputedStyle(a).clip === 'rect(0px, 0px, 0px, 0px)') return true; return false; };
    const labels = [...bar.querySelectorAll('label, .vlabel, legend')].filter((el) => el.getClientRects().length && el.getBoundingClientRect().width > 1 && !sr(el)).map((el) => ({ text: el.textContent.replace(/\s+/g, ' ').trim(), sw: el.scrollWidth, cw: el.clientWidth, r: R(el) }));
    return { sub: $('.sub').getClientRects().length > 0, open: { r: R($('#openBtn')), text: $('#openBtn').innerText.trim(), txt: (() => { const t = $('#openBtn .btxt'), q = t.getBoundingClientRect(); return (q.width <= 1 && q.height <= 1) || getComputedStyle(t).clip === 'rect(0px, 0px, 0px, 0px)'; })() }, bar: { id: bar.id, r: R(bar) }, cmpRow: R($('#barPreview .l')), zoom: R($('#zoomSeg')), wrap: R($('#wellWrap')), labels, vw: innerWidth };
  });
  const fully = (m, w) => {
    for (const l of m.labels) {
      expect.soft(l.sw <= l.cw + 1 || l.cw === 0, `${w}: "${l.text}" not ellipsised (${l.sw} > ${l.cw})`).toBe(true);
      expect.soft(l.r.l >= -0.5 && l.r.r <= m.vw + 0.5, `${w}: "${l.text}" inside the viewport`).toBe(true);
    }
  };
  for (const w of [1101, 1100, 1001, 1000, 761]) {
    await page.setViewportSize({ width: w, height: 800 });
    await frames2(page);
    const m = await read();
    expect.soft(m.sub, `${w}: .sub ${w > 1100 ? 'visible' : 'not rendered'}`).toBe(w > 1100);
    if (w >= 1001) {
      expect.soft(m.open.text, `${w}: Open photo text`).toBe('Open photo');
      expect.soft(m.open.r.w, `${w}: #openBtn wider than 44`).toBeGreaterThan(44);
    } else {
      within(m.open.r.w, 44, 0.5, `${w}: #openBtn width`); within(m.open.r.h, 44, 0.5, `${w}: #openBtn height`);
      expect.soft(m.open.txt, `${w}: icon only (the text is visually hidden)`).toBe(true);
      await expect.soft(dd.openBtn).toHaveAccessibleName('Open photo');
    }
    if (w >= 1001 && w <= 1100) {
      within(m.bar.r.h, 60, 0.5, `${w}: stage bar height (one row)`);
      expect.soft(m.zoom.t < m.cmpRow.b && m.zoom.b > m.cmpRow.t, `${w}: one row`).toBe(true);
    }
    if (w === 761) {
      expect.soft(m.zoom.t, '761: #zoomSeg below the Compare row').toBeGreaterThanOrEqual(m.cmpRow.b - 0.5);
      expect.soft(m.bar.r.h, '761: the bar grows').toBeGreaterThan(60);
      expect.soft(m.wrap.t, '761: #wellWrap below the bar').toBeGreaterThanOrEqual(m.bar.r.b - 0.5);
    }
    fully(m, `${w} Preview`);
    expect.soft(m.labels.map((l) => l.text).filter((t) => /^(Compare|Fit \(\d+%\)|100%|200%|400%)$/.test(t)).length, `${w}: bar labels present`).toBe(5);
    if (w === 1000 || w === 761) {
      await dd.choose('view', 'sheet');
      await expect(dd.status).toHaveText(/sheet developed in/);
      await frames2(page);
      const s = await read();
      fully(s, `${w} Contact sheet`);
      expect.soft(s.labels.map((l) => l.text).filter((t) => ['One photo, six methods. Same palette, width and exposure.', 'Whole frame', 'Detail 200%'].includes(t)).length, `${w}: sheet bar labels present`).toBe(3);
      await dd.choose('view', 'preview');
    }
  }
});

for (const [name, dev] of [['760×1000 DPR 2', { viewport: { width: 760, height: 1000 }, deviceScaleFactor: 2, isMobile: false, hasTouch: false }], ['Phone', PHONE], ['Small phone', SMALL_PHONE]]) {
  test.describe(name, () => {
    test.use(dev);
    test(`VIS-030 (${name}) Phone widths 760, 375 and 320${dev.isMobile ? ' @phone' : ''}`, async ({ page, dd }) => {
      test.setTimeout(120_000);
      const big = tooLargeFile(), problems = [];
      const check = async (state, opts = {}) => problems.push(...(await page.evaluate(layoutCheck, { mode: 'phone', ...opts })).map((p) => `${state}: ${p}`));
      const tab = async (t) => { await page.locator(`#tab-${t}`).click(); await expect(page.locator(`#tab-${t}`)).toHaveAttribute('aria-selected', 'true'); await settle(page, '#panel'); };
      await dd.goto();
      await check('empty');
      await dd.sample('harbour');
      await check('Preview', { exportPh: true });
      await dd.openSheet('width');
      await settle(page, '#panel');
      await check('Width sheet', { sheet: true });
      await tab('method');
      await expect.poll(() => cropsDrawn(page)).toBe(true);
      await check('Method sheet', { sheet: true });
      await tab('palette');
      await page.locator('label').filter({ has: dd.radio('palette', 'photo') }).click();
      await newPrint(dd, /colours from the photo/);
      await check('Palette sheet, From this photo', { sheet: true });
      await page.locator('#editPhotoPal').click();
      await expect(dd.palEditor).toBeVisible();
      await check('custom editor page', { sheet: true });
      await tab('exposure');
      await page.locator('#fine summary').click();
      await expect(dd.fine).toHaveAttribute('open', '');
      await settle(page, '#fine');
      await check('Exposure sheet, Fine-tune open', { sheet: true });
      await dd.sheetDone.click();
      await expect(dd.app).not.toHaveClass(/sheet-open/);
      await settle(page, '#panel');
      await dd.openExport();
      await check('export sheet');
      await page.keyboard.press('Escape');
      await expect(dd.exportDlg).toBeHidden();
      await dd.helpBtn.click();
      await expect(dd.helpDlg).toBeVisible();
      await check('Help', { exportPh: true });
      await page.keyboard.press('Escape');
      await dd.openFile(big);
      await expect(page.locator('.toast.err')).toBeVisible();
      await check('error toast', { exportPh: true });
      expect(problems).toEqual([]);
    });
  });
}

test('VIS-031 Panel column: 336 px, thin scrollbar, bottom fade', async ({ page, dd }) => {
  await dd.goto();
  await dd.sample('harbour');
  await page.locator('#fine summary').click();
  await expect(dd.fine).toHaveAttribute('open', '');
  const st = await dd.panel.evaluate((p) => { const cs = getComputedStyle(p); return { w: p.getBoundingClientRect().width, oy: cs.overflowY, sw: cs.scrollbarWidth, sc: cs.scrollbarColor, more: p.scrollHeight > p.clientHeight }; });
  within(st.w, 336, 0.5, '#panel width');
  expect.soft([st.oy, st.sw, st.sc]).toEqual(['auto', 'thin', 'rgb(168, 87, 76) rgba(0, 0, 0, 0)']);
  expect.soft(st.more, 'the panel overflows at 1280×800').toBe(true);
  const fade = () => page.evaluate(() => +getComputedStyle(document.querySelector('.fade')).opacity);
  await dd.panel.evaluate((p) => { p.scrollTop = 0; p.dispatchEvent(new Event('scroll')); });
  await expect.soft.poll(fade, { timeout: 2000 }).toBe(1);
  expect.soft(await page.evaluate(() => getComputedStyle(document.querySelector('.fade')).pointerEvents)).toBe('none');
  // with the scrollbar present no label is clipped
  const clip = await page.evaluate(() => ({
    n: [...document.querySelectorAll('.t .n')].filter((n) => n.scrollWidth > n.clientWidth).map((n) => n.textContent),
    widths: [...document.querySelectorAll('#widthSeg label')].map((l) => { const s = l.querySelector('.num'), a = s.getBoundingClientRect(), b = l.getBoundingClientRect(); return [s.textContent, l.scrollWidth <= l.clientWidth && a.left >= b.left - 0.5 && a.right <= b.right + 0.5]; }),
  }));
  expect.soft(clip.n, 'tile names clipped by the scrollbar').toEqual([]);
  expect.soft(clip.widths).toEqual([['128', true], ['256', true], ['320', true], ['480', true], ['640', true]]);
  await dd.panel.evaluate((p) => { p.scrollTop = p.scrollHeight; p.dispatchEvent(new Event('scroll')); });
  await expect.soft.poll(fade, { timeout: 2000 }).toBe(0);
  await page.setViewportSize({ width: 1280, height: 1600 });
  await frames2(page);
  expect.soft(await dd.panel.evaluate((p) => p.scrollHeight > p.clientHeight), 'no overflow at 1280×1600').toBe(false);
  await expect.soft.poll(fade, { timeout: 2000 }).toBe(0);
});
