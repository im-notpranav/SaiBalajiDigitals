import { useEffect } from "react";

/**
 * Work that a reload of the page would lose: a save on its way, a recording, a message not sent yet.
 * While any of it holds the page, a new version waits (lib/new-version.ts).
 */
let holds = 0;

/** Holds the page until the function it returns is called. */
export function holdPage(): () => void {
  let on = true;
  holds++;
  return () => {
    if (on) holds--;
    on = false;
  };
}

export const pageHeld = () => holds > 0;

export function useHoldPage(when: boolean) {
  useEffect(() => (when ? holdPage() : undefined), [when]);
}
