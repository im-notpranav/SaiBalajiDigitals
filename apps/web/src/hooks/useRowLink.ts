import { useNavigate, useRouter } from "@tanstack/react-router";
import { useCallback, type KeyboardEvent, type MouseEvent } from "react";

/** Where a clicked row goes: a route with its params, as a Link would take them. */
export interface RowLinkTarget {
  to: string;
  params: Record<string, string>;
  search?: Record<string, unknown>;
}

/** Clicks on these keep their own meaning and never open the row. */
const OWN_CLICK =
  "a, button, input, select, textarea, label, summary, [role='button'], [role='menuitem'], [role='checkbox'], [role='switch'], [role='combobox'], [data-no-row-link]";

/** True when the click belongs to something inside the row, or to selected text. */
const ownClick = (e: MouseEvent<HTMLElement>) => {
  const el = e.target as HTMLElement | null;
  if (!el || !e.currentTarget.contains(el)) return true;
  const hit = el.closest(OWN_CLICK);
  if (hit && hit !== e.currentTarget && e.currentTarget.contains(hit)) return true;
  return !!window.getSelection()?.toString();
};

/** What a clickable row takes; empty for a row that opens nothing. */
interface RowProps {
  className?: string;
  tabIndex?: number;
  "data-row-open"?: string;
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  onAuxClick?: (e: MouseEvent<HTMLElement>) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
}

/** For a row that sets its own className beside `rowOpen`. */
export const ROW_CLASS = "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
/** Focus and Enter for a clickable row; `data-row-open` lets the arrow keys find it. */
const rowKeys = (open: () => void) => ({
  tabIndex: 0,
  "data-row-open": "",
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    open();
  },
});

/** The same for a row or card that opens a dialog instead of a page. Pass nothing to leave it plain. */
export function rowOpen(open: (() => void) | null | undefined | false): RowProps {
  if (!open) return {};
  return {
    className: ROW_CLASS,
    onClick: (e: MouseEvent<HTMLElement>) => {
      if (!e.defaultPrevented && !ownClick(e)) open();
    },
    ...rowKeys(open),
  };
}

/**
 * Makes a whole table row (or card) open its record, not only its View button.
 *
 * A click opens the row unless it landed on a button, link or field inside it, the person was
 * selecting text, or it came from a dialog rendered elsewhere (React bubbles portal clicks).
 * Ctrl, Cmd, Shift or the middle button open it in a new tab, as they would on a link.
 * The keyboard reaches the row too: Tab to it, Enter opens it, Up and Down move between rows.
 */
export function useRowLink() {
  const navigate = useNavigate();
  const router = useRouter();

  return useCallback(
    (target: RowLinkTarget | null | undefined): RowProps => {
      if (!target) return {};

      const open = () => navigate({ to: target.to, params: target.params, search: target.search } as never);
      const openInNewTab = () => {
        const { href } = router.buildLocation({ to: target.to, params: target.params, search: target.search } as never);
        window.open(href, "_blank", "noopener");
      };

      return {
        className: ROW_CLASS,
        ...rowKeys(open),
        onClick: (e: MouseEvent<HTMLElement>) => {
          if (e.defaultPrevented || e.button !== 0 || ownClick(e)) return;
          if (e.ctrlKey || e.metaKey || e.shiftKey) return openInNewTab();
          open();
        },
        onAuxClick: (e: MouseEvent<HTMLElement>) => {
          if (e.button !== 1 || ownClick(e)) return;
          e.preventDefault();
          openInNewTab();
        },
      };
    },
    [navigate, router],
  );
}
