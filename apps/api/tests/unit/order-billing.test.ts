import { describe, expect, it } from "vitest";
import { billingFigures, roomToBill } from "../../src/utils/order-billing";
import { deriveStatus } from "../../src/utils/order-derive";

/** Bills belong to the order (role review D13, 2026-12-11). */

const line = (amount: number) => ({ amount, rate: 10, total_sft: amount / 10, remarks: "Normal" });
const inv = (id: number, bill_amount: number, amount_received: number | null = null) => ({ id, bill_amount, amount_received });
const installed = { installed_at: new Date(), invoice_id: null };

describe("billingFigures", () => {
  it("measures every bill against the order value", () => {
    const f = billingFigures({ items: [line(600), line(400)], adjustments: [], invoices: [inv(1, 600, 600), inv(2, 300)] });
    expect(f).toMatchObject({ value: 1000, billed: 900, received: 600, left_to_bill: 100, outstanding: 300, short: 400, fully_billed: false, over_billed: 0 });
  });

  it("counts approved whole-order changes in the value", () => {
    const f = billingFigures({ items: [line(1000)], adjustments: [{ type: "LessAmount", amount: 200, status: "Approved" }], invoices: [inv(1, 800)] });
    expect(f.value).toBe(800);
    expect(f.fully_billed).toBe(true);
  });

  it("flags bills above a value lowered later", () => {
    const f = billingFigures({ items: [line(1000)], adjustments: [{ type: "LessAmount", amount: 100, status: "Approved" }], invoices: [inv(1, 1000)] });
    expect(f.fully_billed).toBe(false);
    expect(f.over_billed).toBe(100);
    expect(f.left_to_bill).toBe(0);
  });

  it("leaves room for an edited bill besides the others", () => {
    const order = { items: [line(1000)], adjustments: [], invoices: [inv(1, 500), inv(2, 300)] };
    expect(roomToBill(order)).toBe(200);
    expect(roomToBill(order, 1)).toBe(700);
  });
});

describe("deriveStatus with order-level bills", () => {
  const base = { status: "Installed" as const, items: [line(1000)], adjustments: [], stores: [installed] };

  it("is ready to bill with nothing billed", () => {
    expect(deriveStatus({ ...base, invoices: [] })).toBe("Installed");
  });

  it("is Pending while the bills fall short of the value", () => {
    expect(deriveStatus({ ...base, invoices: [inv(1, 400)] })).toBe("Pending");
  });

  it("is BillingCompleted once the bills add up, whichever stores they name", () => {
    expect(deriveStatus({ ...base, invoices: [inv(1, 400), inv(2, 600)] })).toBe("BillingCompleted");
  });

  it("closes itself once billed and paid in full", () => {
    expect(deriveStatus({ ...base, invoices: [inv(1, 400, 400), inv(2, 600, 600)] })).toBe("PaymentReceived");
  });

  it("is Pending when the bills pass a lowered value", () => {
    const adjustments = [{ type: "LessAmount", amount: 100, status: "Approved" }];
    expect(deriveStatus({ ...base, adjustments, invoices: [inv(1, 1000, 1000)] } as any)).toBe("Pending");
  });

  it("stays Active while a store is still to install", () => {
    expect(deriveStatus({ ...base, stores: [installed, { installed_at: null, invoice_id: null }], invoices: [inv(1, 400)] })).toBe("Active");
  });
});
