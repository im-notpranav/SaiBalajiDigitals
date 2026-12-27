/**
 * Quotation rules (owner, 2026-12-14): numbering, money and who may see which quotation.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { clientsShownTo } from "./client-owner";

/** GST on every quotation, on the total of its lines. */
export const GST_RATE = 0.18;

const IST_MS = 330 * 60_000;

/** "261214": the day in India time, as used in the quote number. */
export function dayCode(now = new Date()): string {
  const d = new Date(now.getTime() + IST_MS);
  return `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** The next quote number: SBD + YYMMDD + a 3-digit count that starts again each day (SBD261214001). */
export async function nextQuoteNo(tx: Prisma.TransactionClient = prisma, now = new Date()): Promise<string> {
  const day = dayCode(now);
  const rows = await tx.$queryRaw<{ last_number: number }[]>`
    INSERT INTO "QuotationSequence" ("day_code", "last_number") VALUES (${day}, 1)
    ON CONFLICT ("day_code") DO UPDATE SET "last_number" = "QuotationSequence"."last_number" + 1
    RETURNING "last_number"`;
  return `SBD${day}${String(rows[0].last_number).padStart(3, "0")}`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** SFT = W x H / 144 x Qty and Amount = SFT x Rate, both to 2 decimals: the order lines' rule. */
export function lineMoney(w: number, h: number, qty: number, rate: number) {
  const total_sft = round2(((w * h) / 144) * qty);
  return { total_sft, amount: round2(total_sft * rate) };
}

/** Total of the lines, GST at 18 % on it, and the grand total. */
export function totals(amounts: number[]) {
  const total = round2(amounts.reduce((a, b) => a + b, 0));
  const gst = round2(total * GST_RATE);
  return { total, gst, grand_total: round2(total + gst) };
}

/**
 * Which quotations a user sees: the Admin and the Operations Head all; a CSM those of the
 * clients they own or back up, of the leads given to them, and their own (owner, 2026-12-14).
 */
export function quotationScope(user: { id: number; role: string }): Prisma.QuotationWhereInput {
  if (user.role === "ADMIN" || user.role === "OPERATIONS_HEAD") return {};
  return { OR: [{ created_by: user.id }, { client: { csm_user_id: user.id } }, { client: { backup_csm_user_id: user.id } }, { lead: { csm_user_id: user.id } }] };
}

/**
 * The clients a user may quote: the Admin any active one; a CSM the same clients they may open
 * orders for (own, backup, and clients with no CSM such as the house companies). One rule for
 * orders, quotations and recce tasks, so a client on New Order is also on New Quotation
 * (owner, 2026-12-20).
 */
export function quotableClients(user: { id: number; role: string }): Prisma.ClientWhereInput {
  if (user.role === "ADMIN") return { is_active: true };
  return clientsShownTo(user.id);
}

/** "10/12/2026", the date as on the sample quotation. */
export function ddmmyyyySlash(d: Date): string {
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
}

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

/** 0 to 99 in words ("Forty Two"). */
const twoDigits = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`);

/** A whole number in Indian words: crore, lakh, thousand, hundred. */
function indianWords(n: number): string {
  if (n === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7);
  if (crore) parts.push(`${indianWords(crore)} Crore`);
  const lakh = Math.floor((n % 1e7) / 1e5);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  const thousand = Math.floor((n % 1e5) / 1e3);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  const hundred = Math.floor((n % 1e3) / 100);
  if (hundred) parts.push(`${ONES[hundred]} Hundred`);
  const rest = n % 100;
  if (rest) parts.push(twoDigits(rest));
  return parts.join(" ");
}

/** "Rupees Fifteen Thousand Four Hundred Twenty One and Paise Four Only", for the grand total. */
export function rupeesInWords(amount: number): string {
  const paiseTotal = Math.round(amount * 100);
  const rupees = Math.floor(paiseTotal / 100);
  const paise = paiseTotal % 100;
  return `Rupees ${indianWords(rupees)}${paise ? ` and Paise ${twoDigits(paise)}` : ""} Only`;
}

/** "40,350.00": rupees with Indian digit grouping. */
export const inr = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
