// TEST_PLAN §4.4, area VIS-B: VIS-032 … VIS-052 (VIS-050 is the user's NVDA pass, §7 C). WCAG 2.2 AA in Chrome:
// axe in two runs per state (Q10), the CDP accessibility tree, keyboard walks, focus visibility, target size (Q5),
// reflow, reduced motion, forced colours, colour-independence, inert areas, single-pointer alternatives (Q3),
// landscape and short windows, and the phone dock.
// Every expectation comes from the plan's Expected column and the spec it cites (§1: the code is never the oracle);
// the code was read only for selectors and for how to drive a feature.
import { readFileSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, F, payload, PHONE, SMALL_PHONE } from './fixtures.mjs';
import { installWorkerSpy, workerLog, holdReplies, releaseReplies } from './helpers/worker-spy.mjs';
import { touch } from './helpers/touch.mjs';

/* ================================ helpers ================================ */

// A measured interval (gesture timing, "300 ms apart"), never a wait for a state: those use web-first waits.
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const HEIC = () => ({ name: 'IMG_2041.HEIC', mimeType: 'image/heic', buffer: readFileSync(F('fake.heic')) });

/** Page-side helpers, installed before every load as window.__visb. */
const PAGE_LIB = () => {
  const name = (el) => {
    if (!el) return 'null';
    if (el.id) return `#${el.id}`;
    if (el.type === 'radio') return `radio:${el.name}=${el.value}`;
    if (el.dataset?.sample) return `sample:${el.dataset.sample}`;
    if (el.dataset?.tab) return `${el.closest('#dock') ? 'dock' : 'tab'}:${el.dataset.tab}`;
    if (el.matches?.('.cell')) return `cell:${el.dataset.method}`;
    const input = el.matches?.('label') && el.querySelector('input');
    if (input) return `label(${input.name || input.id}${input.value && input.type === 'radio' ? `=${input.value}` : ''})`;
    const anc = el.parentElement?.closest('[id]');
    const cls = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).join('.')}` : '';
    return `${anc ? `#${anc.id} ` : ''}${el.tagName.toLowerCase()}${cls}`;
  };
  const shown = (el) => el.getClientRects().length > 0 && el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true });
  const visuallyHidden = (el) => {
    for (let a = el; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).clip === 'rect(0px, 0px, 0px, 0px)') return true;
    return false;
  };
  const modal = () => document.querySelector('dialog:modal');
  const live = (el) => shown(el) && !el.closest('[inert]') && (!modal() || modal().contains(el));
  /** What a pointer or a ring hits for a control: the label of a visually hidden radio or checkbox. */
  const target = (el) => (el.matches('input[type=radio], input[type=checkbox]:not(.switch)') && el.closest('label')) || el;
  const CONTROLS = 'button, input:not([type=hidden]):not([type=file]), textarea, select, summary, [role=tab], [role=radio], [tabindex="0"]';
  const controls = () => [...document.querySelectorAll(CONTROLS)].filter(live);
  const box = (r) => ({ x: r.left, y: r.top, width: r.width, height: r.height });

  /** VIS-028 rule: text that overflows its box or is cut by a clipping ancestor (only #pName may ellipsise). */
  function clipped() {
    const out = [];
    for (const el of document.body.querySelectorAll('*')) {
      if (el.closest('svg, script, style, #pName, dialog:not([open])')) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own || !shown(el) || visuallyHidden(el)) continue;
      const text = `"${el.textContent.trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) out.push(`${name(el)} ${text} overflows: ${el.scrollWidth}×${el.scrollHeight} in ${el.clientWidth}×${el.clientHeight}`);
      const r = el.getBoundingClientRect();
      for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (/auto|scroll/.test(cs.overflowX) || /auto|scroll/.test(cs.overflowY)) break; // reachable by scrolling
        const ar = a.getBoundingClientRect();
        if (/hidden|clip/.test(cs.overflowX) && (r.left < ar.left - 1 || r.right > ar.right + 1)) { out.push(`${name(el)} ${text} cut sideways by ${name(a)}`); break; }
        if (/hidden|clip/.test(cs.overflowY) && (r.top < ar.top - 1 || r.bottom > ar.bottom + 1)) { out.push(`${name(el)} ${text} cut vertically by ${name(a)}`); break; }
      }
    }
    return out;
  }
  function pageScroll() {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth) out.push(`page scrollWidth ${document.documentElement.scrollWidth} > ${innerWidth}`);
    const y = scrollY;
    scrollBy(100, 0);
    if (scrollX !== 0) out.push(`page scrolls sideways: scrollX ${scrollX} after scrollBy(100,0)`);
    scrollTo(0, y);
    return out;
  }
  /** VIS-028 check script (desktop rules apply when the desktop layout is on). */
  function layout() {
    const out = pageScroll();
    const vw = innerWidth, vh = innerHeight, phone = matchMedia('(max-width: 760px)').matches;
    const rect = (el) => el.getBoundingClientRect();
    const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    const pairs = (els, what) => {
      for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
        const o = overlap(rect(els[i]), rect(els[j]));
        if (o > 0) out.push(`${what}: ${name(els[i])} and ${name(els[j])} overlap by ${o.toFixed(1)} px²`);
      }
    };
    if (!phone) {
      const p = rect(document.getElementById('panel'));
      if (Math.abs(p.left) > 0.5 || Math.abs(p.width - 336) > 0.5) out.push(`#panel x ${p.left}, width ${p.width} (want 0, 336)`);
      for (const el of document.querySelectorAll('.phone-only')) if (el.getClientRects().length) out.push(`.phone-only rendered: ${name(el)}`);
      pairs(['.lamp', '.brand', '#viewSet', '#openBtn', '#exportBtn', '#helpBtn'].map((s) => document.querySelector(s)).filter(shown), 'header');
      const bar = [...document.querySelectorAll('.stage-bar')].find(shown);
      if (bar) pairs([...bar.querySelectorAll(':scope > *, :scope > * > *')].filter((el) => shown(el) && !visuallyHidden(el) && !el.matches('.gap, .l, fieldset')), 'stage bar');
    }
    const dlg = document.getElementById('exportDlg');
    for (const el of [...(dlg.open ? [dlg] : []), ...document.querySelectorAll('.toast')]) {
      const r = rect(el);
      if (r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5) out.push(`${name(el)} outside the viewport: ${Math.round(r.left)},${Math.round(r.top)} – ${Math.round(r.right)},${Math.round(r.bottom)} in ${vw}×${vh}`);
    }
    const word = document.querySelector('h1.word'), w = rect(word);
    if (w.left < 0 || w.top < 0 || w.right > vw || w.bottom > vh || word.scrollWidth > word.clientWidth + 1) out.push('h1.word not fully visible');
    return out.concat(clipped());
  }
  /** Every control scrolled into view (vertical scrolling only) lies wholly inside the viewport and its clip boxes. */
  function reach() {
    const out = [];
    const vw = innerWidth, vh = innerHeight;
    for (const el of controls()) {
      const t = target(el);
      t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = t.getBoundingClientRect();
      let bad = r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1 ? `outside the ${vw}×${vh} viewport (${Math.round(r.left)},${Math.round(r.top)} – ${Math.round(r.right)},${Math.round(r.bottom)})` : '';
      for (let a = t.parentElement; a && !bad && a !== document.documentElement; a = a.parentElement) {
        const cs = getComputedStyle(a), ar = a.getBoundingClientRect();
        const printPans = a.id === 'well' && !document.getElementById('easel').hidden;
        if (a.scrollLeft !== 0 && !printPans) bad = `needs sideways scrolling of ${name(a)} (scrollLeft ${a.scrollLeft})`;
        else if (cs.overflowX !== 'visible' && !printPans && (r.left < ar.left - 1 || r.right > ar.right + 1)) bad = `cut sideways by ${name(a)}`;
        else if (cs.overflowY !== 'visible' && (r.top < ar.top - 1 || r.bottom > ar.bottom + 1)) bad = `cut vertically by ${name(a)}`;
      }
      if (bad) out.push(`${name(t)}: ${bad}`);
    }
    return out;
  }
  /** VIS-044: only the print may pan in two dimensions. */
  function panners() {
    const out = [];
    for (const el of document.body.querySelectorAll('*')) {
      if (!shown(el)) continue;
      const cs = getComputedStyle(el);
      if (/auto|scroll/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1 && !(el.id === 'well' && !document.getElementById('easel').hidden)) out.push(`${name(el)} scrolls sideways (${el.scrollWidth} > ${el.clientWidth})`);
    }
    return out;
  }
  /** VIS-043: the plan's target list, visible and operable now. */
  function targets() {
    const sel = 'button, [role=tab], .seg > label, .t, label.opt, label.cmp, .sl, input[type=color], summary, #widthNum, #hexIn, .field';
    return [...document.querySelectorAll(sel)].filter(live).map((el) => ({ d: name(el), ...box(el.getBoundingClientRect()) }));
  }
  /** VIS-042: the focused element, the box that carries its ring, and what sits at its centre (scrolled to the
   *  middle first; asIs: measured where the Tab left it, VIS-051). */
  function ring(asIs) {
    const f = document.activeElement;
    const owner = f.id === 'divider' ? f.parentElement.querySelector('.knob') : f.id === 'fname' ? f.closest('.field') : target(f);
    if (!asIs) f.scrollIntoView({ block: 'center', inline: 'nearest' });
    const fr = f.getBoundingClientRect();
    const hit = document.elementFromPoint(fr.left + fr.width / 2, fr.top + fr.height / 2);
    const hitOk = !!hit && (hit === f || f.contains(hit) || owner.contains(hit) || [...(f.labels ?? [])].some((l) => l.contains(hit)));
    const rad = parseFloat(getComputedStyle(owner).borderTopLeftRadius) || 0;
    return { o: box(owner.getBoundingClientRect()), radius: rad, thumb: f.type === 'range' && f.id !== 'divider', hit: name(hit), hitOk };
  }
  /** VIS-034: elements that carry both aria-label and visible text. */
  function labelled() {
    const WIDGET = 'button, input, select, textarea, summary, a[href], [role=button], [role=radio], [role=tab], [role=switch], [role=checkbox], [role=slider], [role=link], [role=option]';
    const visibleText = (el) => (el.matches('input, select, textarea') ? [...(el.labels ?? [])] : [el]).map((p) => p.innerText).join(' ').replace(/\s+/g, ' ').trim();
    const list = [...document.querySelectorAll('[aria-label]')].filter((el) => el.matches(WIDGET) && shown(el) && visibleText(el));
    list.forEach((el, i) => el.setAttribute('data-visb-lin', String(i))); // for the CDP lookup; removed by the caller
    return list.map((el) => ({ d: name(el), text: visibleText(el) }));
  }
  /** Is focus somewhere a keyboard user can see and use? */
  function focusState() {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) return document.hasFocus() ? 'body (focus dropped)' : 'left the page';
    if (!shown(el)) return `hidden: ${name(el)}`;
    if (el.closest('[inert]')) return `inert: ${name(el)}`;
    if (el.disabled) return `disabled: ${name(el)}`;
    return 'ok';
  }
  window.__visb = { name, shown, clipped, layout, reach, panners, targets, ring, labelled, focusState, pageScroll };
};

/** Load the app with the page-side helpers (§2.3 E2E setup). */
async function go(page, dd, url) {
  await page.addInitScript(PAGE_LIB);
  await dd.goto(url);
}
const lib = (page, fn, arg) => page.evaluate(([f, a]) => window.__visb[f](a), [fn, arg]);
/** Classic scrollbars, as on Windows and Linux (Playwright starts Chrome with --hide-scrollbars: no gutter at all).
 *  launchOptions is a worker option, which test.use() refuses inside a describe, so it gets a test type of its own. */
const withScrollbars = test.extend({ launchOptions: { args: ['--force-color-profile=srgb'], ignoreDefaultArgs: ['--hide-scrollbars'] } });
/** Two animation frames later: a style or scroll change has been painted. */
const painted = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** A short name for the focused element; 'outside' once focus has left the page, 'body' if it was dropped. */
const FOCUS = () => {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return document.hasFocus() ? 'body' : 'outside';
  let d;
  if (el.type === 'radio') d = `radio:${el.name}`;
  else if (el.id) d = `#${el.id}`;
  else if (el.dataset.sample) d = `sample:${el.dataset.sample}`;
  else if (el.closest('#dock')) d = `dock:${el.dataset.tab}`;
  else if (el.matches('.cell')) d = `cell:${el.dataset.method}`;
  else if (el.matches('#fine > summary')) d = 'summary';
  else if (el.matches('#swatches input')) d = `swatch:${el.dataset.i}`;
  else if (el.matches('.toast .x')) d = `toast-x:${[...el.closest('#toasts').children].indexOf(el.closest('.toast'))}`;
  else if (el.matches('#dropErr button')) d = 'dropErr-x';
  else if (el.matches('#helpDlg [data-close]')) d = 'help-x';
  else d = el.tagName.toLowerCase();
  if (el.closest('[inert]')) d += ' [inert]';
  if (!el.getClientRects().length || !el.checkVisibility()) d += ' [hidden]';
  if (el.disabled) d += ' [disabled]';
  return d;
};
const focused = (page) => page.evaluate(FOCUS);
const press = (page, key, n = 1) => (async () => { for (let i = 0; i < n; i++) await page.keyboard.press(key); })();
async function tabTo(page, want, { shift = false, max = 70 } = {}) {
  for (let i = 0; i <= max; i++) {
    if ((await focused(page)) === want) return;
    await page.keyboard.press(shift ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`${shift ? 'Shift+Tab' : 'Tab'} never reached ${want}`);
}
/** Tab (or Shift+Tab) until focus is back on the first stop; the stops in order, without 'outside'. */
async function tabCycle(page, { shift = false, max = 90 } = {}) {
  const stops = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(shift ? 'Shift+Tab' : 'Tab');
    const d = await focused(page);
    if (d === 'outside') continue;
    if (stops.length && d === stops[0]) return stops;
    stops.push(d);
  }
  throw new Error(`no complete Tab cycle in ${max} presses: ${stops.join(' > ')}`);
}
/** a ≥ b at layout precision: Chrome lays out in 1/64 px units, so 44 can come back as 43.99997. */
const atLeast = (a, b) => a >= b - 1 / 64;
const rotate = (a, first) => { const i = a.indexOf(first); return i < 0 ? a : [...a.slice(i), ...a.slice(0, i)]; };

/** Wait until no finite CSS animation or transition is running (a state is scanned settled, not mid-fade). */
const settled = (page) => expect.poll(() => page.evaluate(() => document.getAnimations()
  .filter((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime)).length), { message: 'animations settle' }).toBe(0);

/** Q10: two axe runs per state; every violation as "rule [impact] targets". */
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
async function axeViolations(page) {
  await settled(page);
  const all = await new AxeBuilder({ page }).withTags(AXE_TAGS).disableRules(['color-contrast']).analyze();
  const contrast = await new AxeBuilder({ page }).withRules(['color-contrast']).exclude('[inert]').analyze();
  return [...all.violations, ...contrast.violations].map((v) => `${v.id} [${v.impact}] ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

/** Chrome's accessibility tree (CDP Accessibility.getFullAXTree), looked up by CSS selector. */
const axInfo = (n) => (n ? {
  role: n.role?.value ?? '', name: n.name?.value ?? '', description: n.description?.value ?? '', ignored: !!n.ignored,
  props: Object.fromEntries((n.properties ?? []).map((p) => [p.name, p.value?.value])),
} : null);
async function axTree(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Accessibility.enable');
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  const byBackend = new Map(nodes.filter((n) => n.backendDOMNodeId).map((n) => [n.backendDOMNodeId, n]));
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
  const all = async (selector) => {
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector });
    const out = [];
    for (const nodeId of nodeIds) {
      const { node } = await cdp.send('DOM.describeNode', { nodeId });
      out.push(axInfo(byBackend.get(node.backendNodeId)));
    }
    return out;
  };
  return { nodes: nodes.map(axInfo), all, one: async (s) => (await all(s))[0] ?? null, close: () => cdp.detach().catch(() => {}) };
}
async function ax(page, selector) {
  const t = await axTree(page);
  try { return await t.one(selector); } finally { await t.close(); }
}
/** An AX node that a user of assistive technology meets: present and not ignored. */
/** Chrome's CDP role name for ARIA role="img" is "image". */
const isImg = (n) => n?.role === 'img' || n?.role === 'image';
/** Act, then wait for the worker's next print (needs installWorkerSpy): "Developed" alone can still be the old print's status. */
const prints = async (page) => (await workerLog(page)).filter((e) => e.dir === 'in' && (e.type === 'render' || e.type === 'sheet')).length;
async function untilPrinted(page, dd, act) {
  const n = await prints(page);
  await act();
  await expect.poll(() => prints(page), { message: 'a new print arrives', timeout: 60_000 }).toBeGreaterThan(n);
  await dd.developed();
}
const exposed = (n) => !!n && !n.ignored;

/** Decode a Chrome screenshot (8-bit PNG, RGB or RGBA) to RGBA. */
function decodePng(buf) {
  let p = 8, w = 0, h = 0, ct = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG'); }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct], stride = w * ch, raw = inflateSync(Buffer.concat(idat)), px = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  const paeth = (a, b, c) => { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      cur[x] = (line[x] + (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? paeth(a, b, c) : 0)) & 255;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, i = x * ch;
      if (ch >= 3) { px[o] = cur[i]; px[o + 1] = cur[i + 1]; px[o + 2] = cur[i + 2]; }
      else px[o] = px[o + 1] = px[o + 2] = cur[i];
      px[o + 3] = 255;
    }
    [prev, cur] = [cur, prev];
  }
  return { w, h, px, at: (x, y) => { const o = (y * w + x) * 4; return [px[o], px[o + 1], px[o + 2]]; } };
}
const AMBER = [255, 181, 71], INK = [11, 6, 6], PAPER = [242, 227, 220];
const near = (c, q, tol) => Math.abs(c[0] - q[0]) <= tol && Math.abs(c[1] - q[1]) <= tol && Math.abs(c[2] - q[2]) <= tol;
const nearAt = (px, i, q, tol) => Math.abs(px[i] - q[0]) <= tol && Math.abs(px[i + 1] - q[1]) <= tol && Math.abs(px[i + 2] - q[2]) <= tol;
const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** A screenshot of a CSS-px rect (cut to the viewport), decoded. */
async function shot(page, r) {
  const vp = page.viewportSize();
  const x = Math.max(0, Math.floor(r.x)), y = Math.max(0, Math.floor(r.y));
  const clip = { x, y, width: Math.max(1, Math.min(vp.width, Math.ceil(r.x + r.width)) - x), height: Math.max(1, Math.min(vp.height, Math.ceil(r.y + r.height)) - y) };
  const png = await page.screenshot({ clip });
  return { clip, png, img: decodePng(png) };
}
const rectOf = (loc) => loc.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; });

/** Hold Image.decode() so the "Opening photo…" state stays on screen until released (an opening's held worker). */
const holdDecode = (page) => page.evaluate(() => {
  const real = HTMLImageElement.prototype.decode;
  window.__decodeGate = new Promise((r) => { window.__releaseDecode = r; });
  HTMLImageElement.prototype.decode = function decode() { return window.__decodeGate.then(() => real.call(this)); };
});
const releaseDecode = (page) => page.evaluate(() => window.__releaseDecode());

/* ---------- shared states ---------- */

const errorToast = async (page, dd) => { await dd.openFile(payload('notes.txt')); await expect(page.locator('.toast.err')).toBeVisible(); };
const successToast = async (page, dd) => { await dd.openExport(); await dd.save(); await expect(page.locator('.toast.ok')).toBeVisible(); };
const openHelp = async (page, dd) => { await dd.helpBtn.click(); await expect(dd.helpDlg).toBeVisible(); };
const sheetDev = async (dd) => { await dd.choose('view', 'sheet'); await dd.developed(); await expect(dd.csheet).toBeVisible(); };

/** Desktop states of VIS-032 (1–14; 15 needs its own viewport). */
const DESKTOP_STATES = {
  1: ['empty', async () => {}],
  2: ['empty with the HEIC error', async (page, dd) => { await dd.openFile(HEIC()); await expect(dd.dropErr).toBeVisible(); }],
  3: ['Preview', async (page, dd) => { await dd.sample(); }],
  4: ['Compare on, divider focused', async (page, dd) => { await dd.sample(); await dd.cmp.check(); await dd.divider.focus(); }],
  5: ['Contact sheet Detail', async (page, dd) => { await dd.sample(); await sheetDev(dd); }],
  6: ['Whole frame', async (page, dd) => { await dd.sample(); await sheetDev(dd); await dd.choose('sheetMode', 'whole'); }],
  7: ['export popover', async (page, dd) => { await dd.sample(); await dd.openExport(); }],
  8: ['Help', async (page, dd) => { await dd.sample(); await openHelp(page, dd); }],
  9: ['error toast', async (page, dd) => { await dd.sample(); await errorToast(page, dd); }],
  10: ['success toast', async (page, dd) => { await dd.sample(); await successToast(page, dd); }],
  11: ['From this photo with stepper', async (page, dd) => { await dd.sample(); await dd.choose('palette', 'photo'); await dd.developed(); await expect(page.locator('#photoPalRow')).toBeVisible(); }],
  12: ['custom editor after "Use these colours" with "#zz"', async (page, dd) => {
    await dd.sample(); await dd.choose('palette', 'custom'); await expect(dd.palEditor).toBeVisible();
    await dd.hexIn.fill('#zz'); await dd.hexApply.click(); await expect(dd.hexMsg).not.toBeEmpty();
  }],
  13: ['Fine-tune open with Bayer 4×4', async (page, dd) => {
    await dd.sample(); await page.locator('#fine summary').click(); await dd.choose('method', 'bayer4'); await dd.developed(); await expect(dd.optSerp).toBeDisabled();
  }],
  14: ['developing (held worker)', async (page, dd) => {
    await dd.sample(); await holdReplies(page, ['render']); await dd.choose('width', 640); await expect(dd.progress).toBeVisible();
  }],
};

/** Phone states of VIS-033 (and VIS-030's list for VIS-043). */
const PHONE_STATES = {
  empty: async () => {},
  Preview: async (page, dd) => { await dd.sample(); },
  'Compare on': async (page, dd) => { await dd.sample(); await dd.cmpPh.tap(); await expect(dd.cmpPh).toHaveAttribute('aria-pressed', 'true'); },
  'Width sheet': async (page, dd) => { await dd.sample(); await dd.openSheet('width'); },
  'Method sheet': async (page, dd) => { await dd.sample(); await dd.openSheet('method'); await expect(page.locator('#mdesc')).toContainText(/\d+ ms/); },
  'Palette sheet (From this photo)': async (page, dd) => {
    await dd.sample(); await dd.openSheet('palette'); await dd.choose('palette', 'photo'); await dd.developed(); await expect(page.locator('#photoPalRow')).toBeVisible();
  },
  'custom editor page': async (page, dd) => {
    await dd.sample(); await dd.openSheet('palette'); await dd.choose('palette', 'custom');
    if (await page.locator('#editCustom').isVisible()) await page.locator('#editCustom').tap();
    await expect(dd.palEditor).toBeVisible();
  },
  'Exposure sheet with Fine-tune open': async (page, dd) => {
    await dd.sample(); await dd.openSheet('exposure'); await page.locator('#fine summary').tap(); await expect(dd.fine).toHaveAttribute('open', '');
  },
  'export sheet': async (page, dd) => { await dd.sample(); await dd.openExport(); },
  Help: async (page, dd) => { await dd.sample(); await dd.helpBtn.tap(); await expect(dd.helpDlg).toBeVisible(); },
  'error toast': async (page, dd) => { await dd.sample(); await errorToast(page, dd); },
  'opening (held decode)': async (page, dd) => {
    await dd.sample(); await dd.cmpPh.tap(); await holdDecode(page); await dd.openFile(F('narrow-300x200.png'));
    await expect(dd.progress).toBeVisible(); await expect(dd.progress).toHaveClass(/ind/);
  },
};

/* ================================ VIS-032 ================================ */

test.describe('VIS-032 axe on every desktop state', () => {
  for (const [n, [label, setup]] of Object.entries(DESKTOP_STATES)) {
    test(`VIS-032 (state ${n}: ${label}) axe on every desktop state @a11y`, async ({ page, dd }) => {
      if (n === '14') await installWorkerSpy(page);
      await go(page, dd);
      await setup(page, dd);
      expect(await axeViolations(page), `axe violations in state ${n} (${label})`).toEqual([]);
      if (n === '1') {
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');
        await expect(page).toHaveTitle('Dither Darkroom');
      }
      if (n === '14') { await releaseReplies(page); await dd.developed(); }
    });
  }
  test.describe('reduced view at 900×800 DPR 2', () => {
    test.use({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 2 });
    test('VIS-032 (state 15: reduced view, VIS-025 step 1) axe on every desktop state @a11y', async ({ page, dd }) => {
      await go(page, dd);
      await dd.sample();
      await dd.widthNum.fill('1024');
      await dd.widthNum.press('Tab');
      await dd.developed();
      await expect(dd.reduced).toBeVisible();
      expect(await axeViolations(page), 'axe violations in state 15 (reduced view)').toEqual([]);
    });
  });
});

/* ================================ VIS-033 ================================ */

for (const [size, device] of [['Phone', PHONE], ['Small phone', SMALL_PHONE]]) {
  test.describe(`VIS-033 axe on every phone state, ${size}`, () => {
    test.use(device);
    for (const [label, setup] of Object.entries(PHONE_STATES)) {
      test(`VIS-033 (${size}: ${label}) axe on every phone state @phone @a11y`, async ({ page, dd }) => {
        await go(page, dd);
        await setup(page, dd);
        expect(await axeViolations(page), `axe violations, ${size}, ${label}`).toEqual([]);
        if (label.startsWith('opening')) { await releaseDecode(page); await dd.developed(); }
      });
    }
  });
}

/* ================================ VIS-034 ================================ */

test('VIS-034 (groups) Choice groups: native radios in fieldsets with legends, arrows @a11y', async ({ page, dd }) => {
  await installWorkerSpy(page);
  await go(page, dd);
  await dd.sample();
  await page.locator('#fine summary').click();
  await dd.choose('palette', 'photo');
  await dd.developed();

  // Each group: a fieldset with a legend holding native radios of one name, exactly one checked; role group named by the legend.
  const WANT = { method: 'Method', palette: 'Palette', width: 'Print width', zoom: 'View', scale: /^Scale/i, match: 'Colour match', algo: null, sheetMode: null, view: null };
  const groups = {};
  const readGroups = async (names) => {
    const t = await axTree(page);
    for (const g of names) {
      const dom = await page.evaluate((n) => {
        const radios = [...document.querySelectorAll(`input[name="${n}"]`)];
        const fs = radios[0]?.closest('fieldset');
        return {
          count: radios.length, native: radios.every((r) => r.type === 'radio'), checked: radios.filter((r) => r.checked).length,
          sameFieldset: !!fs && radios.every((r) => r.closest('fieldset') === fs), legend: fs?.querySelector(':scope > legend')?.textContent.trim() ?? null,
        };
      }, g);
      await page.locator(`input[name="${g}"]`).first().evaluate((r) => r.closest('fieldset')?.setAttribute('data-visb-group', r.name));
      const node = await t.one(`fieldset[data-visb-group="${g}"]`);
      const radios = await t.all(`input[name="${g}"]`);
      const labels = await page.locator(`input[name="${g}"]`).evaluateAll((rs) => rs.map((r) => [...r.labels].map((l) => l.innerText).join(' ').replace(/\s+/g, ' ').trim()));
      groups[g] = { ...dom, role: node?.role, name: node?.name, ignored: node?.ignored, radioNames: radios.map((r) => r?.name ?? null), labels };
    }
    await t.close();
  };
  await sheetDev(dd); // the sheet's Whole frame / Detail group is only rendered on the contact sheet
  await readGroups(['sheetMode']);
  await dd.choose('view', 'preview');
  await dd.developed();
  await dd.openExport();
  await readGroups(['method', 'palette', 'width', 'zoom', 'scale', 'match', 'algo', 'view']);

  for (const [g, want] of Object.entries(WANT)) {
    const r = groups[g];
    expect.soft(r.native && r.sameFieldset, `${g}: native radios of one name in one fieldset`).toBe(true);
    expect.soft(r.legend, `${g}: the fieldset has a legend`).toBeTruthy();
    expect.soft(r.checked, `${g}: exactly one radio checked`).toBe(1);
    expect.soft(r.role, `${g}: role`).toBe('group');
    expect.soft(r.ignored, `${g}: exposed`).toBe(false);
    // Case-insensitive: board P draws the section legends in uppercase and Chrome names the group from that text.
    if (want instanceof RegExp) expect.soft(r.name, `${g}: group name`).toMatch(want);
    else if (want) expect.soft(r.name?.toLowerCase(), `${g}: group name (no section number fused on)`).toBe(want.toLowerCase());
    else expect.soft(r.name, `${g}: group named by its legend`).toBe(r.legend);
    r.radioNames.forEach((nm, i) => {
      const norm = (s) => (s ?? '').replace(/\s+/g, '').toLowerCase();
      expect.soft(norm(nm).includes(norm(r.labels[i])), `${g}: radio name "${nm}" contains its visible label "${r.labels[i]}"`).toBe(true);
    });
  }
  for (const [g, label] of [['width', '128'], ['method', 'Floyd–Steinberg'], ['scale', '×4'], ['match', 'Perceptual'], ['algo', 'k-means'], ['sheetMode', 'Detail 200%']]) {
    const i = groups[g].labels.findIndex((l) => l.startsWith(label));
    expect.soft(groups[g].radioNames[i] ?? '', `${g}: the ${label} radio's name`).toContain(label);
  }

  // ArrowRight on the checked radio checks the next option (wrapping), and the print redevelops.
  const arrowRight = async (g, redevelops) => {
    const values = await page.locator(`input[name="${g}"]`).evaluateAll((rs) => rs.filter((r) => !r.disabled).map((r) => r.value));
    const before = await page.locator(`input[name="${g}"]:checked`).getAttribute('value');
    const next = values[(values.indexOf(before) + 1) % values.length];
    const printed = await prints(page);
    await page.locator(`input[name="${g}"]:checked`).focus();
    await page.keyboard.press('ArrowRight');
    await expect.soft(dd.radio(g, next), `${g}: ArrowRight from ${before} checks ${next}`).toBeChecked();
    if (redevelops) {
      await expect.poll(() => prints(page), { message: `${g}: the print redevelops`, timeout: 60_000 }).toBeGreaterThan(printed);
      await dd.developed();
    }
  };
  await arrowRight('scale', false); // popover still open
  await arrowRight('algo', true);   // k-means → median cut (wraps)
  await arrowRight('palette', true); // From this photo → 1-bit (wraps)
  await arrowRight('match', true);  // Perceptual → RGB (wraps)
  await arrowRight('method', true); // Floyd–Steinberg → Atkinson
  await arrowRight('width', true);  // 320 → 480
  await arrowRight('view', true);   // Preview → Contact sheet
  await dd.developed();
  await arrowRight('sheetMode', false); // Detail → Whole frame (wraps)
  await arrowRight('view', false);  // Contact sheet → Preview (wraps)
  await arrowRight('zoom', false);  // Fit → 100%
});

test('VIS-034 (label in name) Every accessible name contains the visible text; #swRemove (D3) @a11y', async ({ page, dd }) => {
  const misses = [];
  const check = async (state) => {
    const list = await lib(page, 'labelled');
    for (const [i, item] of list.entries()) {
      const node = await ax(page, `[data-visb-lin="${i}"]`);
      const nm = node?.name ?? '';
      item.name = nm;
      if (!nm.toLowerCase().replace(/\s+/g, ' ').includes(item.text.toLowerCase())) misses.push(`${state}: ${item.d} shows "${item.text}" but is named "${nm}"`);
    }
    await page.evaluate(() => document.querySelectorAll('[data-visb-lin]').forEach((e) => e.removeAttribute('data-visb-lin')));
    return list;
  };
  await go(page, dd);
  const empty = await check('empty');
  expect.soft(empty.find((x) => x.d === 'sample:harbour')?.name ?? '', '.fr "Harbour"').toContain('Harbour');

  await dd.sample();
  await page.locator('#fine summary').click();
  await dd.choose('palette', 'photo');
  await dd.developed();
  await sheetDev(dd);
  await dd.choose('view', 'preview');
  await dd.developed();
  await dd.openExport();
  const editor = await check('export popover open');
  expect.soft(editor.find((x) => x.d === '#editPhotoPal')?.name ?? '', '#editPhotoPal "Edit"').toContain('Edit');

  await page.keyboard.press('Escape');
  await expect(dd.exportDlg).toBeHidden();
  await page.locator('#customTile').click();
  await expect(dd.palEditor).toBeVisible();
  await check('custom editor');
  const rm = page.locator('#swRemove');
  const rmText = (await rm.innerText()).replace(/\s+/g, ' ').trim();
  const rmName = (await ax(page, '#swRemove'))?.name ?? '';

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(dd.fitPh).toBeVisible();
  const phone = await check('phone layout');
  expect.soft(phone.find((x) => x.d === '#fitPh')?.name ?? '', '#fitPh "Fit"').toContain('Fit');

  expect.soft(misses, 'label in name (WCAG 2.5.3)').toEqual([]);
  expect(rmText, '#swRemove visible text').toBe('Remove last');
  expect(rmName, '#swRemove accessible name (D3)').toContain('Remove last');
});

/* ================================ VIS-035 ================================ */

test('VIS-035 Switches, sliders and icon buttons: names, roles, states @a11y', async ({ page, dd }) => {
  await go(page, dd);
  await dd.sample();
  await page.locator('#fine summary').click();

  const cmp = await ax(page, '#cmp'), lin = await ax(page, '#optLinear'), serp = await ax(page, '#optSerp');
  expect.soft([cmp?.role, lin?.role, serp?.role], 'switch roles').toEqual(['switch', 'switch', 'switch']);
  expect.soft(cmp?.name).toBe('Compare');
  expect.soft(lin?.name).toMatch(/^Dither in linear light/);
  expect.soft(serp?.name).toMatch(/^Alternate row direction/);
  expect.soft([cmp?.props.checked, lin?.props.checked, serp?.props.checked], 'checked states at defaults').toEqual(['false', 'true', 'true']);
  await dd.optLinear.focus();
  await page.keyboard.press('Space');
  expect.soft((await ax(page, '#optLinear'))?.props.checked, 'after one Space').toBe('false');
  await page.keyboard.press('Space');
  expect.soft((await ax(page, '#optLinear'))?.props.checked, 'after two').toBe('true');
  await dd.developed();

  await dd.contrast.focus();
  await press(page, 'ArrowRight', 12);
  await dd.brightness.focus();
  await press(page, 'ArrowLeft', 20);
  await dd.developed();
  const sliders = {};
  for (const id of ['strength', 'brightness', 'contrast', 'midtones']) sliders[id] = await ax(page, `#${id}`);
  expect.soft(Object.values(sliders).map((n) => n?.role), 'slider roles').toEqual(['slider', 'slider', 'slider', 'slider']);
  expect.soft(Object.values(sliders).map((n) => n?.name), 'slider names').toEqual(['Strength', 'Brightness', 'Contrast', 'Midtones']);
  // aria-valuetext is read from the attribute: Chrome 157's CDP "valuetext" property ignores aria-valuetext even on a bare page.
  await expect.soft(dd.strength, 'Strength aria-valuetext').toHaveAttribute('aria-valuetext', '100%');
  await expect.soft(dd.contrast, 'Contrast aria-valuetext').toHaveAttribute('aria-valuetext', '+12');
  await expect.soft(dd.brightness, 'Brightness aria-valuetext').toHaveAttribute('aria-valuetext', /^[−-]20$/);
  for (const id of ['strength', 'brightness', 'contrast', 'midtones']) {
    await expect.soft(page.locator(`#${id}-out`), `#${id}-out is aria-hidden`).toHaveAttribute('aria-hidden', 'true');
    expect.soft(exposed(await ax(page, `#${id}-out`)), `#${id}-out not in the tree`).toBe(false);
  }

  await dd.choose('method', 'bayer4');
  await dd.developed();
  const serpOff = await ax(page, '#optSerp'), match = await ax(page, '#matchSet');
  expect.soft(serpOff?.props.disabled, '#optSerp disabled with Bayer 4×4').toBe(true);
  expect.soft(serpOff?.description ?? '', '#optSerp reason').not.toBe('');
  // A disabled fieldset: Chrome marks its radios disabled (the group node carries no state of its own).
  expect.soft(await page.locator('#matchSet').evaluate((f) => f.disabled), 'Colour match fieldset disabled').toBe(true);
  const t2 = await axTree(page);
  expect.soft((await t2.all('#matchSet input[type=radio]')).map((n) => n?.props.disabled), 'Colour match options disabled').toEqual([true, true]);
  await t2.close();
  expect.soft(match?.description ?? '', 'Colour match reason').not.toBe('');

  await dd.choose('palette', 'photo');
  await dd.developed();
  expect.soft((await ax(page, '#kMinus'))?.name).toBe('Fewer colours');
  expect.soft((await ax(page, '#kPlus'))?.name).toBe('More colours');

  for (const [sel, want] of [['#changeBtn', 'Change photo'], ['#helpBtn', 'Help'], ['#undo', 'Undo'], ['#redo', 'Redo']]) {
    const n = await ax(page, sel);
    expect.soft([n?.role, n?.name], sel).toEqual(['button', want]);
  }
  await dd.openExport();
  expect.soft((await ax(page, '#expClose'))?.name, 'export dialog ×').toBe('Close');
  await page.keyboard.press('Escape');
  await openHelp(page, dd);
  expect.soft((await ax(page, '#helpDlg [data-close]'))?.name, 'help dialog ×').toBe('Close');
  await page.keyboard.press('Escape');
  await expect(dd.helpDlg).toBeHidden();
  await errorToast(page, dd);
  expect.soft((await ax(page, '.toast .x'))?.name, 'toast ×').toBe('Dismiss');

  await dd.cmp.check();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(dd.cmpPh).toBeVisible();
  await expect.soft(dd.cmpPh, '#cmpPh after desktop Compare on').toHaveAttribute('aria-pressed', 'true');
  expect.soft((await ax(page, '#openIcon'))?.name, '#openIcon').toBe('Open photo');
  await dd.cmpPh.click(); // the context has no touch screen; a click is the tap
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.soft(dd.cmp, 'one shared Compare state').not.toBeChecked();
  expect.soft((await ax(page, '#cmp'))?.props.checked).toBe('false');
});

/* ================================ VIS-036 ================================ */

test.describe('VIS-036 phone', () => {
  test.use(PHONE);
  test('VIS-036 Phone tablist and sheets @phone @a11y', async ({ page, dd }) => {
    await go(page, dd);
    await dd.sample();
    await tabTo(page, 'dock:palette');
    await page.keyboard.press('Enter');
    await expect(dd.app).toHaveClass(/sheet-open/);
    expect.soft(await focused(page), 'focus on opening').toBe('#tab-palette');

    const list = await ax(page, '[role=tablist]');
    expect.soft([list?.role, list?.name], 'tablist').toEqual(['tablist', 'Settings']);
    const t = await axTree(page);
    const tabs = await t.all('[role=tab]');
    await t.close();
    expect.soft(tabs.map((n) => [n?.role, n?.name]), 'tabs').toEqual([['tab', 'Width'], ['tab', 'Method'], ['tab', 'Palette'], ['tab', 'Exposure']]);

    const state = () => page.evaluate(() => [...document.querySelectorAll('[role=tab]')].map((tab) => {
      const sec = document.getElementById(tab.getAttribute('aria-controls'));
      return {
        tab: tab.dataset.tab, selected: tab.getAttribute('aria-selected'), tabIndex: tab.tabIndex, h: tab.getBoundingClientRect().height,
        panelRole: sec?.getAttribute('role'), labelledBy: sec?.getAttribute('aria-labelledby') === tab.id, panelShown: !!sec && sec.checkVisibility(),
      };
    }));
    const expectTab = async (want, step) => {
      const s = await state();
      expect.soft(s.filter((x) => x.selected === 'true').map((x) => x.tab), `${step}: the selected tab`).toEqual([want]);
      expect.soft(s.map((x) => x.tabIndex), `${step}: roving tabindex`).toEqual(s.map((x) => (x.tab === want ? 0 : -1)));
      expect.soft(s.every((x) => x.panelRole === 'tabpanel' && x.labelledBy), `${step}: each tab controls a tabpanel it labels`).toBe(true);
      expect.soft(s.filter((x) => x.panelShown).map((x) => x.tab), `${step}: the visible panel`).toEqual([want]);
      expect.soft(await focused(page), `${step}: focus`).toBe(`#tab-${want}`);
      expect.soft(s.every((x) => atLeast(x.h, 44)), `${step}: tabs ≥ 44 px tall (${s.map((x) => x.h).join(', ')})`).toBe(true);
    };
    await expectTab('palette', 'opened');
    for (const [key, want] of [['ArrowRight', 'exposure'], ['ArrowRight', 'width'], ['Home', 'width'], ['End', 'exposure'], ['ArrowRight', 'width']]) {
      await page.keyboard.press(key);
      await expectTab(want, key);
    }
  });
});

/* ================================ VIS-037 ================================ */

test('VIS-037 Contact sheet radiogroup, roving tabindex, 2-D arrows and Enter @a11y', async ({ page, dd }) => {
  await go(page, dd);
  await dd.sample();
  await sheetDev(dd);
  const group = await ax(page, '#csheet');
  expect.soft(group?.role).toBe('radiogroup');
  expect.soft(group?.name ?? '').not.toBe('');
  const t = await axTree(page);
  const cells = await t.all('#csheet .cell');
  await t.close();
  expect.soft(cells.length).toBe(6);
  for (const c of cells) {
    expect.soft(c?.role).toBe('radio');
    expect.soft(c?.name ?? '').toMatch(/^(Threshold|Bayer 4×4|Bayer 8×8|Blue noise|Floyd–Steinberg|Atkinson), \d+ ms$/);
  }
  expect.soft(await page.locator('#csheet .cell canvas').evaluateAll((cs) => cs.every((c) => c.getAttribute('aria-hidden') === 'true')), 'cell canvases aria-hidden').toBe(true);

  const cellState = () => page.evaluate(() => [...document.querySelectorAll('#csheet .cell')].map((c) => ({
    m: c.dataset.method, checked: c.getAttribute('aria-checked'), ti: c.tabIndex, focused: document.activeElement === c,
    chosen: !c.querySelector('em').hidden && c.querySelector('em').checkVisibility(), grease: getComputedStyle(c.querySelector('.grease')).display !== 'none',
  })));
  const expectChosen = async (m, step) => {
    const s = await cellState();
    for (const c of s) {
      const on = c.m === m;
      expect.soft([c.checked, c.ti, c.focused, c.chosen, c.grease], `${step}: cell ${c.m}`).toEqual([String(on), on ? 0 : -1, on, on, on]);
    }
  };
  const s0 = await cellState();
  expect.soft(s0.filter((c) => c.ti === 0).map((c) => c.m), 'only the checked cell is tabbable').toEqual(['fs']);
  for (let i = 0; i < 40 && !(await focused(page)).startsWith('cell:'); i++) await page.keyboard.press('Tab');
  expect.soft(await focused(page), 'Tab reaches the checked cell').toBe('cell:fs');
  for (const [key, m] of [['ArrowUp', 'bayer4'], ['ArrowRight', 'bayer8'], ['ArrowDown', 'atkinson'], ['ArrowLeft', 'fs'], ['ArrowLeft', 'blue']]) {
    await page.keyboard.press(key);
    await expectChosen(m, key);
  }
  await page.evaluate(() => {
    window.__liveLog = [];
    const live = document.getElementById('live');
    new MutationObserver(() => window.__liveLog.push({ t: performance.now(), text: live.textContent })).observe(live, { childList: true, characterData: true, subtree: true });
    window.__enterAt = 0;
    document.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.__enterAt = performance.now(); }, { capture: true, once: true });
  });
  await page.keyboard.press('Enter');
  await expect(dd.easel).toBeVisible();
  await expect.soft(dd.radio('view', 'preview')).toBeChecked();
  expect.soft(await focused(page), 'focus after Enter').toBe('radio:view');
  expect.soft(await page.evaluate(() => document.activeElement.value)).toBe('preview');
  await expect.poll(() => page.evaluate(() => window.__liveLog.find((e) => e.text === 'Blue noise chosen, showing preview')?.t ?? null), { message: '#live announcement' }).not.toBeNull();
  const delay = await page.evaluate(() => window.__liveLog.find((e) => e.text === 'Blue noise chosen, showing preview').t - window.__enterAt);
  expect.soft(delay, '#live within 500 ms of Enter (proposed budget)').toBeLessThanOrEqual(500);
});

/* ================================ VIS-038 ================================ */

test('VIS-038 Print canvas role=img and the Compare divider @a11y', async ({ page, dd }) => {
  await installWorkerSpy(page);
  await go(page, dd);
  await dd.sample();
  let img = await ax(page, '#cvOut');
  await expect.soft(dd.cvOut).toHaveAttribute('role', 'img');
  expect.soft(isImg(img), `#cvOut AX role (${img?.role})`).toBe(true);
  for (const part of ['Floyd–Steinberg', '1-bit', '320 × 240']) expect.soft(img?.name ?? '').toContain(part);
  await untilPrinted(page, dd, () => dd.choose('method', 'atkinson'));
  await untilPrinted(page, dd, () => dd.choose('palette', 'silver4'));
  await untilPrinted(page, dd, () => dd.choose('width', 480));
  img = await ax(page, '#cvOut');
  for (const part of ['Atkinson', 'Silver 4', '480 × 360']) expect.soft(img?.name ?? '').toContain(part);
  await expect.soft(dd.cvOrig).toHaveAttribute('aria-hidden', 'true');
  expect.soft(exposed(await ax(page, '#cvOrig')), '#cvOrig not in the tree').toBe(false);

  await dd.cmp.check();
  await tabTo(page, '#divider');
  expect.soft(await dd.divider.evaluate((el) => `${el.tagName}/${el.type}`)).toBe('INPUT/range');
  const div = await ax(page, '#divider');
  expect.soft([div?.role, div?.name]).toEqual(['slider', 'Before/after divider']);
  await expect.soft(dd.divider).toHaveAttribute('aria-valuetext', '50% original, 50% dithered');
  for (const [key, want] of [['ArrowRight', '51% original, 49% dithered'], ['PageUp', '61% original, 39% dithered'], ['Home', '0% original, 100% dithered'], ['End', '100% original, 0% dithered'], ['PageDown', '90% original, 10% dithered']]) {
    await page.keyboard.press(key);
    await expect.soft(dd.divider, key).toHaveAttribute('aria-valuetext', want);
  }
  const [d, e] = [await rectOf(dd.divider), await rectOf(dd.easel)];
  for (const k of ['x', 'y', 'width', 'height']) expect.soft(Math.abs(d[k] - e[k]), `divider ${k} equals the easel's`).toBeLessThanOrEqual(0.5);
});

/* ================================ VIS-039 ================================ */

const PROGRESS_RECORDER = () => {
  const p = document.getElementById('progress'), live = document.getElementById('live'), exp = document.getElementById('exportBtn');
  window.__rec = { bar: [], live: [] };
  const snap = () => window.__rec.bar.push({ t: performance.now(), hidden: p.hidden, role: p.getAttribute('role'), label: p.getAttribute('aria-label'), now: p.getAttribute('aria-valuenow'), text: p.getAttribute('aria-valuetext'), exp: exp.textContent.trim() });
  new MutationObserver(snap).observe(p, { attributes: true });
  setInterval(snap, 16); // the plan's 16 ms sampling, on top of every attribute change
  new MutationObserver(() => window.__rec.live.push({ t: performance.now(), text: live.textContent })).observe(live, { childList: true, characterData: true, subtree: true });
};
/** Run a job and return the progress samples taken while it ran. */
async function recordJob(page, dd, act) {
  await page.evaluate(() => { window.__rec.bar.length = 0; window.__rec.live.length = 0; window.__t0 = performance.now(); });
  await untilPrinted(page, dd, act);
  return page.evaluate(() => ({ ms: performance.now() - window.__t0, bar: window.__rec.bar.filter((s) => s.t >= window.__t0), live: window.__rec.live.filter((s) => s.t >= window.__t0) }));
}

test('VIS-039 (1, 2) Progressbar semantics and a quiet live region during jobs @a11y', async ({ page, dd }) => {
  test.setTimeout(120_000);
  await installWorkerSpy(page);
  await go(page, dd);
  await dd.sample();
  await page.evaluate(PROGRESS_RECORDER);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });

  // (1) The plan's job: width 640 under CDP rate 6.
  let job = await recordJob(page, dd, () => dd.choose('width', 640));
  let shown = job.bar.filter((s) => !s.hidden);
  if (!shown.length) {
    // env: CDP CPU throttling does not slow the dedicated worker, so this job stays under 150 ms and no bar is due.
    // A big print with many colours (DESIGN_NOTES: "big prints with many colours") is slow in the worker itself.
    test.info().annotations.push({ type: 'env', description: `width 640 at rate 6 developed in ${Math.round(job.ms)} ms with no progress bar; re-run with 32 custom colours at width 1024` });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await untilPrinted(page, dd, () => page.locator('#customTile').click());
    const hex = Array.from({ length: 32 }, (_, i) => `#${(i * 8).toString(16).padStart(2, '0')}${(255 - i * 8).toString(16).padStart(2, '0')}${((i * 37) % 256).toString(16).padStart(2, '0')}`).join(' ');
    await dd.hexIn.fill(hex);
    await untilPrinted(page, dd, () => dd.hexApply.click());
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    job = await recordJob(page, dd, async () => { await dd.widthNum.fill('1024'); await dd.widthNum.press('Tab'); });
    shown = job.bar.filter((s) => !s.hidden);
  }
  expect(shown.length, `progress bar shown during a ${Math.round(job.ms)} ms job`).toBeGreaterThan(0);
  expect.soft(shown.every((s) => s.role === 'progressbar' && !!s.label), 'role progressbar with an accessible name').toBe(true);
  const nows = shown.map((s) => s.now);
  expect.soft(nows.every((v) => /^\d+$/.test(v ?? '') && +v >= 0 && +v <= 100), `aria-valuenow integers 0–100: ${[...new Set(nows)].join(',')}`).toBe(true);
  expect.soft(nows.every((v, i) => i === 0 || +v >= +nows[i - 1]), 'aria-valuenow never decreases').toBe(true);
  expect.soft(shown.filter((s) => !/^Developing… \d+%$/.test(s.text ?? '')).map((s) => s.text), 'aria-valuetext').toEqual([]);
  await expect.soft(dd.progress, 'hidden once Developed').toBeHidden();
  expect.soft(job.live.length, `#live changes during a ${Math.round(job.ms)} ms job`).toBeLessThanOrEqual(Math.ceil(job.ms / 750) + 1);

  // (2) The contact sheet, still throttled.
  const sheet = await recordJob(page, dd, () => dd.choose('view', 'sheet'));
  const sh = sheet.bar.filter((s) => !s.hidden);
  expect(sh.length, 'progress bar shown for the sheet').toBeGreaterThan(0);
  expect.soft(sh.filter((s) => !/^[0-6] of 6 developed$/.test(s.text ?? '')).map((s) => s.text), 'sheet aria-valuetext (D14)').toEqual([]);
  const ns = sh.map((s) => Number(/^(\d) of 6/.exec(s.text ?? '')?.[1] ?? NaN)).filter((n) => !Number.isNaN(n));
  expect.soft(ns.every((n, i) => i === 0 || n >= ns[i - 1]), `N never decreases: ${ns.join(',')}`).toBe(true);
  expect.soft(sh.filter((s) => !/^Developing… \d+%$/.test(s.exp)).map((s) => s.exp), 'Export button text while the sheet develops (D14)').toEqual([]);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
});

test('VIS-039 (3) Progressbar while opening a 48 MP photo: indeterminate @a11y @big', async ({ page, dd }) => {
  test.setTimeout(180_000);
  await go(page, dd);
  await dd.sample();
  // Every state of the bar is recorded in the page: the opening lasts about 2 s, too short for polling from outside.
  await page.evaluate(() => {
    const p = document.getElementById('progress');
    window.__open = [];
    new MutationObserver(() => window.__open.push({ hidden: p.hidden, cls: p.className, label: p.getAttribute('aria-label'), now: p.getAttribute('aria-valuenow') })).observe(p, { attributes: true });
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await dd.openFile(F('big-8064x6048.jpg'));
  // env: the main thread is busy for the whole opening (~2 s here), so polling, CDP reads and screenshots from outside
  // can't land inside it; the in-page record above is the instrument.
  await dd.developed(120_000);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const opening = (await page.evaluate(() => window.__open)).filter((st) => !st.hidden && /\bind\b/.test(st.cls));
  expect(opening.length, 'the indeterminate bar showed while opening').toBeGreaterThan(0);
  expect.soft(opening.every((st) => !!st.label), `an accessible name (aria-label: ${[...new Set(opening.map((st) => st.label))].join(', ')})`).toBe(true);
  expect.soft(opening.map((st) => st.now).filter((v) => v !== null), 'no aria-valuenow while opening').toEqual([]);
});

/* ================================ VIS-040 ================================ */

test('VIS-040 Keyboard-only walk of every desktop control @a11y', async ({ page, dd }) => {
  test.setTimeout(240_000);
  const key = (k, n) => press(page, k, n);
  const at = async (want, msg) => expect.soft(await focused(page), msg).toBe(want);
  await go(page, dd);

  await test.step('(1) empty page: Tab round the cycle, Enter on Harbour', async () => {
    const stops = await tabCycle(page);
    // #panel: it scrolls only inert content with no photo (board D2), so it is a Tab stop itself (WCAG 2.1.1)
    expect.soft(stops, 'empty-page Tab order (Q1)').toEqual(['#openBtn', '#helpBtn', '#panel', '#dropOpen', '#dropPaste', 'sample:harbour', 'sample:chart', 'sample:gradient', 'sample:fern']);
    expect.soft(stops.filter((s) => s.startsWith('radio:view')), 'the disabled view group is never focused').toEqual([]);
    expect.soft(stops.filter((s) => /\[(inert|hidden|disabled)\]/.test(s)), 'nothing inert, hidden or disabled').toEqual([]);
    await tabTo(page, 'sample:harbour');
    await key('Enter');
    await dd.developed();
    await expect(page.locator('#pName')).toHaveAttribute('title', 'Harbour (sample)');
  });

  await test.step('(2) developed: Space on Compare, Enter on Fine-tune, Tab and Shift+Tab round the cycle', async () => {
    await tabTo(page, '#cmp');
    await key('Space');
    await expect(dd.cmp).toBeChecked();
    await tabTo(page, 'summary', { shift: true });
    await key('Enter');
    await expect(dd.fine).toHaveAttribute('open', '');
    const want = ['radio:view', '#openBtn', '#exportBtn', '#helpBtn', '#changeBtn', 'radio:width', '#widthNum', 'radio:method', '#strength', 'radio:palette',
      '#brightness', '#contrast', '#midtones', 'summary', '#optLinear', 'radio:match', '#optSerp', '#cmp', 'radio:zoom', '#divider'];
    const fwd = await tabCycle(page);
    expect.soft(rotate(fwd, 'radio:view'), 'Tab order follows the layout').toEqual(want);
    const back = await tabCycle(page, { shift: true });
    expect.soft(rotate([...back].reverse(), 'radio:view'), 'Shift+Tab is the same cycle reversed').toEqual(want);
  });

  await test.step('(3) operate every control from the keyboard', async () => {
    await tabTo(page, 'radio:view');
    await key('ArrowRight');
    await expect.soft(dd.radio('view', 'sheet')).toBeChecked();
    await expect.soft(dd.csheet).toBeVisible();
    await dd.developed();
    await key('ArrowLeft');
    await expect.soft(dd.radio('view', 'preview')).toBeChecked();
    await expect.soft(dd.easel).toBeVisible();
    for (const id of ['#openBtn', '#changeBtn']) {
      await tabTo(page, id);
      const chooser = page.waitForEvent('filechooser', { timeout: 5000 }).then(() => true, () => false);
      await key('Enter');
      expect.soft(await chooser, `Enter on ${id} opens the file picker`).toBe(true);
    }
    await tabTo(page, 'radio:width');
    await key('ArrowRight');
    await expect.soft(dd.radio('width', 480)).toBeChecked();
    await expect.soft(dd.readout).toHaveText('1024 × 768 photo → 480 × 360 print');
    await dd.developed();
    await key('Tab');
    await at('#widthNum');
    await key('Control+A');
    await page.keyboard.type('400');
    await key('Tab');
    await expect.soft(dd.readout).toHaveText('1024 × 768 photo → 400 × 300 print');
    await dd.developed();
    await at('radio:method');
    await key('ArrowRight');
    await expect.soft(dd.radio('method', 'atkinson')).toBeChecked();
    await dd.developed();
    await key('Tab');
    await at('#strength');
    await key('ArrowLeft');
    await expect.soft(dd.strength).toHaveValue('99');
    await key('PageDown');
    expect.soft(Number(await dd.strength.inputValue()), 'PageDown on Strength').toBeLessThan(99);
    await dd.developed();
    await tabTo(page, 'radio:palette');
    for (const v of ['silver4', 'sepia4', 'pocket', 'retro16', 'custom']) {
      await key('ArrowRight');
      await expect.soft(dd.radio('palette', v)).toBeChecked();
    }
    await expect.soft(dd.palEditor, 'arrows to Custom open the editor').toBeVisible();
    await dd.developed();
    const count = page.locator('#swCount');
    const n0 = Number(await count.textContent());
    await key('Tab');
    await at('swatch:0', 'Tab reaches the colour inputs');
    await tabTo(page, '#swAdd');
    await key('Enter');
    await expect.soft(count, 'Add').toHaveText(String(n0 + 1));
    await dd.developed();
    await tabTo(page, '#swRemove');
    await key('Enter');
    await expect.soft(count, 'Remove last').toHaveText(String(n0));
    await dd.developed();
    await tabTo(page, '#hexIn');
    await page.keyboard.type('#0e0d0c #f4f1ea');
    await tabTo(page, '#hexApply');
    await key('Enter');
    await expect.soft(count, '"Use these colours"').toHaveText('2');
    await expect.soft(dd.hexMsg).not.toBeEmpty();
    await dd.developed();
    await tabTo(page, 'radio:palette', { shift: true });
    await key('ArrowRight');
    await expect.soft(dd.radio('palette', 'photo')).toBeChecked();
    await dd.developed();
    await key('Tab');
    await at('radio:algo');
    await key('ArrowRight');
    await expect.soft(dd.radio('algo', 'median')).toBeChecked();
    await dd.developed();
    await key('Tab');
    await at('#kMinus');
    await key('Enter');
    await expect.soft(dd.kOut).toHaveText('5');
    await dd.developed();
    await key('Tab');
    await at('#kPlus');
    await key('Enter');
    await expect.soft(dd.kOut).toHaveText('6');
    await dd.developed();
    await key('Tab');
    await at('#editPhotoPal');
    await key('Enter');
    await expect.soft(dd.radio('palette', 'custom'), 'Edit copies the photo colours into Custom').toBeChecked();
    await expect.soft(dd.palEditor).toBeVisible();
    await dd.developed();
    await tabTo(page, '#brightness');
    await key('ArrowRight');
    await expect.soft(dd.brightness).toHaveAttribute('aria-valuetext', '+1');
    await dd.developed();
    await tabTo(page, '#expReset', { shift: true });
    await key('Enter');
    await expect.soft(dd.brightness, 'Reset').toHaveAttribute('aria-valuetext', '0');
    await dd.developed();
    await tabTo(page, '#contrast');
    await key('PageUp');
    expect.soft(await dd.contrast.getAttribute('aria-valuetext'), 'PageUp on Contrast').not.toBe('0');
    await key('Tab');
    await at('#midtones');
    await key('ArrowLeft');
    expect.soft(await dd.midtones.getAttribute('aria-valuetext'), 'ArrowLeft on Midtones').toMatch(/^[−-]1$/);
    await dd.developed();
    await tabTo(page, 'summary');
    await key('Enter');
    await expect.soft(dd.fine, 'Enter closes Fine-tune').not.toHaveAttribute('open', '');
    await key('Enter');
    await expect.soft(dd.fine, 'Enter opens it again').toHaveAttribute('open', '');
    await key('Tab');
    await at('#optLinear');
    await key('Space');
    await expect.soft(dd.optLinear).not.toBeChecked();
    await dd.developed();
    await key('Tab');
    await at('radio:match');
    await key('ArrowRight');
    await expect.soft(dd.radio('match', 'rgb')).toBeChecked();
    await dd.developed();
    await key('Tab');
    await at('#optSerp');
    await key('Space');
    await expect.soft(dd.optSerp).not.toBeChecked();
    await dd.developed();
    await key('Tab');
    await at('#cmp');
    await key('Space');
    await expect.soft(dd.cmp).not.toBeChecked();
    await key('Space');
    await expect.soft(dd.cmp).toBeChecked();
    await key('Tab');
    await at('#undo');
    await key('Enter');
    await expect.soft(dd.optSerp, 'Undo').toBeChecked();
    await dd.developed();
    await key('Tab');
    await at('#redo');
    await key('Enter');
    await expect.soft(dd.optSerp, 'Redo').not.toBeChecked();
    await dd.developed();
    await tabTo(page, 'radio:zoom');
    await key('ArrowRight');
    await expect.soft(dd.radio('zoom', 1), 'View 100%').toBeChecked();
    await key('Tab');
    await at('#divider');
    await key('ArrowRight');
    await expect.soft(dd.divider).toHaveAttribute('aria-valuetext', '51% original, 49% dithered');
  });

  await test.step('(4) the export popover by keyboard', async () => {
    await tabTo(page, '#exportBtn', { shift: true });
    await key('Enter');
    await expect(dd.exportDlg).toBeVisible();
    expect.soft(await page.evaluate(() => document.getElementById('exportDlg').contains(document.activeElement)), 'focus starts inside the popover').toBe(true);
    await expect(dd.expInfo).toHaveText(/\d+(\.\d+)? (KB|MB|bytes)/);
    const inside = [];
    for (let i = 0; i < 8; i++) {
      await key('Tab');
      const d = await focused(page);
      if (!(await page.evaluate(() => document.getElementById('exportDlg').contains(document.activeElement)))) { inside.push(`left to ${d}`); break; }
      inside.push(d);
    }
    expect.soft(inside, 'Tab through the popover').toEqual(['#fname', '#saveBtn', '#copyBtn', 'left to #helpBtn']);
    await expect.soft(dd.exportDlg, 'tabbing past the last control closes it (ARCHITECTURE)').toBeHidden();
    await tabTo(page, '#exportBtn', { shift: true });
    await key('Enter');
    await expect(dd.exportDlg).toBeVisible();
    await expect(dd.expInfo).toHaveText(/\d+(\.\d+)? (KB|MB|bytes)/);
    await tabTo(page, '#fname');
    await key('Control+A');
    await page.keyboard.type('test');
    const [download] = await Promise.all([page.waitForEvent('download'), key('Enter')]);
    expect.soft(download.suggestedFilename(), 'Enter in the file name saves').toBe('test.png');
    await key('Escape');
    await expect.soft(dd.exportDlg).toBeHidden();
    await at('#exportBtn', 'Escape returns focus to Export PNG');
  });

  await test.step('(5) Help is modal and Escape returns focus', async () => {
    await tabTo(page, '#helpBtn');
    await key('Enter');
    await expect(dd.helpDlg).toBeVisible();
    const where = [];
    for (let i = 0; i < 10; i++) {
      await key('Tab');
      where.push(await page.evaluate(() => (document.getElementById('helpDlg').contains(document.activeElement) ? 'inside'
        : !document.hasFocus() ? 'left the page' : `outside: ${document.activeElement?.id || document.activeElement?.tagName}`)));
    }
    expect.soft(where.filter((w) => w !== 'inside' && w !== 'left the page'), 'Tab never lands outside the dialog').toEqual([]);
    expect.soft(where.includes('inside'), 'Tab keeps reaching the dialog (no trap, no loss)').toBe(true);
    await key('Escape');
    await expect.soft(dd.helpDlg).toBeHidden();
    await at('#helpBtn', 'Escape returns focus to Help');
  });
});

/* ================================ VIS-041 ================================ */

test('VIS-041 (a–f) Focus is never lost when its control hides or disables @a11y', async ({ page, dd }) => {
  test.setTimeout(120_000);
  const ok = async (step) => expect.soft(await lib(page, 'focusState'), step).toBe('ok');
  await go(page, dd);
  await dd.sample();

  // (a) Shift+Tab out of the popover
  await tabTo(page, '#exportBtn', { shift: true });
  await page.keyboard.press('Enter');
  await expect(dd.exportDlg).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  expect.soft(await focused(page), '(a) 1st Shift+Tab').toBe('#expClose');
  await page.keyboard.press('Shift+Tab');
  expect.soft(await focused(page), '(a) 2nd Shift+Tab').toBe('#exportBtn');
  await expect.soft(dd.exportDlg, '(a) popover still open on its button').toBeVisible();
  await page.keyboard.press('Shift+Tab');
  expect.soft(await focused(page), '(a) 3rd Shift+Tab').toBe('#openBtn');
  await expect.soft(dd.exportDlg, '(a) popover closed').toBeHidden();

  // (b) fresh load; Enter on the Harbour frame hides the drop zone
  await dd.goto();
  await tabTo(page, 'sample:harbour');
  await page.keyboard.press('Enter');
  await dd.developed();
  await expect(dd.drop).toBeHidden();
  await ok('(b) after the drop zone hides');

  // (c) the focused width preset becomes disabled under a narrower photo
  await tabTo(page, 'radio:width');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(dd.radio('width', 640)).toBeChecked();
  await dd.developed();
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Control+O');
  await (await chooser).setFiles(F('narrow-300x200.png'));
  await dd.developed();
  await expect(dd.radio('width', 640)).toBeDisabled();
  await ok('(c) after the 640 preset disables');

  // (d) Control+Z with focus in the popover closes it (D9) and returns focus to Export PNG
  await tabTo(page, 'radio:method');
  await page.keyboard.press('ArrowRight');
  await expect(dd.radio('method', 'atkinson')).toBeChecked();
  await dd.developed();
  await tabTo(page, '#exportBtn', { shift: true });
  await page.keyboard.press('Enter');
  await expect(dd.exportDlg).toBeVisible();
  expect.soft(await focused(page), '(d) focus on the checked scale').toBe('radio:scale');
  await page.keyboard.press('Control+Z');
  await expect.soft(dd.exportDlg, '(d) popover closes').toBeHidden();
  expect.soft(await focused(page), '(d) focus').toBe('#exportBtn');
  await dd.developed();

  // (e) #strength hides as Threshold returns. Choosing is by click: arrows can't make Threshold → Floyd–Steinberg the last two undo steps.
  await dd.choose('method', 'threshold');
  await dd.developed();
  await dd.choose('method', 'fs');
  await dd.developed();
  await tabTo(page, '#strength');
  await page.keyboard.press('Control+Z');
  await expect(page.locator('#strengthRow')).toBeHidden();
  await ok('(e) after #strengthRow hides');
  await dd.developed();

  // (f) #optSerp disables as Bayer 4×4 returns
  await tabTo(page, 'summary');
  if ((await dd.fine.getAttribute('open')) === null) await page.keyboard.press('Enter');
  await expect(dd.fine).toHaveAttribute('open', '');
  await dd.choose('method', 'bayer4');
  await dd.developed();
  await dd.choose('method', 'fs');
  await dd.developed();
  await tabTo(page, '#optSerp');
  await page.keyboard.press('Control+Z');
  await expect(dd.optSerp).toBeDisabled();
  await ok('(f) after #optSerp disables');
});

test.describe('VIS-041 phone', () => {
  test.use(PHONE);
  test('VIS-041 (g) Focus survives the switch from the phone tabs to the desktop layout @phone @a11y', async ({ page, dd }) => {
    await go(page, dd);
    await dd.sample();
    await tabTo(page, 'dock:palette');
    await page.keyboard.press('Enter');
    expect(await focused(page)).toBe('#tab-palette');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator('#tab-palette')).toBeHidden();
    expect(await lib(page, 'focusState'), '(g) after the tabs stop rendering').toBe('ok');
  });
});

/* ================================ VIS-042 ================================ */

/** Measure the ring on the focused element (VIS-042): amber pixels that only appear with focus, the halo, the hit test. */
async function ringAt(page, dpr, withHalo, asIs) {
  await settled(page); // sheets slide in; measure where they land
  const info = await lib(page, 'ring', asIs);
  await settled(page);
  const o = info.o, pad = 10, vp = page.viewportSize();
  const r = { x: o.x - pad, y: o.y - pad, width: o.width + 2 * pad, height: o.height + 2 * pad };
  // The perimeter of the ring's box: a rounded rectangle loses (8 − 2π)·r to its corners (a circle gives π·d).
  const perim = (w, h, rad) => { const q = Math.min(rad, w / 2, h / 2); return 2 * (w + h) - (8 - 2 * Math.PI) * q; };
  if (r.x >= vp.width || r.y >= vp.height || r.x + r.width <= 0 || r.y + r.height <= 0) return { area: 0, need: Math.round(0.8 * perim(o.width, o.height, info.radius) * 3), hit: `off screen at ${Math.round(o.x)},${Math.round(o.y)}`, hitOk: false };
  const on = await shot(page, r);
  await page.evaluate(() => { window.__visbRefocus = document.activeElement; document.activeElement.blur(); });
  const off = await shot(page, r);
  await page.evaluate(() => window.__visbRefocus.focus({ preventScroll: true })); // the next Tab starts where this one left
  let ring = 0;
  for (let i = 0; i < on.img.px.length; i += 4) if (nearAt(on.img.px, i, AMBER, 12) && !nearAt(off.img.px, i, AMBER, 12)) ring++;
  let p = perim(o.width, o.height, info.radius);
  if (info.thumb) { // the ring sits on the slider thumb: find the paper-coloured thumb in the unfocused shot
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, n = 0;
    for (let y = 0; y < off.img.h; y++) for (let x = 0; x < off.img.w; x++) if (near(off.img.at(x, y), PAPER, 24)) { n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 >= 0) {
      const w = (x1 - x0 + 1) / dpr, h = (y1 - y0 + 1) / dpr, round = n / ((x1 - x0 + 1) * (y1 - y0 + 1)) < 0.9; // a disc fills π/4 of its box
      p = round ? (Math.PI * (w + h)) / 2 : 2 * (w + h);
    }
  }
  const res = { area: Math.round(ring / dpr / dpr), need: Math.round(0.8 * p * 3), hit: info.hit, hitOk: info.hitOk, on: on.png, off: off.png };
  if (withHalo) {
    res.halo = {};
    const img = on.img, cx = Math.round((o.x + o.width / 2 - on.clip.x) * dpr), cy = Math.round((o.y + o.height / 2 - on.clip.y) * dpr);
    const sides = { left: [Math.floor((o.x - on.clip.x) * dpr) - 1, cy, -1, 0], right: [Math.ceil((o.x + o.width - on.clip.x) * dpr), cy, 1, 0], top: [cx, Math.floor((o.y - on.clip.y) * dpr) - 1, 0, -1], bottom: [cx, Math.ceil((o.y + o.height - on.clip.y) * dpr), 0, 1] };
    for (const [side, [x0, y0, dx, dy]] of Object.entries(sides)) {
      let x = x0, y = y0, n = 0;
      const inside = () => x >= 0 && y >= 0 && x < img.w && y < img.h;
      while (inside() && !near(img.at(x, y), AMBER, 12) && n++ < 6 * dpr) { x += dx; y += dy; } // the inner 2 px ink layer
      while (inside() && near(img.at(x, y), AMBER, 12)) { x += dx; y += dy; } // the ring
      let ink = 0;
      while (inside() && near(img.at(x, y), INK, 12)) { ink++; x += dx; y += dy; }
      res.halo[side] = ink / dpr;
    }
  }
  return res;
}
/** Tab through the state's stops (until one repeats, or focus leaves `within`), checking each ring. */
async function ringsInState(page, dpr, state, { halo = [], within, max = 80, first = false, asIs = false } = {}) {
  const seen = new Set();
  const check = async (d) => {
    const m = await ringAt(page, dpr, halo.includes(d), asIs);
    if (m.area < m.need && m.on) { // evidence: the focused and unfocused crops
      for (const [k, png] of [['focused', m.on], ['unfocused', m.off]]) {
        const file = test.info().outputPath(`${state} ${d} ${k}.png`.replace(/[^\w.-]+/g, '_'));
        writeFileSync(file, png);
        await test.info().attach(`${state} ${d} ${k}`, { path: file, contentType: 'image/png' });
      }
    }
    expect.soft(m.area, `${state}: ${d} ring ${m.area} CSS px² (need ≥ ${m.need})`).toBeGreaterThanOrEqual(m.need);
    expect.soft(m.hitOk, `${state}: ${d} not obscured (centre hits ${m.hit})`).toBe(true);
    if (m.halo) for (const [side, v] of Object.entries(m.halo)) expect.soft(v, `${state}: ${d} dark halo ${side} (CSS px)`).toBeGreaterThanOrEqual(2);
  };
  if (first) { // the app focused it (after a tap, so no :focus-visible); come back to it by keyboard
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const d = await focused(page);
    seen.add(d);
    await check(d);
  }
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const d = await focused(page);
    if (d === 'outside') continue;
    if (seen.has(d)) break;
    if (within && !(await page.evaluate((s) => !!document.activeElement.closest(s), within))) break;
    seen.add(d);
    await check(d);
  }
  return [...seen];
}

test.describe('VIS-042 desktop at DPR 2', () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  test('VIS-042 (desktop) Focus visible on every control, over the photo too, never obscured @a11y', async ({ page, dd }) => {
    test.setTimeout(300_000);
    const blur = () => page.evaluate(() => document.activeElement?.blur());
    await go(page, dd);
    await ringsInState(page, 2, 'empty state');

    await dd.sample();
    await dd.cmp.check();
    await page.locator('#fine summary').click();
    await blur();
    await ringsInState(page, 2, 'Preview with Compare and Fine-tune', { halo: ['#divider'] });

    await sheetDev(dd);
    await blur();
    await ringsInState(page, 2, 'Contact sheet');
    await dd.choose('view', 'preview');
    await dd.developed();

    await dd.openExport();
    await page.keyboard.press('Shift+Tab');
    await ringsInState(page, 2, 'export popover', { within: '#exportDlg', first: true });
    await page.keyboard.press('Escape');

    await dd.choose('palette', 'custom');
    await expect(dd.palEditor).toBeVisible();
    await dd.developed();
    await blur();
    await ringsInState(page, 2, 'custom editor');

    await errorToast(page, dd);
    await successToast(page, dd);
    await page.keyboard.press('Escape');
    await blur();
    await ringsInState(page, 2, 'toasts');

    await dd.choose('zoom', 4);
    await expect.poll(() => dd.well.evaluate((w) => w.scrollWidth > w.clientWidth)).toBe(true);
    await blur();
    const stops = await ringsInState(page, 2, 'Preview at 400% with Compare on', { halo: ['#divider'] });
    expect.soft(stops.includes('#well') || stops.includes('#divider'), 'the well (or the element inside it) takes focus at 400% (Q4)').toBe(true);
  });
});

test.describe('VIS-042 desktop, classic scrollbars', () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  withScrollbars('VIS-042 (desktop, classic scrollbars) The well\'s ring at 400% leaves its scrollbars in view @a11y', async ({ page, dd }) => {
    await go(page, dd);
    await dd.sample();
    await dd.choose('zoom', 4);
    const w = await dd.well.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height, v: el.offsetWidth - el.clientWidth, h: el.offsetHeight - el.clientHeight }; });
    expect(w.v > 0 && w.h > 0, `the print overflows with classic scrollbars (gutters ${w.v} × ${w.h} px; env: Chrome started without --hide-scrollbars)`).toBe(true);
    // Q4: Tab from the zoom group to the well and pan with the arrows (UI-044 B)
    await dd.radio('zoom', 4).focus();
    await tabTo(page, '#well');
    await press(page, 'ArrowDown', 5);
    await press(page, 'ArrowRight', 20);
    const still = () => dd.well.evaluate((el) => new Promise((r) => { const a = `${el.scrollLeft},${el.scrollTop}`; requestAnimationFrame(() => requestAnimationFrame(() => r(a === `${el.scrollLeft},${el.scrollTop}` && el.scrollLeft > 0 && el.scrollTop > 0))); }));
    await expect.poll(still, { message: 'the arrows pan the well, then it comes to rest' }).toBe(true);
    expect(await dd.well.evaluate((el) => el.matches(':focus-visible')), '#well :focus-visible').toBe(true);
    await settled(page);
    const strips = async () => [await shot(page, { x: w.x + w.width - w.v, y: w.y, width: w.v, height: w.height }), await shot(page, { x: w.x, y: w.y + w.height - w.h, width: w.width, height: w.h })];
    const on = await strips();
    const m = await ringAt(page, 1, false); // the ring still shows round the rest of the well (VIS-042 rule)
    expect.soft(m.area, `#well ring ${m.area} CSS px² (need ≥ ${m.need})`).toBeGreaterThanOrEqual(m.need);
    expect.soft(m.hitOk, `#well not obscured (centre hits ${m.hit})`).toBe(true);
    await page.evaluate(() => document.activeElement.blur());
    const off = await strips();
    for (const [i, side] of ['right', 'bottom'].entries()) {
      const a = on[i].img.px, b = off[i].img.px;
      let n = 0;
      for (let p = 0; p < a.length; p += 4) if (!nearAt(a, p, b.slice(p, p + 3), 2)) n++; // raster noise ≤ 2 levels (VIS-045)
      expect.soft(n, `${side} scrollbar strip: pixels of ${a.length / 4} that change while #well has focus`).toBe(0);
    }
  });
});

test.describe('VIS-042 phone at DPR 2', () => {
  test.use({ ...PHONE, deviceScaleFactor: 2 });
  test('VIS-042 (phone) Focus visible on sheets, the export sheet, the dock and over the print @phone @a11y', async ({ page, dd }) => {
    test.setTimeout(300_000);
    await go(page, dd);
    await dd.sample();
    for (const tab of ['width', 'method', 'palette', 'exposure']) {
      await dd.openSheet(tab);
      await ringsInState(page, 2, `${tab} sheet`, { first: true });
      await dd.sheetDone.tap();
      await expect(dd.app).not.toHaveClass(/sheet-open/);
    }
    await dd.openExport();
    await ringsInState(page, 2, 'export sheet', { first: true });
    await page.keyboard.press('Escape');
    await expect(dd.exportDlg).toBeHidden();
    // the print under the stage buttons: width 1024 at 100%
    await dd.openSheet('width');
    await dd.widthNum.fill('1024');
    await dd.widthNum.press('Tab');
    await dd.sheetDone.tap();
    await dd.developed();
    await dd.fitPh.tap();
    await expect(dd.fitPh).toContainText('100%');
    await page.evaluate(() => document.activeElement?.blur());
    await ringsInState(page, 2, 'Preview over the print', { halo: ['#cmpPh', '#fitPh'] });
  });
});

/* ================================ VIS-043 ================================ */

async function targetsCheck(page, state, min, coarse) {
  const list = await lib(page, 'targets');
  const small = (t) => !atLeast(t.width, min) || !atLeast(t.height, min);
  if (min === 44) {
    for (const t of list) expect.soft(small(t) ? `${t.d} ${t.width.toFixed(1)}×${t.height.toFixed(1)}` : 'ok', `${state}: target ≥ 44×44 (coarse ${coarse})`).toBe('ok');
    return;
  }
  // WCAG 2.5.8: ≥ 24×24, or a 24 px circle on its centre that meets no other target and no other small target's circle
  const c = (t) => [t.x + t.width / 2, t.y + t.height / 2];
  const hitsRect = ([x, y], t) => { const dx = Math.max(t.x - x, 0, x - (t.x + t.width)), dy = Math.max(t.y - y, 0, y - (t.y + t.height)); return dx * dx + dy * dy < 144; };
  for (const t of list.filter(small)) {
    const clash = list.filter((u) => u !== t && (hitsRect(c(t), u) || (small(u) && Math.hypot(c(t)[0] - c(u)[0], c(t)[1] - c(u)[1]) < 24)));
    expect.soft(clash.length ? `${t.d} ${t.width.toFixed(1)}×${t.height.toFixed(1)} meets ${clash.map((u) => u.d).join(', ')}` : 'ok', `${state}: 24 px target or spacing`).toBe('ok');
  }
}
const DESKTOP_028_STATES = {
  'board D2 with the HEIC error': async (page, dd) => { await dd.openFile(HEIC()); await expect(dd.dropErr).toBeVisible(); },
  'Preview with Compare on': async (page, dd) => { await dd.sample(); await dd.cmp.check(); },
  'Contact sheet Detail': async (page, dd) => { await dd.sample(); await sheetDev(dd); },
  'export popover open': async (page, dd) => { await dd.sample(); await dd.openExport(); },
  'error toast': async (page, dd) => { await dd.sample(); await errorToast(page, dd); },
  'Help open': async (page, dd) => { await dd.sample(); await openHelp(page, dd); },
};
const VIS030_STATES = Object.fromEntries(Object.entries(PHONE_STATES).filter(([k]) => !['Compare on', 'opening (held decode)'].includes(k)));
const VIS051_STATES = {
  empty: async () => {},
  Preview: async (page, dd) => { await dd.sample(); },
  'export popover or sheet': async (page, dd) => { await dd.sample(); await dd.openExport(); },
  'Help open': async (page, dd) => { await dd.sample(); await openHelp(page, dd); },
};
async function runStates(page, dd, states, fn) {
  for (const [label, setup] of Object.entries(states)) {
    await test.step(label, async () => {
      await dd.goto();
      await setup(page, dd);
      await settled(page); // sheets slide in: measure where they land
      await fn(label);
    });
  }
}
const coarseIs = async (page, want) => {
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  expect(coarse, `matchMedia('(pointer: coarse)') under this emulation; anything else is an environment problem (Q5)`).toBe(want);
  return coarse;
};

for (const [size, device] of [['Phone', PHONE], ['Small phone', SMALL_PHONE]]) {
  test.describe(`VIS-043 (1) ${size}`, () => {
    test.use(device);
    test(`VIS-043 (1: ${size}) Target size 44 px under a coarse pointer, every VIS-030 state @phone @a11y`, async ({ page, dd }) => {
      test.setTimeout(240_000);
      await page.addInitScript(PAGE_LIB);
      await dd.goto();
      const coarse = await coarseIs(page, true);
      await runStates(page, dd, VIS030_STATES, (s) => targetsCheck(page, s, 44, coarse));
    });
  });
}
test.describe('VIS-043 (2) landscape phone 812×375, desktop layout', () => {
  test.use({ viewport: { width: 812, height: 375 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  test('VIS-043 (2: 812×375 touch) Target size 44 px under a coarse pointer, desktop layout (Q5) @a11y', async ({ page, dd }) => {
    test.setTimeout(240_000);
    await page.addInitScript(PAGE_LIB);
    await dd.goto();
    const coarse = await coarseIs(page, true);
    await runStates(page, dd, VIS051_STATES, (s) => targetsCheck(page, s, 44, coarse));
  });
});
test.describe('VIS-043 (3) touch laptop 1280×800', () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, hasTouch: true });
  test('VIS-043 (3: 1280×800 touch) Target size 44 px under a coarse pointer at desktop width (Q5) @a11y', async ({ page, dd }) => {
    test.setTimeout(240_000);
    await page.addInitScript(PAGE_LIB);
    await dd.goto();
    const coarse = await coarseIs(page, true);
    await runStates(page, dd, DESKTOP_028_STATES, (s) => targetsCheck(page, s, 44, coarse));
  });
});
test('VIS-043 (4: 1280×800 fine pointer) Target size 24 px or spacing (WCAG 2.5.8) @a11y', async ({ page, dd }) => {
  test.setTimeout(240_000);
  await page.addInitScript(PAGE_LIB);
  await dd.goto();
  const coarse = await coarseIs(page, false);
  await runStates(page, dd, DESKTOP_028_STATES, (s) => targetsCheck(page, s, 24, coarse));
});

/* ================================ VIS-044 ================================ */

const REFLOW_STATES = {
  empty: async () => {},
  Preview: async (page, dd) => { await dd.sample(); },
  'Width sheet': async (page, dd) => { await dd.sample(); await dd.openSheet('width'); },
  'Method sheet': async (page, dd) => { await dd.sample(); await dd.openSheet('method'); },
  'Palette sheet': async (page, dd) => { await dd.sample(); await dd.openSheet('palette'); },
  'Exposure sheet': async (page, dd) => { await dd.sample(); await dd.openSheet('exposure'); },
  'export sheet': async (page, dd) => { await dd.sample(); await dd.openExport(); },
  Help: async (page, dd) => { await dd.sample(); await openHelp(page, dd); },
};
for (const [label, vp, dpr] of [['1: 320×256 DPR 3 (400%)', { width: 320, height: 256 }, 3], ['2: 640×400 DPR 2 (200%)', { width: 640, height: 400 }, 2]]) {
  test.describe(`VIS-044 (${label})`, () => {
    test.use({ viewport: vp, deviceScaleFactor: dpr });
    test(`VIS-044 (${label}) Reflow: no sideways scroll, every control by vertical scrolling, no clipped label @a11y`, async ({ page, dd }) => {
      test.setTimeout(240_000);
      await page.addInitScript(PAGE_LIB);
      await runStates(page, dd, REFLOW_STATES, async (s) => {
        expect.soft(await lib(page, 'pageScroll'), `${s}: no horizontal page scroll`).toEqual([]);
        expect.soft(await lib(page, 'panners'), `${s}: only the print pans in 2-D`).toEqual([]);
        expect.soft(await lib(page, 'reach'), `${s}: every control reachable by vertical scrolling alone`).toEqual([]);
        expect.soft(await lib(page, 'clipped'), `${s}: no clipped label`).toEqual([]);
      });
    });
  });
}
const SPACING = '*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important} p{margin-bottom:2em!important}';
const spacingCheck = async (page, s) => {
  await page.addStyleTag({ content: SPACING });
  expect.soft(await lib(page, 'clipped'), `${s}: no clipped or overflowing text with WCAG 1.4.12 spacing`).toEqual([]);
};
const SPACING_DESKTOP = {
  Preview: async (page, dd) => { await dd.sample(); },
  'Contact sheet': async (page, dd) => { await dd.sample(); await sheetDev(dd); },
  popover: async (page, dd) => { await dd.sample(); await dd.openExport(); },
  Help: async (page, dd) => { await dd.sample(); await openHelp(page, dd); },
  toasts: async (page, dd) => { await dd.sample(); await errorToast(page, dd); await successToast(page, dd); },
  'Fine-tune open': async (page, dd) => { await dd.sample(); await page.locator('#fine summary').click(); },
};
test('VIS-044 (3: 1280×800) Text spacing: no clipped or overlapping text @a11y', async ({ page, dd }) => {
  test.setTimeout(240_000);
  await page.addInitScript(PAGE_LIB);
  await runStates(page, dd, SPACING_DESKTOP, (s) => spacingCheck(page, s));
});
test.describe('VIS-044 (3) phone', () => {
  test.use(PHONE);
  test('VIS-044 (3: Phone) Text spacing: no clipped or overlapping text @phone @a11y', async ({ page, dd }) => {
    test.setTimeout(240_000);
    await page.addInitScript(PAGE_LIB);
    // Save takes the documented download fallback (no Web Share sheet in headless Chrome), so the success toast shows.
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'canShare', { value: undefined, configurable: true }));
    await runStates(page, dd, {
      Preview: SPACING_DESKTOP.Preview,
      'export sheet': SPACING_DESKTOP.popover,
      Help: async (pg, d) => { await d.sample(); await d.helpBtn.tap(); await expect(d.helpDlg).toBeVisible(); },
      toasts: SPACING_DESKTOP.toasts,
      'Fine-tune open': PHONE_STATES['Exposure sheet with Fine-tune open'],
    }, (s) => spacingCheck(page, s));
  });
});

/* ================================ VIS-045 ================================ */

test.describe('VIS-045 phone, reduced motion', () => {
  test.use({ ...PHONE, reducedMotion: 'reduce' });
  test('VIS-045 (1, 2 phone) Reduced motion: the sheet lands at once; no animation on the export sheet or a toast @phone @a11y', async ({ page, dd }) => {
    await go(page, dd);
    await dd.sample();
    await page.evaluate(() => {
      window.__rm = [];
      const panel = document.getElementById('panel');
      const read = (when) => window.__rm.push({ when, transform: getComputedStyle(panel).transform, transitions: panel.getAnimations().length });
      document.getElementById('dock').addEventListener('click', () => { read('0 ms'); setTimeout(() => read('16 ms'), 16); }, { once: true });
    });
    await page.locator('#dock button[data-tab=method]').tap();
    await expect.poll(() => page.evaluate(() => window.__rm.length)).toBe(2);
    for (const r of await page.evaluate(() => window.__rm)) expect.soft([r.transform, r.transitions], `#panel at ${r.when}`).toEqual(['none', 0]);
    await dd.sheetDone.tap();
    await dd.openExport();
    expect.soft(await dd.exportDlg.evaluate((d) => d.getAnimations().length), 'phone export sheet animations').toBe(0);
    await page.keyboard.press('Escape');
    await errorToast(page, dd);
    expect.soft(await page.locator('.toast').first().evaluate((t) => t.getAnimations().length), 'toast animations').toBe(0);
  });
});
test.describe('VIS-045 desktop, reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('VIS-045 (2 desktop) Reduced motion: no animation on the popover or a toast @a11y', async ({ page, dd }) => {
    await go(page, dd);
    await dd.sample();
    await dd.openExport();
    expect.soft(await dd.exportDlg.evaluate((d) => d.getAnimations().length), 'desktop popover animations').toBe(0);
    await page.keyboard.press('Escape');
    await errorToast(page, dd);
    expect.soft(await page.locator('.toast').first().evaluate((t) => t.getAnimations().length), 'toast animations').toBe(0);
  });
  test('VIS-045 (3) Reduced motion: static bar and lamp while a 48 MP photo opens @a11y @big', async ({ page, dd }) => {
    test.setTimeout(180_000);
    await go(page, dd);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    // env: decoding 48 MP keeps the main thread busy for the whole opening, so no screenshot can be taken inside it;
    // the decode of the same file is held until both shots are taken (the opening state itself is unchanged).
    await holdDecode(page);
    await dd.openFile(F('big-8064x6048.jpg'));
    await expect(dd.progress).toBeVisible();
    await expect(dd.progress).toHaveClass(/ind/);
    const shots = async () => [await page.locator('#progress').screenshot(), await page.locator('.lamp').screenshot()];
    const [p1, l1] = await shots();
    await pause(300);
    const [p2, l2] = await shots();
    expect(await dd.progress.evaluate((p) => !p.hidden && p.classList.contains('ind')), 'still opening when the second shot was taken').toBe(true);
    // Plan v1.1 VIS-045 (3): identical up to raster noise on antialiased edges, no pixel more than 2 levels off in any
    // channel (a pulse or a moving bar changes many pixels by far more).
    const worst = (a, b) => {
      const x = decodePng(a), y = decodePng(b);
      if (x.w !== y.w || x.h !== y.h) return Infinity;
      let m = 0;
      for (let i = 0; i < x.px.length; i++) m = Math.max(m, Math.abs(x.px[i] - y.px[i]));
      return m;
    };
    expect.soft(worst(p1, p2), '#progress 300 ms apart: largest channel difference (static bar)').toBeLessThanOrEqual(2);
    expect.soft(worst(l1, l2), '.lamp 300 ms apart: largest channel difference (no pulse)').toBeLessThanOrEqual(2);
    await releaseDecode(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await dd.developed(120_000);
  });
});

/* ================================ VIS-046 ================================ */

const STYLE = ([sel, pseudo]) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const cs = getComputedStyle(el, pseudo);
  return { ow: cs.outlineWidth, os: cs.outlineStyle, oc: cs.outlineColor, bw: cs.borderTopWidth, bs: cs.borderTopStyle, bg: cs.backgroundColor, tf: cs.transform };
};
const systemColour = (page, kw) => page.evaluate((k) => { const d = document.createElement('div'); d.style.color = k; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, kw);
const rgbOf = (s) => (s.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);
const hasHighlightOutline = (st, hl) => !!st && st.os === 'solid' && st.ow === '3px' && st.oc === hl;
const noOutline = (st) => !!st && (st.os === 'none' || st.ow === '0px');

test.describe('VIS-046 forced colours, desktop', () => {
  test.use({ forcedColors: 'active', colorScheme: 'dark', deviceScaleFactor: 2 });
  test('VIS-046 (desktop) Forced colours: selection, switches, sliders, focus, progress, the print @a11y', async ({ page, dd }) => {
    test.setTimeout(120_000);
    const st = (sel, pseudo = null) => page.evaluate(STYLE, [sel, pseudo]);
    await go(page, dd);
    await dd.sample();
    const hl = await systemColour(page, 'Highlight');

    // the print keeps its colours
    const e = await rectOf(dd.cvOut);
    const print = await shot(page, { x: e.x + e.width * 0.55, y: e.y + e.height * 0.2, width: e.width * 0.4, height: e.height * 0.7 });
    const colours = new Set();
    for (let i = 0; i < print.img.px.length; i += 4) colours.add(`${print.img.px[i]},${print.img.px[i + 1]},${print.img.px[i + 2]}`);
    expect.soft([...colours].sort(), 'print pixels only #0e0d0c and #f4f1ea').toEqual(['14,13,12', '244,241,234']);

    const cmpOff = await st('#cmp', '::after');
    await dd.cmp.check();
    await settled(page); // the knob slides for 150 ms
    const cmpOn = await st('#cmp', '::after');
    await page.locator('#fine summary').click();
    expect.soft(hasHighlightOutline(await st('.t:has(input[name=method]:checked)'), hl), 'selected tile: 3px solid Highlight outline').toBe(true);
    expect.soft(noOutline(await st('.t:has(input[name=method][value=atkinson])')), 'unselected tile: no outline').toBe(true);
    expect.soft(hasHighlightOutline(await st('#widthSeg > label:has(input:checked)'), hl), 'checked segment label').toBe(true);
    expect.soft(noOutline(await st('#widthSeg > label:has(input[value="128"])')), 'unchecked segment label').toBe(true);
    for (const id of ['#cmp', '#optLinear', '#optSerp']) expect.soft(await st(id).then((s) => [s.bw, s.bs]), `${id} border`).toEqual(['2px', 'solid']);
    expect.soft(cmpOn.bg, 'knob colour on differs from off').not.toBe(cmpOff.bg);
    const tx = (t) => (t === 'none' ? 0 : Number(/matrix\(([^)]+)\)/.exec(t)?.[1].split(',')[4] ?? NaN));
    expect.soft(Math.abs(tx(cmpOn.tf) - tx(cmpOff.tf)), 'knob moves 20 px').toBeCloseTo(20, 1);

    // sliders: filled part and track in two colours, a ringed thumb (Contrast at 0: the thumb is in the middle)
    const s = await rectOf(dd.contrast);
    const sl = await shot(page, s);
    const row = Math.round(sl.img.h / 2);
    const fill = sl.img.at(Math.round(sl.img.w * 0.2), row), track = sl.img.at(Math.round(sl.img.w * 0.8), row), mid = Math.round(sl.img.w / 2);
    expect.soft(near(fill, track, 40), `slider fill ${fill} and track ${track} differ`).toBe(false);
    const above = row - 12; // 6 CSS px above the track, still inside the 20 px thumb
    const ringSide = (dir) => { for (let x = mid; x >= 0 && x < sl.img.w; x += dir) if (near(sl.img.at(x, above), rgbOf(hl), 40)) return Math.abs(x - mid) / 2; return null; };
    const centre = sl.img.at(mid, above);
    expect.soft(near(centre, rgbOf(hl), 40), 'thumb centre is not the ring colour').toBe(false);
    expect.soft([ringSide(-1) !== null && ringSide(-1) <= 12, ringSide(1) !== null && ringSide(1) <= 12], 'a Highlight ring on both sides of the thumb').toEqual([true, true]);

    // focus ring
    await page.locator('#changeBtn').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    const fr = await st('#changeBtn');
    expect.soft([fr.ow, fr.os], 'focus ring outline 3px solid').toEqual(['3px', 'solid']);
    expect.soft(fr.oc === 'rgba(0, 0, 0, 0)' || fr.oc === 'transparent', 'focus ring has a colour').toBe(false);

    // the contact sheet's chosen cell
    await sheetDev(dd);
    expect.soft(hasHighlightOutline(await st('.cell[aria-checked=true]'), hl), 'chosen cell').toBe(true);
    expect.soft(noOutline(await st('.cell[aria-checked=false]')), 'other cell').toBe(true);
    await dd.choose('view', 'preview');
    await dd.developed();

    // #progress fill (the opening bar, held)
    await holdDecode(page);
    await dd.openFile(F('narrow-300x200.png'));
    await expect(dd.progress).toBeVisible();
    expect.soft((await st('#progress b')).bg, '#progress fill in Highlight').toBe(hl);
    const bar = await shot(page, await rectOf(dd.progress));
    let fillPx = 0;
    for (let i = 0; i < bar.img.px.length; i += 4) if (nearAt(bar.img.px, i, rgbOf(hl), 40)) fillPx++;
    expect.soft(fillPx, '#progress fill pixels visible').toBeGreaterThan(0);
    await releaseDecode(page);
    await dd.developed();
  });
});
test.describe('VIS-046 forced colours, phone', () => {
  test.use({ ...PHONE, deviceScaleFactor: 2, forcedColors: 'active', colorScheme: 'dark' });
  test('VIS-046 (phone) Forced colours: pressed Compare, the selected tab @phone @a11y', async ({ page, dd }) => {
    const st = (sel) => page.evaluate(STYLE, [sel, null]);
    await go(page, dd);
    await dd.sample();
    const hl = await systemColour(page, 'Highlight');
    const before = await st('#cmpPh');
    await dd.cmpPh.tap();
    await expect(dd.cmpPh).toHaveAttribute('aria-pressed', 'true');
    expect.soft(hasHighlightOutline(await st('#cmpPh'), hl), 'pressed #cmpPh').toBe(true);
    expect.soft(noOutline(before), 'unpressed #cmpPh').toBe(true);
    await dd.openSheet('palette');
    await page.evaluate(() => document.activeElement?.blur());
    expect.soft(hasHighlightOutline(await st('[role=tab][aria-selected=true]'), hl), 'selected tab').toBe(true);
    expect.soft(noOutline(await st('[role=tab][aria-selected=false]')), 'other tab').toBe(true);
    expect.soft(hasHighlightOutline(await st('#sec-palette .t:has(input:checked)'), hl), 'selected palette tile').toBe(true);
  });
});

/* ================================ VIS-047 ================================ */

test('VIS-047 (desktop) Colour is never the only signal (achromatopsia, protanopia) @a11y', async ({ page, dd }) => {
  test.setTimeout(180_000);
  await installWorkerSpy(page);
  await go(page, dd);
  await dd.sample();
  const cdp = await page.context().newCDPSession(page);
  const differs = (a, b, what) => expect.soft(a.equals(b), `${what}: the two screenshots differ`).toBe(false);
  for (const type of ['achromatopsia', 'protanopia']) {
    await cdp.send('Emulation.setEmulatedVisionDeficiency', { type });
    await test.step(type, async () => {
      // tile: the check badge only when selected (≥ 100 badge pixels in its 20×20 corner)
      const tile = page.locator('.t:has(input[name=method][value=fs])');
      const badge = async () => {
        const t = await rectOf(tile);
        const s = await shot(page, { x: t.x + t.width - 12, y: t.y - 8, width: 20, height: 8 + t.height / 2 });
        const d = s.img.w / s.clip.width; // device px per CSS px
        const bg = s.img.at(Math.round(16 * d), s.img.h - 2); // the 8 px column gap beside the tile: panel background
        let n = 0;
        for (let y = 0; y < Math.round(20 * d); y++) for (let x = 0; x < Math.round(20 * d); x++) {
          const c = s.img.at(x, y);
          if (Math.max(Math.abs(c[0] - bg[0]), Math.abs(c[1] - bg[1]), Math.abs(c[2] - bg[2])) > 40) n++;
        }
        return { n: n / d / d, png: s.png, after: await tile.evaluate((el) => getComputedStyle(el, '::after').content) };
      };
      const sel = await badge();
      await dd.choose('method', 'atkinson');
      await dd.developed();
      const unsel = await badge();
      await dd.choose('method', 'fs');
      await dd.developed();
      expect.soft(sel.n, `${type}: badge pixels on the selected tile`).toBeGreaterThanOrEqual(100);
      expect.soft(unsel.n, `${type}: no badge on the unselected tile`).toBeLessThan(100);
      expect.soft([sel.after !== 'none', unsel.after !== 'none'], `${type}: badge drawn only when selected`).toEqual([true, false]);
      differs(sel.png, unsel.png, `${type} tile`);

      // segment: the 3 px underline band and weight 600 vs 500
      const seg = async (v) => {
        const l = page.locator(`#widthSeg > label:has(input[value="${v}"])`);
        const r = await rectOf(l);
        const s = await shot(page, r);
        const d = s.img.h / r.height;
        const rowLum = (yy) => { let t = 0; for (let x = 2; x < s.img.w - 2; x++) t += lum(s.img.at(x, yy)); return t / (s.img.w - 4); };
        const band = rowLum(s.img.h - Math.ceil(1.5 * d)), above = rowLum(s.img.h - Math.ceil(5 * d));
        const w = await l.evaluate((el) => getComputedStyle(el).fontWeight);
        return { delta: Math.abs(band - above), w, png: s.png };
      };
      const on = await seg(320), off = await seg(256);
      expect.soft(on.delta, `${type}: checked segment has an underline band`).toBeGreaterThan(20);
      expect.soft(off.delta, `${type}: unchecked segment has none`).toBeLessThan(10);
      expect.soft([on.w, off.w], `${type}: weight 600 vs 500`).toEqual(['600', '500']);
      differs(on.png, off.png, `${type} segment`);

      // switch: the knob moves 20 CSS px
      const sw = async () => ({ tf: await dd.cmp.evaluate((el) => getComputedStyle(el, '::after').transform), png: (await shot(page, await rectOf(dd.cmp))).png });
      const swOff = await sw();
      await dd.cmp.check();
      await settled(page); // the knob slides for 150 ms
      const swOn = await sw();
      await dd.cmp.uncheck();
      await settled(page);
      const tx = (t) => (t === 'none' ? 0 : Number(/matrix\(([^)]+)\)/.exec(t)?.[1].split(',')[4] ?? NaN));
      expect.soft(Math.abs(tx(swOn.tf) - tx(swOff.tf)), `${type}: knob moves 20 px`).toBeCloseTo(20, 1);
      differs(swOn.png, swOff.png, `${type} switch`);

      // contact sheet: only the chosen cell has "· chosen" and the grease ring
      await sheetDev(dd);
      const cell = (m) => page.locator(`#csheet .cell[data-method="${m}"]`);
      const cue = (m) => cell(m).evaluate((c) => [c.querySelector('em').checkVisibility(), getComputedStyle(c.querySelector('.grease')).display !== 'none', c.innerText.includes('· chosen')]);
      expect.soft(await cue('fs'), `${type}: chosen cell`).toEqual([true, true, true]);
      expect.soft(await cue('atkinson'), `${type}: other cell`).toEqual([false, false, false]);
      differs((await shot(page, await rectOf(cell('fs')))).png, (await shot(page, await rectOf(cell('atkinson')))).png, `${type} cells`);
      await dd.choose('view', 'preview');
      await dd.developed();

      // toasts: icon shape and text
      await errorToast(page, dd);
      await successToast(page, dd);
      await page.keyboard.press('Escape');
      const toast = (k) => page.locator(`.toast.${k}`).first();
      const icon = (k) => toast(k).evaluate((t) => t.querySelector(':scope > svg use').getAttribute('href'));
      expect.soft([await icon('err'), await icon('ok')], `${type}: triangle vs check`).toEqual(['#i-alert', '#i-check']);
      expect.soft(await toast('err').innerText()).toMatch(/^Couldn't/);
      expect.soft(await toast('ok').innerText()).toMatch(/^Saved/);
      differs((await shot(page, await rectOf(toast('err')))).png, (await shot(page, await rectOf(toast('ok')))).png, `${type} toasts`);
      // the success toast may leave by itself after 5 s (D4): dismiss whatever is left, one at a time
      for (let i = 0; i < 4 && (await page.locator('.toast').count()); i++) await page.locator('.toast .x').first().click({ timeout: 2000 }).catch(() => {});
      await expect(page.locator('.toast')).toHaveCount(0);

      // busy vs idle Export
      const idle = (await shot(page, await rectOf(dd.exportBtn))).png;
      await expect.soft(dd.exportBtn).toHaveText('Export PNG');
      await holdReplies(page, ['render']);
      await dd.choose('width', 480);
      await expect(dd.progress).toBeVisible();
      await expect.soft(dd.exportBtn, `${type}: busy Export text`).toHaveText(/^Developing… \d+%$/);
      differs((await shot(page, await rectOf(dd.exportBtn))).png, idle, `${type} Export`);
      await releaseReplies(page);
      await dd.developed();
      await dd.choose('width', 320);
      await dd.developed();
    });
  }
  // disabled vs enabled width presets (narrow photo)
  await dd.openFile(F('narrow-300x200.png'));
  await dd.developed();
  for (const type of ['achromatopsia', 'protanopia']) {
    await cdp.send('Emulation.setEmulatedVisionDeficiency', { type });
    for (const v of [320, 480, 640]) await expect.soft(dd.radio('width', v), `${type}: ${v} disabled`).toBeDisabled();
    for (const v of [128, 256]) await expect.soft(dd.radio('width', v), `${type}: ${v} enabled`).toBeEnabled();
    await expect.soft(dd.widthReason, `${type}: the reason (D13)`).toHaveText('Photo is 300 px wide.');
    await expect.soft(dd.widthReason).toBeVisible();
    const lbl = (v) => page.locator(`#widthSeg > label:has(input[value="${v}"])`);
    differs((await shot(page, await rectOf(lbl(640)))).png, (await shot(page, await rectOf(lbl(256)))).png, `${type} presets`);
  }
  await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'none' });
});
test.describe('VIS-047 phone', () => {
  test.use(PHONE);
  test('VIS-047 (phone) Colour is never the only signal: #cmpPh pressed vs not @phone @a11y', async ({ page, dd }) => {
    await go(page, dd);
    await dd.sample();
    const cdp = await page.context().newCDPSession(page);
    for (const type of ['achromatopsia', 'protanopia']) {
      await cdp.send('Emulation.setEmulatedVisionDeficiency', { type });
      const look = async () => {
        const r = await rectOf(dd.cmpPh);
        const s = await shot(page, r);
        const d = s.img.h / r.height;
        const rowLum = (yy) => { let t = 0; for (let x = Math.round(12 * d); x < s.img.w - Math.round(12 * d); x++) t += lum(s.img.at(x, yy)); return t / (s.img.w - Math.round(24 * d)); };
        return { band: Math.abs(rowLum(s.img.h - Math.ceil(3.5 * d)) - rowLum(s.img.h - Math.ceil(7 * d))), w: await dd.cmpPh.evaluate((el) => getComputedStyle(el).fontWeight), png: s.png };
      };
      const off = await look();
      await dd.cmpPh.tap();
      await expect(dd.cmpPh).toHaveAttribute('aria-pressed', 'true');
      const on = await look();
      await dd.cmpPh.tap();
      await expect(dd.cmpPh).toHaveAttribute('aria-pressed', 'false');
      expect.soft(on.png.equals(off.png), `${type}: screenshots differ`).toBe(false);
      expect.soft([on.w, off.w], `${type}: weight 600 vs 500`).toEqual(['600', '500']);
      expect.soft(on.band, `${type}: the pressed button has an underline band`).toBeGreaterThan(20);
      expect.soft(off.band, `${type}: the unpressed one has none`).toBeLessThan(10);
    }
    await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'none' });
  });
});

/* ================================ VIS-048 ================================ */

test('VIS-048 (desktop) Inert areas: no AX node for the waiting sections @a11y', async ({ page, dd }) => {
  await go(page, dd);
  const t = await axTree(page);
  const leaks = [];
  for (const sec of ['#sec-width', '#sec-method', '#sec-palette', '#sec-exposure']) {
    const sels = await page.locator(`${sec} :is(input, button, label, summary, textarea, select, [tabindex], [role])`).evaluateAll((els) => els.map((el, i) => { el.setAttribute('data-visb-c', String(i)); return i; }));
    for (const i of sels) {
      const n = await t.one(`${sec} [data-visb-c="${i}"]`);
      if (exposed(n)) leaks.push(`${sec}: ${n.role} "${n.name}"`);
    }
    await page.evaluate((s) => document.querySelectorAll(`${s} [data-visb-c]`).forEach((e) => e.removeAttribute('data-visb-c')), sec);
  }
  const photoSec = await t.one('#sec-photo');
  const hint = t.nodes.find((n) => !n.ignored && n.name === 'Open a photo to start. Everything below waits for it.');
  await t.close();
  expect.soft(leaks, 'controls of inert sections in the accessibility tree').toEqual([]);
  expect.soft(exposed(photoSec), '#sec-photo present').toBe(true);
  expect.soft(!!hint, 'the instruction is in the tree').toBe(true);
});
test.describe('VIS-048 phone', () => {
  test.use(PHONE);
  test('VIS-048 (phone) Inert areas: the dock while empty and while a sheet is open @phone @a11y', async ({ page, dd }) => {
    await go(page, dd);
    await expect.soft(dd.dock, 'empty: dock inert').toHaveAttribute('inert', '');
    await page.locator('#dock [data-tab=width]').tap({ force: true });
    await expect.soft(dd.app, 'the forced tap opens no sheet').not.toHaveClass(/sheet-open/);
    expect.soft(await dd.panel.evaluate((p) => p.checkVisibility({ visibilityProperty: true })), 'no sheet visible').toBe(false);
    await dd.sample();
    await dd.openSheet('method');
    await expect.soft(dd.dock, 'sheet open: dock inert').toHaveAttribute('inert', '');
    await dd.sheetDone.tap();
    await expect.soft(dd.dock, 'after Done: not inert').not.toHaveAttribute('inert', '');
  });
});

/* ================================ VIS-049 ================================ */

test('VIS-049 (desktop) Single clicks move the divider and a slider @a11y', async ({ page, dd }) => {
  await go(page, dd);
  await dd.sample();
  await dd.cmp.check();
  const e = await rectOf(dd.easel);
  await page.mouse.click(e.x + e.width * 0.25, e.y + e.height / 2);
  expect.soft(Math.abs(Number(await dd.divider.inputValue()) - 25), `divider at ${await dd.divider.inputValue()} after one click at 25%`).toBeLessThanOrEqual(1);
  // The slider: one click on its track at 75% of its width.
  const s = await rectOf(dd.strength);
  const thumb = async () => { // the paper-coloured thumb in a screenshot, in CSS px
    await page.evaluate(() => document.activeElement?.blur());
    const sh = await shot(page, s), d = sh.img.w / sh.clip.width;
    let x0 = Infinity, x1 = -1;
    for (let y = 0; y < sh.img.h; y++) for (let x = 0; x < sh.img.w; x++) if (near(sh.img.at(x, y), PAPER, 24)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
    return { w: (x1 - x0 + 1) / d, cx: sh.clip.x + (x0 + x1 + 1) / 2 / d };
  };
  const t = (await thumb()).w;
  const x = s.x + s.width * 0.75;
  await page.mouse.click(x, s.y + s.height / 2);
  const after = await thumb();
  const v = Number(await dd.strength.inputValue()); // Strength runs 0–100
  // Plan correction (VIS-049): a native range puts the thumb's centre under the pointer, so a click at 75% of the
  // track gives (x − t/2)/(w − t) of the range, not 75% (derived; t is the thumb width measured in the screenshot).
  const want = ((x - s.x - t / 2) / (s.width - t)) * 100;
  test.info().annotations.push({ type: 'slider', description: `track ${s.width} px, thumb ${t} px, click at ${(x - s.x).toFixed(1)} px, thumb centre at ${(after.cx - s.x).toFixed(1)} px, Strength ${v}, derived ${want.toFixed(1)}` });
  expect.soft(Math.abs(after.cx - x), `the thumb centre (${after.cx.toFixed(1)}) lands on the click (${x.toFixed(1)})`).toBeLessThanOrEqual(1);
  expect.soft(Math.abs(v - want), `Strength ${v} after one click at 75% of its ${s.width} px track (derived ${want.toFixed(1)} with a ${t} px thumb)`).toBeLessThanOrEqual(2);
});

async function phoneGestures(page, dd, dpr) {
  const t = await touch(page);
  const tap = async (x, y) => { await t.down(x, y); await pause(100); await t.up(); };
  const doubleTap = async (x, y) => { await tap(x, y); await pause(120); await tap(x, y); };
  const centre = async (loc) => { const r = await rectOf(loc); return [r.x + r.width / 2, r.y + r.height / 2]; };
  await go(page, dd);
  await dd.sample();
  await tap(...(await centre(dd.cmpPh)));
  await expect.soft(dd.cmpPh, '(a) Compare on').toHaveAttribute('aria-pressed', 'true');
  expect.soft(await dd.cvOrig.evaluate((c) => getComputedStyle(c).display), '(a) the original shows beside the print').not.toBe('none');
  await pause(1000);
  let e = await rectOf(dd.easel);
  await tap(e.x + e.width * 0.25, e.y + e.height / 2);
  await pause(1000);
  const v = Number(await dd.divider.inputValue());
  expect.soft(Math.abs(v - 25), `(b) a single tap at 25% moves the divider (value ${v}) (Q3)`).toBeLessThanOrEqual(1);
  expect.soft(await dd.divider.getAttribute('aria-valuetext'), '(b) valuetext').toBe(`${v}% original, ${100 - v}% dithered`);
  const before = await dd.divider.inputValue();
  e = await rectOf(dd.easel);
  await doubleTap(e.x + e.width * 0.75, e.y + e.height / 2);
  await expect.soft(dd.fitPh, '(c) first double-tap').toHaveText('100%');
  expect.soft(await dd.divider.inputValue(), '(c) divider unchanged').toBe(before);
  await pause(1000);
  e = await rectOf(dd.easel);
  await doubleTap(e.x + e.width * 0.75, e.y + e.height / 2);
  await expect.soft(dd.fitPh, '(c) second double-tap').toHaveText('Fit');
  expect.soft(await dd.divider.inputValue(), '(c) divider still unchanged').toBe(before);
  const fitWidth = (await rectOf(dd.cvOut)).width;
  const seen = [];
  for (let i = 0; i < 4; i++) {
    await pause(500); // taps on a button, apart
    await tap(...(await centre(dd.fitPh)));
    await expect.poll(async () => (await dd.fitPh.innerText()).trim()).not.toBe(seen.at(-1)?.label ?? 'Fit');
    seen.push({ label: (await dd.fitPh.innerText()).trim(), width: (await rectOf(dd.cvOut)).width });
  }
  expect.soft(seen.map((x) => x.label), `(d) #fitPh cycle at DPR ${dpr} (Q3)`).toEqual(['100%', '200%', '400%', 'Fit']);
  expect.soft(seen.map((x) => Math.round(x.width * 100) / 100), `(d) #cvOut CSS widths at DPR ${dpr} (derived)`).toEqual([320, 640, 1280, fitWidth]);
}
test.describe('VIS-049 phone', () => {
  test.use(PHONE);
  test('VIS-049 (a–d, Phone DPR 3) Drag and multi-touch gestures have single-pointer alternatives @phone @a11y', async ({ page, dd }) => {
    test.setTimeout(120_000);
    await phoneGestures(page, dd, 3);
  });
});
test.describe('VIS-049 phone DPR 2', () => {
  test.use({ ...PHONE, deviceScaleFactor: 2 });
  test('VIS-049 (e, 375×812 DPR 2) The Fit button cycle at DPR 2 @phone @a11y', async ({ page, dd }) => {
    test.setTimeout(120_000);
    await phoneGestures(page, dd, 2);
  });
});

/* ================================ VIS-051 ================================ */

async function landscapeCheck(page, dd, states, { sheets = false } = {}) {
  await page.addInitScript(PAGE_LIB);
  const all = { ...states };
  if (sheets) for (const tab of ['width', 'method', 'palette', 'exposure']) all[`${tab} sheet`] = async (p, d) => { await d.sample(); await d.openSheet(tab); };
  await runStates(page, dd, all, async (s) => {
    expect.soft(await lib(page, 'layout'), `${s}: VIS-028 check script`).toEqual([]);
    expect.soft(await lib(page, 'reach'), `${s}: every control scrolls wholly into the viewport`).toEqual([]);
    if (s !== 'empty') {
      const g = await page.evaluate(() => {
        const cv = document.getElementById('cvOut'), r = cv.getBoundingClientRect(), panel = document.getElementById('panel').getBoundingClientRect();
        const sheetOpen = document.getElementById('app').classList.contains('sheet-open');
        return { onScreen: r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight && r.width > 0, k: (r.width * devicePixelRatio) / cv.width, sheetOpen, visibleAbove: sheetOpen ? Math.min(r.bottom, panel.top) - Math.max(r.top, 0) : null };
      });
      expect.soft(g.onScreen, `${s}: the print is on screen`).toBe(true);
      expect.soft(Math.round(g.k * 100) / 100, `${s}: Fit k ≥ 1 (k = CSS width × dpr / dots = ${g.k})`).toBeGreaterThanOrEqual(1); // k is whole: 0.9999 is 1 at 1/64 px layout
      if (g.sheetOpen) expect.soft(g.visibleAbove, `${s}: part of the print stays visible above the sheet`).toBeGreaterThan(0);
    }
  });
}
/** VIS-042's ring rule in the short window's scrolling popover, each ring measured where the Tab left it. */
async function popoverRings(page, dd, dpr) {
  await dd.goto();
  await dd.sample();
  await dd.openExport();
  await page.keyboard.press('Shift+Tab');
  const stops = await ringsInState(page, dpr, 'export popover as Tab leaves it', { within: '#exportDlg', first: true, asIs: true });
  expect.soft(stops, 'the walk reaches the popover\'s lower controls').toEqual(expect.arrayContaining(['#fname', '#saveBtn', '#copyBtn']));
}
test.describe('VIS-051 812×375', () => {
  test.use({ viewport: { width: 812, height: 375 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  test('VIS-051 (812×375, desktop layout) Landscape phone and short windows @a11y', async ({ page, dd }) => {
    test.setTimeout(240_000);
    await landscapeCheck(page, dd, VIS051_STATES);
    await test.step('export popover: focus rings where Tab leaves them', () => popoverRings(page, dd, 3));
  });
});
test.describe('VIS-051 1280×480 DPR 2', () => {
  test.use({ viewport: { width: 1280, height: 480 }, deviceScaleFactor: 2 });
  test('VIS-051 (1280×480 DPR 2) Focus rings in the scrolling export popover, where Tab leaves them @a11y', async ({ page, dd }) => {
    await page.addInitScript(PAGE_LIB);
    await popoverRings(page, dd, 2);
  });
});
test.describe('VIS-051 1280×480, classic scrollbars', () => {
  test.use({ viewport: { width: 1280, height: 480 }, deviceScaleFactor: 1 });
  withScrollbars('VIS-051 (1280×480, classic scrollbars) The scrolling popover keeps its rounded corners (board D4) @a11y', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample();
    await dd.openExport();
    // the right-hand strip as wide as the corner radius: its top and bottom squares hold the corners
    const g = await dd.exportDlg.evaluate((d) => {
      const s = d.querySelector('.exp-in'), b = d.getBoundingClientRect(), cs = getComputedStyle(d), r = parseFloat(cs.borderTopRightRadius);
      return { x: b.right - r, y: b.top, width: r, height: b.height, r, ri: r - parseFloat(cs.borderRightWidth), gutter: s.offsetWidth - s.clientWidth, scrolls: s.scrollHeight > s.clientHeight };
    });
    expect(g.gutter > 0 && g.scrolls, `.exp-in scrolls with a classic scrollbar (gutter ${g.gutter} px; env: Chrome started without --hide-scrollbars)`).toBe(true);
    await settled(page);
    for (const end of ['top', 'bottom']) {
      await page.locator('#exportDlg .exp-in').evaluate((s, e) => { s.scrollTop = e === 'top' ? 0 : s.scrollHeight; }, end);
      await painted(page);
      const a = await shot(page, g);
      const hide = await page.addStyleTag({ content: '#exportDlg .exp-in{scrollbar-width:none!important}' }); // the reference
      await painted(page);
      const b = await shot(page, g);
      await hide.evaluate((n) => n.remove());
      // outside the border's inner curve the two must match: the scrollport inside it may differ (it reflows)
      const d = a.img.w / a.clip.width, bad = { border: 0, outside: 0 }, seen = [];
      for (let y = 0; y < a.img.h; y++) for (let x = 0; x < a.img.w; x++) {
        const px = a.clip.x + (x + 0.5) / d, py = a.clip.y + (y + 0.5) / d;
        const cy = py < g.y + g.r ? g.y + g.r : py > g.y + g.height - g.r ? g.y + g.height - g.r : null;
        const dist = cy === null ? 0 : Math.hypot(px - g.x, py - cy);
        if (cy === null || px <= g.x || dist <= g.ri + 0.5) continue;
        const i = (y * a.img.w + x) * 4;
        if (!nearAt(a.img.px, i, b.img.px.slice(i, i + 3), 2)) { // raster noise: the shadow's blur can come out 1 level off (VIS-045's ≤ 2)
          bad[dist <= g.r + 0.5 ? 'border' : 'outside']++;
          seen.push(`(${px - 0.5},${py - 0.5}) r ${dist.toFixed(2)}: ${a.img.px.slice(i, i + 3)} vs ${b.img.px.slice(i, i + 3)}`);
        }
      }
      if (seen.length) for (const [k, png] of [['with', a.png], ['without', b.png]]) await test.info().attach(`${end} corners ${k} the scrollbar`, { body: png, contentType: 'image/png' });
      expect.soft(bad, `scrolled to the ${end}: pixels at the popover's right-hand corners that the scrollbar changes (border ring, outside it) ${seen.slice(0, 6).join('; ')}`).toEqual({ border: 0, outside: 0 });
    }
  });
});
test.describe('VIS-051 740×360', () => {
  test.use({ viewport: { width: 740, height: 360 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  test('VIS-051 (740×360, phone layout) Landscape phone and short windows @a11y', async ({ page, dd }) => {
    test.setTimeout(240_000);
    await landscapeCheck(page, dd, VIS051_STATES, { sheets: true });
  });
});
test.describe('VIS-051 1280×600', () => {
  test.use({ viewport: { width: 1280, height: 600 }, deviceScaleFactor: 1 });
  test('VIS-051 (1280×600) Landscape phone and short windows @a11y', async ({ page, dd }) => {
    test.setTimeout(240_000);
    await landscapeCheck(page, dd, VIS051_STATES);
  });
});

/* ================================ VIS-052 ================================ */

test.describe('VIS-052 phone', () => {
  test.use(PHONE);
  test('VIS-052 Phone dock: the desktop\'s words, no resting active state @phone', async ({ page, dd }) => {
    await go(page, dd);
    await dd.sample();
    const read = async () => {
      await settled(page); // the sheet slides away for 240 ms
      await page.evaluate(() => document.activeElement?.blur());
      const buttons = await page.locator('#dock button').evaluateAll((bs) => bs.map((b) => {
        const cs = getComputedStyle(b);
        return {
          text: b.innerText.trim(), look: [cs.backgroundColor, cs.color, cs.fontWeight, cs.boxShadow, cs.border].join(' | '),
          aria: ['aria-pressed', 'aria-current', 'aria-selected', 'aria-expanded'].filter((a) => b.hasAttribute(a) && (a !== 'aria-expanded' || b.getAttribute(a) === 'true')),
        };
      }));
      return { buttons, png: await dd.dock.screenshot() };
    };
    const first = await read();
    expect.soft(first.buttons.map((b) => b.text), 'dock labels').toEqual(['Width', 'Method', 'Palette', 'Exposure']);
    expect.soft((await dd.cmpPh.innerText()).trim(), '#cmpPh reads Compare').toBe('Compare');
    await dd.dock.locator('[data-tab=method]').tap();
    await expect(dd.app).toHaveClass(/sheet-open/);
    await dd.sheetDone.tap();
    await expect(dd.app).not.toHaveClass(/sheet-open/);
    const second = await read();
    for (const [when, r] of [['before', first], ['after', second]]) {
      expect.soft(new Set(r.buttons.map((b) => b.look)).size, `${when}: the four buttons look the same`).toBe(1);
      expect.soft(r.buttons.flatMap((b) => b.aria), `${when}: no pressed, current, selected or expanded state`).toEqual([]);
    }
    expect.soft(second.buttons.map((b) => b.look), 'styles before and after a sheet').toEqual(first.buttons.map((b) => b.look));
    // Plan correction (VIS-052, R1): the same state (identical styles and boxes) rasterises its SVG icons with a few
    // different edge pixels from run to run, so "identical" is held up to that noise: ≤ 0.05% of pixels, each ≤ 32 off.
    const a = decodePng(first.png), b = decodePng(second.png);
    let n = 0, worst = 0;
    for (let i = 0; i < Math.min(a.px.length, b.px.length); i += 4) {
      const d = Math.max(Math.abs(a.px[i] - b.px[i]), Math.abs(a.px[i + 1] - b.px[i + 1]), Math.abs(a.px[i + 2] - b.px[i + 2]));
      if (d) { n++; worst = Math.max(worst, d); }
    }
    test.info().annotations.push({ type: 'dock shots', description: `${n} of ${a.w * a.h} px differ, worst channel delta ${worst}` });
    if (n) for (const [k, png] of [['before', first.png], ['after', second.png]]) { const f = test.info().outputPath(`dock-${k}.png`); writeFileSync(f, png); await test.info().attach(`dock ${k}`, { path: f, contentType: 'image/png' }); }
    expect.soft([a.w, a.h], 'same dock size').toEqual([b.w, b.h]);
    expect.soft(n <= a.w * a.h * 0.0005 && worst <= 32, `dock screenshots identical up to rasteriser noise (${n} px differ, worst ${worst})`).toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator('label.cmp')).toBeVisible();
    expect.soft((await page.locator('label.cmp').innerText()).trim(), "#cmp's desktop label").toBe('Compare');
  });
});
