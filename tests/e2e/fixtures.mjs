// Shared Playwright fixture for every spec (TEST_PLAN §2.3, §10).
// - fails a test on any uncaught page error, console error or renderer crash (a test that provokes one on purpose
//   empties `errors` before it ends: errors.length = 0);
// - with COVERAGE=1, records V8 coverage of src/js/app.js for tests/e2e/coverage-report.mjs (§6.4);
// - gives each test a page object `dd` (Darkroom) and the §2.3 shorthand as helpers.
import { test as base, expect } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Darkroom } from './pages/darkroom.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXTURES = join(ROOT, 'tests', 'fixtures');
export const FILE_URL = 'file:///' + join(ROOT, 'index.html').replace(/\\/g, '/').replace(/ /g, '%20');

/** §2.3 Phone and Small phone, for test.use() or browser.newContext(). */
export const PHONE = { viewport: { width: 375, height: 812 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
export const SMALL_PHONE = { viewport: { width: 320, height: 640 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
export const DESKTOP = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false };

/** F(name): the path of a fixture file. */
export const F = (name) => join(FIXTURES, name);
/** A fixture as a setInputFiles payload, optionally renamed (for names NTFS can't hold, e.g. xss-name.png). */
export const payload = (name, as = name, mimeType = mimeOf(as)) => ({ name: as, mimeType, buffer: readFileSync(F(name)) });
export function mimeOf(name) {
  const ext = name.toLowerCase().split('.').pop();
  return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', heic: 'image/heic', txt: 'text/plain', webp: 'image/webp' }[ext] ?? 'application/octet-stream';
}

const COVERAGE = process.env.COVERAGE === '1';
let covSeq = 0;

export const test = base.extend({
  errors: [
    async ({ page }, use) => {
      const errors = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
      page.on('crash', () => errors.push('crash: the renderer crashed'));
      await use(errors);
      expect(errors, 'page errors, console errors or a crash').toEqual([]);
    },
    { auto: true },
  ],
  coverage: [
    async ({ page }, use, info) => {
      if (COVERAGE) await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: false });
      await use();
      if (!COVERAGE) return;
      const entries = (await page.coverage.stopJSCoverage().catch(() => [])).filter((e) => /\/src\/js\/app\.js$/.test(e.url));
      if (!entries.length) return;
      const dir = join(ROOT, 'coverage', 'e2e');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${process.pid}-${++covSeq}-${info.testId}.json`), JSON.stringify(entries.map((e) => ({ url: e.url, functions: e.functions }))));
    },
    { auto: true },
  ],
  dd: async ({ page }, use) => { await use(new Darkroom(page)); },
});

export { expect };
