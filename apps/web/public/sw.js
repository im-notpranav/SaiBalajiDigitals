/*
 * SBD BMS service worker: shows push alerts and opens the right page when one is tapped.
 *
 * It has no fetch handler on purpose: pages and files load from the network exactly as without
 * it, so a deploy is never held back by an old cached copy. The server sends one alert per in-app
 * notification, and one per chat message, which is not an in-app notification
 * (apps/api/src/services/push.service.ts), as JSON: { title, body, url, tag }.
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
  event.waitUntil(
    (async () => {
      // Open pages refresh their bell, lists and open chat at once, not on their next check.
      const onScreen = await tellPages(data.chat);
      const told = data.chat ? sayDelivered(data.chat) : null;
      // The chat is on this device's screen. Apple stops alerts for good on a device that gets
      // one and shows nothing, so an iPhone still shows it, without a sound.
      if (onScreen && !APPLE) return void (await told);
      await self.registration.showNotification(data.title || "SBD BMS", {
        body: data.body || "",
        icon: "/icon-192.png",
        tag: data.tag,
        // A second message in the same chat replaces the first alert, and must still sound.
        renotify: !!data.tag && !onScreen,
        silent: onScreen,
        data: { url: data.url || "/" },
      });
      await told;
    })(),
  );
});

const APPLE = /AppleWebKit/.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent);

/** The sender's second tick: this device has the message, also with the app closed. */
const sayDelivered = (chat) =>
  fetch(`/api/chat/rooms/${Number(chat)}/delivered`, { method: "POST", credentials: "same-origin" }).catch(() => {});

/**
 * Tells every open page that something came. For a chat message, also asks if that chat is on
 * screen: only the page knows. A page in the background may be asleep, so the wait is short.
 */
async function tellPages(chat) {
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true }).catch(() => []);
  const answers = pages.map(
    (page) =>
      new Promise((resolve) => {
        const line = new MessageChannel();
        line.port1.onmessage = (e) => resolve(e.data === true);
        page.postMessage({ type: "sb-push", chat }, [line.port2]);
        if (!chat || page.visibilityState !== "visible") resolve(false);
        else setTimeout(() => resolve(false), 300);
      }),
  );
  return (await Promise.all(answers)).includes(true);
}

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
