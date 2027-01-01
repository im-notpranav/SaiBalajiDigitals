import type { ClientState } from "@/api/clientPortal";
import { CANCELLED_BADGE, STAGE_STYLES, type StageKey } from "@/lib/order-stage";

/** An order's states in the client's words, with the colours our own dashboards give them. */
const STATES: Record<ClientState, { label: string; means: string; stage: StageKey }> = {
  received: { label: "Received", means: "We have your order; work on it has not started", stage: "unassigned" },
  production: { label: "In Production", means: "Being printed and made", stage: "production" },
  installation: { label: "Installation", means: "Made, waiting to be installed", stage: "installation" },
  billing: { label: "Billing", means: "Installed, waiting for the bill", stage: "billing" },
  payment: { label: "Payment", means: "Billed, waiting for payment", stage: "payment" },
  completed: { label: "Completed", means: "Paid or closed", stage: "completed" },
  cancelled: { label: "Cancelled", means: "This order was cancelled", stage: "completed" },
};
export const CLIENT_STATES = Object.keys(STATES) as ClientState[];
/** The states an order passes through on its way to completed. */
export const CLIENT_STEPS: ClientState[] = CLIENT_STATES.filter((s) => s !== "cancelled");
/** The states to list: cancelled only when there is such an order. */
export const statesShown = (states: Record<ClientState, { orders: number }>) => (states.cancelled.orders ? CLIENT_STATES : CLIENT_STEPS);
export const isClientState = (v: unknown): v is ClientState => CLIENT_STATES.includes(v as ClientState);
export const clientState = (s: ClientState) => ({ ...STATES[s], style: s === "cancelled" ? { ...STAGE_STYLES.completed, badge: CANCELLED_BADGE } : STAGE_STYLES[STATES[s].stage] });
