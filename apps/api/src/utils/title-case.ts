/** Words that stay as they are: emails, links, paths, file names, codes (uv5, a_b) and names like iPhone. */
const AS_IS = /[@_\\]|:\/\/|^\/|^www\.|\p{L}\.\p{L}|\p{L}\d|\d\p{L}|\p{Ll}\p{Lu}/u;

/**
 * "Bill requested by the CSM" -> "Bill Requested By The CSM" (owner, 2026-12-29). Only first letters
 * change, so CSM, GST and order numbers keep theirs. For phone alerts and Excel; on screen the
 * web app's style sheet does it. Same as apps/web/src/lib/title-case.ts.
 */
export const titleCase = (text: string): string =>
  text.replace(/\S+/g, (word) =>
    AS_IS.test(word)
      ? word
      : word.replace(/(^|[^\p{L}\p{M}'’])(\p{Ll})/gu, (_, before: string, letter: string) => before + letter.toUpperCase()),
  );
