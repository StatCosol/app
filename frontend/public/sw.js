/*
 * StatCo app service worker — static assets only.
 *
 * Rules (checked by i18n-pwa.test.cjs):
 *  - NEVER cache API responses or uploaded files: /api/, /uploads/ and /iclock
 *    requests are not intercepted at all. Payslips, Aadhaar, bank details and
 *    every other piece of personal data only ever come from /api/.
 *  - Page navigations always go to the network first, so a new deployment is
 *    picked up on the next page load. When the network is down, the offline
 *    page is shown instead.
 *  - One exception, for auditors at a site with no coverage: the pages in
 *    OPENS_OFFLINE fall back to the app page as it was last served for them,
 *    when the network is down and its scripts are still in the cache. That
 *    copy of index.html holds no user data. The page's own data never passes
 *    through this worker (it is /api/); the page keeps what it needs itself.
 *  - Hashed build files (main-AB12CD34.js) are immutable: cache-first.
 *    Other static files (icons, images): stale-while-revalidate.
 *  - Bump CACHE_VERSION to drop every cached file on the next activation.
 */
const CACHE_VERSION = 'v1';
const CACHE_NAME = `statco-static-${CACHE_VERSION}`;
const SCOPE = self.registration.scope; // e.g. https://app.statcosol.com/app/
const SCOPE_PATH = new URL(SCOPE).pathname;
const OFFLINE_URL = new URL('offline.html', SCOPE).href;
const PRECACHE = ['offline.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'].map(
  (path) => new URL(path, SCOPE).href,
);
const MAX_ENTRIES = 250;
// Kept apart from the static cache so trimming never removes it.
const SHELL_CACHE = `statco-shell-${CACHE_VERSION}`;
const SHELL_KEY = new URL('__offline-shell', SCOPE).href;
// Paths under the scope that may open with no connection.
const OPENS_OFFLINE = /^auditor\/entry\/?$/;

const NEVER_CACHE = /(^|\/)(api|uploads|iclock)(\/|$)/;
const STATIC_FILE = /\.(?:js|mjs|css|woff2?|ttf|otf|png|jpe?g|gif|svg|webp|ico|webmanifest)$/i;
const HASHED_FILE = /-[A-Z0-9]{8,}\.(?:js|css)$/;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith('statco-') && k !== CACHE_NAME && k !== SHELL_CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isCacheableStatic(url) {
  if (url.origin !== self.location.origin) return false;
  if (!url.pathname.startsWith(SCOPE_PATH)) return false;
  if (NEVER_CACHE.test(url.pathname)) return false;
  if (url.search) return false; // signed / per-user links carry query strings
  return STATIC_FILE.test(url.pathname);
}

async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_ENTRIES; i++) await cache.delete(keys[i]);
}

async function store(request, response) {
  if (!response || !response.ok || response.type !== 'basic') return;
  if ((response.headers.get('Cache-Control') || '').includes('no-store') && !HASHED_FILE.test(new URL(request.url).pathname)) return;
  const cache = await caches.open(CACHE_NAME);
  await cache.put(request, response);
  await trim(cache);
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  await store(request, response.clone());
  return response;
}

async function staleWhileRevalidate(request, event) {
  const cached = await caches.match(request);
  const network = fetch(request)
    .then(async (response) => {
      await store(request, response.clone());
      return response;
    })
    .catch(() => cached);
  if (cached) {
    event.waitUntil(network.then(() => undefined));
    return cached;
  }
  return network;
}

function opensOffline(url) {
  return url.pathname.startsWith(SCOPE_PATH) && OPENS_OFFLINE.test(url.pathname.slice(SCOPE_PATH.length));
}

/**
 * The script and style files the app page refers to. This only lists files to
 * cache: it reads every src/href value and keeps the app's own .js and .css.
 */
function shellFiles(html) {
  const files = new Set();
  for (const m of html.matchAll(/\b(?:src|href)\s*=\s*"([^"]+)"/gi)) {
    let url;
    try {
      url = new URL(m[1], SCOPE);
    } catch {
      continue;
    }
    if (/\.(?:js|mjs|css)$/i.test(url.pathname) && isCacheableStatic(url)) files.add(url.href);
  }
  return [...files];
}

/** Keeps the app page just served, and makes sure the files it starts with are cached. */
async function keepShell(response) {
  if (!response.ok || response.type !== 'basic') return;
  if (!(response.headers.get('Content-Type') || '').includes('text/html')) return;
  const html = await response.clone().text();
  const cache = await caches.open(CACHE_NAME);
  for (const file of shellFiles(html)) {
    if (await cache.match(file)) continue;
    const got = await fetch(file).catch(() => null);
    if (got && got.ok && got.type === 'basic') await cache.put(file, got);
  }
  await (await caches.open(SHELL_CACHE)).put(SHELL_KEY, response);
}

/** The kept app page when every file it starts with is still cached; otherwise the offline page. */
async function shellOrOfflinePage() {
  const shell = await (await caches.open(SHELL_CACHE)).match(SHELL_KEY);
  if (shell) {
    const files = shellFiles(await shell.clone().text());
    const cached = await Promise.all(files.map((file) => caches.match(file)));
    if (files.length && cached.every(Boolean)) return shell;
  }
  return caches.match(OFFLINE_URL);
}

// The app moves between its pages without asking the server for a page, so an
// auditor who reaches the checklist from the dashboard never makes the request
// above. The checklist page asks for the app page to be kept instead.
const KEEP_APP_PAGE = 'statco-keep-app-page';
self.addEventListener('message', (event) => {
  if (event.data?.type !== KEEP_APP_PAGE) return;
  if (!event.source || new URL(event.source.url).origin !== self.location.origin) return;
  // Always this worker's own page address: nothing from the message is fetched.
  const page = new URL('auditor/entry', SCOPE).href;
  event.waitUntil(
    fetch(page, { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => keepShell(response))
      .catch(() => undefined),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE.test(url.pathname)) return; // straight to the network, never stored

  if (request.mode === 'navigate') {
    if (opensOffline(url)) {
      // Network first here too; the kept page is used only when the network is down.
      event.respondWith(
        fetch(request)
          .then((response) => {
            event.waitUntil(keepShell(response.clone()).catch(() => undefined));
            return response;
          })
          .catch(() => shellOrOfflinePage()),
      );
      return;
    }
    // Network only — the app page is never served from a cache, so deployments roll out at once.
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)));
    return;
  }

  if (!isCacheableStatic(url)) return;
  event.respondWith(HASHED_FILE.test(url.pathname) ? cacheFirst(request) : staleWhileRevalidate(request, event));
});
