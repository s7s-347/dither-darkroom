// app.js line coverage from the V8 ranges the E2E runs saved in coverage/e2e (TEST_PLAN §6.4). No packages.
// A byte counts as run when the innermost range holding it has a count above 0; a line counts as covered when
// any code byte on it ran. Blank and comment-only lines are not counted. Fails under the threshold.
// usage: node tests/e2e/coverage-report.mjs [--min=80] [--list]   (run the suite with COVERAGE=1 first)
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = join(ROOT, 'coverage', 'e2e');
const min = Number(process.argv.find((a) => a.startsWith('--min='))?.slice(6) ?? 80);
const src = readFileSync(join(ROOT, 'src', 'js', 'app.js'), 'utf8');
if (!existsSync(DIR)) { console.error('no coverage/e2e: run the E2E suite with COVERAGE=1 first'); process.exit(1); }

// V8 offsets are UTF-16 code units of the script source, which is exactly a JS string's indexing.
const ran = new Uint8Array(src.length);
let files = 0;
for (const f of readdirSync(DIR).filter((n) => n.endsWith('.json'))) {
  for (const entry of JSON.parse(readFileSync(join(DIR, f), 'utf8'))) {
    files++;
    const count = new Int32Array(src.length).fill(-1);
    for (const fn of entry.functions) {
      // Ranges within a function are listed outer first, so a later (inner) range overrides an earlier one.
      for (const r of fn.ranges) count.fill(r.count, r.startOffset, Math.min(r.endOffset, src.length));
    }
    for (let i = 0; i < src.length; i++) if (count[i] > 0) ran[i] = 1;
  }
}

// Which characters are code (not whitespace and not inside a comment)?
const code = new Uint8Array(src.length);
for (let i = 0, str = null; i < src.length; i++) {
  const c = src[i], n = src[i + 1];
  // Quotes inside regex literals can open a false string; ending '…' and "…" at a newline keeps that local.
  if (str) { if (c === '\n' && str !== '`') { str = null; continue; } code[i] = 1; if (c === '\\') { code[++i] = 1; continue; } if (c === str) str = null; continue; }
  if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
  if (c === '/' && n === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i++; continue; }
  if (c === '"' || c === "'" || c === '`') str = c;
  if (!/\s/.test(c)) code[i] = 1;
}

let total = 0, covered = 0;
const missed = [];
let start = 0;
src.split('\n').forEach((line, n) => {
  let has = false, hit = false;
  for (let i = start; i < start + line.length; i++) if (code[i]) { has = true; if (ran[i]) hit = true; }
  start += line.length + 1;
  if (!has) return;
  total++;
  if (hit) covered++; else missed.push(n + 1);
});
const pct = (100 * covered) / total;
console.log(`app.js lines: ${covered}/${total} = ${pct.toFixed(1)}% (from ${files} page runs; threshold ${min}%)`);
if (process.argv.includes('--list')) console.log('uncovered lines:', missed.join(', '));
if (pct < min) process.exitCode = 1;
