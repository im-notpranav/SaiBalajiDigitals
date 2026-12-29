import { createFileRoute, Link } from "@tanstack/react-router";
import { format, formatDistanceToNowStrict } from "date-fns";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { ClientName } from "@/components/common/ClientName";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { usePendingTasks, type PendingGroup, type PendingTask } from "@/api/pendingTasks";
import { useHrefRow } from "@/hooks/useHrefRow";
import { roleHome, useAuth, type UserRole } from "@/lib/auth-store";
import { destinationFor } from "@/lib/use-order-nav";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_portal/pending-tasks")({
  head: () => ({ meta: [{ title: "Pending Tasks — SBD BMS" }] }),
  component: PendingTasksPage,
});

/** The task's own page; the group's page when this role has none for it. */
const hrefOf = (role: UserRole, group: PendingGroup, task: PendingTask) => {
  if (task.to) return task.to;
  const href = task.link && destinationFor(role, task.link);
  return href && href !== roleHome[role] ? href : group.to;
};

/** What waits on this person, by kind, the oldest first (owner, 2026-12-29). It empties as the work is done. */
function PendingTasksPage() {
  const role = useAuth().user?.role;
  const rowLink = useHrefRow();
  const { data, isPending, error, refetch } = usePendingTasks();
  if (!role) return null;
  const total = data?.total ?? 0;

  return (
    <>
      <PageHeader
        title="Pending Tasks"
        description={data && total ? `${total} ${total === 1 ? "task waits" : "tasks wait"} for you, the oldest first.` : "Work that waits for you shows here."}
        crumbs={[{ label: "Pending Tasks" }]}
      />
      {isPending ? (
        <LoadingState />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !data.groups.length ? (
        <EmptyState icon={CheckCircle2} title="Nothing is pending" description="You are up to date." />
      ) : (
        <div className="grid gap-4">
          {data.groups.map((g) => (
            <section key={g.key} aria-labelledby={`tasks-${g.key}`} className="surface-panel p-3 sm:p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 id={`tasks-${g.key}`} className="flex items-center gap-2 font-semibold">
                  {g.label}
                  <span className="rounded-full bg-amber-500 px-2 text-xs font-bold tabular-nums text-white">{g.count}</span>
                </h2>
                <Link {...({ to: g.to.split("?")[0], search: Object.fromEntries(new URLSearchParams(g.to.split("?")[1])) } as { to: string })} className="inline-flex min-h-9 items-center gap-1 rounded text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  Open the page <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>
              <ul className="divide-y">
                {g.tasks.map((t) => {
                  const { className, ...open } = rowLink(hrefOf(role, g, t));
                  return (
                    <li key={t.id} data-row="" {...open} className={cn("flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg px-2 py-2.5 text-sm transition-colors hover:bg-muted/40", className)}>
                      <div className="min-w-0">
                        <span className="font-medium">{t.title}</span>
                        {t.client && t.client !== t.title && <span className="ml-2 text-muted-foreground"><ClientName name={t.client} /></span>}
                        {t.detail && <div className="line-clamp-2 break-words text-xs text-muted-foreground">{t.detail}</div>}
                      </div>
                      {t.since && (
                        <span className="text-xs tabular-nums text-muted-foreground" title={format(new Date(t.since), "dd MMM yyyy, HH:mm")}>
                          {formatDistanceToNowStrict(new Date(t.since), { addSuffix: true })}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
              {g.count > g.tasks.length && <p className="px-2 pt-2 text-xs text-muted-foreground">And {g.count - g.tasks.length} more on the page.</p>}
            </section>
          ))}
        </div>
      )}
    </>
  );
}
