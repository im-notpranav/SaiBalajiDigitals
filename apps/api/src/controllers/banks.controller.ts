import { Request, Response } from "express";
import { Prisma, type BankAccount } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { bankSchema, paymentNoteSchema } from "../utils/validators";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { notifyRole, notifyUser } from "../services/notifications.service";

/**
 * The company's bank accounts (owner, 2026-12-22). Cost Control picks one, by its short name,
 * before approving a payment. The Admin adds banks directly; one added by Cost Control waits for
 * the Admin. Account numbers are sent only to the Admin side; Cost Control gets short names.
 */

const idOf = (req: Request) => {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const asUser = <T>(userId: number, fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;
    return fn(tx);
  });

const isDuplicate = (err: unknown) => (err as { code?: string })?.code === "P2002" || String((err as Error)?.message ?? "").includes("BankAccount_short_name_live_key");

function failed(res: Response, err: unknown) {
  if (isDuplicate(err)) return res.status(409).json({ message: "Another bank already has that short name." });
  console.error(err);
  return res.status(500).json({ message: "Internal server error" });
}

type Row = BankAccount & { creator?: { id: number; name: string } | null };
const short = (b: Row) => ({ id: b.id, short_name: b.short_name, status: b.status, reject_reason: b.reject_reason });
const full = (b: Row) => ({
  ...short(b),
  account_name: b.account_name,
  account_number: b.account_number,
  bank_name: b.bank_name,
  ifsc: b.ifsc,
  created_at: b.created_at,
  created_by: b.creator ?? null,
});
const include = { creator: { select: { id: true, name: true } } };

/** GET /api/banks — the Admin side gets every bank in full; Cost Control gets short names. */
export const listBanks = async (req: Request, res: Response) => {
  try {
    const admin = req.user!.role === "ADMIN";
    const banks = await prisma.bankAccount.findMany({
      where: admin ? {} : { OR: [{ status: "ACTIVE" }, { created_by: req.user!.id, status: { in: ["PENDING", "REJECTED"] } }] },
      include,
      orderBy: { short_name: "asc" },
    });
    return res.json({ banks: banks.map(admin ? full : short) });
  } catch (err) {
    return failed(res, err);
  }
};

/** POST /api/banks — live at once from the Admin; waiting for the Admin from Cost Control. */
export const createBank = async (req: Request, res: Response) => {
  try {
    const parsed = bankSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const actor = req.user!;
    const admin = actor.role === "ADMIN";
    const bank = await asUser(actor.id, (tx) =>
      tx.bankAccount.create({
        data: { ...parsed.data, created_by: actor.id, status: admin ? "ACTIVE" : "PENDING", ...(admin ? { decided_by: actor.id, decided_at: new Date() } : {}) },
        include,
      }),
    );
    if (!admin) await notifyRole("ADMIN", "New bank to approve", `${actor.name} added ${bank.short_name}. It can be used once you approve it.`, "info", null, `banks/${bank.id}`).catch(() => {});
    return res.status(201).json({ bank: admin ? full(bank) : short(bank) });
  } catch (err) {
    return failed(res, err);
  }
};

/** PATCH /api/banks/:id — the Admin corrects a bank's details. */
export const updateBank = async (req: Request, res: Response) => {
  try {
    const id = idOf(req);
    if (!id) return res.status(400).json({ message: "Invalid id" });
    const parsed = bankSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const bank = await asUser(req.user!.id, async (tx) =>
      (await tx.bankAccount.findUnique({ where: { id } })) ? tx.bankAccount.update({ where: { id }, data: parsed.data, include }) : null,
    );
    if (!bank) return res.status(404).json({ message: "Bank not found" });
    return res.json({ bank: full(bank) });
  } catch (err) {
    return failed(res, err);
  }
};

/** Moves a bank between states; the state it was read in is part of the update. */
const move = (from: BankAccount["status"][], to: BankAccount["status"]) => async (req: Request, res: Response) => {
  try {
    const id = idOf(req);
    if (!id) return res.status(400).json({ message: "Invalid id" });
    const note = paymentNoteSchema.safeParse({ note: req.body?.reason });
    const reason = (note.success && note.data.note) || null;
    if (to === "REJECTED" && !reason) return res.status(400).json({ message: "Give a reason." });
    const actor = req.user!;
    const { count } = await asUser(actor.id, (tx) =>
      tx.bankAccount.updateMany({ where: { id, status: { in: from } }, data: { status: to, decided_by: actor.id, decided_at: new Date(), reject_reason: reason } }),
    );
    if (!count) return res.status(409).json({ message: "This bank was already changed. Reload and try again." });
    const bank = await prisma.bankAccount.findUniqueOrThrow({ where: { id }, include });
    if (from.includes("PENDING") && bank.created_by && bank.created_by !== actor.id) {
      await notifyUser(
        bank.created_by,
        to === "ACTIVE" ? "Bank approved" : "Bank rejected",
        to === "ACTIVE" ? `${bank.short_name} can now be picked when you approve a payment.` : `${bank.short_name}: ${reason}`,
        to === "ACTIVE" ? "success" : "warning",
        null,
        `banks/${bank.id}`,
      ).catch(() => {});
    }
    return res.json({ bank: full(bank) });
  } catch (err) {
    return failed(res, err);
  }
};

export const approveBank = move(["PENDING"], "ACTIVE");
export const rejectBank = move(["PENDING"], "REJECTED");
/** Out of use: payments already made from it keep it. */
export const archiveBank = move(["ACTIVE"], "ARCHIVED");
export const restoreBank = move(["ARCHIVED"], "ACTIVE");
