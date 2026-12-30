/**
 * The client's statement of unpaid bills (owner, 2026-12-30): on their Payments page as a PDF or an
 * Excel file, and sent to them every Monday and on the 1st of the month from 10:00 (India time) as
 * an app alert and by email with the PDF attached. Every unpaid bill is on it, the overdue ones
 * marked and totalled apart. Nothing is sent when nothing is due, and only clients with a login are
 * written to. On a 1st that is a Monday the monthly reminder goes alone.
 */
import PDFDocument from "pdfkit";
import { Prisma } from "@prisma/client";
import { billsOf } from "../controllers/client-billing.controller";
import { getSetting } from "../utils/app-settings";
import { EPSILON } from "../utils/order-billing";
import { prisma } from "../utils/prisma";
import { inr as rupees } from "../utils/quotation";
import { istDay, round2, todayIst } from "../utils/report-range";
import { sendClientStatementEmail } from "./email.service";
import { BODY_TOP, CWID, FOOT_TOP, FOOT_UP, INK, M, MUTED, PH, SHADE, ZEBRA, drawRow, footer, frame, rowHeight, type Col } from "./quotation/pdf";
import { asset } from "./recce/report-data";
import { day, inr, table } from "./registers";
import { workbook } from "./styled-xlsx";

export interface Statement {
  client: string;
  /** India day it was made, YYYY-MM-DD. */
  on: string;
  /** Every bill with something to pay, the oldest due first. */
  bills: Awaited<ReturnType<typeof billsOf>>;
  due: number;
  overdue: number;
  overdue_bills: number;
}

export async function statementOf(client: { id: number; name: string }, now = new Date()): Promise<Statement> {
  const bills = (await billsOf(client.id, now)).filter((b) => b.due >= EPSILON).sort((a, b) => a.due_on.localeCompare(b.due_on) || a.id - b.id);
  const late = bills.filter((b) => b.overdue_days > 0);
  const sum = (xs: typeof bills) => round2(xs.reduce((s, b) => s + b.due, 0));
  return { client: client.name, on: todayIst(now), bills, due: sum(bills), overdue: sum(late), overdue_bills: late.length };
}

const dmy = (d: string) => d.split("-").reverse().join("-");
const status = (b: Statement["bills"][number]) => (b.overdue_days > 0 ? `Overdue ${b.overdue_days} ${b.overdue_days === 1 ? "day" : "days"}` : "Not due yet");
export const statementName = (s: Statement, ext: "pdf" | "xlsx") => `Statement-${s.on}.${ext}`;

/* ------------------------------------------------------------------ the files */

export const statementExcel = (s: Statement): Promise<Buffer> =>
  workbook([{
    ...table(
      "Statement",
      "Statement of unpaid bills",
      `${s.client} | As on ${dmy(s.on)} | To pay ₹${rupees(s.due)} | Overdue ₹${rupees(s.overdue)}`,
      [["Bill No", 18, true], ["Bill Date", 13], ["Order No", 15, true], ["PO No", 18, true], ["Bill Amount", 16], ["Paid", 16], ["Balance", 16], ["Due On", 13], ["Status", 18]],
      s.bills.map((b) => [
        b.invoice_no, day(istDay(b.billing_date)), b.order_no, b.po_number ?? "", inr(b.amount), inr(b.paid), inr(b.due), day(b.due_on),
        { text: status(b), fill: b.overdue_days > 0 ? ("red" as const) : ("green" as const) },
      ]),
      [4, 5, 6],
    ),
    empty: "Nothing is due. Every bill is paid.",
  }]);

const COLS: Col[] = [
  { w: 24, align: "center", oneLine: true },
  { w: 80, align: "left" },
  { w: 56, align: "center", oneLine: true },
  { w: 100, align: "left" },
  { w: 68, align: "right", oneLine: true },
  { w: 62, align: "right", oneLine: true },
  { w: 68, align: "right", oneLine: true },
  { w: 77.28, align: "center" },
];
const HEADS = ["#", "Bill No.", "Bill Date", "Order / PO", "Bill Amount", "Paid", "Balance", "Due On"];

/** On the company's letterhead, like the quotation. */
export async function statementPdf(s: Statement): Promise<Buffer> {
  const t = await getSetting("quotation_text");
  const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false, bufferPages: true, info: { Title: `Statement ${dmy(s.on)}`, Author: t.from_company } });
  doc.registerFont("R", asset("carlito-400.woff"));
  doc.registerFont("B", asset("carlito-700.woff"));
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((ok, bad) => {
    doc.on("end", () => ok(Buffer.concat(chunks)));
    doc.on("error", bad);
  });
  let y = 0;
  const newPage = () => {
    doc.addPage();
    frame(doc, t);
    y = BODY_TOP + 6;
  };
  // The office footer and the page number keep the same room on every page.
  const bottom = FOOT_TOP - FOOT_UP - 8;
  const heads = () => {
    drawRow(doc, y, HEADS, COLS, 20, { size: 9.4, font: "B", fill: SHADE });
    y += 20;
  };

  newPage();
  doc.font("B").fontSize(15).fillColor(INK).text("Statement of Unpaid Bills", M, y, { width: CWID, align: "center" });
  y = doc.y + 6;
  doc.font("B").fontSize(11).text(s.client, M, y, { width: CWID - 130 });
  const under = doc.y;
  doc.font("R").fontSize(10).text(`As on ${dmy(s.on)}`, M + CWID - 130, y, { width: 130, align: "right" });
  y = Math.max(under, doc.y) + 2;
  doc.font("R").fontSize(9).fillColor(MUTED).text("All amounts are in rupees and include tax.", M, y, { width: CWID });
  y = doc.y + 8;

  if (!s.bills.length) {
    doc.font("B").fontSize(11).fillColor(INK).text("Nothing is due. Every bill is paid.", M, y + 20, { width: CWID, align: "center" });
  } else {
    heads();
    s.bills.forEach((b, i) => {
      const late = b.overdue_days > 0;
      const cells = [String(i + 1), b.invoice_no, dmy(istDay(b.billing_date)), b.po_number ? `${b.order_no}\nPO ${b.po_number}` : b.order_no, rupees(b.amount), rupees(b.paid), rupees(b.due), `${dmy(b.due_on)}${late ? `\n${status(b)}` : ""}`];
      const h = rowHeight(doc, cells, COLS, 9.2);
      if (y + h > bottom) {
        newPage();
        heads();
      }
      drawRow(doc, y, cells, COLS, h, { size: 9.2, fill: late ? "#FDE7D3" : i % 2 ? ZEBRA : undefined });
      y += h;
    });
    const totals: [string, number][] = [["Total To Pay", s.due], ...(s.overdue_bills ? [[`Overdue (${s.overdue_bills} ${s.overdue_bills === 1 ? "bill" : "bills"})`, s.overdue] as [string, number]] : [])];
    if (y + totals.length * 21 + 40 > bottom) newPage();
    const wide: Col[] = [{ w: CWID - 145.28, align: "right", oneLine: true }, { w: 145.28, align: "right", oneLine: true }];
    totals.forEach(([label, n], i) => {
      drawRow(doc, y, [label, rupees(n)], wide, 21, { size: 10.6, font: "B", fill: i ? "#FDE7D3" : SHADE });
      y += 21;
    });
    if (t.bank.trim()) {
      doc.font("B").fontSize(9.4).fillColor(INK).text("Bank Details: ", M, y + 10, { width: CWID, continued: true }).font("R").text(t.bank.trim());
    }
  }

  const pages = doc.bufferedPageRange().count;
  footer(doc, t, pages > 1 ? FOOT_UP : 0);
  if (pages > 1)
    for (let i = 0; i < pages; i++) {
      doc.switchToPage(i);
      doc.font("R").fontSize(8.4).fillColor(MUTED).text(`Statement ${dmy(s.on)}  ·  Page ${i + 1} of ${pages}`, M, PH - 14, { width: CWID, align: "center", lineBreak: false, baseline: "alphabetic" });
    }
  doc.end();
  return done;
}

/* ------------------------------------------------------------------ sending it */

const IST_MS = 330 * 60_000;
const FROM_HOUR = 10;
const TO_HOUR = 20;
const EMAIL_TRIES = 3;

export type StatementKind = "WEEKLY" | "MONTHLY";

/** What goes out at this moment: the monthly reminder on the 1st, else the weekly statement on a Monday, 10:00 to 20:00 India time. */
export function statementDue(now: Date): StatementKind | null {
  const ist = new Date(now.getTime() + IST_MS);
  if (ist.getUTCHours() < FROM_HOUR || ist.getUTCHours() >= TO_HOUR) return null;
  return ist.getUTCDate() === 1 ? "MONTHLY" : ist.getUTCDay() === 1 ? "WEEKLY" : null;
}

const ADDRESS = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const addresses = (s: string | null) => (s ?? "").split(/[,;\s]+/).filter((a) => ADDRESS.test(a));

const TITLE: Record<StatementKind, string> = { WEEKLY: "Your weekly outstanding statement", MONTHLY: "Payment reminder for this month" };

/** Sends what is due; returns how many clients were written to. Safe to run often: each client has one row per period. */
export async function sendClientStatements(now = new Date(), email: typeof sendClientStatementEmail = sendClientStatementEmail): Promise<number> {
  const kind = statementDue(now);
  if (!kind) return 0;
  const period = todayIst(now);
  const login: Prisma.UserWhereInput = { role: "CLIENT", is_active: true, deleted_at: null };
  const clients = await prisma.client.findMany({
    where: { is_cash: false, logins: { some: login }, statements: { none: { kind, period } } },
    select: { id: true, name: true, email: true, cc_emails: true, logins: { where: login, select: { id: true } } },
    orderBy: { id: "asc" },
  });
  let sent = 0;
  for (const c of clients) {
    try {
      const s = await statementOf(c, now);
      if (!s.bills.length) continue;
      const n = s.bills.length;
      const to = [...new Set([...addresses(c.email), ...addresses(c.cc_emails)])];
      // The row and the alerts are saved together, so a second server or run finds the period done.
      await prisma.$transaction([
        prisma.clientStatement.create({ data: { client_id: c.id, kind, period, bills: n, due: s.due, overdue: s.overdue, email_to: to.length ? to.join(", ") : null } }),
        prisma.notification.createMany({
          data: c.logins.map((u) => ({
            user_id: u.id,
            title: TITLE[kind],
            body: `₹${rupees(s.due)} to pay on ${n} ${n === 1 ? "bill" : "bills"}.${s.overdue_bills ? ` ₹${rupees(s.overdue)} of it is overdue.` : ""} Download the statement under Payments.`,
            kind: s.overdue_bills ? "warning" : "info",
            link: "my-bills",
          })),
        }),
      ]);
      sent++;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") continue;
      console.error(`Statement for client ${c.id} failed:`, (err as Error)?.message ?? err);
    }
  }
  await emailStatements(kind, period, now, email);
  return sent;
}

/** Emails the period's statements still to go, up to three tries each, a tick apart. */
async function emailStatements(kind: StatementKind, period: string, now: Date, email: typeof sendClientStatementEmail) {
  const rows = await prisma.clientStatement.findMany({
    where: { kind, period, emailed_at: null, email_to: { not: null }, email_tries: { lt: EMAIL_TRIES } },
    include: { client: { select: { id: true, name: true } } },
    orderBy: { id: "asc" },
  });
  for (const r of rows) {
    // Taken first, so two servers never send the same email.
    const mine = await prisma.clientStatement.updateMany({ where: { id: r.id, emailed_at: null, email_tries: r.email_tries }, data: { email_tries: { increment: 1 } } });
    if (!mine.count) continue;
    try {
      const s = await statementOf(r.client, now);
      // Paid since the alert went out.
      if (!s.bills.length) continue;
      const [to, ...cc] = r.email_to!.split(", ");
      await email({ to: to!, cc }, { monthly: kind === "MONTHLY", client: s.client, on: dmy(s.on), bills: s.bills.length, due: rupees(s.due), overdue: s.overdue_bills ? rupees(s.overdue) : null }, { name: statementName(s, "pdf"), data: await statementPdf(s) });
      await prisma.clientStatement.update({ where: { id: r.id }, data: { emailed_at: new Date(), email_error: null } });
    } catch (err) {
      const message = String((err as Error)?.message ?? err).slice(0, 300);
      console.error(`Statement email for client ${r.client_id} failed:`, message);
      await prisma.clientStatement.update({ where: { id: r.id }, data: { email_error: message } }).catch(() => undefined);
    }
  }
}

let timer: NodeJS.Timeout | null = null;
let busy = false;

/** Checks every 15 minutes, like the other reminders. */
export function startClientStatements() {
  if (timer) return;
  const tick = async () => {
    // Many emails can take longer than the gap between two checks.
    if (busy) return;
    busy = true;
    try {
      await sendClientStatements();
    } catch (err) {
      console.error("Client statements failed:", (err as Error)?.message ?? err);
    } finally {
      busy = false;
    }
  };
  timer = setInterval(() => void tick(), 15 * 60_000);
  timer.unref();
  setTimeout(() => void tick(), 90_000).unref();
}
