/** UPI mobile numbers, checked as the API does (normaliseUpi in utils/validators.ts). */
const UPI_MOBILE_PATTERN = /^[6-9]\d{9}$/;

/** "+91 98765 43210", "098765-43210" → "9876543210". */
export const mobileDigits = (raw: string) => raw.replace(/[\s()-]/g, "").replace(/^(\+91|91|0)(?=\d{10}$)/, "");

/** What is wrong with this mobile number, or null when it is fine. */
export const mobileProblem = (raw: string): string | null =>
  UPI_MOBILE_PATTERN.test(mobileDigits(raw)) ? null : "Enter the 10-digit mobile number linked to UPI, e.g. 98765 43210.";

/** "98765 43210", easier to read and to check. */
export const spacedMobile = (n: string) => (n.length === 10 ? `${n.slice(0, 5)} ${n.slice(5)}` : n);
