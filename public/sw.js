/* Primpy service worker (agent APP): offline app shell + static asset caching + web push.
 *
 * This is the ONLY service worker on the site (scope "/"). Firebase Cloud Messaging uses it too: the page passes
 * this registration to getToken({ serviceWorkerRegistration }) (src/pwa/push.ts), so the Firebase SDK never
 * registers its default /firebase-messaging-sw.js, and the push / notificationclick handlers below show FCM messages.
 *
 * Caching:
 * - Pages (navigations): network-first. Offline, the last copy of that page, else the cached shell ("/"), so the
 *   React app boots and shows its own "You're offline" banner and locally saved bookings.
 * - /assets/* (Vite output, content-hashed): cache-first, trimmed. The shell's own assets are precached at install.
 * - /icons, /favicon.svg, /manifest, /venues/* images: stale-while-revalidate.
 * - Google Fonts: stale-while-revalidate (CSS) / cache-first (font files).
 * - NEVER cached: non-GET requests, Firestore / Firebase Auth / Cloud Functions / any other cross-origin API,
 *   /k7/* (analytics proxy), /api/*, /__/* (Firebase auth helpers), /sw.js itself.
 */
const VERSION = 'v1';
const SHELL = `primpy-shell-${VERSION}`;
const ASSETS = `primpy-assets-${VERSION}`;
const RUNTIME = `primpy-runtime-${VERSION}`;
const KEEP = [SHELL, ASSETS, RUNTIME];
const SHELL_URL = '/';
const SHELL_EXTRAS = ['/manifest.webmanifest', '/favicon.svg', '/icons/icon-192.png', '/icons/apple-touch-icon.png'];
const MAX_ASSETS = 120;
const MAX_RUNTIME = 80;
const NAV_TIMEOUT_MS = 6000;

/** Same-origin JS/CSS/modulepreload files an HTML page references, so the shell can boot offline. */
function assetUrls(html) {
  const out = new Set();
  const re = /(?:src|href)="(\/assets\/[^"]+)"/g;
  let m;
  while ((m = re.exec(html))) out.add(m[1]);
  return [...out];
}

async function cacheShell(res) {
  const html = await res.clone().text();
  const shell = await caches.open(SHELL);
  await shell.put(SHELL_URL, res.clone());
  const assets = await caches.open(ASSETS);
  await Promise.all(
    assetUrls(html).map(async (u) => {
      if (await assets.match(u)) return;
      try {
        const r = await fetch(u);
        if (r.ok) await assets.put(u, r);
      } catch { /* offline mid-install: picked up on the next navigation */ }
    }),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const res = await fetch(SHELL_URL, { cache: 'reload' });
      if (res.ok) await cacheShell(res);
      const shell = await caches.open(SHELL);
      await Promise.all(SHELL_EXTRAS.map((u) => shell.add(u).catch(() => undefined)));
      // HTML is network-first and assets are content-hashed, so a new worker can take over straight away.
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n.startsWith('primpy-') && !KEEP.includes(n)).map((n) => caches.delete(n)));
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable().catch(() => undefined);
      await self.clients.claim();
    })(),
  );
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
}

async function networkFirstPage(event) {
  const { request } = event;
  try {
    const preload = event.preloadResponse ? await event.preloadResponse : null;
    const res = preload || (await Promise.race([fetch(request), timeout(NAV_TIMEOUT_MS)]));
    if (res && res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
      const copy = res.clone();
      event.waitUntil(
        (async () => {
          const path = new URL(request.url).pathname;
          if (path === SHELL_URL) await cacheShell(copy);
          else {
            const rt = await caches.open(RUNTIME);
            await rt.put(path, copy);
            await trim(RUNTIME, MAX_RUNTIME);
          }
        })(),
      );
    }
    return res;
  } catch {
    const path = new URL(request.url).pathname;
    return (
      (await caches.match(path, { cacheName: RUNTIME })) ||
      (await caches.match(SHELL_URL, { cacheName: SHELL })) ||
      new Response(
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Primpy — offline</title>' +
          '<body style="font-family:system-ui,sans-serif;padding:32px;color:#0e1513"><h1 style="color:#0b7b73">You’re offline</h1>' +
          '<p>Primpy needs a connection for this page. Try again when you’re back online.</p></body>',
        { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } },
      )
    );
  }
}

async function cacheFirst(request, cacheName, max) {
  const cached = await caches.match(request, { cacheName });
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok || res.type === 'opaque') {
    const cache = await caches.open(cacheName);
    await cache.put(request, res.clone());
    trim(cacheName, max);
  }
  return res;
}

async function staleWhileRevalidate(event, cacheName) {
  const { request } = event;
  const cached = await caches.match(request);
  const network = fetch(request)
    .then(async (res) => {
      // Google Fonts CSS is loaded without CORS, so it comes back opaque; it's tiny and worth having offline.
      if (res.ok || (res.type === 'opaque' && new URL(request.url).hostname === 'fonts.googleapis.com')) {
        const cache = await caches.open(cacheName);
        await cache.put(request, res.clone());
        trim(cacheName, MAX_RUNTIME);
      }
      return res;
    })
    .catch(() => cached);
  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  return network;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    const p = url.pathname;
    if (p === '/sw.js' || p.startsWith('/k7/') || p.startsWith('/api/') || p.startsWith('/__/')) return;
    if (request.mode === 'navigate') return event.respondWith(networkFirstPage(event));
    if (p.startsWith('/assets/')) return event.respondWith(cacheFirst(request, ASSETS, MAX_ASSETS));
    if (p.startsWith('/icons/') || p.startsWith('/venues/') || p === '/favicon.svg' || p === '/manifest.webmanifest') {
      return event.respondWith(staleWhileRevalidate(event, RUNTIME));
    }
    return; // anything else same-origin (sitemap, robots): straight to network
  }

  // Cross-origin: only fonts. Firestore, Auth, Functions, Spot Slots, MapTiler, PostHog… always go to the network.
  if (url.hostname === 'fonts.googleapis.com') return event.respondWith(staleWhileRevalidate(event, RUNTIME));
  if (url.hostname === 'fonts.gstatic.com') return event.respondWith(cacheFirst(request, RUNTIME, MAX_RUNTIME));
});

/* ---------- Web push (Firebase Cloud Messaging) ---------- */

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { notification: { body: event.data ? event.data.text() : '' } };
  }
  const n = payload.notification || {};
  const d = payload.data || {};
  const title = n.title || d.title || 'Primpy';
  const link = d.link || (payload.fcmOptions && payload.fcmOptions.link) || '/appointments';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: n.body || d.body || '',
      icon: n.icon || '/icons/icon-192.png',
      badge: '/icons/maskable-192.png',
      tag: d.tag || undefined,
      renotify: Boolean(d.tag),
      data: { link },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const raw = (event.notification.data && event.notification.data.link) || '/';
  let target;
  try {
    target = new URL(raw, self.location.origin);
  } catch {
    target = new URL('/', self.location.origin);
  }
  // Only ever open our own pages from a notification.
  if (target.origin !== self.location.origin) target = new URL('/', self.location.origin);
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of wins) {
        if (new URL(w.url).origin === self.location.origin && 'focus' in w) {
          await w.focus();
          if ('navigate' in w) await w.navigate(target.href).catch(() => undefined);
          return;
        }
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});
