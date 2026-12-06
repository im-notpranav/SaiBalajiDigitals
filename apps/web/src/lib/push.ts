/**
 * Push alerts: the app's notifications on the phone's (or computer's) own notification tray,
 * also while the app is closed. Works in the Android app, Chrome/Edge/Firefox, and on an iPhone
 * only once the app is on the home screen (Apple allows push nowhere else).
 *
 * public/sw.js shows the alerts. This file signs the device up with the server, which then sends
 * an alert for every notification this person gets (apps/api/src/services/push.service.ts).
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { apiClient } from "@/api/client";
import { installPlatform } from "@/lib/install";

export type PushState =
  /** This browser cannot get push alerts at all. */
  | "unsupported"
  /** An iPhone/iPad in Safari: the app must be added to the home screen first. */
  | "needs-install"
  /** The server has no push keys yet. */
  | "unavailable"
  /** The person said no to alerts for this site/app; only the phone's settings can undo it. */
  | "blocked"
  | "off"
  | "on";

const supported = () =>
  typeof window !== "undefined" &&
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

/** Starts the service worker that shows alerts. Safe to call on every page load. */
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  const register = () =>
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* No worker: no alerts on this device; the app itself is unaffected. */
    });
  // After the page has loaded, so it never competes with the first screen.
  if (document.readyState === "complete") void register();
  else window.addEventListener("load", () => void register(), { once: true });
}

let keyPromise: Promise<string | null> | null = null;
const serverKey = () =>
  (keyPromise ??= apiClient
    .get<{ key: string | null }>("/notifications/push/key")
    .then((r) => r.data.key)
    .catch(() => {
      keyPromise = null;
      return null;
    }));

const toBytes = (base64url: string) => {
  const b64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};

const sameKey = (sub: PushSubscription, key: Uint8Array) => {
  const have = sub.options?.applicationServerKey;
  if (!have) return true; // Older browsers do not say; assume it matches.
  const a = new Uint8Array(have);
  return a.length === key.length && a.every((b, i) => b === key[i]);
};

async function currentSubscription() {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Signs this device up (or confirms it) and tells the server. Assumes permission is granted. */
async function subscribe(): Promise<boolean> {
  const key = await serverKey();
  if (!key) return false;
  const bytes = toBytes(key);
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, bytes)) {
    // The server's keys changed: the old sign-up can no longer receive anything.
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  await apiClient.post("/notifications/push/subscribe", sub.toJSON());
  return true;
}

// ─── A tiny store, so every place showing the state (menu, banner) agrees ────

let state: PushState = "off";
const listeners = new Set<() => void>();
const set = (next: PushState) => {
  if (next === state) return;
  state = next;
  listeners.forEach((l) => l());
};

async function readState(): Promise<PushState> {
  if (!supported()) return installPlatform() === "ios" ? "needs-install" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  if (!(await serverKey())) return "unavailable";
  if (Notification.permission !== "granted") return "off";
  return (await currentSubscription()) ? "on" : "off";
}

export const refreshPushState = async () => set(await readState());

/**
 * After sign-in: a device that already allowed alerts is signed up again for whoever is signed in
 * now, and a sign-up the browser renewed on its own reaches the server. Never asks the person.
 */
export async function syncPush() {
  try {
    if (supported() && Notification.permission === "granted") await subscribe();
  } catch {
    /* Try again next time the app opens. */
  }
  await refreshPushState();
}

/** Asks the person (this must run from a tap) and turns alerts on. Returns the new state. */
export async function enablePush(): Promise<PushState> {
  if (!supported()) return refreshPushState().then(() => state);
  const permission = await Notification.requestPermission();
  if (permission === "granted") {
    try {
      await subscribe();
    } catch {
      /* Falls through to the state below, which says what is wrong. */
    }
  }
  await refreshPushState();
  return state;
}

/** Turns alerts off on this device. */
export async function disablePush() {
  const sub = await currentSubscription();
  if (sub) {
    await apiClient.post("/notifications/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  await refreshPushState();
}

/**
 * On sign-out: the server stops sending this person's alerts here. The browser keeps its sign-up,
 * so the next person to sign in on this phone gets theirs without being asked again.
 */
export async function forgetPushOnSignOut() {
  try {
    const sub = await currentSubscription();
    if (sub) await apiClient.post("/notifications/push/unsubscribe", { endpoint: sub.endpoint });
  } catch {
    /* Signing out goes ahead either way. */
  }
}

export function usePush() {
  const current = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => "off" as PushState,
  );
  useEffect(() => {
    void refreshPushState();
  }, []);
  const enable = useCallback(() => enablePush(), []);
  const disable = useCallback(() => disablePush(), []);
  return { state: current, enable, disable };
}
