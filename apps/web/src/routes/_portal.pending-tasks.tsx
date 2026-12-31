import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { differenceInCalendarDays, format } from "date-fns";
import {
  AlarmClock, Banknote, Building2, CalendarDays, Camera, CheckCircle2, ChevronDown, ChevronRight, ClipboardCheck, ClipboardList, Clock, FileText,
  Hammer, IndianRupee, KeyRound, Landmark, LogOut, MapPin, MessageSquareText, MessagesSquare, Palette, PhoneCall, Printer, ReceiptIndianRupee, RefreshCw, Tag, Truck, Users, Wallet, type LucideIcon,
} from "lucide-react";
import { ClientName } from "@/components/common/ClientName";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { usePendingTasks, type PendingGroup, type PendingTask } from "@/api/pendingTasks";
import { useHrefRow } from "@/hooks/useHrefRow";
import { roleHome, useAuth, type UserRole } from "@/lib/auth-store";
import { destinationFor } from "@/lib/use-order-nav";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_portal/pending-tasks")({
  // The open kind is in the address, so Back from a task returns to it.
  validateSearch: (s: Record<string, unknown>): { kind?: string } => (typeof s.kind === "string" && s.kind ? { kind: s.kind } : {}),
  head: () => ({ meta: [{ title: "Pending Tasks — SBD BMS" }] }),
  component: PendingTasksPage,
});

/** The task's own page; the group's page when this role has none for it. */
const hrefOf = (role: UserRole, group: PendingGroup, task: PendingTask) => {
  if (task.to) return task.to;
  const href = task.link && destinationFor(role, task.link);
  return href && href !== roleHome[role] ? href : group.to;
};

/** A picture for each kind, so it is known at a glance. The rest are approvals. */
const ICON: Record<string, LucideIcon> = {
  payments_back: MessageSquareText, photos: Camera, bill_to_ask: ReceiptIndianRupee, bills_overdue: AlarmClock, recces: MapPin, leave_cover: Users, leave_refused: Users,
  leads: PhoneCall, client_requests: MessageSquareText, client_access: KeyRound, my_lines: Printer, to_assign: Printer, ready_stores: Truck, leave: CalendarDays,
  overtime: Clock, custom_jobs: Hammer, missed_logouts: LogOut, general_expenses: Wallet, bill_requests: ReceiptIndianRupee, credit_notes: FileText, payment_claims: Banknote,
  to_collect: IndianRupee, to_pay: IndianRupee, jobs: Truck, installs: Hammer, bills: ReceiptIndianRupee, designs: Palette, amounts: IndianRupee, redos: RefreshCw, rate_cards: Tag,
  low_rates: Tag, lump_sums: ClipboardList, payments: Wallet, csm_days: CalendarDays, csm_leave: CalendarDays, names: Building2, locations: MapPin, chat_groups: MessagesSquare,
  banks: Landmark, missing_standard: Tag, missing_production: Tag,
};
const iconOf = (key: string) => ICON[key] ?? ClipboardCheck;

/**
 * What this person has to do (owner, 2026-12-29 and 2026-12-30): the number of tasks, then one line
 * for each kind of work. A click on a line opens its tasks. It never alerts anyone, and it empties
 * as the work is done.
 */
function PendingTasksPage() {
  const role = useAuth().user?.role;
  const { kind } = Route.useSearch();
  const navigate = useNavigate();
  const { data, isPending, error, refetch } = usePendingTasks();
  if (!role) return null;
  const toggle = (key: string) => navigate({ to: "/pending-tasks", search: key === kind ? {} : { kind: key }, replace: true, resetScroll: false });

  return (
    <>
      <PageHeader title="Pending Tasks" crumbs={[{ label: "Pending Tasks" }]} />
      {isPending ? (
        <LoadingState />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !data.groups.length ? (
        <EmptyState icon={CheckCircle2} title="No pending tasks" description="You have finished everything." />
      ) : (
        <div className="grid max-w-4xl gap-3">
          <div className="surface-panel flex items-center gap-4 p-4">
            <span className="flex h-14 min-w-14 items-center justify-center rounded-2xl bg-brand-orange/15 px-3 text-3xl font-bold tabular-nums text-orange-600 dark:text-brand-orange">{data.total}</span>
            <div className="min-w-0">
              <p className="text-lg font-semibold leading-snug">{data.total === 1 ? "Task to do" : "Tasks to do"}</p>
              {data.groups.length > 1 && <p className="text-sm text-muted-foreground">Click a line to see its tasks.</p>}
            </div>
          </div>
          {data.groups.map((g) => (
            // With one kind only there is nothing to choose, so its tasks show at once.
            <Kind key={g.key} group={g} role={role} open={data.groups.length === 1 || g.key === kind} onToggle={() => toggle(g.key)} />
          ))}
        </div>
      )}
    </>
  );
}

function Kind({ group: g, role, open, onToggle }: { group: PendingGroup; role: UserRole; open: boolean; onToggle: () => void }) {
  const rowLink = useHrefRow();
  const Icon = iconOf(g.key);
  const [to = "/", query] = g.to.split("?");
  return (
    <section className={cn("surface-panel overflow-hidden", open && "border-primary/60")}>
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`tasks-${g.key}`}
          onClick={onToggle}
          className="flex w-full items-center gap-3 p-3 text-left transition-colors hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:p-4"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Icon className="h-5 w-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold leading-snug">{g.label}</span>
            <span className="block text-pretty text-sm font-normal text-muted-foreground">{g.todo}</span>
          </span>
          <span className="text-2xl font-bold tabular-nums text-orange-600 dark:text-brand-orange">{g.count}</span>
          <ChevronDown className={cn("h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-150", open && "rotate-180")} aria-hidden />
        </button>
      </h2>
      {open && (
        <div id={`tasks-${g.key}`} className="border-t px-2 pb-2 sm:px-3">
          <ul className="divide-y">
            {g.tasks.map((t) => {
              const { className, ...link } = rowLink(hrefOf(role, g, t));
              return (
                <li key={t.id} data-row="" {...link} className={cn("flex min-h-12 items-center gap-3 px-2 py-2.5 text-sm transition-colors hover:bg-primary/5", className)}>
                  <div className="min-w-0 flex-1">
                    <span className="font-medium">{t.title}</span>
                    {t.client && t.client !== t.title && <span className="ml-2 text-muted-foreground"><ClientName name={t.client} /></span>}
                    {t.detail && <div className="line-clamp-2 break-words text-xs text-muted-foreground">{t.detail}</div>}
                  </div>
                  {t.since && <Waited since={t.since} />}
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                </li>
              );
            })}
          </ul>
          {g.count > g.tasks.length && (
            <Button asChild variant="outline" size="sm" className="mx-2 my-2">
              <Link {...({ to, search: Object.fromEntries(new URLSearchParams(query)) } as { to: string })}>See all {g.count}</Link>
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/** How long a task has waited; orange once it is over a week. */
function Waited({ since }: { since: string }) {
  const days = Math.max(0, differenceInCalendarDays(new Date(), new Date(since)));
  return (
    <span
      title={format(new Date(since), "dd MMM yyyy, HH:mm")}
      className={cn("whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums", days > 7 ? "bg-brand-orange/25 text-orange-800 dark:text-orange-200" : "bg-muted text-muted-foreground")}
    >
      {days < 1 ? "Today" : `${days} ${days === 1 ? "day" : "days"}`}
      {days > 0 && <span className="sr-only"> waiting</span>}
    </span>
  );
}
