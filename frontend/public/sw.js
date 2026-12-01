/*
 * StatCo app service worker — static assets only.
 *
 * Rules (checked by i18n-pwa.test.cjs):
 *  - NEVER cache API responses or uploaded files: /api/, /uploads/ and /iclock
 *    requests are not intercepted at all. Payslips, Aadhaar, bank details and
 *    every other piece of personal data only ever come from /api/.
 *  - Page navigations always go to the network, so index.html is never served
 *    from a cache and a new deployment is picked up on the next page load.
 *    When the network is down, the offline page is shown instead.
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
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('statco-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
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

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE.test(url.pathname)) return; // straight to the network, never stored

  if (request.mode === 'navigate') {
    // Network only — the app shell is never cached, so deployments roll out at once.
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)));
    return;
  }

  if (!isCacheableStatic(url)) return;
  event.respondWith(HASHED_FILE.test(url.pathname) ? cacheFirst(request) : staleWhileRevalidate(request, event));
});
