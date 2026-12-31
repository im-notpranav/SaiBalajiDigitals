import { cleanName } from "@/components/master-library/names";
import { titleCase } from "./title-case";

/** How client, line item and location names are spelt. The same rules as apps/api/src/utils/master-names.ts. */

/** Short forms kept in capitals however they are typed. */
const SHORT_FORMS = new Set(["acm", "acp", "aiims", "atm", "cnc", "frp", "gsb", "icici", "idbi", "idfc", "lcd", "led", "mdf", "nlb", "pvc", "uv", "wpc"]);
/** Ordinary words of up to three letters, so "SUN BOARD" becomes "Sun Board" while "LIC INDIA" keeps "LIC". */
const SHORT_WORDS = new Set(["and", "big", "box", "for", "in", "new", "of", "old", "on", "out", "sun", "the", "top"]);

/** Kept small inside a name: "Bank of India" (owner, 2026-12-30). */
const SMALL_WORDS = new Set(["and", "at", "by", "for", "from", "in", "of", "on", "the", "to", "with"]);

/**
 * Makes "Bank Of India" "Bank of India". Only between two other words: the first and the last word, and one
 * beside a dash or a bracket, keep their capital. "OF" in capitals is left alone. Same as
 * apps/api/src/utils/master-names.ts.
 */
export const smallWords = (name: string): string =>
  name.replace(/\S+/g, (word, at: number) =>
    SMALL_WORDS.has(word.toLowerCase()) && word !== word.toUpperCase() && /[\p{L}\p{M}\p{N}&,.'’)]\s+$/u.test(name.slice(0, at)) && /^\s+[\p{L}\p{N}&]/u.test(name.slice(at + word.length))
      ? word.toLowerCase()
      : word,
  );

/**
 * A capital on each word (owner, 2026-12-26): "sun board printing" is saved as "Sun Board Printing".
 * Capitals inside a word ("BigC") and words with digits ("12mm") stay as typed. Words in capitals
 * are only touched when the whole name is in capitals, and likely short forms are left alone. Words like "of" stay small (smallWords).
 */
export function properName(raw: string): string {
  const name = cleanName(raw);
  const words = name.match(/\p{L}+/gu) ?? [];
  const shouting = !/\p{Ll}/u.test(name);
  const capitals = name.replace(/[\p{L}\p{M}\p{N}'’]+/gu, (word) => {
    const lower = word.toLowerCase();
    if (SHORT_FORMS.has(lower)) return word.toUpperCase();
    if (/\p{N}/u.test(word)) return word;
    const capital = lower.replace(/\p{L}/u, (c) => c.toUpperCase());
    if (word === lower) return capital;
    if (!shouting) return word;
    if (SHORT_WORDS.has(lower) || SMALL_WORDS.has(lower)) return capital;
    // "HDFC" has no vowel; a word standing alone needs six letters to be sure it is a word.
    return /[aeiouy]/.test(lower) && lower.length >= (words.length === 1 ? 6 : 4) ? capital : word;
  });
  return smallWords(capitals);
}

/** A saved name as the screen shows it: a capital on each word, small words small, also in names saved before 2026-12-30. */
export const shownName = (name: string): string => smallWords(titleCase(name));

/**
 * The name box while it is typed in: words are corrected at each space. Words in capitals wait until the
 * box is left, because "SUN" may be the start of "SUN BOARD".
 */
export function nameAsTyped(next: string, before: string): string {
  if (next.length <= before.length || !/\S\s$/.test(next)) return next;
  // The x stands for the word still to come, so "bank of " already reads "Bank of ".
  return /\p{Ll}/u.test(next) ? properName(`${next}x`).slice(0, -1) : next;
}
