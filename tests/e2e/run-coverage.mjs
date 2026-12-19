// Runs the E2E suite (not @perf) with COVERAGE=1, then the app.js line report (§6.4). Extra arguments go to
// Playwright, e.g. `node tests/e2e/run-coverage.mjs --workers=2`.
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';

rmSync('coverage/e2e', { recursive: true, force: true });
const pw = spawnSync(['npx playwright test --grep-invert @perf', ...process.argv.slice(2).map((a) => JSON.stringify(a))].join(' '), {
  stdio: 'inherit', shell: true, env: { ...process.env, COVERAGE: '1' },
});
const report = spawnSync(process.execPath, ['tests/e2e/coverage-report.mjs', '--min=80'], { stdio: 'inherit' });
process.exitCode = pw.status || report.status || 0;
