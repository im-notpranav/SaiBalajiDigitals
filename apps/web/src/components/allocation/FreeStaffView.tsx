import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  HardHat,
  Phone,
  Plus,
  Search,
  Truck,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { isViewOnly, useAuth } from "@/lib/auth-store";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { JobDialog } from "./JobDialog";
import { usePrefetchJobLookups } from "./jobLookups";
import {
  FIELD_ROLE_LABELS,
  addDays,
  fetchDailyBoard,
  todayIST,
  type DailyBoard,
  type FieldRole,
  type StaffBrief,
} from "@/api/allocation";

const ROLES: { role: FieldRole; icon: LucideIcon; tone: string }[] = [
  { role: "PASTER", icon: HardHat, tone: "bg-primary/10 text-primary" },
  { role: "HELPER", icon: Users, tone: "bg-info/10 text-info" },
  { role: "DRIVER", icon: Truck, tone: "bg-brand-orange/10 text-brand-orange" },
];

/**
 * The pasters, helpers and drivers with no job and no leave on one day, each one click from a new
 * job; or, for `allocated`, the ones with a job that day and what it is. It reads the Daily
 * Board's own data, so the pages always agree on who is free.
 */
export function FreeStaffView({ initialDate, allocated = false }: { initialDate?: string; allocated?: boolean }) {
  const title = allocated ? "Allocated Staff" : "Free Staff";
  const kind = allocated ? "allocated" : "free";
  // The Operations Head reads the managers' pages but books nothing (change list 2026-12-12 C).
  const canBook = !isViewOnly(useAuth().user?.role);
  const today = todayIST();
  const [date, setDate] = useState(initialDate ?? today);
  const [find, setFind] = useState("");
  const [bookFor, setBookFor] = useState<number | null>(null);
  usePrefetchJobLookups(canBook);
  const { data, isLoading, isPlaceholderData, error, refetch } = useQuery({
    queryKey: ["work-jobs", "board", date],
    queryFn: () => fetchDailyBoard(date),
    placeholderData: keepPreviousData,
  });

  const label = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  const word = find.trim().toLowerCase();

  return (
    <>
      <PageHeader
        title={title}
        description={`Pasters, helpers and drivers ${allocated ? "with a job, and what it is" : "with no job and no leave"}. ${date === today ? `Today · ${label}` : label}`}
        crumbs={[{ label: "Work Allocation" }, { label: title }]}
      />

      <div className="surface-panel mb-4 flex flex-wrap items-center gap-2 p-3">
        <Button
          variant="outline"
          size="icon"
          aria-label="Previous day"
          onClick={() => setDate(addDays(date, -1))}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </Button>
        <Input
          type="date"
          aria-label="Day"
          value={date}
          onChange={(e) => e.target.value && setDate(e.target.value)}
          className="w-auto min-w-0 flex-1 sm:w-44 sm:flex-none"
        />
        <Button
          variant="outline"
          size="icon"
          aria-label="Next day"
          onClick={() => setDate(addDays(date, 1))}
        >
          <ChevronRight className="h-4 w-4" aria-hidden />
        </Button>
        {date !== today && (
          <Button variant="ghost" onClick={() => setDate(today)}>
            Today
          </Button>
        )}
        <div className="relative w-full sm:ml-auto sm:w-60">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={find}
            onChange={(e) => setFind(e.target.value)}
            placeholder="Search a name"
            aria-label={`Search the ${kind} staff by name`}
            className="pl-9"
          />
        </div>
      </div>

      {isLoading ? (
        <LoadingState label="Loading who is free…" />
      ) : !data ? (
        <ErrorState title="Couldn't load who is free" error={error} onRetry={() => refetch()} />
      ) : (
        <div
          aria-busy={isPlaceholderData}
          className={cn(
            "grid items-start gap-4 transition-opacity duration-150 lg:grid-cols-3",
            isPlaceholderData && "pointer-events-none opacity-60",
          )}
        >
          {ROLES.map(({ role, icon: Icon, tone }) => {
            const people: (StaffBrief & { jobs?: DailyBoard["busy"][number]["jobs"] })[] = allocated
              ? data.busy.filter((p) => p.role === role)
              : data.free[role];
            const shown = people.filter((p) => p.name.toLowerCase().includes(word));
            const plural = `${FIELD_ROLE_LABELS[role]}s`;
            return (
              <section
                key={role}
                className="surface-panel p-4"
                aria-label={`${kind} ${plural.toLowerCase()}`}
              >
                <div className="mb-3 flex items-center gap-3">
                  <span
                    className={cn("flex h-10 w-10 items-center justify-center rounded-xl", tone)}
                  >
                    <Icon className="h-5 w-5" aria-hidden />
                  </span>
                  <h2 className="flex-1 font-semibold">{plural}</h2>
                  <span className="text-2xl font-bold tabular-nums">{people.length}</span>
                </div>
                {shown.length === 0 ? (
                  <p className="py-3 text-sm text-muted-foreground">
                    {people.length === 0
                      ? `No ${kind} ${plural.toLowerCase()} on this day.`
                      : `No one by that name is ${kind}.`}
                  </p>
                ) : (
                  <ul className="divide-y">
                    {shown.map((p) => (
                      <li key={p.id} className="flex min-h-12 items-center gap-2 py-1.5">
                        <span className="min-w-0 flex-1 text-sm font-medium">
                          <span className="block truncate">{p.name}</span>
                          {p.jobs?.map((j) => {
                            const job = data.jobs.find((x) => x.id === j.job_id);
                            const text = [j.label, job?.area?.name, job?.work_details].filter(Boolean).join(" · ");
                            return (
                              <span key={j.job_id} className="block truncate text-xs font-normal text-muted-foreground" title={text}>
                                {text}
                              </span>
                            );
                          })}
                        </span>
                        {p.phone && (
                          <Button
                            asChild
                            size="icon"
                            variant="ghost"
                            className="h-9 w-9 text-primary"
                          >
                            <a href={`tel:${p.phone}`} aria-label={`Call ${p.name}`}>
                              <Phone className="h-4 w-4" aria-hidden />
                            </a>
                          </Button>
                        )}
                        {canBook && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setBookFor(p.id)}
                            aria-label={`New job for ${p.name}`}
                          >
                            <Plus className="mr-1 h-3.5 w-3.5" aria-hidden /> Job
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}

      {canBook && (
        <JobDialog
          open={bookFor != null}
          defaultDate={date}
          defaultMemberIds={bookFor != null ? [bookFor] : undefined}
          onClose={() => setBookFor(null)}
        />
      )}
    </>
  );
}
