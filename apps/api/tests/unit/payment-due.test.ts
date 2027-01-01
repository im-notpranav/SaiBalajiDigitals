import { describe, expect, it } from "vitest";
import { leftToPay } from "../../../web/src/lib/payment-due";

describe("what is left to pay on a payment request", () => {
  it("is the amount until it is paid", () => {
    for (const status of ["ADMIN_REVIEW", "CCM_REVIEW", "INFO_REQUESTED", "PAYMENT_PENDING"] as const) expect(leftToPay({ amount: 500, status, paid_at: null })).toBe(500);
  });

  it("is nothing once it is paid, even for less than asked, or will not be paid", () => {
    for (const status of ["PAID", "CLOSED"] as const) expect(leftToPay({ amount: 500, status, paid_at: "2027-01-01T05:00:00Z" })).toBeNull();
    for (const status of ["REJECTED", "CANCELLED"] as const) expect(leftToPay({ amount: 500, status, paid_at: null })).toBeNull();
  });
});
