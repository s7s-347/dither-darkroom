/* Dither Darkroom: the page.
 * A classic script, so the app runs from a double-clicked index.html (file://) with no build step.
 * The heavy work happens in a worker built from ddCore + ddWorker; this file owns state, the DOM and input.
 */
(() => {
  'use strict';
  const core = ddCore();
  const $ = (id) => document.getElementById(id);
  const app = $('app'), panel = $('panel'), well = $('well'), wellWrap = $('wellWrap'), easel = $('easel'), csheet = $('csheet');
  const cvOut = $('cvOut'), cvOrig = $('cvOrig'), divider = $('divider'), dock = $('dock'), fileInput = $('file');
  const exportDlg = $('exportDlg'), helpDlg = $('helpDlg'), expBtns = [$('exportBtn'), $('exportPh')];
  const phoneMQ = matchMedia('(max-width: 760px)'), motionMQ = matchMedia('(prefers-reduced-motion: reduce)');
  const isPhone = () => phoneMQ.matches;
  const dpr = () => window.devicePixelRatio || 1;
  /** The fewest whole CSS px that are also whole device px (1 at 100%, 200% and 300%, 4 at 125%, 2 at 150%); 0 if none. */
  const gridStep = () => { const d = dpr(); for (let n = 1; n <= 64; n++) if (Math.abs(n * d - Math.round(n * d)) < 1e-4) return n; return 0; };
  /** Does Blink lay boxes out on whole CSS px and only then scale them to the screen? DevTools and automation device
   *  emulation do (one device px, 1/dpr CSS px, does not survive layout); a real screen is laid out in device px.
   *  devPxLayout: 1/64 of a device px survives layout, which only a real screen (or DPR 1) does; emulation at DPR 2
   *  keeps 1/dpr but not that, so it is still pixel-snapped in CSS px. */
  const layoutIn = { d: 0, css: false, dev: false };
  const lost = (w) => {
    const el = document.body.appendChild(document.createElement('i'));
    el.style.cssText = `position:absolute;width:${w}px`;
    const r = Math.abs(el.getBoundingClientRect().width - w) > 1e-6;
    el.remove();
    return r;
  };
  function cssPxLayout() {
    if (layoutIn.d !== dpr()) Object.assign(layoutIn, { d: dpr(), css: lost(1 / dpr()), dev: !lost(1 / (64 * dpr())) });
    return layoutIn.css;
  }
  const devPxLayout = () => { cssPxLayout(); return layoutIn.dev; };
  const WIDTHS = [128, 256, 320, 480, 640], ZOOMS = [1, 2, 4], SCALES = [1, 2, 4, 8];
  const MAX_PX = 16777216; // iOS Safari's canvas limit; bigger exports are refused
  const MAX_WORK = 2048;   // longest side of the working copy

  const ic = (id) => `<svg class="ic" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const num = (v) => `<span class="num">${v}</span>`;
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const sign = (v) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '0');
  const times = (w, h) => `${w} × ${h}`;
  const pctOf = (k) => Math.round((k / dpr()) * 100);
  const fmtBytes = (n) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const check = (name, value) => { for (const r of document.getElementsByName(name)) r.checked = r.value === String(value); };
  const swatchHtml = (hexes) => hexes.map((c) => `<i style="background:${c}"></i>`).join('');
  const isTextField = (t) => !!t?.matches?.('input:not([type]), input[type=text], input[type=number], input[type=search], textarea, [contenteditable]:not([contenteditable=false])');

  /* ---------------- worker ---------------- */

  const worker = new Worker(URL.createObjectURL(new Blob([`${ddCore}\n${ddWorker}\nddWorker(ddCore());`], { type: 'text/javascript' })));

  /* ---------------- state ---------------- */

  const CUSTOM_KEY = 'dither-darkroom.custom';
  function loadCustom() {
    try {
      const c = core.parseHexList(localStorage.getItem(CUSTOM_KEY) ?? '');
      if (c.length >= 2) return c.slice(0, 32);
    } catch { /* storage blocked: use the default */ }
    return ['#0e0d0c', '#7a3b2e', '#e0a96d', '#f4f1ea'];
  }
  const saveCustom = () => { try { localStorage.setItem(CUSTOM_KEY, s.custom.join(' ')); } catch { /* not saved; the palette still works */ } };

  /** Settings: everything Undo restores. */
  let s = { width: 320, method: 'fs', strength: 100, palette: 'bit1', photoAlgo: 'kmeans', photoK: 6, custom: loadCustom(), brightness: 0, contrast: 0, midtones: 0, linear: true, perceptual: true, serpentine: true };
  const ui = { view: 'preview', sheetMode: 'detail', zoom: 'fit', k: 1, compare: false, split: 50, tab: 'width', sheetOpen: false, opener: null, editing: false };
  let photo = null;    // { name, base, w, h (working copy), w0, h0 (original) }
  let result = null;   // the developed print on the easel: { w, h, rgba, original, palette, ms }
  let frames = null;   // every method with the same settings (contact sheet, phone crops)
  let photoPal = null; // the photo's own palette, for its tile

  const paletteDef = (id) => core.PALETTES.find((p) => p.id === id);
  function paletteName() {
    if (s.palette === 'custom') return `Custom ${s.custom.length}`;
    if (s.palette === 'photo') return `${result?.palette.length ?? s.photoK} colours from the photo`;
    return paletteDef(s.palette).name;
  }
  /** What the worker needs: settings plus the palette's colours (the photo's palette is resolved there). */
  function jobSettings() {
    const { width, method, strength, palette, photoAlgo, photoK, brightness, contrast, midtones, linear, perceptual, serpentine } = s;
    const colors = palette === 'photo' ? null : (palette === 'custom' ? s.custom : paletteDef(palette).colors).map(core.hexToRgb);
    return { width, method, strength, palette, photoAlgo, photoK, brightness, contrast, midtones, linear, perceptual, serpentine, colors };
  }
  /** A print can't be wider than the working copy: fall back to the widest preset that fits. */
  function clampWidth(o = s) {
    if (photo && o.width > photo.w) o.width = [...WIDTHS].reverse().find((v) => v <= photo.w) ?? photo.w;
    return o;
  }

  /* ---------------- undo ---------------- */

  const hist = { past: [], future: [], cur: '' };
  function commit() {
    const now = JSON.stringify(s);
    if (now === hist.cur) return;
    hist.past.push(hist.cur);
    if (hist.past.length > 50) hist.past.shift();
    hist.future.length = 0;
    hist.cur = now;
    saveCustom();
    syncUndo();
  }
  /** Would a step in this list change the settings? Steps this photo clamps to the current settings would not. */
  const moves = (list) => { const now = JSON.stringify(s); return list.some((j) => JSON.stringify(clampWidth(JSON.parse(j))) !== now); };
  function travel(from, to) {
    if (!moves(from)) return; // every press makes a visible change
    const before = JSON.stringify(s), had = document.activeElement;
    let next = before;
    while (from.length && next === before) { // steps this photo clamps to the current settings are dropped
      s = JSON.parse(from.pop());
      clampWidth();
      next = JSON.stringify(s);
    }
    if (next !== before) to.push(hist.cur);
    hist.cur = next;
    saveCustom();
    syncControls();
    request();
    keepFocus(had);
  }
  const undo = () => travel(hist.past, hist.future);
  const redo = () => travel(hist.future, hist.past);
  /**
   * Focus is never dropped. A control that hid or disabled itself hands focus to its partner (end of a range, end of
   * history); anything else to the next control in its group (Fine-tune or the section; a phone tab: its panel), else
   * to the group's first control, else to Export or Open.
   */
  const PARTNER = { undo: 'redo', redo: 'undo', undoPh: 'sheetDone', kMinus: 'kPlus', kPlus: 'kMinus', swAdd: 'swRemove', swRemove: 'swAdd' };
  function keepFocus(el) {
    if (!el || el === document.body || focusable(el) || ![el, document.body, null].includes(document.activeElement)) return;
    const scope = $(el.getAttribute('aria-controls') ?? '') ?? el.closest('details, .sec');
    const all = [...(scope?.querySelectorAll('button, input, textarea, summary, [tabindex="0"]') ?? [])].filter((c) => (c.type !== 'radio' || c.checked) && focusable(c));
    const after = all.find((c) => el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING);
    [$(PARTNER[el.id]), after, all[0], ...expBtns, $('openBtn'), $('openIcon')].find(focusable)?.focus();
  }
  /** Can el take focus right now? (connected, rendered and visible, not inert, not disabled) */
  const focusable = (el) => !!el && el !== document.body && el.isConnected && el.getClientRects().length > 0 && !el.closest('[inert]') && !el.matches(':disabled')
    && (el.checkVisibility?.({ visibilityProperty: true, checkVisibilityCSS: true }) ?? true);
  // Chrome blurs a control that hid or disabled itself, sometimes before the code that hid it can hand focus on (any
  // style read between a resize and the layout's change event hides the phone tabs first): hand it on from here too.
  document.addEventListener('focusout', (e) => { if (!e.relatedTarget) setTimeout(() => keepFocus(e.target)); });
  function syncUndo() {
    $('undo').disabled = $('undoPh').disabled = !moves(hist.past);
    $('redo').disabled = !moves(hist.future);
  }

  /* ---------------- jobs ---------------- */

  let seq = 0;
  const job = { id: 0, key: '', sheetKey: '', slow: 0 };
  const busy = { kind: '', label: '', name: '', size: null, decoding: false }; // name, size: the photo being opened
  let photoId = 0; // id of the newest photo sent to the worker
  const pendingExports = new Map();
  const wantSheet = () => !!photo && (isPhone() ? ui.sheetOpen && ui.tab === 'method' : ui.view === 'sheet');

  /** Ask the worker for the print (or all six frames). The newest request wins; identical ones are skipped. */
  function request() {
    if (!photo) return;
    const st = jobSettings(), sheet = wantSheet(), sheetKey = JSON.stringify({ ...st, method: '' });
    const key = sheet ? `S${sheetKey}` : `R${JSON.stringify(st)}`;
    if (exportDlg.open && exp.sig !== exportSig()) closeExport(); // the PNG on offer would no longer match the print
    if (frames?.key === sheetKey) { // every method is already developed with these settings
      if (key !== job.key) { job.key = key; job.id = ++seq; }
      settle();
      showFrames();
      return;
    }
    if (key === job.key) return;
    Object.assign(job, { key, sheetKey, id: ++seq });
    worker.postMessage({ type: sheet ? 'sheet' : 'render', id: job.id, s: st });
    clearTimeout(job.slow);
    job.slow = setTimeout(() => busy.kind || setBusy('developing', 0, sheet ? 0 : undefined), 150); // progress only for slow jobs; a sheet counts frames from the start
  }
  function settle() {
    clearTimeout(job.slow);
    if (busy.kind && !busy.decoding) setBusy('');
  }

  worker.onmessage = ({ data: m }) => {
    if (m.type === 'export' || m.job === 'export') {
      pendingExports.get(m.id)?.(m);
      pendingExports.delete(m.id);
      return;
    }
    if (m.type === 'photoPalette') { if (m.id > photoId) { photoPal = m.palette; paintPhotoTile(); } return; }
    if (m.id !== job.id) return; // an older request
    if (m.type === 'progress') { if (busy.kind === 'developing') setBusy('developing', m.f, m.done); return; }
    settle();
    if (m.type === 'error') {
      job.key = '';
      toast('err', `<b>Couldn't develop this print.</b> ${esc(m.message)}`);
      return;
    }
    if (m.type === 'sheet') {
      frames = { key: job.sheetKey, w: m.w, h: m.h, original: m.original, palette: m.palette, ms: m.ms, by: Object.fromEntries(m.frames.map((f) => [f.method, f])) };
      showFrames();
    } else {
      result = m;
      drawResult();
    }
    if (s.palette === 'photo') { photoPal = m.palette; paintPhotoTile(); }
  };
  worker.onerror = (e) => {
    e.preventDefault();
    settle();
    job.key = '';
    toast('err', '<b>The developer stopped.</b> Reload the page to start again; your photo stays on this device.');
  };

  /** '' | 'opening' (indeterminate: decoding has no progress) | 'developing' (determinate, jobs over 150 ms). */
  function setBusy(kind, f = 0, done) {
    busy.kind = kind;
    const pct = Math.round(f * 100), bar = $('progress');
    busy.label = kind === 'opening' ? 'Opening photo…' : done !== undefined ? `${done} of 6 developed` : `Developing… ${pct}%`;
    const short = kind === 'opening' ? busy.label : `Developing… ${pct}%`;
    app.classList.toggle('busy-app', !!kind);
    wellWrap.classList.toggle('dimmed', !!kind && !!result);
    bar.hidden = !kind;
    bar.classList.toggle('ind', kind === 'opening');
    bar.setAttribute('aria-label', kind === 'opening' ? 'Opening photo' : 'Developing');
    bar.style.setProperty('--p', `${pct}%`);
    if (kind === 'developing') { bar.setAttribute('aria-valuenow', pct); bar.setAttribute('aria-valuetext', busy.label); }
    else { bar.removeAttribute('aria-valuenow'); bar.setAttribute('aria-valuetext', busy.label); }
    for (const b of expBtns) {
      b.classList.toggle('busy', !!kind);
      b.classList.toggle('ind', kind === 'opening');
      b.style.setProperty('--p', `${pct}%`);
      b.innerHTML = kind ? `${ic('timer')}<span>${short}</span>` : `${ic('down')}<span>Export PNG</span>`;
      b.disabled = !result;
      b.setAttribute('aria-disabled', String(!!kind));
    }
    updateStatus();
  }

  /* ---------------- status ---------------- */

  let liveTimer = 0, liveHold = 0;
  /** Status segments: each stays on one line, and a wrap never starts a line with a separator. */
  const segs = (...parts) => parts.filter(Boolean).map((p, i, a) => `<span>${p}${i < a.length - 1 ? ' · ' : ''}</span>`).join('');
  function updateStatus() {
    const el = $('status'), methodName = core.methodById(s.method).name;
    let html = '';
    if (busy.kind) {
      const ctx = busy.kind === 'opening' ? (busy.size ? [num(times(...busy.size)), methodName, esc(paletteName())] : [esc(busy.name)]) // Q8: the name until the size is known, then board M1
        : result ? [`<b>${times(...printDims())}</b> print · ${esc(paletteName())}`] : [];
      html = segs(`<span class="tm">${ic('timer')}${busy.label}</span>`, ...ctx);
    } else if (!photo) {
      html = segs('Drop, open or paste a photo', `${num('Ctrl+O')} opens the file picker`, `${num('Ctrl+V')} pastes`);
    } else if (result) {
      const { w, h } = result, ms = Math.max(1, Math.round(result.ms));
      const took = `<span class="tm">${ic('timer')}developed in ${num(`${ms} ms`)}</span>`;
      if (isPhone()) html = segs(took, `<b>${times(w, h)}</b>`, methodName, esc(paletteName()));
      else if (ui.view === 'sheet') html = frames ? segs(`<span class="tm">${ic('timer')}sheet developed in ${num(`${(frames.ms / 1000).toFixed(2)} s`)}</span>`, esc(paletteName()), // board D3: the settings, no print size
        ...['brightness', 'contrast', 'midtones'].filter((k) => s[k]).map((k) => `${k} ${num(sign(s[k]))}`), 'arrow keys choose a frame', 'Enter opens it in Preview') : '';
      else html = segs(took, `<b>${times(w, h)}</b> print, shown at ${num(`${pctOf(ui.k)}%`)}`, `${num(result.palette.length)} colours`, `${methodName}, ${s.linear ? 'linear light' : 'sRGB values'}`);
    }
    el.innerHTML = html;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => { if (performance.now() > liveHold) $('live').textContent = el.textContent; }, 750);
  }
  /** Say something now, and keep the status line from talking over it. */
  function announce(text) {
    liveHold = performance.now() + 1500;
    $('live').textContent = text;
  }
  const printDims = () => {
    if (!photo) return [0, 0];
    const { w, h } = core.printSize(photo.w0, photo.h0, s.width); // the original's ratio, as the worker resizes
    return [w, h];
  };

  /* ---------------- drawing ---------------- */

  function putImage(cv, data, w, h) {
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    cv.getContext('2d').putImageData(new ImageData(data, w, h), 0, 0);
  }
  function drawResult() {
    const r = result;
    putImage(cvOut, r.rgba, r.w, r.h);
    putImage(cvOrig, r.original, r.w, r.h);
    cvOut.setAttribute('aria-label', `${core.methodById(s.method).name}, ${paletteName()}, ${times(r.w, r.h)} print`);
    for (const b of expBtns) { b.disabled = false; b.setAttribute('aria-disabled', String(!!busy.kind)); }
    syncView();
  }
  /** Content box of the well, in CSS px. */
  function wellBox() {
    const cs = getComputedStyle(well);
    return { w: well.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), h: well.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) };
  }
  /**
   * Size a canvas of w × h dots at k device px per dot: dots·k/dpr CSS px. Blink can lay a box out on whole CSS px
   * before scaling it to device px (DevTools and automation device emulation do), where 746.67 px paints as 2238 or
   * 2241 device px and the pattern is resampled. So there the box is laid out at whole grid steps, and a transform,
   * which is never snapped, scales it the rest of the way (scale 1, no transform, when dots·k/dpr is already whole).
   * A real screen (devPxLayout) lays out in device px: it gets the exact box and no transform.
   */
  function sizeCanvas(cv, w, h, k) {
    const d = dpr(), n = devPxLayout() ? 0 : gridStep(), box = (dev) => (n ? Math.max(n, n * Math.floor(dev / d / n + 1e-6)) : dev / d);
    const bw = box(w * k), bh = box(h * k), sx = (w * k) / (bw * d), sy = (h * k) / (bh * d);
    cv.style.width = `${bw}px`;
    cv.style.height = `${bh}px`;
    cv.style.transform = Math.abs(sx - 1) < 1e-9 && Math.abs(sy - 1) < 1e-9 ? '' : `scale(${sx}, ${sy})`;
  }
  /**
   * Put each pixel-exact box's top-left corner on a device pixel. Blink rounds a box to whole CSS px, so its layout
   * position is nudged (position: relative) by at most half a step onto a whole CSS px: 20.5 px at 300% would paint
   * 1.5 device px from where layout says. Where Blink lays out in CSS px and scales afterwards (cssPxLayout), only
   * every grid step is a device pixel (every 4th CSS px at 125%), so the step is the grid. A real screen (devPxLayout)
   * lays out in device px and is already exact: no nudge, so a pan follows the scroll 1:1. Run after layout and on scroll.
   */
  function onGrid(els) {
    if (devPxLayout()) { for (const el of els) el.style.left = el.style.top = ''; return; } // and drop a nudge made under emulation
    const g = gridStep(), n = cssPxLayout() && g > 1 && g <= 8 ? g : 1, rs = els.map((el) => el.getBoundingClientRect());
    els.forEach((el, i) => {
      if (!rs[i].width) return; // not rendered
      for (const [side, v] of [['left', rs[i].left], ['top', rs[i].top]]) {
        const x = v - (parseFloat(el.style[side]) || 0); // where layout puts it unnudged
        el.style[side] = `${n * Math.round(x / n) - x}px`;
      }
    });
  }
  const sheetCanvases = () => [...csheet.querySelectorAll('canvas')];
  const cropCanvases = () => [...$('methodTiles').querySelectorAll('canvas')];
  /**
   * Pixel-exact preview: every dot is k whole device pixels. Fit takes the largest k that fits;
   * if even k = 1 doesn't fit, the print shows at 1 device pixel per dot and the well pans.
   */
  function layoutEasel() {
    if (!result || easel.hidden) return;
    const d = dpr(), box = wellBox();
    ui.k = ui.zoom === 'fit' ? core.fitK(box.w, box.h, d, result.w, result.h) : core.snapK(ui.zoom, d);
    easel.style.width = `${(result.w * ui.k) / d}px`;
    easel.style.height = `${(result.h * ui.k) / d}px`;
    for (const cv of [cvOut, cvOrig]) sizeCanvas(cv, result.w, result.h, ui.k);
    onGrid([easel]);
    const overflows = (result.w * ui.k) / d > box.w + 0.5 || (result.h * ui.k) / d > box.h + 0.5;
    well.tabIndex = overflows ? 0 : -1; // Q4: a print bigger than the well is a Tab stop, and the arrow keys pan it
    wellWrap.style.setProperty('--sb', `0 ${well.offsetWidth - well.clientWidth}px ${well.offsetHeight - well.clientHeight}px 0`); // the well's ring (app.css) stops at its scrollbars
    $('reduced').hidden = !(ui.zoom === 'fit' && overflows && ui.k / d < 1);
    syncZoomLabels();
  }
  /** The phone Fit button's next step (Q3): Fit → 100% → 200% → 400% → Fit; after a pinch, the next figure up. */
  const nextZoom = () => (ui.zoom === 'fit' ? 1 : ZOOMS.find((z) => core.snapK(z, dpr()) > ui.k) ?? 'fit');
  function syncZoomLabels() {
    const labels = $('zoomSeg').children, d = dpr(), next = nextZoom();
    labels[0].querySelector('.num').textContent = result ? `(${pctOf(ui.k)}%)` : '';
    ZOOMS.forEach((z, i) => { labels[i + 1].querySelector('.num').textContent = `${pctOf(core.snapK(z, d))}%`; });
    check('zoom', ui.zoom === 'fit' ? 'fit' : ZOOMS.includes(ui.zoom) ? ui.zoom : '');
    const fitLabel = ui.zoom === 'fit' ? 'Fit' : `${pctOf(ui.k)}%`;
    $('fitPh').querySelector('span').textContent = fitLabel;
    $('fitPh').setAttribute('aria-label', `Zoom ${fitLabel}. Switch to ${next === 'fit' ? 'Fit' : `${pctOf(core.snapK(next, d))}%`}`);
    $('detailPct').textContent = `${pctOf(core.snapK(2, d))}%`;
  }
  /** Zoom to z (1 = 100%) or 'fit', keeping the point under (ax, ay) in place. */
  function setZoom(z, ax, ay) {
    const r0 = easel.getBoundingClientRect(), wr = well.getBoundingClientRect();
    ax ??= wr.left + wr.width / 2;
    ay ??= wr.top + wr.height / 2;
    const fx = (ax - r0.left) / (r0.width || 1), fy = (ay - r0.top) / (r0.height || 1);
    ui.zoom = z === 'fit' ? 'fit' : Math.min(8, Math.max(0.1, z));
    layoutEasel();
    const r1 = easel.getBoundingClientRect();
    well.scrollLeft += r1.left + fx * r1.width - ax;
    well.scrollTop += r1.top + fy * r1.height - ay;
    updateStatus();
  }

  /* ---------------- contact sheet and method crops ---------------- */

  const GREASE = '<svg class="grease" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="M5 4 C30 1 70 2 96 4 C99 35 99 70 96 96 C70 99 30 98 4 96 C1 70 1 35 6 2 L16 3" fill="none" stroke="#ff5a4a" vector-effect="non-scaling-stroke" style="stroke-width:4px" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function showFrames() {
    const f = frames.by[s.method];
    result = { w: frames.w, h: frames.h, rgba: f.rgba, original: frames.original, palette: frames.palette, ms: f.ms };
    if (s.palette === 'photo') { photoPal = frames.palette; paintPhotoTile(); }
    drawResult();
    drawCrops();
    syncMethodDesc();
  }
  /** A centred crop of frame f, drawn pixel-exact at k device pixels per dot. */
  function drawCrop(cv, f, cw, ch, k) {
    const { w, h } = frames, cx = (w - cw) >> 1, cy = (h - ch) >> 1; // centred, odd margins rounded down (D8)
    if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
    cv.getContext('2d').putImageData(new ImageData(f.rgba, w, h), -cx, -cy, cx, cy, cw, ch);
    sizeCanvas(cv, cw, ch, k);
  }
  /** Desktop contact sheet. Detail: a 128 × 96-dot crop at 200%. Whole frame: the largest whole k in 3, then 2, then 1 column. */
  function drawSheet() {
    if (isPhone() || ui.view !== 'sheet' || !frames || csheet.hidden) return;
    const d = dpr(), box = wellBox(), detail = ui.sheetMode === 'detail', GAP = 20, PADX = 36, MIN_CELL = 128;
    const cw = detail ? Math.min(128, frames.w) : frames.w, ch = detail ? Math.min(96, frames.h) : frames.h;
    const kFor = (cols) => Math.floor((((box.w - PADX - GAP * (cols - 1)) / cols) * d) / cw);
    let k, cols;
    if (detail) {
      k = core.snapK(2, d);
      cols = Math.max(1, Math.min(3, Math.floor((box.w - PADX + GAP) / (Math.max(MIN_CELL, (cw * k) / d) + GAP))));
    } else {
      cols = [3, 2, 1].find((c) => kFor(c) >= 1) ?? 1;
      k = Math.max(1, kFor(cols));
    }
    csheet.style.setProperty('--cols', cols);
    csheet.style.setProperty('--cw', `${Math.max(MIN_CELL, (cw * k) / d)}px`); // a tiny crop still gets room for its caption
    for (const cell of csheet.children) {
      const f = frames.by[cell.dataset.method];
      drawCrop(cell.querySelector('canvas'), f, cw, ch, k);
      cell.querySelector('.ms').textContent = `${Math.max(1, Math.round(f.ms))} ms`;
    }
    $('reduced').hidden = k / d >= 1;
    markChosen();
    onGrid(sheetCanvases());
  }
  function markChosen() {
    for (const cell of csheet.children) {
      const id = cell.dataset.method, on = id === s.method, ms = frames?.by[id] ? Math.max(1, Math.round(frames.by[id].ms)) : null;
      cell.setAttribute('aria-checked', String(on));
      cell.tabIndex = on ? 0 : -1;
      cell.querySelector('em').hidden = !on;
      cell.setAttribute('aria-label', ms ? `${core.methodById(id).name}, ${ms} ms` : core.methodById(id).name);
    }
  }
  /** Phone Method sheet: a 50 × 37-dot crop of each method at 200%, shrunk by whole steps if the tile is narrow. */
  function drawCrops() {
    if (!isPhone() || !frames) return;
    const d = dpr(), cw = Math.min(50, frames.w), ch = Math.min(37, frames.h), crops = cropCanvases();
    for (const cv of crops) {
      const t = cv.parentElement, cs = getComputedStyle(t), f = (p) => parseFloat(cs[p]); // .t is border-box; clientWidth would round
      const room = f('width') - f('borderLeftWidth') - f('borderRightWidth') - f('paddingLeft') - f('paddingRight');
      drawCrop(cv, frames.by[cv.dataset.method], cw, ch, Math.max(1, Math.min(core.snapK(2, d), Math.floor((room * d) / cw))));
    }
    onGrid(crops);
  }
  function syncMethodDesc() {
    const m = core.methodById(s.method), ms = frames?.by[s.method]?.ms;
    $('mdesc').innerHTML = `<b>${m.name}:</b> ${m.desc}${ms ? ` · ${num(`${Math.max(1, Math.round(ms))} ms`)}` : ''}`;
  }
  function choose(id) {
    if (s.method === id) return;
    s.method = id;
    commit();
    syncControls();
    request();
  }
  function openInPreview() {
    setView('preview');
    document.querySelector('input[name=view][value=preview]').focus();
    announce(`${core.methodById(s.method).name} chosen, showing preview`);
  }

  /* ---------------- views ---------------- */

  function syncView() {
    const sheet = ui.view === 'sheet' && !isPhone();
    $('barEmpty').hidden = !!photo;
    $('barPreview').hidden = !photo || sheet;
    $('barSheet').hidden = !photo || !sheet;
    $('drop').hidden = !!photo;
    easel.hidden = !result || sheet;
    csheet.hidden = !photo || !sheet;
    $('reduced').hidden = true;
    well.tabIndex = -1; // a Tab stop only while the print overflows it (layoutEasel); -1 keeps focus that is already there
    check('view', ui.view);
    if (sheet) drawSheet(); else layoutEasel();
    updateStatus();
  }
  function setView(v) {
    ui.view = v;
    syncView();
    request();
  }
  function setCompare(on) {
    ui.compare = on;
    easel.classList.toggle('cmp', on);
    $('cmp').checked = on;
    $('cmpPh').setAttribute('aria-pressed', String(on));
  }
  function setSplit(v) {
    ui.split = Math.min(100, Math.max(0, v));
    const r = Math.round(ui.split);
    easel.style.setProperty('--split', `${ui.split}%`);
    divider.value = r;
    divider.setAttribute('aria-valuetext', `${r}% original, ${100 - r}% dithered`);
  }

  /* ---------------- controls ---------------- */

  function buildControls() {
    $('widthSeg').innerHTML = WIDTHS.map((v) => `<label><input type="radio" name="width" value="${v}"><span class="num">${v}</span></label>`).join('');
    $('methodTiles').innerHTML = core.METHODS.map((m) => `<label class="t"><input type="radio" name="method" value="${m.id}"><canvas class="crop px" data-method="${m.id}" width="50" height="37" aria-hidden="true"></canvas><span class="n">${m.name}</span><span class="d">${m.desc}</span></label>`).join('');
    $('paletteTiles').innerHTML = core.PALETTES.map((p) => `<label class="t"><input type="radio" name="palette" value="${p.id}"><span class="n">${p.name}</span><span class="sw">${swatchHtml(p.colors)}</span></label>`).join('')
      + `<label class="t add" id="customTile"><input type="radio" name="palette" value="custom"><span class="n">${ic('plus')}Custom</span><span class="sw" id="customSw"></span></label>`
      + '<label class="t wide"><input type="radio" name="palette" value="photo"><span class="n">From this photo</span><span class="sw empty" id="photoSw"></span></label>';
    $('zoomSeg').innerHTML = '<label><input type="radio" name="zoom" value="fit"><span>Fit <span class="num"></span></span></label>'
      + ZOOMS.map((z) => `<label><input type="radio" name="zoom" value="${z}"><span class="num"></span></label>`).join('');
    csheet.innerHTML = core.METHODS.map((m, i) => `<div class="cell" role="radio" aria-checked="false" tabindex="-1" data-method="${m.id}">`
      + `<div class="edge" aria-hidden="true"><span>▸ ${String(i + 1).padStart(2, '0')}</span><span>SAFETY FILM</span></div>`
      + `<canvas class="px" aria-hidden="true"></canvas><div class="cn" aria-hidden="true"><span>${m.name}<em hidden> · chosen</em></span><span class="ms"></span></div>${GREASE}</div>`).join('');
    $('strip').innerHTML = core.SAMPLES.map((x) => `<button class="fr" type="button" data-sample="${x.id}" aria-label="Develop the ${x.name} sample"><canvas width="224" height="168" aria-hidden="true"></canvas><span aria-hidden="true">${x.name}</span></button>`).join('');
    for (const b of $('strip').children) putImage(b.querySelector('canvas'), core.makeSample(b.dataset.sample, 224, 168), 224, 168);
  }

  function paintRange(el) {
    el.style.setProperty('--p', `${((el.value - el.min) / (el.max - el.min)) * 100}%`);
    const text = el.id === 'strength' ? `${el.value}%` : sign(+el.value);
    $(`${el.id}-out`).textContent = text;
    el.setAttribute('aria-valuetext', text);
  }
  function paintCustom() {
    const box = $('swatches');
    if (box.children.length !== s.custom.length) box.innerHTML = s.custom.map((_, i) => `<input type="color" data-i="${i}" aria-label="Colour ${i + 1}">`).join('');
    [...box.children].forEach((el, i) => { if (el.value !== s.custom[i]) el.value = s.custom[i]; });
    $('swCount').textContent = s.custom.length;
    $('swAdd').disabled = s.custom.length >= 32;
    $('swRemove').disabled = s.custom.length <= 2;
    $('customSw').innerHTML = swatchHtml(s.custom);
  }
  function paintPhotoTile() {
    const el = $('photoSw');
    el.classList.toggle('empty', !photoPal);
    el.innerHTML = photoPal ? swatchHtml(photoPal.map(core.rgbToHex)) : '';
  }
  function setEditing(on) {
    ui.editing = on;
    syncEditor();
  }
  function syncEditor() {
    const show = s.palette === 'custom' && (!isPhone() || ui.editing);
    $('palEditor').hidden = !show;
    $('editCustom').hidden = !(isPhone() && s.palette === 'custom' && !ui.editing);
    $('sec-palette').classList.toggle('pal-editing', show && isPhone());
  }
  function updateReadout() {
    const el = $('readout');
    if (!photo) { el.textContent = 'Dots across the print; height follows the photo.'; return; }
    el.innerHTML = `${num(times(photo.w0, photo.h0))} photo → <b>${times(...printDims())}</b> print`;
  }

  /** Put every control in step with the settings (after undo, a new photo or any change). */
  function syncControls() {
    const max = photo?.w ?? Infinity;
    for (const r of document.getElementsByName('width')) { r.checked = +r.value === s.width; r.disabled = +r.value > max; }
    const wn = $('widthNum');
    wn.value = s.width;
    wn.max = Number.isFinite(max) ? max : MAX_WORK;
    const reason = $('widthReason');
    reason.hidden = !photo || WIDTHS.every((v) => v <= max);
    if (photo) reason.textContent = photo.w0 > photo.w ? `The working copy is ${photo.w} px wide.` : `Photo is ${photo.w0} px wide.`;
    check('method', s.method);
    check('palette', s.palette);
    check('algo', s.photoAlgo);
    check('match', s.perceptual ? 'perceptual' : 'rgb');
    $('strengthRow').hidden = s.method === 'threshold';
    for (const key of ['strength', 'brightness', 'contrast', 'midtones']) { $(key).value = s[key]; paintRange($(key)); }
    $('expReset').hidden = !s.brightness && !s.contrast && !s.midtones;
    $('photoPalRow').hidden = s.palette !== 'photo';
    $('kOut').value = s.photoK;
    $('kMinus').disabled = s.photoK <= 2;
    $('kPlus').disabled = s.photoK >= 32;
    paintCustom();
    syncEditor();
    $('optLinear').checked = s.linear;
    $('optSerp').checked = s.serpentine;
    const ordered = core.isOrdered(s.method), diffusion = core.isDiffusion(s.method);
    $('matchSet').disabled = ordered;
    $('matchRow').classList.toggle('off', ordered);
    $('matchWhy').textContent = ordered ? 'Ordered methods always match in the working space.' : 'how the nearest colour is chosen';
    $('optSerp').disabled = !diffusion;
    $('serpRow').classList.toggle('off', !diffusion);
    $('serpWhy').textContent = diffusion ? 'reduces diagonal streaks' : 'Only for Floyd–Steinberg and Atkinson.';
    if (frames) markChosen();
    syncMethodDesc();
    syncUndo();
    updateReadout();
    fade();
  }

  /* throttled live preview while a slider moves: about 10 renders a second, or none with reduced motion */
  let liveT = 0, liveAt = 0;
  function live() {
    if (motionMQ.matches) return;
    clearTimeout(liveT);
    liveT = setTimeout(() => { liveAt = performance.now(); request(); }, Math.max(0, 100 - (performance.now() - liveAt)));
  }
  /** After any committed change: record it, update the controls, develop. */
  function changed() {
    const had = document.activeElement;
    clearTimeout(liveT);
    commit();
    syncControls();
    request();
    keepFocus(had);
  }

  panel.addEventListener('input', (e) => {
    const t = e.target;
    if (t.type === 'range') {
      s[t.dataset.key] = +t.value;
      paintRange(t);
      $('expReset').hidden = !s.brightness && !s.contrast && !s.midtones;
      live();
    } else if (t.type === 'color') {
      s.custom = s.custom.with(+t.dataset.i, t.value);
      $('customSw').innerHTML = swatchHtml(s.custom);
      live();
    }
  });
  panel.addEventListener('change', (e) => {
    const t = e.target;
    if (t.type === 'range') s[t.dataset.key] = +t.value;
    else if (t.name === 'width') s.width = +t.value;
    else if (t.id === 'widthNum') {
      const v = Math.round(+t.value), max = photo?.w ?? MAX_WORK;
      if (Number.isFinite(v) && v > 0) s.width = Math.min(max, Math.max(Math.min(16, max), v));
    } else if (t.name === 'method') s.method = t.value;
    else if (t.name === 'palette') { s.palette = t.value; if (t.value !== 'custom') ui.editing = false; }
    else if (t.name === 'algo') s.photoAlgo = t.value;
    else if (t.name === 'match') s.perceptual = t.value === 'perceptual';
    else if (t.type === 'checkbox' && t.dataset.key) s[t.dataset.key] = t.checked;
    else if (t.type === 'color') s.custom = s.custom.with(+t.dataset.i, t.value);
    else return;
    changed();
  });
  panel.addEventListener('dblclick', (e) => {
    const t = e.target;
    if (t.type !== 'range') return;
    s[t.dataset.key] = t.dataset.key === 'strength' ? 100 : 0;
    changed();
  });
  $('expReset').addEventListener('click', () => {
    s.brightness = s.contrast = s.midtones = 0;
    changed();
    $('brightness').focus();
  });
  $('kMinus').addEventListener('click', () => { s.photoK = Math.max(2, s.photoK - 1); changed(); });
  $('kPlus').addEventListener('click', () => { s.photoK = Math.min(32, s.photoK + 1); changed(); });
  $('editPhotoPal').addEventListener('click', () => {
    if (!photoPal || photoPal.length < 2) return;
    s.custom = photoPal.map(core.rgbToHex).slice(0, 32);
    s.palette = 'custom';
    ui.editing = true;
    changed();
    $('swatches').querySelector('input')?.focus();
  });
  $('edBack').addEventListener('click', () => { setEditing(false); $('editCustom').focus(); });
  $('editCustom').addEventListener('click', () => { setEditing(true); $('swatches').querySelector('input')?.focus(); });
  $('swAdd').addEventListener('click', () => { if (s.custom.length < 32) { s.custom = [...s.custom, '#808080']; changed(); } });
  $('swRemove').addEventListener('click', () => { if (s.custom.length > 2) { s.custom = s.custom.slice(0, -1); changed(); } });
  $('hexApply').addEventListener('click', () => {
    const text = $('hexIn').value, list = core.parseHexList(text);
    // Q12: 3- and 8-digit codes are named, never expanded or cut down; the valid codes are still used
    const bad = [...new Set(text.match(/#(?:[0-9a-f]{8}|[0-9a-f]{3})(?![0-9a-f])/gi))];
    const named = bad.length > 4 ? [...bad.slice(0, 3), `${bad.length - 3} more`] : bad;
    const why = bad.length ? ` ${new Intl.ListFormat('en-GB').format(named)} ${bad.length === 1 ? "isn't a 6-digit colour code" : "aren't 6-digit colour codes"}.` : '';
    if (list.length < 2) { $('hexMsg').textContent = `Found ${list.length} colour${list.length === 1 ? '' : 's'}. A palette needs at least 2.${why}`; return; }
    s.custom = list.slice(0, 32);
    s.palette = 'custom';
    $('hexMsg').textContent = `${list.length > 32 ? `Kept the first 32 of ${list.length} colours.` : `Using ${list.length} colours.`}${why}`;
    changed();
  });

  $('viewSet').addEventListener('change', (e) => setView(e.target.value));
  $('zoomSeg').addEventListener('change', (e) => setZoom(e.target.value === 'fit' ? 'fit' : +e.target.value));
  $('sheetModeSeg').addEventListener('change', (e) => { ui.sheetMode = e.target.value; drawSheet(); });
  $('cmp').addEventListener('change', (e) => setCompare(e.target.checked));
  $('cmpPh').addEventListener('click', () => setCompare(!ui.compare));
  $('fitPh').addEventListener('click', () => setZoom(nextZoom()));
  $('undo').addEventListener('click', undo);
  $('undoPh').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);
  divider.addEventListener('input', () => setSplit(+divider.value));
  divider.addEventListener('keydown', (e) => {
    const step = { PageUp: 10, PageDown: -10 }[e.key];
    if (step) { e.preventDefault(); setSplit(ui.split + step); }
  });

  csheet.addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (cell) { choose(cell.dataset.method); cell.focus(); }
  });
  csheet.addEventListener('dblclick', (e) => { if (e.target.closest('.cell')) openInPreview(); });
  csheet.addEventListener('keydown', (e) => {
    const cells = [...csheet.children], i = cells.findIndex((c) => c.dataset.method === s.method), cols = +csheet.style.getPropertyValue('--cols') || 3;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key];
    if (step) {
      e.preventDefault();
      const next = cells[(i + step + cells.length) % cells.length];
      choose(next.dataset.method);
      next.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      openInPreview();
    }
  });

  /* ---------------- opening photos ---------------- */

  const IMAGE_EXT = /\.(jpe?g|jfif|png|apng|gif|webp|avif|bmp|ico|svg|heic|heif|tiff?)$/i;

  /** D16: width × height from a PNG IHDR or a JPEG SOF header, or 0 when the file has neither. */
  async function headerPixels(file) {
    const b = await file.slice(0, 1 << 20).arrayBuffer().catch(() => new ArrayBuffer(0)), v = new DataView(b), n = b.byteLength;
    if (n >= 24 && v.getUint32(0) === 0x89504e47 && v.getUint32(12) === 0x49484452) return v.getUint32(16) * v.getUint32(20);
    if (n < 4 || v.getUint16(0) !== 0xffd8) return 0;
    for (let i = 2; i + 9 <= n && v.getUint8(i) === 0xff;) { // JPEG: walk the segments to the frame header
      const m = v.getUint8(i + 1);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return v.getUint16(i + 5) * v.getUint16(i + 7); // SOF0–SOF15: height, width
      if (m === 0xda || m === 0xd9) return 0; // the scan or the end, and no frame header before it
      i += m === 0xff ? 1 : m === 0x01 || (m >= 0xd0 && m <= 0xd8) ? 2 : 2 + v.getUint16(i + 2);
    }
    return 0; // ponytail: PNG and JPEG headers in the first 1 MB only (D16); WebP or AVIF when one is needed
  }
  /** D16: a failed decode is put down to size when the file is over 40 MB, the decoder ran out of room, or its header gives more than 100 MP. */
  const tooLarge = async (file, err) => err?.name === 'RangeError' || file.size > 40e6 || (await headerPixels(file)) > 1e8;

  /**
   * Decode to a working copy of at most 2048 on the long side; never a full-size canvas or bitmap.
   * The <img> reads the size from the header (onSize) and decodes off the main thread. A photo over 2048 is then
   * reduced by createImageBitmap(file), which decodes and resizes the file itself: only Chrome's final resize runs here.
   */
  async function decodeFile(file, onSize) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await new Promise((ok, fail) => { img.onload = ok; img.onerror = fail; }); // the header is read: the size, no pixels yet
      const w0 = img.naturalWidth, h0 = img.naturalHeight;
      if (!w0 || !h0) throw new Error('no size');
      onSize(w0, h0);
      // The whole file decodes, off the main thread: the only check for a photo drawn as it is (≤ 2048). ponytail: a
      // bigger one is decoded twice (this, then createImageBitmap; about 70 ms off-thread at 48 MP, and Chrome skips this
      // decode for images too big for its cache); skip it for those if the time or memory starts to matter.
      await img.decode();
      const sc = Math.min(1, MAX_WORK / Math.max(w0, h0)), w = Math.max(1, Math.round(w0 * sc)), h = Math.max(1, Math.round(h0 * sc));
      const src = sc < 1 ? await createImageBitmap(file, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' }).catch(async (err) => {
        // a raster: the <img> below would decode it whole on this thread. createImageBitmap refuses every SVG blob, and
        // the <img> has already decoded this one, so an SVG is never "too large"
        if (!/svg/.test(file.type) && !/\.svg$/i.test(file.name) && await tooLarge(file, err)) throw err;
        return img; // a format only <img> decodes (SVG): drawn at the working size below
      }) : img;
      await new Promise((r) => setTimeout(r)); // the resize was one long task: draw and hand over in the next ones
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#ffffff'; // transparent areas print as white paper
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, 0, 0, w, h);
      src.close?.();
      return { cv, w, h, w0, h0 };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  let openSeq = 0;
  /**
   * Run an open (file, paste or sample) with the indeterminate "Opening photo…" state; size if it is known already.
   * task gets latest(): false once a newer open has started, so a slow decode never replaces it.
   */
  async function opening(name, task, size = null) {
    const my = ++openSeq, latest = () => my === openSeq;
    $('dropErr').hidden = true;
    Object.assign(busy, { name, size, decoding: true });
    setBusy('opening');
    try {
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); // paint "Opening photo…" and the dimmed print first
      await task(latest);
    } finally {
      if (latest()) {
        busy.decoding = false;
        // the first photo keeps "Opening photo…" until its first print arrives
        if (busy.kind === 'opening' && (result || !photo)) setBusy('');
      }
    }
  }
  function openFile(file) {
    if (!file) return;
    if (!(file.type?.startsWith('image/') || IMAGE_EXT.test(file.name))) { openError(file, 'type'); return; }
    return opening(file.name, async (latest) => {
      try {
        const decoded = await decodeFile(file, (w, h) => { if (latest()) { busy.size = [w, h]; updateStatus(); } });
        if (latest()) loadPhoto({ name: file.name, ...decoded });
      } catch (err) {
        const why = (await tooLarge(file, err)) ? 'big' : 'decode';
        if (latest()) openError(file, why);
      }
    });
  }
  function loadSample(id) {
    const x = core.SAMPLES.find((v) => v.id === id), w = 1024, h = 768;
    return opening(`${x.name} sample`, (latest) => {
      if (!latest()) return;
      const cv = document.createElement('canvas');
      putImage(cv, core.makeSample(id, w, h), w, h);
      loadPhoto({ name: `${x.name} (sample)`, base: id, cv, w, h, w0: w, h0: h });
    }, [w, h]);
  }
  function loadPhoto({ name, base, cv, w, h, w0, h0 }) {
    const rgba = cv.getContext('2d').getImageData(0, 0, w, h).data;
    photo = { name, w, h, w0, h0, base: base ?? (name.replace(/\.[^.]+$/, '').trim() || 'print') };
    photoId = ++seq;
    worker.postMessage({ type: 'photo', id: photoId, w, h, w0, h0, rgba: rgba.buffer }, [rgba.buffer]);
    job.key = '';
    frames = null;
    photoPal = null;
    paintPhotoTile();
    clampWidth();
    drawThumb(cv);
    const pn = $('pName'), cps = [...name], cut = Math.max(0, cps.length - 8); // by code point: never half an emoji
    pn.title = name;
    pn.querySelector('.a').textContent = cps.slice(0, cut).join('');
    pn.querySelector('.b').textContent = cps.slice(cut).join('');
    $('pDims').textContent = `${times(w0, h0)} px`;
    $('pWork').textContent = `worked at ${w}×${h}`;
    $('pWork').hidden = w === w0 && h === h0;
    $('photoHint').hidden = true;
    $('photoCard').hidden = false;
    $('replaceName').textContent = name;
    app.dataset.state = 'ready';
    $('viewSet').disabled = false;
    setInert();
    syncControls();
    syncView();
    hist.cur = JSON.stringify(s); // a width clamp for this photo is not an undo step
    request();
    if (!focusable(document.activeElement)) (isPhone() ? $('openIcon') : $('changeBtn')).focus();
  }
  function drawThumb(src) {
    const t = $('thumb'), ctx = t.getContext('2d'), sc = Math.min(t.width / src.width, t.height / src.height), w = src.width * sc, h = src.height * sc;
    ctx.clearRect(0, 0, t.width, t.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, (t.width - w) / 2, (t.height - h) / 2, w, h);
  }
  function setInert() {
    for (const sec of panel.querySelectorAll('.sec:not(#sec-photo)')) sec.inert = !photo;
    // With no photo the panel scrolls content that is all inert (board D2), so the panel itself is the Tab stop that
    // lets a keyboard scroll it (WCAG 2.1.1). Its ring: .app::after in app.css.
    if (photo) panel.removeAttribute('tabindex'); else panel.tabIndex = 0;
    dock.inert = !photo || ui.sheetOpen;
    for (const b of expBtns) b.disabled = !result;
  }

  /** Errors name the file, the cause and what to do. Before a photo they sit in the drop zone; after, they are toasts. */
  function openError(file, why) {
    const name = file.name || 'the pasted image', heic = /\.(heic|heif)$/i.test(name) || /hei[cf]/i.test(file.type ?? '');
    const formats = 'Try a JPG, PNG, GIF, WebP, AVIF or BMP.';
    if (heic) showError(`Couldn't read “${name}”.`, `This browser can't open HEIC photos. ${formats}`);
    else if (why === 'type') showError(`Couldn't read “${name}”.`, `It isn't a photo. ${formats}`);
    else if (why === 'big') showError(`Couldn't open ${name}.`, "It's too large for this browser to decode. Try a smaller copy or a screenshot of it.");
    else showError(`Couldn't read “${name}”.`, `The file may be damaged, or this browser can't open its format. ${formats}`);
  }
  function showError(lead, rest) {
    const html = `<b>${esc(lead)}</b> ${esc(rest)}`;
    if (photo) { toast('err', html); return; }
    const box = $('dropErr');
    box.querySelector('p').innerHTML = html;
    box.hidden = false;
  }
  $('dropErr').querySelector('button').addEventListener('click', () => { $('dropErr').hidden = true; $('dropOpen').focus(); });

  const openPicker = () => fileInput.click();
  for (const id of ['openBtn', 'openIcon', 'changeBtn', 'dropOpen']) $(id).addEventListener('click', openPicker);
  fileInput.addEventListener('change', () => {
    const f = fileInput.files[0];
    fileInput.value = '';
    openFile(f);
  });
  $('strip').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sample]');
    if (b) loadSample(b.dataset.sample);
  });

  const pasted = (blob, type) => new File([blob], `pasted.${(type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/\+.*/, '')}`, { type });
  document.addEventListener('paste', (e) => {
    if (isTextField(e.target)) return;
    const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
    if (f) { e.preventDefault(); openFile(pasted(f, f.type)); }
  });
  $('dropPaste').hidden = !navigator.clipboard?.read;
  $('dropPaste').addEventListener('click', async () => {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) { openFile(pasted(await item.getType(type), type)); return; }
      }
      showError('The clipboard has no image.', 'Copy a photo first, then paste.');
    } catch {
      showError("Couldn't read the clipboard.", 'Allow clipboard access for this page, or press Ctrl+V.');
    }
  });

  // Drag and drop anywhere; over a loaded photo it shows "Drop to replace".
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  const showDrop = (on) => {
    $('replace').hidden = !(on && photo);
    $('drop').classList.toggle('over', on && !photo);
  };
  addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; showDrop(true); });
  addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; showDrop(false); } });
  addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    showDrop(false);
    openFile(e.dataTransfer.files[0]);
  });

  /* ---------------- export ---------------- */

  const exp = { scale: 4, blob: null, id: 0, w: 0, h: 0, opener: null, restore: true };
  const saveLabel = (state) => (state === 'saved' ? `${ic('check')}Saved` : state === 'shared' ? `${ic('check')}Done`
    : isPhone() ? `${ic('share')}Save or share PNG` : `${ic('down')}Save PNG`);

  function openExport(opener) {
    if (exportDlg.open) { exportDlg.close(); return; }
    if (!result || busy.kind) return;
    exp.opener = opener;
    exp.restore = true;
    buildScales();
    $('fname').value = `${photo.base}-dithered`;
    $('saveBtn').classList.remove('done');
    $('saveBtn').innerHTML = saveLabel('idle');
    if (isPhone()) {
      exportDlg.className = 'exp as-sheet';
      exportDlg.showModal();
      opener.setAttribute('aria-expanded', 'true');
    } else {
      // board D4: right edge on the button's, top 9 px under the header, so the arrow's tip meets the header's edge
      const r = opener.getBoundingClientRect(), right = Math.max(12, innerWidth - r.right);
      exportDlg.className = 'exp as-pop';
      exportDlg.style.setProperty('--top', `${opener.closest('.hdr').getBoundingClientRect().bottom + 9}px`);
      exportDlg.style.setProperty('--right', `${right}px`);
      exportDlg.style.setProperty('--arrow', `${Math.max(16, innerWidth - right - (r.left + r.width / 2) - 9)}px`);
      exportDlg.show();
      opener.setAttribute('aria-expanded', 'true');
    }
    exportDlg.querySelector('input[name=scale]:checked')?.focus();
    encode();
  }
  /** What an export was made from: the photo and every setting. */
  const exportSig = () => `${photoId}|${JSON.stringify(jobSettings())}`;
  /** Close the export popover or sheet; focus goes back to its button only if it was inside. */
  function closeExport() {
    exp.restore = exportDlg.contains(document.activeElement);
    exportDlg.close();
  }
  function buildScales() {
    const { w, h } = result, ok = (k) => w * k * h * k <= MAX_PX;
    if (!ok(exp.scale)) exp.scale = [...SCALES].reverse().find(ok) ?? 1;
    $('scaleSeg').innerHTML = SCALES.map((k) => `<label><input type="radio" name="scale" value="${k}"${k === exp.scale ? ' checked' : ''}${ok(k) ? '' : ' disabled'}`
      + ` aria-label="×${k}, ${ok(k) ? `${times(w * k, h * k)} pixels` : 'too big for this device'}"><span class="num">×${k}</span></label>`).join('');
    $('scaleWhy').hidden = SCALES.every(ok);
    paintScaleOut();
  }
  function paintScaleOut() {
    const { w, h } = result;
    $('scaleOut').innerHTML = SCALES.map((k) => `<span class="${k === exp.scale ? 'on' : ''}">${w * k * h * k <= MAX_PX ? `${w * k}×${h * k}` : 'too big'}</span>`).join('');
  }
  /** Encode now, so the size shown is the real file size. */
  async function encode() {
    const id = ++seq, colours = result.palette.length;
    Object.assign(exp, { id, blob: null, sig: exportSig() });
    $('expInfo').innerHTML = `${num(colours)} colours · ${core.bitDepth(colours)}-bit indexed PNG · <span class="dim">measuring…</span>`;
    $('saveBtn').disabled = $('copyBtn').disabled = true;
    const m = await new Promise((res) => {
      pendingExports.clear(); // older exports are cancelled in the worker and never answer
      pendingExports.set(id, res);
      worker.postMessage({ type: 'export', id, s: jobSettings(), scale: exp.scale });
    });
    if (exp.id !== id) return;
    if (m.type === 'error') { $('expInfo').textContent = `Couldn't make the PNG: ${m.message}`; return; }
    Object.assign(exp, { blob: m.blob, w: m.w, h: m.h });
    $('expInfo').innerHTML = `${num(m.colours)} colours · ${m.depth}-bit indexed PNG · <b>${fmtBytes(m.blob.size)}</b>`;
    $('saveBtn').disabled = $('copyBtn').disabled = false;
  }
  /** Q7: reserved, control (C0, C1) and bidi characters become "-" (one per run, hyphens included); drop a typed ".png"
   *  (spaces or dots may follow it); trim spaces and dots; at most 120 code points; "print" if nothing is left. The caller
   *  adds ".png". */
  const cleanName = (v) => [...v.replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\p{Cs}-]+/gu, '-')
    .replace(/\.png[\s.]*$/i, '').replace(/^[\s.]+|[\s.]+$/g, '')].slice(0, 120).join('') || 'print';
  function flash(btn, html, restore) {
    btn.classList.add('done');
    btn.innerHTML = html;
    clearTimeout(btn.flashT);
    btn.flashT = setTimeout(() => { btn.classList.remove('done'); btn.innerHTML = restore; }, 2000);
  }
  async function save() {
    if (!exp.blob) return;
    const name = `${cleanName($('fname').value)}.png`, blob = exp.blob, saveBtn = $('saveBtn');
    if (isPhone() && navigator.canShare) {
      const file = new File([blob], name, { type: 'image/png' });
      if (navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file] });
          flash(saveBtn, saveLabel('shared'), saveLabel('idle')); // "Done", not "Saved": it may have gone to another app
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    flash(saveBtn, saveLabel('saved'), saveLabel('idle'));
    toast('ok', `<b>Saved</b> ${esc(name)} · ${num(times(exp.w, exp.h))} · ${num(fmtBytes(blob.size))}`);
  }

  for (const b of expBtns) b.addEventListener('click', () => openExport(b));
  $('scaleSeg').addEventListener('change', (e) => { exp.scale = +e.target.value; paintScaleOut(); encode(); });
  $('saveBtn').addEventListener('click', save);
  $('fname').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
  $('expClose').addEventListener('click', () => exportDlg.close());
  $('copyBtn').hidden = typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write;
  $('copyBtn').addEventListener('click', async () => {
    if (!exp.blob) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': exp.blob })]);
      flash($('copyBtn'), `${ic('check')}Copied`, `${ic('clip')}Copy image`);
    } catch {
      toast('err', "<b>Couldn't copy the image.</b> This browser blocked clipboard access. Save the PNG instead.");
    }
  });
  exportDlg.addEventListener('close', () => {
    exp.id = 0;
    exp.opener?.setAttribute('aria-expanded', 'false');
    if (exp.restore) (focusable(exp.opener) ? exp.opener : expBtns.find(focusable))?.focus();
  });
  document.addEventListener('focusin', (e) => { // desktop popover: focus anywhere but the popover or its button closes it
    if (!exportDlg.open || exportDlg.matches(':modal') || exportDlg.contains(e.target) || e.target === exp.opener) return;
    exp.restore = false;
    exportDlg.close();
  });
  const outside = (dlg, e) => { const r = dlg.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
  exportDlg.addEventListener('click', (e) => { if (e.target === exportDlg && outside(exportDlg, e)) exportDlg.close(); }); // phone backdrop
  document.addEventListener('pointerdown', (e) => { // desktop popover: light dismiss
    if (!exportDlg.open || exportDlg.matches(':modal') || exportDlg.contains(e.target) || e.target.closest?.('.exp-btn')) return;
    exp.restore = false;
    exportDlg.close();
  }, true);

  /* ---------------- toasts and help ---------------- */

  function toast(kind, html) {
    const t = document.createElement('div');
    t.className = `toast ${kind}`;
    t.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    t.innerHTML = `${ic(kind === 'err' ? 'alert' : 'check')}<p>${html}</p><button class="x" type="button" aria-label="Dismiss">${ic('x')}</button>`;
    const returnTo = document.activeElement;
    t.querySelector('.x').addEventListener('click', () => {
      const next = (t.nextElementSibling ?? t.previousElementSibling)?.querySelector('.x');
      t.remove();
      [returnTo, next, ...expBtns, $('openBtn'), $('openIcon')].find(focusable)?.focus();
    });
    $('toasts').append(t);
    if (kind !== 'err') { // errors stay until dismissed; a success toast leaves after 5 s, but not while it has focus
      announce(t.querySelector('p').textContent);
      const leave = () => (t.contains(document.activeElement) ? setTimeout(leave, 1000) : t.remove());
      setTimeout(leave, 5000);
    }
  }
  $('helpBtn').addEventListener('click', () => helpDlg.showModal());
  helpDlg.addEventListener('click', (e) => { if (e.target.closest('[data-close]') || (e.target === helpDlg && outside(helpDlg, e))) helpDlg.close(); });

  /* ---------------- phone: sheets and gestures ---------------- */

  function openSheet(tab, opener) {
    ui.sheetOpen = true;
    ui.opener = opener;
    app.classList.add('sheet-open');
    setInert();
    setTab(tab);
    $(`tab-${tab}`).focus();
  }
  function closeSheet() {
    if (!ui.sheetOpen) return;
    ui.sheetOpen = false;
    ui.editing = false;
    app.classList.remove('sheet-open');
    setInert();
    syncEditor();
    ui.opener?.focus();
    request();
  }
  function setTab(tab) {
    ui.tab = tab;
    for (const t of panel.querySelectorAll('[role=tab]')) {
      const on = t.dataset.tab === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    }
    for (const sec of panel.querySelectorAll('.sec[data-tab]')) sec.classList.toggle('active', sec.dataset.tab === tab);
    panel.scrollTop = 0;
    request();
    if (tab === 'method') drawCrops();
  }
  dock.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) openSheet(b.dataset.tab, b); });
  $('sheetDone').addEventListener('click', closeSheet);
  const tablist = panel.querySelector('[role=tablist]');
  tablist.addEventListener('click', (e) => { const t = e.target.closest('[role=tab]'); if (t) setTab(t.dataset.tab); });
  tablist.addEventListener('keydown', (e) => {
    const tabs = [...tablist.children], i = tabs.findIndex((t) => t.dataset.tab === ui.tab);
    const j = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (j === undefined) return;
    e.preventDefault();
    const t = tabs[(j + tabs.length) % tabs.length];
    setTab(t.dataset.tab);
    t.focus();
  });

  /* Touch on the phone easel (Q3). Compare on: a tap moves the divider there, a drag that starts on its line or knob
     moves it, a drag elsewhere pans. Compare off: press and hold shows the original. Both: pinch zooms, and a double-tap
     toggles Fit / 100% and leaves the divider alone, so a single tap acts only once the double-tap window has passed. */
  const g = { pts: new Map(), mode: '', hold: 0, tap: 0, lastTap: -Infinity, dist: 1, z: 1 };
  const unhold = () => easel.classList.remove('hold');
  well.addEventListener('pointerdown', (e) => {
    if (!isPhone() || e.pointerType === 'mouse' || !result || easel.hidden) return;
    well.setPointerCapture?.(e.pointerId);
    g.pts.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: e.timeStamp });
    clearTimeout(g.hold);
    if (g.pts.size === 2) {
      unhold();
      const [a, b] = g.pts.values();
      Object.assign(g, { mode: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: ui.k / dpr() });
      return;
    }
    if (g.pts.size > 2) return;
    const r = easel.getBoundingClientRect(), sx = r.left + (r.width * ui.split) / 100;
    g.mode = ui.compare && Math.abs(e.clientX - sx) <= 24 && e.clientY >= r.top - 8 && e.clientY <= r.bottom + 8 ? 'divider' : 'pan';
    if (!ui.compare) g.hold = setTimeout(() => { if (g.mode === 'pan' && g.pts.size === 1) { g.mode = 'hold'; easel.classList.add('hold'); } }, 450);
  });
  well.addEventListener('pointermove', (e) => {
    const p = g.pts.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    p.far ||= Math.hypot(e.clientX - p.x0, e.clientY - p.y0) >= 10; // no longer a tap
    if (g.mode === 'pinch' && g.pts.size === 2) {
      const [a, b] = g.pts.values();
      setZoom(g.z * (Math.hypot(a.x - b.x, a.y - b.y) / g.dist), (a.x + b.x) / 2, (a.y + b.y) / 2);
    } else if (g.mode === 'divider' && p.far) { // a tap on the line stays a tap
      clearTimeout(g.tap); // a tap still in its double-tap window must not undo this drag
      const r = easel.getBoundingClientRect();
      setSplit(((e.clientX - r.left) / r.width) * 100);
    } else if (g.mode === 'pan') {
      if (p.far) clearTimeout(g.hold);
      well.scrollLeft -= dx;
      well.scrollTop -= dy;
    }
  });
  const pointerEnd = (e) => {
    const p = g.pts.get(e.pointerId);
    if (!p) return;
    g.pts.delete(e.pointerId);
    clearTimeout(g.hold);
    if (g.mode === 'hold') unhold();
    const tap = e.type === 'pointerup' && (g.mode === 'pan' || g.mode === 'divider') && !p.far && e.timeStamp - p.t0 < 300 && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < 10;
    if (tap && e.timeStamp - g.lastTap < 350) { clearTimeout(g.tap); g.lastTap = -Infinity; setZoom(ui.zoom === 'fit' ? 1 : 'fit', e.clientX, e.clientY); }
    else if (tap) {
      const r = easel.getBoundingClientRect(), f = (e.clientX - r.left) / r.width, on = ui.compare && f >= 0 && f <= 1 && e.clientY >= r.top && e.clientY <= r.bottom;
      g.lastTap = e.timeStamp;
      clearTimeout(g.tap);
      g.tap = setTimeout(() => { g.lastTap = -Infinity; if (on && ui.compare) setSplit(f * 100); }, 350); // no second tap came
    }
    if (!g.pts.size) g.mode = '';
    else if (g.mode === 'pinch') g.mode = 'after'; // wait for the other finger: no jump into a pan
  };
  well.addEventListener('pointerup', pointerEnd);
  well.addEventListener('pointercancel', pointerEnd);

  /* ---------------- keys ---------------- */

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
    if (mod && key === 'o') { e.preventDefault(); openPicker(); return; }
    if (mod && (key === 'z' || key === 'y') && !isTextField(e.target) && !e.altKey) {
      e.preventDefault();
      if (key === 'y' || e.shiftKey) redo(); else undo();
      return;
    }
    if (e.key === 'Escape') {
      if (exportDlg.open && !exportDlg.matches(':modal')) { e.preventDefault(); exportDlg.close(); }
      else if (ui.sheetOpen && !document.querySelector('dialog[open]')) { e.preventDefault(); closeSheet(); }
    }
  });

  /* ---------------- layout ---------------- */

  const fade = () => panel.classList.toggle('more', !isPhone() && panel.scrollTop + panel.clientHeight < panel.scrollHeight - 4);
  panel.addEventListener('scroll', fade, { passive: true });
  $('fine').addEventListener('toggle', fade);

  /** Desktop ↔ phone: the panel's sections become tab panels of the bottom sheet. */
  function applyLayout() {
    const phone = isPhone(), had = document.activeElement;
    for (const sec of panel.querySelectorAll('.sec[data-tab]')) {
      if (phone) { sec.setAttribute('role', 'tabpanel'); sec.setAttribute('aria-labelledby', `tab-${sec.dataset.tab}`); }
      else { sec.removeAttribute('role'); sec.removeAttribute('aria-labelledby'); }
    }
    if (!phone) { ui.sheetOpen = false; app.classList.remove('sheet-open'); }
    if (exportDlg.open) exportDlg.close();
    setInert();
    syncControls();
    syncView();
    request();
    keepFocus(had); // a phone tab or dock button is gone on desktop; the closed sheet hides the panel on a phone
  }
  phoneMQ.addEventListener('change', applyLayout);
  new ResizeObserver(() => { layoutEasel(); drawSheet(); fade(); }).observe(well);
  // a scroll moves the print or the frames off the device-pixel grid: put them back (onGrid).
  // ponytail: under device emulation at 125%/150% Chrome can put the well's scrolled content on its own layer half a
  // device px off, so a print zoomed past the well may still resample at some scroll offsets (real screens are exact);
  // nudging the well itself by the same rule fixes that if emulated scrolling ever matters.
  well.addEventListener('scroll', () => { if (!easel.hidden) onGrid([easel]); else if (!csheet.hidden) onGrid(sheetCanvases()); }, { passive: true });
  const cropsOnGrid = () => { if (isPhone() && frames && ui.tab === 'method') onGrid(cropCanvases()); };
  panel.addEventListener('scroll', cropsOnGrid, { passive: true });
  panel.addEventListener('transitionend', (e) => { if (e.target === panel) cropsOnGrid(); }); // the sheet came to rest
  (function watchDpr() { // browser zoom or a move to another screen changes device pixels per CSS pixel
    matchMedia(`(resolution: ${dpr()}dppx)`).addEventListener('change', () => { layoutEasel(); drawSheet(); drawCrops(); updateStatus(); watchDpr(); }, { once: true });
  })();

  /* ---------------- start ---------------- */

  buildControls();
  hist.cur = JSON.stringify(s);
  setCompare(false);
  setSplit(50);
  setTab('width');
  applyLayout();
  paintPhotoTile();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => { /* offline copy unavailable; the app still runs */ });
})();
