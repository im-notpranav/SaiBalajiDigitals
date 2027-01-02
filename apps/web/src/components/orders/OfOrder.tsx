import { ClientName } from "@/components/common/ClientName";
import { cn } from "@/lib/utils";

/**
 * The order number and client beside a box's heading, so a screenshot of that box alone tells what
 * it is about (owner, 2027-01-02).
 */
export function OfOrder({ orderNo, client, person, className }: { orderNo: string; client?: string | null; /** Who a cash customer's order is for. */ person?: string | null; className?: string }) {
  return (
    <span className={cn("text-sm font-medium normal-case tracking-normal text-blue-700 dark:text-blue-400", className)}>
      {" · "}<span className="font-mono">{orderNo}</span>
      {(client || person) && <>{" · "}<ClientName name={client} person={person} /></>}
    </span>
  );
}
