import { useEffect, useRef } from "react";
import { useRouterState } from "@tanstack/react-router";
import { toast } from "sonner";
import { NAV, focusOn, focusPage, focusables, isDestructive, mainButton, openDialog, visible } from "@/hooks/useKeyboardNav";

/**
 * The keyboard shortcuts of the whole portal (owner, 2026-12-28): Alt and a letter, as in Tally,
 * and Ctrl+S to save. They work while typing in a box too. A decision (approve, reject, delete) is
 * never made by a shortcut: it is only highlighted, and Enter makes it.
 *
 * They find their target on the page by what it is (a search box, a list, a button called "New ..."),
 * so a new page gets them with nothing to add. Mark a button `data-key="new"` or `data-key="save"`
 * where the right one cannot be told by its words, and a box `data-no-save` where Ctrl+S must not act.
 *
 * Alt+D, Alt+E and Alt+F belong to the browser: do not use them.
 */
export const SHORTCUTS: { title: string; rows: [keys: string, does: string][] }[] = [
  {
    title: "Go to",
    rows: [
      ["Alt + M", "The menu. Up and Down move, Right opens a module, Enter opens the page"],
      ["Alt + Q or Ctrl + K", "Search the menu: pages, tabs and actions"],
      ["Alt + G", "Back to the page from the menu, header or chat"],
      ["Alt + S", "The search box of this page"],
      ["Alt + L", "The list. Press again for the next list"],
      ["Alt + T", "The tabs. Left and Right change the tab"],
      ["Alt + O", "The order search at the top"],
      ["Alt + B", "Notifications"],
      ["Alt + C", "Chat"],
      ["Alt + U", "Your account menu"],
      ["Alt + Left", "The page before this one"],
    ],
  },
  {
    title: "Do",
    rows: [
      ["Alt + N", "New or Add: order, payment, client, line item"],
      ["Ctrl + S", "Save the form or dialog"],
      ["Alt + A", "Highlight Approve or Reject. Then press Enter"],
      ["Alt + Page Down / Up", "Next or previous page of a list"],
      ["Esc", "Close a dialog or list"],
    ],
  },
  {
    title: "Move",
    rows: [
      ["Tab / Shift + Tab", "Next or previous box or button"],
      ["Up / Down", "The row above or below"],
      ["Home / End", "The first or last row"],
      ["Left / Right", "The buttons side by side, or inside a row"],
      ["Enter", "In a box: the next box, then the save button. Elsewhere: open the row or press the button"],
      ["Shift + Enter", "A new line in a remarks box"],
      ["Space", "Tick a box"],
      ["Down on a pick-list", "Open it, then type to search"],
    ],
  },
];

export const HELP_EVENT = "sb-keyboard-help";
export const openKeyboardHelp = () => window.dispatchEvent(new Event(HELP_EVENT));

/** Nothing here for that key: said once, in the same place. */
const nothing = (text: string) => toast.info(text, { id: "shortcut", duration: 2500 });

const wordsOf = (el: HTMLElement) => (el.innerText || el.getAttribute("aria-label") || "").trim();
const isSubmit = (el: HTMLElement) => el instanceof HTMLButtonElement && el.type === "submit" && !!el.form;

const NEW = /^(new|add|allot|assign work|record leave|ask for|request a|create new)\b/i;
const SAVE = /^(save|submit|update)\b/i;
/** Words of a decision, or of leaving: Ctrl+S only highlights these. */
const DECISION = /\b(approve|reject|decline|delete|remove|cancel|close|send back|archive|restore|wipe|block|pay|paid)\b/i;
const VERDICT = /^(approve|reject|accept|decline)\b/i;

const page = () => document.getElementById("page");
const scope = () => openDialog() ?? page();
const newButton = (box: Element) =>
  focusables(box).find(
    (el) =>
      el.dataset.key === "new" ||
      (NEW.test(wordsOf(el)) && !isSubmit(el) && !DECISION.test(wordsOf(el)) && !el.closest("tr, [data-dialog-footer], [role='tablist']")),
  );

function goNew() {
  const root = scope();
  if (!root) return;
  // The nearest one to where the person is working: "Add line item" of this store, not the first.
  let box: Element | null = root.contains(document.activeElement) ? document.activeElement : root;
  let found: HTMLElement | undefined;
  for (; box && !found; box = box === root ? null : box.parentElement) found = newButton(box);
  if (!found) return nothing("There is nothing to add on this page.");
  focusOn(found);
  found.click();
}

function goSave() {
  const dialog = openDialog();
  const root = dialog ?? page();
  if (!root) return;
  const el = document.activeElement as HTMLElement | null;
  if (el?.closest("[data-no-save]")) return;
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("button")].filter((b) => visible(b) && !b.closest("[data-no-save]"));
  const form = root.contains(el) ? el?.closest("form") : null;
  const submits = buttons.filter(isSubmit);
  const named = buttons.filter((b) => SAVE.test(wordsOf(b)) && !b.closest("tr"));
  const only = (list: HTMLButtonElement[]) => (list.length === 1 ? list[0] : undefined);
  const target =
    buttons.find((b) => b.dataset.key === "save") ??
    submits.find((b) => b.form === form) ??
    (dialog && mainButton(dialog)) ??
    only(submits) ??
    only(named);
  if (!target) {
    if (named[0]) {
      focusOn(named[0]);
      return nothing("More than one Save here. Move to the right one and press Enter.");
    }
    return nothing("There is nothing to save here.");
  }
  if (target.disabled) return nothing("Not ready to save. Fill in what is missing first.");
  // Leaving the box first, so a value kept when a box is left is saved too.
  focusOn(target);
  if (isDestructive(target) || DECISION.test(wordsOf(target))) return nothing("Press Enter to confirm.");
  setTimeout(() => target.isConnected && !target.disabled && target.click());
}

function goSearch() {
  const root = scope();
  const isSearch = (i: HTMLInputElement) =>
    visible(i) && !i.disabled && (i.type === "search" || /^(search|find|filter)\b/i.test(i.placeholder || i.getAttribute("aria-label") || ""));
  const inputs = root ? [...root.querySelectorAll("input")] : [];
  const box = inputs.find(isSearch) ?? (openDialog() ? undefined : headerSearch());
  if (!box) return nothing("There is no search box here. Alt+Q searches the menu.");
  focusOn(box);
  box.select();
}
const headerSearch = () => [...document.querySelectorAll<HTMLInputElement>("header input[type='search']")].find(visible);

/** The first of each group, and on from the one the focus is in. */
function goNextOf(firsts: { group: Element; first: HTMLElement }[], none: string) {
  if (!firsts.length) return nothing(none);
  const at = firsts.findIndex((f) => f.group.contains(document.activeElement));
  focusOn(firsts[(at + 1) % firsts.length]!.first);
}

function goList() {
  const root = scope();
  if (!root) return;
  const groups = new Map<Element, HTMLElement>();
  for (const row of root.querySelectorAll<HTMLElement>("[data-row-open], tbody > tr, li")) {
    const group = row.parentElement!;
    if (groups.has(group) || !visible(row) || row.closest("nav, [role='tablist']")) continue;
    const first = row.matches("[data-row-open]") ? row : focusables(row)[0];
    if (first) groups.set(group, first);
  }
  goNextOf([...groups].map(([group, first]) => ({ group, first })), "There is no list to open here.");
}

function goTabs() {
  const root = scope();
  const lists = root ? [...root.querySelectorAll<HTMLElement>("[role='tablist']")].filter(visible) : [];
  goNextOf(
    lists.flatMap((group) => {
      const first = group.querySelector<HTMLElement>("[role='tab'][aria-selected='true']") ?? focusables(group)[0];
      return first ? [{ group, first }] : [];
    }),
    "There are no tabs on this page.",
  );
}

function goDecision() {
  const root = scope();
  if (!root) return;
  const near = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("tr, li, [data-row-open]");
  const inside = (box: Element) =>
    [...box.querySelectorAll("[data-actions]")].flatMap(focusables)[0] ?? focusables(box).find((b) => VERDICT.test(wordsOf(b)));
  const to = (near && root.contains(near) && inside(near)) || inside(root);
  if (!to) return nothing("There is nothing to decide here.");
  focusOn(to);
}

function goMenu() {
  const menu = [...document.querySelectorAll<HTMLElement>(NAV)].find(visible);
  if (!menu) return document.querySelector<HTMLElement>("[data-key='menu']")?.click();
  const links = focusables(menu);
  const to = links.find((a) => a.closest("nav") && a.getAttribute("aria-current") === "page") ?? links.find((a) => a.closest("nav")) ?? links[0];
  if (to) focusOn(to);
}

/** The search box of the menu. On a small screen the menu is opened for it first. */
function goMenuSearch() {
  const open = openDialog();
  if (open && !open.matches(NAV)) return;
  const into = () => {
    const box = [...document.querySelectorAll<HTMLInputElement>("[data-key='menu-search']")].find(visible);
    if (!box) return false;
    focusOn(box);
    box.select();
    return true;
  };
  if (into()) return;
  const button = document.querySelector<HTMLElement>("[data-key='menu']");
  if (!button || !visible(button)) return;
  button.click();
  let tries = 0;
  const timer = setInterval(() => (into() || ++tries > 10) && clearInterval(timer), 50);
}

function goPager(next: boolean) {
  const word = next ? /^next( page)?$/i : /^prev(ious)?( page)?$/i;
  const root = scope();
  const button = root && [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => visible(b) && word.test(wordsOf(b)));
  if (!button) return nothing("This list has one page.");
  if (button.disabled) return nothing(next ? "This is the last page." : "This is the first page.");
  button.click();
}

/** Opens a header menu, as Enter on it would. */
function pressHeader(key: string) {
  const button = document.querySelector<HTMLElement>(`[data-key='${key}']`);
  if (!button || !visible(button)) return;
  button.focus();
  // The header's menus open on a key press, not on a click made by a script.
  if (button.getAttribute("aria-haspopup") === "menu") button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  else button.click();
}

function goChat() {
  const dock = () => document.querySelector<HTMLElement>("[data-chat-dock]");
  const into = (any = false) => {
    const box = dock();
    const to = box && (box.querySelector<HTMLElement>("textarea, input[type='search']") ?? (any ? focusables(box)[0] : null));
    if (to) focusOn(to);
    return !!to;
  };
  if (into()) return;
  pressHeader("chat");
  // The chat window's code and its list load after the press.
  let tries = 0;
  const timer = setInterval(() => (into(tries >= 20) || ++tries > 20) && clearInterval(timer), 100);
}

/** `true`: works over an open dialog as well, inside it. */
const ALT: Record<string, [act: () => void, inDialog: boolean]> = {
  KeyM: [goMenu, false],
  KeyQ: [goMenuSearch, true],
  KeyG: [() => focusPage(), false],
  KeyS: [goSearch, true],
  KeyL: [goList, true],
  KeyT: [goTabs, true],
  KeyN: [goNew, true],
  KeyA: [goDecision, true],
  KeyO: [
    () => {
      const box = headerSearch();
      if (box) focusOn(box);
      else nothing("There is no order search here. Alt+Q searches the menu.");
    },
    false,
  ],
  KeyB: [() => pressHeader("bell"), false],
  KeyC: [goChat, false],
  KeyU: [() => pressHeader("account"), false],
  KeyH: [openKeyboardHelp, true],
  PageDown: [() => goPager(true), true],
  PageUp: [() => goPager(false), true],
};

/** The row each page was left from, so coming back lands on it. */
const leftFrom = new Map<string, { text: string; at: number }>();
const rowText = (row: Element) => (row.textContent ?? "").slice(0, 40);
const openRows = () => [...(page()?.querySelectorAll<HTMLElement>("[data-row-open]") ?? [])].filter(visible);

export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyS") {
        // Also stops the browser's own "save this page" window.
        e.preventDefault();
        if (!e.repeat) goSave();
        return;
      }
      // Ctrl+Alt together is AltGr on some keyboards: it types a character.
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const found = ALT[e.code];
      if (!found) return;
      e.preventDefault();
      if (e.repeat || (e.target as HTMLElement | null)?.closest?.("[role='menu']")) return;
      const [act, inDialog] = found;
      if (inDialog || !openDialog()) act();
    };
    // Before the page's own handlers, so a box or list does not take the key first.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // Remember the row a page is left from.
  useEffect(() => {
    const remember = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Enter" && e.key !== " ") return;
      const row = (e.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-row-open]");
      if (row && page()?.contains(row)) leftFrom.set(window.location.pathname, { text: rowText(row), at: openRows().indexOf(row) });
    };
    // The menu link of the page already open changes nothing, but still leads to the page.
    const samePage = (e: MouseEvent) => {
      const link = (e.target as HTMLElement | null)?.closest?.<HTMLAnchorElement>(`${NAV} a[href]`);
      if (link && link.pathname === window.location.pathname) setTimeout(focusPage);
    };
    document.addEventListener("keydown", remember, true);
    document.addEventListener("click", remember, true);
    document.addEventListener("click", samePage);
    return () => {
      document.removeEventListener("click", samePage);
      document.removeEventListener("keydown", remember, true);
      document.removeEventListener("click", remember, true);
    };
  }, []);

  // A new page takes the focus from the menu or the header, so Tab starts at the page. resolvedLocation:
  // the page asked for is still loading while `location` already names it.
  const path = useRouterState({ select: (s) => s.resolvedLocation?.pathname });
  const before = useRef(path);
  useEffect(() => {
    if (!path || before.current === path) return;
    const first = before.current === undefined;
    before.current = path;
    if (first) return;
    const el = document.activeElement;
    // A page that put the focus in its own first box keeps it there.
    if (!el || el === document.body || el.closest(`${NAV}, header`)) focusPage();

    const left = leftFrom.get(path);
    if (!left) return;
    leftFrom.delete(path);
    const stop = () => {
      watch.disconnect();
      clearTimeout(timer);
      window.removeEventListener("keydown", stop, true);
      window.removeEventListener("pointerdown", stop, true);
    };
    const look = () => {
      const at = document.activeElement;
      if (at && at !== document.body && at !== page()) return stop();
      const rows = openRows();
      if (!rows.length) return;
      stop();
      const row = rows.find((r) => rowText(r) === left.text) ?? rows[Math.min(left.at, rows.length - 1)];
      // The router puts the scroll back by itself.
      row?.focus({ preventScroll: true });
    };
    const watch = new MutationObserver(look);
    const timer = setTimeout(stop, 5_000);
    window.addEventListener("keydown", stop, true);
    window.addEventListener("pointerdown", stop, true);
    if (page()) watch.observe(page()!, { childList: true, subtree: true });
    look();
    return stop;
  }, [path]);
}
