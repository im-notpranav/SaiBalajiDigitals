import { isTheirs } from "../utils/csm-cover";
import { randomUUID } from "node:crypto";
import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { delegated } from "../utils/client-owner";
import { objectStore } from "../utils/object-store";
import { contentDisposition } from "../utils/payment-files";
import { checkPaper, opensInBrowser, paperName, PAPERS_PER_BOX } from "../utils/bill-files";
import { fail, HttpError, idOf, OPEN, PAPER_SELECT, read, requestFor, setActor } from "./accounts.controller";

/**
 * Papers on a bill request (owner, 2026-12-29): PO, work details, annexure and others, sent by the
 * CSM for the accountant. They may be added and removed until the bill is made. The order's CSM,
 * Accounts, the Admin and the Operations Head see them; every read goes through `requestFor`.
 */

const KIND_NAME = { PO: "PO", WORK_DETAILS: "Work Details", ANNEXURE: "Annexure", OTHER: "Others" } as const;
const uploadQuery = z.object({ kind: z.enum(["PO", "WORK_DETAILS", "ANNEXURE", "OTHER"], { errorMap: () => ({ message: "Pick PO, Work Details, Annexure or Others." }) }) });
const SETTLED = "The bill is made or the request is closed, so its papers stay as they are.";
const isOpen = (status: string) => (OPEN as string[]).includes(status);

/** POST /api/billing/requests/:id/papers?kind=&name=: one file, as the request body. */
export const addPaper = async (req: Request, res: Response) => {
  let stored: string | null = null;
  try {
    const user = req.user!;
    const r = await requestFor(idOf(req.params.id), user);
    const { kind } = read(uploadQuery, req.query);
    if (!isOpen(r.status)) throw new HttpError(409, SETTLED);
    const data = Buffer.isBuffer(req.body) ? req.body : null;
    if (!data?.length) throw new HttpError(400, "Choose a file to attach.");
    const checked = await checkPaper(data);
    if ("refused" in checked) throw new HttpError(415, checked.refused);
    const { mime } = checked;
    if (objectStore) {
      const key = `bill-papers/${r.id}/${randomUUID()}`;
      await objectStore.put(key, data, mime);
      stored = key;
    }
    const paper = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      // Held until this is saved, so the bill cannot be made, nor the box overfilled, in between.
      const [now] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM "BillRequest" WHERE id = ${r.id} FOR UPDATE`;
      if (!now || !isOpen(now.status)) throw new HttpError(409, SETTLED);
      if ((await tx.billRequestAttachment.count({ where: { bill_request_id: r.id, kind } })) >= PAPERS_PER_BOX)
        throw new HttpError(400, `${KIND_NAME[kind]} already has ${PAPERS_PER_BOX} files. Remove one first.`);
      return tx.billRequestAttachment.create({
        data: {
          bill_request_id: r.id, kind, file_name: paperName(req.query.name, mime), mime, size_bytes: data.length, uploaded_by: user.id,
          ...(stored ? { storage: "r2", storage_key: stored } : { storage: "db", data }),
        },
        select: PAPER_SELECT,
      });
    });
    return res.status(201).json(paper);
  } catch (err) {
    if (stored && objectStore) await objectStore.remove(stored).catch(() => {});
    return fail(res, err, "addPaper");
  }
};

/** DELETE /api/billing/requests/:id/papers/:paperId */
export const removePaper = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const r = await requestFor(idOf(req.params.id), user);
    const paperId = idOf(req.params.paperId);
    const key = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const [now] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM "BillRequest" WHERE id = ${r.id} FOR UPDATE`;
      if (!now || !isOpen(now.status)) throw new HttpError(409, SETTLED);
      const where = { id: paperId, bill_request_id: r.id };
      const paper = await tx.billRequestAttachment.findFirst({ where, select: { storage_key: true } });
      if (!paper) throw new HttpError(404, "File not found");
      await tx.billRequestAttachment.deleteMany({ where });
      return paper.storage_key;
    });
    if (key && objectStore) await objectStore.remove(key).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "removePaper");
  }
};

/** GET /api/billing/requests/:id/papers/:paperId?download=1: only photos and PDF ever open in the browser. */
export const getPaper = async (req: Request, res: Response) => {
  try {
    const r = await requestFor(idOf(req.params.id), req.user!);
    const paper = await prisma.billRequestAttachment.findFirst({ where: { id: idOf(req.params.paperId), bill_request_id: r.id } });
    if (!paper) throw new HttpError(404, "File not found");
    const data = paper.data ? Buffer.from(paper.data) : paper.storage_key ? await objectStore?.get(paper.storage_key) : null;
    if (!data) throw new HttpError(404, "File not found");
    res.setHeader("Content-Type", paper.mime);
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Content-Disposition", contentDisposition(paper.file_name, req.query.download === "1" || !opensInBrowser(paper.mime)));
    res.setHeader("Cache-Control", "private, max-age=300");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).end(data);
  } catch (err) {
    return fail(res, err, "getPaper");
  }
};

/** GET /api/billing/orders/:id/papers: every request of the order that carries papers or may still take some. */
export const listOrderPapers = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const order = await prisma.order.findUnique({ where: { id }, select: { created_by: true, client_id: true } });
    if (!order) throw new HttpError(404, "Order not found");
    const all = user.role !== "CSM" || isTheirs(order.created_by, user.id) || (await delegated(prisma, order.client_id, user.id, "backup_finance"));
    const rows = await prisma.billRequest.findMany({
      where: { order_id: id, ...(all ? {} : { csm_id: user.id }) },
      select: { id: true, status: true, created_at: true, invoice: { select: { invoice_no: true } }, attachments: { select: PAPER_SELECT, orderBy: { id: "asc" } } },
      orderBy: { id: "desc" },
    });
    const mayEdit = (user.role === "CSM" || user.role === "ADMIN") && !user.view_only;
    return res.json({
      requests: rows
        .map((r) => ({ id: r.id, created_at: r.created_at, invoice_no: r.invoice?.invoice_no ?? null, open: isOpen(r.status), can_edit: mayEdit && isOpen(r.status), papers: r.attachments }))
        .filter((r) => r.papers.length || r.can_edit),
    });
  } catch (err) {
    return fail(res, err, "listOrderPapers");
  }
};
