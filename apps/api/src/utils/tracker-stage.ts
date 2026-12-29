/**
 * Production Tracker stages (role review D2, 2026-12-11): where each store of an active order
 * stands between production start and installation. The order shows at its least advanced
 * store not yet installed.
 */

import { isGiven, type GivenLine } from "./given-lines";
import { storeLines } from "./redo";

export const TRACKER_STAGES = ["WAITING", "IN_PRODUCTION", "READY", "OUT_FOR_INSTALL", "AWAITING_CSM"] as const;
export type TrackerStage = (typeof TRACKER_STAGES)[number];

export const STAGE_LABELS: Record<TrackerStage, string> = {
  WAITING: "Not started",
  IN_PRODUCTION: "In production",
  READY: "Ready for install",
  OUT_FOR_INSTALL: "Out for install",
  AWAITING_CSM: "Installed, awaiting CSM",
};

export interface StageItem extends Omit<GivenLine, "assignments"> {
  production_completed: boolean;
  production_completed_at: Date | null;
  assignments: { assigned_at: Date; completed: boolean; user: { name: string } }[];
}
export interface StageJob {
  status: "ASSIGNED" | "STARTED" | "COMPLETED" | "HOLD" | "CANCELLED";
  start_date: Date;
  started_at: Date | null;
  completed_at: Date | null;
  members: { user: { name: string } }[];
}
export interface StoreStage {
  stage: TrackerStage;
  /** When the store entered this stage, as near as the records tell. */
  since: Date | null;
  /** Who it waits on: operators, the field team, or the CSM. */
  holder: string;
  on_hold: boolean;
}

const latest = (ds: (Date | null)[]) => ds.filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
const earliest = (ds: (Date | null)[]) => ds.filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
const names = (ns: string[]) => [...new Set(ns)].join(", ");

/**
 * The stage of one store not yet installed, from its items and the field jobs covering it.
 * A direct-install store (no printing, 2026-12-13) skips the production stages: it is ready
 * for a team from the day the order came in.
 */
export function storeStage(
  all: StageItem[],
  jobs: StageJob[],
  csmName: string | null,
  orderDate: Date | null,
  noPrinting = false,
): StoreStage {
  // Warranty work, a reprint not approved and transportation do not move the store.
  const items = storeLines(all);
  const assigned = items.filter((i) => i.assignments.length > 0);
  if (assigned.length === 0 && !noPrinting) return { stage: "WAITING", since: orderDate, holder: "Production Executive", on_hold: false };

  // Once a store has started, its lines still queued on a machine keep it in production.
  const open = items.filter((i) => isGiven(i) && !i.production_completed);
  if (open.length > 0 && !noPrinting) {
    return {
      stage: "IN_PRODUCTION",
      since: earliest(assigned.flatMap((i) => i.assignments.map((a) => a.assigned_at))),
      holder: names(open.flatMap((i) => i.assignments.filter((a) => !a.completed).map((a) => a.user.name))) || (open.some((i) => i.assignments.length > 0) ? "Operators" : "Machine queue"),
      on_hold: false,
    };
  }

  const live = jobs.filter((j) => j.status !== "CANCELLED");
  const done = live.filter((j) => j.status === "COMPLETED");
  const going = live.filter((j) => j.status !== "COMPLETED");
  if (going.length > 0) {
    const first = going.sort((a, b) => a.start_date.getTime() - b.start_date.getTime())[0]!;
    return {
      stage: "OUT_FOR_INSTALL",
      since: first.started_at ?? first.start_date,
      holder: names(going.flatMap((j) => j.members.map((m) => m.user.name))) || "No team yet",
      on_hold: going.some((j) => j.status === "HOLD"),
    };
  }
  if (done.length > 0) {
    return { stage: "AWAITING_CSM", since: latest(done.map((j) => j.completed_at)), holder: csmName ?? "CSM", on_hold: false };
  }
  if (noPrinting) return { stage: "READY", since: orderDate, holder: "Needs a field team (no printing)", on_hold: false };
  return { stage: "READY", since: latest(assigned.map((i) => i.production_completed_at)), holder: "Needs a field team", on_hold: false };
}

/**
 * Whether a store's printing is done: the same test that moves it past "In production" above.
 * At least one line has been given to production, and every line given out is finished: a line
 * still queued on its machine is not.
 * A field team may only be booked on stores that pass (owner, 2026-12-12).
 */
export function isProduced(items: (GivenLine & { production_completed: boolean })[], noPrinting = false): boolean {
  // A direct-install store has nothing to print (2026-12-13).
  if (noPrinting) return true;
  const assigned = storeLines(items).filter((i) => isGiven(i) || (!!i.redo_state && !i.installed_at));
  return assigned.length > 0 && assigned.every((i) => i.production_completed);
}

/** The least advanced of an order's stores. */
export function orderStage(stores: StoreStage[]): StoreStage | null {
  if (stores.length === 0) return null;
  return [...stores].sort((a, b) => TRACKER_STAGES.indexOf(a.stage) - TRACKER_STAGES.indexOf(b.stage))[0]!;
}
