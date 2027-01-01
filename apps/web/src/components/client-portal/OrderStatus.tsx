import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, ClipboardList } from "lucide-react";
import { fetchClientOrder, fetchClientStatus, type ClientOrderStatus, type ClientState, type ClientStatusRow } from "@/api/clientPortal";
import { NameText } from "@/components/common/NameText";
import { TableSearch } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { Facts, Pager, Panel } from "@/components/client-requests/ticket-bits";
import { DateRangeControl, formatCurrency, ScrollTable, useDateRange } from "@/components/dashboard/DashboardBits";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { useRowLink } from "@/hooks/useRowLink";
import { CLIENT_STATES, CLIENT_STEPS, clientState, statesShown } from "@/lib/client-state";
import { cn } from "@/lib/utils";
import { day, NoClient, OrderBody, plural } from "./ClientOrders";

const TO = "/client/order-status/$id";
const amountOf = (o: ClientOrderStatus) => (o.order_amount == null ? "–" : formatCurrency(o.order_amount));

function StateBadge({ state }: { state: ClientState }) {
  const s = clientState(state);
  return (
    <span title={s.means} className={cn("inline-flex whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold", s.style.badge)}>
      {s.label}
    </span>
  );
}

/** "Main, Kukatpally" and how many more; the area alone for its own column. */
function StoreCell({ o, part }: { o: ClientStatusRow; part: "store_name" | "location" }) {
  const names = [...new Set(o.stores.map((s) => s[part]))];
  if (!names.length) return <>–</>;
  return (
    <span title={names.join(", ")}>
      <NameText>{names[0]}</NameText>
      {names.length > 1 && <span className="whitespace-nowrap text-muted-foreground"> +{names.length - 1} more</span>}
    </span>
  );
}

/** Every order with its store, area, amount, state and its two ages (owner, 2026-12-31). A row opens the order. */
export function OrderStatusPage({ start }: { start: { state?: ClientState; from?: string; to?: string } }) {
  const { range, setRange, from, to } = useDateRange(90, start);
  const [state, setState] = useState<ClientState | "all">(start.state ?? "all");
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const rowLink = useRowLink();
  const navigate = useNavigate();
  // The address keeps the dates and the state, so coming back from an order finds the same list.
  useEffect(() => {
    void navigate({ to: "/client/order-status", search: { state: state === "all" ? undefined : state, from, to }, replace: true });
  }, [navigate, state, from, to]);
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(typed.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [typed]);
  const filters = { from, to, state: state === "all" ? undefined : state, q: q || undefined, page };
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ["client-portal", "status", filters],
    queryFn: () => fetchClientStatus(filters),
    placeholderData: keepPreviousData,
    refetchInterval: 120_000,
  });
  const older = data?.older_open;

  return (
    <>
      <PageHeader title="Order Status" description="Where each order is and for how long. Press an order to see its details." />
      {isLoading ? (
        <LoadingState label="Loading your orders…" />
      ) : !data ? (
        <ErrorState title="Couldn't load your orders" error={error} onRetry={() => refetch()} />
      ) : !data.linked ? (
        <NoClient />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <TableSearch value={typed} onChange={setTyped} placeholder="Order no., PO, store or area" className="max-w-md" />
            <DateRangeControl
              range={range}
              onChange={(r) => {
                setRange(r);
                setPage(1);
              }}
            />
          </div>
          <ViewTabs
            label="State"
            views={[{ key: "all" as const, label: "All" }, ...(state === "cancelled" ? CLIENT_STATES : statesShown(data.figures.states)).map((key) => ({ key, label: clientState(key).label }))]}
            value={state}
            counts={{ all: data.figures.total.orders + data.figures.states.cancelled.orders, ...Object.fromEntries(CLIENT_STATES.map((k) => [k, data.figures.states[k].orders])) }}
            onChange={(k) => {
              setState(k);
              setPage(1);
            }}
          />
          {!!older?.orders && older.from && (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              {plural(older.orders, "older order")} still open before these dates.
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setRange({ from: new Date(`${older.from}T00:00:00`), to: range.to });
                  setPage(1);
                }}
              >
                Show older orders
              </Button>
            </p>
          )}
          {!data.orders.length ? (
            <EmptyState icon={ClipboardList} title="No orders here" description={q ? "Nothing matches the search." : "Pick other dates or another state."} />
          ) : (
            <>
              <ul className="space-y-2 md:hidden">
                {data.orders.map((o) => (
                  <li key={o.id}>
                    <Link to={TO} params={{ id: String(o.id) }} className="surface-panel flex items-center gap-3 p-3 active:bg-muted/50">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-primary">{o.order_no}</span>
                          <StateBadge state={o.state} />
                        </div>
                        <p className="text-sm font-medium">
                          <StoreCell o={o} part="store_name" />
                        </p>
                        <p className="text-xs text-muted-foreground">
                          <StoreCell o={o} part="location" />
                        </p>
                        <p className="text-sm font-semibold tabular-nums">{amountOf(o)}</p>
                        <p className="text-xs text-muted-foreground">
                          Order age {plural(o.order_days, "day")}
                          {o.state_days != null && ` · In this state ${plural(o.state_days, "day")}`}
                        </p>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
              <div className="surface-panel hidden md:block">
                <ScrollTable label="Order status">
                  <table className="w-full min-w-[700px] text-sm">
                    <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground [&_th]:px-2.5 [&_th]:py-2.5">
                      <tr>
                        <th>Order No.</th>
                        <th>Store Name</th>
                        <th>Area Name</th>
                        <th className="text-right">Amount</th>
                        <th>State</th>
                        <th className="w-20 text-right">Order Age</th>
                        <th className="w-24 text-right">Current State Age</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.orders.map((o) => {
                        const { className, ...row } = rowLink({ to: TO, params: { id: String(o.id) } });
                        return (
                          <tr key={o.id} {...row} className={cn("border-b last:border-0 hover:bg-muted/40 [&>td]:px-2.5 [&>td]:py-2.5", className)}>
                            <td className="whitespace-nowrap">
                              <Link to={TO} params={{ id: String(o.id) }} className="font-semibold text-primary hover:underline">
                                {o.order_no}
                              </Link>
                              <span className="block text-xs text-muted-foreground">{day(o.date)}</span>
                            </td>
                            <td className="max-w-[220px] font-medium">
                              <StoreCell o={o} part="store_name" />
                            </td>
                            <td className="max-w-[180px]">
                              <StoreCell o={o} part="location" />
                            </td>
                            <td className="whitespace-nowrap text-right font-semibold tabular-nums">{amountOf(o)}</td>
                            <td>
                              <StateBadge state={o.state} />
                            </td>
                            <td className="whitespace-nowrap text-right tabular-nums">{plural(o.order_days, "day")}</td>
                            <td className="whitespace-nowrap text-right tabular-nums">{o.state_days == null ? "–" : plural(o.state_days, "day")}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </ScrollTable>
              </div>
              <p className="text-xs text-muted-foreground">Ages are in working days; Sundays are not counted. Amounts are before GST.</p>
              <Pager page={page} pages={data.pages} onPage={setPage} />
            </>
          )}
        </div>
      )}
    </>
  );
}

/** The six states in a row, with the one the order is in marked. */
function StateSteps({ state }: { state: ClientState }) {
  const at = CLIENT_STEPS.indexOf(state);
  return (
    <ol className="grid grid-cols-3 gap-x-2 gap-y-3 sm:grid-cols-6" aria-label="Progress of the order">
      {CLIENT_STEPS.map((key, i) => (
        <li key={key} aria-current={i === at ? "step" : undefined} className="space-y-1.5">
          <span className={cn("block h-1.5 rounded-full", i < at || state === "completed" ? "bg-primary" : i === at ? "bg-brand-orange" : "bg-muted")} aria-hidden />
          <span className={cn("block text-xs", i === at ? "font-semibold" : "text-muted-foreground")}>{clientState(key).label}</span>
        </li>
      ))}
    </ol>
  );
}

/** One order in full: what the client needs, with no rates and no names of staff. */
export function OrderDetailsPage({ id }: { id: number }) {
  const { data: o, error, isLoading, refetch } = useQuery({ queryKey: ["client-portal", "order", id], queryFn: () => fetchClientOrder(id), refetchInterval: 120_000 });
  if (isLoading) return <LoadingState label="Loading the order…" />;
  if (!o) return <ErrorState title="Couldn't load this order" error={error} onRetry={() => refetch()} />;
  return (
    <>
      <PageHeader
        title={o.order_no}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StateBadge state={o.state} />
            <span>{clientState(o.state).means}</span>
          </span>
        }
        crumbs={[{ label: "Order Status", to: "/client/order-status" }, { label: o.order_no }]}
      />
      <div className="space-y-5">
        {o.state !== "cancelled" && (
          <Panel title="Progress">
            <StateSteps state={o.state} />
          </Panel>
        )}
        <Panel title="Order details">
          <Facts
            rows={[
              ["Amount (before GST)", amountOf(o)],
              ["Order date", day(o.date)],
              o.state === "cancelled" ? ["Cancelled on", day(o.state_since)] : ["Order age", o.state === "completed" ? `Completed in ${plural(o.order_days, "working day")}` : plural(o.order_days, "working day")],
              ["Current state age", o.state_days == null ? null : `${plural(o.state_days, "working day")}, since ${day(o.state_since)}`],
              ["PO number", o.po_number],
              ["Stores installed", `${o.stores_installed} of ${o.store_count}`],
              ["Quantity", `${plural(o.order_qty, "piece")}, ${o.total_sft.toLocaleString("en-IN", { maximumFractionDigits: 2 })} sft`],
              ["Work", o.work_details, true],
            ]}
          />
        </Panel>
        <Panel title="Stores and lines">
          <div className="space-y-4">
            <OrderBody order={o} />
          </div>
        </Panel>
      </div>
    </>
  );
}
