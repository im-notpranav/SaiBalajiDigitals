import type { BillTags as Tags } from "@/api/billing";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

const TAG = "inline-flex w-fit items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium";

/** What is still open on an order's bills: part of it not billed, or a signed copy not back (owner, 2027-01-02). */
export function BillTags({ of, className }: { of: { bill_tags?: Tags | null }; className?: string }) {
  const tags = of.bill_tags;
  if (!tags) return null;
  const { balance, copies } = tags;
  return (
    <span className={cn("flex flex-wrap gap-1", className)}>
      {balance > 0 && <span className={cn(TAG, "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400")}>Balance Bill Pending {inr(balance)}</span>}
      {copies.length > 0 && (
        <span className={cn(TAG, "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400")} title={`Bill ${copies.join(", ")}`}>
          2nd Copy Pending{copies.length > 1 && ` (${copies.length})`}
        </span>
      )}
    </span>
  );
}
