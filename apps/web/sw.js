/* Pratinidhi offline shell: after one visit with signal, the wallets and the ration-shop reader open with none.
 * Built by vite.offline.ts, which fills in the cache version and the exact file list of this build. */
const VERSION = 'pratinidhi-__VERSION__';
const SHELL = __SHELL__;
const PAGE_TIMEOUT_MS = 3500; // weak signal: show the cached app instead of a blank screen

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('pratinidhi-') && k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // Only this app's own static files. API answers (credentials, status lists, revocation, inboxes) are never
  // cached here: a stale one would be a security bug, and the offline reader keeps its own signed status list.
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(req.mode === 'navigate' ? page(req) : asset(req));
});

/** Pages: the newest app when the network answers in time, else the cached shell (the app routes itself). */
async function page(req) {
  try {
    return await Promise.race([fetch(req), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), PAGE_TIMEOUT_MS))]);
  } catch {
    const cache = await caches.open(VERSION);
    return (await cache.match('/index.html')) ?? (await cache.match('/')) ?? Response.error();
  }
}

/** Built files are content-hashed, so a cached copy is always right. Fonts are cached the first time a page uses them. */
async function asset(req) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && new URL(req.url).pathname.startsWith('/assets/')) await cache.put(req, res.clone());
  return res;
}
