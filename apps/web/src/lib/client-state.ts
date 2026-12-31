import type { ClientState } from "@/api/clientPortal";
import { STAGE_STYLES, type StageKey } from "@/lib/order-stage";

/** An order's states in the client's words, with the colours our own dashboards give them. */
const STATES: Record<ClientState, { label: string; means: string; stage: StageKey }> = {
  received: { label: "Received", means: "We have your order; work on it has not started", stage: "unassigned" },
  production: { label: "In Production", means: "Being printed and made", stage: "production" },
  installation: { label: "Installation", means: "Made, waiting to be installed", stage: "installation" },
  billing: { label: "Billing", means: "Installed, waiting for the bill", stage: "billing" },
  payment: { label: "Payment", means: "Billed, waiting for payment", stage: "payment" },
  completed: { label: "Completed", means: "Paid or closed", stage: "completed" },
};
export const CLIENT_STATES = Object.keys(STATES) as ClientState[];
export const isClientState = (v: unknown): v is ClientState => CLIENT_STATES.includes(v as ClientState);
export const clientState = (s: ClientState) => ({ ...STATES[s], style: STAGE_STYLES[STATES[s].stage] });
