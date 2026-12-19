// VIS-021 (TEST_PLAN §4.4): token contrast, normal and protanopia, from a reference script.
// WCAG 2.x relative luminance and contrast; protanopia is the Machado, Oliveira & Fernandes (2009) severity-1.0
// matrix applied in linear RGB and clamped to 0..1. Blends are composited on sRGB bytes. No src/js import.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const doc = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const PROTAN = [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]];
const clamp01 = (v) => Math.min(1, Math.max(0, v));
function luminance(hex, protan) {
  let l = rgb(hex).map((v) => lin(v / 255));
  if (protan) l = PROTAN.map((row) => clamp01(row[0] * l[0] + row[1] * l[1] + row[2] * l[2]));
  return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
}
const contrast = (a, b, protan) => { const x = luminance(a, protan), y = luminance(b, protan); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** fg at alpha over bg, composited on sRGB bytes. */
const over = (fg, alpha, bg) => '#' + rgb(fg).map((v, i) => Math.round(alpha * v + (1 - alpha) * rgb(bg)[i]).toString(16).padStart(2, '0')).join('');

// Token values: DESIGN_NOTES.md (spec 1) for the text tokens, the board's :root (spec 2) for the surfaces.
const notes = doc('docs/design/DESIGN_NOTES.md'), board = doc('docs/design/mockups.html');
const fromNotes = (name) => notes.match(new RegExp('`--' + name + '` \\| `(#[0-9a-f]{6})`'))?.[1];
const fromBoard = (name) => board.match(new RegExp('--' + name + ':\\s*(#[0-9a-f]{6})'))?.[1];
const T = {
  paper: fromNotes('paper'), dim: fromNotes('dim'), red: fromNotes('red'), amber: fromNotes('amber'), line2: fromNotes('line-2'),
  bg: fromBoard('bg'), panel: fromBoard('panel'), raised: fromBoard('raised'), sel: fromBoard('sel'), well: fromBoard('well'), ink: fromBoard('ink'),
};
const tileAlpha = Number(notes.match(/`--tile` \| `rgba\(255,110,92,(\.\d+)\)`/)?.[1]);

// [what, fg, bg, normal, protanopia, spec normal, spec protanopia, rule]; rule: 'text' ≥ 4.5, 'ui' ≥ 3, 'below3' < 3, null reported.
const PAIRS = [
  ['paper on --panel', T.paper, T.panel, 15.62, 15.48, 15.6, null, 'text'],
  ['dim on --panel', T.dim, T.panel, 7.74, 7.5, 7.7, null, 'text'],
  ['red on --panel', T.red, T.panel, 6.34, 4.7, 6.3, 4.7, 'text'],
  ['amber on --panel', T.amber, T.panel, 11.12, 9.97, 11, null, 'text'],
  ['line-2 on --panel', T.line2, T.panel, 3.84, 3.31, 3.8, 3.3, 'ui'],
  ['ink on red', T.ink, T.red, 6.53, 4.83, 6.5, 4.8, 'text'],
  ['dim on --raised', T.dim, T.raised, 7.34, 7.16, null, null, null],
  ['line-2 on --raised', T.line2, T.raised, 3.65, 3.16, null, null, null],
  ['paper on --sel', T.paper, T.sel, 13.36, 13.54, null, null, null],
  ['red underline on --sel', T.red, T.sel, 5.42, 4.11, null, null, 'ui'],
  ['amber on --bg', T.amber, T.bg, 11.46, 10.23, null, null, null],
  ['amber on --raised (Saved, rings in dialogs and sheets)', T.amber, T.raised, 10.55, 9.52, null, null, null],
  ['red "· chosen" on #050303', T.red, '#050303', 6.67, 4.93, null, null, null],
  ['edge text #d08a62 on #050303', '#d08a62', '#050303', 7.34, 6.54, null, null, null],
  ['paper on the error toast #260d0a', T.paper, '#260d0a', 14.68, 14.84, null, null, null],
  ['paper on the busy Export fill #3a1d18', T.paper, '#3a1d18', 12.27, 12.64, null, null, null],
  ['amber bar on the busy Export fill', T.amber, '#3a1d18', 8.73, 8.14, null, null, null],
  ['dim on the well', T.dim, T.well, 6.0, 5.77, null, null, null],
  ['paper on a selected tile (9% red over --raised)', T.paper, over(T.red, 0.09, T.raised), 13.3, 13.57, null, null, null],
  ['amber ring on its ink halo', T.amber, T.ink, 11.46, 10.23, null, null, null],
  ['amber ring against white', T.amber, '#ffffff', 1.76, 1.97, null, null, null],
  ['resting tile border (--tile over --raised) on --raised', over('#ff6e5c', tileAlpha, T.raised), T.raised, 1.54, 1.42, null, null, 'below3'],
  ['disabled #8a716b on --panel (reported, exempt)', '#8a716b', T.panel, 4.33, 4.18, null, null, null],
  ['disabled #6f5853 on --panel (reported, exempt)', '#6f5853', T.panel, 2.97, 2.87, null, null, null],
];
const roundTo = (v, spec) => { const d = String(spec).split('.')[1]?.length ?? 0; return Math.round(v * 10 ** d) / 10 ** d; };

test('VIS-021 Token contrast, normal and protanopia (derived)', (t) => {
  assert.deepEqual(T, { paper: '#f2e3dc', dim: '#b99d95', red: '#ff5a4a', amber: '#ffb547', line2: '#a8574c', bg: '#0b0606', panel: '#130a09', raised: '#1d100e', sel: '#2e1815', well: '#262626', ink: '#0b0606' }, 'tokens in the spec');
  assert.equal(tileAlpha, 0.26, '--tile alpha');
  assert.equal(over(T.red, 0.09, T.raised), '#311713', '9% red over --raised');
  assert.equal(over('#ff6e5c', tileAlpha, T.raised), '#582822', '--tile over --raised');
  const lines = [], fails = [];
  for (const [what, fg, bg, n, p, sn, sp, rule] of PAIRS) {
    const cn = contrast(fg, bg, false), cp = contrast(fg, bg, true);
    lines.push(`${what}: ${cn.toFixed(2)} / ${cp.toFixed(2)}`);
    if (Math.abs(cn - n) > 0.005 || Math.abs(cp - p) > 0.005) fails.push(`${what}: ${cn.toFixed(3)} / ${cp.toFixed(3)}, plan ${n} / ${p}`);
    if (sn !== null && roundTo(cn, sn) !== sn) fails.push(`${what}: ${cn.toFixed(3)} does not round to the spec ${sn}`);
    if (sp !== null && roundTo(cp, sp) !== sp) fails.push(`${what}: protanopia ${cp.toFixed(3)} does not round to the spec ${sp}`);
    if (rule === 'text' && !(cn >= 4.5 && cp >= 4.5)) fails.push(`${what}: under 4.5`);
    if (rule === 'ui' && !(cn >= 3 && cp >= 3)) fails.push(`${what}: under 3`);
    if (rule === 'below3' && !(cn < 3 && cp < 3)) fails.push(`${what}: expected under 3`);
  }
  t.diagnostic(lines.join('\n'));
  assert.deepEqual(fails, []);
});
