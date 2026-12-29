/** A rate in paise, as the database keeps it, so 59.996 and 60 are one rate. */
const paise = (rate: number) => Math.round(rate * 100 + 1e-6);

/** True when a rate needs no approval against this one: equal to it once both are rounded, or above it. */
export const atLeast = (rate: number, floor: number) => paise(rate) >= paise(floor);
