/**
 * Billing-split status vocabulary (Phase 5).
 *
 * Active            → in flight (being created / in production)
 * Installed         → produced and installation-confirmed by the employee; ready to bill
 * Pending           → billed short, or part-paid: needs attention
 * BillingCompleted  → invoice raised in full, awaiting payment
 * PaymentReceived   → paid in full — the happy-path terminal state
 * Completed         → closed by an admin (force-close / closure remark)
 */

import type { OrderStatus } from "@prisma/client";

/** Orders that are finished and should appear under "completed" surfaces. */
export const CLOSED_STATUSES: OrderStatus[] = ["PaymentReceived", "Completed"];

/** Orders still moving through the pipeline. */
export const OPEN_STATUSES: OrderStatus[] = ["Active", "Pending", "Installed", "BillingCompleted"];

/** Statuses whose value counts as realised revenue. */
export const REVENUE_STATUSES: OrderStatus[] = ["PaymentReceived", "Completed"];

/**
 * A cancelled order is `Completed` with `cancelled_at` set (owner, 2027-01-01): it is listed with the closed
 * ones, but is no sale, no finished work and nothing to bill. Put this on every query that counts those.
 */
export const NOT_CANCELLED = { cancelled_at: null } as const;

export const isClosed = (status: string) => (CLOSED_STATUSES as string[]).includes(status);

/** Statuses where billing has started. */
export const BILLING_STARTED_STATUSES: OrderStatus[] = ["BillingCompleted", "Pending", "PaymentReceived", "Completed"];
export const isBillingStarted = (status: string) => (BILLING_STARTED_STATUSES as string[]).includes(status);

/** A CSM adds line items and stores until the order closes, billing included (owner, 2026-12-30). */
export const canAddLines = (status: string) => (OPEN_STATUSES as string[]).includes(status);

/** Statuses in which a CSM may take an empty store or the transportation off: until billing touches the order. */
export const CSM_EDITABLE_STATUSES: OrderStatus[] = ["Active", "Installed"];
export const isCsmEditable = (status: string) => (CSM_EDITABLE_STATUSES as string[]).includes(status);

/**
 * Header fields (store, location, PO) stay editable until the order is settled.
 *
 * Deliberately wider than CSM_EDITABLE_STATUSES: a PO usually arrives *after* the invoice
 * is raised, so gating it on the line-item rule locks employees out of entering it.
 */
export const HEADER_EDITABLE_STATUSES: OrderStatus[] = ["Active", "Installed", "BillingCompleted", "Pending"];
export const isHeaderEditable = (status: string) => (HEADER_EDITABLE_STATUSES as string[]).includes(status);
