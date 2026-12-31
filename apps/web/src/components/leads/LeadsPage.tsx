import { NameText } from "@/components/common/NameText";
import { useAddLink } from "@/hooks/useLinkParam";
import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { format } from "date-fns";
import { AlarmClock, CalendarClock, CheckCircle2, ChevronRight, FolderOpen, Plus, UserPlus, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NoMatch, TableSearch, useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ScrollTable, SectionHeading } from "@/components/dashboard/DashboardBits";
import { KpiCard } from "@/components/kpi/KpiCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { fetchLeads, fetchLeadSummary, LEAD_STATUS_LABELS, type LeadFilters, type LeadStatus, type LeadSummary } from "@/api/leads";
import { rowOpen } from "@/hooks/useRowLink";
import { useAuth } from "@/lib/auth-store";
import { cn } from "@/lib/utils";
import { LeadFormDialog } from "./LeadForm";
import { dayMonth, LateMark, leadRoute, LeadStatusBadge, spanText, useLeadOptions, type LeadBase } from "./lead-bits";

type View = "ALL" | "OPEN" | "NEW" | "late" | "due" | "CONVERTED" | "LOST" | LeadStatus;
const filtersOf = (v: View): LeadFilters => (v === "ALL" ? {} : v === "late" ? { late: "1" } : v === "due" ? { due: "1" } : { status: v });

const useSummary = () => useQuery({ queryKey: ["leads", "summary"], queryFn: fetchLeadSummary });
const openCount = (s: LeadSummary) => s.total - s.by_status.CONVERTED - s.by_status.LOST;
const th = "whitespace-nowrap px-3 py-2";

/**
 * Every lead this person sees: a Telecaller's own, a CSM's, or all of them for the Admin and the
 * Operations Head, who also get how long each step takes and how each CSM does.
 */
export function LeadsPage({ base, home = false }: { base: LeadBase; home?: boolean }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [tab, setTab] = useState<"list" | "times">("list");
  const [view, setView] = useState<View>("OPEN");
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [csm, setCsm] = useState("all");
  const [source, setSource] = useState("all");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const canAdd = user?.role === "TELECALLER" || user?.role === "ADMIN";
  useAddLink("lead", canAdd, () => setAdding(true));
  const options = useLeadOptions();
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(typed.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [typed]);

  const summary = useSummary();
  const filters: LeadFilters = { ...filtersOf(view), q, page, csm: csm === "all" ? undefined : Number(csm), source: source === "all" ? "" : source };
  const list = useQuery({ queryKey: ["leads", "list", filters], queryFn: () => fetchLeads(filters), placeholderData: keepPreviousData });
  const t = useTableTools(list.data?.leads, {
    "Lead No": (r) => r.lead_no,
    Added: { date: (r) => r.created_at },
    Company: (r) => r.company_name,
    Contact: (r) => r.contact_name,
    Area: (r) => r.area_name,
    From: (r) => r.source,
    CSM: (r) => r.csm?.name ?? "Not assigned",
    Status: (r) => LEAD_STATUS_LABELS[r.status],
    "Next follow-up": { date: (r) => r.next_follow_up },
  });
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.page_size)) : 1;
  const show = (v: View) => {
    setTab("list");
    setView(v);
    setPage(1);
  };
  const s = summary.data;
  const open = (id: number) => navigate({ to: leadRoute(base), params: { id: String(id) } });
  const narrowed = !!q || csm !== "all" || source !== "all" || view !== "ALL";

  return (
    <>
      <PageHeader
        title={home ? "Leads Dashboard" : "Leads"}
        description={
          base === "/admin"
            ? "Every enquiry, from the first call to the order."
            : base === "/employee"
              ? "Enquiries given to you. Record each follow-up, then send a quotation, ask for a Recce or create the order."
              : "Enquiries you added, and how far each has come."
        }
        crumbs={[{ label: home ? "Dashboard" : "Leads" }]}
        actions={
          canAdd && (
            <Button size="lg" className="rounded-xl" onClick={() => setAdding(true)}>
              <Plus className="mr-1.5 h-4 w-4" /> Add lead
            </Button>
          )
        }
      />
      {s && (
        <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <KpiCard label="Open leads" value={openCount(s)} icon={FolderOpen} accent="primary" onClick={() => show("OPEN")} cta="Show" />
          {/* A CSM's leads are all assigned: to them. */}
          {base !== "/employee" && s.by_status.NEW > 0 && <KpiCard label="Not assigned" value={s.by_status.NEW} icon={UserPlus} accent="orange" onClick={() => show("NEW")} cta="Show" />}
          {s.follow_ups_due > 0 && <KpiCard label="Follow-ups due" value={s.follow_ups_due} icon={CalendarClock} accent="orange" onClick={() => show("due")} cta="Show" />}
          {s.late > 0 && <KpiCard label="Late now" value={s.late} icon={AlarmClock} accent="orange" onClick={() => show("late")} cta="Show" />}
          {s.by_status.CONVERTED > 0 && <KpiCard label="Converted" value={s.by_status.CONVERTED} icon={CheckCircle2} accent="primary" onClick={() => show("CONVERTED")} cta="Show" />}
          {s.by_status.LOST > 0 && <KpiCard label="Lost" value={s.by_status.LOST} icon={XCircle} accent="info" onClick={() => show("LOST")} cta="Show" />}
        </div>
      )}
      <ViewTabs
        className="mb-4"
        label="Leads"
        views={[
          { key: "list", label: "Leads" },
          { key: "times", label: "Turnaround time" },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "times" ? (
        summary.error ? (
          <ErrorState error={summary.error} onRetry={() => summary.refetch()} />
        ) : s ? (
          <LeadTimes s={s} csms={base === "/admin"} />
        ) : (
          <LoadingState label="Loading the times…" />
        )
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <TableSearch value={typed} onChange={setTyped} placeholder="Search number, company, person, mobile or area" className="max-w-md" />
            <Select value={view} onValueChange={(v) => show(v as View)}>
              <SelectTrigger className="h-9 w-44" aria-label="Which leads">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All leads</SelectItem>
                <SelectItem value="OPEN">Open leads</SelectItem>
                <SelectItem value="late">Late now</SelectItem>
                <SelectItem value="due">Follow-ups due</SelectItem>
                {(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {LEAD_STATUS_LABELS[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {base !== "/employee" && (
              <Select value={csm} onValueChange={(v) => (setCsm(v), setPage(1))}>
                <SelectTrigger className="h-9 w-44" aria-label="CSM">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All CSMs</SelectItem>
                  {options.data?.csms.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Select value={source} onValueChange={(v) => (setSource(v), setPage(1))}>
              <SelectTrigger className="h-9 w-40" aria-label="Lead from">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every source</SelectItem>
                {options.data?.sources.map((x) => (
                  <SelectItem key={x} value={x}>
                    {x}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {list.isLoading ? (
            <LoadingState label="Loading leads…" />
          ) : list.error ? (
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          ) : !list.data?.leads.length ? (
            <EmptyState
              title={narrowed ? "No leads here" : "No leads yet"}
              description={narrowed ? "Change the search or a filter to see others." : canAdd ? "Add the first enquiry with Add lead." : "Leads given to you appear here."}
              action={
                narrowed && view !== "ALL" && !!s?.total ? (
                  <Button variant="outline" size="sm" onClick={() => show("ALL")}>
                    Show all leads
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="space-y-2 md:hidden">
                {t.rows.map((r) => (
                  <Link key={r.id} to={leadRoute(base)} params={{ id: String(r.id) }} className="surface-panel flex items-center gap-3 p-3 active:bg-muted/50">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-primary">{r.lead_no}</span>
                        <LeadStatusBadge status={r.status} />
                      </div>
                      <p className="truncate text-sm font-medium">{r.company_name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {r.contact_name} · <NameText>{r.area_name}</NameText> · {r.source}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {format(new Date(r.created_at), "dd MMM, h:mm a")} · CSM: {r.csm?.name ?? "not assigned"}
                      </p>
                      {r.next_follow_up && (
                        <p className={cn("text-xs", r.follow_up_due ? "font-semibold text-destructive" : "text-muted-foreground")}>Next follow-up {dayMonth(r.next_follow_up)}</p>
                      )}
                      <LateMark stages={r.late} />
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  </Link>
                ))}
              </div>
              {t.clearFilters}
              <div className="surface-panel hidden md:block">
                <ScrollTable label="Leads">
                  <table className="w-full min-w-[1040px] text-sm">
                    <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                      <tr>
                        {(["Lead No", "Added", "Company", "Contact", "Area", "From", "CSM", "Status", "Next follow-up"] as const).map((h) => (
                          <th key={h} className={th}>
                            {h}
                            {t.filter(h)}
                          </th>
                        ))}
                        <th className={th}>Age</th>
                      </tr>
                    </thead>
                    <tbody>
                      {t.rows.length === 0 && <NoMatch cols={10} />}
                      {t.rows.map((r) => {
                        const { className: openClass, ...row } = rowOpen(() => open(r.id));
                        return (
                          <tr key={r.id} {...row} className={cn("border-b last:border-0 hover:bg-muted/40", openClass)}>
                            <td className="whitespace-nowrap px-3 py-2 font-semibold text-primary">{r.lead_no}</td>
                            <td className="whitespace-nowrap px-3 py-2">
                              {format(new Date(r.created_at), "dd MMM yyyy")}
                              <span className="block text-xs text-muted-foreground">{format(new Date(r.created_at), "h:mm a")}</span>
                            </td>
                            <td className="max-w-[220px] px-3 py-2 font-medium">{r.company_name}</td>
                            <td className="px-3 py-2">
                              {r.contact_name}
                              <span className="block text-xs tabular-nums text-muted-foreground">{r.mobile}</span>
                            </td>
                            <td className="px-3 py-2"><NameText>{r.area_name}</NameText></td>
                            <td className="whitespace-nowrap px-3 py-2">{r.source}</td>
                            <td className="px-3 py-2">{r.csm?.name ?? <span className="text-muted-foreground">Not assigned</span>}</td>
                            <td className="space-y-1 px-3 py-2">
                              <LeadStatusBadge status={r.status} />
                              {r.order_no && <span className="block text-xs font-medium">{r.order_no}</span>}
                              {r.lost_reason && <span className="block text-xs text-muted-foreground">{r.lost_reason}</span>}
                            </td>
                            <td className={cn("whitespace-nowrap px-3 py-2 tabular-nums", r.follow_up_due && "font-semibold text-destructive")}>{r.next_follow_up ? dayMonth(r.next_follow_up) : "–"}</td>
                            <td className="px-3 py-2">
                              <span className="whitespace-nowrap tabular-nums">{spanText(r.age_hours)}</span>
                              <span className="block">
                                <LateMark stages={r.late} />
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </ScrollTable>
              </div>
            </>
          )}
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 text-sm">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <span>
                Page {page} of {pages}
              </span>
              <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          )}
        </div>
      )}
      {adding && (
        <LeadFormDialog
          onClose={() => setAdding(false)}
          onSaved={(l) => {
            setAdding(false);
            open(l.id);
          }}
        />
      )}
    </>
  );
}

const pct = (part: number, of: number) => (of ? `${Math.round((part / of) * 100)}%` : "–");

/** How long each step takes against its limit, and the results per CSM and per source. */
function LeadTimes({ s, csms }: { s: LeadSummary; csms: boolean }) {
  const tally = (title: string, description: string, first: string, rows: { key: string; name: string; total: number; open: number; late: number; converted: number; lost: number }[]) => (
    <section className="surface-panel p-4">
      <SectionHeading title={title} description={description} />
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No leads yet.</p>
      ) : (
        <ScrollTable label={title}>
          <table className="w-full min-w-[520px] text-sm">
            <thead className="border-b text-left text-xs text-muted-foreground">
              <tr>
                <th className={th}>{first}</th>
                {["Leads", "Open", "Late now", "Converted", "Lost", "Conversion"].map((h) => (
                  <th key={h} className={cn(th, "text-right")}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-b last:border-0 [&>td]:px-3 [&>td]:py-2 [&>td]:tabular-nums">
                  <td className="font-medium">{r.name}</td>
                  <td className="text-right">{r.total}</td>
                  <td className="text-right">{r.open}</td>
                  <td className={cn("text-right", r.late > 0 && "font-semibold text-destructive")}>{r.late}</td>
                  <td className="text-right">{r.converted}</td>
                  <td className="text-right">{r.lost}</td>
                  <td className="text-right font-semibold text-primary">{pct(r.converted, r.converted + r.lost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </section>
  );
  return (
    <div className="space-y-5">
      <section className="surface-panel p-4">
        <SectionHeading title="Time taken at each step" description="Average of the steps finished, in clock hours, nights and Sundays included. The Admin sets the limits in Settings." />
        <ScrollTable label="Time taken at each step">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="border-b text-left text-xs text-muted-foreground">
              <tr>
                <th className={th}>Step</th>
                {["Average", "Limit", "Finished", "Finished late"].map((h) => (
                  <th key={h} className={cn(th, "text-right")}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.stages.map((x) => (
                <tr key={x.key} className="border-b last:border-0 [&>td]:px-3 [&>td]:py-2 [&>td]:tabular-nums">
                  <td className="font-medium">{x.label}</td>
                  <td className={cn("text-right font-semibold", x.average_hours != null && x.average_hours > x.limit_hours ? "text-destructive" : "text-primary")}>{spanText(x.average_hours)}</td>
                  <td className="text-right">{spanText(x.limit_hours)}</td>
                  <td className="text-right">{x.done}</td>
                  <td className="text-right">
                    {x.done_late} ({pct(x.done_late, x.done)})
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </section>
      {csms && tally("By CSM", "Conversion is converted leads out of those closed.", "CSM", s.csms.map((c) => ({ ...c, key: String(c.id) })))}
      {tally("By source", "Which source brings leads that become orders.", "Lead from", s.sources.map((c) => ({ ...c, key: c.source, name: c.source })))}
    </div>
  );
}
