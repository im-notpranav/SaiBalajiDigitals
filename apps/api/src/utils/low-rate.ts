import { prisma } from "./prisma";
import { cardRatesFor } from "./rate-card";

/**
 * Rates below the standard (owner, 2026-12-28). The order takes its number and the typed rate at
 * once, and production goes on. Only its bill waits, until an approver keeps the rate or sets
 * another. A client's approved rate card rate below the standard needs no second approval.
 * Lines saved before this rule carry no state, so they are never held.
 */

const nameKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
/** Rates are to the paisa; tolerate float noise. */
const NOISE = 0.004;

export type LowRateColumns = {
  low_rate_state: "PENDING";
  low_rate_asked: number;
  low_rate_standard: number;
  low_rate_by: number;
  low_rate_at: Date;
};

/** Judges a CSM's rates for one client on one day. An admin's rate is never held. */
export async function lowRateCheck(
  user: { id: number; role: string },
  clientName: string,
  on: Date | string = new Date(),
): Promise<(media: string, rate: number) => Partial<LowRateColumns>> {
  if (user.role === "ADMIN") return () => ({});
  const [media, card] = await Promise.all([
    prisma.media.findMany({ where: { standard_rate: { not: null }, rate_varies: false }, select: { name: true, standard_rate: true } }),
    cardRatesFor(clientName, on),
  ]);
  const standards = new Map(media.map((m) => [nameKey(m.name), Number(m.standard_rate)]));
  const cards = new Map([...card.values()].map((c) => [nameKey(c.media), c.rate]));
  const at = new Date();
  return (name, rate) => {
    const standard = standards.get(nameKey(name));
    if (standard == null) return {};
    const floor = Math.min(standard, cards.get(nameKey(name)) ?? standard);
    if (rate >= floor - NOISE) return {};
    return { low_rate_state: "PENDING", low_rate_asked: rate, low_rate_standard: standard, low_rate_by: user.id, low_rate_at: at };
  };
}
