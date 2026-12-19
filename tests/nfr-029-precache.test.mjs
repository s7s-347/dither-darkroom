// NFR-029 (TEST_PLAN §4.5): the service worker's precache list matches the page and the deploy. No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8');
/** Every file under p (relative, posix). */
const walk = (p) => (statSync(ROOT + p).isDirectory() ? readdirSync(ROOT + p).flatMap((f) => walk(`${p}/${f}`)) : [p]);
const attr = (tag, name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(1).find((v) => v !== undefined);

test('NFR-029 Precache list matches the page and the deploy', (t) => {
  const sw = read('sw.js'), list = sw.match(/addAll\((\w+)\)/)[1];
  const literal = sw.match(new RegExp(`\\b${list}\\s*=\\s*\\[([\\s\\S]*?)\\]`))[1];
  const precache = [...literal.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  assert.ok(precache.length > 0, 'precache entries found');

  // The publish set, as .github/workflows/deploy.yml builds it: `cp -r <sources> _site/`.
  const cp = read('.github/workflows/deploy.yml').match(/cp -r (.+?) _site\/?/)[1].trim().split(/\s+/);
  const publish = new Set(cp.flatMap(walk));

  const html = read('index.html'), css = read('src/css/app.css');
  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => attr(m[0], 'src')).filter(Boolean);
  const sheets = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).filter((t) => /(^|\s)stylesheet(\s|$)/i.test(attr(t, 'rel') ?? '')).map((t) => attr(t, 'href'));
  const urls = [...css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/g)].map((m) => m[1] ?? m[2] ?? m[3]).filter((u) => !/^data:/i.test(u));
  const norm = (p) => posix.normalize(p).replace(/^\.\//, '');
  const referenced = [...scripts, ...sheets].map(norm).concat(urls.map((u) => norm(posix.join('src/css', u))));
  assert.ok(scripts.length >= 3 && sheets.length >= 1 && urls.length >= 1, `found ${scripts.length} scripts, ${sheets.length} stylesheets, ${urls.length} css urls`);

  const entries = precache.filter((e) => e !== './').map(norm);
  t.diagnostic(`precache ${precache.length} entries; publish set ${publish.size} files; page references: ${referenced.join(', ')}`);
  assert.deepEqual(entries.filter((e) => !publish.has(e)), [], 'precache entries missing from the publish set (cache.addAll would reject)');
  assert.deepEqual(referenced.filter((r) => !entries.includes(r)), [], 'page references missing from the precache list');
  assert.deepEqual(entries.filter((e) => !(e === 'index.html' || e === 'sw.js' || e.startsWith('src/'))), [], 'entries outside index.html, sw.js and src/');
});
