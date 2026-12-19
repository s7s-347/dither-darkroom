// Writes the fixtures of TEST_PLAN §2.4 into this folder. PNGs and byte files use Node's standard library only;
// the two JPEGs are drawn in the installed Chrome through Playwright (OffscreenCanvas.convertToBlob).
// cmyk.jpg and animated.gif are committed binaries (made once by make-binaries.py); this script only checks them.
// usage: node tests/fixtures/make-fixtures.mjs [--force]   (existing files are kept unless --force)
import { closeSync, existsSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDeflate, deflateSync } from 'node:zlib';

const DIR = dirname(fileURLToPath(import.meta.url));
const force = process.argv.includes('--force');
const made = [];

// ---- PNG -------------------------------------------------------------------------------------------------------
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf, c = 0xffffffff) => {
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return c;
};
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE((crc32(out.subarray(4, 8 + data.length)) ^ 0xffffffff) >>> 0, 8 + data.length);
  return out;
}
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 6: 4 };
function ihdr(w, h, colorType, depth) {
  const b = Buffer.alloc(13);
  b.writeUInt32BE(w, 0); b.writeUInt32BE(h, 4); b[8] = depth; b[9] = colorType; // compression, filter, interlace 0
  return chunk('IHDR', b);
}
/** A whole PNG in memory. px(x, y) returns the channel values (0..255, or 0..65535 at depth 16). */
function png(w, h, colorType, px, depth = 8) {
  const ch = CHANNELS[colorType], bpc = depth / 8, stride = 1 + w * ch * bpc;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = px(x, y), o = y * stride + 1 + x * ch * bpc;
      for (let c = 0; c < ch; c++) depth === 16 ? raw.writeUInt16BE(v[c], o + c * 2) : (raw[o + c] = v[c]);
    }
  }
  return Buffer.concat([SIG, ihdr(w, h, colorType, depth), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
/** A big PNG streamed to disk: each deflate output becomes its own IDAT chunk, so nothing big is held in memory. */
async function pngStream(path, w, h, colorType, rowAt) {
  const fd = openSync(path, 'w');
  writeSync(fd, SIG);
  writeSync(fd, ihdr(w, h, colorType, 8));
  const z = createDeflate({ level: 6 });
  z.on('data', (d) => writeSync(fd, chunk('IDAT', d)));
  const ended = once(z, 'end');
  for (let y = 0; y < h; y++) if (!z.write(rowAt(y))) await once(z, 'drain');
  z.end();
  await ended;
  writeSync(fd, chunk('IEND', Buffer.alloc(0)));
  closeSync(fd);
}

// ---- helpers ---------------------------------------------------------------------------------------------------
const mulberry32 = (a) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
async function write(name, make) {
  const path = join(DIR, name);
  if (existsSync(path) && !force) return;
  const data = await make(path);
  if (data !== undefined) writeFileSync(path, data);
  made.push(name);
}

// ---- Node-made fixtures ----------------------------------------------------------------------------------------
await write('gray-188.png', () => png(64, 64, 2, () => [188, 188, 188]));
await write('checker-2x2.png', () => png(2, 2, 2, (x, y) => ((x + y) % 2 ? [255, 255, 255] : [0, 0, 0])));
// Colours chosen to differ from every sample: a violet → teal → amber sweep with a vertical shade.
await write('narrow-300x200.png', () => png(300, 200, 2, (x, y) => {
  const t = x / 299, s = 0.35 + 0.65 * (1 - y / 199);
  return [clamp((120 + 135 * t * t) * s), clamp((40 + 180 * Math.sin(Math.PI * t)) * s), clamp((200 - 150 * t) * s)];
}));
await write('tall-768x1024.png', () => png(768, 1024, 2, (x, y) => [clamp(30 + 200 * (y / 1023)), clamp(60 + 120 * (x / 767)), clamp(180 - 140 * (y / 1023))]));
await write('tiny-1x1.png', () => png(1, 1, 2, () => [200, 120, 60]));
await write('strip-4000x1.png', () => png(4000, 1, 2, (x) => [clamp(x / 3999 * 255), 90, clamp(255 - x / 3999 * 255)]));
// NFR-017: taller than Chrome's 65,535 px canvas side, so only a print capped at the working copy's 2048 rows can show.
await write('strip-1x70000.png', () => png(1, 70000, 2, () => [200, 120, 60]));
await write('transparent.png', () => png(1024, 768, 6, (x) => (x < 512 ? [0, 0, 0, 0] : [0, 0, 0, 255])));
// NFR-022: x < 512 is 48316 (188·257), x ≥ 512 is 25700 (100·257).
await write('gray16.png', () => png(1024, 768, 0, (x) => [x < 512 ? 48316 : 25700], 16));
await write('broken.jpg', () => {
  const r = mulberry32(20261111), b = Buffer.alloc(20000);
  for (let i = 0; i < b.length; i++) b[i] = Math.floor(r() * 256);
  return b;
});
await write('zero.png', () => Buffer.alloc(0));
await write('fake.heic', () => {
  const r = mulberry32(7), b = Buffer.alloc(4096);
  b.writeUInt32BE(24, 0); b.write('ftypheic', 4, 'latin1'); b.writeUInt32BE(0, 12); b.write('mif1heic', 16, 'latin1');
  for (let i = 24; i < b.length; i++) b[i] = Math.floor(r() * 256);
  return b;
});
await write('notes.txt', () => 'Shopping list\n- film\n- fixer\n- red bulb\n');
// NFR-021: no width, no height and no viewBox.
await write('no-size.svg', () => '<svg xmlns="http://www.w3.org/2000/svg">'
  + '<rect width="200" height="100" fill="#2b5d9b"/><circle cx="100" cy="50" r="40" fill="#f4c542"/></svg>\n');
// 400 MP, mostly flat grey with dark bands, 8-bit greyscale: small on disk, huge to decode.
await write('huge-20000x20000.png', async (path) => {
  const W = 20000, flat = Buffer.alloc(W + 1, 0x80), band = Buffer.alloc(W + 1, 0x30);
  flat[0] = 0; band[0] = 0;
  await pngStream(path, W, 20000, 0, (y) => (y % 2000 < 40 ? band : flat));
});

// ---- Chrome-made JPEGs -----------------------------------------------------------------------------------------
const needBig = force || !existsSync(join(DIR, 'big-8064x6048.jpg'));
const needExif = force || !existsSync(join(DIR, 'exif-orient6.jpg'));
if (needBig || needExif) {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage();
  const jpeg = (kind, w, h, q) => page.evaluate(async ({ kind, w, h, q }) => {
    const c = new OffscreenCanvas(w, h), g = c.getContext('2d');
    if (kind === 'big') {
      const sky = g.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#2a3f6b'); sky.addColorStop(0.55, '#e3926a'); sky.addColorStop(1, '#3b2a24');
      g.fillStyle = sky; g.fillRect(0, 0, w, h);
      const sun = g.createRadialGradient(w * 0.68, h * 0.5, 0, w * 0.68, h * 0.5, h * 0.3);
      sun.addColorStop(0, 'rgba(255,236,190,1)'); sun.addColorStop(1, 'rgba(255,236,190,0)');
      g.fillStyle = sun; g.fillRect(0, 0, w, h);
      g.fillStyle = '#1d2631';
      for (let i = 0; i < 24; i++) g.fillRect((i * w) / 24, h * (0.62 + 0.08 * Math.sin(i)), w / 30, h);
      g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 6;
      for (let y = h * 0.7; y < h; y += 48) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y + 30); g.stroke(); }
    } else {
      g.fillStyle = '#000'; g.fillRect(0, 0, w / 2, h);
      g.fillStyle = '#fff'; g.fillRect(w / 2, 0, w / 2, h);
    }
    const buf = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: q })).arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  }, { kind, w, h, q }).then((b64) => Buffer.from(b64, 'base64'));
  if (needBig) await write('big-8064x6048.jpg', () => jpeg('big', 8064, 6048, 0.9));
  if (needExif) {
    await write('exif-orient6.jpg', async () => {
      const j = await jpeg('halves', 1024, 768, 0.95);
      // Drop the JFIF APP0 segment and put an EXIF APP1 with Orientation = 6 right after SOI.
      let rest = j.subarray(2);
      if (rest[0] === 0xff && rest[1] === 0xe0) rest = rest.subarray(2 + rest.readUInt16BE(2));
      const tiff = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00,
        0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
      const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
      const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body]);
      return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, rest]);
    });
  }
  await browser.close();
}

// ---- committed binaries ----------------------------------------------------------------------------------------
const missing = ['cmyk.jpg', 'animated.gif'].filter((f) => !existsSync(join(DIR, f)));
if (missing.length) {
  console.error(`missing committed fixtures: ${missing.join(', ')} (python tests/fixtures/make-binaries.py)`);
  process.exitCode = 1;
}
console.log(made.length ? `wrote ${made.join(', ')}` : 'all fixtures present');
