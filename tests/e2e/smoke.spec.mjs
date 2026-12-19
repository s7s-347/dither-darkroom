// Checks the shared test setup itself: server, fonts, the page object, the worker spy, touch input and the
// fixtures. Not a plan case; if this fails, nothing else can be trusted (§3 entry criteria).
import { test, expect, payload, PHONE } from './fixtures.mjs';
import { installWorkerSpy, workerLog } from './helpers/worker-spy.mjs';
import { touch } from './helpers/touch.mjs';

test('setup: a sample develops, and the worker spy sees the render job', async ({ page, dd }) => {
  await installWorkerSpy(page);
  await dd.goto();
  await expect(page).toHaveTitle('Dither Darkroom');
  await dd.sample('harbour');
  const log = await workerLog(page);
  expect(log.some((e) => e.dir === 'out' && e.type === 'photo')).toBe(true);
  expect(log.some((e) => e.dir === 'in' && e.type === 'render')).toBe(true);
});

test('setup: a fixture opens through the file input, and Save downloads a PNG', async ({ dd }) => {
  await dd.goto();
  await dd.openFile(payload('narrow-300x200.png'));
  await dd.developed();
  await dd.openExport();
  const download = await dd.save();
  expect(download.suggestedFilename()).toMatch(/\.png$/);
});

test.describe('phone', () => {
  test.use(PHONE);
  test('setup: touch double-tap reaches the print @phone', async ({ page, dd }) => {
    await dd.goto();
    await dd.sample('harbour');
    await expect(dd.fitPh).toHaveText('Fit');
    const box = await dd.well.boundingBox();
    const t = await touch(page);
    await t.doubleTap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(dd.fitPh).toHaveText('100%');
  });
});
