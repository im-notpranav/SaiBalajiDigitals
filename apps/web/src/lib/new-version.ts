import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { openDialog } from "@/hooks/useKeyboardNav";
import { pageHeld } from "@/lib/keep-page";
import { queryClient } from "@/lib/query-client";
import { isPick, mayReload, readAnswer, type Answer } from "@/lib/reload-rules";
import { askConfirm } from "@/lib/title-case";
import type { getRouter } from "@/router";

/**
 * Notices a new version of the app within minutes (owner, 2027-01-02). The phone apps are never
 * closed, so without this a fix reaches them days later. index.html is never kept by the browser
 * (deploy/oracle/Caddyfile.web) and names the built files of the version on the server: other files
 * than this page runs mean a new one.
 */

const CHECK_MS = 5 * 60_000;
const LOOK_MS = 15_000;
/** Coming back to the window asks again, but not at every click between two windows. */
const FOCUS_MS = 30_000;
/** The version this tab reloaded for by itself: once each, so a server that answers oddly makes no loop. */
const TRIED = "sb-version-tried";
/** When this tab last reloaded because a piece of the old version was gone. */
const PIECE = "sb-piece-reload";
const PIECE_AGAIN_MS = 10 * 60_000;

/** The built files of the page as it was opened, before it asks for pieces of its own. */
const running = new Set(
  typeof document === "undefined"
    ? []
    : [...document.querySelectorAll("script[src], link[href]")].map(
        (el) => el.getAttribute("src") ?? el.getAttribute("href") ?? "",
      ),
);

let found: { version: string; at: number } | null = null;
const listeners = new Set<() => void>();
const listen = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const useNewVersion = () =>
  useSyncExternalStore(
    listen,
    () => found?.version ?? null,
    () => null,
  );

const stored = (key: string) => {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
};
/** False when this browser keeps nothing: then there is no guard against a loop, so no reload by itself. */
const store = (key: string, value: string) => {
  try {
    sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
};

let lastCheck = 0;
let lastAnswer: Answer | null = null;
/**
 * Asks the server now. Every reload waits for this first: without an answer it would end on the
 * browser's own error page, and the phone apps have no button to come back from there.
 */
export async function checkVersion(): Promise<Answer> {
  // The dev server has no built files, and brings changes in by itself.
  if (!import.meta.env.PROD) return "same";
  lastCheck = Date.now();
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 10_000);
  let html: string | null = null;
  try {
    const res = navigator.onLine && (await fetch("/", { cache: "no-store", signal: stop.signal }));
    if (res && res.ok) html = await res.text();
  } catch {
    /* no internet, or too slow: asked again in a few minutes */
  } finally {
    clearTimeout(timer);
  }
  const { answer, version } = readAnswer(html, running);
  lastAnswer = answer;
  if (answer === "newer") found = { version, at: found?.at ?? Date.now() };
  // The server went back to this version.
  if (answer === "same") found = null;
  listeners.forEach((fn) => fn());
  return answer;
}

const NO_INTERNET = "No internet. Try again when it is back.";
/** No answer from the server when it was last asked, or the phone itself says so. */
export const useNoInternet = () =>
  useSyncExternalStore(
    listen,
    () => lastAnswer === "none" || !navigator.onLine,
    () => false,
  );

/* ------------------------------------------------------------- what the page is busy with */

let lastTouch = Date.now();
let typed = false;

const isSearch = (el: Element) =>
  el.matches("input[type='search']") ||
  /^(search|find|filter)\b/i.test(el.getAttribute("placeholder") || el.getAttribute("aria-label") || "");

/** Typing in a box, or a pick, a tick or a photo, on this page. A search box holds nothing to lose. */
function noteTyped(e: Event) {
  lastTouch = Date.now();
  const el = e.target;
  // The chat and notes windows hold the page themselves while something in them is not saved.
  if (typed || !(el instanceof Element) || el.closest("[data-holds-page], [data-notes-window]")) return;
  typed = e.type === "input" || e.type === "change" ? !isSearch(el) : isPick(e.type, (e as KeyboardEvent).key, (s) => !!el.closest(s));
}

const held = () =>
  pageHeld() ||
  queryClient.isMutating() > 0 ||
  // The camera is on (attendance photo).
  [...document.querySelectorAll("video")].some((v) => v.srcObject);

const WINDOWS = "[data-radix-popper-content-wrapper], [data-notes-window], [data-chat-dock]";
const windowOpen = () => !!openDialog() || [...document.querySelectorAll(WINDOWS)].some((el) => el.getClientRects().length > 0);

/** Loads the new version when nothing can be lost by it, and the server answers. */
async function reloadIfFree(pageChanged: boolean) {
  const free = (changed: boolean) => {
    if (!found || stored(TRIED) === found.version) return false;
    const now = Date.now();
    return mayReload({
      knownMs: now - found.at,
      idleMs: now - lastTouch,
      windowOpen: windowOpen(),
      typed,
      held: held(),
      pageChanged: changed,
    });
  };
  if (!navigator.onLine || !free(pageChanged) || (await checkVersion()) !== "newer") return;
  // Something may have been typed on the new page while the server was asked.
  if (free(pageChanged && !typed) && store(TRIED, found!.version)) window.location.reload();
}

/** After an answer from the server: at once, but not over something unsaved without asking. */
function reloadAsked() {
  if (
    (typed || held()) &&
    !askConfirm("What you typed on this page may not be saved yet. Load the page again now?")
  )
    return;
  window.location.reload();
}

/**
 * The button of the bar, and Refresh, which also asks when no new version is known yet. False when
 * the server did not answer, which it has said by then.
 */
export async function loadNewVersion(): Promise<boolean> {
  const answer = await checkVersion();
  if (answer === "none") toast.error(NO_INTERNET);
  if (answer === "newer") reloadAsked();
  return answer !== "none";
}

/** Try Again on a page of which a piece did not load: everything is fetched anew. That page says it itself when there is no internet. */
export async function loadPageAgain(): Promise<void> {
  if ((await checkVersion()) !== "none") reloadAsked();
}

const PIECE_TEXT = "This part of the app did not load. Check your internet and try again.";
export const isPieceMissing = (error: unknown) => error instanceof Error && error.message === PIECE_TEXT;

/** Started once, from main.tsx, in the built app only. */
export function watchVersion(router: ReturnType<typeof getRouter>) {
  for (const type of ["input", "change", "click", "pointerup", "keydown"]) document.addEventListener(type, noteTyped, true);
  const touch = () => {
    lastTouch = Date.now();
  };
  for (const type of ["keydown", "pointerdown", "wheel", "touchmove"])
    document.addEventListener(type, touch, { capture: true, passive: true });

  router.subscribe("onResolved", ({ pathChanged }) => {
    if (!pathChanged) return;
    typed = false;
    void reloadIfFree(true);
  });

  const back = () => {
    if (document.visibilityState === "visible" && Date.now() - lastCheck > FOCUS_MS)
      void checkVersion().then(() => reloadIfFree(false));
  };
  window.addEventListener("focus", back);
  document.addEventListener("visibilitychange", back);
  setInterval(() => void checkVersion(), CHECK_MS);
  setInterval(() => void reloadIfFree(false), LOOK_MS);

  // A piece of this version did not load: no internet, or the server has a newer version and dropped
  // it. Then waiting does not bring it back, so the page reloads, once; else the error shows.
  window.addEventListener("vite:preloadError", (e) => {
    // Plain words for whoever shows them. It also keeps the router from a reload of its own, which
    // it does at the browser's words for this without asking whether the server is there.
    const { payload } = e as Event & { payload?: unknown };
    if (payload instanceof Error) payload.message = PIECE_TEXT;
    // Someone on the way to another page has left what they typed on this one.
    const leaving = router.state.isLoading;
    void checkVersion().then((answer) => {
      if (answer !== "newer" || held() || (!leaving && (typed || windowOpen()))) return;
      if (Date.now() - Number(stored(PIECE) ?? 0) < PIECE_AGAIN_MS) return;
      if (store(PIECE, String(Date.now()))) window.location.reload();
    });
  });
}
