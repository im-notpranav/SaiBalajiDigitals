import type { BankEntryKind, Prisma } from "@prisma/client";

/**
 * The balance of the company's banks (owner, 2026-12-24). Cost Control types it in, and every
 * payment, extra payment and return moves it. These two functions are the only code that changes
 * BankAccount.balance: each change is one statement on the locked row, and leaves an entry behind
 * in the same transaction, so two payments at once cannot lose one another.
 */

interface Move {
  bankId: number;
  kind: Exclude<BankEntryKind, "BALANCE">;
  /** Above zero into the bank, below zero out of it. */
  amount: number;
  requestId?: number | null;
  reference?: string | null;
  note?: string | null;
  userId: number;
  /** Unique per click, for the moves somebody types in. */
  key?: string | null;
}

/**
 * Adds or takes off money. A bank whose balance was never entered stays empty, but the entry is
 * kept. The balance may go below zero: the app warns, and Cost Control decides.
 */
export async function moveMoney(tx: Prisma.TransactionClient, m: Move): Promise<number | null> {
  const bank = await tx.bankAccount.update({ where: { id: m.bankId }, data: { balance: { increment: m.amount } }, select: { balance: true } });
  await tx.bankEntry.create({
    data: {
      bank_id: m.bankId,
      kind: m.kind,
      amount: m.amount,
      balance_after: bank.balance,
      request_id: m.requestId ?? null,
      reference: m.reference ?? null,
      note: m.note ?? null,
      created_by: m.userId,
      idempotency_key: m.key ?? null,
    },
  });
  return bank.balance == null ? null : Number(bank.balance);
}

/** Types in what is in the bank now; the entry says by how much that changed it. */
export async function setBalance(tx: Prisma.TransactionClient, b: { bankId: number; balance: number; userId: number }) {
  await tx.$queryRaw`SELECT id FROM "BankAccount" WHERE id = ${b.bankId} FOR UPDATE`;
  const before = await tx.bankAccount.findUniqueOrThrow({ where: { id: b.bankId }, select: { balance: true } });
  await tx.bankAccount.update({ where: { id: b.bankId }, data: { balance: b.balance, balance_set_at: new Date(), balance_set_by: b.userId } });
  await tx.bankEntry.create({
    data: {
      bank_id: b.bankId,
      kind: "BALANCE",
      amount: Math.round((b.balance - Number(before.balance ?? 0)) * 100) / 100,
      balance_after: b.balance,
      created_by: b.userId,
    },
  });
}
