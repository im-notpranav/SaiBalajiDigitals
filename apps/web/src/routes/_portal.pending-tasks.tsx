import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { differenceInCalendarDays, format } from "date-fns";
import { CheckCircle2, ChevronRight } from "lucide-react";
import { ClientName } from "@/components/common/ClientName";
import { PageIndex, PageSwitch } from "@/components/common/PageIndex";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { taskIndex } from "@/components/pending-tasks/kinds";
import { CloseRecceDialog } from "@/components/recce/CloseRecce";
import { Button } from "@/components/ui/button";
import { usePendingTasks, type PendingGroup, type PendingTask } from "@/api/pendingTasks";
import { focusPage } from "@/hooks/useKeyboardNav";
import { roleHome, useAuth, type UserRole } from "@/lib/auth-store";
import { destinationFor } from "@/lib/use-order-nav";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_portal/pending-tasks")({
  // The open kind is in the address, so Back from a task returns to it.
  validateSearch: (s: Record<string, unknown>): { kind?: string } =>
    typeof s.kind === "string" && s.kind ? { kind: s.kind } : {},
  head: () => ({ meta: [{ title: "Pending Tasks — SBD BMS" }] }),
  component: PendingTasksPage,
});

/** The task's own page; the group's page when this role has none for it. */
const hrefOf = (role: UserRole, group: PendingGroup, task: PendingTask) => {
  if (task.to) return task.to;
  const href = task.link && destinationFor(role, task.link);
  return href && href !== roleHome[role] ? href : group.to;
};

/** An address with its search, as a Link takes it. */
function useLinkTo() {
  const router = useRouter();
  return (href: string) => {
    const [to = "/", query] = href.split("?");
    return { to, search: query ? router.options.parseSearch!(`?${query}`) : {} } as { to: string };
  };
}

const Count = ({ n }: { n: number }) => (
  <span className="rounded-full bg-[#ff7a00] px-2.5 text-base font-semibold tabular-nums text-white">
    {n}
  </span>
);

/**
 * What this person has to do (owner, 2026-12-29 and 2026-12-30): every kind of work in a box under
 * its heading, as the parts of Master Library are, also those where nothing waits (owner, 2027-01-01).
 * A click opens its tasks. It never alerts anyone, and it empties as the work is done.
 */
function PendingTasksPage() {
  const role = useAuth().user?.role;
  const { kind } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data, isPending, error, refetch } = usePendingTasks();

  // Only the search changes, so the focus is moved here: to the opened tasks, and back to the box left.
  const before = useRef(kind);
  useEffect(() => {
    const left = before.current;
    if (left === kind) return;
    before.current = kind;
    const box = !kind && document.getElementById(`kind-${left}`);
    if (box) box.focus({ preventScroll: true });
    // From the dropdown the focus stays on it.
    else if (!left || !kind) focusPage();
  }, [kind]);
  if (!role) return null;

  const groups = taskIndex(data?.groups ?? []);
  const open = kind ? data?.groups.find((g) => g.key === kind) : undefined;
  if (open) {
    return (
      <>
        <PageHeader
          title={open.label}
          description={open.todo}
          crumbs={[{ label: "Pending Tasks", to: "/pending-tasks" }, { label: open.label }]}
          help={open.count ? <Count n={open.count} /> : undefined}
          actions={
            data!.groups.length > 1 && (
              <PageSwitch
                label="Open another kind of task"
                groups={groups}
                value={open.key}
                onChange={(key) => void navigate({ search: { kind: key } })}
              />
            )
          }
        />
        {open.count ? (
          <TaskList group={open} role={role} />
        ) : (
          <NothingWaits group={open} />
        )}
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Pending Tasks"
        description={
          data &&
          (data.total
            ? "Everything that waits for you. Open one to see its tasks."
            : "All done. Nothing waits for you now.")
        }
        crumbs={[{ label: "Pending Tasks" }]}
        help={data?.total ? <Count n={data.total} /> : undefined}
      />
      {isPending ? (
        <LoadingState />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : (
        <PageIndex
          groups={groups}
          searchOf={(key) => ({ kind: key })}
          idOf={(key) => `kind-${key}`}
          showZero
          packed
        />
      )}
    </>
  );
}

/** A kind with no tasks: it stays open, and its own page is one click away. */
function NothingWaits({ group: g }: { group: PendingGroup }) {
  const linkTo = useLinkTo();
  return (
    <EmptyState
      icon={CheckCircle2}
      title="Nothing waits here"
      description="New ones show here by themselves."
      action={
        <Button asChild variant="outline" size="sm">
          <Link {...linkTo(g.to)}>Open the page</Link>
        </Button>
      }
    />
  );
}

/** One kind's tasks, the one that waited longest first. */
function TaskList({ group: g, role }: { group: PendingGroup; role: UserRole }) {
  const linkTo = useLinkTo();
  const at = (t: PendingTask) => (t.since ? Date.parse(t.since) : Infinity);
  const tasks = [...g.tasks].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
  // A recce no order will come from is closed from here (owner, 2027-01-02). The field team has a
  // kind of the same name for recces still to send, so the role is asked too.
  const closes = g.key === "recces" && role === "CSM";
  const [closing, setClosing] = useState<PendingTask | null>(null);
  return (
    <>
      <ul className="divide-y overflow-hidden rounded-xl border bg-card" aria-label={g.label}>
        {tasks.map((t) => (
          <li key={t.id} className={cn(closes && "flex items-center")}>
            <Link
              {...linkTo(hrefOf(role, g, t))}
              className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-3.5 py-2.5 text-sm transition-colors hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="min-w-0 break-words font-semibold">{t.title}</span>
                  {t.client && t.client !== t.title && (
                    <span className="min-w-0 break-words text-muted-foreground">
                      <ClientName name={t.client} />
                    </span>
                  )}
                </span>
                {t.detail && (
                  <span className="line-clamp-2 break-words text-xs text-muted-foreground">
                    {t.detail}
                  </span>
                )}
                <span className="block text-pretty text-xs font-medium text-primary">{g.todo}</span>
              </span>
              {t.since && <Waited since={t.since} />}
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
            {closes && (
              <Button
                variant="outline"
                size="sm"
                className="mr-3 shrink-0"
                aria-label={`Close ${t.title} without an order`}
                onClick={() => setClosing(t)}
              >
                Close
              </Button>
            )}
          </li>
        ))}
      </ul>
      {closing && (
        <CloseRecceDialog
          id={Number(closing.id.replace("recce", ""))}
          name={[closing.title, closing.detail].filter(Boolean).join(", ")}
          onClose={() => setClosing(null)}
        />
      )}
      {g.count > tasks.length && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span>The {tasks.length} oldest are shown.</span>
          <Button asChild variant="outline" size="sm">
            <Link {...linkTo(g.to)}>See all {g.count}</Link>
          </Button>
        </div>
      )}
    </>
  );
}

/** How long a task has waited; orange once it is over a week. */
function Waited({ since }: { since: string }) {
  const days = Math.max(0, differenceInCalendarDays(new Date(), new Date(since)));
  return (
    <span
      title={format(new Date(since), "dd MMM yyyy, HH:mm")}
      className={cn(
        "inline-block shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums",
        days > 7
          ? "bg-brand-orange/25 text-orange-800 dark:text-orange-200"
          : "bg-muted text-muted-foreground",
      )}
    >
      {days < 1 ? "Today" : `${days} ${days === 1 ? "day" : "days"}`}
      {days > 0 && <span className="sr-only"> waiting</span>}
    </span>
  );
}
