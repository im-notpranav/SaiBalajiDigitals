import PDFDocument from "pdfkit";
import { asset } from "./recce/report-data";
import { ROLE_LABEL } from "../utils/roles";
import { rupeesInWords } from "../utils/quotation";
import { formatMinutes } from "../utils/work-allocation";
import { monthDates, monthName } from "./payroll-month";
import type { PayLine } from "./payroll";

export interface Slip {
  id: number;
  month: string;
  name: string;
  emp_code: string;
  role: string;
  line: PayLine;
  paid_at: Date | null;
  reference: string | null;
}

const BLUE = "#1769E0", ORANGE = "#FF7A1A", PALE = "#FFF1E6", INK = "#1F2937", GREY = "#6B7280", RULE = "#D6DCE5";
const M = 42;
const W = 595.28 - M * 2;
const inr = (n: number) => `${n < 0 ? "-" : ""}₹${Math.abs(n).toLocaleString("en-IN")}`;
const days = (n: number) => `${n} ${n === 1 || n === 0.5 ? "day" : "days"}`;

/** What was added and what was taken off, in the words the pages use too. */
export function slipLines(l: PayLine): { earned: [string, number][]; taken: [string, number][] } {
  const earned: [string, number][] = [[l.days.whole_month ? "Salary" : `Salary for ${days(l.days.employed_days)} on the staff`, l.base]];
  if (l.overtime) earned.push([`Overtime, ${formatMinutes(l.ot_minutes)} at ${inr(l.ot_rate)} an hour`, l.overtime]);
  const taken: [string, number][] = [];
  if (l.cut) taken.push([`Absent and leave, ${days(l.cut_days)}`, l.cut]);
  for (const a of l.adjustments) (a.amount > 0 ? earned : taken).push([a.reason, Math.abs(a.amount)]);
  if (l.advance_cut) taken.push(["Salary advance", l.advance_cut]);
  if (l.loan_cut) taken.push(["Loan", l.loan_cut]);
  return { earned, taken };
}

/** The bundled font has no rupee sign, in our own words or in a reason someone typed. */
const printable = (s: string) => s.replace(/₹\s*/g, "Rs. ");

/** One page for each payslip. */
export function payslipPdf(slips: Slip[], company: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false, info: { Title: slips.length === 1 ? `Payslip ${slips[0]!.name}` : "Payslips", Author: company } });
  doc.registerFont("R", asset("carlito-400.woff"));
  doc.registerFont("B", asset("carlito-700.woff"));
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const text = (s: string, x: number, y: number, o: { font?: "R" | "B"; size?: number; color?: string; width?: number; align?: "left" | "right" | "center" } = {}) =>
    doc.font(o.font ?? "R").fontSize(o.size ?? 10.5).fillColor(o.color ?? INK).text(printable(s), x, y, { width: o.width, align: o.align });

  for (const s of slips) {
    const l = s.line;
    doc.addPage();
    doc.rect(0, 0, 595.28, 78).fill(BLUE);
    doc.rect(0, 78, 595.28, 4).fill(ORANGE);
    text(company, M, 22, { font: "B", size: 18, color: "#FFFFFF", width: W });
    text(`Payslip for ${monthName(s.month)} (${monthDates(s.month)})`, M, 48, { size: 12, color: "#FFFFFF" });

    let y = 104;
    const facts: [string, string][] = [
      ["Name", s.name],
      ["Employee code", s.emp_code],
      ["Role", ROLE_LABEL[s.role] ?? s.role],
      ["Monthly salary", inr(l.salary)],
      ["One day's pay", `₹${l.day_rate.toLocaleString("en-IN")} (salary ÷ 30)`],
      ["Payslip number", String(s.id)],
    ];
    facts.forEach(([k, v], i) => {
      const x = M + (i % 2) * (W / 2);
      text(k, x, y, { size: 9, color: GREY });
      text(v, x, y + 11, { font: "B", width: W / 2 - 10 });
      if (i % 2) y += 34;
    });

    const counts: [string, number][] = [["Working days", l.days.workdays], ["Present", l.days.present], ["Half days", l.days.half_days], ["Leave", l.days.leave], ["Absent", l.days.absent], ["Paid leave", l.leave_paid]];
    y += 4;
    doc.roundedRect(M, y, W, 44, 6).fill(PALE);
    counts.forEach(([k, v], i) => {
      const w = W / counts.length;
      text(String(v), M + i * w, y + 7, { font: "B", size: 14, color: ORANGE, width: w, align: "center" });
      text(k, M + i * w, y + 26, { size: 9, color: GREY, width: w, align: "center" });
    });
    y += 62;

    const { earned, taken } = slipLines(l);
    const table = (title: string, rows: [string, number][], total: string) => {
      doc.rect(M, y, W, 22).fill(BLUE);
      text(title, M + 10, y + 5, { font: "B", color: "#FFFFFF" });
      text("Amount", M, y + 5, { font: "B", color: "#FFFFFF", width: W - 10, align: "right" });
      y += 22;
      for (const [k, v] of rows.length ? rows : ([["Nothing", 0]] as [string, number][])) {
        const h = Math.max(20, doc.font("R").fontSize(10.5).heightOfString(printable(k), { width: W - 130 }) + 8);
        text(k, M + 10, y + 4, { width: W - 130 });
        text(inr(v), M, y + 4, { width: W - 10, align: "right" });
        y += h;
        doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.5).strokeColor(RULE).stroke();
      }
      text(total, M + 10, y + 5, { font: "B" });
      text(inr(rows.reduce((n, [, v]) => n + v, 0)), M, y + 5, { font: "B", width: W - 10, align: "right" });
      y += 34;
    };
    table("Earned", earned, "Total earned");
    table("Taken off", taken, "Total taken off");

    doc.roundedRect(M, y, W, 46, 6).fill(ORANGE);
    text("Net pay", M + 14, y + 9, { font: "B", size: 13, color: "#FFFFFF" });
    text(rupeesInWords(l.net), M + 14, y + 27, { size: 9.5, color: "#FFFFFF", width: W - 160 });
    text(inr(l.net), M, y + 12, { font: "B", size: 19, color: "#FFFFFF", width: W - 14, align: "right" });
    y += 60;
    if (l.owed_before || l.owed_after) {
      text(`Loan: owed ${inr(l.owed_before)} before this salary, ${inr(l.owed_after)} after it.`, M, y);
      y += 16;
    }
    if (s.paid_at) text(`Paid on ${s.paid_at.toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" })}${s.reference ? `, reference ${s.reference}` : ""}.`, M, y);
    text("Made by the office system. No signature is needed.", M, 800, { size: 9, color: GREY, width: W, align: "center" });
  }
  doc.end();
  return done;
}
