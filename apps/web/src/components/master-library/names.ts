import type { MasterEntry, MasterKind } from "@/api/masterLibrary";

/**
 * The same name rules as the API (apps/api/src/utils/master-names.ts), used on screen to warn
 * about a lookalike while the admin types. The server still decides.
 */

export function cleanName(raw: string): string {
  return raw.normalize("NFKC").replace(/\s+/g, " ").trim();
}

export function lowerKey(raw: string): string {
  return cleanName(raw).toLowerCase();
}

/** "Big C", "BigC" and "BIG-C" all give "bigc". */
export function nameKey(raw: string): string {
  const lower = lowerKey(raw);
  const key = lower
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, "and")
    .replace(/[^\p{L}\p{N}]/gu, "");
  return key || lower;
}

/** An entry other than `exceptId` that the name would clash with, if any. */
export function clashOf(entries: MasterEntry[], name: string, exceptId?: number): MasterEntry | undefined {
  const n = cleanName(name);
  if (!n) return undefined;
  const others = entries.filter((e) => e.id !== exceptId);
  return (
    others.find((e) => lowerKey(e.name) === lowerKey(n)) ?? others.find((e) => nameKey(e.name) === nameKey(n))
  );
}

const phoneKey = (raw: unknown) => String(raw ?? "").replace(/\D/g, "").slice(-10);

/**
 * The name a new cash customer is saved under, as the server works it out (utils/cash-customer): a
 * name already in the list with another phone is a different customer, and takes the area.
 * `clash` is the client it still matches.
 */
export function cashNameOf(entries: MasterEntry[], name: string, area: string, phone: string): { name: string; clash?: MasterEntry } {
  const first = clashOf(entries, name);
  if (!first) return { name };
  if (!area.trim() || phoneKey(phone).length < 10 || phoneKey(first.contact_number) === phoneKey(phone)) return { name: first.name, clash: first };
  const full = `${name} - ${cleanName(area)}`;
  return { name: full, clash: clashOf(entries, full) };
}

/**
 * True when every word typed is in the entry's name, code or other details. "BigC" finds "Big C".
 */
export function entryMatches(e: MasterEntry, query: string): boolean {
  const terms = lowerKey(query).split(" ").filter(Boolean);
  if (!terms.length) return true;
  const text = [e.name, e.code, e.short_name, e.gstin, e.contact_person, e.csm_shown, ...(e.branch_csms ?? []).map((r) => r.backup?.name), e.hsn_code, e.district, e.state]
    .filter(Boolean).join(" ").toLowerCase();
  return terms.every((t) => text.includes(t)) || nameKey(e.name).includes(nameKey(query));
}

/** How many single-letter changes turn one text into the other, up to `max` + 1. */
function slips(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/**
 * Stored names that may be the one being added, closest first: the same letters, one inside the
 * other, a slip or two apart, or sharing a long word. Wider than the API's duplicate rule on
 * purpose: the admin decides.
 */
export function lookalikes<T extends { name: string }>(entries: T[], name: string): T[] {
  const key = nameKey(name);
  if (key.length < 3) return [];
  const words = lowerKey(name).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4);
  const score = (e: T) => {
    const k = nameKey(e.name);
    if (k === key) return 0;
    const max = key.length >= 9 ? 2 : key.length >= 5 ? 1 : 0;
    if (max && slips(k, key, max) <= max) return 1;
    if (k.length >= 4 && (k.includes(key) || key.includes(k))) return 2;
    const has = lowerKey(e.name).split(/[^\p{L}\p{N}]+/u);
    return words.some((w) => has.includes(w)) ? 3 : 9;
  };
  return entries
    .map((e) => ({ e, s: score(e) }))
    .filter((x) => x.s < 9)
    .sort((a, b) => a.s - b.s || byName(a.e, b.e))
    .map((x) => x.e);
}

/** Alphabetical, ignoring case, with numbers in number order ("Store 2" before "Store 10"). */
export const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true }) || a.name.localeCompare(b.name);

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;

/** "12 orders", "340 items", "8 stores · 3 jobs", or "Not used". */
export function usageText(kind: MasterKind, e: Pick<MasterEntry, "uses" | "usage">): string {
  if (!e.usage) return "Not used";
  const u = e.uses;
  if (kind === "CLIENT") return plural(u.orders ?? 0, "order");
  if (kind === "MEDIA") return plural(u.items ?? 0, "item");
  return [u.stores ? plural(u.stores, "store") : null, u.jobs ? plural(u.jobs, "job") : null].filter(Boolean).join(" · ");
}

/** What the usage counts are, for the "records move" line of a merge. */
export const RECORD_WORD: Record<MasterKind, string> = {
  CLIENT: "orders",
  MEDIA: "order items",
  LOCATION: "stores and jobs",
};
