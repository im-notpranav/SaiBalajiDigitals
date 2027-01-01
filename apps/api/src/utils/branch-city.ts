import type { Prisma } from "@prisma/client";
import type { prisma } from "./prisma";

/**
 * A branch's own city is its Base City, with every area of it (owner, 2027-01-01): nothing in Bangalore
 * is Out of Base City for the Bangalore branch, nor in Vijayawada for that one. By branch code, as the
 * names a city goes by. Migration 20270220000000 did the same for the places already there; keep in step.
 */
const CITIES: Record<string, { city: string; districts: string }> = {
  BLR: { city: "bangalore|bengaluru", districts: "bangalore|bengaluru" },
  // The city lies in NTR district, which was part of Krishna.
  VJA: { city: "vijayawada|vijaywada", districts: "vijayawada|vijaywada|ntr|krishna" },
};

/** A road to the city, or the countryside around it, is not the city. */
const NOT_THE_CITY = /\b(rural|road|rd|route|highway|bypass)\b/i;

/**
 * The code of the branch whose city a place is in, or null. Its name counts only when its district is
 * not known or is the city's: "Bangalore Bakery" in Hyderabad district is in Hyderabad.
 */
export function cityBranchCode(a: { name: string; district?: string | null }): string | null {
  const district = (a.district ?? "").trim();
  for (const [code, { city, districts }] of Object.entries(CITIES)) {
    if (new RegExp(`^(${city})( urban)?$`, "i").test(district)) return code;
    const fits = new RegExp(`^((${districts})( urban)?)?$`, "i").test(district);
    if (fits && new RegExp(`\\b(${city})\\b`, "i").test(a.name) && !NOT_THE_CITY.test(a.name)) return code;
  }
  return null;
}

/** That branch's id, or null when the place is in no branch's own city. */
export async function cityBranchId(
  db: Prisma.TransactionClient | typeof prisma,
  a: { name: string; district?: string | null },
): Promise<number | null> {
  const code = cityBranchCode(a);
  return code ? ((await db.branch.findUnique({ where: { code }, select: { id: true } }))?.id ?? null) : null;
}
