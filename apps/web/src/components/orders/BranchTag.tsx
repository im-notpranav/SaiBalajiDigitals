import { cn } from "@/lib/utils";

/** Anything about an order: the API adds `branch` beside its `order_no`. */
type OfOrder = object | null | undefined;
export const branchOf = (x: OfOrder) => (x as { branch?: { name: string; code: string } | null } | null | undefined)?.branch ?? null;

/** The branch an order is of, for head office. The API sends it once a second branch is open. */
export function BranchTag({ of, className }: { of: OfOrder; className?: string }) {
  const branch = branchOf(of);
  if (!branch) return null;
  return (
    <span
      className={cn("ml-1.5 inline-flex items-center rounded-full bg-blue-500/15 px-1.5 py-px align-middle font-sans text-[10px] font-semibold text-blue-700 dark:text-blue-300", className)}
      title={`${branch.name} branch`}
    >
      {branch.code}
    </span>
  );
}
