/**
 * The columns that stand centred and bold in every report table, on screen and in Excel (owner,
 * 2027-01-02): serial number, order number, branch, width, height, SFT, quantity, invoice number,
 * billing status, orders, lines and month. Told by the heading, so a new report follows by itself.
 * Same as apps/api/src/utils/centred.ts.
 */
const NAMES = new Set([
  "#", "s no", "sl no", "sno", "serial no", "serial number", "order", "order no", "order number", "original order", "branch", "w", "h", "width", "height", "size", "size inches", "size w x h", "w x h", "size in",
  "width inches", "height inches", "width in", "height in", "sq ft", "in no", "invoice", "invoice no", "invoice number", "billing", "billing status", "line", "line no", "month",
]);
/** A count or a measure keeps its rule with other words around it: "Total SFT", "No Of Orders", "Last Month Wastage (Sft)". */
const COUNTS = /(^|\s)(sft|qty|quantity)(\s|$)|^(orders|lines)(\s|$)|\s(orders|lines)$/;

export function isCentred(head: string): boolean {
  // "Size (W) Inches" and "Size (H)" are sizes; what stands in brackets does not change that.
  const plain = (text: string) => text.toLowerCase().replace(/×/g, "x").replace(/[^a-z0-9#]+/g, " ").trim();
  const name = plain(head.replace(/\((w|h|in|inches)\)/gi, " "));
  // A cell that gathers several facts, such as a quantity, an age and a name, is read as a sentence.
  if (name.length > 48) return false;
  return NAMES.has(name) || (COUNTS.test(name) && !/amount|&|,.*name/i.test(head));
}
