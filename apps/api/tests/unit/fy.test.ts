import { describe, expect, it } from "vitest";
import {
  currentFyStartYear,
  fyOf,
  fyOrderWhere,
  fyRangeQuery,
  inFy,
  parseFy,
} from "../../src/utils/fy";

// 12 Dec 2026, India time: FY 2026-27.
const NOW = new Date("2026-12-12T06:00:00Z");

describe("financial year (change list 2026-12-12 B)", () => {
  it("rolls over on 1 April, India time", () => {
    expect(currentFyStartYear(new Date("2027-03-31T18:00:00Z"))).toBe(2026); // 23:30 IST, 31 Mar
    expect(currentFyStartYear(new Date("2027-03-31T18:31:00Z"))).toBe(2027); // 00:01 IST, 1 Apr
    expect(currentFyStartYear(NOW)).toBe(2026);
  });

  it("reads X-FY as a start year within the picker's list", () => {
    expect(parseFy("2025", NOW)?.label).toBe("FY 2025-26");
    expect(parseFy("2025", NOW)?.current).toBe(false);
    expect(parseFy("2026", NOW)?.current).toBe(true);
    for (const bad of [undefined, "", "25", "2023", "2027", "abcd", ["2025x"]])
      expect(parseFy(bad, NOW)).toBeNull();
  });

  it("spans 1 April to 31 March in India time", () => {
    const fy = fyOf(2025, NOW);
    expect(inFy(new Date("2025-03-31T18:29:00Z"), fy)).toBe(false); // 23:59 IST, 31 Mar 2025
    expect(inFy(new Date("2025-03-31T18:30:00Z"), fy)).toBe(true); // 00:00 IST, 1 Apr 2025
    expect(inFy(new Date("2026-03-31T18:29:00Z"), fy)).toBe(true);
    expect(inFy(new Date("2026-03-31T18:30:00Z"), fy)).toBe(false);
  });

  it("carries open orders only into the current FY", () => {
    expect(JSON.stringify(fyOrderWhere(fyOf(2026, NOW)))).toContain('"status"');
    expect(JSON.stringify(fyOrderWhere(fyOf(2025, NOW)))).not.toContain('"status"');
    expect(fyOrderWhere(null)).toEqual({});
  });

  it("gives a report the FY's span when it names no dates", () => {
    expect(fyRangeQuery({}, fyOf(2025, NOW), NOW)).toEqual({
      from: "2025-04-01",
      to: "2026-03-31",
    });
    expect(fyRangeQuery({}, fyOf(2026, NOW), NOW)).toEqual({
      from: "2026-04-01",
      to: "2026-12-12",
    });
    expect(fyRangeQuery({ from: "2026-05-01" }, fyOf(2025, NOW), NOW)).toEqual({
      from: "2026-05-01",
    });
    expect(fyRangeQuery({}, null, NOW)).toEqual({});
  });
});
