import { ClientName } from "@/components/common/ClientName";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  CreditCard,
  Factory,
  Hash,
  IndianRupee,
  PackageCheck,
  Receipt,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { STAGE_STYLES, type StageKey } from "@/lib/order-stage";
import { cn } from "@/lib/utils";
import { useRowLink } from "@/hooks/useRowLink";
import { CsmTag } from "@/components/orders/CsmTag";
import type { CsmCompletedOrder, CsmDashboardData, CsmStageOrder } from "@/api/dashboard";
import {
  AgingBadge,
  AgingLegend,
  ScrollTable,
  SectionHeading,
  agingLevel,
  formatCurrency,
  scrollToSection,
} from "./DashboardBits";

/**
 * The six stages every order passes through, shared by the Admin's and the CSM's dashboards.
 * A stage opens its orders underneath, and each order links to its own page.
 */

export type { StageKey };
export type ViewMode = "amount" | "qty";

/** Where this person opens an order, and where their full order list lives. */
export interface OrderRoutes {
  order: "/admin/orders/$id" | "/employee/orders/$id";
  list: "/admin/orders" | "/employee/orders";
  /** The date range in force, so the full list shows the same orders as the stage. */
  from: string;
  to: string;
}

const STAGE_INFO: { key: StageKey; means: string; icon: typeof Factory }[] = [
  { key: "unassigned", means: "No line is on a machine yet", icon: CircleDashed },
  { key: "production", means: "Being made", icon: Factory },
  { key: "installation", means: "Made, waiting to be installed", icon: PackageCheck },
  { key: "billing", means: "Installed, waiting for an invoice", icon: Receipt },
  { key: "payment", means: "Invoiced, waiting for the client to pay", icon: CreditCard },
  { key: "completed", means: "Paid or closed", icon: CheckCircle2 },
];

/** Each stage with its colours from the one shared palette (lib/order-stage). */
const STAGES = STAGE_INFO.map((s) => {
  const style = STAGE_STYLES[s.key];
  return { ...s, label: style.label, accent: style.text, bg: style.bg, border: style.border };
});

const panelId = (key: StageKey) => `stage-${key}-orders`;

/** Rupees or pieces, for every figure on the page. */
export function FiguresSwitch({ value, onChange }: { value: ViewMode; onChange: (v: ViewMode) => void }) {
  return (
    <Tabs value={value} onValueChange={(v) => onChange(v as ViewMode)}>
      <TabsList className="h-9" aria-label="Show figures as">
        <TabsTrigger value="amount" className="gap-1 px-3 text-xs">
          <IndianRupee className="h-3 w-3" aria-hidden /> Amount
        </TabsTrigger>
        <TabsTrigger value="qty" className="gap-1 px-3 text-xs">
          <Hash className="h-3 w-3" aria-hidden /> Quantity
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

export function PipelineStages({
  data,
  viewMode,
  routes,
  expanded,
  onExpand,
  description,
}: {
  data: CsmDashboardData;
  viewMode: ViewMode;
  routes: OrderRoutes;
  expanded: StageKey | null;
  onExpand: (key: StageKey | null) => void;
  /** Which orders these are, where the dates are not right above. */
  description?: string;
}) {
  return (
    <section aria-labelledby="pipeline-heading" id="pipeline" className="scroll-mt-20">
      <SectionHeading
        id="pipeline-heading"
        title="Where orders are"
        description={description}
      />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {STAGES.map((stage) => {
          const summary = data.stages[stage.key];
          const open = expanded === stage.key;
          const Icon = stage.icon;
          return (
            <button
              key={stage.key}
              type="button"
              title={stage.means}
              aria-expanded={open}
              aria-controls={open ? panelId(stage.key) : undefined}
              onClick={() => {
                onExpand(open ? null : stage.key);
                if (!open) scrollToSection(panelId(stage.key));
              }}
              className={cn(
                "group flex flex-col rounded-xl border p-3 text-left transition-[background-color,border-color,box-shadow] hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                open ? `${stage.border} ${stage.bg}` : "bg-card",
              )}
            >
              <span className="flex items-center gap-2">
                <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-lg", stage.bg)}>
                  <Icon className={cn("h-4 w-4", stage.accent)} aria-hidden />
                </span>
                <span className="min-w-0 flex-1 text-[13px] font-medium leading-tight text-muted-foreground">{stage.label}</span>
                <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground/60 transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
              </span>
              <span className="mt-2 flex flex-wrap items-baseline gap-x-2">
                <span className="text-2xl font-bold leading-tight tabular-nums">{summary?.count ?? 0}</span>
                {!!summary?.count && (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {viewMode === "amount" ? formatCurrency(summary.amount) : `${summary.qty} qty`}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {expanded && (
        <div id={panelId(expanded)} className="mt-4 scroll-mt-20">
          {expanded === "completed" ? (
            <CompletedOrders orders={data.stage_orders.completed} viewMode={viewMode} routes={routes} />
          ) : (
            <StageOrders stage={expanded} orders={data.stage_orders[expanded] ?? []} viewMode={viewMode} routes={routes} />
          )}
        </div>
      )}
    </section>
  );
}

function FullListLink({ routes, completed }: { routes: OrderRoutes; completed?: boolean }) {
  return (
    <Link
      to={routes.list}
      search={{ section: completed ? "completed" : "active", from: routes.from, to: routes.to } as never}
      className="flex items-center gap-1 whitespace-nowrap text-xs font-medium text-primary hover:underline"
    >
      Open full list <ArrowRight className="h-3.5 w-3.5" aria-hidden />
    </Link>
  );
}

function StageOrders({
  stage,
  orders,
  viewMode,
  routes,
}: {
  stage: Exclude<StageKey, "completed">;
  orders: CsmStageOrder[];
  viewMode: ViewMode;
  routes: OrderRoutes;
}) {
  const config = STAGES.find((s) => s.key === stage)!;
  const sorted = useMemo(() => [...orders].sort((a, b) => b.stage_since.localeCompare(a.stage_since)), [orders]);

  if (sorted.length === 0) {
    return (
      <div className={cn("rounded-xl border p-6 text-center text-sm text-muted-foreground", config.border, config.bg)}>
        No orders in {config.label.toLowerCase()} for these dates.
      </div>
    );
  }

  return (
    <div className={cn("overflow-hidden rounded-xl border", config.border)}>
      <div className={cn("flex flex-wrap items-center gap-2 px-4 py-3", config.bg)}>
        <config.icon className={cn("h-4 w-4", config.accent)} aria-hidden />
        <h3 className="text-sm font-semibold">{config.label}</h3>
        <Badge variant="secondary" className="text-xs">
          {sorted.length} {sorted.length === 1 ? "order" : "orders"}
        </Badge>
        <span className="text-xs text-muted-foreground">Newest first</span>
        <span className="ml-auto">
          <FullListLink routes={routes} />
        </span>
      </div>
      <OrderRowsTable label={`${config.label} orders`} orders={sorted} viewMode={viewMode} orderRoute={routes.order} daysLabel="Days in this stage" />
      <AgingLegend className="border-t px-4 py-2" />
    </div>
  );
}

/** One row per order: its number, client, value, how long it has waited, and a way in. */
function OrderRowsTable({
  label,
  orders,
  viewMode,
  orderRoute,
  daysLabel,
}: {
  label: string;
  orders: CsmStageOrder[];
  viewMode: ViewMode;
  orderRoute: OrderRoutes["order"];
  daysLabel: string;
}) {
  const rowProps = useOrderRowProps();
  const t = useTableTools(
    orders,
    {
      Order: (o) => o.order_no,
      CSM: (o) => o.csm_name ?? "",
      Client: (o) => o.client_name,
      Size: { number: (o) => (viewMode === "amount" ? o.total_amount : o.total_qty), unit: viewMode === "amount" ? "₹" : undefined },
      [daysLabel]: { number: (o) => o.days_in_stage, unit: "days" },
    },
    { more: (o) => `${o.order_no} ${o.store_name}`, placeholder: "Search order, client, store or CSM" },
  );
  return (
    <>
    <div className="border-b p-3">{t.bar}</div>
    <ScrollTable label={label}>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/30">
            <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-left font-medium text-muted-foreground">Order{t.filter("Order")} CSM{t.filter("CSM")}</th>
            <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-left font-medium text-muted-foreground">Client / Store{t.filter("Client")}</th>
            <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium text-muted-foreground">
              {viewMode === "amount" ? "Amount" : "Qty"}{t.filter("Size")}
            </th>
            <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium text-muted-foreground">{daysLabel}{t.filter(daysLabel)}</th>
          </tr>
        </thead>
        <tbody>
          {t.rows.length === 0 && <NoMatch cols={4} />}
          {t.rows.map((o) => (
            <tr key={o.id} {...rowProps(orderRoute, o.id, "border-b transition-colors last:border-0 hover:bg-muted/20")}>
              <td className="whitespace-nowrap px-4 py-2.5">
                <OrderLink route={orderRoute} id={o.id} orderNo={o.order_no} />
                <CsmTag id={o.csm_id} name={o.csm_name} compact className="block" />
              </td>
              <td className="px-4 py-2.5">
                <div className="text-xs font-medium"><ClientName name={o.client_name} /></div>
                <div className="text-[11px] text-muted-foreground">{o.store_name}</div>
              </td>
              <td className="px-4 py-2.5 text-right text-xs tabular-nums">
                {viewMode === "amount" ? formatCurrency(o.total_amount) : o.total_qty}
              </td>
              <td className="px-4 py-2.5 text-right">
                <AgingBadge days={o.days_in_stage} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollTable>
    </>
  );
}

/** A click anywhere on a pipeline row opens its order (links and buttons inside keep their own click). */
function useOrderRowProps() {
  const linkProps = useRowLink();
  return (route: OrderRoutes["order"], id: number, className: string) => {
    const { className: linkClass, ...handlers } = linkProps({ to: route, params: { id: String(id) } });
    return { ...handlers, className: cn(className, linkClass) };
  };
}

function OrderLink({ route, id, orderNo }: { route: OrderRoutes["order"]; id: number; orderNo: string }) {
  return (
    <Link
      to={route}
      params={{ id: String(id) } as never}
      className="-my-1 inline-block py-1.5 font-mono text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {orderNo}
    </Link>
  );
}

function OpenLink({ route, id, orderNo }: { route: OrderRoutes["order"]; id: number; orderNo: string }) {
  return (
    <Link
      to={route}
      params={{ id: String(id) } as never}
      aria-label={`Open order ${orderNo}`}
      className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      Open <ArrowRight className="h-3.5 w-3.5" aria-hidden />
    </Link>
  );
}

function CompletedOrders({
  orders,
  viewMode,
  routes,
}: {
  orders: CsmCompletedOrder[];
  viewMode: ViewMode;
  routes: OrderRoutes;
}) {
  const sorted = useMemo(() => [...orders].sort((a, b) => b.id - a.id), [orders]);
  const rowProps = useOrderRowProps();
  const t = useTableTools(
    sorted,
    {
      Order: (o) => o.order_no,
      CSM: (o) => o.csm_name ?? "",
      Client: (o) => o.client_name,
      Size: { number: (o) => (viewMode === "amount" ? o.total_amount : o.total_qty), unit: viewMode === "amount" ? "₹" : undefined },
      Production: { number: (o) => o.production_days, unit: "days" },
      Installation: { number: (o) => o.installation_days, unit: "days" },
      Invoice: { number: (o) => o.billing_days, unit: "days" },
      Payment: { number: (o) => o.payment_days, unit: "days" },
      Total: { number: (o) => o.total_days, unit: "days" },
    },
    { more: (o) => o.order_no, placeholder: "Search order, client or CSM" },
  );

  if (sorted.length === 0) {
    return (
      <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-6 text-center text-sm text-muted-foreground">
        No completed orders for these dates.
      </div>
    );
  }

  const averages = [
    { label: "Production", val: avg(sorted.map((o) => o.production_days)) },
    { label: "Installation", val: avg(sorted.map((o) => o.installation_days)) },
    { label: "Invoice", val: avg(sorted.map((o) => o.billing_days)) },
    { label: "Payment", val: avg(sorted.map((o) => o.payment_days)) },
    { label: "Total", val: avg(sorted.map((o) => o.total_days)) },
  ];

  return (
    <div className="overflow-hidden rounded-xl border border-emerald-500/20">
      <div className="flex flex-wrap items-center gap-2 bg-emerald-500/10 px-4 py-3">
        <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden />
        <h3 className="text-sm font-semibold">Completed: how long each stage took</h3>
        <Badge variant="secondary" className="text-xs">
          {sorted.length} {sorted.length === 1 ? "order" : "orders"}
        </Badge>
        <span className="ml-auto">
          <FullListLink routes={routes} completed />
        </span>
      </div>

      <dl className="grid grid-cols-3 gap-px bg-border sm:grid-cols-5">
        {averages.map((item) => (
          <div key={item.label} className="bg-card px-3 py-2 text-center">
            <dt className="text-[11px] text-muted-foreground">Average {item.label.toLowerCase()}</dt>
            <dd className="mt-0.5 text-sm font-bold tabular-nums">{item.val !== null ? `${item.val}D` : "—"}</dd>
          </div>
        ))}
      </dl>

      <div className="border-y p-3">{t.bar}</div>
      <ScrollTable label="Completed orders">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/30">
              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-left font-medium text-muted-foreground">Order{t.filter("Order")} CSM{t.filter("CSM")}</th>
              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-left font-medium text-muted-foreground">Client{t.filter("Client")}</th>
              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium text-muted-foreground">
                {viewMode === "amount" ? "Amount" : "Qty"}{t.filter("Size")}
              </th>
              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium text-muted-foreground">Production{t.filter("Production")}</th>
              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium text-muted-foreground">Installation{t.filter("Installation")}</th>
              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium text-muted-foreground">Invoice{t.filter("Invoice")}</th>
              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium text-muted-foreground">Payment{t.filter("Payment")}</th>
              <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right font-medium text-muted-foreground">Total{t.filter("Total")}</th>
              <th scope="col" className="px-4 py-2.5"><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody>
            {t.rows.length === 0 && <NoMatch cols={9} />}
            {t.rows.map((o) => (
              <tr key={o.id} {...rowProps(routes.order, o.id, "border-b transition-colors last:border-0 hover:bg-muted/20")}>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <OrderLink route={routes.order} id={o.id} orderNo={o.order_no} />
                  <CsmTag id={o.csm_id} name={o.csm_name} compact className="block" />
                </td>
                <td className="px-4 py-2.5 text-xs"><ClientName name={o.client_name} /></td>
                <td className="px-4 py-2.5 text-right text-xs tabular-nums">
                  {viewMode === "amount" ? formatCurrency(o.total_amount) : o.total_qty}
                </td>
                <TatCell days={o.production_days} />
                <TatCell days={o.installation_days} />
                <TatCell days={o.billing_days} />
                <TatCell days={o.payment_days} />
                <TatCell days={o.total_days} bold />
                <td className="px-4 py-2.5 text-right">
                  <OpenLink route={routes.order} id={o.id} orderNo={o.order_no} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollTable>
      <p className="border-t px-4 py-2 text-xs text-muted-foreground">
        Working days, Sundays not counted. A dash means the order skipped that stage.
      </p>
    </div>
  );
}

function TatCell({ days, bold }: { days: number | null; bold?: boolean }) {
  if (days === null) return <td className="px-4 py-2.5 text-right text-xs text-muted-foreground">—</td>;
  const level = agingLevel(days);
  return (
    <td
      className={cn(
        "px-4 py-2.5 text-right text-xs tabular-nums",
        bold && "font-semibold",
        level === "severe" && "text-red-600 dark:text-red-400",
        level === "warning" && "text-amber-700 dark:text-amber-400",
      )}
    >
      {days}D
    </td>
  );
}

function avg(nums: (number | null)[]): number | null {
  const valid = nums.filter((n): n is number => n !== null);
  if (valid.length === 0) return null;
  return Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
}
