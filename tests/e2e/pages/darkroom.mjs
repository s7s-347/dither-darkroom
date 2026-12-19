// Page object for Dither Darkroom. Ids are the app's stable hooks (the same names the plan's Steps use);
// role-based locators where the role and name are unique.
import { expect } from '@playwright/test';

export class Darkroom {
  constructor(page) {
    this.page = page;
    const $ = (id) => page.locator(`#${id}`);
    this.$ = $;
    // header and dialogs
    this.app = $('app');
    this.viewSet = $('viewSet');
    this.openBtn = $('openBtn');
    this.openIcon = $('openIcon');
    this.exportBtn = $('exportBtn');
    this.exportPh = $('exportPh');
    this.exportDlg = $('exportDlg');
    this.expInfo = $('expInfo');
    this.fname = $('fname');
    this.saveBtn = $('saveBtn');
    this.copyBtn = $('copyBtn');
    this.helpBtn = $('helpBtn');
    this.helpDlg = $('helpDlg');
    // panel
    this.panel = $('panel');
    this.widthNum = $('widthNum');
    this.widthReason = $('widthReason');
    this.readout = $('readout');
    this.strength = $('strength');
    this.brightness = $('brightness');
    this.contrast = $('contrast');
    this.midtones = $('midtones');
    this.fine = $('fine');
    this.optLinear = $('optLinear');
    this.optSerp = $('optSerp');
    this.kMinus = $('kMinus');
    this.kPlus = $('kPlus');
    this.kOut = $('kOut');
    this.palEditor = $('palEditor');
    this.hexIn = $('hexIn');
    this.hexApply = $('hexApply');
    this.hexMsg = $('hexMsg');
    // stage
    this.status = $('status');
    this.live = $('live');
    this.progress = $('progress');
    this.well = $('well');
    this.drop = $('drop');
    this.dropErr = $('dropErr');
    this.easel = $('easel');
    this.cvOut = $('cvOut');
    this.cvOrig = $('cvOrig');
    this.divider = $('divider');
    this.csheet = $('csheet');
    this.cmp = $('cmp');
    this.undo = $('undo');
    this.redo = $('redo');
    this.reduced = $('reduced');
    this.toasts = $('toasts');
    // phone
    this.dock = $('dock');
    this.sheetDone = $('sheetDone');
    this.undoPh = $('undoPh');
    this.cmpPh = $('cmpPh');
    this.fitPh = $('fitPh');
  }

  /** Load the app and wait for the bundled fonts (§2.3 E2E setup). */
  async goto(url = '/') {
    await this.page.goto(url);
    await this.page.evaluate(() => document.fonts.ready);
  }

  /** §2.3 Developed: the status says "developed in" and no progress bar shows. */
  async developed(timeout = 30_000) {
    await expect(this.status).toHaveText(/developed in/, { timeout });
    await expect(this.progress).toBeHidden({ timeout });
  }

  /**
   * Wait for the reply to the newest render or sheet request, then Developed. Needs installWorkerSpy() before goto;
   * without the spy it is developed(). Use it after a change: right after one, "developed in" may still describe the
   * previous print (jobs under 150 ms show no bar), so developed() alone can return too early.
   */
  async settled(timeout = 30_000) {
    await this.page.waitForFunction(() => {
      const log = window.__spy?.log;
      if (!log) return true;
      const last = log.findLast((e) => e.dir === 'out' && (e.type === 'render' || e.type === 'sheet'));
      return !last || log.some((e) => e.dir === 'in' && e.type === last.type && e.id === last.id);
    }, null, { timeout });
    await this.developed(timeout);
  }

  /** §2.3 S(id): open a sample from the empty state's film strip and wait until it has developed. */
  async sample(id = 'harbour') {
    await this.page.locator(`[data-sample="${id}"]`).click();
    await this.developed();
  }

  /** Choose a photo through the hidden file input (a path, several paths, or a {name, mimeType, buffer} payload). */
  async openFile(files) {
    await this.page.setInputFiles('#file', files);
  }

  /** A `paste` event carrying the file, as Ctrl+V with an image on the clipboard delivers it. */
  async pasteFile({ name, mimeType, buffer }) {
    await this.page.evaluate(({ name, mimeType, b64 }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], name, { type: mimeType }));
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, { name, mimeType, b64: buffer.toString('base64') });
  }

  /** Drag a file over `target` and drop it (dragenter, dragover, drop with a DataTransfer holding the file). */
  async dropFile({ name, mimeType, buffer }, target = '#well') {
    const dt = await this.page.evaluateHandle(({ name, mimeType, b64 }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const d = new DataTransfer();
      d.items.add(new File([bytes], name, { type: mimeType }));
      return d;
    }, { name, mimeType, b64: buffer.toString('base64') });
    const el = this.page.locator(target);
    await el.dispatchEvent('dragenter', { dataTransfer: dt });
    await el.dispatchEvent('dragover', { dataTransfer: dt });
    await el.dispatchEvent('drop', { dataTransfer: dt });
    await dt.dispose();
  }

  /** The radio input of a generated group (width, method, palette, zoom, scale, view, algo, match, sheetMode). */
  radio(name, value) {
    return this.page.locator(`input[name="${name}"][value="${value}"]`);
  }

  /** Choose a radio by clicking its label, as a user does (the inputs themselves are visually hidden). */
  async choose(name, value) {
    await this.page.locator('label').filter({ has: this.radio(name, value) }).click();
    await expect(this.radio(name, value)).toBeChecked();
  }

  /** Print width: a preset by its segment, anything else through Exact width. */
  async setWidth(n) {
    if ([128, 256, 320, 480, 640].includes(n) && await this.radio('width', n).isEnabled()) return this.choose('width', n);
    await this.widthNum.fill(String(n));
    await this.widthNum.press('Enter');
  }

  /** Open the export popover (desktop) or sheet (phone) and wait until it shows the real file size. */
  async openExport() {
    const btn = (await this.exportBtn.isVisible()) ? this.exportBtn : this.exportPh;
    await btn.click();
    await expect(this.exportDlg).toBeVisible();
    await expect(this.expInfo).toHaveText(/\d+(\.\d+)? (KB|MB|bytes)/);
  }

  /** Save from the export popover and return the Download. */
  async save() {
    const [download] = await Promise.all([this.page.waitForEvent('download'), this.saveBtn.click()]);
    return download;
  }

  /** Phone: open a settings sheet from the dock. */
  async openSheet(tab) {
    await this.dock.locator(`button[data-tab="${tab}"]`).click();
    await expect(this.app).toHaveClass(/sheet-open/);
  }
}
