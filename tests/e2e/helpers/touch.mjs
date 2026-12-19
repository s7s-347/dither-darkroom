// Touch input through CDP Input.dispatchTouchEvent (the context needs hasTouch: true), for the phone gestures
// (UI-068, UI-069, VIS-049 and others). Coordinates are CSS pixels in the viewport.
//
//   const t = await touch(page);
//   await t.tap(x, y);  await t.doubleTap(x, y, 120);  await t.drag([x0, y0], [x1, y1], 10);
//   await t.pinch([cx, cy], 50, 100, 10);  await t.hold(x, y, 700);
//
// Waits between events use real time on purpose: the app reads event timeStamps (double-tap window, hold).

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function touch(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const pt = (x, y, id = 0) => ({ x, y, id, radiusX: 1, radiusY: 1, force: 1 });
  const api = {
    cdp,
    async down(x, y, id = 0) { await send('touchStart', [pt(x, y, id)]); },
    async move(x, y, id = 0) { await send('touchMove', [pt(x, y, id)]); },
    async up() { await send('touchEnd', []); },
    async tap(x, y) { await api.down(x, y); await sleep(30); await api.up(); },
    async doubleTap(x, y, gap = 120) { await api.tap(x, y); await sleep(gap); await api.tap(x, y); },
    async hold(x, y, ms = 700) { await api.down(x, y); await sleep(ms); await api.up(); },
    /** One finger from `from` to `to` in `steps` moves. */
    async drag([x0, y0], [x1, y1], steps = 10, stepMs = 16) {
      await api.down(x0, y0);
      for (let i = 1; i <= steps; i++) { await api.move(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps); await sleep(stepMs); }
      await api.up();
    },
    /** Two fingers on a horizontal line through `c`, their distance going from d0 to d1 (each finger ±d/2). */
    async pinch([cx, cy], d0, d1, steps = 10, stepMs = 16) {
      const at = (d) => [pt(cx - d / 2, cy, 0), pt(cx + d / 2, cy, 1)];
      await send('touchStart', at(d0));
      for (let i = 1; i <= steps; i++) { await send('touchMove', at(d0 + ((d1 - d0) * i) / steps)); await sleep(stepMs); }
      await send('touchEnd', []);
    },
  };
  return api;
}
