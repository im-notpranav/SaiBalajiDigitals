import { useEffect } from "react";
import { useRouterState } from "@tanstack/react-router";
import { toast } from "sonner";

const GIVE_UP_MS = 8_000;
const GLOW = ["ring-2", "ring-orange-500", "ring-offset-2", "ring-offset-background"];

/**
 * A notification about one item in a list leads to ?focus=<id>: this finds the row marked
 * data-focus="<id>" once the list has loaded, scrolls to it, marks it, and opens it when a click
 * on it would (owner, 2026-12-23). The address is cleaned after, so the same notification works
 * every time it is clicked.
 */
export function FocusTarget() {
  const focus = useRouterState({ select: (s) => new URLSearchParams(s.location.searchStr).get("focus") });
  const path = useRouterState({ select: (s) => s.location.pathname });

  useEffect(() => {
    if (!focus) return;
    const selector = `[data-focus="${CSS.escape(focus)}"]`;
    const clean = () => {
      const search = new URLSearchParams(window.location.search);
      search.delete("focus");
      const rest = search.toString();
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
    };
    let over = false;
    const stop = () => {
      over = true;
      watch.disconnect();
      clearTimeout(timer);
    };
    const look = () => {
      // The phone and laptop layouts may both hold the row; only one of them shows.
      const el = over ? undefined : [...document.querySelectorAll<HTMLElement>(selector)].find((x) => x.offsetParent !== null);
      if (!el) return;
      stop();
      el.scrollIntoView({ block: "center" });
      el.classList.add(...GLOW);
      setTimeout(() => el.classList.remove(...GLOW), 6_000);
      if (el.hasAttribute("data-row-open")) el.click();
      clean();
    };
    const watch = new MutationObserver(look);
    const timer = setTimeout(() => {
      stop();
      clean();
      toast.info("It is not in this list now", { description: "It may be done already, or under another tab or date." });
    }, GIVE_UP_MS);
    watch.observe(document.body, { childList: true, subtree: true });
    look();
    return stop;
  }, [focus, path]);

  return null;
}
