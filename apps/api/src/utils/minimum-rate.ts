import type { Response } from "express";

/**
 * The minimum rate of a line item (`Media.standard_rate`) is seen by the Super Admin alone (owner,
 * 2026-12-28). Orders, rate cards, approvals and the audit log all carry it somewhere, so it is
 * taken out in one place: every JSON reply to anyone else, set up in `authenticate`.
 *
 * `standard` is the name the rate card and approval replies give it. It stays, empty, beside
 * `has_standard`, because their pages tell "none set" from "not for you". A production rate is hidden
 * the same way, and an import's audit line ("Standard ₹60") loses its figure.
 */
const GONE = new Set(["standard_rate", "low_rate_standard", "production_rate"]);

export function hideMinimumRate(value: unknown): unknown {
  if (Array.isArray(value)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < value.length; i++) {
      const v = hideMinimumRate(value[i]);
      if (v !== value[i]) (out ??= value.slice())[i] = v;
    }
    return out ?? value;
  }
  if (!value || typeof value !== "object") return value;
  // Dates, Decimals and buffers are left as they are.
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const from = value as Record<string, unknown>;
  // Copied only when something changes: a cached reply may be the same object for everyone.
  let out: Record<string, unknown> | null = null;
  for (const key of Object.keys(from)) {
    if (GONE.has(key)) delete (out ??= { ...from })[key];
    else if (key === "standard" && from[key] != null) (out ??= { ...from })[key] = null;
    else if (key === "change" && typeof from[key] === "string") {
      const v = (from[key] as string).replace(/Standard ₹[\d,.]*\d/g, "Standard rate");
      if (v !== from[key]) (out ??= { ...from })[key] = v;
    } else {
      const v = hideMinimumRate(from[key]);
      if (v !== from[key]) (out ??= { ...from })[key] = v;
    }
  }
  return out ?? value;
}

/** From here on, this reply never carries a minimum rate. */
export function hideMinimumRateIn(res: Response) {
  const send = res.json.bind(res);
  res.json = (body: unknown) => send(hideMinimumRate(body));
}
