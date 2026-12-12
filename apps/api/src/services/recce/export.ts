/**
 * Bulk export of picked recces (owner, 2026-12-12): one merged PDF (each recce's own report,
 * one after another, so every recce starts on a new page; only recces still holding their photos,
 * i.e. submitted today) and one Excel file with a row per
 * work. The old app only had the Excel.
 */
import * as xlsx from "xlsx";
import { PDFDocument } from "pdf-lib";
import { prisma } from "../../utils/prisma";
import { ddmmyyyy, sftOf } from "../../utils/recce";
import { ReportUnavailable, reportFile } from "./job";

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

/** One sheet listing every recce, one sheet listing every work. */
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

  const summary = recces.map((r) => {
    const sft = r.works.reduce((a, w) => a + sftOf(Number(w.width_in), Number(w.height_in), w.qty), 0);
    return {
      "Recce No": r.recce_no ?? "",
      Date: r.submitted_at ? ddmmyyyy(r.submitted_at) : "",
      Status: r.status,
      Client: r.client_name,
      Store: r.store_name,
      Area: r.area_name,
      Address: r.address ?? "",
      Latitude: r.lat ?? "",
      Longitude: r.lng ?? "",
      "Map link": r.lat != null && r.lng != null ? `https://www.google.com/maps?q=${r.lat},${r.lng}` : "",
      "Store manager": r.manager_name ?? "",
      "Manager phone": r.manager_phone ?? "",
      "Recce by": r.creator.name,
      "Recce by phone": r.creator.phone ?? "",
      "Client CSM": r.client?.csmUser?.name ?? "",
      Works: r.works.length,
      Pieces: r.works.reduce((a, w) => a + w.qty, 0),
      "Total SFT": Math.round(sft * 100) / 100,
      "Order No": r.order?.order_no ?? "",
      Notes: r.notes ?? "",
    };
  });
  const works = recces.flatMap((r) =>
    r.works.map((w, i) => ({
      "Recce No": r.recce_no ?? "",
      Date: r.submitted_at ? ddmmyyyy(r.submitted_at) : "",
      Client: r.client_name,
      Store: r.store_name,
      Area: r.area_name,
      "Work #": i + 1,
      Media: w.media_name,
      "Placement / remark": w.placement,
      "Width (in)": Number(w.width_in),
      "Height (in)": Number(w.height_in),
      Qty: w.qty,
      SFT: sftOf(Number(w.width_in), Number(w.height_in), w.qty),
      "Recce by": r.creator.name,
    })),
  );

  const wb = xlsx.utils.book_new();
  const s1 = xlsx.utils.json_to_sheet(summary);
  s1["!cols"] = [12, 11, 9, 28, 24, 16, 40, 11, 11, 30, 18, 14, 18, 14, 18, 7, 7, 10, 12, 30].map((wch) => ({ wch }));
  xlsx.utils.book_append_sheet(wb, s1, "Recces");
  const s2 = xlsx.utils.json_to_sheet(works);
  s2["!cols"] = [12, 11, 28, 24, 16, 7, 36, 36, 10, 10, 6, 9, 18].map((wch) => ({ wch }));
  xlsx.utils.book_append_sheet(wb, s2, "Works");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
