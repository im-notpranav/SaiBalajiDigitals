/**
 * Putting the app on a phone's home screen.
 *
 * Android Chrome fires `beforeinstallprompt` when the site can be installed; we keep the event
 * so the account menu's "Install app" can show Chrome's own install dialog. iPhone Safari has
 * no such event: there the menu explains Share > Add to Home Screen instead.
 *
 * The Android app (a Trusted Web Activity) opens this same site with `?source=twa` on its first
 * page; that is remembered for the visit so the menu never offers to install what is already
 * installed.
 */
import { useSyncExternalStore } from "react";
// Reads the address of the app's first page too, before a redirect changes it.
import "./tracker";

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    // Keep Chrome's mini-infobar away; the menu offers the install instead.
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    emit();
  });
  try {
    if (new URLSearchParams(window.location.search).get("source") === "twa") {
      sessionStorage.setItem("sb-twa", "1");
    }
  } catch {
    /* storage blocked: the menu may offer an install that is already there; harmless */
  }
}

export type InstallPlatform = "installed" | "prompt" | "ios" | "android" | "other";

/** How this visit can be installed, if at all. */
export function installPlatform(): InstallPlatform {
  if (typeof window === "undefined") return "other";
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    window.matchMedia?.("(display-mode: fullscreen)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  let twa = false;
  try {
    twa =
      sessionStorage.getItem("sb-twa") === "1" || document.referrer.startsWith("android-app://");
  } catch {
    /* ignore */
  }
  if (standalone || twa) return "installed";
  if (deferred) return "prompt";
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; a touch screen gives it away.
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (ios) return "ios";
  if (/Android/.test(ua)) return "android";
  return "other";
}

export function useInstallPlatform(): InstallPlatform {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    installPlatform,
    () => "other",
  );
}

/** Shows Chrome's install dialog. Resolves true when the person accepted. */
export async function promptInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  await e.prompt();
  const { outcome } = await e.userChoice;
  deferred = null;
  emit();
  return outcome === "accepted";
}
