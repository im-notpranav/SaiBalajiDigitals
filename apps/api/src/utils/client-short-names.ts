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
