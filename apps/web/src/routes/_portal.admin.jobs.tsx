import { useAddLink } from "@/hooks/useLinkParam";
import { ClientName } from "@/components/common/ClientName";
import { useTableTools } from "@/components/common/TableTools";
import { rowOpen } from "@/hooks/useRowLink";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/layout/PageHeader";
import { TableStateRow } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CustomJobQueue } from "@/components/allocation/CustomJobs";
import { JobDialog } from "@/components/allocation/JobDialog";
import { usePrefetchJobLookups } from "@/components/allocation/jobLookups";
import { useFy } from "@/lib/fy";
import { JobStatusMenu, LocalityTag, teamLine } from "@/components/allocation/JobBits";
import { isViewOnly, useAuth } from "@/lib/auth-store";
import {
  JOB_EDITABLE,
  JOB_STATUS_LABELS,
  addDays,
  fetchWorkJobs,
  formatJobDates,
  jobPlace,
  todayIST,
  type WorkJob,
  type WorkJobStatus,
} from "@/api/allocation";

const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

export const Route = createFileRoute("/_portal/admin/jobs")({
  head: () => ({ meta: [{ title: "Field Jobs — SBD BMS" }] }),
  validateSearch: (search: Record<string, unknown>): { status?: WorkJobStatus; from?: string; to?: string } => ({
    status: Object.keys(JOB_STATUS_LABELS).includes(String(search.status))
      ? (search.status as WorkJobStatus)
      : undefined,
    from: isDay(search.from) ? search.from : undefined,
    to: isDay(search.to) ? search.to : undefined,
  }),
  component: JobsPage,
});

const OPEN = "ASSIGNED,STARTED,HOLD";
const ALL = "__all__";

/** Every field job in a date window: the Operation Manager's replacement for the Task Log sheet. */
function JobsPage() {
  const viewOnly = isViewOnly(useAuth().user?.role);
  const today = todayIST();
  const linked = Route.useSearch();
  // In an earlier financial year (top bar), the whole of that year; else around today.
  const fy = useFy();
  const [from, setFrom] = useState(linked.from ?? (fy.isCurrent ? addDays(today, -7) : fy.from));
  const [to, setTo] = useState(linked.to ?? (fy.isCurrent ? addDays(today, 14) : fy.to));
  const [status, setStatus] = useState<string>(linked.status ?? OPEN);
  const [locality, setLocality] = useState(ALL);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [dialog, setDialog] = useState<{ job: WorkJob | null } | null>(null);
  useAddLink("job", !viewOnly, () => setDialog({ job: null }));

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const filters = {
    from,
    to,
    status: status === ALL ? undefined : status,
    locality: locality === ALL ? undefined : locality,
    q: debouncedQ || undefined,
  };
  usePrefetchJobLookups();
  const { data, isLoading, isPlaceholderData, error, refetch } = useQuery({
    queryKey: ["work-jobs", "list", filters],
    queryFn: () => fetchWorkJobs(filters),
    // Typing a search or changing a filter keeps the last rows, dimmed, until the new ones
    // arrive, instead of collapsing the table to a loader on every keystroke.
    placeholderData: keepPreviousData,
  });
  const jobs = data?.jobs ?? [];
  const t = useTableTools(jobs, {
    Order: (j) => j.order?.order_no ?? j.custom_name ?? "No order",
    Dates: { date: (j) => j.start_date },
    CSM: (j) => j.csm?.name ?? "",
    Client: (j) => j.order?.client_name ?? "",
    Area: (j) => jobPlace(j) ?? "Not set",
    Team: (j) => [...(j.sub_vendor ? [j.sub_vendor.name] : []), ...j.members.map((m) => m.name)],
    Status: (j) => JOB_STATUS_LABELS[j.status],
  });

  return (
    <>
      <PageHeader
        title="Field Jobs"
        description="Assign installation work to field teams."
        crumbs={[{ label: "Work Allocation" }, { label: "Field Jobs" }]}
        actions={
          !viewOnly && (
            <Button className="rounded-xl" onClick={() => setDialog({ job: null })}>
              <Plus className="mr-2 h-4 w-4" /> New job
            </Button>
          )
        }
      />

      {!viewOnly && <CustomJobQueue />}
      <div className="surface-panel mb-4 grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] lg:items-end">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search jobs"
            placeholder="Order no, client, store or work"
            className="pl-9"
          />
        </div>
        <label className="grid gap-1 text-xs text-muted-foreground">
          From
          <Input
            type="date"
            value={from}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
            className="lg:w-40"
          />
        </label>
        <label className="grid gap-1 text-xs text-muted-foreground">
          To
          <Input
            type="date"
            value={to}
            min={from}
            onChange={(e) => e.target.value && setTo(e.target.value)}
            className="lg:w-40"
          />
        </label>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="lg:w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={OPEN}>Open jobs</SelectItem>
            <SelectItem value={ALL}>All statuses</SelectItem>
            {(Object.keys(JOB_STATUS_LABELS) as WorkJobStatus[]).map((s) => (
              <SelectItem key={s} value={s}>
                {JOB_STATUS_LABELS[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={locality} onValueChange={setLocality}>
          <SelectTrigger className="lg:w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All locations</SelectItem>
            <SelectItem value="LOCAL">Base City</SelectItem>
            <SelectItem value="NON_LOCAL">Out of Base City</SelectItem>
            <SelectItem value="NOT_SET">Not set</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="mb-2 empty:hidden">{t.clearFilters}</div>
      <div
        aria-busy={isPlaceholderData}
        className={cn(
          "surface-panel overflow-x-auto transition-opacity duration-150",
          isPlaceholderData && "pointer-events-none opacity-60",
        )}
      >
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead>Order{t.filter("Order")} CSM{t.filter("CSM")}</TableHead>
              <TableHead>Dates{t.filter("Dates")}</TableHead>
              <TableHead>Client / work{t.filter("Client")}</TableHead>
              <TableHead>Area{t.filter("Area")}</TableHead>
              <TableHead>Team{t.filter("Team")}</TableHead>
              <TableHead>Status{t.filter("Status")}</TableHead>
              <TableHead className="text-right">Edit</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading || (error && !data) || t.rows.length === 0 ? (
              <TableStateRow
                colSpan={7}
                loading={isLoading}
                error={error && !data ? error : undefined}
                onRetry={() => refetch()}
                empty={{ title: t.narrowed ? "Nothing matches. Clear a filter." : viewOnly ? "No jobs in this window." : "No jobs in this window. Use “New job” to assign one." }}
              />
            ) : (
              t.rows.map((j) => (
                <TableRow key={j.id} data-focus={j.id} {...(!viewOnly && JOB_EDITABLE.includes(j.status) ? rowOpen(() => setDialog({ job: j })) : { className: j.status === "CANCELLED" ? "opacity-60" : "" })}>
                  <TableCell>
                    <div className="whitespace-nowrap font-mono font-semibold">
                      {j.order?.order_no ?? j.custom_name ?? "No order"}
                    </div>
                    {j.order && (
                      <div
                        className="max-w-[12rem] truncate text-xs text-muted-foreground"
                      >
                        <ClientName name={j.order.client_name} />
                      </div>
                    )}
                    {j.csm && (
                      <div className="max-w-[12rem] truncate text-xs text-muted-foreground">
                        CSM: {j.csm.name}
                      </div>
                    )}
                    {j.label !== (j.order?.order_no ?? j.custom_name) && (
                      <div className="whitespace-nowrap font-mono text-[11px] text-muted-foreground">{j.label}</div>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div>{formatJobDates(j.start_date, j.end_date)}</div>
                    <div className="text-xs text-muted-foreground">
                      {j.days} day{j.days === 1 ? "" : "s"}
                      {j.allow_double_booking ? " · 2nd job" : ""}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-[16rem]">
                    <div className="line-clamp-2 text-sm">
                      {j.work_details ?? <span className="text-muted-foreground">To follow</span>}
                    </div>
                    {j.stores.length > 0 && (
                      <div className="text-xs text-muted-foreground">
                        {j.stores.length} store{j.stores.length === 1 ? "" : "s"}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5 whitespace-nowrap">
                      {jobPlace(j) ?? <span className="text-muted-foreground">Not set</span>}{" "}
                      <LocalityTag locality={j.locality} />
                    </div>
                  </TableCell>
                  <TableCell className="max-w-[14rem] text-sm">
                    <div
                      className={cn("line-clamp-2", j.members.length === 0 && !j.sub_vendor && "text-muted-foreground")}
                    >
                      {teamLine(j)}
                    </div>
                  </TableCell>
                  <TableCell>
                    <JobStatusMenu job={j} />
                    {j.status === "COMPLETED" && j.completed_by && (
                      <div
                        className="mt-1 max-w-[10rem] truncate text-xs text-muted-foreground"
                        title={j.completion_note ?? undefined}
                      >
                        Done by {j.completed_by.name}
                      </div>
                    )}
                    {j.status === "STARTED" && j.started_by && (
                      <div className="mt-1 max-w-[10rem] truncate text-xs text-muted-foreground">
                        Started by {j.started_by.name}
                      </div>
                    )}
                    {j.cancel_reason && (
                      <div
                        className="mt-1 max-w-[10rem] truncate text-xs text-muted-foreground"
                        title={j.cancel_reason}
                      >
                        {j.cancel_reason}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {!viewOnly && (
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit the job${j.order ? ` on ${j.order.order_no}` : ""}`}
                        disabled={!JOB_EDITABLE.includes(j.status)}
                        onClick={() => setDialog({ job: j })}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      {jobs.length >= 500 && (
        <p className="mt-2 text-xs text-muted-foreground">
          Showing the first 500 jobs. Narrow the dates or filters to see the rest.
        </p>
      )}

      <JobDialog open={!!dialog} job={dialog?.job} onClose={() => setDialog(null)} />
    </>
  );
}
