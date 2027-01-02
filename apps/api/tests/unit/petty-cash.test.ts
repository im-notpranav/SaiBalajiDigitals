import { describe, expect, it } from "vitest";
import { balancesOf, costOf, type Move, particularsOf, settling, shortageOf, sum } from "../../src/services/petty-cash";

/** The sums of petty cash (owner, 2027-01-02). */

const at = (day: string) => new Date(`${day}T00:00:00Z`);
const move = (kind: Move["kind"], amount: number, day = "2027-01-02", mode: Move["mode"] = "CASH"): Move => ({ kind, mode, amount, day: at(day) });

describe("balances", () => {
  it("keeps the cash apart from UPI and bank", () => {
    const moves = [move("RECEIVED", 500), move("RECEIVED", 200, "2027-01-02", "UPI"), move("RECEIVED", 100, "2027-01-02", "BANK"), move("GIVEN", 100), move("RETURNED", 20, "2027-01-02", "UPI"), move("EXTRA", 5.5)];
    expect(balancesOf(moves)).toEqual({ cash: 394.5, bank: 320 });
  });
  it("stops at the end of a day", () => {
    const moves = [move("RECEIVED", 500, "2027-01-01"), move("GIVEN", 100, "2027-01-02")];
    expect(balancesOf(moves, "2026-12-31")).toEqual({ cash: 0, bank: 0 });
    expect(balancesOf(moves, "2027-01-01")).toEqual({ cash: 500, bank: 0 });
  });
  it("does not drift on paise", () => {
    expect(balancesOf(Array.from({ length: 10 }, () => move("RECEIVED", 0.1)))).toEqual({ cash: 1, bank: 0 });
    expect(sum([0.1, 0.2])).toBe(0.3);
  });
});

describe("shortages", () => {
  it("finds none while the box holds enough, whatever the order within a day", () => {
    expect(shortageOf([move("GIVEN", 100), move("RECEIVED", 100)])).toBeNull();
  });
  it("names the purse and the day, and the worst of it", () => {
    const moves = [move("RECEIVED", 50, "2027-01-01"), move("GIVEN", 80, "2027-01-01"), move("GIVEN", 20, "2027-01-02"), move("RECEIVED", 500, "2027-01-03")];
    expect(shortageOf(moves)).toEqual({ purse: "cash", day: "2027-01-01", short: 50 });
  });
  it("does not let UPI cover cash", () => {
    expect(shortageOf([move("RECEIVED", 500, "2027-01-02", "UPI"), move("GIVEN", 1)])).toEqual({ purse: "cash", day: "2027-01-02", short: 1 });
  });
});

describe("an expense", () => {
  it("costs what was given and extra, less what came back", () => {
    expect(costOf([move("GIVEN", 100), move("RETURNED", 20), move("EXTRA", 35)])).toEqual({ given: 100, extra: 35, returned: 20, paid: 135, net: 115 });
  });
  it("is settled by the rest coming back, by an extra amount, or by nothing", () => {
    expect(settling(100, 80)).toEqual({ kind: "RETURNED", amount: 20 });
    expect(settling(100, 130.5)).toEqual({ kind: "EXTRA", amount: 30.5 });
    expect(settling(100, 100)).toBeNull();
    expect(settling(100, 0)).toEqual({ kind: "RETURNED", amount: 100 });
  });
  it("says what it was for once", () => {
    expect(particularsOf("Lunch", "")).toBe("Lunch");
    expect(particularsOf("Lunch", "lunch")).toBe("Lunch");
    expect(particularsOf("Travel", "Auto to site")).toBe("Travel: Auto to site");
  });
});
