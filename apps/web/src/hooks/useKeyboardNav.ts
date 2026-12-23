import { useEffect } from "react";

/**
 * Arrow keys and Enter for the buttons of the whole portal (owner, 2026-12-22).
 *
 * - Left and Right move between the buttons that sit together: Approve and Reject, the buttons at
 *   the foot of a dialog, the tabs above a list. With nothing focused they go to the first
 *   decision on the page (a group marked `data-actions`).
 * - Up and Down move to the same button in the row or card above or below.
 * - Enter presses the focused button (the browser does that). In a one-line box of a dialog with
 *   no form of its own, it presses the dialog's main button, unless that button deletes or rejects.
 *
 * Fields, menus and pick-lists keep their own arrow keys: this only acts on a key nothing else used.
 */

const FOCUSABLE = "button:not([disabled]), a[href], [data-row-open]";
const ROW = "tr, li, [data-row]";
/** Groups where any arrow key moves along. */
const GROUP = "[role='tablist'], [role='radiogroup'], [data-dialog-footer]";
const OWN_ARROWS = "[role='combobox'], [role='menuitem'], [role='option'], [role='slider'], [data-own-keys]";

const visible = (el: Element) => el.getClientRects().length > 0;
const focusables = (box: Element) => [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
const isField = (el: Element) => el.matches("input, textarea, select, [contenteditable='true']");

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
  const row = el.closest<HTMLElement>(ROW);
  if (!row) return null;
  const at = focusables(row).indexOf(el);
  const text = el.textContent?.trim();
  let next = step === 1 ? row.nextElementSibling : row.previousElementSibling;
  for (; next; next = step === 1 ? next.nextElementSibling : next.previousElementSibling) {
    if (!next.matches(ROW)) continue;
    if (el === row) {
      if (next.matches("[data-row-open]")) return next as HTMLElement;
      continue;
    }
    const found = focusables(next);
    if (found.length) return found.find((b) => text && b.textContent?.trim() === text) ?? found[Math.min(at, found.length - 1)]!;
  }
  return null;
}

/** The button a dialog is for: the last one at its foot. */
export function mainButton(dialog: Element): HTMLButtonElement | null {
  const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("[data-dialog-footer] button")].filter(visible);
  return buttons[buttons.length - 1] ?? null;
}
export const isDestructive = (button: Element) => button.classList.contains("bg-destructive");

function onEnter(e: KeyboardEvent, el: HTMLElement) {
  if (e.repeat || !el.matches("input:not([type='checkbox']):not([type='radio']):not([type='file'])")) return;
  const field = el as HTMLInputElement;
  if (field.form || field.matches(OWN_ARROWS) || /^search/i.test(field.placeholder)) return;
  const dialog = field.closest("[role='dialog'], [role='alertdialog']");
  const button = dialog && mainButton(dialog);
  if (!button || button.disabled || isDestructive(button)) return;
  e.preventDefault();
  button.click();
}

function onArrow(e: KeyboardEvent, el: HTMLElement | null) {
  const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
  const sideways = e.key === "ArrowRight" || e.key === "ArrowLeft";
  const go = (to: HTMLElement | null | undefined) => {
    if (!to) return;
    e.preventDefault();
    to.focus();
    to.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Tabs and one-of-many choices change with the arrow, as they do everywhere else.
    if (to.matches("[role='tab'], [role='radio']")) to.click();
  };

  // Nothing focused: start at the first decision. Up and Down stay with the page's scrolling.
  if (!el || el === document.body) {
    if (sideways) go([...document.querySelectorAll("[data-actions]")].flatMap(focusables)[0]);
    return;
  }
  if (el.matches("[role='dialog'], [role='alertdialog']")) return go(mainButton(el));
  if (isField(el) || el.matches(OWN_ARROWS) || !el.matches(FOCUSABLE)) return;

  if (!sideways && !el.closest(GROUP)) return go(inNextRow(el, forward ? 1 : -1));

  const items = el.matches("[data-row-open]") ? focusables(el) : beside(el);
  if (!items.length) return;
  const at = items.indexOf(el);
  go(at < 0 ? items[forward ? 0 : items.length - 1] : items[(at + (forward ? 1 : -1) + items.length) % items.length]);
}

export function useKeyboardNav() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const el = document.activeElement as HTMLElement | null;
      if (e.key === "Enter") {
        if (el) onEnter(e, el);
      } else if (e.key.startsWith("Arrow")) onArrow(e, el);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}
