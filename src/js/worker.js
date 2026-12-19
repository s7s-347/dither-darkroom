/* Dither Darkroom worker: holds the photo and runs every slow job off the main thread.
 *
 * app.js builds the worker from source text (ddCore + ddWorker) into a Blob URL, so it also runs
 * from file://. Like ddCore, ddWorker must not refer to anything outside itself.
 * The newest render or sheet request wins: older jobs stop at their next progress tick.
 */
function ddWorker(core) {
  'use strict';
  const CANCELLED = 'cancelled';
  let photo = null, print = null, samples = null, current = 0, exportCurrent = 0, exported = null;
  const MAX_PX = 16777216; // the same limit the page uses
  const palettes = new Map();
  const post = (m, transfer = []) => self.postMessage(m, transfer);

  /** A progress callback for job id, mapping 0..1 onto from..to. Yields every ~25 ms so newer requests can cancel it. */
  function ticker(id, from = 0, to = 1, extra = {}, live = () => id === current) {
    let last = performance.now();
    return async (f) => {
      if (performance.now() - last < 25) return;
      post({ type: 'progress', id, f: from + (to - from) * f, ...extra });
      await new Promise((r) => setTimeout(r, 0));
      last = performance.now();
      if (!live()) throw CANCELLED;
    };
  }

  /** The photo resized to the print, cached for the last width. The height follows the original photo's aspect ratio. */
  function printSource(width) {
    if (print?.width !== width) {
      const { w, h } = core.printSize(photo.w0, photo.h0, width);
      print = { width, w, h, rgba: core.resize(photo.rgba, photo.w, photo.h, w, h) };
    }
    return print;
  }

  const photoKey = (s) => `${s.photoAlgo}:${s.photoK}`;
  async function photoPalette(s, tick) {
    const key = photoKey(s);
    if (!palettes.has(key)) {
      samples ??= core.samplePixels(photo.rgba, photo.w, photo.h);
      palettes.set(key, s.photoAlgo === 'median' ? core.medianCut(samples, s.photoK) : await core.kmeans(samples, s.photoK, tick));
    }
    return palettes.get(key);
  }

  /** Does this print first need the photo's palette worked out? */
  const needsPalette = (s) => s.palette === 'photo' && !palettes.has(photoKey(s));
  /** Resolve the palette; the photo's own palette first only when the print needs it (progress 0..to, with extra). */
  async function paletteFor(m, to, extra) {
    if (m.s.palette !== 'photo') return m.s.colors;
    return photoPalette(m.s, needsPalette(m.s) ? ticker(m.id, 0, to, extra) : null);
  }
  /** After a print using a fixed palette: work out the photo's palette for its tile, if not known yet. */
  async function sendPhotoPalette(m) {
    if (m.s.palette !== 'photo') post({ type: 'photoPalette', id: m.id, palette: await photoPalette(m.s, ticker(m.id)) });
  }

  const jobs = {
    photo(m) {
      photo = { w: m.w, h: m.h, w0: m.w0 ?? m.w, h0: m.h0 ?? m.h, rgba: new Uint8ClampedArray(m.rgba) }; // w0, h0: the original size
      print = samples = null;
      exportCurrent = m.id; // exports of the old photo stop at their next tick
      palettes.clear();
    },

    async render(m) {
      const from = needsPalette(m.s) ? 0.5 : 0, t0 = performance.now(), src = printSource(m.s.width), pal = await paletteFor(m, from);
      const idx = await core.dither(src.rgba, src.w, src.h, pal, m.s, ticker(m.id, from, 1));
      const rgba = core.toRgba(idx, pal), original = src.rgba.slice();
      post({ type: 'render', id: m.id, w: src.w, h: src.h, rgba, original, palette: pal, ms: performance.now() - t0 }, [rgba.buffer, original.buffer]);
      await sendPhotoPalette(m);
    },

    /** Every method with the same settings: the desktop contact sheet and the phone's method crops. */
    async sheet(m) {
      const base = needsPalette(m.s) ? 0.15 : 0, at = (i) => base + ((1 - base) * i) / 6;
      const t0 = performance.now(), src = printSource(m.s.width), pal = await paletteFor(m, base, { done: 0 }), frames = []; // 0 frames while the palette is worked out
      for (const [i, method] of core.METHODS.entries()) {
        const t = performance.now();
        const idx = await core.dither(src.rgba, src.w, src.h, pal, { ...m.s, method: method.id }, ticker(m.id, at(i), at(i + 1), { done: i }));
        frames.push({ method: method.id, rgba: core.toRgba(idx, pal), ms: performance.now() - t });
      }
      const original = src.rgba.slice();
      post({ type: 'sheet', id: m.id, w: src.w, h: src.h, frames, original, palette: pal, ms: performance.now() - t0 },
        [original.buffer, ...frames.map((f) => f.rgba.buffer)]);
      await sendPhotoPalette(m);
    },

    /** Exports have their own "newest wins" so a preview never cancels one; a scale change only re-encodes. */
    async export(m) {
      exportCurrent = m.id;
      const key = JSON.stringify(m.s), ph = photo; // the photo this export started with, even if a new one arrives mid-dither
      if (exported?.key !== key || exported.photo !== ph) {
        const src = printSource(m.s.width), pal = m.s.palette === 'photo' ? await photoPalette(m.s) : m.s.colors;
        const idx = await core.dither(src.rgba, src.w, src.h, pal, m.s, ticker(m.id, 0, 1, {}, () => m.id === exportCurrent));
        exported = { key, photo: ph, idx, pal, w: src.w, h: src.h };
      }
      const { idx, pal, w, h } = exported;
      if (w * m.scale * h * m.scale > MAX_PX) throw new Error('That scale is over 16.7 MP, too big for this device.');
      const blob = await core.encodePng(idx, w, h, pal, m.scale);
      if (m.id !== exportCurrent) throw CANCELLED;
      post({ type: 'export', id: m.id, blob, w: w * m.scale, h: h * m.scale, colours: pal.length, depth: core.bitDepth(pal.length) });
    },
  };

  self.onmessage = async ({ data: m }) => {
    if (m.type !== 'export') current = m.id;
    try {
      await jobs[m.type](m);
    } catch (err) {
      if (err !== CANCELLED) post({ type: 'error', id: m.id, job: m.type, message: String(err?.message ?? err) });
    }
  };
}
if (typeof module === 'object') module.exports = ddWorker;
