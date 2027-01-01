import { describe, expect, it } from "vitest";
import { cityBranchCode } from "../../src/utils/branch-city";
import { parseMasterSheet, planSheet, type ExistingEntry } from "../../src/utils/master-workbook";

/** A branch's own city is its Base City, with every area of it (owner, 2027-01-01). */

describe("which branch's own city a place is in", () => {
  it("goes by the district or the place's own name, in any spelling", () => {
    for (const a of [
      { name: "Koramangala", district: "Bengaluru" },
      { name: "Hebbal", district: " bangalore urban " },
      { name: "Whitefield", district: "Bengaluru Urban" },
      { name: "Bangalore" },
      { name: "Bengaluru Airport", district: null },
      { name: "Jayanagar Bangalore" },
    ])
      expect(cityBranchCode(a), a.name).toBe("BLR");
    for (const a of [{ name: "Benz Circle", district: "Vijayawada" }, { name: "VIJAYAWADA" }, { name: "Vijaywada One Town" }]) expect(cityBranchCode(a), a.name).toBe("VJA");
  });

  it("by its name only when the district is not known or is the city's", () => {
    for (const a of [
      { name: "Bangalore Bakery, Kukatpally", district: "Hyderabad" },
      { name: "Bangalore Airport", district: "Bangalore Rural" },
      { name: "Vijayawada Junction", district: "Guntur" },
      { name: "Bangalore", district: "Krishna" },
      { name: "Machilipatnam", district: "Krishna" },
      { name: "Nandigama", district: "NTR" },
    ])
      expect(cityBranchCode(a), `${a.name}, ${a.district}`).toBeNull();
    for (const district of [undefined, null, "", "  ", "NTR", "krishna", "Vijayawada"]) expect(cityBranchCode({ name: "Vijayawada One Town", district }), String(district)).toBe("VJA");
    for (const district of ["", "Bengaluru", "bangalore urban"]) expect(cityBranchCode({ name: "Bangalore Airport", district }), district).toBe("BLR");
  });

  it("not the countryside, a road to it, or another word", () => {
    for (const a of [
      { name: "Devanahalli", district: "Bangalore Rural" },
      { name: "Bangalore Rural" },
      { name: "Vijayawada Highway" },
      { name: "Kurnool", district: "Kurnool" },
      { name: "Old Bangalore Road", district: "Anantapur" },
      { name: "Bangalorepet" },
      { name: "", district: "" },
    ])
      expect(cityBranchCode(a), a.name).toBeNull();
    // On the highway's name, but in the city itself.
    expect(cityBranchCode({ name: "Vijayawada Highway", district: "Vijayawada" })).toBe("VJA");
  });
});

describe("in the Locations sheet", () => {
  const branches = [{ id: 1, code: "HYD", is_default: true }, { id: 2, code: "VJA", is_default: false }, { id: 3, code: "BLR", is_default: false }];
  const plan = (rows: string[][], had: Partial<ExistingEntry>[] = []) =>
    planSheet(
      "LOCATION",
      parseMasterSheet("LOCATION", [["Name", "Base City / Out of Base City", "District"], ...rows]),
      had.map((e, i) => ({ id: i + 1, name: "", district: null, needs_confirmation: false, is_active: true, locality: e.base_branch_id ? "LOCAL" : "NON_LOCAL", base_branch_id: null, ...e }) as ExistingEntry),
      { branches },
    );

  it("a new place in the city is that branch's whatever the cell says, unless it names a branch", () => {
    const { adds } = plan([
      ["Koramangala", "Out of Base City", "Bengaluru"],
      ["Indiranagar", "Base City", "Bengaluru"],
      ["Hebbal", "", "Bengaluru Urban"],
      ["Attibele", "Base City (VJA)", "Bengaluru"],
      ["Devanahalli", "Out of Base City", "Bangalore Rural"],
    ]);
    expect(adds.map((a) => [a.data.base_branch_id, a.data.needs_confirmation])).toEqual([[3, false], [3, false], [3, false], [2, false], [null, false]]);
    expect(adds[0]!.detail).toContain("Base City (BLR)");
  });

  it("one in the list is put right, and one the Admin gave to another branch stays", () => {
    const had = [
      { name: "Koramangala", district: "Bengaluru", base_branch_id: null },
      { name: "Indiranagar", district: "Bengaluru", base_branch_id: 3, base_code: "BLR" },
      { name: "Hosur", district: "Bengaluru", base_branch_id: 1 },
      { name: "Yelahanka", district: "Yelahanka", base_branch_id: 1 },
    ];
    const { updates, unchanged } = plan([["Koramangala", "Out of Base City"], ["Indiranagar", "Base City"], ["Hosur", "Base City"], ["Yelahanka", "", "Bengaluru"]], had);
    expect(updates.map((u) => [u.name, u.data.base_branch_id])).toEqual([["Koramangala", 3], ["Yelahanka", 3]]);
    expect(unchanged).toBe(2);
  });
});
