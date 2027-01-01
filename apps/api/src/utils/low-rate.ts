import { prisma } from "./prisma";
import { cardRatesFor } from "./rate-card";
import { atLeast } from "./rate-card-compare";

/**
 * Rates below the standard (owner, 2026-12-28). The order takes its number and the typed rate at
 * once, and production goes on. Only its bill waits, until an approver keeps the rate or sets
 * another. A client's approved rate card rate below the standard needs no second approval.
 * A rate equal to the standard never waits, nor does a line item with no standard, nor
 * transportation (owner, 2026-12-29). Both rates are per piece or both per square foot, as the line
 * item is charged now: a new line takes its unit from there.
 * Lines saved before this rule carry no state, so they are never held.
 */

const nameKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

export type LowRateColumns = {
  low_rate_state: "PENDING";
  low_rate_asked: number;
  low_rate_standard: number;
  low_rate_by: number;
  low_rate_at: Date;
  low_rate_reason: string | null;
};

/** The rate of a line item for one client on one day: its standard, and the lowest that needs no approval. Null without a standard. */
export async function allowedRates(clientName: string, on: Date | string = new Date()): Promise<(media: string) => { standard: number; allowed: number } | null> {
  const [media, card] = await Promise.all([
    prisma.media.findMany({ where: { standard_rate: { not: null }, rate_varies: false, is_transport: false }, select: { name: true, standard_rate: true } }),
    cardRatesFor(clientName, on),
  ]);
  const standards = new Map(media.map((m) => [nameKey(m.name), Number(m.standard_rate)]));
  const cards = new Map([...card.values()].map((c) => [nameKey(c.media), c.rate]));
  return (name) => {
    const standard = standards.get(nameKey(name));
    return standard == null ? null : { standard, allowed: Math.min(standard, cards.get(nameKey(name)) ?? standard) };
  };
}

/** Judges a CSM's rates for one client on one day. An admin's rate is never held. */
export async function lowRateCheck(
  user: { id: number; role: string },
  clientName: string,
  on: Date | string = new Date(),
  reason?: string | null,
): Promise<(media: string, rate: number) => Partial<LowRateColumns>> {
  if (user.role === "ADMIN") return () => ({});
  const of = await allowedRates(clientName, on);
  const at = new Date();
  return (name, rate) => {
    const known = of(name);
    if (!known || atLeast(rate, known.allowed)) return {};
    return { low_rate_state: "PENDING", low_rate_asked: rate, low_rate_standard: known.standard, low_rate_by: user.id, low_rate_at: at, low_rate_reason: reason || null };
  };
}

/**
 * The refusal when a rate is below the minimum and nobody wrote why (owner, 2026-12-28), or null.
 * The page asks for the reason and sends the same thing again with `low_rate_reason`. The minimum
 * itself is never in the reply: only the Super Admin may see it (utils/minimum-rate.ts).
 */
export function lowRateReasonBody(check: Awaited<ReturnType<typeof lowRateCheck>>, lines: { media: string; rate: number }[], reason: string | null | undefined) {
  if ((reason ?? "").trim().length >= 3) return null;
  const low = lines.filter((l) => check(l.media, Number(l.rate)).low_rate_state);
  if (!low.length) return null;
  const shown = [...new Map(low.map((l) => [`${l.media}|${l.rate}`, { media: l.media, rate: Number(l.rate) }])).values()];
  return { low_rate: true, low_rate_lines: shown.slice(0, 50), message: `${shown.length === 1 ? `The rate of ${shown[0]!.media} is` : `${shown.length} rates are`} below the allowed rate. Write the reason for the admin.` };
}
