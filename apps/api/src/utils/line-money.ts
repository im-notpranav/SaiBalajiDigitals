import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

/**
 * What a line comes to: the one rule for orders, uploads, drafts, change requests and quotations.
 * By the square foot: SFT = W x H / 144 x Qty, amount = SFT x rate, each to two decimals.
 * By the piece (owner, 2026-12-28): amount = Qty x rate. A size is optional and gives the SFT
 * for the machine queues and reports only; it never moves the amount.
 */
export interface LineFigures {
  width: number;
  height: number;
  qty: number;
  rate: number;
  per_piece?: boolean;
}

export function lineMoney(l: LineFigures): { total_sft: number; amount: number } {
  const total_sft = Number((((l.width * l.height) / 144) * l.qty).toFixed(2));
  return { total_sft, amount: Number(((l.per_piece ? l.qty : total_sft) * l.rate).toFixed(2)) };
}

/** "120x36 in", or "per piece" for a line with no size. */
export const sizeText = (width: unknown, height: unknown, unit = " in") => (Number(width) || Number(height) ? `${Number(width)}x${Number(height)}${unit}` : "per piece");

const nameKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** The line items charged by the piece, as a test on a name. */
export async function perPieceNames(db: Prisma.TransactionClient | typeof prisma = prisma): Promise<(name: string) => boolean> {
  const rows = await db.media.findMany({ where: { per_piece: true }, select: { name: true } });
  const set = new Set(rows.map((m) => nameKey(m.name)));
  return (name) => set.has(nameKey(name));
}

/** The message for a line with no size, or null. A piece needs none, but not half of one. */
export function sizeProblem(l: { media: string; width: number; height: number }, per_piece: boolean): string | null {
  if (l.width > 0 && l.height > 0) return null;
  if (per_piece && !l.width && !l.height) return null;
  return per_piece ? `${l.media}: type both the width and the height, or leave both empty.` : `${l.media} is charged by the square foot. Type its width and height.`;
}
