import { lazy, Suspense, useState } from "react";
import { cn } from "@/lib/utils";

// Loaded on the first click: the sheet shows bills itself, and most visits open none.
const BillSheet = lazy(() => import("./BillSheet").then((m) => ({ default: m.BillSheet })));

/** A bill number that opens the bill with its order, lines and the credit note form (owner, 2027-01-02). */
export function BillNumber({ orderId, invoiceId, no, className }: { orderId: number; invoiceId: number; no: string | null; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Open bill ${no ?? ""}`}
        className={cn("as-typed rounded text-left font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
      >
        {no || "Bill"}
      </button>
      {open && (
        <Suspense fallback={null}>
          <BillSheet orderId={orderId} invoiceId={invoiceId} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
