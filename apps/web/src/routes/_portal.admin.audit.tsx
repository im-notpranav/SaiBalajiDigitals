import { useTableTools } from "@/components/common/TableTools";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Search, Filter, ShieldCheck } from "lucide-react";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { formatDistanceToNow, isAfter, subDays, subMonths } from "date-fns";
import { PageHeader } from "@/components/layout/PageHeader";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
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
import { useQuery } from "@tanstack/react-query";
import { fetchAuditLog } from "@/api/dashboard";

export const Route = createFileRoute("/_portal/admin/audit")({
  head: () => ({ meta: [{ title: "Audit Log — SBD CRM" }] }),
  component: AuditPage,
});

function AuditPage() {
  const [q, setQ] = useState("");
  const [action, setAction] = useState("all");
  const [userFilter, setUserFilter] = useState("all");
  const [dateRange, setDateRange] = useState("all");

  const { data: auditData, isLoading, error, refetch } = useQuery({
    queryKey: ["audit", 1, 100],
    queryFn: () => fetchAuditLog(1, 100),
  });

  const logs = auditData?.logs || [];
  // Filter dropdowns list their choices A–Z, like every other name list in the app.
  const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });
  const actions = useMemo(() => (Array.from(new Set(logs.map((a: any) => a.action))).filter(Boolean) as string[]).sort(byName), [logs]);
  const users = useMemo(() => (Array.from(new Set(logs.map((a: any) => a.user_name || String(a.changed_by)))).filter(Boolean) as string[]).sort(byName), [logs]);

  const filtered = logs.filter((a: any) => {
    // Action filter
    if (action !== "all" && a.action !== action) return false;
    
    // User filter
    const actor = a.user_name || String(a.changed_by);
    if (userFilter !== "all" && actor !== userFilter) return false;
    
    // Date filter
    if (dateRange !== "all") {
      const logDate = new Date(a.changed_at);
      if (dateRange === "7d" && !isAfter(logDate, subDays(new Date(), 7))) return false;
      if (dateRange === "30d" && !isAfter(logDate, subDays(new Date(), 30))) return false;
      if (dateRange === "1m" && !isAfter(logDate, subMonths(new Date(), 1))) return false;
    }
    
    // Search filter
    const searchString = `${a.user_name || ""} ${a.changed_by} ${a.order_no || a.record_id} ${a.table_name}`.toLowerCase();
    if (q && !searchString.includes(q.toLowerCase())) return false;
    
    return true;
  });
  const t = useTableTools<any>(filtered, {
    When: { date: (a) => a.changed_at },
    Actor: (a) => a.user_name || `User ID: ${a.changed_by}`,
    Action: (a) => a.action,
    Target: (a) => String(a.order_no || a.record_id),
    Detail: (a) => a.table_name,
  });

  return (
    <>
      <PageHeader
        title="Audit Log Viewer"
        description="Who changed what, and when."
        crumbs={[{ label: "Reports" }, { label: "Audit Logs" }]}
      />

      <div className="surface-panel mb-4 flex flex-wrap items-center gap-3 p-3">
        <div className="relative w-full min-w-0 sm:w-auto sm:flex-1 sm:min-w-[240px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search audit logs" placeholder="Search by user, order, or detail" className="pl-9" />
        </div>
        <Select value={action} onValueChange={setAction}>
          <SelectTrigger aria-label="Filter by action" className="w-[calc(50%-0.375rem)] sm:w-[180px]">
            <Filter className="mr-2 h-3.5 w-3.5" />
            <SelectValue placeholder="Action" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All actions</SelectItem>
            {actions.map((a: any) => (
              <SelectItem key={a} value={a}>{a}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={userFilter} onValueChange={setUserFilter}>
          <SelectTrigger aria-label="Filter by user" className="w-[calc(50%-0.375rem)] sm:w-[180px]">
            <Filter className="mr-2 h-3.5 w-3.5" />
            <SelectValue placeholder="User" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All users</SelectItem>
            {users.map((u: any) => (
              <SelectItem key={u} value={u}>{u}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={dateRange} onValueChange={setDateRange}>
          <SelectTrigger aria-label="Filter by date" className="w-[calc(50%-0.375rem)] sm:w-[180px]">
            <Filter className="mr-2 h-3.5 w-3.5" />
            <SelectValue placeholder="Date range" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All time</SelectItem>
            <SelectItem value="7d">Last 7 days</SelectItem>
            <SelectItem value="30d">Last 30 days</SelectItem>
          </SelectContent>
        </Select>
        {t.clearFilters}
        <div className="ml-auto text-xs text-muted-foreground">{t.rows.length} entries</div>
      </div>

      <div className="surface-panel overflow-hidden">
        {isLoading ? (
          <LoadingState bare label="Loading audit logs…" />
        ) : error && !auditData ? (
          <ErrorState bare title="Couldn't load the audit log" error={error} onRetry={() => refetch()} />
        ) : filtered.length === 0 ? (
          <EmptyState
            bare
            icon={ShieldCheck}
            title={logs.length === 0 ? "No audit entries yet" : "No entries match these filters"}
            description={logs.length === 0 ? undefined : "Clear the search or widen the date range."}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead>When{t.filter("When")}</TableHead>
                <TableHead>Actor{t.filter("Actor")}</TableHead>
                <TableHead>Action{t.filter("Action")}</TableHead>
                <TableHead>Target{t.filter("Target")}</TableHead>
                <TableHead>Detail{t.filter("Detail")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {t.rows.map((a: any) => (
                <TableRow key={a.id}>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground" title={new Date(a.changed_at).toLocaleString("en-IN")}>
                    {formatDistanceToNow(new Date(a.changed_at), { addSuffix: true })}
                  </TableCell>
                  <TableCell>
                    <div className="font-semibold">{a.user_name || `User ID: ${a.changed_by}`}</div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="font-mono text-xs">{a.action}</Badge>
                  </TableCell>
                  <TableCell className="font-mono text-xs text-primary">{a.order_no || a.record_id}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{a.table_name} table was updated.</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </>
  );
}
