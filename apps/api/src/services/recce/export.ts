/**
 * Bulk export of picked recces (owner, 2026-12-12): one merged PDF (each recce's own report,
 * one after another, so every recce starts on a new page; only recces still holding their photos,
 * i.e. submitted today) and one Excel file with a row per
 * measurement in the order template's layout. The old app only had the Excel.
 */
import * as xlsx from "xlsx";
import { PDFDocument } from "pdf-lib";
import { prisma } from "../../utils/prisma";
import { ddmmyyyy, sftOf } from "../../utils/recce";
import { ORDER_TEMPLATE_HEADER } from "../../utils/order-template";
import { ReportUnavailable, reportFile } from "./job";
import { getSetting } from "../../utils/app-settings";
import { buildDeck, combineDecks, type Deck } from "./deck";
import { makePptx } from "./pptx";
import { loadReportData } from "./report-data";

/**
 * The picked Recces' reports as one PPT, in the order given (owner, 2026-12-13). Built from the
 * Recces' own pages, so it matches their single PPTs. Recces with no photos left are skipped.
 */
export async function mergedPptx(ids: number[]): Promise<{ data: Buffer | null; included: number; skipped: string[] }> {
  const rows = new Map(
    (await prisma.recce.findMany({ where: { id: { in: ids } }, select: { id: true, recce_no: true, status: true, purged_at: true } })).map((r) => [r.id, r]),
  );
  const [contacts, social] = [await getSetting("recce_contacts"), await getSetting("recce_social")];
  const decks: Deck[] = [];
  const skipped: string[] = [];
  for (const id of ids) {
    const r = rows.get(id);
    if (!r || r.status !== "SUBMITTED" || r.purged_at) {
      skipped.push(r?.recce_no ?? String(id));
      continue;
    }
    try {
      decks.push(buildDeck(await loadReportData(id), contacts, social));
    } catch (err) {
      if (!/photo/i.test(String((err as Error)?.message))) throw err;
      skipped.push(r.recce_no ?? String(id));
    }
  }
  if (!decks.length) return { data: null, included: 0, skipped };
  return { data: await makePptx(combineDecks(decks), `Recce export (${decks.length})`), included: decks.length, skipped };
}

/**
 * The picked recces' PDFs merged in the order given, each made now if it was not made today.
 * Recces cleared after 60 days (no photos left) are skipped and named in `skipped`.
 */
export async function mergedPdf(ids: number[]): Promise<{ data: Buffer; included: number; skipped: string[] }> {
  const nos = new Map((await prisma.recce.findMany({ where: { id: { in: ids } }, select: { id: true, recce_no: true } })).map((r) => [r.id, r.recce_no]));
  const out = await PDFDocument.create();
  out.setTitle(`Recce export (${ids.length})`);
  out.setAuthor("Sai Balaji Digitals");
  const skipped: string[] = [];
  let included = 0;
  for (const id of ids) {
    let bytes: Buffer;
    try {
      bytes = (await reportFile(id, "PDF")).data;
    } catch (err) {
      if (!(err instanceof ReportUnavailable)) throw err;
      skipped.push(nos.get(id) ?? String(id));
      continue;
    }
    const src = await PDFDocument.load(bytes);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
    included++;
  }
  return { data: Buffer.from(await out.save()), included, skipped };
}

/** Columns after the order template's 13, with the Recce's own details (owner, 2026-12-13). */
// "Placement / Remark", not "Remark": the template's own Remark column (Reprint, Sample ...) is
// another thing, so copy only the first 13 columns into it.
const RECCE_EXTRA_HEADER = [
  "Placement / Remark",
  "Recce No",
  "Area",
  "Address",
  "Map link",
  "Store manager",
  "Manager phone",
  "Recce by",
  "Client CSM",
  "Notes",
];

/**
 * The picked Recces as one sheet in the order upload template's layout (owner, 2026-12-13): one
 * row per measurement, the template's 13 columns first (S.No ... Amount), so the rows can be
 * copied straight into the template; then the Recce's own details. Rate and Amount are left for
 * the office to fill in.
 */
export async function recceWorkbook(ids: number[]): Promise<Buffer> {
  const recces = await prisma.recce.findMany({
    where: { id: { in: ids } },
    include: {
      creator: { select: { name: true, phone: true } },
      client: { select: { csmUser: { select: { name: true } } } },
      order: { select: { order_no: true } },
      works: { orderBy: { seq: "asc" } },
    },
  });
  const order = new Map(ids.map((id, i) => [id, i]));
  recces.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  let serial = 0;
  const rows = recces.flatMap((r) =>
    r.works.map((w) => ({
      "S.No": ++serial,
      // DD/MM/YYYY, the way the template reads dates.
      Date: r.submitted_at ? ddmmyyyy(r.submitted_at).replace(/-/g, "/") : "",
      "Client Name": r.client_name,
      Location: r.area_name,
      "Store Name": r.store_name,
      "Order No": r.order?.order_no ?? "",
      Media: w.media_name,
      "Size (W) Inches": Number(w.width_in),
      "Size (H) Inches": Number(w.height_in),
      Qty: w.qty,
      "Total SFT": sftOf(Number(w.width_in), Number(w.height_in), w.qty),
      Rate: "",
      Amount: "",
      "Placement / Remark": w.placement,
      "Recce No": r.recce_no ?? "",
      Area: r.area_name,
      Address: r.address ?? "",
      "Map link": r.lat != null && r.lng != null ? `https://www.google.com/maps?q=${r.lat},${r.lng}` : "",
      "Store manager": r.manager_name ?? "",
      "Manager phone": r.manager_phone ?? "",
      "Recce by": r.creator.name,
      "Client CSM": r.client?.csmUser?.name ?? "",
      Notes: r.notes ?? "",
    })),
  );

  const header = [...ORDER_TEMPLATE_HEADER, ...RECCE_EXTRA_HEADER];
  const wb = xlsx.utils.book_new();
  const ws = xlsx.utils.json_to_sheet(rows, { header });
  ws["!cols"] = [6, 11, 28, 16, 24, 12, 32, 14, 14, 6, 10, 8, 10, 36, 12, 16, 40, 30, 18, 14, 18, 18, 30].map((wch) => ({ wch }));
  xlsx.utils.book_append_sheet(wb, ws, "Recces");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
