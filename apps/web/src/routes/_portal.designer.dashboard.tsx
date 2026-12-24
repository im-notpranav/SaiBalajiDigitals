import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Boxes, CalendarCheck, CheckCircle2, FolderOpen, FolderX } from "lucide-react";
import { fetchDesignerDashboard } from "@/api/dashboard";
import { ClientName } from "@/components/common/ClientName";
import { useTableTools } from "@/components/common/TableTools";
import { ScrollTable, SectionHeading } from "@/components/dashboard/DashboardBits";
import { KpiCard } from "@/components/kpi/KpiCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { CsmTag } from "@/components/orders/CsmTag";
import { DesignPathEditor } from "@/components/production/DesignPath";
import { Button } from "@/components/ui/button";
import { useRowLink } from "@/hooks/useRowLink";

export const Route = createFileRoute("/_portal/designer/dashboard")({
  head: () => ({ meta: [{ title: "Design Dashboard — SBD CRM" }] }),
  component: DesignerDashboard,
});

const HEAD = ["Order", "Client", "CSM", "Date"] as const;
const dayOf = (d: string | null) => (d ? format(new Date(d), "dd MMM yyyy") : "—");

function DesignerDashboard() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["designer-dashboard"], queryFn: fetchDesignerDashboard });
  const waiting = useTableTools(
    data?.waiting,
    { Order: (o) => o.order_no, Client: (o) => o.client_name, CSM: (o) => o.creator_name, Date: { date: (o) => o.date } },
    { label: "waiting orders" },
  );
  const link = useRowLink();

  return (
    <>
      <PageHeader
        title="Design Dashboard"
        description="Give each order the location of its design files. Operators copy it from their queue."
        crumbs={[{ label: "Dashboard" }]}
        actions={
          <Button asChild size="lg" className="rounded-xl shadow-soft">
            <Link to="/designer/orders">
              <Boxes className="mr-2 h-4 w-4" aria-hidden /> All orders
            </Link>
          </Button>
        }
      />
      {isLoading ? (
        <LoadingState label="Loading design work…" />
      ) : !data ? (
        <ErrorState title="Couldn't load the dashboard" error={error} onRetry={() => refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <KpiCard label="Without a Location" value={data.summary.missing} icon={FolderX} accent="orange" hint="Orders in production" cta="See the orders" to="/designer/orders" search={{ design: "missing" }} />
            <KpiCard label="With a Location" value={data.summary.ready} icon={FolderOpen} accent="info" hint="Orders in production" cta="See the orders" to="/designer/orders" search={{ design: "set" }} />
            <KpiCard label="Added Today" value={data.summary.set_today} icon={CheckCircle2} accent="success" hint="Locations saved today" />
            <KpiCard label="Added This Month" value={data.summary.set_this_month} icon={CalendarCheck} accent="primary" hint="Locations saved this month" />
          </div>

          <section className="mt-8" aria-labelledby="waiting-heading">
            <SectionHeading id="waiting-heading" title="Orders without a location" description="Newest first. Add the folder here, or open the order for its sizes." />
            {data.waiting.length === 0 ? (
              <EmptyState icon={CheckCircle2} title="Every order in production has a location" />
            ) : (
              <>
                <div className="mb-3">{waiting.bar}</div>
                <div className="surface-panel overflow-hidden p-0">
                  <ScrollTable label="Orders without a location">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-muted/30 text-left text-muted-foreground">
                          {HEAD.map((h) => (
                            <th key={h} scope="col" className="whitespace-nowrap px-4 py-2.5 font-medium">
                              {h} {waiting.filter(h)}
                            </th>
                          ))}
                          <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium">Stores / lines</th>
                          <th scope="col" className="px-4 py-2.5 font-medium">Design files</th>
                        </tr>
                      </thead>
                      <tbody>
                        {waiting.rows.map((o) => (
                          <tr
                            key={o.id}
                            {...link({ to: "/designer/orders/$id", params: { id: String(o.id) } })}
                            className="cursor-pointer border-b transition-colors last:border-0 hover:bg-muted/20"
                          >
                            <td className="whitespace-nowrap px-4 py-2.5">
                              <Link to="/designer/orders/$id" params={{ id: String(o.id) }} className="font-mono text-xs font-semibold text-primary hover:underline">
                                {o.order_no}
                              </Link>
                            </td>
                            <td className="px-4 py-2.5 text-xs"><ClientName name={o.client_name} /></td>
                            <td className="px-4 py-2.5 text-xs"><CsmTag id={o.created_by} name={o.creator_name} compact /></td>
                            <td className="whitespace-nowrap px-4 py-2.5 text-xs">{dayOf(o.date)}</td>
                            <td className="px-4 py-2.5 text-right text-xs tabular-nums">{o.store_count} / {o.item_count}</td>
                            <td className="min-w-[18rem] px-4 py-2"><DesignPathEditor order={o} /></td>
                          </tr>
                        ))}
                        {waiting.rows.length === 0 && (
                          <tr>
                            <td colSpan={6} className="p-6 text-center text-muted-foreground">No order matches your search and filters.</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </ScrollTable>
                </div>
              </>
            )}
          </section>

          {data.recent.length > 0 && (
            <section className="mt-8" aria-labelledby="recent-heading">
              <SectionHeading id="recent-heading" title="Added last" description="The ten latest locations." />
              <ul className="grid gap-3 md:grid-cols-2">
                {data.recent.map((o) => (
                  <li key={o.id} className="grid gap-2 rounded-xl border bg-card p-4">
                    <div className="flex items-baseline justify-between gap-2">
                      <Link to="/designer/orders/$id" params={{ id: String(o.id) }} className="font-mono text-sm font-semibold text-primary hover:underline">
                        {o.order_no}
                      </Link>
                      <span className="text-xs text-muted-foreground">{o.design_set_at && format(new Date(o.design_set_at), "dd MMM, h:mm a")}</span>
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      <ClientName name={o.client_name} />
                      {o.designSetter ? ` · ${o.designSetter.name}` : ""}
                    </div>
                    <DesignPathEditor order={o} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
}
