import { useEffect } from "react";

/**
 * Arrow keys and Enter for the whole portal (owner, 2026-12-22 and 2026-12-28: everything must work
 * without a mouse). The Alt and Ctrl shortcuts are in useShortcuts.ts.
 *
 * - Left and Right move between the buttons that sit together: Approve and Reject, the buttons at
 *   the foot of a dialog, the tabs above a list. With nothing focused they go to the first
 *   decision on the page (a group marked `data-actions`).
 * - Up and Down move to the same button in the row or card above or below. Where there is none,
 *   they go to the nearest control that way. Home and End go to the first and last row.
 * - In the menu, Up and Down move along it, Right opens a module or goes to the page, Left folds
 *   the module, and Esc goes back to the page.
 * - Enter presses the focused button (the browser does that). In a box it goes to the next box, and
 *   after the last one to the button that saves, which the next Enter presses. Shift+Enter starts a
 *   new line in a box of several lines. A search box keeps its own Enter. On a phone, which has no
 *   Shift+Enter, Enter still starts a new line in a box of several lines.
 *
 * Fields, menus and pick-lists keep their own arrow keys: this only acts on a key nothing else used.
 */

const FOCUSABLE = "button:not([disabled]), a[href], [data-row-open]";
/** Fields too: what the nearest-control search may land on. */
const ANY = `${FOCUSABLE}, input:not([disabled]):not([type='file']):not([type='hidden']), select:not([disabled]), textarea:not([disabled])`;
const ROW = "tr, li, [data-row]";
/** Groups where any arrow key moves along. */
const GROUP = "[role='tablist'], [role='radiogroup'], [data-dialog-footer]";
const OWN_ARROWS = "[role='combobox'], [role='menuitem'], [role='option'], [role='slider'], [data-own-keys]";
const DIALOG = "[role='dialog'], [role='alertdialog']";
export const NAV = "[data-nav-menu]";

/** On screen, and not inside a folded module of the menu. */
export const visible = (el: Element) => el.getClientRects().length > 0 && !el.closest("[inert]");
const pick = (box: Element, selector: string) =>
  [...box.querySelectorAll<HTMLElement>(selector)].filter((el) => visible(el) && !el.matches("[tabindex='-1']:not([role='tab'], [role='radio'])"));
export const focusables = (box: Element) => pick(box, FOCUSABLE);
const isField = (el: Element) => el.matches("input:not([type='checkbox']), textarea, select, [contenteditable='true']");
/** A one-line text box has no use for Up and Down, unless it shows suggestions. */
const isPlainText = (el: Element) =>
  el.matches("input:not([type]), input[type='text'], input[type='search'], input[type='tel'], input[type='email']") &&
  !el.matches("[list], [aria-autocomplete], [aria-expanded]");

export function focusOn(el: HTMLElement) {
  el.focus();
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** The page itself takes the focus, so the next Tab starts at its top and not at the menu's. */
export const focusPage = () => document.getElementById("page")?.focus({ preventScroll: true });

/** The dialog or side sheet on top, else null. A small pop-over list is not one. */
export function openDialog(): HTMLElement | null {
  const open = [...document.querySelectorAll<HTMLElement>(DIALOG)].filter(
    (d) =>
      visible(d) &&
      d.dataset.state !== "closed" &&
      !d.closest("[data-radix-popper-content-wrapper]") &&
      // A floating Notes window leaves the rest of the page usable, including its shortcuts.
      (!d.hasAttribute("data-notes-window") || d.contains(document.activeElement)),
  );
  return open[open.length - 1] ?? null;
}

/** The buttons beside `el`: its marked group, or the nearest parent that holds more than one. */
function beside(el: HTMLElement): HTMLElement[] {
  const group = el.closest(`${GROUP}, [role='group'], [data-actions]`);
  if (group) return focusables(group);
  let box = el.parentElement;
  for (let i = 0; box && i < 3 && !box.matches("body, main"); i++, box = box.parentElement) {
    const found = focusables(box);
    if (found.length > 1) return found;
    if (box.matches(`${ROW}, section, [role='dialog']`)) break;
  }
  return [];
}

/** The same button in the next or previous row that has one. */
function inNextRow(el: HTMLElement, step: 1 | -1): HTMLElement | null {
  const row = el.closest<HTMLElement>(ROW) ?? el.closest<HTMLElement>("[data-row-open]");
  if (!row) return null;
  const at = focusables(row).indexOf(el);
  const text = el.textContent?.trim();
  let next = step === 1 ? row.nextElementSibling : row.previousElementSibling;
  for (; next; next = step === 1 ? next.nextElementSibling : next.previousElementSibling) {
    if (!next.matches(`${ROW}, [data-row-open]`) || !visible(next)) continue;
    if (el === row) {
      if (next.matches("[data-row-open]")) return next as HTMLElement;
      continue;
    }
    const found = focusables(next);
    if (found.length) return found.find((b) => text && b.textContent?.trim() === text) ?? found[Math.max(0, Math.min(at, found.length - 1))]!;
  }
  return null;
}

/** The first or last row that opens, in the list `el` is in. */
function endRow(el: HTMLElement, last: boolean): HTMLElement | null {
  const list = el.closest<HTMLElement>("[data-row-open]")?.parentElement;
  const rows = list ? [...list.children].filter((r): r is HTMLElement => r.matches("[data-row-open]") && visible(r)) : [];
  return rows[last ? rows.length - 1 : 0] ?? null;
}

/** The nearest control above, below or beside `el` on the screen, within the same page or dialog. */
function nearest(el: HTMLElement, key: string): HTMLElement | null {
  const box = el.closest(`${DIALOG}, main, header`);
  if (!box) return null;
  const from = el.getBoundingClientRect();
  const upright = key === "ArrowUp" || key === "ArrowDown";
  const forward = key === "ArrowDown" || key === "ArrowRight";
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const to of pick(box, ANY)) {
    if (to === el || to.contains(el) || el.contains(to)) continue;
    const r = to.getBoundingClientRect();
    const gap = upright ? (forward ? r.top - from.bottom : from.top - r.bottom) : forward ? r.left - from.right : from.left - r.right;
    if (gap < -4) continue;
    // How far it is out of line; nothing when the two overlap that way.
    const off = upright
      ? Math.max(0, r.left - from.right, from.left - r.right)
      : Math.max(0, r.top - from.bottom, from.top - r.bottom);
    // Sideways never leaves the line it is on.
    if (!upright && off > 0) continue;
    const start = upright ? Math.abs(r.left - from.left) : Math.abs(r.top - from.top);
    const score = Math.max(0, gap) + off * 2 + start * 0.05;
    if (score < bestScore) {
      bestScore = score;
      best = to;
    }
  }
  return best;
}

/** The button a dialog is for: the last one at its foot. */
export function mainButton(dialog: Element): HTMLButtonElement | null {
  const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("[data-dialog-footer] button")].filter(visible);
  return buttons[buttons.length - 1] ?? null;
}
export const isDestructive = (button: Element) => button.classList.contains("bg-destructive");

/** A phone or tablet: its keyboard has no Shift+Enter. */
export const isTouch = () => window.matchMedia("(pointer: coarse)").matches;

/** Boxes Enter moves on from. A pick-list, a switch and a button use Enter themselves. */
const ENTER_MOVES = "input:not([type='file'], [type='submit'], [type='button'], [type='reset'], [type='image']), textarea, button[role='checkbox']";
const ENTER_STOPS = "input:not([disabled], [readonly], [type='file'], [type='hidden']), select:not([disabled]), textarea:not([disabled], [readonly]), button:not([disabled], [role='tab'])";
/** Buttons Enter passes by on its way to the next box. Tab still stops at them. */
const PASSED = /^(cancel|close|back|clear|remove|delete|reset|discard|hide|show)\b/i;

const isSearch = (el: Element) =>
  el.matches("[type='search'], [role='searchbox']") || /^search/i.test(el.getAttribute("placeholder") ?? "") || /^search/i.test(el.getAttribute("aria-label") ?? "");

const isStop = (el: HTMLElement) => {
  if (!(el instanceof HTMLButtonElement) || el.hasAttribute("role")) return true;
  if (el.type === "submit" && el.form) return true;
  const words = el.textContent?.trim();
  return !!words && !PASSED.test(words);
};

/** Another answer to the same one-of-many question. */
const sameChoice = (a: HTMLElement, b: HTMLElement) =>
  a instanceof HTMLInputElement && b instanceof HTMLInputElement && a.type === "radio" && b.type === "radio" && !!a.name && a.name === b.name;

/** Where Enter goes from `el`: "stay" where the form cannot be saved yet, null where there is nothing. */
function afterField(el: HTMLElement): HTMLElement | "stay" | null {
  const next = (box: Element) =>
    pick(box, ENTER_STOPS).find((to) => el.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING && isStop(to) && !sameChoice(el, to));
  const form = el.closest("form");
  if (form) {
    const to = next(form);
    if (to) return to;
    const submits = [...form.elements].filter((b): b is HTMLButtonElement => b instanceof HTMLButtonElement && b.type === "submit" && visible(b));
    if (submits.length) return submits.find((b) => !b.disabled) ?? "stay";
  }
  const dialog = el.closest(DIALOG);
  if (!dialog) return next(el.closest("main")!) ?? null;
  const button = mainButton(dialog);
  return next(dialog) ?? (button?.disabled ? "stay" : button);
}

function onEnter(e: KeyboardEvent, el: HTMLElement) {
  if (e.repeat) {
    // Enter still held down from opening a dialog must not also answer it, nor run through its boxes.
    if (el.matches("button, a[href], input") || (el.matches("textarea") && !isTouch())) e.preventDefault();
    return;
  }
  if (!el.matches(ENTER_MOVES) || !el.closest(`${DIALOG}, main`) || isSearch(el)) return;
  // A box that shows its suggestions takes Enter to pick one.
  if (el.matches("input[aria-expanded='true']")) return;
  const lines = el.matches("textarea");
  if (lines && isTouch()) return;
  const to = afterField(el);
  // Nowhere to go: a one-line box may still send its form, a longer one is only left.
  if (to || lines) e.preventDefault();
  if (!to && lines) el.blur();
  if (!to || to === "stay") return;
  focusOn(to);
  // As Tab does, so typing replaces what is there.
  if (to instanceof HTMLInputElement) to.select();
}

/** Keys inside the side menu. True when the key was used. */
function onMenuKey(key: string, el: HTMLElement, menu: Element): boolean {
  const inBox = isField(el);
  if (key === "Escape") {
    // The phone's drawer closes on Esc by itself.
    if (menu.closest(DIALOG)) return false;
    focusPage();
    return true;
  }
  if (key === "ArrowDown" || key === "ArrowUp") {
    // From the search box straight to what it found, past its own "Clear" button.
    const items = pick(menu, ANY).filter((i) => i === el || !i.matches("input + button"));
    const to = items[items.indexOf(el) + (key === "ArrowDown" ? 1 : -1)];
    if (to) focusOn(to);
    return true;
  }
  if (inBox || (key !== "ArrowRight" && key !== "ArrowLeft")) return false;
  const open = el.getAttribute("aria-expanded");
  if (open !== null) {
    if ((open === "true") === (key === "ArrowLeft")) el.click();
    return true;
  }
  const module = el.closest("[id]:not([role='dialog'])");
  const head = module && menu.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(module.id)}"]`);
  if (key === "ArrowLeft") {
    if (head) focusOn(head);
    return !!el.closest("nav");
  }
  if (!el.closest("nav") || menu.closest(DIALOG)) return false;
  focusPage();
  return true;
}

function onArrow(e: KeyboardEvent, el: HTMLElement | null) {
  const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
  const sideways = e.key === "ArrowRight" || e.key === "ArrowLeft";
  const go = (to: HTMLElement | null | undefined) => {
    if (!to) return;
    e.preventDefault();
    focusOn(to);
    // Tabs and one-of-many choices change with the arrow, as they do everywhere else.
    if (to.closest(GROUP) === el?.closest(GROUP) && to.matches("[role='tab'], [role='radio']")) to.click();
  };

  // Nothing focused: carry on from a row that has just gone (approved, say), or start at the first
  // decision. Otherwise Up and Down stay with the page's scrolling.
  if (!el || el === document.body || el.id === "page") {
    if (sideways) return go([...document.querySelectorAll("[data-actions]")].flatMap(focusables)[0]);
    return go(afterGoneRow());
  }
  if (el.matches(DIALOG)) return go(mainButton(el));
  // A closed pick-list that does not answer Down by itself.
  if (e.key === "ArrowDown" && el.matches("button[role='combobox'][aria-expanded='false']:not([data-own-keys])")) {
    e.preventDefault();
    return el.click();
  }
  if (!sideways && isPlainText(el) && !el.matches(OWN_ARROWS)) return go(nearest(el, e.key));
  if (isField(el) || el.matches(OWN_ARROWS) || !el.matches(`${FOCUSABLE}, input[type='checkbox']`)) return;

  if (!sideways && !el.closest(GROUP)) return go(inNextRow(el, forward ? 1 : -1) ?? nearest(el, e.key));

  const items = el.matches("[data-row-open]") ? focusables(el) : beside(el);
  if (!items.length) return go(nearest(el, e.key));
  const at = items.indexOf(el);
  go(at < 0 ? items[forward ? 0 : items.length - 1] : items[(at + (forward ? 1 : -1) + items.length) % items.length]);
}

/** Where the focus last was in a list, for when that row leaves it. */
let lastRow: { row: HTMLElement; list: HTMLElement; at: number } | null = null;

function rememberRow(e: FocusEvent) {
  const row = (e.target as HTMLElement).closest<HTMLElement>(`${ROW}, [data-row-open]`);
  const list = row?.parentElement;
  lastRow = row && list ? { row, list, at: [...list.children].indexOf(row) } : null;
}

function afterGoneRow(): HTMLElement | null {
  if (!lastRow || lastRow.row.isConnected || !lastRow.list.isConnected) return null;
  const rows = [...lastRow.list.children].filter(visible);
  const row = rows[Math.min(lastRow.at, rows.length - 1)] as HTMLElement | undefined;
  if (!row) return null;
  return row.matches("[data-row-open]") ? row : (focusables(row)[0] ?? null);
}

export function useKeyboardNav() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      // A tick box of ours refuses Enter, so it is asked before the check below.
      if (e.defaultPrevented && !(e.key === "Enter" && el?.matches("button[role='checkbox']"))) return;
      if (e.shiftKey) {
        // Shift+Enter is for a new line: in a one-line box it must not send the form.
        if (e.key === "Enter" && el?.matches("input") && el.closest(`${DIALOG}, main`) && !isSearch(el)) e.preventDefault();
        return;
      }
      const arrow = e.key.startsWith("Arrow");
      const menu = el?.closest(NAV);
      if (el && menu && (arrow || e.key === "Escape") && onMenuKey(e.key, el, menu)) return e.preventDefault();
      if (e.key === "Enter") {
        if (el) onEnter(e, el);
      } else if (arrow) onArrow(e, el);
      else if ((e.key === "Home" || e.key === "End") && el && !isField(el)) {
        const to = endRow(el, e.key === "End");
        if (!to) return;
        e.preventDefault();
        focusOn(to);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", rememberRow);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", rememberRow);
    };
  }, []);
}
