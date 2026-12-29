import type { Prisma } from "@prisma/client";

/**
 * Active line items the Super Admin still has to give a rate (owner, 2026-12-29). A rate that varies
 * by job has none to give, and transportation is paid through payment requests. Only for replies to
 * the Super Admin: nobody else may learn that these figures exist.
 */
const PRICED: Prisma.MediaWhereInput = { is_active: true, rate_varies: false, is_transport: false };
export const MISSING_RATE = {
  standard: { ...PRICED, standard_rate: null },
  production: { ...PRICED, productionRates: { none: {} } },
} satisfies Record<string, Prisma.MediaWhereInput>;
export type MissingRate = keyof typeof MISSING_RATE;
export const isMissingRate = (v: unknown): v is MissingRate => v === "standard" || v === "production";
