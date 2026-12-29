import { readFileSync } from "node:fs";
import path from "node:path";
import * as xlsx from "xlsx";
import { describe, expect, it } from "vitest";
import { writeBook } from "../../src/utils/title-book";
import { titleCase } from "../../src/utils/title-case";

describe("titleCase", () => {
  it.each([
    ["bill requested by the CSM", "Bill Requested By The CSM"],
    ["You're all caught up! don’t wait", "You're All Caught Up! Don’t Wait"],
    ["follow-up (optional) and/or 5-day", "Follow-Up (Optional) And/Or 5-Day"],
    ["mail ravi@example.com or see https://a.in/go", "Mail ravi@example.com Or See https://a.in/go"],
    ["open sbd-bms.apk on your iPhone", "Open sbd-bms.apk On Your iPhone"],
    ["paid ₹500 on ORD000012\nby uv5", "Paid ₹500 On ORD000012\nBy uv5"],
    ["", ""],
  ])("%s", (from, to) => expect(titleCase(from)).toBe(to));

  it("is the same in the web app", () => {
    const rule = (p: string) => {
      const s = readFileSync(path.resolve(__dirname, "../../../..", p), "utf8").replace(/\r/g, "");
      return [s.match(/const AS_IS = .*/)![0], s.match(/export const titleCase[\s\S]*?\n {2}\);/)![0]];
    };
    expect(rule("apps/web/src/lib/title-case.ts")).toEqual(rule("apps/api/src/utils/title-case.ts"));
  });
});

describe("writeBook", () => {
  it("changes headings, labels, guides and sheet names, never the data", () => {
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["Line item", "km per litre"], ["acp board", 4]]), "By month");
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["Item", "Value"], ["Made on", "some text"]]), "Summary");
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["How to fill"], ["One row is one store."]]), "How to fill");
    const out = xlsx.read(writeBook(wb), { type: "buffer" });
    const rows = (n: string) => xlsx.utils.sheet_to_json(out.Sheets[n]!, { header: 1 });
    expect(out.SheetNames).toEqual(["By Month", "Summary", "How To Fill"]);
    expect(rows("By Month")).toEqual([["Line Item", "Km Per Litre"], ["acp board", 4]]);
    expect(rows("Summary")).toEqual([["Item", "Value"], ["Made On", "some text"]]);
    expect(rows("How To Fill")).toEqual([["How To Fill"], ["One Row Is One Store."]]);
  });
});
