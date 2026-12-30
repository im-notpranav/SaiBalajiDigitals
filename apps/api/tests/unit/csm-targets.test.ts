import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => { process.env.JWT_SECRET ??= "unit-tests-only"; process.env.DATABASE_URL ??= "postgresql://unit@127.0.0.1:1/none"; });
import { incentiveOn, fyMonths, toRecover } from "../../src/services/csm-targets";
import { paidIn } from "../../src/controllers/csm-targets.controller";
import { SETTINGS } from "../../src/utils/app-settings";

const slabs = [{ upto: 500_000, percent: 1.5 }, { upto: null, percent: 2 }];

describe("incentive slabs", () => {
  it("gives each part of the excess its own slab's percent", () => {
    expect(incentiveOn(800_000, slabs)).toBe(13_500);
    expect(incentiveOn(500_000, slabs)).toBe(7_500);
    expect(incentiveOn(100_000, slabs)).toBe(1_500);
    expect(incentiveOn(0, slabs)).toBe(0);
    expect(incentiveOn(4_349_025.32, [{ upto: null, percent: 1.5 }])).toBe(65_235.38);
    // No end on the slabs: past the last one nothing is earned.
    expect(incentiveOn(900_000, [{ upto: 100_000, percent: 1 }, { upto: 500_000, percent: 2 }, { upto: null, percent: 0 }])).toBe(9_000);
  });
  it("accepts only slabs that rise and end open", () => {
    const ok = SETTINGS.csm_incentive_slabs.valid;
    expect(ok(slabs)).toBe(true);
    expect(ok([{ upto: 5, percent: 1 }])).toBe(false);
    expect(ok([{ upto: 5, percent: 1 }, { upto: 5, percent: 2 }, { upto: null, percent: 3 }])).toBe(false);
    expect(ok([{ upto: null, percent: 1 }, { upto: null, percent: 2 }])).toBe(false);
    expect(ok([{ upto: null, percent: 101 }])).toBe(false);
    expect(ok([])).toBe(false);
  });
});

describe("recovery after credit notes", () => {
  const paid = { eligible: true, paid_on: new Date(), calculated: 13_500, amount: 13_500, waived: 0, target: 1_000_000, slabs, recoveredIn: [] as { amount: number }[] } as any;
  it("is what the lower achievement no longer earns", () => {
    expect(toRecover(paid, 1_800_000)).toBe(0);
    expect(toRecover(paid, 1_500_000)).toBe(6_000);
    expect(toRecover(paid, 500_000)).toBe(13_500);
    expect(toRecover({ ...paid, waived: 1_000, recoveredIn: [{ amount: 2_000 }] }, 1_500_000)).toBe(3_000);
    expect(toRecover({ ...paid, paid_on: null }, 0)).toBe(0);
  });
  it("never takes back more than was given", () => expect(toRecover({ ...paid, amount: 5_000 }, 0)).toBe(5_000));
});

it("reads what was paid from the owner's remarks", () => {
  expect(paidIn("55,000 Paid")).toBe(55_000);
  expect(paidIn("Paid 121000")).toBe(121_000);
  expect(paidIn("Not Eligible")).toBeNull();
  expect(paidIn("Paid")).toBeNull();
});

it("runs the financial year from April", () => {
  expect(fyMonths("2027-02")[0]).toBe("2026-04");
  expect(fyMonths("2026-04")[11]).toBe("2027-03");
});
