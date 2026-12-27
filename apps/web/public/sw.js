/*
 * SBD CRM service worker: shows push alerts and opens the right page when one is tapped.
 *
 * It has no fetch handler on purpose: pages and files load from the network exactly as without
 * it, so a deploy is never held back by an old cached copy. The server sends one alert per in-app
 * notification (apps/api/src/services/push.service.ts) as JSON: { title, body, url, tag }.
 * In the Android app, Android shows these as the app's own notifications.
 */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const show = self.registration.showNotification(data.title || "SBD CRM", {
    body: data.body || "",
    icon: "/icon-192.png",
    tag: data.tag,
    // A second message in the same chat replaces the first alert, and must still sound.
    renotify: !!data.tag,
    data: { url: data.url || "/" },
  });
  // Open pages refresh their bell and lists at once instead of on their next check.
  const tell = self.clients
    .matchAll({ type: "window", includeUncontrolled: true })
    .then((pages) => pages.forEach((page) => page.postMessage({ type: "sb-push" })));
  event.waitUntil(Promise.all([show, tell]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin);
  // Only ever this site's own pages.
  const target = url.origin === self.location.origin ? url.href : self.location.origin + "/";
  event.waitUntil(
    (async () => {
      const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const page of pages) {
        if (new URL(page.url).origin !== self.location.origin) continue;
        await page.focus();
        try {
          await page.navigate(target);
        } catch {
          // A page this worker does not control yet cannot be steered from here: it goes itself.
          page.postMessage({ type: "sb-open", url: target });
        }
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
