import type { PettyMode, PettyMoveKind, Prisma } from "@prisma/client";
import { acrossBranches } from "../utils/branch-scope";
import { prisma } from "../utils/prisma";
import { dayKey, parseDay, todayIST } from "../utils/work-allocation";

/**
 * The money of a petty cash box (owner, 2027-01-02; docs/planning/JAN2_CHANGES.md part B). Every
 * balance, cost and total of petty cash is worked out here and nowhere else, from the moves alone,
 * in paise so that no sum drifts.
 *
 * A box holds two purses that are never mixed: the cash in the counter, and UPI with the bank.
 */

export type Purse = "cash" | "bank";
export type Balances = Record<Purse, number>;
export const purseOf = (mode: PettyMode): Purse => (mode === "CASH" ? "cash" : "bank");

/** What the owner pays from petty cash. "Other" needs its details written. */
export const CATEGORIES = ["Lunch", "Dinner", "Tea And Milk", "Travel", "Porter And Courier", "Purchase", "Medical", "Other"] as const;
export const MODE_NAME: Record<PettyMode, string> = { CASH: "Cash", UPI: "UPI", BANK: "Bank" };

/** One move, or several of a day, kind and mode added together. */
export interface Move {
  kind: PettyMoveKind;
  mode: PettyMode;
  amount: unknown;
  day: Date;
}

const SIGN: Record<PettyMoveKind, 1 | -1> = { RECEIVED: 1, RETURNED: 1, GIVEN: -1, EXTRA: -1 };
export const paise = (v: unknown) => Math.round(Number(v) * 100);
const rupees = (p: number) => p / 100;
/** Adds amounts of rupees. */
export const sum = (amounts: unknown[]) => rupees(amounts.reduce<number>((n, a) => n + paise(a), 0));

/** What each purse holds at the end of a day, or after everything. */
export function balancesOf(moves: Move[], through?: string): Balances {
  const at = { cash: 0, bank: 0 };
  for (const m of moves) if (!through || dayKey(m.day) <= through) at[purseOf(m.mode)] += SIGN[m.kind] * paise(m.amount);
  return { cash: rupees(at.cash), bank: rupees(at.bank) };
}

/**
 * The first day a purse ends below nothing, and by how much at its worst from there on. A box
 * cannot give what it does not hold, also when a past day is written down later.
 */
export function shortageOf(moves: Move[]): { purse: Purse; day: string; short: number } | null {
  const days = [...new Set(moves.map((m) => dayKey(m.day)))].sort();
  const at = { cash: 0, bank: 0 };
  let found: { purse: Purse; day: string; short: number } | null = null;
  for (const day of days) {
    for (const m of moves) if (dayKey(m.day) === day) at[purseOf(m.mode)] += SIGN[m.kind] * paise(m.amount);
    for (const purse of ["cash", "bank"] as const) {
      if (at[purse] >= 0 || (found && found.purse !== purse)) continue;
      if (!found) found = { purse, day, short: -at[purse] };
      else found.short = Math.max(found.short, -at[purse]);
    }
  }
  return found && { ...found, short: rupees(found.short) };
}

/** An expense in figures: `paid` is what was given and extra, `net` what of it did not come back. */
export function costOf(moves: Pick<Move, "kind" | "amount">[]) {
  const of = (kind: PettyMoveKind) => moves.filter((m) => m.kind === kind).reduce((n, m) => n + paise(m.amount), 0);
  const given = of("GIVEN");
  const extra = of("EXTRA");
  const returned = of("RETURNED");
  return { given: rupees(given), extra: rupees(extra), returned: rupees(returned), paid: rupees(given + extra), net: rupees(given + extra - returned) };
}

/**
 * The move that settles an expense once the spending is known: the rest comes back, or what they
 * spent above it is paid to them. Null when it was spent to the rupee.
 */
export function settling(net: number, spent: number): { kind: "RETURNED" | "EXTRA"; amount: number } | null {
  const left = paise(net) - paise(spent);
  return left === 0 ? null : { kind: left > 0 ? "RETURNED" : "EXTRA", amount: rupees(Math.abs(left)) };
}

// ---------------------------------------------------------------------------
// Read from the database. A box is its keeper's whole book: their branch may have changed since an
// entry was made, so these read across branches and the caller decides who may see the box.
// ---------------------------------------------------------------------------

type Db = Prisma.TransactionClient | typeof prisma;

/** The box's moves, added up by day, kind and mode. */
export async function movesOf(db: Db, boxId: number): Promise<Move[]> {
  const rows = await acrossBranches(() => db.pettyMove.groupBy({ by: ["day", "kind", "mode"], where: { user_id: boxId }, _sum: { amount: true } }));
  return rows.map((r) => ({ day: r.day, kind: r.kind, mode: r.mode, amount: r._sum.amount ?? 0 }));
}

/** The last day the box was counted and closed, or null. Nothing up to it changes, except by the Admin. */
export async function closedThrough(db: Db, boxId: number): Promise<string | null> {
  const last = await db.pettyDayClose.findFirst({ where: { user_id: boxId }, orderBy: { day: "desc" }, select: { day: true } });
  return last ? dayKey(last.day) : null;
}

/** Past days with money moved and the box not counted since. */
export async function daysToClose(db: Db, boxId: number): Promise<string[]> {
  const through = await closedThrough(db, boxId);
  const rows = await acrossBranches(() =>
    db.pettyMove.groupBy({ by: ["day"], where: { user_id: boxId, day: { lt: parseDay(todayIST()), ...(through ? { gt: parseDay(through) } : {}) } }, orderBy: { day: "asc" } }),
  );
  return rows.map((r) => dayKey(r.day));
}

export const ENTRY_INCLUDE = {
  order: { select: { id: true, order_no: true, client_name: true, is_general: true } },
  paidBy: { select: { id: true, name: true } },
  moves: { orderBy: [{ day: "asc" }, { id: "asc" }] },
  files: { select: { id: true, file_name: true, mime: true, size_bytes: true, created_at: true }, orderBy: { id: "asc" } },
} satisfies Prisma.PettyEntryInclude;
export type EntryRow = Prisma.PettyEntryGetPayload<{ include: typeof ENTRY_INCLUDE }>;

type OrderRef = { id: number; order_no: string; client_name: string; is_general: boolean };

export interface PaymentLine {
  key: string;
  entry_id: number;
  day: string;
  person_name: string;
  extra_people: number;
  order: OrderRef | null;
  particulars: string;
  /** Given and extra, paid in the dates asked for. */
  amount: number;
  paid_by: string | null;
  remarks: string | null;
  /** An extra amount for an expense of before these dates: its other figures are in that report. */
  later: boolean;
  given: number;
  extra: number;
  /** About the whole expense; null on a `later` line, so that no total counts it twice. */
  returned: number | null;
  /** Null while nobody knows yet what was spent. */
  spent: number | null;
  settled: boolean;
  modes: string;
  files: number;
}
export interface ReceivedLine {
  id: number;
  day: string;
  from: string;
  order: OrderRef | null;
  amount: number;
  mode: PettyMode;
  reference: string | null;
  note: string | null;
  kind: "RECEIVED" | "RETURNED";
  is_opening: boolean;
  from_name: string | null;
  from_user_id: number | null;
  entry_id: number | null;
}
export interface Book {
  opening: Balances;
  closing: Balances;
  payments: PaymentLine[];
  received: ReceivedLine[];
  totals: { payments: number; received: number; given: number; extra: number; returned: number; spent: number };
  /** Everyone in these dates, to filter by. */
  people: string[];
}

export const particularsOf = (category: string, details: string) => (!details || details.toLowerCase() === category.toLowerCase() ? category : `${category}: ${details}`);

/**
 * The box from one day to another, as the owner's two Excel sheets have it. A payment line is one
 * expense with all that was paid for it. An extra amount paid in these dates for an expense of
 * before them gets a line of its own, so every rupee is in exactly one of two reports that follow
 * each other, and opening + received - payments is the closing balance.
 */
export async function bookOf(boxId: number, from: string, to: string, person?: string): Promise<Book> {
  const range = { gte: parseDay(from), lte: parseDay(to) };
  const [moves, entries, incoming] = await acrossBranches(() =>
    Promise.all([
      movesOf(prisma, boxId),
      prisma.pettyEntry.findMany({
        where: { user_id: boxId, moves: { some: { kind: { in: ["GIVEN", "EXTRA"] }, day: range } } },
        include: { ...ENTRY_INCLUDE, files: { select: { id: true } } },
        orderBy: [{ day: "asc" }, { id: "asc" }],
      }),
      prisma.pettyMove.findMany({
        where: { user_id: boxId, kind: { in: ["RECEIVED", "RETURNED"] }, day: range },
        include: { order: ENTRY_INCLUDE.order, entry: { select: { person_name: true, order: ENTRY_INCLUDE.order } } },
        orderBy: [{ day: "asc" }, { id: "asc" }],
      }),
    ]),
  );
  const inside = (d: Date) => d >= range.gte && d <= range.lte;
  const payments = entries
    .flatMap((e): PaymentLine[] => {
      const now = e.moves.filter((m) => (m.kind === "GIVEN" || m.kind === "EXTRA") && inside(m.day));
      const whole = costOf(e.moves);
      const line = (of: typeof now, later: boolean): PaymentLine => {
        const c = costOf(of);
        return {
          key: later ? `extra${of[0]!.id}` : `entry${e.id}`,
          entry_id: e.id,
          day: dayKey(later ? of[0]!.day : e.day),
          person_name: e.person_name,
          extra_people: e.extra_people,
          order: e.order,
          particulars: particularsOf(e.category, e.details) + (later ? " (extra paid later)" : ""),
          amount: c.paid,
          paid_by: e.paidBy?.name ?? null,
          remarks: e.remarks,
          later,
          given: c.given,
          extra: c.extra,
          returned: later ? null : whole.returned,
          spent: later || !e.closed_at ? null : whole.net,
          settled: !!e.closed_at,
          modes: [...new Set(of.map((m) => MODE_NAME[m.mode]))].join(", "),
          files: e.files.length,
        };
      };
      return inside(e.day) ? [line(now, false)] : now.map((m) => line([m], true));
    })
    .sort((a, b) => a.day.localeCompare(b.day) || a.entry_id - b.entry_id);
  const received = incoming.map(
    (m): ReceivedLine => ({
      id: m.id,
      day: dayKey(m.day),
      from: m.kind === "RETURNED" ? `${m.entry?.person_name ?? ""} (returned)`.trim() : m.is_opening ? "Opening balance" : (m.from_name ?? ""),
      order: m.kind === "RETURNED" ? (m.entry?.order ?? null) : m.order,
      amount: Number(m.amount),
      mode: m.mode,
      reference: m.reference,
      note: m.note,
      kind: m.kind as ReceivedLine["kind"],
      is_opening: m.is_opening,
      from_name: m.kind === "RETURNED" ? (m.entry?.person_name ?? null) : m.from_name,
      from_user_id: m.from_user_id,
      entry_id: m.entry_id,
    }),
  );
  const who = (name: string | null) => (name ?? "").trim().toLowerCase();
  const names = new Map<string, string>();
  for (const n of [...payments.map((p) => p.person_name), ...received.map((r) => r.from_name)]) if (n && !names.has(who(n))) names.set(who(n), n);
  const of = person ? who(person) : null;
  const pay = of ? payments.filter((p) => who(p.person_name) === of) : payments;
  const got = of ? received.filter((r) => who(r.from_name) === of) : received;
  return {
    opening: balancesOf(moves, dayKey(new Date(range.gte.getTime() - 86_400_000))),
    closing: balancesOf(moves, to),
    payments: pay,
    received: got,
    totals: {
      payments: sum(pay.map((p) => p.amount)),
      received: sum(got.map((r) => r.amount)),
      given: sum(pay.map((p) => p.given)),
      extra: sum(pay.map((p) => p.extra)),
      returned: sum(pay.map((p) => p.returned ?? 0)),
      spent: sum(pay.map((p) => p.spent ?? 0)),
    },
    people: [...names.values()].sort((a, b) => a.localeCompare(b)),
  };
}
