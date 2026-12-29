import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** 18% of an amount before tax, to the paisa; empty while there is no amount. */
const gst18 = (amount: string) => (Number(amount) > 0 ? String(Math.round(Number(amount) * 18) / 100) : "");

/**
 * The tax on a bill (owner, 2026-12-29): 18% of the amount before tax, following that amount until
 * the accountant types a figure of their own. A saved bill opens with the tax it has; that counts
 * as their own figure unless it is the 18% already.
 */
export function useBillTax(amount: string, saved?: number | null) {
  const own18 = (tax: number | null | undefined, of: string) => (tax == null || Number(gst18(of) || 0) === tax ? null : String(tax));
  const [own, setOwn] = useState<string | null>(() => own18(saved, amount));
  return {
    tax: own ?? gst18(amount),
    follows: own === null,
    set: setOwn as (tax: string) => void,
    use18: () => setOwn(null),
    /** Opens another bill in the same form. */
    load: (tax: number | null, of: string) => setOwn(own18(tax, of)),
  };
}

export function BillTaxField({ tax, className, labelClassName }: { tax: ReturnType<typeof useBillTax>; className?: string; labelClassName?: string }) {
  return (
    <div className={className}>
      <span className="flex items-center justify-between gap-2">
        <span className={labelClassName}>Tax Amount (₹)</span>
        <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-[11px]" disabled={tax.follows} onClick={tax.use18} title="Put back 18% of the amount before tax">
          18% GST
        </Button>
      </span>
      <Input aria-label="Tax Amount (₹)" type="number" inputMode="decimal" step="0.01" min="0" value={tax.tax} onChange={(e) => tax.set(e.target.value)} placeholder="0" />
    </div>
  );
}
