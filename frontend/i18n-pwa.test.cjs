// Translation coverage + installable-app (PWA) guard rails. Run: node --test i18n-pwa.test.cjs
// `node i18n-pwa.test.cjs --missing hi` prints the English keys a catalogue still lacks.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, 'src/app');
const LANGS = ['hi', 'te', 'ta', 'kn'];

/** Screens whose every string must be translated. Contractor/branch: the daily screens only. */
const COVERED = [
  'pages/ess',
  'core/i18n/language-switcher.component.ts',
  'core/pwa/install-app-banner.component.ts',
  'pages/contractor/contractor-layout',
  'pages/branch/branch-layout',
];

function filesUnder(rel) {
  const abs = path.join(SRC, rel);
  if (!fs.existsSync(abs)) return [];
  if (fs.statSync(abs).isFile()) return [abs];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? filesUnder(path.join(rel, d.name)) : /\.(ts|html)$/.test(d.name) && !d.name.endsWith('.spec.ts') ? [path.join(abs, d.name)] : [],
  );
}

const LIT = /'((?:[^'\\]|\\.)*)'/g;
const unescape = (s) => s.replace(/\\(.)/g, '$1');

function extractKeys(source) {
  // inline templates write an escaped quote as \\' — normalise to \'
  const s = source.split("\\\\'").join("\\'");
  const keys = new Set();
  const add = (k) => k && keys.add(unescape(k));
  for (const m of s.matchAll(/'((?:[^'\\]|\\.)*)'\s*\|\s*t\b/g)) add(m[1]);
  for (const m of s.matchAll(/\(([^()]*)\)\s*\|\s*t\b/g)) for (const l of m[1].matchAll(LIT)) add(l[1]);
  for (const m of s.matchAll(/(?:i18n\.t|markT)\(\s*'((?:[^'\\]|\\.)*)'/g)) add(m[1]);
  return keys;
}

function coveredKeys() {
  const keys = new Set();
  for (const rel of COVERED) for (const f of filesUnder(rel)) for (const k of extractKeys(fs.readFileSync(f, 'utf8'))) keys.add(k);
  return [...keys].sort();
}

const catalogue = (lang) => JSON.parse(fs.readFileSync(path.join(SRC, `core/i18n/catalogues/${lang}.json`), 'utf8'));
const params = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

if (require.main === module && process.argv[2] === '--missing') {
  const cat = catalogue(process.argv[3]);
  console.log(JSON.stringify(coveredKeys().filter((k) => !cat[k]), null, 1));
  process.exit(0);
}

test('the extractor finds keys in every covered ESS screen', () => {
  const keys = coveredKeys();
  assert.ok(keys.length > 300, `only ${keys.length} keys found`);
  for (const k of ['Leave Balances', 'Apply for Leave', 'Sign Out', 'Install app', 'Welcome, {name}']) assert.ok(keys.includes(k), k);
});

for (const lang of LANGS) {
  test(`${lang}: no missing ESS keys, placeholders kept`, () => {
    const cat = catalogue(lang);
    const missing = coveredKeys().filter((k) => typeof cat[k] !== 'string' || !cat[k].trim());
    assert.deepEqual(missing, [], `${lang}.json lacks ${missing.length} keys (node i18n-pwa.test.cjs --missing ${lang})`);
    for (const [en, tr] of Object.entries(cat)) assert.equal(params(tr), params(en), `${lang}: placeholders differ for "${en}"`);
  });
}

test('statutory terms stay recognisable in every language', () => {
  for (const lang of LANGS) {
    const cat = catalogue(lang);
    for (const [en, tr] of Object.entries(cat)) {
      for (const term of ['PF', 'ESI', 'UAN']) {
        if (new RegExp(`\\b${term}\\b`).test(en)) assert.ok(tr.includes(term), `${lang}: "${en}" lost ${term}`);
      }
    }
  }
});

test('service worker never intercepts API, upload or device traffic', () => {
  const sw = fs.readFileSync(path.join(__dirname, 'public/sw.js'), 'utf8');
  const never = new RegExp(sw.match(/const NEVER_CACHE = \/(.+)\/;/)[1]);
  for (const p of ['/api/v1/ess/payslips/1/download', '/app/api/v1/ess/profile', '/uploads/docs/a.pdf', '/iclock/cdata']) assert.ok(never.test(p), p);
  for (const p of ['/app/main-ABCD1234.js', '/app/icons/icon-192.png']) assert.ok(!never.test(p), p);
  const fetchHandler = sw.slice(sw.indexOf("addEventListener('fetch'"));
  assert.ok(fetchHandler.indexOf('NEVER_CACHE.test') < fetchHandler.indexOf('respondWith'), 'API check must come before any respondWith');
  assert.match(fetchHandler, /request\.mode === 'navigate'[\s\S]*fetch\(request\)\.catch\(\(\) => caches\.match\(OFFLINE_URL\)\)/, 'pages are network-only with the offline fallback');
});

test('only the auditor checklist page may open from the kept app page, and only when the network is down', () => {
  const sw = fs.readFileSync(path.join(__dirname, 'public/sw.js'), 'utf8');
  const opens = new RegExp(sw.match(/const OPENS_OFFLINE = \/(.+)\/;/)[1]);
  assert.ok(opens.test('auditor/entry'));
  assert.ok(opens.test('auditor/entry/'));
  for (const p of ['', 'login', 'auditor/dashboard', 'auditor/entry/x', 'ess/payslips', 'client/dashboard', 'api/v1/auditor/entry'])
    assert.ok(!opens.test(p), p);
  const fetchHandler = sw.slice(sw.indexOf("addEventListener('fetch'"));
  const exception = fetchHandler.slice(fetchHandler.indexOf('if (opensOffline(url))'), fetchHandler.indexOf('// Network only'));
  assert.match(exception, /fetch\(request\)[\s\S]*\.catch\(\(\) => shellOrOfflinePage\(\)\)/, 'the network is tried first');
  assert.ok(fetchHandler.indexOf('NEVER_CACHE.test') < fetchHandler.indexOf('opensOffline(url)'), 'API traffic is excluded before the exception');
  assert.match(sw, /k !== CACHE_NAME && k !== SHELL_CACHE/, 'activation keeps the kept page');
  assert.match(sw, /if \(files\.length && cached\.every\(Boolean\)\) return shell;/, 'the kept page is used only with its files');
  // Opening the checklist from inside the app keeps the page too, and only that fixed page.
  const message = sw.slice(sw.indexOf("addEventListener('message'"), sw.indexOf("addEventListener('fetch'"));
  assert.match(message, /event\.data\?\.type !== KEEP_APP_PAGE\) return;/);
  assert.match(message, /new URL\('auditor\/entry', SCOPE\)\.href/);
  assert.ok(!/event\.data\.(?!type)/.test(message) && !/event\.data\?\.(?!type)/.test(message), 'nothing but the message type is read');
  const pwa = fs.readFileSync(path.join(__dirname, 'src/app/core/pwa/pwa.ts'), 'utf8');
  assert.match(pwa, /postMessage\(\{ type: 'statco-keep-app-page' \}\)/);
  assert.match(sw, /const KEEP_APP_PAGE = 'statco-keep-app-page';/);
  // The list of files to cache is read case-insensitively and holds only the app's own scripts and styles.
  const shellFiles = new Function('SCOPE', 'isCacheableStatic', sw.slice(sw.indexOf('function shellFiles'), sw.indexOf('/** Keeps the app page just served')) + '; return shellFiles;')(
    'https://x.test/app/',
    (url) => url.origin === 'https://x.test' && url.pathname.startsWith('/app/') && !url.search,
  );
  assert.deepEqual(
    shellFiles('<LINK REL="stylesheet" HREF="styles-A1.css"><link rel="icon" href="favicon.png"><SCRIPT SRC="main-B2.js" type="module"></SCRIPT><script src="main-B2.js"></script><script src="https://cdn.test/x.js"></script><link rel="modulepreload" href="chunk-c3.js"><a href="api/v1/x.js?token=1">x</a>'),
    ['https://x.test/app/styles-A1.css', 'https://x.test/app/main-B2.js', 'https://x.test/app/chunk-c3.js'],
  );
});

test('manifest, icons and offline page ship under the /app/ base path', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'public/manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.scope, './');
  assert.ok(manifest.start_url.startsWith('./'));
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) assert.ok(fs.existsSync(path.join(__dirname, 'public', icon.src)), icon.src);
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
  assert.ok(fs.existsSync(path.join(__dirname, 'public/offline.html')));
  const index = fs.readFileSync(path.join(__dirname, 'src/index.html'), 'utf8');
  assert.match(index, /<link rel="manifest" href="manifest.webmanifest">/);
});

test('nginx serves the worker uncached and the manifest with its MIME type', () => {
  const conf = fs.readFileSync(path.join(__dirname, 'nginx.conf'), 'utf8');
  const sw = conf.slice(conf.indexOf('location = /app/sw.js'));
  assert.match(sw.slice(0, 400), /Cache-Control "no-cache, no-store, must-revalidate"/);
  assert.ok(conf.indexOf('location = /app/sw.js') < conf.indexOf('location ~* \\.(js|css'), 'exact match must exist (it beats the immutable regex)');
  assert.match(conf, /location = \/app\/manifest\.webmanifest \{[\s\S]*?application\/manifest\+json webmanifest/);
});
