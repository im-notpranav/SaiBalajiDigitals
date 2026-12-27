import { useEffect, useRef } from "react";
import { useRouterState } from "@tanstack/react-router";

/**
 * Acts once on a value a link carries, then takes it out of the address, so the same link works
 * each time it is clicked: ?add=vehicle opens the form for a new vehicle, ?find=TS09 fills a
 * list's search box. FocusTarget does the same for ?focus=. `use` answers false when the value is
 * not for it, and leaves it for whoever it is for.
 *
 * It waits for the page to be reached (resolvedLocation): while a link is still opening, the tab
 * being left sees the new address too, and would take a value meant for the next one.
 */
export function useLinkParam(key: "add" | "find", use: (value: string) => void | false) {
  const value = useRouterState({ select: (s) => new URLSearchParams(s.resolvedLocation?.searchStr ?? "").get(key) });
  const latest = useRef(use);
  latest.current = use;

  useEffect(() => {
    if (!value) return;
    // The router writes text that looks like a number in quotes: find="0912".
    if (latest.current(value.replace(/^"(.*)"$/, "$1")) === false) return;
    const search = new URLSearchParams(window.location.search);
    search.delete(key);
    const rest = search.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
  }, [key, value]);
}

/** Opens a page's "add" form when a link asks for it by name. `allowed` is who has the button. */
export const useAddLink = (name: string, allowed: boolean, open: () => void) =>
  useLinkParam("add", (v) => {
    if (v !== name || !allowed) return false;
    open();
  });
