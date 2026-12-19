// TEST_PLAN §10. Drives the installed Google Chrome (no browser download). Tests tagged @phone run in the phone
// project, everything else at 1280×800 DPR 1. Tags @a11y, @perf and @big pick suites (see package.json scripts).
// Point the suite at another copy with BASE_URL (then no local server is started). Otherwise the local server (§2.2) is
// Python's ThreadingHTTPServer with a listen queue of 128, not `python -m http.server`, whose queue of 5 refused about
// 11% of connections at 50 concurrent requests. Playwright runs the command through a shell (cmd.exe on Windows, sh on
// Linux); its quoting works in both.
const { defineConfig } = require('@playwright/test');

const PHONE = { viewport: { width: 375, height: 812 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

module.exports = defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.mjs',
  outputDir: 'test-results/pw',
  retries: 0, // flakes are measured explicitly (§9.2)
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    channel: 'chrome',
    baseURL: process.env.BASE_URL || 'http://localhost:4174',
    serviceWorkers: 'block', // NFR-004, NFR-027 and NFR-028 allow them in their own contexts
    launchOptions: { args: ['--force-color-profile=srgb'] }, // pixel reads compare exact sRGB values (UI-046, VIS-023)
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', grepInvert: /@phone/, use: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 } },
    { name: 'phone', grep: /@phone/, use: PHONE },
  ],
  webServer: process.env.BASE_URL ? undefined : {
    command: `python -c "import http.server as h; h.ThreadingHTTPServer.request_queue_size = 128; h.test(HandlerClass=h.SimpleHTTPRequestHandler, ServerClass=h.ThreadingHTTPServer, port=4174, bind='127.0.0.1')"`,
    url: 'http://localhost:4174/',
    reuseExistingServer: true,
    stdout: 'ignore',
    stderr: 'ignore',
  },
});
