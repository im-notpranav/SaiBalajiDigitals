import { prisma } from "../utils/prisma";

/** Names of the people known only by their number on the machine. */
export async function listedPeople(rows: { number: string | null }[]) {
  const numbers = [...new Set(rows.flatMap((r) => (r.number ? [r.number] : [])))];
  const people = numbers.length ? await prisma.bioPerson.findMany({ where: { number: { in: numbers } }, select: { number: true, name: true, designation: true } }) : [];
  return new Map(people.map((p) => [p.number, p]));
}

/** Whose request it is, by account or by number. */
export const attendancePersonName = async (r: { user?: { name: string } | null; number: string | null }) =>
  r.user?.name ?? (await listedPeople([r])).get(r.number ?? "")?.name ?? r.number ?? "Someone";
