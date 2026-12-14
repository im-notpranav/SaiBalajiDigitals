/**
 * The month's recces, emailed to the hidden copy address (owner, 2026-12-12, round 3: "every
 * month, send the whole month's recces in Excel and PDF, not to the admin, but to the secret
 * mail"). On the 1st, for the month before: the Excel of every recce submitted that month and a
 * summary PDF (totals per client, every recce, every work; no photos, so it fits in one email).
 * Each recce's full PDF already goes to the same address when it is submitted.
 *
 * Checked at start-up and every midnight; the month last sent is remembered, so a restart does
 * not send it twice and a server that was down on the 1st catches up.
 */
import { prisma } from "../../utils/prisma";
import { getSetting, setSetting } from "../../utils/app-settings";
import { clientLabel, ddmmyyyy, sftOf } from "../../utils/recce";
import { sendRecceMonthlyEmail } from "../email.service";
import { buildMonthDeck, type MonthRecce } from "./deck";
import { recceWorkbook } from "./export";
import { makePdf } from "./pdf";

const IST_MS = 330 * 60_000;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The calendar month before `now` in India: its key ("2026-11"), name and UTC bounds. */
export function previousIstMonth(now = new Date()) {
  const ist = new Date(now.getTime() + IST_MS);
  const y = ist.getUTCMonth() === 0 ? ist.getUTCFullYear() - 1 : ist.getUTCFullYear();
  const m = ist.getUTCMonth() === 0 ? 11 : ist.getUTCMonth() - 1;
  return {
    key: `${y}-${String(m + 1).padStart(2, "0")}`,
    name: `${MONTHS[m]} ${y}`,
    from: new Date(Date.UTC(y, m, 1) - IST_MS),
    to: new Date(Date.UTC(y, m + 1, 1) - IST_MS),
    tag: `${MONTHS[m].slice(0, 3)}-${y}`,
  };
}

/** Builds the month's Excel and summary PDF. Null when nothing was submitted that month. */
export async function monthReport(month: ReturnType<typeof previousIstMonth>) {
  const recces = await prisma.recce.findMany({
    where: { status: "SUBMITTED", submitted_at: { gte: month.from, lt: month.to } },
    orderBy: { submitted_at: "asc" },
    include: { creator: { select: { name: true } }, client: { select: { short_name: true } }, works: { orderBy: { seq: "asc" } } },
  });
  if (!recces.length) return null;
  const rows: MonthRecce[] = recces.map((r) => ({
    recce_no: r.recce_no ?? "",
    date: ddmmyyyy(r.submitted_at ?? r.created_at),
    client: clientLabel(r.client_name, r.client?.short_name),
    store: r.store_name,
    area: r.area_name,
    recce_by: r.creator.name,
    works: r.works.map((w) => {
      const wv = Number(w.width_in);
      const hv = Number(w.height_in);
      return { media: w.media_name, placement: w.placement, w: wv, h: hv, qty: w.qty, sft: sftOf(wv, hv, w.qty) };
    }),
  }));
  const [xlsx, pdf] = await Promise.all([
    recceWorkbook(recces.map((r) => r.id)),
    makePdf(buildMonthDeck(month.name, rows), `Recces ${month.name}`),
  ]);
  const works = rows.reduce((a, r) => a + r.works.length, 0);
  const sft = Math.round(rows.reduce((a, r) => a + r.works.reduce((b, w) => b + w.sft, 0), 0) * 100) / 100;
  return {
    recces: rows.length,
    works,
    sft,
    xlsx: { name: `Recces_${month.tag}.xlsx`, data: xlsx },
    pdf: { name: `Recces_${month.tag}_summary.pdf`, data: pdf },
  };
}

/** Sends last month's recces once, when the hidden address is set. Returns what it did. */
export async function sendMonthlyRecces(now = new Date()): Promise<"sent" | "empty" | "done" | "off"> {
  const to = await getSetting("recce_copy_email");
  if (!to) return "off";
  const month = previousIstMonth(now);
  if ((await getSetting("recce_monthly_sent")) >= month.key) return "done";
  const report = await monthReport(month);
  if (report) await sendRecceMonthlyEmail(to, { month: month.name, recces: report.recces, works: report.works, total_sft: report.sft }, [report.xlsx, report.pdf]);
  // Remembered by the system (no user), so the Admin's settings history is not touched.
  await setSetting("recce_monthly_sent", month.key, null);
  return report ? "sent" : "empty";
}
