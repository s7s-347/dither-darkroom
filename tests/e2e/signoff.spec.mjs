// VIS-014 (TEST_PLAN §7 A): capture the app in the state of each board frame and build
// test-results/signoff/index.html, each board PNG from docs/design/screens/ beside the matching capture, for the
// user's look-and-feel sign-off. Nothing here asserts the look: the user does (VIS-014 stays "not-run" until then).
// Run: npx playwright test tests/e2e/signoff.spec.mjs --workers=1 --output=test-results/pw-vis-a
import { test, expect, F, payload, PHONE, ROOT } from './fixtures.mjs';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const OUT = join(ROOT, 'test-results', 'signoff');
const file = (name) => { mkdirSync(OUT, { recursive: true }); return join(OUT, name); };
const DPRS = [1, 2];

/** The 11 frames and their "check" line (§7 A). shots: the captures that go beside the board PNG. */
const FRAMES = [
  ['D1', 'Editor, Preview with Compare on', 'Darkroom under a red safelight; the print on a neutral grey easel and crisp at Fit · solid red only on Export PNG · Compare: red ring + red knob · View: quiet fill + red underline · wordmark in Big Shoulders, words in Plex Sans, numbers in Plex Mono', ['D1-dpr1.png', 'D1-dpr2.png']],
  ['D2', 'Empty state with the inline HEIC error', 'Solid red only on Open photo · the film strip of samples in colour · the inline error with its red bar · Preview / Contact sheet switch disabled (Q1, decided) · "DROP A PHOTO ON THE EASEL" in Big Shoulders', ['D2-dpr1.png', 'D2-dpr2.png']],
  ['D3', 'Contact sheet, Detail 200%', 'The chosen frame circled in grease pencil with "· chosen" in red · six crisp crops (no blur) · "SAFETY FILM" and the frame numbers in Plex Mono (Q6) · status line as on D3 (Q8, decided)', ['D3-dpr1.png', 'D3-dpr2.png']],
  ['D4', 'Export popover', 'Popover under Export PNG, placed as on the board (right edge on the button\'s, arrow centred under it) · solid red only on Export PNG and Save PNG · ×4 and 1280×960 highlighted · file name in Mono with a fixed ".png"', ['D4-dpr1.png', 'D4-dpr2.png']],
  ['S', 'States: Export button, toasts, drop to replace, tiles, switches, a slow job', 'Export at rest / developing / Saved (for approval: "Saved" uses a check icon where the notes write "✓") · error toast red border + alert icon, success toast amber check · "Drop to replace" amber dashed box over the dimmed print · tiles: red border + check badge, amber focus ring with a dark halo · switch on = red ring + red knob · slider focus ring · 4 px amber bar on a slow job', ['S-dpr1', 'S-dpr2']],
  ['P', 'The full settings panel', 'Sections 01–06 with red Mono numbers · tiles with a red border and check badge · segmented controls with a quiet fill and red underline · switches · Reset on the Exposure label row · the "From this photo" strip filled', ['P.png']],
  ['M1', 'Phone: opening a 48 MP photo over the previous print', 'The previous print dimmed, a moving amber segment under the easel, Export busy with an amber segment · Compare and Fit over the print · dock Width, Method, Palette, Exposure', ['M1.png']],
  ['M2', 'Phone: Method sheet', 'The sheet leaves the whole print visible above it · six crisp method crops at 200% (k = 6 at DPR 3), with rounded corners as on the board · Floyd–Steinberg with red border and check', ['M2.png']],
  ['M3', 'Phone: Palette sheet, From this photo', '"From this photo" selected (red border + check), its strip dark to light · Median cut | k-means with a red underline · Colours 2–32 with the − 6 + stepper', ['M3.png']],
  ['M4', 'Phone: Export sheet', 'The page dimmed behind the sheet · "Save or share PNG" solid red · ×4 highlighted · file name in Mono with ".png"', ['M4.png']],
  ['M5', 'Phone: empty state', '"Choose photo" solid red, full width · the film strip in colour on one row · the dock shown dimmed · no dashed border or grey well', ['M5.png']],
  ['D1 · protanopia', 'D1 under CDP protanopia emulation (beside board D1)', 'Red accents, the amber focus and timer colours and the grey easel still read apart · selection never relies on colour alone (badge, underline, knob position)', ['D1-protanopia.png'], 'D1'],
];
const S_PARTS = [
  ['export-rest', 'Export button at rest'], ['export-busy', 'Export button while developing'], ['saved', 'Save button after saving'],
  ['toasts', 'Success and error toasts'], ['replace', 'Drop onto a loaded photo'], ['tiles', 'Tiles: rest, selected, keyboard focus'],
  ['switches', 'Switches on and off'], ['slider', 'Slider with focus (Contrast +12)'], ['slow-job', 'Developing a slow job'],
];

/** Hold "Opening photo…" right after the browser's decode (the 48 MP decode blocks the main thread, see VIS-009). */
const HOLD_DECODE = () => {
  const real = HTMLImageElement.prototype.decode;
  window.__decode = { hold: false, release: null };
  HTMLImageElement.prototype.decode = function () {
    return real.call(this).then(() => window.__decode.hold && new Promise((r) => { window.__decode.release = r; }));
  };
};
/** Progress messages after the 150 ms threshold, render replies held: a steady "Developing… P%" (see VIS-006). */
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
function tooLargeFile() { // 45,000,000 seeded random bytes, as VIS-007
  const p = join(tmpdir(), 'dd-vis-a', 'IMG_7731.jpg');
  if (existsSync(p) && statSync(p).size === 45_000_000) return p;
  mkdirSync(dirname(p), { recursive: true });
  const buf = Buffer.allocUnsafe(45_000_000);
  let a = 7731;
  for (let i = 0; i < buf.length; i += 4) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    buf.writeUInt32LE((t ^ (t >>> 14)) >>> 0, i);
  }
  writeFileSync(p, buf);
  return p;
}
const shotPage = (page, name) => page.screenshot({ path: file(name), scale: 'device' });
const settle = (page, sel) => page.evaluate((s) => Promise.all(document.querySelector(s).getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))), sel);
async function newPrint(dd, re) { await expect(dd.cvOut).toHaveAttribute('aria-label', re); await dd.developed(); }
async function contrast12(page, dd) {
  await dd.contrast.focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('#contrast-out')).toHaveText('+12');
}

for (const d of DPRS) {
  test.describe(`desktop DPR ${d}`, () => {
    test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: d });

    test(`VIS-014 (capture D1, D2, D3, D4, DPR ${d}) Look-and-feel sign-off @signoff`, async ({ page, dd }) => {
      await dd.goto();
      await dd.openFile(payload('fake.heic', 'IMG_2041.HEIC', 'image/heic'));
      await expect(dd.dropErr).toBeVisible();
      await page.mouse.move(1, 790);
      await shotPage(page, `D2-dpr${d}.png`);
      await dd.sample('harbour');
      await dd.cmp.click();
      await page.mouse.move(1, 790);
      await shotPage(page, `D1-dpr${d}.png`);
      if (d === 1) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'protanopia' });
        await shotPage(page, 'D1-protanopia.png');
        await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'none' });
      }
      await dd.openExport();
      await settle(page, '#saveBtn');
      await page.mouse.move(1, 790);
      await shotPage(page, `D4-dpr${d}.png`);
      await page.keyboard.press('Escape');
      await contrast12(page, dd);
      await dd.choose('view', 'sheet');
      await expect(dd.status).toHaveText(/sheet developed in/);
      await page.mouse.move(1, 790);
      await shotPage(page, `D3-dpr${d}.png`);
    });

    test(`VIS-014 (capture S, DPR ${d}) Look-and-feel sign-off @signoff`, async ({ page, dd }) => {
      test.setTimeout(90_000);
      const s = (name) => file(`S-dpr${d}-${name}.png`);
      const pad = (loc, px = 14) => loc.evaluate((el, px) => { const r = el.getBoundingClientRect(); return { x: Math.max(0, r.left - px), y: Math.max(0, r.top - px), width: r.width + 2 * px, height: r.height + 2 * px }; }, px);
      await page.addInitScript(SLOW_WORKER);
      await dd.goto();
      await dd.sample('harbour');
      await page.mouse.move(1, 790);
      await page.screenshot({ path: s('export-rest'), clip: await pad(dd.exportBtn, 24), scale: 'device' });
      // developing: a steady "Developing… P%" with a held worker
      await page.evaluate(() => { window.__slow.hold = true; });
      await dd.choose('width', 640);
      await expect(dd.exportBtn).toHaveText(/Developing… [1-9]\d?%/, { timeout: 15_000 });
      await settle(page, '#wellWrap');
      await page.screenshot({ path: s('export-busy'), clip: await pad(dd.exportBtn, 10), scale: 'device' });
      const slow = await page.evaluate(() => { const w = document.getElementById('wellWrap').getBoundingClientRect(), st = document.getElementById('status').getBoundingClientRect(); return { x: w.left, y: w.bottom - 120, width: w.width, height: st.bottom - (w.bottom - 120) }; });
      await page.screenshot({ path: s('slow-job'), clip: slow, scale: 'device' });
      await page.evaluate(() => { window.__slow.hold = false; for (const f of window.__slow.held.splice(0)) f(); });
      await newPrint(dd, /640 × 480/);
      // Saved, then both toasts
      await dd.openExport();
      await Promise.all([page.waitForEvent('download'), dd.saveBtn.click()]);
      await expect(dd.saveBtn).toHaveText('Saved');
      await page.screenshot({ path: s('saved'), clip: await pad(dd.saveBtn, 8), scale: 'device' });
      await page.keyboard.press('Escape');
      await dd.openFile(tooLargeFile());
      await expect(page.locator('.toast.err')).toBeVisible();
      await expect(page.locator('.toast.ok')).toBeVisible();
      await settle(page, '#toasts');
      await page.screenshot({ path: s('toasts'), clip: await pad(dd.toasts, 6), scale: 'device' });
      await page.locator('.toast.err button').click();
      // drop to replace
      await page.evaluate(() => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([new Uint8Array(8)], 'harbour-dusk.jpg', { type: 'image/jpeg' }));
        window.dispatchEvent(new DragEvent('dragenter', { dataTransfer, bubbles: true }));
      });
      await expect(page.locator('#replace')).toBeVisible();
      await page.screenshot({ path: s('replace'), clip: await pad(page.locator('#wellWrap'), 0), scale: 'device' });
      await page.evaluate(() => window.dispatchEvent(new DragEvent('dragleave', { dataTransfer: (() => { const t = new DataTransfer(); t.items.add(new File([new Uint8Array(8)], 'x.jpg', { type: 'image/jpeg' })); return t; })(), bubbles: true })));
      await expect(page.locator('#replace')).toBeHidden();
      // tiles with keyboard focus on the selected one
      await dd.radio('method', 'fs').focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await page.locator('#methodTiles').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.mouse.move(1, 790);
      await page.screenshot({ path: s('tiles'), clip: await pad(page.locator('#methodTiles'), 12), scale: 'device' });
      // switches: Dither in linear light on, Alternate row direction off
      await page.locator('#fine summary').click();
      await dd.optSerp.click();
      await expect(dd.optSerp).not.toBeChecked();
      await page.locator('#fine').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await settle(page, '#fine');
      await page.mouse.move(1, 790);
      await page.screenshot({ path: s('switches'), clip: await pad(page.locator('#fine'), 8), scale: 'device' });
      // Contrast slider with keyboard focus at +12
      await contrast12(page, dd);
      await page.locator('#contrast').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: s('slider'), clip: await pad(page.locator('#contrast').locator('..'), 10), scale: 'device' });
    });
  });
}

test.describe('panel at 1280×1400', () => {
  test.use({ viewport: { width: 1280, height: 1400 }, deviceScaleFactor: 1 });
  test('VIS-014 (capture P) Look-and-feel sign-off @signoff', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    await contrast12(page, dd);
    await page.locator('#fine summary').click();
    await newPrint(dd, /Floyd–Steinberg/);
    await expect(page.locator('#photoSw i')).not.toHaveCount(0);
    await settle(page, '#panel');
    await page.mouse.move(1279, 1399);
    await dd.panel.screenshot({ path: file('P.png'), scale: 'device' });
  });
});

test.describe('phone (375×812 DPR 3)', () => {
  test.use(PHONE);
  test('VIS-014 (capture M2, M3, M4, M5) Look-and-feel sign-off @signoff', async ({ page, dd }) => {
    await dd.goto();
    await shotPage(page, 'M5.png');
    await dd.sample('harbour');
    await dd.openSheet('method');
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('#methodTiles canvas.crop')].every((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v)))).toBe(true);
    await settle(page, '#panel');
    await shotPage(page, 'M2.png');
    await page.locator('#tab-palette').click();
    await page.locator('label').filter({ has: dd.radio('palette', 'photo') }).click();
    await newPrint(dd, /colours from the photo/);
    await settle(page, '#panel');
    await shotPage(page, 'M3.png');
    await dd.sheetDone.click();
    await settle(page, '#panel');
    await dd.openExport();
    await settle(page, '#saveBtn');
    await shotPage(page, 'M4.png');
  });

  test('VIS-014 (capture M1) Look-and-feel sign-off @signoff @big', async ({ page, dd }) => {
    test.skip(freemem() / 2 ** 30 <= 2.5, 'rule 5: needs more than 2.5 GB free');
    test.setTimeout(120_000);
    await page.addInitScript(HOLD_DECODE);
    await dd.goto();
    await dd.sample('harbour');
    await dd.cmpPh.click();
    await page.evaluate(() => { window.__decode.hold = true; });
    const opened = dd.openFile(F('big-8064x6048.jpg'));
    await expect.poll(() => page.evaluate(() => !!window.__decode.release), { timeout: 60_000 }).toBe(true);
    await expect.poll(() => page.evaluate(() => +getComputedStyle(document.getElementById('cvOut')).opacity)).toBeLessThan(0.56);
    await shotPage(page, 'M1.png');
    await page.evaluate(() => { window.__decode.hold = false; window.__decode.release(); });
    await opened;
    await dd.developed(60_000);
  });
});

test.afterAll(() => {
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const img = (src, alt) => (existsSync(join(OUT, src)) ? `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy">` : `<p class="missing">${esc(alt)}: not captured in this run</p>`);
  const capture = (name, frame) => {
    if (!name.startsWith('S-')) return `<figure>${img(name, `${frame} app capture`)}<figcaption>${esc(name.replace('.png', '').replace(/-/g, ' · '))}</figcaption></figure>`;
    return `<figure class="parts"><figcaption>App, ${esc(name.slice(2).toUpperCase().replace('DPR', 'DPR '))}</figcaption><div class="grid">${S_PARTS.map(([k, label]) => `<div>${img(`${name}-${k}.png`, label)}<span>${esc(label)}</span></div>`).join('')}</div></figure>`;
  };
  const rows = FRAMES.map(([id, title, check, shots, board = id]) => `
  <section id="${esc(id.replace(/\W+/g, '-'))}">
    <h2>${esc(id)} <small>${esc(title)}</small></h2>
    <p class="check"><b>Check:</b> ${esc(check)}</p>
    <p class="answer">Your verdict: <b>matches</b> / list what differs (colour, type, spacing, iconography, mood of the red safelight)</p>
    <div class="pair">
      <figure class="board"><img src="../../docs/design/screens/${esc(board)}.png" alt="Board ${esc(board)}"><figcaption>Board ${esc(board)} (docs/design/screens/${esc(board)}.png)</figcaption></figure>
      <div class="app">${shots.map((n) => capture(n, id)).join('')}</div>
    </div>
  </section>`).join('');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dither Darkroom sign-off</title>
<style>
  :root{color-scheme:dark;--bg:#0b0606;--panel:#130a09;--paper:#f2e3dc;--dim:#b99d95;--line:#3a2420;--red:#ff5a4a}
  body{margin:0;background:var(--bg);color:var(--paper);font:15px/1.5 system-ui,sans-serif}
  header,section{max-width:1800px;margin:0 auto;padding:16px 24px}
  header p,.check,.answer{max-width:110ch;color:var(--dim)}
  h1{margin:8px 0;font-size:24px} h2{margin:0 0 6px;font-size:20px} h2 small{color:var(--dim);font-weight:400;font-size:15px;margin-left:8px}
  section{border-top:1px solid var(--line)} .check b,.answer b{color:var(--paper)}
  nav a{color:var(--dim);margin-right:12px} nav a:hover{color:var(--paper)}
  .pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px;align-items:start}
  .app{display:grid;gap:16px} figure{margin:0} figcaption,.grid span{display:block;color:var(--dim);font-size:13px;margin-top:4px}
  img{display:block;max-width:100%;height:auto;border:1px solid var(--line);background:#000}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;align-items:start}
  .missing{color:var(--red)}
  @media (max-width:900px){.pair{grid-template-columns:minmax(0,1fr)}}
</style></head><body>
<header>
  <h1>Dither Darkroom: look-and-feel sign-off (VIS-014)</h1>
  <p>Each board frame from <code>docs/design/screens/</code> (left) beside the app in the same state (right), captured by <code>tests/e2e/signoff.spec.mjs</code> on ${esc(new Date().toISOString().slice(0, 16).replace('T', ' '))}. Desktop frames at 1280×800, DPR 1 and DPR 2; P as a full-height panel shot; M1–M5 at 375×812, DPR 3; D1 again under protanopia. The app uses the Harbour sample, so names and sizes read "Harbour (sample) 1024 × 768" where the board shows harbour-dusk.jpg. For each of the 11 frames reply <b>matches</b> or list what differs (TEST_PLAN §7 A).</p>
  <nav>${FRAMES.map(([id]) => `<a href="#${esc(id.replace(/\W+/g, '-'))}">${esc(id)}</a>`).join('')}</nav>
</header>${rows}
</body></html>`;
  writeFileSync(file('index.html'), html);
});
