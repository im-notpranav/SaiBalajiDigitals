import { describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { buildOrderTemplate, parseOrderTemplate } from "../../src/utils/order-template";

/** The first sheet's XML, read straight from the zip. */
function sheetXml(book: Buffer): string {
  const zip = xlsx.CFB.read(book, { type: "buffer" });
  const at = zip.FullPaths.findIndex((p: string) => p.endsWith("/xl/worksheets/sheet1.xml"));
  return Buffer.from(zip.FileIndex[at]!.content as Uint8Array).toString("utf8");
}

const HEADER = [
  "S.No", "Date", "Client Name", "Location", "Store Name", "Order No", "Media",
  "Size (W) Inches", "Size (H) Inches", "Qty", "Total SFT", "Rate", "Amount", "Remark", "Reason",
];
const row = (remark: string, reason = "") =>
  ["", "01/12/2026", "Ad India", "Malakpet", "Store 1", "", "Eco Solvent", 10, 10, 1, "", 50, "", remark, reason];

function sheetOf(rows: unknown[][]): Buffer {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([HEADER, ...rows]), "Orders");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
}

describe("order template pick-lists (D20)", () => {
  it("adds a hidden Lists sheet and warning-style drop-downs on the name columns", () => {
    const book = buildOrderTemplate({ clients: ["Ad India", "B & Co"], locations: ["Malakpet"], media: ["Eco Solvent"] });
    const wb = xlsx.read(book, { type: "buffer" });
    expect(wb.SheetNames).toEqual(["Orders", "How to fill", "Lists"]);
    expect(wb.Workbook?.Sheets?.[2]?.Hidden).toBe(1);
    expect(wb.Sheets.Lists!.A3!.v).toBe("B & Co");
    expect(wb.Sheets.Orders!.N1!.v).toBe("Remark");

    const xml = sheetXml(book);
    expect(xml).toContain('<dataValidations count="4">');
    expect(xml).toContain('sqref="C2:C1001"><formula1>Lists!$A$2:$A$3</formula1>');
    expect(xml).toContain('sqref="G2:G1001"><formula1>Lists!$C$2:$C$2</formula1>');
    expect(xml).toContain('sqref="N2:N1001"><formula1>Lists!$D$2:$D$7</formula1>');
    expect(xml).toContain('errorStyle="warning"');
    // The block sits before ignoredErrors, as the schema requires.
    expect(xml.indexOf("<dataValidations")).toBeLessThan(xml.indexOf("</worksheet>"));
    if (xml.includes("<ignoredErrors")) expect(xml.indexOf("<dataValidations")).toBeLessThan(xml.indexOf("<ignoredErrors"));
  });

  it("leaves out a drop-down whose list is empty", () => {
    const xml = sheetXml(buildOrderTemplate({ clients: [], locations: ["Malakpet"], media: ["Eco Solvent"] }));
    expect(xml).toContain('<dataValidations count="3">');
    expect(xml).not.toContain('sqref="C2:C1001"');
  });

  it("still parses its own blank template headings", () => {
    const r = parseOrderTemplate(buildOrderTemplate({ clients: ["Ad India"], locations: ["Malakpet"], media: ["Eco Solvent"] }));
    expect(r.fileError).toBe("The sheet has no order rows.");
  });

  it("reads the Remark column: known remarks kept, Other needs a reason, export-only remarks dropped", () => {
    const r = parseOrderTemplate(sheetOf([row("Other", "Torn in transit"), row("under warranty"), row("Bogus"), row("Other"), row("Extra Amount"), row("")]));
    const items = r.orders[0]!.stores[0]!.items;
    expect(items.map((i) => [i.remarks ?? null, i.remarks_other_text ?? null])).toEqual([
      ["Other", "Torn in transit"],
      ["UnderWarranty", null],
      [null, null],
      [null, null],
    ]);
    expect(r.errors.map((e) => e.row)).toEqual([4, 5]);
    expect(r.errors[0]!.message).toContain('Remark "Bogus"');
    expect(r.errors[1]!.message).toContain("Reason");
  });

  it("reads both the old word Recce and the new Recce order (2026-12-25)", () => {
    const r = parseOrderTemplate(sheetOf([row("Recce"), row("Recce order")]));
    expect(r.errors).toEqual([]);
    expect(r.orders[0]!.stores[0]!.items.map((i) => i.remarks)).toEqual(["Recce", "Recce"]);
  });
});
