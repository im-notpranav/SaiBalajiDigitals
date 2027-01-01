import { useDeferredValue, useState, type ReactNode } from "react";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight, History, Inbox, Search, X } from "lucide-react";
import { SentBackList } from "./SentBackList";
import { ClientName } from "@/components/common/ClientName";
import { EmptyState, ErrorState, LoadingState, TableStateRow } from "@/components/layout/PageStates";
import { FilterPill } from "@/components/master-library/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useApprovalHistory, useHistoryFilters, useMyRequests, type HistoryFilter, type LogKind, type LogRow, type LogStatus } from "@/api/requestLog";
import { useHrefRow } from "@/hooks/useHrefRow";
import { roleHome, useAuth, type UserRole } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { inr } from "@/lib/format";
import { destinationFor } from "@/lib/use-order-nav";
import { cn } from "@/lib/utils";

const STATUS: Record<LogStatus, { label: string; style: string }> = {
  WAITING: { label: "Waiting", style: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400" },
  APPROVED: { label: "Approved", style: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
  REJECTED: { label: "Rejected", style: "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400" },
  RETURNED: { label: "Sent back", style: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" },
  CANCELLED: { label: "Cancelled", style: "bg-muted text-muted-foreground" },
};
const MINE: LogStatus[] = ["WAITING", "APPROVED", "REJECTED", "RETURNED", "CANCELLED"];
const DECIDED: LogStatus[] = ["APPROVED", "REJECTED", "RETURNED"];

const StatusBadge = ({ status }: { status: LogStatus }) => (
  <Badge variant="outline" className={cn("whitespace-nowrap", STATUS[status].style)}>{STATUS[status].label}</Badge>
);
const when = (at: string | null) => (at ? format(new Date(at), "dd MMM yyyy, HH:mm") : "");

/** Where a request opens for this person, or null when their role has no page for it. */
const hrefOf = (role: UserRole | undefined, link: string | null) => {
  if (!role || !link) return null;
  const href = destinationFor(role, link);
  return href === roleHome[role] ? null : href;
};

const FIELD = "h-10 w-full rounded-md border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
function Pick({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  return (
    <label className="grid gap-1 text-xs text-muted-foreground">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className={cn(FIELD, "text-foreground")}>{children}</select>
    </label>
  );
}
const KindPick = ({ kinds, value, onChange }: { kinds: LogKind[]; value?: string; onChange: (v?: string) => void }) => (
  <Pick label="Kind" value={value ?? ""} onChange={(v) => onChange(v || undefined)}>
    <option value="">Every kind</option>
    {kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
  </Pick>
);

function Pager({ page, more, busy, onPage }: { page: number; more: boolean; busy: boolean; onPage: (page: number) => void }) {
  if (page === 1 && !more) return null;
  return (
    <nav aria-label="Pages" className="mt-3 flex items-center justify-end gap-2 text-sm">
      <Button variant="outline" size="sm" disabled={page === 1 || busy} onClick={() => onPage(page - 1)}><ChevronLeft className="mr-1 h-4 w-4" aria-hidden /> Previous</Button>
      <span className="tabular-nums text-muted-foreground">Page {page}</span>
      <Button variant="outline" size="sm" disabled={!more || busy} onClick={() => onPage(page + 1)}>Next <ChevronRight className="ml-1 h-4 w-4" aria-hidden /></Button>
    </nav>
  );
}

/** Every request this person sent, of every kind, with its answer (owner, 2026-12-29). */
export function MyRequests({ open, onOpen }: { /** One sent back, to correct at once. */ open?: number; onOpen: (id?: number) => void }) {
  const role = useAuth().user?.role;
  const rowLink = useHrefRow();
  const [filter, setFilter] = useState<{ page: number; status?: LogStatus; kind?: string }>({ page: 1 });
  const { data, isPending, isFetching, error, refetch } = useMyRequests(filter);
  const narrow = (f: Partial<typeof filter>) => setFilter((old) => ({ ...old, page: 1, ...f }));
  const narrowed = !!filter.status || !!filter.kind;

  return (
    <section aria-label="My Requests">
      <SentBackList open={open} onOpen={onOpen} />
      <div className="surface-panel mb-3 flex flex-wrap items-end justify-between gap-3 p-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Status">
          <FilterPill active={!filter.status} onClick={() => narrow({ status: undefined })}>All</FilterPill>
          {MINE.map((s) => <FilterPill key={s} active={filter.status === s} onClick={() => narrow({ status: s })}>{STATUS[s].label}</FilterPill>)}
        </div>
        <div className="w-full sm:w-56"><KindPick kinds={data?.kinds ?? []} value={filter.kind} onChange={(kind) => narrow({ kind })} /></div>
      </div>
      {isPending ? (
        <LoadingState />
      ) : error ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !data.rows.length ? (
        <EmptyState icon={Inbox} title={narrowed ? "Nothing matches" : "No requests yet"} description={narrowed ? "Choose another status or kind." : "What you ask for shows here with its answer."} />
      ) : (
        <ul className="grid gap-2">
          {data.rows.map((r) => {
            const { className, ...open } = rowLink(hrefOf(role, r.link));
            return (
              <li key={r.key} data-row="" {...open} className={cn("surface-panel p-3 sm:p-4", className && "hover:border-primary/40 hover:bg-primary/[0.03]", className)}>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={r.status} />
                  <span className="text-sm text-muted-foreground">{r.label}</span>
                  <span className="font-semibold">{r.title}</span>
                  {r.client && r.client !== r.title && <span className="text-sm text-muted-foreground"><ClientName name={r.client} /></span>}
                  {r.amount != null && <span className="font-semibold tabular-nums text-primary">{inr(r.amount)}</span>}
                </div>
                {r.detail && <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-sm">{r.detail}</p>}
                <p className="mt-1 text-xs text-muted-foreground">
                  {r.asked_at && <>Asked {when(r.asked_at)}</>}
                  {r.decided_at && <> · {STATUS[r.status].label}{r.decided_by && <> by {r.decided_by.name} ({roleLabel(r.decided_by.role)})</>}, {when(r.decided_at)}</>}
                </p>
                {r.note && <p className="mt-1.5 whitespace-pre-wrap break-words rounded-md border bg-muted/40 px-3 py-2 text-sm"><span className="font-semibold">Note:</span> {r.note}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {data && <Pager page={filter.page} more={data.more} busy={isFetching} onPage={(page) => setFilter((f) => ({ ...f, page }))} />}
    </section>
  );
}

/** Who approved or rejected what, over every kind (owner, 2026-12-29): the Admin and the Operations Head. */
export function ApprovalHistory() {
  const role = useAuth().user?.role;
  const rowLink = useHrefRow();
  const [text, setText] = useState("");
  const q = useDeferredValue(text.trim());
  const [filter, setFilter] = useState<Omit<HistoryFilter, "q">>({ page: 1 });
  const narrow = (f: Partial<typeof filter>) => setFilter((old) => ({ ...old, page: 1, ...f }));
  const { data, isPending, isFetching, error, refetch } = useApprovalHistory({ ...filter, q: q || undefined });
  const { data: options } = useHistoryFilters();
  const narrowed = !!(q || filter.kind || filter.status || filter.person || filter.from || filter.to);
  const rows: LogRow[] = data?.rows ?? [];

  return (
    <section aria-label="History">
      <div className="surface-panel mb-3 grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-6 lg:items-end">
        <label className="grid gap-1 text-xs text-muted-foreground sm:col-span-2 lg:col-span-1">
          Search
          <span className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" aria-hidden />
            <Input type="search" maxLength={80} value={text} placeholder="Order, client, note" className="pl-9 text-foreground" onChange={(e) => { setText(e.target.value); narrow({}); }} />
          </span>
        </label>
        <KindPick kinds={options?.kinds ?? []} value={filter.kind} onChange={(kind) => narrow({ kind })} />
        <Pick label="Answer" value={filter.status ?? ""} onChange={(v) => narrow({ status: (v || undefined) as LogStatus | undefined })}>
          <option value="">Every answer</option>
          {DECIDED.map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}
        </Pick>
        <Pick label="Person" value={filter.person ?? ""} onChange={(v) => narrow({ person: v || undefined })}>
          <option value="">Anyone</option>
          {options?.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({roleLabel(p.role)}){p.is_active ? "" : ", left"}</option>)}
        </Pick>
        <label className="grid gap-1 text-xs text-muted-foreground">
          From
          <Input type="date" value={filter.from ?? ""} max={filter.to} onChange={(e) => narrow({ from: e.target.value || undefined })} className="text-foreground" />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">
          To
          <Input type="date" value={filter.to ?? ""} min={filter.from} onChange={(e) => narrow({ to: e.target.value || undefined })} className="text-foreground" />
        </label>
        {narrowed && (
          <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => { setText(""); setFilter({ page: 1 }); }}>
            <X className="mr-1.5 h-4 w-4" aria-hidden /> Clear the filters
          </Button>
        )}
      </div>
      <div className="surface-panel overflow-x-auto" aria-busy={isFetching}>
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead>What</TableHead>
              <TableHead>Order or client</TableHead>
              <TableHead>Asked by</TableHead>
              <TableHead>Answer</TableHead>
              <TableHead>Decided by</TableHead>
              <TableHead>Note</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!rows.length ? (
              <TableStateRow
                colSpan={6}
                loading={isPending}
                error={error}
                onRetry={() => refetch()}
                empty={{ icon: History, title: narrowed ? "Nothing matches" : "Nothing decided yet", description: narrowed ? "Change or clear a filter." : undefined }}
              />
            ) : (
              rows.map((r) => (
                <TableRow key={r.key} {...rowLink(hrefOf(role, r.link))}>
                  <TableCell className="min-w-44 max-w-72 align-top">
                    <div className="font-medium">{r.label}{r.amount != null && <span className="ml-2 tabular-nums text-primary">{inr(r.amount)}</span>}</div>
                    {r.detail && <div className="line-clamp-2 break-words text-xs text-muted-foreground">{r.detail}</div>}
                  </TableCell>
                  <TableCell className="align-top">
                    <div className="font-medium">{r.title}</div>
                    {r.client && r.client !== r.title && <div className="text-xs text-muted-foreground"><ClientName name={r.client} /></div>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap align-top">
                    <div>{r.asked_by?.name ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">{when(r.asked_at)}</div>
                  </TableCell>
                  <TableCell className="align-top"><StatusBadge status={r.status} /></TableCell>
                  <TableCell className="whitespace-nowrap align-top">
                    <div>{r.decided_by?.name ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">{r.decided_by && `${roleLabel(r.decided_by.role)} · `}{when(r.decided_at)}</div>
                  </TableCell>
                  <TableCell className="min-w-40 max-w-72 whitespace-pre-wrap break-words align-top text-sm">{r.note ?? "—"}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      {data && <Pager page={filter.page} more={data.more} busy={isFetching} onPage={(page) => setFilter((f) => ({ ...f, page }))} />}
    </section>
  );
}
