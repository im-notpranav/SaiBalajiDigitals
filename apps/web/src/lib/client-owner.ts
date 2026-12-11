/**
 * Client-sheet CSM words that mean no single CSM owns the client, so any CSM may open its
 * orders. Kept the same as OPEN_CSM_WORDS in the API (apps/api/src/utils/client-owner.ts).
 */
export const OPEN_CSM_WORDS = new Set(["", "sai balaji digitals", "sbd", "others", "other", "all", "any", "na", "n/a", "-"]);

/** A CSM name from the client sheet that should belong to someone (not a house word or blank). */
export const isNamedCsm = (name: string | null | undefined) => !OPEN_CSM_WORDS.has((name ?? "").trim().toLowerCase().replace(/\s+/g, " "));
