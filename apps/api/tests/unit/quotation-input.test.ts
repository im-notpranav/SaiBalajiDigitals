import { describe, expect, it } from "vitest";
import { rupeesInWords } from "../../src/utils/quotation";
import { looksLikeRows, parsePastedLines } from "../../../web/src/components/quotation/paste-lines";

/** The quotation's amount in words, and rows pasted from Excel into the form (owner, 2026-12-15). */

describe("rupeesInWords", () => {
  it("writes Indian words with lakh and crore, and paise", () => {
    expect(rupeesInWords(15421.04)).toBe("Rupees Fifteen Thousand Four Hundred Twenty One and Paise Four Only");
    expect(rupeesInWords(3480497.69)).toBe("Rupees Thirty Four Lakh Eighty Thousand Four Hundred Ninety Seven and Paise Sixty Nine Only");
    expect(rupeesInWords(12_00_00_000)).toBe("Rupees Twelve Crore Only");
    expect(rupeesInWords(100)).toBe("Rupees One Hundred Only");
  });
});

describe("parsePastedLines", () => {
  it("reads tab-separated rows, skips the header, and leaves the rate empty when not given", () => {
    const text = [
      "Store Name\tArea Name\tDescription\tSize (W) Inches\tSize (H) Inches\tQty\tRate",
      "Big C Mobiles\tWarangal\tACP Led Sign Board\t120\t48\t1\t1,250.00",
      "Select Mobiles\tAmberpet\tFlex\t60\t36\t2\t",
      "",
    ].join("\r\n");
    const out = parsePastedLines(text);
    expect(out.problems).toEqual([]);
    expect(out.lines).toEqual([
      { row: 2, store_name: "Big C Mobiles", area_name: "Warangal", description: "ACP Led Sign Board", width_in: 120, height_in: 48, qty: 1, rate: 1250 },
      { row: 3, store_name: "Select Mobiles", area_name: "Amberpet", description: "Flex", width_in: 60, height_in: 36, qty: 2, rate: null },
    ]);
  });

  it("names the rows it leaves out", () => {
    const out = parsePastedLines("A\tB\tFlex\t12.345\t10\t1\nA\tB\n\tB\tFlex\t10\t10\t1");
    expect(out.lines).toEqual([]);
    expect(out.problems).toEqual([
      "Row 1: W, H and Qty must be more than 0, up to 2 decimals.",
      "Row 2: needs Store, Area, Description, W, H and Qty.",
      "Row 3: store, area and description are needed.",
    ]);
  });

  it("tells rows from a single value", () => {
    expect(looksLikeRows("120")).toBe(false);
    expect(looksLikeRows("a\tb")).toBe(false);
    expect(looksLikeRows("a\tb\tc\t1\t2\t3")).toBe(true);
    expect(looksLikeRows("a\tb\nc\td")).toBe(true);
  });
});
