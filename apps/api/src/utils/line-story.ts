import { sizeText } from "./line-money";
import { prisma } from "./prisma";

/**
 * Where a line that earned nothing came from (owner, 2027-01-02): the line as it was first ordered,
 * the line printed in its place, who chose the reason and who approved it. The wastage and loss
 * reports show it behind each line.
 */
export interface LineStory {
  original: string;
  again: string;
  chosen_by: string;
  approved_by: string;
}
export const NO_STORY: LineStory = { original: "", again: "", chosen_by: "", approved_by: "" };

const LINE = { id: true, s_no: true, media: true, width_inches: true, height_inches: true, qty: true } as const;
type Line = { s_no: number; media: string; width_inches: unknown; height_inches: unknown; qty: unknown };
const say = (l: Line) => `Line ${l.s_no}: ${l.media}, ${sizeText(l.width_inches, l.height_inches)}, ${Number(l.qty)} qty`;

/** PostgreSQL takes a limited number of values in one query. */
const BATCH = 5000;
export async function lineStories(ids: number[]): Promise<Map<number, LineStory>> {
  const lines = [];
  for (let i = 0; i < ids.length; i += BATCH)
    lines.push(
      ...(await prisma.orderItem.findMany({
        where: { id: { in: ids.slice(i, i + BATCH) } },
        select: {
          ...LINE, redo_of_id: true, redo_by: true, redo_decided_by: true, redo_state: true,
          redos: { where: { redo_state: "APPROVED" }, select: LINE, orderBy: { id: "asc" } },
          remarksSetter: { select: { name: true } }, remarksConfirmer: { select: { name: true } },
        },
      })),
    );
  // A line may be a reprint of a reprint: the original is the first of them.
  const known = new Map<number, Line & { redo_of_id: number | null }>(lines.map((l) => [l.id, l]));
  for (let wanted = missing(known); wanted.length; wanted = missing(known)) {
    const found = await prisma.orderItem.findMany({ where: { id: { in: wanted.slice(0, BATCH) } }, select: { ...LINE, redo_of_id: true } });
    for (const l of found) known.set(l.id, l);
    // A line that cannot be read, such as one of another branch, ends the search.
    if (found.length < Math.min(wanted.length, BATCH)) break;
  }
  const first = (id: number): Line => {
    const seen = new Set<number>();
    let at = known.get(id)!;
    for (let up = at.redo_of_id; up !== null && known.has(up) && !seen.has(up); up = at.redo_of_id) {
      seen.add(up);
      at = known.get(up)!;
    }
    return at;
  };
  // A refused reprint carries no remark, so its own people are named instead.
  const people = [...new Set(lines.flatMap((l) => [l.remarksSetter ? null : l.redo_by, l.remarksConfirmer ? null : l.redo_decided_by]).filter((x): x is number => x !== null))];
  const names = new Map(people.length ? (await prisma.user.findMany({ where: { id: { in: people } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : []);
  return new Map(
    lines.map((l) => [
      l.id,
      {
        original: say(first(l.id)),
        again: l.redos.map(say).join("; "),
        chosen_by: l.remarksSetter?.name ?? (l.redo_by ? names.get(l.redo_by) : undefined) ?? "",
        approved_by: l.remarksConfirmer?.name ?? (l.redo_state === "APPROVED" && l.redo_decided_by ? names.get(l.redo_decided_by) : undefined) ?? "",
      },
    ]),
  );
}
const missing = (known: Map<number, { redo_of_id: number | null }>) => [...new Set([...known.values()].flatMap((l) => (l.redo_of_id !== null && !known.has(l.redo_of_id) ? [l.redo_of_id] : [])))];
