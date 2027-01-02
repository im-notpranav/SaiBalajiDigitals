import { useSyncExternalStore } from "react";
import type { ChatQuote } from "@/api/chat";
import type { VoiceClip } from "@/components/chat/Voice";
import { holdPage } from "./keep-page";

/**
 * What was written in chat and is not sent: drafts, and messages on their way or refused. Kept here
 * and not in the chat page, so it is still there after a look at another page. While there is any, a
 * new version of the app waits (lib/keep-page.ts), on whatever page the person is.
 */

/** A message on its way, or one that could not be sent. */
export interface Outgoing {
  key: string;
  room: number;
  body: string;
  voice?: VoiceClip;
  reply?: ChatQuote | null;
  mentions?: number[];
  at: string;
  state: "sending" | "sent" | "failed";
}

/** Sent ones stay this long, until the chat itself shows them. */
const SENT_MS = 60_000;

const drafts = new Map<number, string>();
let outgoing: Outgoing[] = [];

let letGo: (() => void) | undefined;

const listeners = new Set<() => void>();
function changed() {
  const unsent = [...drafts.values()].some((t) => t.trim()) || outgoing.some((o) => o.state !== "sent");
  if (unsent) letGo ??= holdPage();
  else {
    letGo?.();
    letGo = undefined;
  }
  listeners.forEach((fn) => fn());
}

export const draftOf = (room: number) => drafts.get(room) ?? "";
export function keepDraft(room: number, text: string) {
  if (text) drafts.set(room, text);
  else drafts.delete(room);
  changed();
}

export function addOutgoing(o: Outgoing) {
  // Those that arrived are dropped here, or a long day's messages would pile up.
  outgoing = [...outgoing.filter((x) => x.state !== "sent" || Date.now() - Date.parse(x.at) < SENT_MS), o];
  changed();
}
export function markOutgoing(keys: string[], state: Outgoing["state"]) {
  if (!outgoing.some((o) => keys.includes(o.key) && o.state !== state)) return;
  outgoing = outgoing.map((o) => (keys.includes(o.key) ? { ...o, state } : o));
  changed();
}
export const useOutgoing = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => outgoing,
  );

/** At a change of account. */
export function forgetUnsent() {
  drafts.clear();
  outgoing = [];
  changed();
}
