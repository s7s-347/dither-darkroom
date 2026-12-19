// UI-A: TEST_PLAN §4.3, UI-001 to UI-038 (UI-023 is an agent review, not here).
// Every expected value comes from the plan's Expected column and the spec it cites (§1: the code is never the oracle);
// src/ was read only for element ids and how to drive a feature.
import { test, expect, F, payload } from './fixtures.mjs';
import { installWorkerSpy } from './helpers/worker-spy.mjs';
import AxeBuilder from '@axe-core/playwright';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

/* ---------------- spec data (§2.4) ---------------- */

const BIT1 = ['#0e0d0c', '#f4f1ea'];
const SILVER4 = ['#141414', '#5e5d5b', '#a9a7a2', '#f4f1ea'];
const SEPIA4 = ['#2b1d14', '#6b4a2e', '#b98c5e', '#f1dcb8'];
const POCKET = ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'];
const RETRO16 = ['#1a1c2c', '#5d275d', '#b13e53', '#ef7d57', '#ffcd75', '#a7f070', '#38b764', '#257179', '#29366f', '#3b5dc9', '#41a6f6', '#73eff7', '#f4f4f4', '#94b0c2', '#566c86', '#333c57'];
const HINT = 'Drop, open or paste a photo · Ctrl+O opens the file picker · Ctrl+V pastes';
const HEIC = (n) => `Couldn't read “${n}”. This browser can't open HEIC photos. Try a JPG, PNG, GIF, WebP, AVIF or BMP.`;
const TOO_LARGE = (n) => `Couldn't open ${n}. It's too large for this browser to decode. Try a smaller copy or a screenshot of it.`;
// [radio value (app id), name, description] in board order (DESIGN_NOTES Method)
const METHODS = [
  ['threshold', 'Threshold', 'flat, no grain'],
  ['bayer4', 'Bayer 4×4', 'cross-hatch, visible steps'],
  ['bayer8', 'Bayer 8×8', 'cross-hatch, smoother tones'],
  ['blue', 'Blue noise', 'even grain'],
  ['fs', 'Floyd–Steinberg', 'fine detail, natural'],
  ['atkinson', 'Atkinson', 'crisp, high contrast'],
];

/* ---------------- helpers ---------------- */

const norm = (t) => String(t).replace(/\s+/g, ' ').trim();
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const missing = (actual, allowed) => actual.filter((c) => !allowed.includes(c));

/** What a user sees: innerText (hidden parts left out, blocks separated) without CSS text-transform, whitespace normalised. */
const seen = (loc) => loc.evaluate((el) => {
  const st = document.head.appendChild(document.createElement('style'));
  st.textContent = '*{text-transform:none!important}';
  const t = el.innerText;
  st.remove();
  return t.replace(/\s+/g, ' ').trim();
});

/** Load with the worker spy, so "Developed" can be tied to the newest request. */
async function start(page, dd) {
  await installWorkerSpy(page);
  await dd.goto();
}

/** §2.3 Developed, for the print of the newest request (a status left over from the previous print doesn't count). */
async function settled(page, dd, timeout = 30_000) {
  await expect.poll(() => page.evaluate(() => {
    const log = window.__spy.log, job = (e) => e.type === 'render' || e.type === 'sheet';
    const last = log.filter((e) => e.dir === 'out' && job(e)).at(-1);
    return !!last && log.some((e) => e.dir === 'in' && job(e) && e.id === last.id);
  }), { timeout }).toBe(true);
  await dd.developed(timeout);
}
/** A photo named `name` is on the easel and its print has developed. */
async function opened(page, dd, name, timeout = 30_000) {
  await expect(dd.$('pName')).toHaveAttribute('title', name, { timeout });
  await settled(page, dd, timeout);
}

/** Click `button`; the file chooser must open within 1 s; choose `files`. */
async function pick(page, button, files, how = 'click') {
  const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 1_000 }), button[how]()]);
  await fc.setFiles(files);
  return fc;
}

/** The distinct colours of a canvas, as sorted #rrggbb. */
const colours = (page, sel = '#cvOut') => page.locator(sel).evaluate((cv) => {
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data, set = new Set();
  for (let i = 0; i < d.length; i += 4) set.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
  return [...set].map((v) => '#' + v.toString(16).padStart(6, '0')).sort();
});
const dims = (page, sel = '#cvOut') => page.locator(sel).evaluate((cv) => [cv.width, cv.height]);
const digest = (page) => page.locator('#cvOut').evaluate(async (cv) => {
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  return `${cv.width}×${cv.height}:` + [...new Uint8Array(await crypto.subtle.digest('SHA-256', d))].map((b) => b.toString(16).padStart(2, '0')).join('');
});
/** Largest |channel − v| over every pixel of #cvOut. */
const offGrey = (page, v) => page.locator('#cvOut').evaluate((cv, v) => {
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  let worst = 0;
  for (let i = 0; i < d.length; i += 4) worst = Math.max(worst, Math.abs(d[i] - v), Math.abs(d[i + 1] - v), Math.abs(d[i + 2] - v));
  return worst;
}, v);
const swatches = (page) => page.locator('#swatches input[type=color]').evaluateAll((els) => els.map((e) => e.value));
const focusInfo = (page) => page.evaluate(() => {
  const a = document.activeElement;
  return { body: !a || a === document.body, visible: !!a && a.checkVisibility() && a.getClientRects().length > 0, id: a?.id ?? '' };
});
async function keys(page, loc, key, n) {
  await loc.focus();
  for (let i = 0; i < n; i++) await page.keyboard.press(key);
}
/** Centre of a range's thumb (the thumb is 20 px wide in app.css). */
async function thumb(range) {
  await range.scrollIntoViewIfNeeded(); // the panel scrolls; mouse input needs the slider on screen
  const b = await range.boundingBox(), [v, min, max] = await range.evaluate((el) => [+el.value, +el.min, +el.max]);
  return { x: b.x + 10 + ((v - min) / (max - min)) * (b.width - 20), y: b.y + b.height / 2 };
}
/** A DataTransfer holding a file fetched from the server (UI-007 steps). */
const fileTransfer = (page, url, name, type) => page.evaluateHandle(async ({ url, name, type }) => {
  const dt = new DataTransfer();
  dt.items.add(new File([await (await fetch(url)).blob()], name, { type }));
  return dt;
}, { url, name, type });
const throttle = async (page, rate) => (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate });

/** OKLab L of a #rrggbb colour (Ottosson's matrices), an independent reference for "dark to light". */
function oklabL(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
}
const rgbToHex = (rgb) => '#' + rgb.match(/\d+/g).slice(0, 3).map((v) => (+v).toString(16).padStart(2, '0')).join('');

/* Local fixtures written by the tests (§2.4 "Local, made by the case"): an 8-bit RGB PNG writer and a JPEG header. */
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = (buf) => { let c = -1; for (const x of buf) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
function chunk(type, data = Buffer.alloc(0)) {
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** px(x, y) → [r, g, b]; with px = null only IHDR and IEND (a size and no pixels, UI-015). */
function png(w, h, px) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr)];
  if (px) {
    const raw = Buffer.alloc((1 + 3 * w) * h);
    for (let y = 0, o = 0; y < h; y++) { o++; for (let x = 0; x < w; x++) { const c = px(x, y); raw[o++] = c[0]; raw[o++] = c[1]; raw[o++] = c[2]; } }
    parts.push(chunk('IDAT', deflateSync(raw)));
  }
  parts.push(chunk('IEND'));
  return Buffer.concat(parts);
}
/** SOI, a baseline SOF0 for h lines × w samples per line with 3 components, EOI. */
const sof0 = (w, h) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 0xff, 0xd9]);
const local = (info, name, bytes) => { const p = info.outputPath(name); writeFileSync(p, bytes); return p; };

/* ---------------- empty state ---------------- */

test('UI-001 Empty state content (desktop, board D2)', async ({ page, dd }) => {
  await dd.goto();
  await expect(dd.drop).toBeVisible();
  expect(await seen(dd.drop.locator('h2'))).toBe('Drop a photo on the easel');
  await expect(dd.drop.getByText('Any size: big photos are reduced on this device first.', { exact: true })).toBeVisible();
  await expect(dd.$('dropOpen')).toBeVisible();
  expect(await seen(dd.$('dropOpen'))).toBe('Open photo');
  await expect(dd.$('dropPaste')).toBeVisible();
  expect(await seen(dd.$('dropPaste'))).toBe('Paste (Ctrl+V)');
  const lead = dd.drop.getByText('No photo? Develop a sample:', { exact: true });
  await expect(lead).toBeVisible();
  const samples = dd.drop.locator('[data-sample]');
  await expect(samples).toHaveCount(4);
  const captions = [];
  for (const b of await samples.all()) { await expect(b).toBeVisible(); captions.push(await seen(b)); }
  expect(captions).toEqual(['Harbour', 'Test chart', 'Gradient', 'Fern']);
  expect(await lead.evaluate((p) => [...document.querySelectorAll('[data-sample]')].every((b) => p.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)), 'the sample buttons follow the lead').toBe(true);
  expect(await seen(dd.drop.locator('.privacy'))).toBe('Nothing is uploaded. Everything runs on this device.');
  await expect(dd.$('barEmpty')).toHaveText('No photo on the easel yet');
  await expect(dd.easel).toBeHidden();
  await expect(dd.csheet).toBeHidden();
});

test('UI-002 Empty state: inert sections, Export disabled, status hint @a11y', async ({ page, dd }) => {
  await dd.goto();
  for (const id of ['sec-width', 'sec-method', 'sec-palette', 'sec-exposure']) await expect(dd.$(id), id).toHaveJSProperty('inert', true);
  await expect(dd.$('sec-photo')).toHaveJSProperty('inert', false);
  await expect(dd.$('sec-photo').getByText('Open a photo to start. Everything below waits for it.', { exact: true })).toBeVisible();
  await expect(dd.exportBtn).toBeDisabled();
  await expect(dd.viewSet).toHaveJSProperty('disabled', true);
  const walk = [];
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    walk.push(await page.evaluate(() => {
      const a = document.activeElement;
      return { el: a === document.body ? 'body' : `${a.tagName.toLowerCase()}#${a.id}${a.dataset?.sample ? `[${a.dataset.sample}]` : ''}`, inert: !!a.closest('[inert]'), view: a.matches('input[name=view]') };
    }));
  }
  test.info().annotations.push({ type: 'tab order', description: walk.map((w) => w.el).join(' → ') });
  expect(walk[0].el).toBe('button#openBtn');
  expect(walk.filter((w) => w.view)).toEqual([]);
  expect(walk.filter((w) => w.inert)).toEqual([]);
  await page.locator('label').filter({ has: dd.radio('method', 'atkinson') }).click({ force: true });
  await expect(dd.radio('method', 'fs')).toBeChecked();
  await expect(dd.status).toHaveText(HINT);
  const list = (r) => r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(' ')) }));
  const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
  const rest = await new AxeBuilder({ page }).include('#panel').include('#stage').withTags(tags).disableRules(['color-contrast']).analyze();
  const contrast = await new AxeBuilder({ page }).include('#panel').include('#stage').exclude('[inert]').withRules(['color-contrast']).analyze();
  expect.soft(list(rest), 'axe, every rule but color-contrast').toEqual([]);
  expect.soft(list(contrast), 'axe color-contrast, [inert] excluded (Q10)').toEqual([]);
});

test('UI-003 Phone empty state (M5) @phone', async ({ dd }) => {
  await dd.goto();
  expect(await seen(dd.drop.locator('h2'))).toBe('Choose a photo');
  await expect(dd.$('dropOpen')).toBeVisible();
  expect(await seen(dd.$('dropOpen'))).toBe('Choose photo');
  await expect(dd.$('dropPaste')).toBeVisible();
  expect(await seen(dd.$('dropPaste'))).toBe('Paste');
  const samples = dd.drop.locator('[data-sample]');
  await expect(samples).toHaveCount(4);
  for (const b of await samples.all()) await expect(b).toBeVisible();
  expect(await seen(dd.drop.locator('.privacy'))).toBe('Nothing is uploaded.');
  await expect(dd.dock).toHaveJSProperty('inert', true);
  const words = [];
  for (const b of await dd.dock.locator('button').all()) words.push(await seen(b));
  expect(words).toEqual(['Width', 'Method', 'Palette', 'Exposure']);
  for (const el of [dd.cmpPh, dd.fitPh, dd.exportPh, dd.status]) await expect(el).toBeHidden();
});

/* ---------------- opening photos ---------------- */

test('UI-004 Open through every picker button (desktop) @big', async ({ page, dd }) => {
  test.setTimeout(180_000);
  await start(page, dd);
  let choosers = 0;
  page.on('filechooser', () => choosers++);
  const step = async (button, file) => {
    const before = choosers, fc = await pick(page, button, F(file)); // pick() fails unless the chooser opens within 1 s
    expect(fc.isMultiple()).toBe(false);
    await opened(page, dd, file, 90_000);
    expect(choosers - before, `file choosers raised by one click (${file})`).toBe(1);
  };
  await step(dd.$('dropOpen'), 'tall-768x1024.png');
  await expect(dd.drop).toBeHidden();
  await expect(dd.easel).toBeVisible();
  await expect(dd.$('barPreview')).toBeVisible();
  await expect(dd.readout).toHaveText('768 × 1024 photo → 320 × 427 print');
  await step(dd.$('changeBtn'), 'narrow-300x200.png');
  await expect(dd.readout).toHaveText('300 × 200 photo → 256 × 171 print');
  await step(dd.openBtn, 'big-8064x6048.jpg');
  await expect(dd.readout).toHaveText('8064 × 6048 photo → 256 × 192 print');
  expect(await dims(page)).toEqual([256, 192]);
  await expect(dd.$('changeBtn')).toHaveAccessibleName('Change photo');
});

test('UI-005 Ctrl+O opens the picker, also from text fields (D1)', async ({ page, dd }) => {
  await start(page, dd);
  const url = page.url();
  const ctrlO = async (where) => {
    await Promise.all([page.waitForEvent('filechooser', { timeout: 1_000 }), page.keyboard.press('Control+O')]);
    expect(page.url(), `url after Ctrl+O ${where}`).toBe(url);
  };
  expect((await focusInfo(page)).body, 'focus on body').toBe(true);
  await ctrlO('on the empty page');
  await dd.sample('harbour');
  await dd.choose('palette', 'custom');
  await dd.hexIn.click();
  await page.keyboard.type('ab');
  await ctrlO('in #hexIn');
  await expect(dd.hexIn).toHaveValue('ab');
  await dd.widthNum.focus();
  await ctrlO('in #widthNum');
});

test('UI-006 Phone: Choose photo and the Open icon @phone', async ({ page, dd }) => {
  await start(page, dd);
  let choosers = 0;
  page.on('filechooser', () => choosers++);
  await pick(page, dd.$('dropOpen'), F('narrow-300x200.png'), 'tap');
  await opened(page, dd, 'narrow-300x200.png');
  expect(choosers).toBe(1);
  await expect(dd.easel).toBeVisible();
  await expect(dd.dock).toHaveJSProperty('inert', false);
  await expect(dd.exportPh).toBeVisible();
  await expect(dd.exportPh).toBeEnabled();
  await expect(dd.openIcon).toHaveAccessibleName('Open photo');
  await pick(page, dd.openIcon, F('tall-768x1024.png'), 'tap');
  await opened(page, dd, 'tall-768x1024.png');
  expect(choosers).toBe(2);
  expect(await dims(page)).toEqual([256, 341]);
  const file = page.locator('#file');
  expect((await file.getAttribute('accept') ?? '').split(',').map((a) => a.trim())).toContain('image/*');
  expect(await file.evaluate((el) => el.hasAttribute('capture'))).toBe(false);
});

test('UI-007 Drag and drop before a photo', async ({ page, dd }) => {
  await start(page, dd);
  const drop = async (dt) => {
    await dd.well.dispatchEvent('dragenter', { dataTransfer: dt });
    await expect(dd.$('replace'), 'no "Drop to replace" before a photo').toBeHidden();
    await dd.well.dispatchEvent('dragover', { dataTransfer: dt });
    await dd.well.dispatchEvent('drop', { dataTransfer: dt });
  };
  await drop(await fileTransfer(page, '/tests/fixtures/notes.txt', 'notes.txt', 'text/plain'));
  await expect(dd.dropErr).toBeVisible();
  await expect(dd.dropErr).toHaveAttribute('role', 'alert');
  await expect(dd.dropErr).toContainText('“notes.txt”');
  await expect(dd.drop).toBeVisible();
  await expect(dd.easel).toBeHidden();
  await drop(await fileTransfer(page, '/tests/fixtures/narrow-300x200.png', 'narrow-300x200.png', 'image/png'));
  await opened(page, dd, 'narrow-300x200.png');
  await expect(dd.dropErr).toBeHidden();
});

test('UI-008 "Drop to replace" overlay over a loaded photo', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await dd.choose('width', 640);
  await settled(page, dd);
  const dt = await fileTransfer(page, '/tests/fixtures/narrow-300x200.png', 'narrow-300x200.png', 'image/png');
  const replace = dd.$('replace');
  await dd.well.dispatchEvent('dragenter', { dataTransfer: dt });
  await expect(replace).toBeVisible();
  await expect(replace).toContainText('Drop to replace');
  await expect(replace).toContainText('Harbour (sample)');
  await dd.well.dispatchEvent('dragleave', { dataTransfer: dt });
  await expect(replace).toBeHidden();
  await dd.well.dispatchEvent('dragenter', { dataTransfer: dt });
  await dd.well.dispatchEvent('drop', { dataTransfer: dt });
  await expect(replace).toBeHidden();
  await opened(page, dd, 'narrow-300x200.png');
  await expect(dd.radio('width', 256)).toBeChecked();
  const text = await page.evaluateHandle(() => { const d = new DataTransfer(); d.setData('text/plain', 'hello'); return d; });
  await dd.well.dispatchEvent('dragenter', { dataTransfer: text });
  await expect(replace).toBeHidden();
});

test('UI-009 Ctrl+V uses the paste event; ignored in text fields', async ({ page, context, dd }) => {
  await context.grantPermissions(['clipboard-write']); // clipboard-read is never granted
  const pasteEvent = (file, name, target) => page.evaluate(async ({ file, name, target }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([await (await fetch(`/tests/fixtures/${file}`)).blob()], name, { type: 'image/png' }));
    document.querySelector(target).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { file, name, target });
  const readState = () => page.evaluate(async () => (await navigator.permissions.query({ name: 'clipboard-read' })).state);
  // A: a paste event on the empty page
  await start(page, dd);
  await pasteEvent('narrow-300x200.png', 'clip.png', 'body');
  await expect(dd.$('pDims')).toHaveText('300 × 200 px');
  await settled(page, dd);
  expect(await readState()).not.toBe('granted');
  // B: an image on the clipboard and Control+V
  await dd.goto();
  await page.evaluate(async () => {
    const b = await (await fetch('/tests/fixtures/narrow-300x200.png')).blob();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]);
  });
  await page.evaluate(() => document.activeElement?.blur());
  expect((await focusInfo(page)).body, 'focus on body').toBe(true);
  await page.keyboard.press('Control+V');
  await expect(dd.$('pDims')).toHaveText('300 × 200 px');
  await settled(page, dd);
  expect(await readState()).not.toBe('granted');
  // C: the same paste event inside #hexIn does nothing
  await dd.choose('palette', 'custom');
  await dd.hexIn.focus();
  const hex = await dd.hexIn.inputValue();
  const photos = () => page.evaluate(() => window.__spy.log.filter((e) => e.dir === 'out' && e.type === 'photo').length);
  const before = await photos();
  await pasteEvent('tall-768x1024.png', 'tall-768x1024.png', '#hexIn');
  // The case is about elapsed time: for 2 s (performance.now) nothing may react, read every 100 ms.
  const states = await page.evaluate(() => new Promise((done) => {
    const t0 = performance.now(), out = [];
    const id = setInterval(() => {
      out.push(`${document.getElementById('pDims').textContent}|${document.getElementById('hexIn').value}`);
      if (performance.now() - t0 >= 2000) { clearInterval(id); done(out); }
    }, 100);
  }));
  expect([...new Set(states)]).toEqual([`300 × 200 px|${hex}`]);
  expect(await photos(), 'no photo sent to the worker').toBe(before);
});

test('UI-010 Paste button reads the clipboard', async ({ page, context, dd }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await start(page, dd);
  await page.evaluate(async () => {
    const b = await (await fetch('/tests/fixtures/narrow-300x200.png')).blob();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]);
  });
  await dd.$('dropPaste').click();
  await expect(dd.$('pDims')).toHaveText('300 × 200 px');
  await settled(page, dd);
  await expect(dd.readout).toHaveText('300 × 200 photo → 256 × 171 print');
});

test('UI-011 (A) Paste button hidden where clipboard.read is missing', async ({ page, dd }) => {
  await page.addInitScript(() => Object.defineProperty(Clipboard.prototype, 'read', { value: undefined }));
  await dd.goto();
  await expect(dd.$('dropPaste')).toBeHidden();
  await expect(dd.$('dropOpen')).toBeVisible();
});

test('UI-011 (B) Paste refused: the error names the cause and what to do', async ({ page, dd }) => {
  await page.addInitScript(() => { Clipboard.prototype.read = () => Promise.reject(new DOMException('Read permission denied.', 'NotAllowedError')); });
  await dd.goto();
  await dd.$('dropPaste').click();
  await expect(dd.dropErr).toBeVisible();
  await expect(dd.dropErr).toHaveAttribute('role', 'alert');
  const msg = norm(await dd.dropErr.textContent());
  expect(msg, 'cause: clipboard access refused').toMatch(/clipboard/i);
  expect(msg, 'cause: clipboard access refused').toMatch(/access|permission|refused|denied|blocked/i);
  expect(msg, 'not the empty-clipboard cause').not.toMatch(/no image/i);
  expect(msg, 'what to do').toMatch(/allow|ctrl\+v|try/i);
  await expect(dd.drop).toBeVisible();
  await expect(dd.easel).toBeHidden();
});

test('UI-011 (C) Paste with no image on the clipboard: the error says so', async ({ page, context, dd }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await dd.goto();
  await page.evaluate(() => navigator.clipboard.writeText('hello'));
  await dd.$('dropPaste').click();
  await expect(dd.dropErr).toBeVisible();
  await expect(dd.dropErr).toHaveAttribute('role', 'alert');
  const msg = norm(await dd.dropErr.textContent());
  expect(msg, 'cause: no image on the clipboard').toMatch(/no image|not an image|isn't an image|doesn't (have|hold|contain) an image/i);
  expect(msg, 'what to do').toMatch(/copy|try|open/i);
  expect(msg, 'not the permission cause').not.toMatch(/allow|permission/i);
  await expect(dd.drop).toBeVisible();
  await expect(dd.easel).toBeHidden();
});

test('UI-012 Samples open as 1024×768 photos', async ({ page, dd }) => {
  await installWorkerSpy(page);
  for (const [id, name] of [['harbour', 'Harbour'], ['chart', 'Test chart'], ['gradient', 'Gradient'], ['fern', 'Fern']]) {
    await dd.goto();
    await dd.sample(id);
    await expect(dd.$('pName')).toHaveAttribute('title', `${name} (sample)`);
    await expect(dd.$('pDims')).toHaveText('1024 × 768 px');
    await expect(dd.readout).toHaveText('1024 × 768 photo → 320 × 240 print');
    expect(await dims(page), id).toEqual([320, 240]);
    expect(missing(await colours(page), BIT1), id).toEqual([]);
  }
});

test('UI-013 Inline error: HEIC (board D2 wording)', async ({ page, dd }) => {
  await start(page, dd);
  await pick(page, dd.$('dropOpen'), payload('fake.heic', 'IMG_2041.HEIC', 'image/heic'));
  await expect(dd.dropErr).toBeVisible();
  await expect(dd.dropErr).toHaveAttribute('role', 'alert');
  await expect(dd.dropErr).toHaveText(HEIC('IMG_2041.HEIC'));
  await expect(dd.drop).toBeVisible();
  await expect(dd.exportBtn).toBeDisabled();
  await dd.dropErr.getByRole('button', { name: 'Dismiss' }).click();
  await expect(dd.dropErr).toBeHidden();
  expect(await focusInfo(page)).toMatchObject({ body: false, visible: true });
  await pick(page, dd.$('dropOpen'), F('fake.heic'));
  await expect(dd.dropErr).toBeVisible();
  await expect(dd.dropErr).toContainText('“fake.heic”');
  await dd.sample('harbour');
  await expect(dd.dropErr).toBeHidden();
});

test('UI-014 Inline error: not an image, broken, empty', async ({ page, dd }) => {
  await start(page, dd);
  // cause words: the plan asks for "a sentence naming the cause" (DESIGN_NOTES Errors); not an image vs damaged/empty
  for (const [name, cause] of [['notes.txt', /isn't (a photo|an image)|not (a photo|an image)/i], ['broken.jpg', /damaged|corrupt|broken|format/i], ['zero.png', /empty|damaged|corrupt|format/i]]) {
    await pick(page, dd.$('dropOpen'), F(name));
    await expect(dd.dropErr).toBeVisible();
    await expect(dd.dropErr).toHaveAttribute('role', 'alert');
    await expect(dd.dropErr).toHaveText(new RegExp(`^\\s*Couldn't read “${reEsc(name)}”\\. \\S`));
    const rest = norm(await dd.dropErr.textContent()).slice(`Couldn't read “${name}”. `.length);
    expect(rest, `${name}: the cause`).toMatch(cause);
    expect(rest, `${name}: what to do`).toMatch(/\b(Try|Open|Choose|Use|Save|Convert|Export)\b/);
    expect(rest, name).not.toMatch(/HEIC/i);
    await expect(dd.drop).toBeVisible();
    await expect(dd.status).toHaveText(HINT);
  }
});

const decodeTooLarge = () => { HTMLImageElement.prototype.decode = () => Promise.reject(new RangeError('x')); };

test('UI-015 (A) "Too large" message: the decoder throws a RangeError (D16) @big', async ({ page, dd }) => {
  await page.addInitScript(decodeTooLarge);
  await start(page, dd);
  await dd.openFile(F('big-8064x6048.jpg'));
  await expect(dd.dropErr).toBeVisible();
  await expect(dd.dropErr).toHaveText(TOO_LARGE('big-8064x6048.jpg'));
});

test('UI-015 (B) "Too large" message: an undecodable file over 40 MB (D16)', async ({ page, dd }, info) => {
  const path = local(info, 'broken-45mb.jpg', randomBytes(45_000_000));
  await start(page, dd);
  await dd.openFile(path);
  await expect(dd.dropErr).toBeVisible();
  await expect(dd.dropErr).toHaveText(TOO_LARGE('broken-45mb.jpg'));
});

test('UI-015 (C) "Too large" after a photo: a toast (D16) @big', async ({ page, dd }) => {
  await page.addInitScript(decodeTooLarge);
  await start(page, dd);
  await dd.sample('harbour');
  await dd.openFile(F('big-8064x6048.jpg'));
  const toasts = dd.toasts.locator(':scope > *');
  await expect(toasts).toHaveCount(1);
  await expect(toasts).toHaveAttribute('role', 'alert');
  await expect(toasts).toHaveText(TOO_LARGE('big-8064x6048.jpg'));
  await expect(dd.dropErr).toBeHidden();
  await expect(dd.$('pName')).toHaveAttribute('title', 'Harbour (sample)');
});

test('UI-015 (D) "Too large" from the header: PNG IHDR and JPEG SOF over 100,000,000 px (D16)', async ({ page, dd }, info) => {
  for (const [name, bytes] of [['ihdr-10001x10000.png', png(10001, 10000, null)], ['sof-10001x10000.jpg', sof0(10001, 10000)]]) {
    expect(bytes.length).toBeLessThan(1024);
    const path = local(info, name, bytes);
    await start(page, dd);
    await dd.openFile(path);
    await expect(dd.dropErr).toBeVisible();
    await expect.soft(dd.dropErr, name).toHaveText(TOO_LARGE(name));
  }
});

test('UI-015 (E) Exactly 100,000,000 px is not "too large" (D16)', async ({ page, dd }, info) => {
  const path = local(info, 'ihdr-10000x10000.png', png(10000, 10000, null));
  await start(page, dd);
  await dd.openFile(path);
  await expect(dd.dropErr).toBeVisible();
  await expect(dd.dropErr).toHaveText(/^\s*Couldn't read “ihdr-10000x10000\.png”\./);
  await expect(dd.dropErr).not.toContainText(/too large/i);
});

test('UI-016 Error toasts after a photo: alert, stay, Dismiss @a11y', async ({ page, dd }) => {
  await page.clock.install(); // the 10 s wait runs on the page's clock: an auto-dismiss would be a timer
  await start(page, dd);
  await dd.sample('harbour');
  await dd.$('changeBtn').focus();
  const toasts = dd.toasts.locator(':scope > *');
  await pick(page, dd.$('changeBtn'), F('fake.heic'));
  await expect(toasts).toHaveCount(1);
  await pick(page, dd.$('changeBtn'), F('notes.txt'));
  await expect(toasts).toHaveCount(2);
  for (const t of await toasts.all()) await expect(t).toHaveAttribute('role', 'alert');
  await expect(toasts.first()).toHaveText(HEIC('fake.heic'));
  await page.clock.runFor(10_000);
  await expect(toasts).toHaveCount(2);
  for (const t of await toasts.all()) {
    const x = t.getByRole('button', { name: 'Dismiss', exact: true });
    await expect(x).toHaveCount(1);
    await t.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished))); // the 0.2 s rise moves the box
    const b = await x.boundingBox();
    expect(b.width, 'Dismiss width').toBeGreaterThanOrEqual(44);
    expect(b.height, 'Dismiss height').toBeGreaterThanOrEqual(44);
  }
  await toasts.first().getByRole('button', { name: 'Dismiss' }).click();
  await expect(toasts).toHaveCount(1);
  expect(await focusInfo(page)).toMatchObject({ body: false, visible: true });
  await expect(dd.$('pName')).toHaveAttribute('title', 'Harbour (sample)');
  await expect(dd.dropErr).toBeHidden();
});

/* ---------------- photo and print width ---------------- */

test('UI-017 Settings kept when a new photo opens', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await dd.choose('method', 'atkinson');
  await dd.choose('palette', 'sepia4');
  await dd.choose('width', 480);
  await keys(page, dd.contrast, 'ArrowRight', 12);
  await dd.fine.locator('summary').click();
  await dd.optSerp.click();
  await expect(dd.optSerp).not.toBeChecked();
  await pick(page, dd.$('changeBtn'), F('tall-768x1024.png'));
  await opened(page, dd, 'tall-768x1024.png');
  await expect(dd.radio('method', 'atkinson')).toBeChecked();
  await expect(dd.radio('palette', 'sepia4')).toBeChecked();
  await expect(dd.radio('width', 480)).toBeChecked();
  await expect(dd.$('contrast-out')).toHaveText('+12');
  await expect(dd.optSerp).not.toBeChecked();
  await expect(dd.readout).toHaveText('768 × 1024 photo → 480 × 640 print');
  expect(missing(await colours(page), SEPIA4)).toEqual([]);
});

test('UI-018 Width clamp for a narrower photo', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await dd.choose('width', 640);
  await dd.openFile(F('narrow-300x200.png'));
  await opened(page, dd, 'narrow-300x200.png');
  await expect(dd.radio('width', 256)).toBeChecked();
  for (const w of [320, 480, 640]) await expect(dd.radio('width', w), `${w}`).toBeDisabled();
  await expect(dd.widthReason).toBeVisible();
  await expect(dd.widthReason).toHaveText('Photo is 300 px wide.');
  await expect(dd.readout).toHaveText('300 × 200 photo → 256 × 171 print');
  await expect(dd.widthNum).toHaveAttribute('max', '300');
  await dd.widthNum.fill('400');
  await dd.widthNum.press('Enter');
  await expect(dd.widthNum).toHaveValue('300');
  await expect(dd.readout).toHaveText('300 × 200 photo → 300 × 200 print');
  await dd.openFile(F('tall-768x1024.png'));
  await opened(page, dd, 'tall-768x1024.png');
  await expect(dd.widthNum).toHaveValue('300');
  for (const w of [128, 256, 320, 480, 640]) await expect(dd.radio('width', w), `${w}`).toBeEnabled();
  await expect(dd.widthReason).toBeHidden();
  await expect(dd.readout).toHaveText('768 × 1024 photo → 300 × 400 print');
});

test('UI-019 Overlapping opens: the last started wins @big', async ({ page, dd }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => { // instrumentation only: when the big photo's resize settles (stale decode done)
    const real = window.createImageBitmap;
    window.__bitmaps = [];
    window.createImageBitmap = (...a) => real(...a).finally(() => window.__bitmaps.push(performance.now()));
  });
  await start(page, dd);
  await throttle(page, 4);
  await dd.sample('harbour');
  await page.evaluate(async () => {
    const pn = document.getElementById('pName'), titles = (window.__titles = []);
    new MutationObserver(() => titles.push(pn.title)).observe(pn, { attributes: true, attributeFilter: ['title'] });
    const dt = new DataTransfer();
    dt.items.add(new File([await (await fetch('/tests/fixtures/narrow-300x200.png')).blob()], 'narrow-300x200.png', { type: 'image/png' }));
    document.getElementById('file').addEventListener('change', () => { // the drop follows the big photo's change at once
      window.__changeAt = performance.now();
      setTimeout(() => {
        window.__dropAt = performance.now();
        document.getElementById('well').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      });
    }, { once: true });
  });
  await pick(page, dd.$('changeBtn'), F('big-8064x6048.jpg'));
  await expect.poll(() => page.evaluate(() => window.__dropAt ?? null)).not.toBeNull();
  const gap = await page.evaluate(() => window.__dropAt - window.__changeAt);
  expect(gap, 'the drop follows the big photo within 50 ms (step precondition)').toBeLessThanOrEqual(50);
  // The case is about elapsed time: watch 15 s from the drop (performance.now), and longer if the stale decode is still running.
  await expect.poll(() => page.evaluate(() => {
    const t = performance.now() - window.__dropAt;
    return t >= 15_000 && (window.__bitmaps.length > 0 || t >= 60_000);
  }), { timeout: 90_000, intervals: [500] }).toBe(true);
  const { titles, bitmapAfterDrop } = await page.evaluate(() => ({ titles: window.__titles, bitmapAfterDrop: window.__bitmaps.map((t) => Math.round(t - window.__dropAt)) }));
  test.info().annotations.push({ type: 'observed', description: `titles ${JSON.stringify(titles)}; big resize settled at ${JSON.stringify(bitmapAfterDrop)} ms after the drop` });
  expect(titles.at(-1)).toBe('narrow-300x200.png');
  expect(titles.slice(titles.indexOf('narrow-300x200.png') + 1), 'no change after the narrow photo').toEqual([]);
  await settled(page, dd);
  await expect(dd.readout).toHaveText('300 × 200 photo → 256 × 171 print');
  expect(await dims(page)).toEqual([256, 171]);
  await dd.openExport();
  await page.locator('label').filter({ has: dd.radio('scale', 1) }).click();
  await expect(dd.radio('scale', 1)).toBeChecked();
  await expect(dd.expInfo).toHaveText(/\d+(\.\d+)? (KB|MB|bytes)/);
  const buf = readFileSync(await (await dd.save()).path());
  expect(buf.subarray(12, 16).toString('latin1')).toBe('IHDR');
  expect([buf.readUInt32BE(16), buf.readUInt32BE(20)]).toEqual([256, 171]);
});

/* "Opening photo…" recorder (UI-020, UI-021): a MutationObserver on #status, and a 16 ms sampler. */
const RECORD = (btnId) => {
  const $ = (id) => document.getElementById(id);
  const st = $('status'), btn = $(btnId), bar = $('progress'), cv = $('cvOut');
  const hash = () => { const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let h = 0; for (let i = 0; i < d.length; i++) h = (Math.imul(h, 31) + d[i]) | 0; return `${cv.width}×${cv.height}:${h}`; };
  const rec = (window.__rec = { harbour: hash(), muts: [], samples: 0, seen: { btn: false, bar: false, dim: false }, hit: false, tries: 0, log: [], t0: performance.now() });
  new MutationObserver(() => rec.muts.push({ status: st.textContent, btn: btn.textContent.trim() }))
    .observe(st, { childList: true, characterData: true, subtree: true });
  rec.timer = setInterval(() => {
    rec.samples++;
    const s = {
      btn: btn.textContent.trim() === 'Opening photo…' && btn.getAttribute('aria-disabled') === 'true',
      bar: bar.checkVisibility() && bar.getAttribute('role') === 'progressbar' && !bar.hasAttribute('aria-valuenow'),
      dim: getComputedStyle(cv).opacity === '0.55',
    };
    for (const k in s) rec.seen[k] ||= s[k];
    if (rec.log.length < 400) rec.log.push(`${Math.round(performance.now() - rec.t0)}:${s.btn ? 'O' : '-'}${s.bar ? 'B' : '-'}:${getComputedStyle(cv).opacity}`);
    if (!rec.hit && s.btn && s.bar && s.dim && rec.tries++ < 20) rec.hit = hash() === rec.harbour; // the Harbour print still drawn
  }, 16);
};
const STOP = () => { clearInterval(window.__rec.timer); return window.__rec; };
/** Q8: while Export reads "Opening photo…" the status is the file name until the size is known, then as board M1. */
function checkOpeningStatus(rec) {
  const A = 'Opening photo… · big-8064x6048.jpg', B = 'Opening photo… · 8064 × 6048 · Floyd–Steinberg · 1-bit';
  const dot = (t) => norm(t.replace(/\s*·\s*/g, ' · '));
  const texts = rec.muts.filter((m) => m.btn === 'Opening photo…').map((m) => dot(m.status));
  test.info().annotations.push({ type: 'observed', description: `status while opening: ${JSON.stringify([...new Set(texts)])}; samples (ms:Opening/Bar:opacity) ${rec.log.join(' ')}` });
  expect.soft(texts.length, 'status changes recorded while opening').toBeGreaterThan(0);
  expect.soft(texts.filter((t) => t !== A && t !== B), 'status texts other than the two allowed (Q8)').toEqual([]);
  expect.soft(texts, 'board M1 status recorded at least once (Q8)').toContain(B);
  expect.soft(texts.indexOf(B) >= 0 && texts.slice(texts.indexOf(B)).includes(A), 'a file-name text after the M1 text (Q8)').toBe(false);
}

test('UI-020 "Opening photo…" state (desktop) @big', async ({ page, dd }) => {
  test.setTimeout(240_000);
  await start(page, dd);
  await throttle(page, 6);
  await dd.sample('harbour');
  await page.evaluate(RECORD, 'exportBtn');
  await dd.openFile(F('big-8064x6048.jpg'));
  await opened(page, dd, 'big-8064x6048.jpg', 180_000);
  const rec = await page.evaluate(STOP);
  expect.soft(rec.seen, 'seen in some sample: Export "Opening photo…" aria-disabled, indeterminate bar, 55% print').toEqual({ btn: true, bar: true, dim: true });
  expect.soft(rec.hit, 'one sample with all of them and the Harbour print still drawn').toBe(true);
  checkOpeningStatus(rec);
  await expect(dd.exportBtn).toHaveText('Export PNG');
  await expect(dd.exportBtn).toHaveAttribute('aria-disabled', 'false');
  await expect(dd.$('pWork')).toHaveText('worked at 2048×1536');
});

test('UI-021 Phone "Opening photo…" status (board M1) @phone @big', async ({ page, dd }) => {
  test.setTimeout(240_000);
  await start(page, dd);
  await throttle(page, 6);
  await dd.sample('harbour');
  await page.evaluate(RECORD, 'exportPh');
  await pick(page, dd.openIcon, F('big-8064x6048.jpg'), 'tap');
  await opened(page, dd, 'big-8064x6048.jpg', 180_000);
  const rec = await page.evaluate(STOP);
  checkOpeningStatus(rec);
  expect.soft(rec.seen.btn, '#exportPh "Opening photo…" with aria-disabled "true" (board M1, D17)').toBe(true);
});

test('UI-022 Photo section: name, sizes, thumbnail @big', async ({ page, dd }) => {
  test.setTimeout(180_000);
  await start(page, dd);
  await dd.openFile(F('big-8064x6048.jpg'));
  await opened(page, dd, 'big-8064x6048.jpg', 90_000);
  await expect(dd.$('pDims')).toHaveText('8064 × 6048 px');
  await expect(dd.$('pWork')).toHaveText('worked at 2048×1536');
  await dd.openFile(F('gray-188.png'));
  await opened(page, dd, 'gray-188.png');
  await expect(dd.$('pDims')).toHaveText('64 × 64 px');
  const px = await page.locator('#thumb').evaluate((c) => [...c.getContext('2d').getImageData(64, 48, 1, 1).data]);
  for (const v of px.slice(0, 3)) expect(Math.abs(v - 188), `thumb (64,48) = ${px}`).toBeLessThanOrEqual(2);
});

test('UI-024 Print width presets and readout', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  for (const [w, h] of [[128, 96], [256, 192], [320, 240], [480, 360], [640, 480]]) {
    await dd.choose('width', w);
    await settled(page, dd);
    await expect(dd.readout).toHaveText(`1024 × 768 photo → ${w} × ${h} print`);
    expect(await dims(page)).toEqual([w, h]);
    await expect(dd.widthNum).toHaveValue(String(w));
  }
  await dd.choose('width', 320);
  await dd.openFile(F('tall-768x1024.png'));
  await opened(page, dd, 'tall-768x1024.png');
  await expect(dd.readout).toHaveText('768 × 1024 photo → 320 × 427 print');
  expect(await dims(page)).toEqual([320, 427]);
});

test('UI-025 Exact width field (D13)', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  const enter = async (v) => { await dd.widthNum.fill(v); await dd.widthNum.press('Enter'); await settled(page, dd); };
  await enter('1000');
  await expect(dd.readout).toHaveText('1024 × 768 photo → 1000 × 750 print');
  await expect(page.locator('input[name=width]:checked')).toHaveCount(0);
  expect(await dims(page)).toEqual([1000, 750]);
  await enter('5');
  await expect(dd.widthNum).toHaveValue('16');
  await expect(dd.readout).toHaveText('1024 × 768 photo → 16 × 12 print');
  await enter('5000');
  await expect(dd.widthNum).toHaveValue('1024');
  await expect(dd.readout).toHaveText('1024 × 768 photo → 1024 × 768 print');
  await dd.widthNum.evaluate((el) => el.blur());
  expect((await focusInfo(page)).body, 'focus on body').toBe(true);
  await page.keyboard.press('Control+Z');
  await expect(dd.widthNum).toHaveValue('16');
  await expect(dd.readout).toHaveText('1024 × 768 photo → 16 × 12 print');
  await dd.choose('width', 480);
  await expect(dd.widthNum).toHaveValue('480');
});

test('UI-026 Reduced photo narrower than the presets (D13)', async ({ page, dd }, info) => {
  const path = local(info, 'tall-600x4000.png', png(600, 4000, () => [128, 128, 128]));
  await start(page, dd);
  await dd.openFile(path);
  await opened(page, dd, 'tall-600x4000.png');
  await expect(dd.$('pDims')).toHaveText('600 × 4000 px');
  await expect(dd.$('pWork')).toHaveText('worked at 307×2048');
  for (const w of [128, 256]) await expect(dd.radio('width', w), `${w}`).toBeEnabled();
  for (const w of [320, 480, 640]) await expect(dd.radio('width', w), `${w}`).toBeDisabled();
  await expect(dd.radio('width', 256)).toBeChecked();
  await expect(dd.widthReason).toHaveText('The working copy is 307 px wide.');
  await expect.soft(dd.readout, 'height from the photo’s ratio: 256·4000/600 = 1706.67 → 1707').toHaveText('600 × 4000 photo → 256 × 1707 print');
  await dd.widthNum.fill('400');
  await dd.widthNum.press('Enter');
  await expect(dd.widthNum).toHaveValue('307');
});

/* ---------------- method and palette ---------------- */

test('UI-027 Method tiles and Strength', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  const set = page.locator('fieldset').filter({ has: page.locator('#methodTiles') });
  // the legend's words; its "03" section number is VIS-034's (accessible name, §5.4 #49)
  expect((await seen(set.locator('legend'))).replace(/^\d+\s*/, '')).toBe('Method');
  await expect(set.locator('input[type=radio][name=method]')).toHaveCount(6);
  const tiles = page.locator('#methodTiles > label');
  await expect(tiles).toHaveCount(6);
  for (let i = 0; i < 6; i++) expect(await seen(tiles.nth(i))).toBe(`${METHODS[i][1]} ${METHODS[i][2]}`);
  await expect(dd.radio('method', 'fs')).toBeChecked();
  for (const [id, name] of METHODS) {
    await dd.choose('method', id);
    await settled(page, dd);
    if (id === 'threshold') await expect(dd.$('strengthRow')).toBeHidden();
    else {
      await expect(dd.$('strengthRow'), id).toBeVisible();
      await expect(dd.$('strength-out')).toHaveText('100%');
    }
    const label = await dd.cvOut.getAttribute('aria-label');
    for (const part of [name, '1-bit', '320 × 240']) expect(label, id).toContain(part);
    expect(missing(await colours(page), BIT1), id).toEqual([]);
  }
});

test('UI-028 Palette tiles drive the print colours', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  const names = [];
  for (const t of await page.locator('#paletteTiles > label').all()) names.push(await seen(t));
  expect(names).toEqual(['1-bit', 'Silver 4', 'Sepia 4', 'Pocket green', 'Retro 16', 'Custom', 'From this photo']);
  for (const [id, pal, count] of [['silver4', SILVER4, '4 colours'], ['pocket', POCKET, '4 colours'], ['retro16', RETRO16, '16 colours']]) {
    await dd.choose('palette', id);
    await settled(page, dd);
    expect(missing(await colours(page), pal), id).toEqual([]);
    await expect(dd.status, id).toContainText(count);
  }
});

test('UI-029 (A) From this photo: algorithm and Colours stepper', async ({ page, dd }) => {
  test.setTimeout(120_000);
  await start(page, dd);
  await dd.sample('harbour');
  await dd.choose('palette', 'photo');
  await settled(page, dd);
  await expect(dd.$('photoPalRow')).toBeVisible();
  await expect(dd.radio('algo', 'kmeans')).toBeChecked();
  await expect(dd.kOut).toHaveText('6');
  expect((await colours(page)).length).toBeLessThanOrEqual(6);
  await keys(page, dd.kMinus, 'Enter', 4);
  await expect(dd.kOut).toHaveText('2');
  await expect(dd.kMinus).toBeDisabled();
  await expect(dd.kPlus).toBeFocused();
  await expect(dd.kPlus).toHaveAccessibleName('More colours');
  await settled(page, dd);
  expect((await colours(page)).length).toBeLessThanOrEqual(2);
  await keys(page, dd.kPlus, 'Enter', 30);
  await expect(dd.kOut).toHaveText('32');
  await expect(dd.kPlus).toBeDisabled();
  await expect(dd.kMinus).toBeFocused();
  await expect(dd.kMinus).toHaveAccessibleName('Fewer colours');
  await dd.choose('algo', 'median');
  await settled(page, dd, 60_000);
  const cs = await colours(page);
  expect(cs.length).toBeLessThanOrEqual(32);
  await expect(page.locator('#photoSw > *'), 'photo palette swatches = print colours').toHaveCount(cs.length);
});

test('UI-029 (B) From this photo: a two-tone photo gives 2 colours (Q12)', async ({ page, dd }, info) => {
  const path = local(info, 'two-tone.png', png(256, 192, (x) => (x < 128 ? [0, 0, 0] : [255, 255, 255])));
  await start(page, dd);
  await dd.openFile(path);
  await opened(page, dd, 'two-tone.png');
  await dd.choose('palette', 'photo');
  await expect(dd.kOut).toHaveText('6');
  await settled(page, dd);
  expect(await colours(page)).toEqual(['#000000', '#ffffff']);
  await expect(dd.kOut).toHaveText('6');
  await expect(page.locator('#photoSw > *')).toHaveCount(2);
  await dd.openExport();
  await expect(dd.expInfo).toHaveText(/^\s*2 colours · 1-bit indexed PNG/);
});

test('UI-029 (C) From this photo: a one-colour photo (Q12)', async ({ page, dd }) => {
  await start(page, dd);
  await dd.openFile(F('gray-188.png'));
  await opened(page, dd, 'gray-188.png');
  await dd.choose('palette', 'photo');
  await settled(page, dd);
  const alerts = dd.toasts.getByRole('alert');
  await expect(alerts).toHaveCount(0);
  expect(await offGrey(page, 188), 'k-means: worst channel distance from 188').toBeLessThanOrEqual(1);
  await expect(dd.kOut).toHaveText('6');
  await expect(page.locator('#photoSw > *')).toHaveCount(1);
  await dd.openExport();
  await expect(dd.expInfo).toHaveText(/^\s*1 colours? · 1-bit indexed PNG/);
  await page.keyboard.press('Escape');
  await expect(dd.exportDlg).toBeHidden();
  await dd.choose('algo', 'median');
  await settled(page, dd);
  expect(await offGrey(page, 188), 'median cut: worst channel distance from 188').toBeLessThanOrEqual(1);
  await expect(alerts).toHaveCount(0);
});

test('UI-030 Edit copies the photo palette into Custom', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await dd.choose('palette', 'photo');
  await settled(page, dd);
  const before = await digest(page);
  const pal = (await page.locator('#photoSw > *').evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor))).map(rgbToHex);
  expect(pal.length).toBeGreaterThan(1);
  await expect(dd.$('editPhotoPal')).toHaveText('Edit');
  await dd.$('editPhotoPal').click();
  await settled(page, dd);
  await expect(dd.radio('palette', 'custom')).toBeChecked();
  await expect(dd.palEditor).toBeVisible();
  await expect(dd.$('swCount')).toHaveText(String(pal.length));
  const sw = await swatches(page);
  expect(sw).toEqual(pal);
  const L = sw.map(oklabL); // dark to light (OKLab L, 0.005 tolerance, §5.4 #16)
  for (let i = 1; i < L.length; i++) expect(L[i], `L of ${sw[i]} after ${sw[i - 1]}`).toBeGreaterThanOrEqual(L[i - 1] - 0.005);
  await expect(page.locator('#swatches input[type=color]').first()).toBeFocused();
  expect(await digest(page), 'print pixels unchanged').toBe(before);
  await page.keyboard.press('Control+Z');
  await expect(dd.radio('palette', 'photo')).toBeChecked();
});

test('UI-031 Custom editor: inline, live colour preview, one undo step', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await dd.choose('palette', 'custom');
  await settled(page, dd);
  const initial = await swatches(page);
  await dd.hexIn.fill('#000000 #ffffff');
  await dd.hexApply.click();
  await settled(page, dd);
  const ed = await dd.palEditor.boundingBox(), grid = await page.locator('#paletteTiles').boundingBox();
  expect(ed.y, '#palEditor top ≥ palette grid bottom').toBeGreaterThanOrEqual(grid.y + grid.height);
  expect(await dd.palEditor.evaluate((el) => !!el.closest('#panel')), '#palEditor in the panel').toBe(true);
  const inputs = page.locator('#swatches > *');
  await expect(inputs).toHaveCount(2);
  for (const el of await inputs.all()) {
    expect(await el.evaluate((e) => e.matches('input[type=color]'))).toBe(true);
    const b = await el.boundingBox();
    expect([b.width, b.height]).toEqual([44, 44]);
  }
  await inputs.first().evaluate((el) => { el.value = '#ff0000'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await expect.poll(async () => (await colours(page)).includes('#ff0000'), { message: 'live preview shows #ff0000' }).toBe(true);
  await dd.developed();
  expect(missing(await colours(page), ['#ff0000', '#ffffff'])).toEqual([]);
  await inputs.first().evaluate((el) => el.dispatchEvent(new Event('change', { bubbles: true })));
  await page.keyboard.press('Control+Z');
  await settled(page, dd);
  expect(await colours(page)).toEqual(['#000000', '#ffffff']);
  await page.keyboard.press('Control+Z');
  await settled(page, dd);
  await expect(dd.radio('palette', 'custom')).toBeChecked();
  expect(await swatches(page), 'the custom palette before the hex apply').toEqual(initial);
});

test('UI-032 Add and Remove last (D3)', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await dd.choose('palette', 'custom');
  await dd.hexIn.fill('#000000 #ffffff');
  await dd.hexApply.click();
  const add = dd.$('swAdd'), rm = dd.$('swRemove'), count = dd.$('swCount');
  await expect(count).toHaveText('2');
  expect(await seen(rm)).toBe('Remove last');
  await expect.soft(rm, 'accessible name contains the visible "Remove last" (D3, WCAG 2.5.3)').toHaveAccessibleName(/Remove last/, { timeout: 2_000 });
  await expect(rm).toBeDisabled();
  await add.focus();
  let vals = await swatches(page);
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Enter');
    await expect(count).toHaveText(String(3 + i));
    const now = await swatches(page);
    expect(now.length).toBe(vals.length + 1);
    expect(now.slice(0, vals.length), 'earlier values unchanged').toEqual(vals);
    vals = now;
  }
  await expect(add).toBeDisabled();
  await expect(rm).toBeFocused();
  for (let i = 0; i < 30; i++) await page.keyboard.press('Enter');
  await expect(count).toHaveText('2');
  await expect(rm).toBeDisabled();
  await expect(add).toBeFocused();
  await expect(page.locator('#swatches > :not(input[type=color])'), 'only colour inputs in the swatch row').toHaveCount(0);
  await expect(dd.palEditor.getByRole('button', { name: /remove|delete/i }), 'no per-swatch remove buttons').toHaveCount(1);
});

test('UI-033 Paste hex codes', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await dd.choose('palette', 'custom');
  await expect(dd.hexMsg).toHaveAttribute('aria-live', 'polite');
  const apply = async (text) => { await dd.hexIn.fill(text); await dd.hexApply.click(); };
  const msg = (re, what) => expect.soft(dd.hexMsg, what).toHaveText(re, { timeout: 2_000 });
  const AT_LEAST_2 = /at least (2|two)|(2|two) or more|minimum of (2|two)/i;
  // a
  await apply('#0e0d0c #f4f1ea');
  await expect.soft(dd.$('swCount'), 'a').toHaveText('2');
  expect.soft(await swatches(page), 'a').toEqual(['#0e0d0c', '#f4f1ea']);
  // b
  await apply('ff0000\n00ff00\n0000ff\n');
  await settled(page, dd);
  expect.soft(await swatches(page), 'b').toEqual(['#ff0000', '#00ff00', '#0000ff']);
  expect.soft(missing(await colours(page), ['#ff0000', '#00ff00', '#0000ff']), 'b: print colours').toEqual([]);
  // c
  await apply('#123456');
  expect.soft(await swatches(page), 'c: unchanged').toEqual(['#ff0000', '#00ff00', '#0000ff']);
  await msg(/\S/, 'c: #hexMsg non-empty');
  await msg(AT_LEAST_2, 'c: a palette needs at least 2 colours (Q12)');
  // d
  const codes = Array.from({ length: 40 }, (_, i) => '#' + (i + 1).toString(16).padStart(6, '0'));
  await apply(codes.join(' '));
  expect.soft(await swatches(page), 'd: the first 32').toEqual(codes.slice(0, 32));
  await msg(/\b32\b/, 'd: mentions 32');
  await msg(/first\b.*\b32\b|\b32\b.*\bfirst\b|kept\b.*\b32\b/i, 'd: the first 32 were kept (Q12)');
  // e
  await apply('#111111 222222 #111111');
  expect.soft(await swatches(page), 'e: in order, duplicates kept').toEqual(['#111111', '#222222', '#111111']);
  // f
  await apply('#fff #000000 #11223344 #ffffff');
  expect.soft(await swatches(page), 'f').toEqual(['#000000', '#ffffff']);
  await msg(/#fff(?![0-9a-f])/i, 'f: names "#fff" (Q12)');
  await msg(/#11223344/i, 'f: names "#11223344" (Q12)');
  // g
  await apply('#fff #abcdef');
  expect.soft(await swatches(page), 'g: unchanged').toEqual(['#000000', '#ffffff']);
  await msg(/#fff(?![0-9a-f])/i, 'g: names "#fff" (Q12)');
  await msg(AT_LEAST_2, 'g: a palette needs at least 2 colours (Q12)');
});

test('UI-034 (A) Only the custom palette persists (D5)', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await dd.choose('palette', 'custom');
  await dd.hexIn.fill('#112233 #445566 #778899');
  await dd.hexApply.click();
  await expect(dd.$('swCount')).toHaveText('3');
  await dd.choose('method', 'atkinson');
  await dd.choose('width', 480);
  await keys(page, dd.contrast, 'ArrowRight', 12);
  await expect(dd.$('contrast-out')).toHaveText('+12');
  expect(await page.evaluate(() => localStorage.getItem('dither-darkroom.custom')), 'localStorage dither-darkroom.custom').not.toBeNull();
  await page.reload();
  await page.evaluate(() => document.fonts.ready);
  await dd.sample('harbour');
  await expect(dd.radio('method', 'fs')).toBeChecked();
  await expect(dd.radio('width', 320)).toBeChecked();
  await expect(dd.$('contrast-out')).toHaveText('0');
  await expect(dd.radio('palette', 'bit1')).toBeChecked();
  await dd.choose('palette', 'custom');
  expect(await swatches(page)).toEqual(['#112233', '#445566', '#778899']);
});

test('UI-034 (B) Blocked storage: the custom palette still works (D5)', async ({ page, dd }) => {
  await page.addInitScript(() => {
    const no = () => { throw new DOMException('Storage is blocked', 'SecurityError'); };
    Storage.prototype.getItem = no;
    Storage.prototype.setItem = no;
  });
  await start(page, dd);
  await dd.sample('harbour');
  await dd.choose('palette', 'custom');
  await settled(page, dd);
  const n = Number(await dd.$('swCount').textContent());
  await dd.$('swAdd').click();
  await expect(dd.$('swCount')).toHaveText(String(n + 1));
  await settled(page, dd);
  await expect(dd.toasts.locator(':scope > *')).toHaveCount(0);
});

/* ---------------- exposure, fine-tune, undo ---------------- */

test('UI-035 Exposure: Reset visibility and value text', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  const out = (id) => dd.$(`${id}-out`), reset = dd.$('expReset');
  for (const id of ['brightness', 'contrast', 'midtones']) await expect(out(id), id).toHaveText('0');
  await expect(reset).toBeHidden();
  await keys(page, dd.contrast, 'ArrowRight', 12);
  await expect(out('contrast')).toHaveText('+12');
  await expect(reset).toBeVisible();
  const r = await reset.boundingBox(), h = await page.getByRole('heading', { name: /Exposure$/ }).boundingBox();
  expect(r.y < h.y + h.height && h.y < r.y + r.height, 'Reset on the Exposure label row').toBe(true);
  await keys(page, dd.brightness, 'ArrowLeft', 8);
  await expect(out('brightness')).toHaveText(/^[−-]8$/);
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight');
  await keys(page, dd.contrast, 'ArrowLeft', 12);
  await expect(out('brightness')).toHaveText('0');
  await expect(out('contrast')).toHaveText('0');
  await expect(reset).toBeHidden();
  await keys(page, dd.strength, 'ArrowLeft', 5);
  await expect(out('strength')).toHaveText('95%');
  await expect(reset).toBeHidden();
});

test('UI-036 Reset button and double-click reset', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  const out = (id) => dd.$(`${id}-out`), reset = dd.$('expReset');
  const dblThumb = async (range) => { const t = await thumb(range); await page.mouse.dblclick(t.x, t.y); };
  await keys(page, dd.contrast, 'ArrowRight', 12);
  await keys(page, dd.midtones, 'ArrowRight', 20);
  await dblThumb(dd.contrast);
  await expect(out('contrast')).toHaveText('0');
  await expect(out('midtones')).toHaveText('+20');
  await expect(reset).toBeVisible();
  await reset.click();
  for (const id of ['brightness', 'contrast', 'midtones']) await expect(out(id), id).toHaveText('0');
  await expect(reset).toBeHidden();
  expect(await page.evaluate(() => !!document.activeElement?.closest('#sec-exposure') && document.activeElement !== document.body), 'focus inside #sec-exposure').toBe(true);
  await page.keyboard.press('Control+Z');
  await expect(out('midtones')).toHaveText('+20');
  await expect(out('contrast')).toHaveText('0');
  await keys(page, dd.strength, 'ArrowLeft', 60);
  await expect(out('strength')).toHaveText('40%');
  await dblThumb(dd.strength);
  await expect(out('strength')).toHaveText('100%');
});

test('UI-037 (A) Fine-tune options and greying', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  await expect(dd.fine).toHaveJSProperty('open', false);
  await dd.fine.locator('summary').click();
  await expect(dd.fine).toHaveJSProperty('open', true);
  await expect(dd.optLinear).toHaveAccessibleName(/^Dither in linear light/);
  await expect(dd.optLinear).toBeChecked();
  await expect(dd.radio('match', 'perceptual')).toBeChecked();
  await expect(dd.optSerp).toHaveAccessibleName(/^Alternate row direction/);
  await expect(dd.optSerp).toBeChecked();
  const matchSet = dd.$('matchSet'), matchWhy = dd.$('matchWhy'), serpWhy = dd.$('serpWhy');
  for (const id of ['bayer4', 'bayer8', 'blue']) {
    await dd.choose('method', id);
    await expect(matchSet, id).toHaveJSProperty('disabled', true);
    await expect(matchWhy, id).toBeVisible();
    await expect(matchWhy, `${id}: the reason mentions the working space`).toHaveText(/working space/i);
    await expect(dd.optSerp, id).toBeDisabled();
    await expect(serpWhy, id).toBeVisible();
    await expect(serpWhy, `${id}: the reason (diffusion methods only)`).toHaveText(/diffusion|Floyd|Atkinson/i);
  }
  await dd.choose('method', 'threshold');
  await expect(matchSet).toHaveJSProperty('disabled', false);
  await expect(dd.optSerp).toBeDisabled();
  for (const id of ['fs', 'atkinson']) {
    await dd.choose('method', id);
    await expect(matchSet, id).toHaveJSProperty('disabled', false);
    await expect(dd.optSerp, id).toBeEnabled();
  }
});

test('UI-037 (B) Threshold cut points: Perceptual, RGB, RGB in sRGB values', async ({ page, dd }, info) => {
  const path = local(info, 'gray-150.png', png(64, 64, () => [150, 150, 150]));
  await start(page, dd);
  await dd.openFile(path);
  await opened(page, dd, 'gray-150.png');
  await dd.choose('method', 'threshold');
  await settled(page, dd);
  expect(await colours(page), 'Perceptual: cut 117').toEqual(['#f4f1ea']);
  await dd.fine.locator('summary').click();
  await dd.choose('match', 'rgb');
  await settled(page, dd);
  expect(await colours(page), 'RGB in linear light: cut 177').toEqual(['#0e0d0c']);
  await dd.optLinear.click();
  await expect(dd.optLinear).not.toBeChecked();
  await settled(page, dd);
  expect(await colours(page), 'RGB, linear light off: cut 127').toEqual(['#f4f1ea']);
});

test('UI-038 Undo and redo: buttons, keys, one step per change', async ({ page, dd }) => {
  await start(page, dd);
  await dd.sample('harbour');
  const is = async (method, palette) => {
    await expect(dd.radio('method', method)).toBeChecked();
    if (palette) await expect(dd.radio('palette', palette)).toBeChecked();
  };
  await dd.choose('method', 'atkinson');
  await dd.choose('palette', 'silver4');
  await page.keyboard.press('Control+Z');
  await is('atkinson', 'bit1');
  await page.keyboard.press('Control+Shift+Z');
  await is('atkinson', 'silver4');
  await page.keyboard.press('Control+Z');
  await page.keyboard.press('Control+Z');
  await is('fs', 'bit1');
  await expect(dd.undo).toBeDisabled();
  await expect(dd.redo).toBeEnabled();
  await page.keyboard.press('Control+Y');
  await is('atkinson');
  await dd.choose('method', 'blue');
  await expect(dd.redo).toBeDisabled();
  const t = await thumb(dd.contrast);
  await page.mouse.move(t.x, t.y);
  await page.mouse.down();
  await page.mouse.move(t.x + 60, t.y, { steps: 15 });
  await page.mouse.up();
  const c = Number((await dd.$('contrast-out').textContent()).replace('−', '-'));
  expect(c, 'contrast after the drag').toBeGreaterThan(0);
  await page.keyboard.press('Control+Z');
  await expect(dd.$('contrast-out')).toHaveText('0');
  await is('blue');
  await page.keyboard.press('Control+Z');
  await is('atkinson');
  await dd.cmp.click();
  await expect(dd.cmp).toBeChecked();
  await dd.choose('zoom', 2);
  await dd.undo.click();
  await is('fs');
  await expect(dd.cmp).toBeChecked();
  await expect(dd.radio('zoom', 2)).toBeChecked();
  await dd.redo.click();
  await is('atkinson');
});
