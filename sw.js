/* Iron Games service worker: makes irongames.win installable and playable offline.
   Strategy: NETWORK FIRST for everything, so a freshly merged update is never hidden
   behind an old cached copy. The cache is only used when the network is unavailable. */
const VERSION = 'v1';
const CACHE = 'irongames-' + VERSION;
const SHELL = ['/', '/index.html', '/site.webmanifest', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/favicon.svg'];
const NET_TIMEOUT = 8000; // ms: if the network hangs, fall back to the cached copy

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Cache each file on its own so one missing file never blocks installation.
    await Promise.all(SHELL.map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'reload', redirect: 'follow' });
        if (res.ok) await cache.put(url, await cleanCopy(res));
      } catch (e) {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('irongames-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// GitHub Pages redirects /index.html to / . A cached redirected response can't be
// served to a page navigation, so store a plain copy of the body instead.
async function cleanCopy(res) {
  if (!res.redirected) return res.clone();
  const body = await res.clone().blob();
  return new Response(body, { status: 200, statusText: 'OK', headers: res.headers });
}

function cacheable(req, res) {
  if (!res || !res.ok || res.status === 206) return false;
  const path = new URL(req.url).pathname;
  if (/^\/(sw\.js|404\.html)$/.test(path)) return false;
  const type = res.headers.get('content-type') || '';
  // Skip big media so the cache stays small; games are single HTML files anyway.
  if (/^(video|audio)\//.test(type)) return false;
  return true;
}

async function putInCache(req, res) {
  try {
    const cache = await caches.open(CACHE);
    const copy = await cleanCopy(res);
    await cache.put(req, copy.clone());
    // Also remember pages without ?query / #hash so offline lookups still hit.
    const url = new URL(req.url);
    if (url.search) { url.search = ''; await cache.put(url.pathname, copy.clone()); }
  } catch (e) {}
}

async function fromCache(req) {
  const cache = await caches.open(CACHE);
  let hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const path = new URL(req.url).pathname;
  if (path === '/index.html') hit = await cache.match('/');
  else if (path === '/') hit = await cache.match('/index.html');
  if (hit) return hit;
  // Offline and never visited: show the hub for page loads.
  if (req.mode === 'navigate') {
    hit = (await cache.match('/')) || (await cache.match('/index.html'));
    if (hit) return hit;
  }
  return new Response('You are offline and this page has not been saved yet.', {
    status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
  });
}

function fetchWithTimeout(req) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), NET_TIMEOUT);
    fetch(req).then((res) => { clearTimeout(t); resolve(res); }, (err) => { clearTimeout(t); reject(err); });
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;      // fonts, analytics etc. go straight to the network
  if (req.headers.has('range')) return;                 // media streaming: leave alone
  if (url.pathname === '/sw.js') return;

  event.respondWith((async () => {
    try {
      const res = await fetchWithTimeout(req);
      if (cacheable(req, res)) event.waitUntil(putInCache(req, res.clone()));
      return res;
    } catch (e) {
      return fromCache(req);
    }
  })());
});
