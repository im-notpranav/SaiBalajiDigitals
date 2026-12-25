/**
 * Makes wide tables fit their box, so a sideways scroll bar is the last resort (owner, 2026-12-25).
 *
 * A table that already fits is left exactly as it is. One that is too wide is tightened a step at a
 * time, and only as far as it needs: `data-fit="1"` lets headings wrap and trims the cell padding,
 * `data-fit="2"` also makes the text a little smaller. A table too wide even then is marked
 * `data-fit="scroll"`: it keeps step 1, scrolls, and its first column stays in view. The styles are
 * in styles.css. Phones are left alone: they show cards, or a table with its first column pinned.
 */
const BOX = ".overflow-x-auto, .overflow-auto";
const PHONE = 640;
const STEPS = [null, "1", "2"] as const;

function set(table: HTMLTableElement, fit: string | null) {
  if (fit === null) table.removeAttribute("data-fit");
  else table.setAttribute("data-fit", fit);
}

function fitTable(table: HTMLTableElement) {
  const box = table.closest<HTMLElement>(BOX);
  if (!box || box.clientWidth === 0) return;
  if (window.innerWidth < PHONE) return set(table, null);
  for (const step of STEPS) {
    set(table, step);
    if (box.scrollWidth <= box.clientWidth + 1) return;
  }
  set(table, "scroll");
}

/** Watch every table on the page, now and later. Returns a function that stops watching. */
export function watchTables(root: HTMLElement = document.body): () => void {
  const known = new Set<HTMLTableElement>();
  const boxes = new Map<Element, number>();
  const waiting = new Set<HTMLTableElement>();
  let frame = 0;

  const flush = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    for (const t of known) if (!t.isConnected) known.delete(t);
    for (const b of boxes.keys()) {
      if (b.isConnected) continue;
      sizes.unobserve(b);
      boxes.delete(b);
    }
    for (const t of waiting) if (t.isConnected) fitTable(t);
    waiting.clear();
  };
  /** For a change of size: on the next frame, as a resize watcher must not change sizes itself. */
  const later = (t: HTMLTableElement) => {
    waiting.add(t);
    frame ||= requestAnimationFrame(flush);
  };

  // Only a change of width matters: tightening a table changes its height, not its box's width.
  const sizes = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const width = (target as HTMLElement).clientWidth;
      if (boxes.get(target) === width) continue;
      boxes.set(target, width);
      target.querySelectorAll("table").forEach(later);
    }
  });

  const add = (t: HTMLTableElement) => {
    if (!known.has(t)) {
      known.add(t);
      const box = t.closest(BOX);
      if (box && !boxes.has(box)) {
        boxes.set(box, -1);
        sizes.observe(box);
      }
    }
    waiting.add(t);
  };

  const changes = new MutationObserver((records) => {
    for (const r of records) {
      const inside = (r.target instanceof Element ? r.target : r.target.parentElement)?.closest(
        "table",
      );
      if (inside) add(inside);
      r.addedNodes.forEach((n) => {
        if (!(n instanceof HTMLElement)) return;
        if (n instanceof HTMLTableElement) add(n);
        else n.querySelectorAll("table").forEach(add);
      });
    }
    // At once, before the browser paints, so a wide table is never seen untightened.
    if (waiting.size) flush();
  });

  root.querySelectorAll("table").forEach(add);
  flush();
  changes.observe(root, { childList: true, subtree: true, characterData: true });
  // Text measured before the web font arrives has another width.
  let stopped = false;
  void document.fonts?.ready.then(() => !stopped && known.forEach(later));

  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
    changes.disconnect();
    sizes.disconnect();
  };
}
