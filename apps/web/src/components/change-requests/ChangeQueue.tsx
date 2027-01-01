import { BranchTag } from "@/components/orders/BranchTag";
import { ClientName, useShortClient } from "@/components/common/ClientName";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { format, formatDistanceToNowStrict } from "date-fns";
import { Check, ChevronRight, GitPullRequestArrow, Search, X } from "lucide-react";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CsmTag } from "@/components/orders/CsmTag";
import { CHANGE_STATUS_STYLE, changeStatusLabel } from "@/components/orders/RequestChange";
import { SendBackButton } from "@/components/approvals/AnswerDialog";
import { canSendBack, DecideDialog, type DecideAction } from "@/components/change-requests/DecideDialog";
import { fetchChangeQueue, type QueueRow } from "@/api/changeRequests";
import { useAuth } from "@/lib/auth-store";
import { useRowLink } from "@/hooks/useRowLink";
import { cn } from "@/lib/utils";

type Tab = "pending" | "decided";

/**
 * Everything a CSM has asked to change, in one queue: Change Request edits and combines,
 * whole-order Extra / Less Amounts, and line remarks (Reprint, Sample, Under Warranty, Free of Cost).
 * A click anywhere on a request opens it beside the order, to compare before deciding. Shown on
 * the Approvals page.
 */
export function ChangeQueue() {
  const { user } = useAuth();
  const rowLink = useRowLink();
  const [tab, setTab] = useState<Tab>("pending");
  const [kind, setKind] = useState<string>("all");
  const [q, setQ] = useState("");
  const [deciding, setDeciding] = useState<{ row: QueueRow; action: DecideAction } | null>(null);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["change-requests", "queue", tab],
    queryFn: () => fetchChangeQueue(tab),
  });
  const all = data?.requests ?? [];
  const canDecide = user?.role === "ADMIN";

  // A notification about one order lands on ?order=<id>: straight to its request when there is
  // one, else only that order's requests show.
  const navigate = useNavigate();
  const onlyOrder = Number(useRouterState({ select: (s) => new URLSearchParams(s.location.searchStr).get("order") })) || null;
  const clearOrder = () => navigate({ to: "/admin/approvals", search: { tab: "change_requests" }, replace: true });
  useEffect(() => {
    if (!onlyOrder || !data) return;
    const hits = data.requests.filter((r) => r.order.id === onlyOrder);
    if (hits.length === 1)
      navigate({ to: "/admin/change-requests/$source/$id", params: { source: hits[0]!.source, id: String(hits[0]!.id) }, replace: true });
    else if (!hits.length && tab === "pending") setTab("decided");
  }, [onlyOrder, data, tab, navigate]);

  const kinds = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of all) m.set(r.label, (m.get(r.label) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [all]);
  const short = useShortClient();
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return all.filter(
      (r) =>
        (!onlyOrder || r.order.id === onlyOrder) &&
        (kind === "all" || r.label === kind) &&
        (!needle ||
          r.order.order_no.toLowerCase().includes(needle) ||
          r.order.client_name.toLowerCase().includes(needle) ||
          short(r.order.client_name).toLowerCase().includes(needle) ||
          (r.requester?.name ?? "").toLowerCase().includes(needle)),
    );
  }, [all, kind, q, onlyOrder]);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div
          className="inline-flex rounded-lg bg-muted p-1 text-sm"
          role="tablist"
          aria-label="Which requests"
        >
          {(["pending", "decided"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => {
                setTab(t);
                setKind("all");
              }}
              className={cn(
                "rounded-md px-4 py-1.5 font-medium",
                tab === t ? "bg-background shadow-sm" : "text-muted-foreground",
              )}
            >
              {t === "pending" ? "Waiting" : "Decided"}
              {t === tab && data && (
                <span className="ml-1.5 text-xs tabular-nums text-muted-foreground">
                  {all.length}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="relative ml-auto w-full sm:w-64">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Order no, client or CSM"
            className="h-9 pl-8"
            aria-label="Search requests"
          />
        </div>
      </div>
      {onlyOrder && (
        <Button variant="outline" size="sm" className="mb-4" onClick={clearOrder}>
          Only {all.find((r) => r.order.id === onlyOrder)?.order.order_no ?? "one order"} <X className="ml-1.5 h-3.5 w-3.5" aria-hidden />
          <span className="sr-only">Show every order</span>
        </Button>
      )}
      {kinds.length > 1 && (
        <div className="mb-4 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Request type">
          {[["all", all.length] as [string, number], ...kinds].map(([k, n]) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => setKind(k)}
              className={cn(
                "min-h-9 rounded-full border px-3 py-1 text-xs font-medium transition-colors sm:min-h-0",
                kind === k
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground",
              )}
            >
              {k === "all" ? "All" : k} <span className="tabular-nums opacity-70">{n}</span>
            </button>
          ))}
        </div>
      )}

      {isLoading ? (
        <LoadingState />
      ) : error ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={GitPullRequestArrow}
          title={
            all.length > 0
              ? "No request matches"
              : tab === "pending"
                ? "Nothing waiting"
                : "Nothing decided yet"
          }
          description={
            all.length > 0
              ? "Clear the search or pick another type."
              : tab === "pending"
                ? "New requests from CSMs show here."
                : "Requests already answered show here."
          }
        />
      ) : (
        <ul className="space-y-2.5">
          {rows.map((r) => {
            const { className: linkClass, ...open } = rowLink({
              to: "/admin/change-requests/$source/$id",
              params: { source: r.source, id: String(r.id) },
            });
            return (
              <li
                key={`${r.source}-${r.id}`}
                {...open}
                className={cn(
                  "surface-panel group grid gap-2 p-4 transition-colors hover:border-primary/40 hover:bg-primary/[0.03] sm:grid-cols-[1fr_auto] sm:items-start",
                  linkClass,
                )}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to="/admin/change-requests/$source/$id"
                      params={{ source: r.source, id: String(r.id) }}
                      className="font-mono font-semibold text-primary underline-offset-2 hover:underline"
                    >
                      {r.order.order_no}<BranchTag of={r.order} />
                    </Link>
                    <CsmTag id={r.order.created_by} name={r.order.creator_name} compact />
                    <span className="text-sm text-muted-foreground">
                      <ClientName name={r.order.client_name} />
                    </span>
                    <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-semibold text-primary">
                      {r.label}
                    </span>
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase",
                        CHANGE_STATUS_STYLE[r.status],
                      )}
                    >
                      {changeStatusLabel(r.status)}
                    </span>
                    {r.redo?.begun && <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-destructive">Printing has begun</span>}
                  </div>
                  <p className="line-clamp-3 whitespace-pre-wrap text-sm">{r.summary}</p>
                  {r.reason && r.kind !== "OTHER" && (
                    <p className="line-clamp-3 rounded-md bg-amber-500/10 px-2 py-1 text-xs text-foreground"><span className="font-semibold">Reason:</span> {r.reason}</p>
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    {r.requester?.name ?? "—"} ·{" "}
                    <span title={format(new Date(r.created_at), "dd MMM yyyy, h:mm a")}>
                      {formatDistanceToNowStrict(new Date(r.created_at), { addSuffix: true })}
                    </span>
                    {r.decided_at &&
                      ` · ${changeStatusLabel(r.status).toLowerCase()} by ${r.decider?.name ?? "admin"} ${format(new Date(r.decided_at), "dd MMM")}`}
                    {r.decision_note && <> · <span className="as-typed">{r.decision_note}</span></>}
                  </p>
                </div>
                <div data-actions={canDecide && r.status === "PENDING" ? "" : undefined} className="flex flex-wrap items-center gap-2 sm:flex-col sm:items-stretch">
                  {canDecide && r.status === "PENDING" && (
                    <>
                      <Button size="sm" onClick={() => setDeciding({ row: r, action: "approve" })}>
                        <Check className="mr-1 h-4 w-4" /> Approve
                      </Button>
                      {canSendBack(r) && <SendBackButton size="sm" onClick={() => setDeciding({ row: r, action: "back" })} />}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setDeciding({ row: r, action: "reject" })}
                      >
                        <X className="mr-1 h-4 w-4" /> Reject
                      </Button>
                    </>
                  )}
                  <span className="ml-auto inline-flex items-center gap-0.5 text-xs font-medium text-primary opacity-70 group-hover:opacity-100 sm:ml-0 sm:justify-center">
                    Compare <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {deciding && (
        <DecideDialog
          row={deciding.row}
          action={deciding.action}
          onClose={() => setDeciding(null)}
        />
      )}
    </>
  );
}
