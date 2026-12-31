import { useEffect, useRef } from "react";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { differenceInCalendarDays, format } from "date-fns";
import {
  AlarmClock, Banknote, Building2, CalendarDays, Camera, CheckCircle2, ClipboardCheck, ClipboardList, Clock, FileText,
  Hammer, IndianRupee, KeyRound, Landmark, LogOut, MapPin, MessageSquareText, MessagesSquare, Palette, PhoneCall, Printer, ReceiptIndianRupee, RefreshCw, Tag, Truck, Users, Wallet, type LucideIcon,
} from "lucide-react";
import { ClientName } from "@/components/common/ClientName";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { usePendingTasks, type PendingGroup, type PendingTask } from "@/api/pendingTasks";
import { focusPage } from "@/hooks/useKeyboardNav";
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

/** An address with its search, as a Link takes it. */
function useLinkTo() {
  const router = useRouter();
  return (href: string) => {
    const [to = "/", query] = href.split("?");
    return { to, search: query ? router.options.parseSearch!(`?${query}`) : {} } as { to: string };
  };
}

const CARD =
  "surface-panel flex min-w-0 flex-col transition-[border-color,box-shadow] duration-150 hover:border-primary/60 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const NUMBER = "font-bold tabular-nums text-orange-600 dark:text-brand-orange";

/**
 * What this person has to do (owner, 2026-12-29 and 2026-12-30): the number of tasks, then a grid
 * with one box for each kind of work (owner, 2027-01-01). A click on a box opens its tasks, also as
 * a grid. It never alerts anyone, and it empties as the work is done.
 */
function PendingTasksPage() {
  const role = useAuth().user?.role;
  const { kind } = Route.useSearch();
  const { data, isPending, error, refetch } = usePendingTasks();

  // Only the search changes, so the focus is moved here: to the opened tasks, and back to the box left.
  const before = useRef(kind);
  useEffect(() => {
    const left = before.current;
    if (left === kind) return;
    before.current = kind;
    const box = !kind && document.getElementById(`kind-${left}`);
    if (box) box.focus({ preventScroll: true });
    else focusPage();
  }, [kind]);
  if (!role) return null;

  // A kind whose last task is done is no longer there, so the page goes back to all of them.
  const open = kind ? data?.groups.find((g) => g.key === kind) : undefined;
  if (open) {
    return (
      <>
        <PageHeader
          title={open.label}
          description={open.todo}
          crumbs={[{ label: "All Pending Tasks", to: "/pending-tasks" }]}
          help={<span className={cn("rounded-full bg-brand-orange/15 px-2.5 text-lg", NUMBER)}>{open.count}</span>}
        />
        <TaskGrid group={open} role={role} />
      </>
    );
  }

  const only = data?.groups.length === 1 ? data.groups[0] : undefined;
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
        <div className="grid gap-4">
          <div className="surface-panel flex items-center gap-4 p-4">
            <span className={cn("flex h-14 min-w-14 items-center justify-center rounded-2xl bg-brand-orange/15 px-3 text-3xl", NUMBER)}>{data.total}</span>
            <div className="min-w-0">
              <p className="text-lg font-semibold leading-snug">{data.total === 1 ? "Task to do" : "Tasks to do"}</p>
              {!only && <p className="text-sm text-muted-foreground">Click a box to see its tasks.</p>}
            </div>
          </div>
          {only ? (
            // With one kind only there is nothing to choose, so its tasks show at once.
            <section aria-labelledby="only-kind">
              <h2 id="only-kind" className="font-semibold">{only.label}</h2>
              <p className="mb-3 text-sm text-muted-foreground">{only.todo}</p>
              <TaskGrid group={only} role={role} />
            </section>
          ) : (
            <div role="list" className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(15rem,1fr))]">
              {data.groups.map((g) => (
                <div key={g.key} role="listitem" className="grid min-w-0">
                  <KindBox group={g} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** One kind of work: its picture, how many, what to do, and how long the oldest has waited. */
function KindBox({ group: g }: { group: PendingGroup }) {
  const Icon = iconOf(g.key);
  const oldest = g.tasks.reduce<string | null>((a, t) => (t.since && (!a || new Date(t.since) < new Date(a)) ? t.since : a), null);
  return (
    <Link id={`kind-${g.key}`} to="/pending-tasks" search={{ kind: g.key }} className={cn(CARD, "p-3 sm:p-4")}>
      <span className="mb-3 flex items-center justify-between gap-2">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Icon className="h-5 w-5" aria-hidden />
        </span>
        <span className={cn("text-3xl leading-none", NUMBER)}>{g.count}</span>
      </span>
      <span className="text-pretty break-words text-sm font-semibold leading-snug sm:text-base">{g.label}</span>
      <span className="mt-1 text-pretty text-xs text-muted-foreground sm:text-sm">{g.todo}</span>
      {oldest && (
        <span className="mt-auto pt-3">
          <Waited since={oldest} oldest={g.count > 1} />
        </span>
      )}
    </Link>
  );
}

function TaskGrid({ group: g, role }: { group: PendingGroup; role: UserRole }) {
  const linkTo = useLinkTo();
  return (
    <>
      <div role="list" className="grid gap-3 sm:grid-cols-[repeat(auto-fill,minmax(17rem,1fr))]">
        {g.tasks.map((t) => (
          <div key={t.id} role="listitem" className="grid min-w-0">
            <Link {...linkTo(hrefOf(role, g, t))} className={cn(CARD, "gap-1 p-3 text-sm sm:p-4")}>
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0 break-words font-semibold">{t.title}</span>
                {t.since && <Waited since={t.since} />}
              </span>
              {t.client && t.client !== t.title && <span className="break-words"><ClientName name={t.client} /></span>}
              {t.detail && <span className="line-clamp-3 break-words text-xs text-muted-foreground">{t.detail}</span>}
            </Link>
          </div>
        ))}
      </div>
      {g.count > g.tasks.length && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span>The {g.tasks.length} oldest are shown.</span>
          <Button asChild variant="outline" size="sm">
            <Link {...linkTo(g.to)}>See all {g.count}</Link>
          </Button>
        </div>
      )}
    </>
  );
}

/** How long a task has waited; orange once it is over a week. */
function Waited({ since, oldest }: { since: string; oldest?: boolean }) {
  const days = Math.max(0, differenceInCalendarDays(new Date(), new Date(since)));
  return (
    <span
      title={format(new Date(since), "dd MMM yyyy, HH:mm")}
      className={cn("inline-block shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums", days > 7 ? "bg-brand-orange/25 text-orange-800 dark:text-orange-200" : "bg-muted text-muted-foreground")}
    >
      {oldest && "Oldest: "}
      {days < 1 ? "Today" : `${days} ${days === 1 ? "day" : "days"}`}
      {days > 0 && <span className="sr-only"> waiting</span>}
    </span>
  );
}
