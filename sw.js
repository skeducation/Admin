/* HIM APP Admin PWA service worker — fast static shell, never cache admin/API data. */
const CACHE_NAME = "him-admin-static-v14";

self.addEventListener("install", event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter(key => key.startsWith("him-admin-") && key !== CACHE_NAME)
        .map(key => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

function isStaticAsset(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith("/api/")) return false;
  return /\.(?:css|js|mjs|webp|png|jpg|jpeg|gif|svg|ico|woff2?|ttf|otf|mp4|webm)$/i.test(url.pathname)
    || url.pathname === "/manifest.json";
}

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || !isStaticAsset(url)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);

    if (cached) {
      event.waitUntil(
        fetch(request, { cache: "no-cache" })
          .then(response => {
            if (response.ok) return cache.put(request, response.clone());
          })
          .catch(() => {})
      );
      return cached;
    }

    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    } catch (e) {
      return cached || Response.error();
    }
  })());
});

self.addEventListener("push", event => {
  event.waitUntil((async () => {
    let data = {};
    try { data = event.data ? event.data.json() : {}; }
    catch (e) { data = { notification: { body: event.data ? event.data.text() : "You have a new alert." } }; }
    const n = data.notification || data.data || {};
    const d = data.data || {};
    const title = String(n.title || "HIM APP Admin").slice(0, 90);
    const body = String(n.body || d.body || "A user activity needs your attention.").slice(0, 220);
    await self.registration.showNotification(title, {
      body,
      icon: n.icon || "/icons/him-admin-icon-192.jpg",
      badge: n.badge || "/icons/him-admin-icon-192.jpg",
      tag: n.tag || "him-admin-" + String(d.type || "alert"),
      timestamp: Date.now(),
      vibrate: [200, 100, 200],
      renotify: true,
      data: { url: "/him.html" }
    });
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL("/him.html", self.location.origin).href;
    const all = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) {
      if ("focus" in c) { try { await c.navigate(target); } catch (e) {} await c.focus(); return; }
    }
    if (clients.openWindow) await clients.openWindow(target);
  })());
});
