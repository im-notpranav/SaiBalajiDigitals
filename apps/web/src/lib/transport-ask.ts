import { useSyncExternalStore } from "react";

/**
 * Asks for the transportation of an order with a store Out of Base City (owner, 2026-12-29). The
 * API client calls it when the server refuses a save for want of it, then sends the same save
 * again with what was typed. The order form asks by itself; this covers every other screen.
 */
export interface Transport {
  km: number;
  rate: number;
}
export interface TransportQuestion {
  /** What was typed, or null when the person went back. */
  answer: (transport: Transport | null) => void;
}

let current: TransportQuestion | null = null;
const listeners = new Set<() => void>();
const show = (next: TransportQuestion | null) => {
  current = next;
  listeners.forEach((l) => l());
};

export function askTransport(): Promise<Transport | null> {
  // Only one can be asked at a time: a second one takes the first one's place.
  current?.answer(null);
  return new Promise((resolve) =>
    show({
      answer: (transport) => {
        show(null);
        resolve(transport);
      },
    }),
  );
}

export const useTransportAsk = () =>
  useSyncExternalStore(
    (on) => {
      listeners.add(on);
      return () => listeners.delete(on);
    },
    () => current,
    () => null,
  );
