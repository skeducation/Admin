/* HIM APP Admin PWA service worker.
   Deliberately network-only: never cache admin pages, sessions, or API responses. */
const CACHE_NAME = "him-admin-shell-v7";

self.addEventListener("install", event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith("him-admin-") && key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  // Pass through to the server. Do not cache protected admin content or credentials.
  event.respondWith(fetch(request));
});


self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { notification: { body: event.data ? event.data.text() : "You have a new alert." } }; }
  const n = data.notification || data.data || {};
  const title = n.title || "SK Education Admin";
  const options = { body: n.body || "A user activity needs your attention.", icon: n.icon || "/icons/him-apps-bear.svg?v=3", badge: n.badge || "/icons/him-apps-bear.svg?v=3", tag: n.tag || "him-admin-alert", data: { url: "/him.html" }, renotify: true };
  event.waitUntil(self.registration.showNotification(title, options));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) { if ("focus" in c) { await c.focus(); return; } }
    if (clients.openWindow) await clients.openWindow("/him.html");
  })());
});
