import { empCode } from "../utils/emp-code";
import { prisma } from "../utils/prisma";
import { plainNumber } from "./bio-people";

/** A finger held twice: a second punch this soon after the first is not someone leaving. */
export const REPEAT_MS = 2 * 60_000;

/**
 * One day of the BioMax machines (owner, 2026-12-31): each person's first punch in and last punch
 * out, on whichever machine. The machine does not say which is which, so only the times count. A
 * number that belongs to nobody yet is a row of its own.
 */
export async function machineDayOf(day: string) {
  const [machines, punches] = await Promise.all([
    prisma.bioMachine.findMany({
      select: { id: true, name: true, last_seen: true, branch: { select: { name: true } }, punches: { select: { at: true, received_at: true }, orderBy: [{ received_at: "desc" }, { at: "desc" }], take: 1 } },
      orderBy: { id: "asc" },
    }),
    prisma.bioPunch.findMany({ where: { day: new Date(day) }, select: { machine_id: true, number: true, at: true }, orderBy: { at: "asc" } }),
  ]);
  const people = await prisma.bioPerson.findMany({
    where: { number: { in: [...new Set(punches.map((p) => plainNumber(p.number)))] } },
    select: { number: true, name: true, designation: true, user: { select: { id: true, name: true, username: true, role: true } } },
  });
  const owner = new Map(people.map((p) => [p.number, p]));
  const groups = new Map<string, { person: (typeof people)[number] | null; number: string; punches: { at: Date; machine_id: number }[] }>();
  for (const { machine_id, number: sent, at } of punches) {
    const number = plainNumber(sent);
    const person = owner.get(number) ?? null;
    // Someone with two numbers is still one person.
    const key = person?.user ? `u${person.user.id}` : number;
    const g = groups.get(key) ?? { person, number, punches: [] };
    g.punches.push({ at, machine_id });
    groups.set(key, g);
  }
  const rows = [...groups.values()].map(({ person, number, punches: all }) => {
    const first = all[0]!.at;
    const last = all[all.length - 1]!.at;
    const left = last.getTime() - first.getTime() >= REPEAT_MS;
    const user = person?.user ?? null;
    return {
      user: user && { id: user.id, name: user.name, role: user.role, emp_code: empCode(user.username) },
      /** In the office's list, without a CRM account. */
      listed: !user && person?.name ? { name: person.name, designation: person.designation } : null,
      number,
      first_at: first,
      last_at: left ? last : null,
      minutes: left ? Math.round((last.getTime() - first.getTime()) / 60_000) : null,
      punches: all,
    };
  });
  const known = (r: (typeof rows)[number]) => Number(!!r.user || !!r.listed);
  rows.sort((a, b) => known(a) - known(b) || (a.user?.emp_code ?? a.number).localeCompare(b.user?.emp_code ?? b.number, "en", { numeric: true }));
  return {
    machines: machines.map(({ punches: [latest], branch, ...m }) => ({
      ...m,
      branch: branch?.name ?? null,
      /** Minutes between the last punch received and the time the machine put on it. */
      clock_off: latest ? Math.round((latest.received_at.getTime() - latest.at.getTime()) / 60_000) : 0,
    })),
    rows,
  };
}
