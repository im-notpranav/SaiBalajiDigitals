// Built once: a table of money cells calls this thousands of times a render.
const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});

export function inr(n: number): string {
  return rupees.format(n);
}
