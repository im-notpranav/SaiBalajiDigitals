import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

/**
 * Outward line items (owner, 2027-01-02): material given out from stock, such as power supplies and
 * LEDs. A line item is one when its default machine is marked `is_outward`. CSMs and clients never
 * find one in a pick-list and may not put one on an order; the Admin still may. Lines already on an
 * order stay, and the order can still be edited.
 *
 * The one place for the rule: every pick-list adds `pickableMedia(role)`, and every way a CSM adds
 * lines asks `outwardProblem`.
 */

type Db = Pick<Prisma.TransactionClient, "media">;

/** Field staff too: what they measure on a Recce becomes a CSM's quotation and order. */
const NEVER_SEE: readonly string[] = ["CSM", "CLIENT", "DESIGNER", "PASTER", "HELPER", "DRIVER"];
export const hidesOutward = (role: string | null | undefined) => NEVER_SEE.includes(role ?? "");

/** A line item with no machine yet is not outward, and SQL would leave it out of "is_outward = false". */
const NOT_OUTWARD: Prisma.MediaWhereInput = { OR: [{ default_machine_id: null }, { defaultMachine: { is_outward: false } }] };

/** The condition a pick-list of line items adds for this role. Put it under AND: it may hold an OR. */
export const pickableMedia = (role: string | null | undefined): Prisma.MediaWhereInput => (hidesOutward(role) ? NOT_OUTWARD : {});

const key = (name: string) => name.trim().toLowerCase();

/** Whether a line item of this name is outward. */
export async function outwardNames(db: Db = prisma): Promise<(name: string) => boolean> {
  const rows = await db.media.findMany({ where: { defaultMachine: { is_outward: true } }, select: { name: true } });
  const names = new Set(rows.map((r) => key(r.name)));
  return (name) => names.has(key(name));
}

/** Said of one line item or several. */
export const outwardMessage = (names: string[]) => {
  const list = [...new Map(names.map((n) => [key(n), n.trim()])).values()];
  const shown = list.slice(0, 5).join(", ") + (list.length > 5 ? ` and ${list.length - 5} more` : "");
  return list.length === 1
    ? `${shown} is given out from stock, so it cannot be put on an order. Take the line out. The Inventory Executive gives it to the order.`
    : `These are given out from stock, so they cannot be put on an order: ${shown}. Take the lines out. The Inventory Executive gives them to the order.`;
};

/** Why this person may not add lines of these line items, or null when they may. Pass only the new lines. */
export async function outwardProblem(role: string | null | undefined, names: string[], db: Db = prisma): Promise<string | null> {
  if (!hidesOutward(role) || !names.length) return null;
  const isOutward = await outwardNames(db);
  const found = names.filter(isOutward);
  return found.length ? outwardMessage(found) : null;
}
