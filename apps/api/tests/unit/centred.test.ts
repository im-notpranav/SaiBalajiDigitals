import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isCentred } from "../../src/utils/centred";

describe("the centred and bold columns of every report table (owner, 2027-01-02)", () => {
  it("are the owner's list, whatever words stand around them", () => {
    for (const head of ["S.No", "#", "Order No", "Order Number", "Branch", "Width", "Height", "Size (W) Inches", "Size (H)", "SFT", "Total SFT", "Last Month Wastage (Sft)", "Qty", "In. No", "Invoice No", "Billing Status", "Orders", "No Of Orders", "Above 30 Days, Orders", "Lines", "Month", "Pending Tax Invoice 2nd Copies Qty up to 20th"])
      expect(isCentred(head), head).toBe(true);
  });
  it("and nothing else", () => {
    for (const head of ["Client Name", "Order Date", "Order Value", "Order Ageing", "Invoice Amount", "Invoice Date", "Amount (Without Tax)", "Media", "Line Item", "CSM Name", "Month Billed Amount", "Last Month Billing Amount", "2nd Invoice", "GRN No", "Pending GRN Above 30 Days Qty & Amount", "Total Pending Bills to Submit 30 Days Qty, Highest Ageing Days & Company Name"])
      expect(isCentred(head), head).toBe(false);
  });
  it("is the same rule on screen", () => {
    const body = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/Same as apps\S+/, "");
    expect(body("../../../web/src/lib/centred.ts")).toBe(body("../../src/utils/centred.ts"));
  });
});
