import { randomUUID } from "node:crypto";
import { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import type { AuthUser } from "../middlewares/auth.middleware";
import { objectStore } from "../utils/object-store";
import { contentDisposition } from "../utils/payment-files";
import { checkPaper, opensInBrowser, paperName, PAPERS_PER_BOX } from "../utils/bill-files";
import { fail, HttpError, idOf, setActor } from "./accounts.controller";
import { answersFor, dropsFile, FILE_SELECT, takesFiles } from "./credit-notes.controller";

/**
 * Files on a credit note (owner, 2027-01-02), kept as the papers of a bill request are. Accounts and
 * the Admin see them, and so does the order's CSM or whoever asked.
 */

async function noteFor(id: number, user: AuthUser) {
  const n = await prisma.creditNote.findUnique({ where: { id }, select: { id: true, status: true, asked_by: true, invoice: { select: { order: { select: { created_by: true, client_id: true } } } } } });
  if (!n || (user.role === "CSM" && n.asked_by !== user.id && !(await answersFor(n.invoice.order, user.id)))) throw new HttpError(404, "Credit note not found.");
  return n;
}
/** Held until the change is saved, so the note cannot be settled, nor overfilled, in between. */
const lockNote = async (tx: Pick<typeof prisma, "$queryRaw">, id: number) =>
  (await tx.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM "CreditNote" WHERE id = ${id} FOR UPDATE`)[0]?.status ?? "";

/** POST /api/billing/credit-notes/:id/files?name=: one file, as the request body. */
export const addNoteFile = async (req: Request, res: Response) => {
  let stored: string | null = null;
  try {
    const user = req.user!;
    const n = await noteFor(idOf(req.params.id), user);
    const closed = new HttpError(409, "This credit note was rejected or cancelled, so it takes no more files.");
    if (!takesFiles(n.status)) throw closed;
    const data = Buffer.isBuffer(req.body) ? req.body : null;
    if (!data?.length) throw new HttpError(400, "Choose a file to attach.");
    const checked = await checkPaper(data);
    if ("refused" in checked) throw new HttpError(415, checked.refused);
    const { mime } = checked;
    if (objectStore) {
      const key = `credit-notes/${n.id}/${randomUUID()}`;
      await objectStore.put(key, data, mime);
      stored = key;
    }
    const file = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      if (!takesFiles(await lockNote(tx, n.id))) throw closed;
      if ((await tx.creditNoteFile.count({ where: { credit_note_id: n.id } })) >= PAPERS_PER_BOX) throw new HttpError(400, `This credit note already has ${PAPERS_PER_BOX} files. Remove one first.`);
      return tx.creditNoteFile.create({
        data: {
          credit_note_id: n.id, file_name: paperName(req.query.name, mime), mime, size_bytes: data.length, uploaded_by: user.id,
          ...(stored ? { storage: "r2", storage_key: stored } : { storage: "db", data }),
        },
        select: FILE_SELECT,
      });
    });
    return res.status(201).json(file);
  } catch (err) {
    if (stored && objectStore) await objectStore.remove(stored).catch(() => {});
    return fail(res, err, "addNoteFile");
  }
};

/** DELETE /api/billing/credit-notes/:id/files/:fileId: whoever attached it or an Admin, until the note is issued. */
export const removeNoteFile = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const n = await noteFor(idOf(req.params.id), user);
    const key = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const status = await lockNote(tx, n.id);
      const file = await tx.creditNoteFile.findFirst({ where: { id: idOf(req.params.fileId), credit_note_id: n.id }, select: { id: true, uploaded_by: true, storage_key: true } });
      if (!file) throw new HttpError(404, "File not found");
      if (!dropsFile(status, file, { ...user, role: "ADMIN" })) throw new HttpError(409, "The credit note is settled, so its files stay as they are.");
      if (!dropsFile(status, file, user)) throw new HttpError(403, "Only whoever attached this file, or an Admin, can remove it.");
      await tx.creditNoteFile.delete({ where: { id: file.id } });
      return file.storage_key;
    });
    if (key && objectStore) await objectStore.remove(key).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "removeNoteFile");
  }
};

/** Sends one file. The caller has checked that this person may see the note. */
export async function sendNoteFile(req: Request, res: Response, noteId: number) {
  const id = Number(req.params.fileId);
  const file = Number.isSafeInteger(id) ? await prisma.creditNoteFile.findFirst({ where: { id, credit_note_id: noteId } }) : null;
  const data = file?.data ? Buffer.from(file.data) : file?.storage_key ? await objectStore?.get(file.storage_key) : null;
  if (!file || !data) return res.status(404).json({ message: "File not found" });
  res.setHeader("Content-Type", file.mime);
  res.setHeader("Content-Length", String(data.length));
  // Only photos and PDF ever open in the browser.
  res.setHeader("Content-Disposition", contentDisposition(file.file_name, req.query.download === "1" || !opensInBrowser(file.mime)));
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.status(200).end(data);
}

/** GET /api/billing/credit-notes/:id/files/:fileId?download=1 */
export const getNoteFile = async (req: Request, res: Response) => {
  try {
    return await sendNoteFile(req, res, (await noteFor(idOf(req.params.id), req.user!)).id);
  } catch (err) {
    return fail(res, err, "getNoteFile");
  }
};
