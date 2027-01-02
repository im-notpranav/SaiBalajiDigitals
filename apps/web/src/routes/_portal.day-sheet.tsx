import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, MessageCircle } from "lucide-react";
import { fetchDaySheet, fetchSheetPeople, type Sheet } from "@/api/daySheets";
import { DAY_RE, longDay, shift, todayIst } from "@/components/day-sheet/days";
import { GiveJobButton } from "@/components/day-sheet/GiveJobButton";
import { GroupsDialog } from "@/components/day-sheet/GroupsDialog";
import { JobDialog, type JobForm } from "@/components/day-sheet/JobDialog";
import { JobsGiven } from "@/components/day-sheet/JobsGiven";
import { RepeatingJobs } from "@/components/day-sheet/RepeatingJobs";
import { SheetTable } from "@/components/day-sheet/SheetTable";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isOverseer, useAuth, type UserRole } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";

export const Route = createFileRoute("/_portal/day-sheet")({
  head: () => ({ meta: [{ title: "Day Sheet — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): { day?: string; user?: number } => ({
    day: typeof s.day === "string" && DAY_RE.test(s.day) ? s.day : undefined,
    user: Number.isInteger(Number(s.user)) && Number(s.user) > 0 ? Number(s.user) : undefined,
  }),
  component: DaySheetPage,
});

const VIEW_ALL = new Set(["ADMIN", "OPERATION_MANAGER", "OPERATIONS_HEAD", "BRANCH_MANAGER"]);

/**
 * One person's day, for every employee (owner, 2026-12-25): the work given to them that day, what
 * is still unfinished from before, and the jobs they add or are given. They write a remark beside
 * each, and complete or delete their custom jobs (owner, 2027-01-02). The Operations Head and a
 * Branch Manager keep no sheet of their own: they open on the first person of the list.
 */
function DaySheetPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const day = search.day ?? todayIst();
  const viewAll = VIEW_ALL.has(user?.role ?? "");
  const overseer = isOverseer(user?.role);
  const isAdmin = user?.role === "ADMIN";
  const gives = isAdmin || user?.role === "ACCOUNTS";
  const [groups, setGroups] = useState(false);
  const set = (next: { day?: string; user?: number }) => navigate({ search: { ...search, ...next }, replace: true });

  const people = useQuery({ queryKey: ["day-sheets", "people", day], queryFn: () => fetchSheetPeople(day), enabled: viewAll });
  const who = viewAll ? (search.user ?? (overseer ? people.data?.people[0]?.id : undefined)) : undefined;
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["day-sheets", who ?? "me", day], queryFn: () => fetchDaySheet(day, who), enabled: !overseer || !!who });

  return (
    <>
      <PageHeader
        title={viewAll ? "Day Sheets" : "My Day Sheet"}
        description={
          viewAll
            ? "Pick an employee to see their work for a day, and what is still unfinished from before."
            : "Your work for the day, and what is still unfinished from before. Add your own jobs too."
        }
        crumbs={[{ label: "Day Sheet" }]}
        actions={
          gives && (
            <>
              {/* Looking at someone's sheet, the job is for them to begin with. */}
              <GiveJobButton key={who ?? "me"} to={who ? [who] : []} day={day} />
              {isAdmin && <Button variant="outline" onClick={() => setGroups(true)}><MessageCircle aria-hidden /> WhatsApp Groups</Button>}
            </>
          )
        }
      />
      <div className="surface-panel mb-3 flex flex-wrap items-center gap-2 p-2.5">
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" aria-label="Day before" onClick={() => set({ day: shift(day, -1) })}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Input type="date" aria-label="Date" value={day} max={todayIst()} onChange={(e) => DAY_RE.test(e.target.value) && set({ day: e.target.value })} className="w-36" />
          <Button variant="outline" size="icon" aria-label="Next day" disabled={day >= todayIst()} onClick={() => set({ day: shift(day, 1) })}>
            <ChevronRight className="h-4 w-4" />
          </Button>
          {day !== todayIst() && (
            <Button variant="ghost" size="sm" onClick={() => set({ day: undefined })}>
              Today
            </Button>
          )}
        </div>
        {viewAll && (
          <Select value={who ? String(who) : overseer ? "" : "me"} onValueChange={(v) => set({ user: v === "me" ? undefined : Number(v) })}>
            <SelectTrigger aria-label="Employee" className="w-full sm:w-72"><SelectValue placeholder="Pick an employee" /></SelectTrigger>
            <SelectContent>
              {!overseer && <SelectItem value="me">Me</SelectItem>}
              {(people.data?.people ?? []).filter((p) => p.id !== user?.id).map((p) => (
                <SelectItem key={p.id} value={String(p.id)}>
                  {p.name} · {roleLabel(p.role)}
                  {p.entries ? ` (${p.entries} custom)` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <p className="text-sm text-muted-foreground sm:ml-auto">{longDay(day)}</p>
      </div>

      {overseer && !who ? (
        people.isLoading ? <LoadingState /> : people.error ? <ErrorState error={people.error} onRetry={() => people.refetch()} /> : <EmptyState title="No one here keeps a day sheet yet" />
      ) : isLoading ? (
        <LoadingState />
      ) : error || !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : (
        <SheetView key={`${data.person.id}-${data.day}`} sheet={data} role={(user?.role ?? "CSM") as UserRole} />
      )}
      {(gives || overseer) && <JobsGiven canWithdraw={gives} onChanged={() => qc.invalidateQueries({ queryKey: ["day-sheets"] })} />}
      {groups && <GroupsDialog onClose={() => setGroups(false)} />}
    </>
  );
}

function SheetView({ sheet, role }: { sheet: Sheet; role: UserRole }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<JobForm | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["day-sheets"] });
  return (
    <>
      <SheetTable sheet={sheet} role={role} onEdit={(entry) => setForm(entry ? { entry } : {})} />
      {(sheet.can_edit || sheet.monthly.length > 0) && (
        <RepeatingJobs jobs={sheet.monthly} canEdit={sheet.can_edit} onAdd={() => setForm({ repeat: true })} onEdit={(repeating) => setForm({ repeating })} onChanged={refresh} />
      )}
      {form && <JobDialog form={form} day={sheet.day} onClose={() => setForm(null)} onSaved={() => { setForm(null); void refresh(); }} />}
    </>
  );
}
