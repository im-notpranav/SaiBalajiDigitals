import type { Order, OrderItem, RemarkType } from "@sb-oms/shared-types";
import { storeLines } from "./redo";

/**
 * The six stages every order passes through, and the one colour each stage has across the app:
 * the dashboards' stage cards, the stage badge on order lists and order pages. Same rule as the
 * API's dashboard (apps/api/src/controllers/dashboard.controller.ts); change both together.
 */
export type StageKey = "unassigned" | "production" | "installation" | "billing" | "payment" | "completed";

export interface StageStyle {
  label: string;
  /** Icon and figure colour. */
  text: string;
  /** Pale tint behind an icon or an open card. */
  bg: string;
  border: string;
  /** A small badge: tint, readable text and a faint rim, in light and dark. */
  badge: string;
}

export const STAGE_STYLES: Record<StageKey, StageStyle> = {
  unassigned: {
    label: "Not assigned",
    text: "text-slate-500",
    bg: "bg-slate-500/10",
    border: "border-slate-500/25",
    badge: "bg-slate-500/10 text-slate-700 border-slate-500/25 dark:text-slate-300",
  },
  production: {
    label: "In production",
    text: "text-blue-500",
    bg: "bg-blue-500/10",
    border: "border-blue-500/25",
    badge: "bg-blue-500/10 text-blue-700 border-blue-500/25 dark:text-blue-300",
  },
  installation: {
    label: "Installation",
    text: "text-amber-500",
    bg: "bg-amber-500/10",
    border: "border-amber-500/25",
    badge: "bg-amber-500/10 text-amber-800 border-amber-500/30 dark:text-amber-300",
  },
  billing: {
    label: "Invoice",
    text: "text-violet-500",
    bg: "bg-violet-500/10",
    border: "border-violet-500/25",
    badge: "bg-violet-500/10 text-violet-700 border-violet-500/25 dark:text-violet-300",
  },
  payment: {
    label: "Payment",
    text: "text-cyan-600",
    bg: "bg-cyan-500/10",
    border: "border-cyan-500/25",
    badge: "bg-cyan-500/10 text-cyan-800 border-cyan-500/30 dark:text-cyan-300",
  },
  completed: {
    label: "Completed",
    text: "text-emerald-500",
    bg: "bg-emerald-500/10",
    border: "border-emerald-500/25",
    badge: "bg-emerald-500/10 text-emerald-700 border-emerald-500/25 dark:text-emerald-300",
  },
};

type StageItem = Pick<OrderItem, "assignments" | "production_completed" | "machine_id" | "returned_at" | "installed_at" | "id" | "redo_of_id" | "redo_kind" | "redo_state" | "is_transport"> & { order_store_id?: number };
type StageStore = { id?: number; no_printing?: boolean; installed_at?: string | null };

/**
 * The lines given to production: on a machine, or taken by an operator. Same rule as the API's
 * given-lines.ts. A line sent back waits for a machine again; a store with no printing has none.
 */
export function givenLines<L extends StageItem>(order: { items?: L[]; stores?: StageStore[] }): L[] {
  const direct = new Set((order.stores ?? []).filter((s) => s.no_printing).map((s) => s.id));
  return storeLines(order.items ?? []).filter(
    (i) => (i.assignments?.length ?? 0) > 0 || (!!i.machine_id && !i.returned_at && !i.installed_at && !direct.has(i.order_store_id)),
  );
}

/**
 * Where an order is now. An open order with no item given to production is "Not assigned"; once
 * every assigned item is produced it waits for installation. A direct-install store (no
 * printing, 2026-12-13) still to be fitted also puts the order at installation.
 */
export function orderStage(order: Pick<Order, "status"> & { items?: StageItem[]; stores?: StageStore[] }): StageKey {
  switch (order.status) {
    case "Completed":
    case "PaymentReceived":
      return "completed";
    case "BillingCompleted":
    case "Pending":
      return "payment";
    case "Installed":
      return "billing";
  }
  const assigned = givenLines(order);
  const directOpen = (order.stores ?? []).some((s) => !!s.no_printing && !s.installed_at);
  if (assigned.length === 0 && !directOpen) return "unassigned";
  return assigned.every((i) => i.production_completed) ? "installation" : "production";
}

const CLOSED_LABEL: Partial<Record<RemarkType, string>> = {
  Reprint: "Closed with Reprint",
  Sample: "Closed with Sample",
  UnderWarranty: "Closed Under Warranty",
  FreeOfCost: "Closed Free of Cost",
  Recce: "Closed as Recce order",
};

/**
 * How a closed order was closed: a short label for its badge and the written reason in full.
 * Null while it is open, and for a closed order with nothing recorded. Roles without money do not
 * get the written reason from the API, so "Other" has a label of its own.
 */
export function closedHow(
  order: Pick<Order, "status"> & Partial<Pick<Order, "remarks" | "remarks_other_text" | "merged_into_no" | "cancelled_at" | "cancel_reason">>,
): { label: string; detail: string } | null {
  if (order.cancelled_at) return { label: "Cancelled", detail: order.cancel_reason ? `Cancelled: ${order.cancel_reason}` : "Cancelled" };
  if (order.status === "PaymentReceived") return { label: "Closed, paid", detail: "Closed: payment received" };
  if (order.status !== "Completed") return null;
  if (order.merged_into_no) return { label: `Merged into ${order.merged_into_no}`, detail: order.remarks_other_text || `Merged into ${order.merged_into_no}` };
  if (!order.remarks) return null;
  const text = order.remarks_other_text?.trim() ?? "";
  // Lines not billed for different reasons: the API names them all (closeIfFree in order-derive.ts).
  const mixed = /^Nothing to bill \((.+)\)\. Closed by itself\.$/.exec(text)?.[1];
  const label =
    CLOSED_LABEL[order.remarks] ??
    (mixed ? `Closed with ${mixed}` : text.startsWith("Closed short") ? text : text ? `Closed: ${text}` : "Closed, other reason");
  return { label, detail: !text || label.includes(text) ? label : `${label}. ${text}` };
}

/** A cancelled order's tag, in place of the green of a completed one. */
export const CANCELLED_BADGE = "bg-destructive/10 text-destructive border-destructive/30 dark:text-red-300";

/** The stages in the order an order moves through them, for sorting by stage. */
export const STAGE_ORDER: StageKey[] = ["unassigned", "production", "installation", "billing", "payment", "completed"];
