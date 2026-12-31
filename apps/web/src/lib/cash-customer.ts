import type { CreateOrderInput, Order } from "@sb-oms/shared-types";

/** Every CSM's walk-in orders share this one client (owner, 2026-12-29). The API holds the same name. */
export const SHARED_CASH_NAME = "Cash Customer";
export const isSharedCash = (clientName: string | null | undefined) => (clientName ?? "").trim().toLowerCase() === SHARED_CASH_NAME.toLowerCase();

/** Who such an order is for, typed on the order itself. */
export interface CashPerson {
  name: string;
  phone: string;
  area: string;
}
export const NO_PERSON: CashPerson = { name: "", phone: "", area: "" };

/** An Indian mobile number: ten digits, with or without 0 or +91. */
export const mobileOk = (raw: string) => /^\+?[\d\s().-]+$/.test(raw.trim()) && /^(?:0|91)?[6-9]\d{9}$/.test(raw.replace(/\D/g, ""));

/** What is wrong with the customer's details, or null. */
export const personProblem = (p: CashPerson): string | null =>
  p.name.trim().length < 2
    ? "Enter the customer / client name."
    : !mobileOk(p.phone)
      ? "Type the cash customer's 10-digit mobile number."
      : !p.area.trim()
        ? "Enter the cash customer's area."
        : null;

export const samePerson = (a: CashPerson, b: CashPerson) =>
  a.name.trim() === b.name.trim() && a.area.trim() === b.area.trim() && a.phone.replace(/\D/g, "").slice(-10) === b.phone.replace(/\D/g, "").slice(-10);

/** The part of an edit that changes who a saved order is for, or nothing. */
export function personPatch(order: Order, payload: CreateOrderInput): { cash_customer?: CashPerson } {
  const next = payload.cash_customer;
  if (!next) return {};
  const c = order.cash_contact;
  const was = isSharedCash(order.client_name) && order.cash_name ? { name: order.cash_name, phone: c?.phone ?? "", area: c?.area ?? "" } : NO_PERSON;
  return samePerson(was, next) ? {} : { cash_customer: next };
}
