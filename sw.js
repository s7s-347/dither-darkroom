/* Offline copy for the hosted app (GitHub Pages). Network first, so a new version shows up at once;
   the cache answers when there is no network. Not used on file://.
   Two caches could still hand back an old file while online, so both are told to ask again:
   - the HTTP cache (Pages sends max-age=600): the network fetch uses cache: 'no-cache', which revalidates;
   - the page's memory cache, which reuses a fresh response on reload without asking this worker: every response
     goes back marked Cache-Control: no-cache. */
const CACHE = 'dither-darkroom-v1';
const FILES = [
  './', 'index.html', 'src/css/app.css', 'src/js/core.js', 'src/js/worker.js', 'src/js/app.js',
  'src/fonts/big-shoulders-stencil-display-latin-700-normal.woff2', 'src/fonts/big-shoulders-stencil-display-latin-800-normal.woff2',
  'src/fonts/ibm-plex-sans-latin-400-normal.woff2', 'src/fonts/ibm-plex-sans-latin-500-normal.woff2', 'src/fonts/ibm-plex-sans-latin-600-normal.woff2',
  'src/fonts/ibm-plex-mono-latin-400-normal.woff2', 'src/fonts/ibm-plex-mono-latin-500-normal.woff2',
];

/** The same response, marked so the page revalidates it (through this worker) instead of reusing it. */
function noCache(res) {
  if (!res?.ok) return res; // a redirect, an error or nothing at all goes back as it is
  const headers = new Headers(res.headers);
  headers.set('Cache-Control', 'no-cache');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r ?? caches.match('index.html')))
      .then(noCache),
  );
});
