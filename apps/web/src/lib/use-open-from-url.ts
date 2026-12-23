import { useCallback, useEffect, useState } from "react";
import { useRouterState } from "@tanstack/react-router";

/**
 * A record to open straight away, from ?open=<id> in the address: notification and WhatsApp links
 * land here. It also opens when the page is already showing, and again when the same link is
 * clicked after closing it. Closing drops ?open= so a reload doesn't bring it back.
 */
export function useOpenFromUrl(): [number | null, (id: number | null) => void] {
  const raw = useRouterState({ select: (s) => new URLSearchParams(s.location.searchStr).get("open") });
  const n = Number(raw);
  const asked = raw && Number.isInteger(n) && n > 0 ? n : null;
  const [id, setId] = useState<number | null>(asked);
  useEffect(() => {
    if (asked) setId(asked);
  }, [asked]);

  const open = useCallback((next: number | null) => {
    setId(next);
    if (next != null || typeof window === "undefined") return;
    const search = new URLSearchParams(window.location.search);
    if (!search.has("open")) return;
    search.delete("open");
    const rest = search.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
  }, []);
  return [id, open];
}
