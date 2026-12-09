// Service worker for offline play (opt-in: Settings -> "Offline play"; see js/offline.js, which registers and removes it). Ported from
// polyomino-panel. Two kinds of content:
//  - App shell (HTML/CSS/JS): served instantly from cache. Whenever the page is opened with a connection, the WHOLE shell is re-fetched in
//    the background and written to the cache only if every file came through, so the cache never mixes old and new files that call into each
//    other. A fresh deploy therefore shows up on the visit after the one that fetched it. Nothing needs bumping for an ordinary change; a new
//    module goes in APP_SHELL (tests/sw.test.mjs checks the list).
//  - Puzzle data (data/manifest.json, data/*.csv): independent files, so per-file stale-while-revalidate: serve the cached copy, refresh it
//    in the background.
// The site's origin is shared with other apps: every cache here is prefixed 'yj-', and no other cache is touched.
const SHELL_CACHE = 'yj-shell-v1';
const DATA_CACHE = 'yj-data-v1';

const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './favicon.svg',
  './apple-touch-icon.png',
  './js/board.js',
  './js/clues.js',
  './js/colormath.js',
  './js/dom.js',
  './js/explain.js',
  './js/grace.js',
  './js/help.js',
  './js/hexarrow.js',
  './js/hexhint.js',
  './js/hexwhy.js',
  './js/hintrunner.js',
  './js/hintstep.js',
  './js/hintui.js',
  './js/hintwork.js',
  './js/hintworker.js',
  './js/imagine.js',
  './js/keys.js',
  './js/lineends.js',
  './js/logic.js',
  './js/main.js',
  './js/marks.js',
  './js/modals.js',
  './js/offline.js',
  './js/offlineui.js',
  './js/palette_presets.js',
  './js/palettes.js',
  './js/paletteui.js',
  './js/pathcolors.js',
  './js/pickers.js',
  './js/print.js',
  './js/printui.js',
  './js/rating.js',
  './js/rotate.js',
  './js/rules/areas.js',
  './js/rules/contradiction.js',
  './js/rules/counting.js',
  './js/rules/ends.js',
  './js/rules/lines.js',
  './js/rules/position.js',
  './js/rules/ranges.js',
  './js/toast.js',
];

const isDataRequest = url => url.pathname.includes('/data/') && !url.pathname.endsWith('/data/tmp.csv');   // tmp.csv: local scratch book, never cached
const pathOf = u => new URL(u, self.location.href).pathname;
const SHELL_PATHS = new Set(APP_SHELL.map(pathOf));
const APP_PAGES = new Set(['./', './index.html'].map(pathOf));

// Fetch the whole app shell (past the browser's HTTP cache) and write it to the cache only if every file came through.
async function cacheShell() {
  const fetched = await Promise.all(APP_SHELL.map(url =>
    fetch(url, { cache: 'no-store' }).then(res => {
      if (!res.ok) throw new Error(`Bad response (${res.status}) for ${url}`);
      return [url, res];
    })));
  const cache = await caches.open(SHELL_CACHE);
  await Promise.all(fetched.map(([url, res]) => cache.put(url, res)));
}

// A worker that can't get all of the app doesn't install: the previous one, if any, stays, and the browser tries again later.
self.addEventListener('install', event => {
  event.waitUntil(cacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      // only old *shell* caches are removed: an app update never wipes the cached puzzle books
      .then(keys => Promise.all(keys.filter(k => k.startsWith('yj-shell-') && k !== SHELL_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// The page asks (js/offline.js) whether the whole app is cached, and has it fetched if not: the caches can be removed under
// a worker that is still running (offline play switched off, then on again, without a reload), which installs nothing anew.
async function ensureShell() {
  const cache = await caches.open(SHELL_CACHE);
  const have = await Promise.all(APP_SHELL.map(url => cache.match(url)));
  if (have.some(hit => !hit)) await cacheShell();
}

self.addEventListener('message', event => {
  if (event.data !== 'ensure-shell') return;
  const reply = ok => event.ports[0].postMessage(ok);
  event.waitUntil(ensureShell().then(() => reply(true), () => reply(false)));
});

let shellUpdate = null;
function updateShellAtomically() {
  if (shellUpdate) return shellUpdate;
  shellUpdate = cacheShell()
    .catch(err => console.warn('[sw] shell refresh skipped (staying on the cached version):', err))
    .finally(() => { shellUpdate = null; });
  return shellUpdate;
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;       // only our own files

  if (isDataRequest(url)) {
    event.respondWith(caches.open(DATA_CACHE).then(async cache => {
      const cached = await cache.match(req);
      const network = fetch(req)
        .then(res => { if (res && res.ok) cache.put(req, res.clone()); return res; })
        .catch(() => null);
      if (cached) { event.waitUntil(network); return cached; }
      const res = await network;
      if (res) return res;
      throw new Error(`Offline and no cached copy of ${req.url}`);
    }));
    return;
  }

  // Every URL of the app (whatever its ?book=...&puzzle=... query) is the same page, and routing happens in the browser, so a navigation to
  // it always resolves to the one cached index.html: a link to a never-visited puzzle opens offline too. Other pages (docs/) are left alone.
  if (req.mode === 'navigate') {
    if (!APP_PAGES.has(url.pathname)) return;
    event.waitUntil(updateShellAtomically());
    event.respondWith(caches.match('./index.html').then(cached => cached || fetch(req)));
    return;
  }

  event.respondWith(caches.match(req, { ignoreSearch: true }).then(cached => cached || fetch(req).then(res => {
    // only the app's own files are kept; stray requests (favicon, ?v= variants) pass through uncached
    if (res && res.ok && SHELL_PATHS.has(url.pathname)) { const copy = res.clone(); caches.open(SHELL_CACHE).then(c => c.put(req, copy)); }
    return res;
  })));
});
