import { ClientName, useShortClient } from "@/components/common/ClientName";
import {
  AgeBadge,
  AssignedAt,
  NO_FILTERS,
  WorkFilterBar,
  anyFilter,
  lateEdge,
  lineMatches,
  mineLeft,
  orderAssignedAt,
  useMyOrders,
  useMyQueue,
} from "@/components/production/my-work";
import { useAuth } from "@/lib/auth-store";
import { CsmTag } from "@/components/orders/CsmTag";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, CheckCircle2, Factory, Flag, Ruler, Workflow } from "lucide-react";
import { format } from "date-fns";
import { useState } from "react";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { KpiCard } from "@/components/kpi/KpiCard";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { storeLabel } from "@/lib/stores";
import { cn } from "@/lib/utils";
import type { Order } from "@sb-oms/shared-types";
import {
  AttentionList,
  DashboardGuide,
  SectionHeading,
  type AttentionItem,
} from "@/components/dashboard/DashboardBits";

export const Route = createFileRoute("/_portal/production/dashboard")({
  head: () => ({ meta: [{ title: "Production Dashboard — SBD BMS" }] }),
  component: ProductionDashboard,
});

/** This person's own work: the lines on their machines or given to them, and those they finished. */
function ProductionDashboard() {
  const { data, isLoading, error, refetch } = useMyOrders();
  const { user } = useAuth();
  const short = useShortClient();
  const [filters, setFilters] = useState(NO_FILTERS);
  const orders: Order[] = data ?? [];
  const queue = useMyQueue();
  const toDo = queue.data?.lines ?? [];
  const flagged = toDo.filter((i) => i.is_flagged).length;
  const done = orders.reduce((n, o) => n + (o.items?.length ?? 0) - mineLeft(o), 0);
  // A line on two of their machines is in the queue twice, but its size counts once.
  const sftToDo = [...new Map(toDo.map((l) => [l.id, Number(l.total_sft) || 0])).values()].reduce((sum, n) => sum + n, 0);

  /** The orders with a line that passes the filters; without any filter, the finished ones too. */
  const matching = new Set(toDo.filter((l) => lineMatches(filters, l, short)).map((l) => l.order.id));
  // Unfinished orders first; the order finished long ago has nothing to say.
  const sorted = orders
    .filter((o) => !anyFilter(filters) || matching.has(o.id))
    .sort((a, b) => Number(mineLeft(b) > 0) - Number(mineLeft(a) > 0));

  const attention: AttentionItem[] =
    flagged > 0
      ? [
          {
            key: "flagged",
            tone: "danger",
            title: `${flagged} of your ${flagged === 1 ? "items is" : "items are"} flagged and on hold`,
            detail: "You can't finish a flagged item until an admin resolves it.",
            cta: "See which",
            to: "/production/queue",
            search: { filter: "flagged" },
          },
        ]
      : [];

  return (
    <>
      <PageHeader
        title="My Production"
        help={
          <DashboardGuide>
            <p>
              <strong>Your queue</strong> is where you mark each item finished. This page shows how much is left.
            </p>
            <p>
              <strong>SFT</strong> means square feet, the size of the print work.
            </p>
            <p>
              <strong>Order cards:</strong> click one to see the order's sizes and details. A line on several machines
              is complete once each machine's part is finished.
            </p>
          </DashboardGuide>
        }
        actions={
          <Button asChild className="h-11 rounded-xl">
            <Link to="/production/queue">
              <Workflow className="mr-2 h-4 w-4" aria-hidden /> Open my queue
            </Link>
          </Button>
        }
      />

      {isLoading || queue.isLoading ? (
        <LoadingState label="Loading your work…" />
      ) : (error && !data) || !queue.data ? (
        <ErrorState title="Couldn't load your work" error={error ?? queue.error} onRetry={() => { void refetch(); void queue.refetch(); }} />
      ) : (
        <>
          <AttentionList items={attention} className="mb-6" />

          <div className="grid grid-cols-2 gap-3 sm:auto-cols-fr sm:grid-flow-col sm:grid-cols-none">
            <KpiCard
              label="Items To Do"
              value={toDo.length}
              icon={Factory}
              accent="info"
              hint="On your machines or given to you"
              cta="Open the list"
              to="/production/queue"
            />
            <KpiCard
              label="SFT To Do"
              value={sftToDo.toFixed(1)}
              icon={Ruler}
              accent="primary"
              hint="Square feet left in those items"
              cta="Open the list"
              to="/production/queue"
            />
            {flagged > 0 && (
              <KpiCard
                label="On Hold"
                value={flagged}
                icon={Flag}
                accent="warning"
                hint="Flagged, waiting for an admin"
                cta="See which"
                to="/production/queue"
                search={{ filter: "flagged" }}
              />
            )}
            <KpiCard
              label="Finished"
              value={done}
              icon={CheckCircle2}
              accent="success"
              hint="Your part done, order still active"
              cta="See which"
              to="/production/completed"
            />
          </div>

          <section className="mt-6" aria-labelledby="my-orders-heading">
            <SectionHeading
              id="my-orders-heading"
              title="My orders"
              description="Orders with work left come first."
            />
            {toDo.length > 0 && <WorkFilterBar value={filters} onChange={setFilters} lines={toDo} label="Search my orders" />}
            {sorted.length === 0 ? (
              <EmptyState
                icon={CheckCircle2}
                title={orders.length ? "No order matches" : "Nothing to do right now"}
                description={orders.length ? "Try another search, or clear the filters." : "Orders show here once a line is on your machine or given to you."}
              />
            ) : (
              <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {sorted.map((o) => {
                  const total = o.items?.length ?? 0;
                  const left = mineLeft(o);
                  const finished = total - left;
                  const percent = total === 0 ? 0 : Math.round((finished / total) * 100);
                  const held = (o.items ?? []).some((i) => i.is_flagged && i.my_todo);
                  return (
                    <li key={o.id}>
                      <Link
                        to="/production/orders/$id"
                        params={{ id: String(o.id) }}
                        aria-label={`Open order ${o.order_no}, ${short(o.client_name, o.cash_name)}. ${finished} of ${total} of your items finished${held ? ", on hold" : ""}`}
                        className={cn(
                          "group grid gap-2 rounded-xl border bg-card p-4 transition-[color,background-color,border-color,box-shadow,opacity,transform] hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                          lateEdge(o.date, left === 0),
                        )}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-baseline gap-2">
                            <span className="font-mono text-xs font-semibold text-primary">{o.order_no}</span>
                            <CsmTag id={o.created_by} name={o.creator_name} compact />
                          </span>
                          {held ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive">
                              <Flag className="h-3 w-3" aria-hidden /> On hold
                            </span>
                          ) : (
                            <span
                              className={cn(
                                "rounded-full px-2 py-0.5 text-[11px] font-medium",
                                left === 0 ? "bg-success/15 text-success" : "bg-muted text-muted-foreground",
                              )}
                            >
                              {left === 0 ? "All finished" : `${left} to do`}
                            </span>
                          )}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium"><ClientName name={o.client_name} person={o.cash_name} /></span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {storeLabel(o as never)}
                            {o.date ? ` · ${format(new Date(o.date), "dd MMM yyyy")}` : ""}
                          </span>
                        </span>
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <AssignedAt at={orderAssignedAt(o, user?.id)} />
                          {left > 0 && <AgeBadge date={o.date} />}
                        </span>
                        <Progress value={percent} className="h-1.5" aria-hidden />
                        <span className="flex items-center justify-between text-[11px] text-muted-foreground">
                          <span>
                            {finished} of {total} of your items finished
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 text-primary transition-transform group-hover:translate-x-0.5" aria-hidden />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </>
  );
}
