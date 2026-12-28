import { useSyncExternalStore } from "react";

/**
 * The small chat window that stays open beside the work (owner, 2026-12-28): which chat it shows
 * and where it stands. Kept in this browser, so it is still there after a reload.
 */
export interface ChatDockState {
  /** Whose it is: the next person to sign in here starts with it closed. */
  user?: number;
  open: boolean;
  room?: number;
  /** Its distance from the right and the bottom edge of the screen. */
  right: number;
  bottom: number;
}

const KEY = "sbd:chat-dock";
const CLOSED: ChatDockState = { open: false, right: 16, bottom: 16 };

function load(): ChatDockState {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<ChatDockState>;
    const px = (v: unknown) => (typeof v === "number" && v >= 0 ? v : 16);
    return {
      user: typeof saved.user === "number" ? saved.user : undefined,
      open: saved.open === true,
      room: typeof saved.room === "number" ? saved.room : undefined,
      right: px(saved.right),
      bottom: px(saved.bottom),
    };
  } catch {
    return CLOSED;
  }
}

let state = typeof window === "undefined" ? CLOSED : load();
const listeners = new Set<() => void>();
const listen = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export function setChatDock(change: Partial<ChatDockState>) {
  state = { ...state, ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* private mode: it lasts until the next reload */
  }
  listeners.forEach((fn) => fn());
}

/** Opens it for `user`, on the chat it last showed unless another is given. */
export function openChatDock(user: number, room?: number) {
  setChatDock({ user, open: true, room: room ?? (state.user === user ? state.room : undefined) });
}

/** The small window's state for this person. */
export function useChatDock(user?: number): ChatDockState {
  const now = useSyncExternalStore(
    listen,
    () => state,
    () => CLOSED,
  );
  return user !== undefined && now.user === user ? now : CLOSED;
}

/** The small window is open for someone: messages in its corner would cover the box to write in. */
export const useDockOpen = () =>
  useSyncExternalStore(
    listen,
    () => state.open,
    () => false,
  );

/** Room for a window beside the work. A phone has none: chat keeps the whole screen there. */
const WIDE = "(min-width: 768px)";
export const useRoomForDock = () =>
  useSyncExternalStore(
    (fn) => {
      const query = window.matchMedia(WIDE);
      query.addEventListener("change", fn);
      return () => query.removeEventListener("change", fn);
    },
    () => window.matchMedia(WIDE).matches,
    () => false,
  );

/** Is this chat on the screen now, on its page or in the small window? Then it needs no alert. */
export function chatOnScreen(room: number) {
  if (document.visibilityState !== "visible") return false;
  const { pathname, search } = window.location;
  if (pathname === "/chat") return Number(new URLSearchParams(search).get("room")) === room;
  return state.open && state.room === room && window.matchMedia(WIDE).matches;
}

/** The last page that was not the chat: where the small window goes back to. */
let work = "/";
export const rememberWork = (href: string) => {
  work = href;
};
export const lastWork = () => work;
