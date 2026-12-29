/** Words that stay as they are: emails, links, paths, file names, codes (uv5, a_b) and names like iPhone. */
const AS_IS = /[@_\\]|:\/\/|^\/|^www\.|\p{L}\.\p{L}|\p{L}\d|\d\p{L}|\p{Ll}\p{Lu}/u;

/**
 * "Bill requested by the CSM" -> "Bill Requested By The CSM" (owner, 2026-12-29). Only first letters
 * change, so CSM, GST and order numbers keep theirs. On screen the style sheet does this
 * (styles.css, text-transform); this is for text it cannot reach. Same as apps/api/src/utils/title-case.ts.
 */
export const titleCase = (text: string): string =>
  text.replace(/\S+/g, (word) =>
    AS_IS.test(word)
      ? word
      : word.replace(/(^|[^\p{L}\p{M}'’])(\p{Ll})/gu, (_, before: string, letter: string) => before + letter.toUpperCase()),
  );

/** The browser's own yes/no box. */
export const askConfirm = (text: string): boolean => window.confirm(titleCase(text));

/** Tooltips (title="...") are drawn by the browser, out of the style sheet's reach: set as the mouse gets there. */
export function installTooltipCase(): void {
  document.addEventListener("mouseover", (e) => {
    const el = e.target instanceof Element ? e.target.closest("[title]") : null;
    if (!el || el.closest(".as-typed")) return;
    const now = el.getAttribute("title") ?? "";
    const next = titleCase(now);
    if (next !== now) el.setAttribute("title", next);
  });
}
