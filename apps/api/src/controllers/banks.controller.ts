import { Request, Response } from "express";
import { Prisma, type BankAccount } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { bankBalancesSchema, bankMoneyInSchema, bankSchema, paymentNoteSchema } from "../utils/validators";
import { payeeName } from "../utils/payment-payees";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { moveMoney, setBalance } from "../utils/bank-ledger";
import { istDayStart } from "../services/payment-reminders";
import { tellAdminBalances } from "../services/bank-reminders";
import { notifyRole, notifyUser, sentence } from "../services/notifications.service";
import { markReturned, recordReturn, resolveReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";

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
  if (returnFailed(res, err)) return;
  if (isDuplicate(err)) return res.status(409).json({ message: "Another bank already has that short name." });
  console.error(err);
  return res.status(500).json({ message: "Internal server error" });
}

type Row = BankAccount & { creator?: { id: number; name: string } | null; balanceSetter?: { id: number; name: string } | null };
const short = (b: Row) => ({
  id: b.id,
  short_name: b.short_name,
  status: b.status,
  reject_reason: b.reject_reason,
  /** Empty until somebody enters it the first time. */
  balance: b.balance == null ? null : Number(b.balance),
  balance_set_at: b.balance_set_at,
  balance_set_by: b.balanceSetter ?? null,
  updated_today: !!b.balance_set_at && b.balance_set_at >= istDayStart(new Date()),
});
const full = (b: Row) => ({
  ...short(b),
  account_name: b.account_name,
  account_number: b.account_number,
  bank_name: b.bank_name,
  ifsc: b.ifsc,
  created_at: b.created_at,
  created_by: b.creator ?? null,
});
const include = { creator: { select: { id: true, name: true } }, balanceSetter: { select: { id: true, name: true } } };

/** GET /api/banks — the Admin side gets every bank in full; Cost Control gets short names. */
export const listBanks = async (req: Request, res: Response) => {
  try {
    const admin = req.user!.role === "ADMIN";
    const banks = await prisma.bankAccount.findMany({
      where: admin ? {} : { OR: [{ status: "ACTIVE" }, { created_by: req.user!.id, status: { in: ["PENDING", "REJECTED"] } }] },
      include,
      orderBy: { short_name: "asc" },
    });
    return res.json({ banks: await markReturned("bank", banks.map(admin ? full : short)) });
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
    const bank = await asUser(actor.id, async (tx) => {
      const made = await tx.bankAccount.create({
        data: { ...parsed.data, created_by: actor.id, status: admin ? "ACTIVE" : "PENDING", ...(admin ? { decided_by: actor.id, decided_at: new Date() } : {}) },
        include,
      });
      await resolveReturn(tx, req, "bank", made.id);
      return made;
    });
    if (!admin) await notifyRole("ADMIN", `New bank to approve: ${bank.short_name}`, `${actor.name} added the bank ${bank.short_name}. It can be used once you approve it.`, "info", null, `banks/${bank.id}`).catch(() => {});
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

/** PUT /api/banks/balances {balances: [{bank_id, balance}]}: what is in each bank now, all or none. */
export const setBalances = async (req: Request, res: Response) => {
  try {
    const parsed = bankBalancesSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const actor = req.user!;
    // Locked in one order, so two people saving at once wait for each other instead of deadlocking.
    const rows = [...parsed.data.balances].sort((a, b) => a.bank_id - b.bank_id);
    const saved = await asUser(actor.id, async (tx) => {
      const live = await tx.bankAccount.count({ where: { id: { in: rows.map((r) => r.bank_id) }, status: "ACTIVE" } });
      if (live !== rows.length) return false;
      for (const r of rows) await setBalance(tx, { bankId: r.bank_id, balance: r.balance, userId: actor.id });
      return true;
    });
    if (!saved) return res.status(409).json({ message: "One of these banks is not in use. Reload and try again." });
    await tellAdminBalances(actor.id).catch((err) => console.error("Bank balance notice failed:", err?.message ?? err));
    return listBanks(req, res);
  } catch (err) {
    return failed(res, err);
  }
};

/** POST /api/banks/:id/money-in {amount, note?, idempotency_key}: adds what came in. */
export const addMoneyIn = async (req: Request, res: Response) => {
  try {
    const id = idOf(req);
    if (!id) return res.status(400).json({ message: "Invalid id" });
    const parsed = bankMoneyInSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { amount, note, idempotency_key: key } = parsed.data;
    const outcome = await asUser(req.user!.id, async (tx) => {
      // The lock makes a repeated click wait, and then find the first one's entry.
      const [bank] = await tx.$queryRaw<{ status: string; balance: unknown }[]>`SELECT status::text, balance FROM "BankAccount" WHERE id = ${id} FOR UPDATE`;
      if (!bank || bank.status !== "ACTIVE") return "gone";
      if (await tx.bankEntry.findUnique({ where: { idempotency_key: key }, select: { id: true } })) return "ok";
      if (bank.balance == null) return "unset";
      await moveMoney(tx, { bankId: id, kind: "MONEY_IN", amount, note: note || null, userId: req.user!.id, key });
      return "ok";
    });
    if (outcome === "gone") return res.status(409).json({ message: "That bank is not in use." });
    if (outcome === "unset") return res.status(409).json({ message: "Enter this bank's balance first." });
    return listBanks(req, res);
  } catch (err) {
    return failed(res, err);
  }
};

/** GET /api/banks/:id/entries?before=<id>: the bank's history, newest first, 50 at a time. */
export const listBankEntries = async (req: Request, res: Response) => {
  try {
    const id = idOf(req);
    if (!id) return res.status(400).json({ message: "Invalid id" });
    const before = Number(req.query.before);
    const rows = await prisma.bankEntry.findMany({
      where: { bank_id: id, ...(Number.isInteger(before) && before > 0 ? { id: { lt: before } } : {}) },
      include: {
        creator: { select: { id: true, name: true } },
        request: { select: { id: true, order: { select: { order_no: true } }, requester: { select: { name: true } }, payee: { select: { name: true } }, payee_name: true } },
      },
      orderBy: { id: "desc" },
      take: 51,
    });
    return res.json({
      entries: rows.slice(0, 50).map((e) => ({
        id: e.id,
        kind: e.kind,
        amount: Number(e.amount),
        balance_after: e.balance_after == null ? null : Number(e.balance_after),
        reference: e.reference,
        note: e.note,
        by: e.creator,
        created_at: e.created_at,
        request: e.request && { id: e.request.id, order_no: e.request.order.order_no, person: payeeName(e.request) },
      })),
      more: rows.length > 50,
    });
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
    const { count, back } = await asUser(actor.id, async (tx) => {
      const { count } = await tx.bankAccount.updateMany({ where: { id, status: { in: from } }, data: { status: to, decided_by: actor.id, decided_at: new Date(), reject_reason: reason } });
      if (!count || to !== "REJECTED" || !sendsBack(req)) return { count, back: null };
      const { created_by } = await tx.bankAccount.findUniqueOrThrow({ where: { id }, select: { created_by: true } });
      return { count, back: await recordReturn(tx, { source: "bank", ref_id: id, note: reason!, returned_by: actor.id, user_id: created_by }) };
    });
    if (!count) return res.status(409).json({ message: "This bank was already changed. Reload and try again." });
    const bank = await prisma.bankAccount.findUniqueOrThrow({ where: { id }, include });
    if (back) await tellSentBack(back, actor, `bank ${bank.short_name}`);
    else if (from.includes("PENDING") && bank.created_by && bank.created_by !== actor.id) {
      await notifyUser(
        bank.created_by,
        `Bank ${to === "ACTIVE" ? "approved" : "rejected"}: ${bank.short_name}`,
        to === "ACTIVE" ? `${bank.short_name} can now be picked when you approve a payment.` : `The bank you added, ${bank.short_name}, was rejected. Reason: ${sentence(reason!)}`,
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
