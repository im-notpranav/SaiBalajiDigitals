import { prisma } from "./prisma";

/** Every client's short name by lower-cased full name, archived clients too. */
export async function shortNameMap(): Promise<Record<string, string>> {
  const rows = await prisma.client.findMany({
    where: { short_name: { not: null } },
    select: { name: true, short_name: true },
  });
  const names: Record<string, string> = {};
  for (const r of rows) if (r.short_name?.trim()) names[r.name.trim().toLowerCase()] = r.short_name.trim();
  return names;
}

/** A lookup from a full client name to its short name; the full name when it has none. */
export async function shortNames(): Promise<(full: string) => string> {
  const names = await shortNameMap();
  return (full) => names[full.trim().toLowerCase()] ?? full;
}

type Name = { full: string; short: string };
let cached: { at: number; names: Name[] } | null = null;
/** The names change rarely and are read with every notification list, so they are kept a minute. */
async function namesCached(): Promise<Name[]> {
  if (cached && Date.now() - cached.at < 60_000) return cached.names;
  const map = await shortNameMap();
  // The longest first, so "Ratnadeep Retail Pvt Ltd" goes before "Ratnadeep Retail". A very short
  // full name could be an ordinary word, so it is left as it is.
  const names = Object.entries(map)
    .filter(([full, short]) => full.length > 3 && full !== short.toLowerCase())
    .map(([full, short]) => ({ full, short }))
    .sort((a, b) => b.full.length - a.full.length);
  cached = { at: Date.now(), names };
  return names;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Each text with every full client name in it replaced by the short one (owner, 2026-12-24). */
export function shortenWith(names: { full: string; short: string }[], texts: string[]): string[] {
  const all = texts.join("\n").toLowerCase();
  const found = names.filter((n) => all.includes(n.full));
  if (!found.length) return texts;
  const by = new Map(found.map((n) => [n.full, n.short]));
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${found.map((n) => escapeRe(n.full)).join("|")})(?![\\p{L}\\p{N}])`, "giu");
  return texts.map((t) => t.replace(re, (m) => by.get(m.toLowerCase()) ?? m));
}

/** `shortenWith` over the clients in the Master Library. The texts as they are if the names cannot be read. */
export async function shortenClients(texts: string[]): Promise<string[]> {
  try {
    return shortenWith(await namesCached(), texts);
  } catch (err) {
    console.error("Client short names could not be read:", err);
    return texts;
  }
}

/** Notifications as they are shown: with short client names, old ones included. */
export async function withShortClients<T extends { title: string; body: string }>(notes: T[]): Promise<T[]> {
  const texts = await shortenClients(notes.flatMap((n) => [n.title, n.body]));
  return notes.map((n, i) => ({ ...n, title: texts[i * 2]!, body: texts[i * 2 + 1]! }));
}

/** Full names of the clients whose short name matches a search, which orders store in full. */
export async function clientsByShortName(q: string): Promise<string[]> {
  const term = q.trim();
  if (!term) return [];
  const rows = await prisma.client.findMany({ where: { short_name: { contains: term, mode: "insensitive" } }, select: { name: true }, take: 200 });
  return rows.map((r) => r.name);
}
