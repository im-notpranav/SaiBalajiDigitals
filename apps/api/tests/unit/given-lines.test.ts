import { describe, expect, it } from "vitest";
import { givenLines, isGiven } from "../../src/utils/given-lines";
import { currentStage } from "../../src/utils/order-stage";
import { paymentEligibility } from "../../src/utils/payment-workflow";
import { isProduced, storeStage } from "../../src/utils/tracker-stage";

/** Work goes to machines, not to operators (owner, 2026-12-22): a queued line is work still to do. */

const now = new Date("2026-12-22T06:00:00Z");
const line = (over: object = {}) => ({ order_store_id: 1, machine_id: null as number | null, returned_at: null, installed_at: null, production_completed: false, production_completed_at: null, assignments: [] as any[], ...over });
const made = line({ machine_id: 1, production_completed: true, production_completed_at: now, assignments: [{ assigned_at: now, completed: true, user: { name: "A" } }] });
const queued = line({ machine_id: 1, machine_assigned_at: now });
const order = (items: any[], stores = [{ id: 1, no_printing: false, installed_at: null, invoice_id: null }]) => ({ status: "Active" as const, created_at: now, updated_at: now, items, stores, invoices: [] });

describe("lines given to production", () => {
  it("counts a line on a machine, not one sent back, installed or never placed", () => {
    expect([queued, made, line(), line({ machine_id: 1, returned_at: now }), line({ machine_id: 1, installed_at: now })].map(isGiven)).toEqual([true, true, false, false, false]);
  });
  it("leaves out a store with no printing", () => {
    expect(givenLines(order([queued], [{ id: 1, no_printing: true, installed_at: null, invoice_id: null }]))).toEqual([]);
  });
  it("keeps an order in production while a line is still queued", () => {
    expect(currentStage(order([made, queued]))?.stage).toBe("In production");
    expect(currentStage(order([queued]))?.stage).toBe("In production");
    expect(currentStage(order([made]))?.stage).toBe("Awaiting installation");
    expect(currentStage(order([line()]))?.stage).toBe("Unassigned / ready to bill");
  });
  it("does not call a store printed, or open its payment requests, too early", () => {
    expect(isProduced([made, queued])).toBe(false);
    expect(isProduced([made])).toBe(true);
    expect(storeStage([made, queued], [], null, now)).toMatchObject({ stage: "IN_PRODUCTION", holder: "Machine queue" });
    expect(paymentEligibility(order([made, queued])).eligible).toBe(false);
    expect(paymentEligibility(order([queued])).eligible).toBe(true);
  });
});
