import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, UserPlus } from "lucide-react";
import { fetchDaySheet, fetchSheetPeople, type Sheet, type SheetPerson } from "@/api/daySheets";
import { DAY_RE, longDay, shift, todayIst } from "@/components/day-sheet/days";
import { JobDialog, type JobForm } from "@/components/day-sheet/JobDialog";
import { JobsGiven } from "@/components/day-sheet/JobsGiven";
import { RepeatingJobs } from "@/components/day-sheet/RepeatingJobs";
import { SheetList } from "@/components/day-sheet/SheetList";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isViewOnly, seesAsAdmin, useAuth, type UserRole } from "@/lib/auth-store";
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
 * is still unfinished from before, and the jobs they add or the Admin gives them. They write a remark
 * beside each, and complete or delete it on their own sheet.
 */
function DaySheetPage() {
  const { user } = useAuth();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const day = search.day ?? todayIst();
  const viewAll = VIEW_ALL.has(user?.role ?? "");
  const who = viewAll ? search.user : undefined;
  const set = (next: { day?: string; user?: number }) => navigate({ search: { ...search, ...next }, replace: true });

  const people = useQuery({ queryKey: ["day-sheets", "people", day], queryFn: () => fetchSheetPeople(day), enabled: viewAll });
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["day-sheets", who ?? "me", day], queryFn: () => fetchDaySheet(day, who) });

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
          <Select value={who ? String(who) : "me"} onValueChange={(v) => set({ user: v === "me" ? undefined : Number(v) })}>
            <SelectTrigger aria-label="Employee" className="w-full sm:w-72"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="me">Me</SelectItem>
              {(people.data?.people ?? []).filter((p) => p.id !== user?.id).map((p) => (
                <SelectItem key={p.id} value={String(p.id)}>
                  {p.name} · {roleLabel(p.role)}
                  {p.entries ? ` (${p.entries} manual)` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <p className="text-sm text-muted-foreground sm:ml-auto">{longDay(day)}</p>
      </div>

      {isLoading ? (
        <LoadingState />
      ) : error || !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : (
        <SheetView key={`${data.person.id}-${data.day}`} sheet={isViewOnly(user?.role) ? { ...data, can_edit: false } : data} role={(user?.role ?? "CSM") as UserRole} people={people.data?.people ?? []} />
      )}
    </>
  );
}

function SheetView({ sheet, role, people }: { sheet: Sheet; role: UserRole; people: SheetPerson[] }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<JobForm | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["day-sheets"] });
  const isAdmin = role === "ADMIN";
  return (
    <>
      <SheetList
        sheet={sheet}
        role={role}
        onEdit={(entry) => setForm(entry ? { entry } : {})}
        buttons={
          isAdmin && (
            // Looking at someone's sheet, the job is for them to begin with.
            <Button size="sm" variant={sheet.can_edit ? "outline" : "default"} onClick={() => setForm({ give: !sheet.can_edit && people.some((p) => p.id === sheet.person.id && p.can_be_given) ? [sheet.person.id] : [] })}>
              <UserPlus aria-hidden /> Give a Job
            </Button>
          )
        }
      />
      {(sheet.can_edit || sheet.monthly.length > 0) && (
        <RepeatingJobs jobs={sheet.monthly} canEdit={sheet.can_edit} onAdd={() => setForm({ repeat: true })} onEdit={(repeating) => setForm({ repeating })} onChanged={refresh} />
      )}
      {seesAsAdmin(role) && <JobsGiven canWithdraw={isAdmin} onChanged={refresh} />}
      {form && <JobDialog form={form} people={people} day={sheet.day} onClose={() => setForm(null)} onSaved={() => { setForm(null); void refresh(); }} />}
    </>
  );
}
