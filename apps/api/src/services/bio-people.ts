import { empCode } from "../utils/emp-code";

/** The digits a number and an employee code share: 0105, SBD105 and 105 are the same. */
export const plainNumber = (code: string) => empCode(code.trim().toUpperCase()).replace(/^0+(?=.)/, "");

/** Too common to tell two people apart. */
const COMMON = new Set(["md", "mohd", "mohammad", "mohammed", "muhammad", "syed", "ali", "kumar", "new", "helper"]);
const words = (name: string) => (name.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w.length > 2 && !COMMON.has(w));

/** The same word, or one letter apart in a longer one: names are spelt more than one way. */
function alike(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 5 || long.length - short.length > 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.slice(short.length === long.length ? i + 1 : i) === long.slice(i + 1);
}

/** At least one telling word in common: enough to trust a number that is also the person's code. */
export const sharesName = (a: string, b: string) => words(a).some((x) => words(b).some((y) => alike(x, y)));

/** Every telling word of the shorter name is in the longer one, two at the least, in any order. */
export function sameName(a: string, b: string): boolean {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length) as [string[], string[]];
  return short.length > 1 && short.every((x) => long.some((y) => alike(x, y)));
}

interface Account { id: number; name: string; username: string }
export type Hint =
  /** Code and name both agree: safe to link together with the others like it. */
  | { kind: "same"; user_id: number }
  /** The name is theirs, the code is not: to be looked at one by one. */
  | { kind: "name"; user_id: number }
  /** The code is theirs, and the list has no name to compare. */
  | { kind: "code"; user_id: number }
  /** The code is someone else's in the CRM. */
  | { kind: "clash"; user_id: number };

/** Who each unlinked person of the list may be in the CRM. Nothing here is linked by itself. */
export function hintsFor(people: { number: string; name: string | null; user_id: number | null }[], accounts: Account[]): Map<string, Hint> {
  const byCode = new Map(accounts.map((u) => [plainNumber(u.username), u]));
  const taken = new Set(people.flatMap((p) => (p.user_id === null ? [] : [p.user_id])));
  const hints = new Map<string, Hint>();
  const open = people.filter((p) => p.user_id === null);
  for (const p of open) {
    const u = byCode.get(p.number);
    if (!u || taken.has(u.id) || !p.name || !sharesName(p.name, u.name)) continue;
    hints.set(p.number, { kind: "same", user_id: u.id });
  }
  for (const h of hints.values()) taken.add(h.user_id);
  for (const p of open) {
    if (hints.has(p.number)) continue;
    const named = p.name ? accounts.filter((u) => !taken.has(u.id) && sameName(p.name!, u.name)) : [];
    const coded = byCode.get(p.number);
    if (named.length === 1) hints.set(p.number, { kind: "name", user_id: named[0]!.id });
    else if (coded && p.name) hints.set(p.number, { kind: "clash", user_id: coded.id });
    else if (coded && !taken.has(coded.id)) hints.set(p.number, { kind: "code", user_id: coded.id });
  }
  return hints;
}
