import { useSyncExternalStore } from "react";

/**
 * Asks why a rate is below the allowed one (owner, 2026-12-28). The API client calls it when the
 * server refuses a save for want of a reason, then sends the same save again with what was typed.
 * One place, so new orders, edits, uploads, quotations and drafts all ask in the same way.
 */
export interface LowRateAsk {
  lines: { media: string; rate: number }[];
  /** What was typed, or null when the person went back. */
  answer: (reason: string | null) => void;
}

let current: LowRateAsk | null = null;
const listeners = new Set<() => void>();
const show = (next: LowRateAsk | null) => {
  current = next;
  listeners.forEach((l) => l());
};

export function askLowRateReason(lines: LowRateAsk["lines"]): Promise<string | null> {
  // Only one can be asked at a time: a second one takes the first one's place.
  current?.answer(null);
  return new Promise((resolve) =>
    show({
      lines,
      answer: (reason) => {
        show(null);
        resolve(reason);
      },
    }),
  );
}

export const useLowRateAsk = () =>
  useSyncExternalStore(
    (on) => {
      listeners.add(on);
      return () => listeners.delete(on);
    },
    () => current,
    () => null,
  );
