// Spy on (and optionally hold) the page's worker, for deterministic protocol and timing checks
// (WRK-016 to WRK-026, UI-020, UI-051 and others). Install before the first goto:
//
//   await installWorkerSpy(page);
//   await dd.goto();
//   const log = await workerLog(page);                // [{dir:'out'|'in', t, type, id, ...summary}]
//   await holdReplies(page, ['render', 'sheet']);     // replies of these types wait until released
//   await releaseReplies(page);                       // deliver every held reply, in order
//
// Each log entry keeps only small fields (type, id, job, f, done, w, h, ms, scale, s.width, s.method, ...);
// pixel buffers are summarised as their byte length. `t` is performance.now() in the page.

const SPY = () => {
  const RealWorker = window.Worker;
  const log = [];
  const held = [];
  let holdTypes = null;
  // Pixel buffers become their byte length, blobs their size and type; everything else is copied, so a sheet
  // reply's six frames are kept as {method, ms, rgba: {bytes}} rather than as megabytes of pixels.
  const small = (v) => {
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return { bytes: v.byteLength };
    if (v instanceof Blob) return { blob: v.size, type: v.type };
    if (Array.isArray(v)) return v.map(small);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, small(x)]));
    return v;
  };
  const summary = (dir, m) => {
    const e = { dir, t: performance.now() };
    if (!m || typeof m !== 'object') return Object.assign(e, { value: m });
    return Object.assign(e, small(m));
  };
  window.__spy = {
    log,
    held,
    hold(types) { holdTypes = types ? new Set(types) : null; },
    release() { const all = held.splice(0); holdTypes = null; for (const run of all) run(); return all.length; },
    clear() { log.length = 0; },
  };
  window.Worker = class SpiedWorker extends RealWorker {
    constructor(...args) {
      super(...args);
      window.__spy.worker = this;
    }
    postMessage(m, transfer) {
      log.push(summary('out', m));
      return super.postMessage(m, transfer);
    }
    set onmessage(fn) {
      this.__app = fn;
      super.onmessage = (ev) => {
        log.push(summary('in', ev.data));
        const deliver = () => fn.call(this, ev);
        if (holdTypes && holdTypes.has(ev.data?.type)) held.push(deliver);
        else deliver();
      };
    }
    get onmessage() { return this.__app; }
  };
};

export async function installWorkerSpy(page) {
  await page.addInitScript(SPY);
}
export const workerLog = (page) => page.evaluate(() => window.__spy.log);
export const clearWorkerLog = (page) => page.evaluate(() => window.__spy.clear());
export const holdReplies = (page, types) => page.evaluate((t) => window.__spy.hold(t), types);
export const releaseReplies = (page) => page.evaluate(() => window.__spy.release());
export const heldCount = (page) => page.evaluate(() => window.__spy.held.length);
