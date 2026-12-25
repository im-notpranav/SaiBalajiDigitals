import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { sanitizeZodErrors } from "../utils/sanitize-errors";

/**
 * Uploaded sheets with rows still to correct (owner, 2026-12-25). The good rows are taken, the
 * wrong ones show in a red "Fix this" block, and the sheet is kept here so its uploader can
 * close the page and finish later. Only the uploader sees it.
 */

const cell = z.union([z.string().max(5000), z.number(), z.boolean(), z.null()]);
const sheet = z.object({ name: z.string().max(100), rows: z.array(z.array(cell).max(40)).max(10_000) });
const body = z.object({
  kind: z.enum(["ORDERS", "RATES", "ORDER_FORM", "QUOTATION", "RECCE", "STAFF", "CLIENT_LOGINS", "MASTERS"]),
  file_name: z.string().max(200).nullish(),
  path: z.string().max(200).regex(/^\/(admin|employee)\/[\w\-/]*$/, "Unknown page."),
  wrong_count: z.number().int().min(0).max(10_000),
  data: z.object({ sheets: z.array(sheet).max(20), context: z.record(z.unknown()).optional() }),
});
type Data = z.infer<typeof body>["data"];

/** Passwords typed in a sheet are never stored: their column is emptied under its heading. */
export function withoutPasswords(data: Data): Data & { passwords_removed: boolean } {
  let removed = false;
  const sheets = data.sheets.map((s) => {
    const cols = new Set<number>();
    let head = -1;
    s.rows.slice(0, 10).forEach((r, i) =>
      r.forEach((v, c) => {
        if (/password/i.test(String(v ?? "")) && (head === -1 || head === i)) {
          head = i;
          cols.add(c);
        }
      }),
    );
    if (!cols.size) return s;
    return {
      ...s,
      rows: s.rows.map((r, i) =>
        i <= head
          ? r
          : r.map((v, c) => {
              if (!cols.has(c) || v === null || v === "") return v;
              removed = true;
              return "";
            }),
      ),
    };
  });
  return { ...data, sheets, passwords_removed: removed };
}

const mine = (req: Request): Prisma.UploadFixWhereInput => ({ owner_id: req.user!.id, owner_role: req.user!.role });
const idOf = (req: Request) => {
  const id = Number(req.params.id);
  return Number.isSafeInteger(id) && id > 0 ? id : -1;
};
const broke = (res: Response, err: unknown, what: string) => {
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};
const listed = { id: true, kind: true, file_name: true, path: true, wrong_count: true, created_at: true, updated_at: true } as const;
const gone = (res: Response) => res.status(404).json({ message: "This upload is no longer in Drafts." });

/** GET /api/upload-fixes */
export const listUploadFixes = async (req: Request, res: Response) => {
  try {
    return res.json({ fixes: await prisma.uploadFix.findMany({ where: mine(req), select: listed, orderBy: { updated_at: "desc" }, take: 100 }) });
  } catch (err) {
    return broke(res, err, "listUploadFixes");
  }
};

/** GET /api/upload-fixes/:id, with its cells. */
export const getUploadFix = async (req: Request, res: Response) => {
  try {
    const fix = await prisma.uploadFix.findFirst({ where: { ...mine(req), id: idOf(req) }, select: { ...listed, data: true } });
    return fix ? res.json({ fix }) : gone(res);
  } catch (err) {
    return broke(res, err, "getUploadFix");
  }
};

/** POST /api/upload-fixes */
export const createUploadFix = async (req: Request, res: Response) => {
  try {
    const b = body.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(b.error) });
    const { data, ...rest } = b.data;
    const fix = await prisma.uploadFix.create({
      data: { ...rest, data: withoutPasswords(data) as unknown as Prisma.InputJsonValue, owner_id: req.user!.id, owner_role: req.user!.role },
      select: listed,
    });
    return res.status(201).json({ fix });
  } catch (err) {
    return broke(res, err, "createUploadFix");
  }
};

/** PUT /api/upload-fixes/:id */
export const changeUploadFix = async (req: Request, res: Response) => {
  try {
    const b = body.pick({ wrong_count: true, data: true }).safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(b.error) });
    const { count } = await prisma.uploadFix.updateMany({
      where: { ...mine(req), id: idOf(req) },
      data: { wrong_count: b.data.wrong_count, data: withoutPasswords(b.data.data) as unknown as Prisma.InputJsonValue },
    });
    return count ? res.json({ ok: true }) : gone(res);
  } catch (err) {
    return broke(res, err, "changeUploadFix");
  }
};

/** DELETE /api/upload-fixes/:id: it was submitted, or is not wanted. */
export const deleteUploadFix = async (req: Request, res: Response) => {
  try {
    await prisma.uploadFix.deleteMany({ where: { ...mine(req), id: idOf(req) } });
    return res.json({ ok: true });
  } catch (err) {
    return broke(res, err, "deleteUploadFix");
  }
};
