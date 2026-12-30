/**
 * Bulk export of picked recces (owner, 2026-12-12): one merged PDF or PPT (each Recce's pages one
 * after another, a single "Thank you" page at the end; only Recces still holding their photos)
 * and one Excel file with a row per
 * measurement in the order template's layout. The old app only had the Excel.
 */
import { clientCsms, csmIn } from "../../utils/client-owner";
import { writeBook } from "../../utils/title-book";
import * as xlsx from "xlsx";
import { prisma } from "../../utils/prisma";
import { ddmmyyyy, measurementNo, sftOf } from "../../utils/recce";
import { ORDER_TEMPLATE_HEADER } from "../../utils/order-template";
import { getSetting } from "../../utils/app-settings";
import { buildDeck, combineDecks, type Deck } from "./deck";
import { makePptx } from "./pptx";
import { makePdf } from "./pdf";
import { loadReportData } from "./report-data";

/**
 * The picked Recces' pages in the order given, as one deck (owner, 2026-12-13/14): every Recce's
 * details and measurement pages, then one "Thank you" page at the end (combineDecks). Built from
 * the Recces' own pages, so it matches their single PDFs and PPTs. Recces with no photos left are
 * skipped and named in `skipped`.
 */
async function mergedDeck(ids: number[]): Promise<{ deck: Deck | null; included: number; skipped: string[] }> {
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
  return { deck: decks.length ? combineDecks(decks) : null, included: decks.length, skipped };
}

/** The picked Recces as one PPT. */
export async function mergedPptx(ids: number[]): Promise<{ data: Buffer | null; included: number; skipped: string[] }> {
  const m = await mergedDeck(ids);
  return { data: m.deck ? await makePptx(m.deck, `Recce export (${m.included})`) : null, included: m.included, skipped: m.skipped };
}

/** The picked Recces as one PDF. */
export async function mergedPdf(ids: number[]): Promise<{ data: Buffer | null; included: number; skipped: string[] }> {
  const m = await mergedDeck(ids);
  return { data: m.deck ? await makePdf(m.deck, `Recce export (${m.included})`) : null, included: m.included, skipped: m.skipped };
}

/** Columns after the order template's 13, with the Recce's own details (owner, 2026-12-13). */
// "Placement / Remark", not "Remark": the template's own Remark column (Reprint, Sample ...) is
// another thing, so copy only the first 13 columns into it.
const RECCE_EXTRA_HEADER = [
  "Placement / Remark",
  "Measurement No",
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
      client: { select: clientCsms },
      order: { select: { order_no: true } },
      works: { orderBy: { seq: "asc" } },
    },
  });
  const order = new Map(ids.map((id, i) => [id, i]));
  recces.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  let serial = 0;
  const rows = recces.flatMap((r) =>
    r.works.map((w, i) => ({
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
      "Measurement No": measurementNo(r.recce_no, i),
      "Recce No": r.recce_no ?? "",
      Area: r.area_name,
      Address: r.address ?? "",
      "Map link": r.lat != null && r.lng != null ? `https://www.google.com/maps?q=${r.lat},${r.lng}` : "",
      "Store manager": r.manager_name ?? "",
      "Manager phone": r.manager_phone ?? "",
      "Recce by": r.creator.name,
      "Client CSM": csmIn(r.client, r.branch_id)?.csmUser?.name ?? "",
      Notes: r.notes ?? "",
    })),
  );

  const header = [...ORDER_TEMPLATE_HEADER, ...RECCE_EXTRA_HEADER];
  const wb = xlsx.utils.book_new();
  const ws = xlsx.utils.json_to_sheet(rows, { header });
  ws["!cols"] = [6, 11, 28, 16, 24, 12, 32, 14, 14, 6, 10, 8, 10, 36, 12, 16, 40, 30, 18, 14, 18, 18, 30].map((wch) => ({ wch }));
  xlsx.utils.book_append_sheet(wb, ws, "Recces");
  return writeBook(wb);
}
