import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { FilterChip } from "@/components/dashboard/DashboardBits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDebounce } from "@/hooks/use-debounce";
import { seesAsAdmin, useAuth } from "@/lib/auth-store";
import { cn } from "@/lib/utils";
import type { OrdersSearch, OrdersSection } from "./orders-search";

/**
 * The filters shared by the Admin's, the CSM's and the Accountant's order lists. A link can set
 * them through the URL: the header's search, or a dashboard number that opens the matching list.
 */

type SearchField = "any" | "client" | "store" | "order_no";

/** Orders per page. The API's own default, so a list without a page asks for the same 50. */
export const ORDERS_PAGE_SIZE = 50;

/**
 * A list holds pending orders only; finished ones have a Completed page of their own (owner,
 * 2026-12-25). A search in the pending list looks through both, so an order number always turns
 * up. `completed` is for the Completed page. A link may still ask for ?section=all.
 */
export function useOrdersFilters(search: OrdersSearch, pageSize = ORDERS_PAGE_SIZE, completed = false) {
  const navigate = useNavigate();
  const [q, setQ] = useState(search.q ?? "");
  const [field, setField] = useState<SearchField>("any");
  const debouncedQ = useDebounce(q, 300);
  const section: OrdersSection = completed ? "completed" : debouncedQ && !search.waiting ? "all" : search.waiting ? "active" : (search.section ?? "active");

  // The page stays mounted when the header's search runs from this same page.
  useEffect(() => setQ(search.q ?? ""), [search.q]);

  // The page lives in the URL, so Back, a reload or a shared link return to it.
  const page = search.page ?? 1;
  const setPage = (next: number) => {
    navigate({ to: ".", search: ((prev: OrdersSearch) => ({ ...prev, page: next > 1 ? next : undefined })) as never });
    document.querySelector("main")?.scrollTo({ top: 0 });
    window.scrollTo({ top: 0 });
  };

  // A new search or filter starts again at page 1.
  const filterKey = [section, field, debouncedQ, search.from, search.to, search.creator, search.waiting].join("|");
  const lastKey = useRef(filterKey);
  useEffect(() => {
    if (lastKey.current === filterKey) return;
    lastKey.current = filterKey;
    if (search.page) navigate({ to: ".", search: ((prev: OrdersSearch) => ({ ...prev, page: undefined })) as never, replace: true });
  }, [filterKey, search.page, navigate]);

  const params: Record<string, string | undefined> = {
    section,
    from: search.from,
    to: search.to,
    creator: search.creator,
    waiting: search.waiting ? "1" : undefined,
    limit: String(pageSize),
    page: page > 1 ? String(page) : undefined,
  };
  if (debouncedQ) params[field === "any" ? "q" : field] = debouncedQ;

  /** Waiting orders are open ones, so the filter keeps to pending orders. */
  const setWaiting = (on: boolean) => {
    navigate({
      to: ".",
      search: ((prev: OrdersSearch) => ({ ...prev, waiting: on ? true : undefined, page: undefined })) as never,
      replace: true,
    });
  };

  return { search, section, completed, q, setQ, field, setField, debouncedQ, params, page, pageSize, setPage, setWaiting };
}

const showDay = (iso: string) => format(new Date(`${iso}T00:00:00`), "dd MMM yyyy");

const PLACEHOLDER: Record<SearchField, string> = {
  any: "Search by order number, client or store...",
  client: "Search by client name...",
  store: "Search by store name...",
  order_no: "Search by order number...",
};

export function OrdersFilterBar({
  filters,
  total,
  shown,
  waiting,
}: {
  filters: ReturnType<typeof useOrdersFilters>;
  total: number;
  shown: number;
  /**
   * A toggle for orders allotted and not filled yet, with how many there are (undefined while
   * the count loads). Pages that leave it out show no toggle.
   */
  waiting?: { label: string; count?: number };
}) {
  const navigate = useNavigate();
  const role = useAuth().user?.role;
  // The other roles are not shown PO numbers, so their search does not read them.
  const readsPo = seesAsAdmin(role) || role === "CSM" || role === "ACCOUNTS";
  const { search, section, completed, q, setQ, field, setField, debouncedQ, page, setWaiting } = filters;
  const clear = (keys: (keyof OrdersSearch)[]) =>
    navigate({
      to: ".",
      search: ((prev: OrdersSearch) => {
        const next = { ...prev };
        for (const k of keys) delete next[k];
        return next;
      }) as never,
      replace: true,
    });

  /** A dashboard number that counts finished orders too opens the list with them in. */
  const linked = !completed && !debouncedQ && section !== "active";
  const hasDates = search.from || search.to;

  return (
    <div className="mb-4 grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {/* Takes its own line on a phone: the select plus a 200px-minimum search box is
            wider than the content column at 375px. From `sm` it sits beside the count only when
            both fit (a phone on its side, a folded-out Fold): the basis is its narrowest size. */}
        <div className="flex w-full min-w-0 flex-1 items-center gap-2 sm:w-auto sm:basis-[22rem]">
          <Select value={field} onValueChange={(v) => setField(v as SearchField)}>
            <SelectTrigger aria-label="Search in" className="w-[120px] shrink-0 sm:w-[140px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">Everything</SelectItem>
              <SelectItem value="client">Client Name</SelectItem>
              <SelectItem value="store">Store Name</SelectItem>
              <SelectItem value="order_no">Order No</SelectItem>
            </SelectContent>
          </Select>

          <div className="relative min-w-0 flex-1 sm:min-w-[200px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search orders"
              placeholder={field === "any" && readsPo ? "Search by order number, client, store or PO..." : PLACEHOLDER[field]}
              className="pl-9"
            />
          </div>
        </div>

        <div className="w-full text-xs text-muted-foreground sm:ml-auto sm:w-auto" role="status">
          {total} {total === 1 ? "order" : "orders"} found
          {total > shown && shown > 0 && (
            <>
              {" · "}showing {(page - 1) * filters.pageSize + 1}–{(page - 1) * filters.pageSize + shown}
            </>
          )}
          {debouncedQ && section === "all" && " · pending and completed"}
        </div>
      </div>

      {(waiting || hasDates || search.creator || linked) && (
        <div className="flex flex-wrap items-center gap-2">
          {waiting && (
            <button
              type="button"
              aria-pressed={!!search.waiting}
              onClick={() => setWaiting(!search.waiting)}
              className={cn(
                "inline-flex min-h-9 items-center gap-2 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                search.waiting ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted/50",
              )}
            >
              {waiting.label}
              {/* A fixed-width count, so the chip doesn't grow when the number arrives. */}
              <span
                className={cn(
                  "inline-flex h-5 min-w-6 items-center justify-center rounded-full px-1.5 text-[11px] tabular-nums",
                  search.waiting ? "bg-primary/15" : "bg-muted text-foreground",
                )}
              >
                {waiting.count ?? <span className="h-2 w-3 animate-pulse rounded-sm bg-muted-foreground/30" aria-hidden />}
              </span>
            </button>
          )}
          {(hasDates || search.creator || linked) && <span className="text-xs text-muted-foreground">Showing only:</span>}
          {linked && <FilterChip label={section === "all" ? "Pending and completed" : "Completed"} onClear={() => clear(["section"])} />}
          {hasDates && (
            <FilterChip
              label={`Dated ${search.from ? showDay(search.from) : "any time"} to ${search.to ? showDay(search.to) : "today"}`}
              onClear={() => clear(["from", "to"])}
            />
          )}
          {search.creator && <FilterChip label={`Created by ${search.creator}`} onClear={() => clear(["creator"])} />}
        </div>
      )}

    </div>
  );
}

/** Previous and Next under an order list, when it runs past one page. */
export function OrdersPager({ filters, total }: { filters: ReturnType<typeof useOrdersFilters>; total: number }) {
  const { page, setPage } = filters;
  const pages = Math.max(1, Math.ceil(total / filters.pageSize));
  if (pages <= 1 && page <= 1) return null;
  return (
    <nav aria-label="Pages of orders" className="mt-4 flex items-center justify-between gap-3">
      <Button variant="outline" size="sm" className="rounded-lg" disabled={page <= 1} onClick={() => setPage(page - 1)}>
        <ChevronLeft className="mr-1 h-4 w-4" aria-hidden /> Previous
      </Button>
      <span className="text-sm text-muted-foreground" aria-current="page">
        Page {page} of {pages}
      </span>
      <Button variant="outline" size="sm" className="rounded-lg" disabled={page >= pages} onClick={() => setPage(page + 1)}>
        Next <ChevronRight className="ml-1 h-4 w-4" aria-hidden />
      </Button>
    </nav>
  );
}
