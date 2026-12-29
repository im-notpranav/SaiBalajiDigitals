import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { fetchMediaUsage, masterKeys } from "@/api/masterLibrary";
import { ClientName } from "@/components/common/ClientName";
import { ErrorState } from "@/components/layout/PageStates";
import { StatusBadge } from "@/components/orders/StatusBadge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useRowLink } from "@/hooks/useRowLink";
import { cn } from "@/lib/utils";

const count = (n: number, one: string) => `${n.toLocaleString("en-IN")} ${one}${n === 1 ? "" : "s"}`;
const day = (d: string) => new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/** How often a line item is used, and the orders that have it, newest first (owner, 2026-12-29). */
export function MediaUsage({ id }: { id: number }) {
  const [page, setPage] = useState(1);
  const rowLink = useRowLink();
  const { data, error, refetch, isPlaceholderData } = useQuery({
    queryKey: [...masterKeys.usage(id), page],
    queryFn: () => fetchMediaUsage(id, page),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  if (error) return <ErrorState bare error={error} onRetry={() => refetch()} />;
  if (!data) return <Skeleton className="h-24 rounded-xl" aria-label="Loading its orders" />;
  return (
    <section aria-label="Orders with this line item" className="grid gap-2">
      <h3 className="text-sm font-semibold">
        {data.orders ? `Used on ${count(data.lines, "line")} in ${count(data.orders, "order")}` : "Not used on any order"}
      </h3>
      {data.rows.length > 0 && (
        <ul className={cn("divide-y rounded-xl border text-sm", isPlaceholderData && "opacity-60")}>
          {data.rows.map((r) => {
            const { className, ...open } = rowLink({ to: "/admin/orders/$id", params: { id: String(r.order_id) } });
            return (
              <li key={r.order_id} data-row="" {...open} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 hover:bg-muted/50", className)}>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <Link to="/admin/orders/$id" params={{ id: String(r.order_id) }} className="font-semibold text-primary hover:underline">{r.order_no}</Link>
                    <span className="min-w-0 break-words"><ClientName name={r.client} /></span>
                  </p>
                  <p className="text-xs tabular-nums text-muted-foreground">
                    {day(r.date)} · {count(r.lines, "line")} · Qty {r.qty.toLocaleString("en-IN")}
                  </p>
                </div>
                <StatusBadge status={r.status} />
              </li>
            );
          })}
        </ul>
      )}
      {data.pages > 1 && (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground" data-actions="">
          <Button type="button" size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</Button>
          <span aria-live="polite">Page {data.page} of {data.pages}</span>
          <Button type="button" size="sm" variant="outline" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Older</Button>
        </div>
      )}
    </section>
  );
}

/** For an admin who may look at a line item but not change it. */
export function MediaUsageDialog({ entry, onClose }: { entry: { id: number; name: string } | null; onClose: () => void }) {
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{entry?.name}</DialogTitle>
          <DialogDescription>Where this line item is used. Press an order to open it.</DialogDescription>
        </DialogHeader>
        {entry && <MediaUsage key={entry.id} id={entry.id} />}
      </DialogContent>
    </Dialog>
  );
}
