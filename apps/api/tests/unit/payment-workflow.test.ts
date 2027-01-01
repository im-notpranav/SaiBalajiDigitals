import { describe, expect, it } from "vitest";
import {
  availableActions,
  blockedActions,
  checkTransition,
  entryStage,
  isMaterialChange,
  paymentEligibility,
  routeFor,
  type WorkflowRequest,
} from "../../src/utils/payment-workflow";

const REQUESTER = { id: 10, role: "CSM" };
const OTHER_CSM = { id: 11, role: "CSM" };
const ADMIN = { id: 1, role: "ADMIN" };
const CCM = { id: 2, role: "COST_CONTROL_MANAGER" };

const req = (over: Partial<WorkflowRequest> = {}): WorkflowRequest => ({
  status: "ADMIN_REVIEW",
  route: "ADMIN_THEN_CCM",
  requested_by: REQUESTER.id,
  returned_from: null,
  bill_details_required: false,
  ...over,
});

describe("routes and entry stage", () => {
  it("routes by the bill choice", () => {
    expect(routeFor(true)).toBe("CCM_ONLY");
    expect(routeFor(false)).toBe("ADMIN_THEN_CCM");
  });

  it("starts at the route's first stage at or below the threshold", () => {
    expect(entryStage("CCM_ONLY", 5_000, 5_000)).toBe("CCM_REVIEW");
    expect(entryStage("ADMIN_THEN_CCM", 500, 5_000)).toBe("ADMIN_REVIEW");
  });

  it("sends anything above the threshold to the Admin first, bill or not (D-07)", () => {
    expect(entryStage("CCM_ONLY", 5_000.01, 5_000)).toBe("ADMIN_REVIEW");
    expect(entryStage("CCM_ONLY", 50_000, 5_000)).toBe("ADMIN_REVIEW");
  });
});

describe("approve", () => {
  it("lets each stage's reviewer approve, and only them", () => {
    expect(checkTransition(req(), "APPROVE", ADMIN)).toEqual({ ok: true, to: "CCM_REVIEW" });
    expect(checkTransition(req(), "APPROVE", CCM)).toMatchObject({ ok: false, status: 403 });
    const atCcm = req({ status: "CCM_REVIEW" });
    expect(checkTransition(atCcm, "APPROVE", CCM)).toEqual({ ok: true, to: "PAYMENT_PENDING" });
    expect(checkTransition(atCcm, "APPROVE", ADMIN)).toMatchObject({ ok: false, status: 403 });
    expect(checkTransition(atCcm, "APPROVE", REQUESTER)).toMatchObject({ ok: false, status: 403 });
  });

  it("approves a bill request before its bill arrives", () => {
    const r = req({ status: "CCM_REVIEW", route: "CCM_ONLY", bill_details_required: true });
    expect(checkTransition(r, "APPROVE", CCM, null, { billCount: 0 })).toEqual({ ok: true, to: "PAYMENT_PENDING" });
    expect(blockedActions(r, CCM, { billCount: 0 })).toEqual({});
  });

  it("lets the Admin act for Cost Control only while no CCM is active (D-05)", () => {
    const r = req({ status: "CCM_REVIEW" });
    expect(checkTransition(r, "APPROVE", ADMIN, null, { noActiveCcm: true })).toEqual({ ok: true, to: "PAYMENT_PENDING" });
    expect(checkTransition(r, "APPROVE", ADMIN, null, { noActiveCcm: false })).toMatchObject({ ok: false, status: 403 });
    const pending = req({ status: "PAYMENT_PENDING" });
    expect(availableActions(pending, ADMIN, { noActiveCcm: true })).toEqual(expect.arrayContaining(["MARK_PAID", "REJECT"]));
    expect(availableActions(pending, ADMIN)).toEqual([]);
  });
});

describe("reject", () => {
  it("needs a reason", () => {
    expect(checkTransition(req(), "REJECT", ADMIN, "")).toMatchObject({ ok: false, status: 400 });
  });

  it("stands beside approve and send back for a reviewer (2027-01-01)", () => {
    expect(availableActions(req(), ADMIN)).toEqual(["APPROVE", "REJECT", "RETURN"]);
    expect(availableActions(req({ status: "CCM_REVIEW" }), CCM)).toEqual(["APPROVE", "REJECT", "RETURN"]);
  });

  it("keeps the person paid from approving or paying it", () => {
    const forCcm = req({ status: "CCM_REVIEW", payee_id: CCM.id });
    expect(availableActions(forCcm, CCM)).toEqual([]);
    expect(availableActions({ ...forCcm, status: "PAYMENT_PENDING" }, CCM)).toEqual([]);
  });

  it("refuses from a closed status with 409", () => {
    expect(checkTransition(req({ status: "PAID" }), "REJECT", ADMIN, "no")).toMatchObject({ ok: false, status: 409 });
  });

  it("lets Cost Control reject after approving, until it is marked paid", () => {
    const pending = req({ status: "PAYMENT_PENDING" });
    expect(checkTransition(pending, "REJECT", CCM)).toMatchObject({ ok: false, status: 400 });
    expect(checkTransition(pending, "REJECT", CCM, "Duplicate")).toEqual({ ok: true, to: "REJECTED" });
    expect(checkTransition(pending, "REJECT", ADMIN, "Duplicate")).toMatchObject({ ok: false, status: 403 });
    expect(checkTransition(pending, "REJECT", REQUESTER, "Duplicate")).toMatchObject({ ok: false, status: 403 });
    expect(checkTransition(req({ status: "PAID" }), "REJECT", CCM, "Too late")).toMatchObject({ ok: false, status: 409 });
  });
});

describe("sending a rejected request again", () => {
  const rejected = req({ status: "REJECTED" });
  it("starts its review from the beginning, with its bill on file", () => {
    expect(checkTransition(rejected, "RESUBMIT", REQUESTER, null, { billCount: 1, entryStage: "ADMIN_REVIEW" })).toEqual({ ok: true, to: "ADMIN_REVIEW" });
    expect(checkTransition(rejected, "RESUBMIT", REQUESTER, null, { billCount: 0 })).toMatchObject({ ok: false, status: 409 });
    expect(checkTransition(rejected, "RESUBMIT", ADMIN)).toMatchObject({ ok: false, status: 403 });
  });
});

describe("send back (2027-01-01)", () => {
  it("is for whoever may reject it, with what to correct", () => {
    expect(checkTransition(req(), "RETURN", ADMIN, " ")).toEqual({ ok: false, status: 400, message: "Say what needs to be corrected." });
    expect(checkTransition(req(), "RETURN", ADMIN, "Wrong amount")).toEqual({ ok: true, to: "INFO_REQUESTED" });
    expect(checkTransition(req(), "RETURN", CCM, "Wrong amount")).toMatchObject({ ok: false, status: 403 });
    expect(checkTransition(req(), "RETURN", REQUESTER, "Wrong amount")).toMatchObject({ ok: false, status: 403 });
    expect(checkTransition(req({ status: "PAYMENT_PENDING" }), "RETURN", CCM, "Wrong number")).toEqual({ ok: true, to: "INFO_REQUESTED" });
    expect(checkTransition(req({ status: "PAID" }), "RETURN", CCM, "Too late")).toMatchObject({ ok: false, status: 409 });
  });

  const back = (returned_from: "ADMIN_REVIEW" | "CCM_REVIEW" | "PAYMENT_PENDING") => req({ status: "INFO_REQUESTED", returned_from });

  it("returns to payment when sent back from there", () => {
    expect(checkTransition(back("PAYMENT_PENDING"), "RESUBMIT", REQUESTER)).toEqual({ ok: true, to: "PAYMENT_PENDING" });
  });

  it("can still be rejected, by whoever could at the step it left", () => {
    expect(checkTransition(back("ADMIN_REVIEW"), "REJECT", ADMIN, "Not needed")).toEqual({ ok: true, to: "REJECTED" });
    expect(checkTransition(back("ADMIN_REVIEW"), "REJECT", CCM, "Not needed")).toMatchObject({ ok: false, status: 403 });
    for (const step of ["CCM_REVIEW", "PAYMENT_PENDING"] as const) {
      expect(checkTransition(back(step), "REJECT", CCM, "Not needed")).toEqual({ ok: true, to: "REJECTED" });
      expect(checkTransition(back(step), "REJECT", CCM)).toMatchObject({ ok: false, status: 400 });
      expect(checkTransition(back(step), "REJECT", ADMIN, "Not needed")).toMatchObject({ ok: false, status: 403 });
      expect(checkTransition(back(step), "REJECT", ADMIN, "Not needed", { noActiveCcm: true })).toEqual({ ok: true, to: "REJECTED" });
      expect(checkTransition(back(step), "REJECT", REQUESTER, "Not needed")).toMatchObject({ ok: false, status: 403 });
    }
    expect(availableActions(back("PAYMENT_PENDING"), CCM)).toEqual(["REJECT"]);
  });

  it("can be withdrawn by the requester, approved before or not, until money is sent", () => {
    for (const step of ["ADMIN_REVIEW", "CCM_REVIEW", "PAYMENT_PENDING"] as const) {
      expect(checkTransition(back(step), "CANCEL", REQUESTER, null, { adminApproved: true })).toEqual({ ok: true, to: "CANCELLED" });
      expect(checkTransition(back(step), "CANCEL", CCM)).toMatchObject({ ok: false, status: 403 });
    }
    expect(checkTransition({ ...back("PAYMENT_PENDING"), paid_at: new Date() }, "CANCEL", REQUESTER)).toMatchObject({ ok: false, status: 403 });
  });

  it("a rejected request is not sent again on a cancelled order; one sent back is", () => {
    const order = { is_general: false, cancelled_at: new Date() };
    const reason = paymentEligibility({ status: "Completed", cancelled_at: order.cancelled_at, items: [] }).reason;
    expect(checkTransition(req({ status: "REJECTED", bill_details_required: true, order }), "RESUBMIT", REQUESTER)).toEqual({ ok: false, status: 409, message: reason });
    expect(checkTransition({ ...back("CCM_REVIEW"), bill_details_required: true, order }, "RESUBMIT", REQUESTER)).toMatchObject({ ok: true });
  });
});

describe("resubmit", () => {
  const returned = req({ status: "INFO_REQUESTED", returned_from: "CCM_REVIEW" });

  it("is the requester's alone", () => {
    expect(checkTransition(returned, "RESUBMIT", OTHER_CSM)).toMatchObject({ ok: false, status: 403 });
  });

  it("goes back to whoever returned it when nothing material changed", () => {
    expect(checkTransition(returned, "RESUBMIT", REQUESTER)).toEqual({ ok: true, to: "CCM_REVIEW" });
  });

  it("starts review again after a material change (GAP-D02)", () => {
    expect(checkTransition(returned, "RESUBMIT", REQUESTER, null, { materialChange: true, entryStage: "ADMIN_REVIEW" })).toEqual({
      ok: true,
      to: "ADMIN_REVIEW",
    });
    expect(checkTransition(returned, "RESUBMIT", REQUESTER, null, { materialChange: true })).toEqual({ ok: true, to: "ADMIN_REVIEW" });
  });

  it("calls more money or a new payee material, and nothing else", () => {
    const base = { amount: 1000, upi_method: "UPI_ID", upi_id: "a@okicici" };
    expect(isMaterialChange(base, { ...base, amount: 1200 })).toBe(true);
    expect(isMaterialChange(base, { ...base, upi_id: "b@okicici" })).toBe(true);
    expect(isMaterialChange(base, { ...base, upi_method: "MOBILE" })).toBe(true);
    expect(isMaterialChange(base, { ...base, amount: 800 })).toBe(false);
    expect(isMaterialChange(base, { ...base })).toBe(false);
  });
});

describe("cancel", () => {
  it("lets the requester withdraw before approval without a reason", () => {
    expect(checkTransition(req(), "CANCEL", REQUESTER)).toEqual({ ok: true, to: "CANCELLED" });
  });

  it("stops the requester once anyone has approved", () => {
    const afterAdmin = req({ status: "CCM_REVIEW" });
    expect(checkTransition(afterAdmin, "CANCEL", REQUESTER)).toMatchObject({ ok: false, status: 403 });
    // Bill route straight to Cost Control: nobody has approved yet.
    const billRoute = req({ status: "CCM_REVIEW", route: "CCM_ONLY" });
    expect(checkTransition(billRoute, "CANCEL", REQUESTER)).toEqual({ ok: true, to: "CANCELLED" });
    // Over-threshold bill request the Admin approved: the history says so.
    expect(checkTransition(billRoute, "CANCEL", REQUESTER, null, { adminApproved: true })).toMatchObject({ ok: false, status: 403 });
  });

  it("is not a reviewer's: they reject", () => {
    expect(checkTransition(req(), "CANCEL", ADMIN, "Duplicate")).toMatchObject({ ok: false, status: 403 });
  });

  it("is not open to anyone once approved for payment (GAP-C07)", () => {
    const pending = req({ status: "PAYMENT_PENDING" });
    expect(checkTransition(pending, "CANCEL", CCM, "Duplicate")).toMatchObject({ ok: false, status: 409 });
    expect(checkTransition(pending, "CANCEL", ADMIN, "Duplicate")).toMatchObject({ ok: false, status: 409 });
    expect(checkTransition(pending, "CANCEL", REQUESTER)).toMatchObject({ ok: false, status: 409 });
  });
});

describe("paid and close", () => {
  it("marks paid and closes as Cost Control", () => {
    expect(checkTransition(req({ status: "PAYMENT_PENDING", bill_details_required: true }), "MARK_PAID", CCM)).toEqual({ ok: true, to: "PAID" });
    // The bill came with the request, so nothing is left once it is paid.
    expect(checkTransition(req({ status: "PAYMENT_PENDING" }), "MARK_PAID", CCM)).toEqual({ ok: true, to: "CLOSED" });
    expect(checkTransition(req({ status: "PAID" }), "CLOSE", CCM)).toEqual({ ok: true, to: "CLOSED" });
    expect(checkTransition(req({ status: "PAID" }), "CLOSE", ADMIN)).toMatchObject({ ok: false, status: 403 });
  });

  it("won't close a bill request without its bill", () => {
    const r = req({ status: "PAID", bill_details_required: true });
    expect(checkTransition(r, "CLOSE", CCM, null, { billCount: 0 })).toMatchObject({ ok: false, status: 409 });
    expect(checkTransition(r, "CLOSE", CCM, null, { billCount: 2 })).toEqual({ ok: true, to: "CLOSED" });
  });
});

describe("paymentEligibility", () => {
  it("opens with nothing in production", () => {
    expect(paymentEligibility({ status: "Active", items: [{}] }).eligible).toBe(true);
  });

  it("waits for production to finish", () => {
    const order = { status: "Active" as const, items: [{ assignments: [1], production_completed: true }, { assignments: [1], production_completed: false }] };
    expect(paymentEligibility(order)).toMatchObject({ eligible: false });
    order.items[1].production_completed = true;
    expect(paymentEligibility(order).eligible).toBe(true);
  });

  it("lets a CSM ask during production, but not once billing starts", () => {
    const order = { status: "Active" as const, items: [{ assignments: [1], production_completed: false }] };
    expect(paymentEligibility(order, { duringProduction: true }).eligible).toBe(true);
    expect(paymentEligibility({ ...order, stores: [{ invoice_id: 3 }] }, { duringProduction: true }).eligible).toBe(false);
  });

  it("closes once any store is invoiced", () => {
    expect(paymentEligibility({ status: "Installed", items: [], stores: [{ invoice_id: 3 }] }).eligible).toBe(false);
  });
});
