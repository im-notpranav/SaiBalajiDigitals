import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Download, Loader2, Plus, SearchX } from "lucide-react";
import { toast } from "sonner";
import { fetchMasterEntries, masterKeys } from "@/api/masterLibrary";
import { downloadRegister, emailRegister, fetchClientOrders, fetchOneClientOrders, fetchRegister, type Book, type ClientOrdersRow, type OrderCounts } from "@/api/registers";
import { NameText } from "@/components/common/NameText";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ErrorState, LoadingState, TableStateRow } from "@/components/layout/PageStates";
import { PageHeader } from "@/components/layout/PageHeader";
import { EntryDialog } from "@/components/master-library/EntryDialog";
import { SearchBox, SkeletonRows } from "@/components/master-library/shared";
import { EmailExportDialog } from "@/components/orders/EmailExportDialog";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { rowOpen } from "@/hooks/useRowLink";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { BookView } from "./BookView";
import { day, Rs, rs, Tag } from "./register-parts";

/** Every order of a client or a cash customer, for the admin (owner, 2026-12-31). */
export interface ClientOrdersSearch {
  who?: string;
  view?: "detailed";
}

/** The register of one client with each order's state after its number: Open, Closed or Cancelled. */
function withState<B extends Book>(book: B, cancelled: number[]): B {
  const gone = new Set(cancelled);
  const { view } = book;
  const at = view.stack.findIndex((s) => s.keys.includes("order_no")) + 1;
  return {
    ...book,
    view: {
      ...view,
      cols: [...view.cols, { key: "state", head: "Status", kind: "text", w: 12 }],
      stack: [...view.stack.slice(0, at), { keys: ["state"], w: 10 }, ...view.stack.slice(at)],
      rows: view.rows.map((r) => ({ ...r, state: gone.has(Number(r.order_id)) ? "Cancelled" : r.closed ? "Closed" : "Open" })),
    },
  };
}

const COLS = 6;
const SHOWN = 100;

export function ClientOrdersPage({ search, onSearch }: { search: ClientOrdersSearch; onSearch: (s: ClientOrdersSearch) => void }) {
  return search.who ? <OneClient key={search.who} who={search.who} detailed={search.view === "detailed"} onSearch={onSearch} /> : <ClientList onOpen={(who) => onSearch({ who })} />;
}

const closedOf = (c: OrderCounts) => ({ orders: c.orders - c.open, amount: c.amount - c.open_amount });

/** The rows together. Every cash customer is in the shared cash client too, so is not added to it again. */
function sumOf(rows: ClientOrdersRow[]): OrderCounts {
  const shared = rows.some((c) => c.all_cash);
  const sum: OrderCounts = { orders: 0, open: 0, cancelled: 0, amount: 0, open_amount: 0 };
  for (const c of rows) {
    if (shared && c.key.startsWith("o")) continue;
    sum.orders += c.orders;
    sum.open += c.open;
    sum.cancelled += c.cancelled;
    sum.amount += c.amount;
    sum.open_amount += c.open_amount;
  }
  return sum;
}

/** All, open and closed orders, each with its amount beside it (owner, 2027-01-01). */
function Totals({ of: c }: { of: OrderCounts }) {
  const boxes = [
    { label: "Total orders", orders: c.orders, amount: c.amount, cancelled: 0 },
    { label: "Open orders", orders: c.open, amount: c.open_amount, cancelled: 0 },
    { label: "Closed orders", ...closedOf(c), cancelled: c.cancelled },
  ];
  return (
    <section aria-label="Orders and amounts" className="mb-3">
      <div className="grid gap-2 sm:grid-cols-3">
        {boxes.map((b) => (
          <div key={b.label} className="rounded-xl border bg-card p-3">
            <span className="block text-sm text-muted-foreground">{b.label}</span>
            <span className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-2xl font-bold tabular-nums text-[#1557c4] dark:text-[#7db1ff]">{b.orders.toLocaleString("en-IN")}</span>
              <span className="text-lg font-bold tabular-nums">{rs(b.amount)}</span>
            </span>
            {b.cancelled > 0 && <span className="block text-sm text-muted-foreground">Of which cancelled: {b.cancelled}</span>}
          </div>
        ))}
      </div>
      <p className="mt-1.5 text-[13px] text-muted-foreground">Amounts are without tax.{c.cancelled > 0 && " A cancelled order is counted as closed, and its amount is left out."}</p>
    </section>
  );
}

/** How many orders with their amount under it, in the table. */
function CountCell({ orders, amount, strong, children }: { orders: number; amount: number; strong?: boolean; children?: ReactNode }) {
  return (
    <>
      <div className={strong ? "text-base font-bold text-[#1557c4] dark:text-[#7db1ff]" : "font-semibold"}>{orders}</div>
      {orders > 0 && <Rs v={amount} strong={strong} />}
      {children}
    </>
  );
}

function ClientList({ onOpen }: { onOpen: (who: string) => void }) {
  const { data, isPending, error, refetch } = useQuery({ queryKey: ["client-orders"], queryFn: fetchClientOrders });
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | "clients" | "cash">("all");
  const [limit, setLimit] = useState(SHOWN);
  const [adding, setAdding] = useState(false);
  const qc = useQueryClient();
  // Only the Super Admin adds a client to the list, here as in Master Library.
  const { user } = useAuth();
  const canAdd = user?.role === "ADMIN" && !!user.is_super_admin;
  const { data: library } = useQuery({ queryKey: masterKeys.entries("CLIENT"), queryFn: () => fetchMasterEntries("CLIENT"), enabled: canAdd && adding, staleTime: 30_000 });
  const text = useDeferredValue(q.trim().toLowerCase());
  const all = useMemo(() => data?.clients ?? [], [data]);
  const listed = useMemo(
    () => all.filter((c) => (kind === "all" || (kind === "cash") === c.is_cash) && (!text || [c.name, c.code, c.phone, c.area].some((v) => (v ?? "").toLowerCase().includes(text)))),
    [all, kind, text],
  );
  const t = useTableTools(listed, {
    Client: (c: ClientOrdersRow) => c.name,
    Orders: { number: (c: ClientOrdersRow) => c.orders },
    Amount: { number: (c: ClientOrdersRow) => c.amount, unit: "₹" },
    Open: { number: (c: ClientOrdersRow) => c.open },
    "Open amount": { number: (c: ClientOrdersRow) => c.open_amount, unit: "₹" },
    Closed: { number: (c: ClientOrdersRow) => c.orders - c.open },
    "Closed amount": { number: (c: ClientOrdersRow) => closedOf(c).amount, unit: "₹" },
    "Last order": { date: (c: ClientOrdersRow) => c.last },
  });
  return (
    <>
      <PageHeader
        title="Client Orders"
        description="Press a client or a cash customer to see all their orders."
        crumbs={[{ label: "Client Orders" }]}
        actions={
          canAdd && (
            <Button className="rounded-xl" onClick={() => setAdding(true)}>
              <Plus className="mr-2 h-4 w-4" aria-hidden /> Add client
            </Button>
          )
        }
      />
      {data && <Totals of={sumOf(t.rows)} />}
      <div className="surface-panel mb-3 flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
        <SearchBox value={q} onChange={setQ} placeholder="Search name, code, phone or area" />
        <ViewTabs
          label="Which clients"
          views={[{ key: "all", label: "All" }, { key: "clients", label: "Clients" }, { key: "cash", label: "Cash Customers" }]}
          value={kind}
          onChange={setKind}
        />
        {t.clearFilters}
        <span className="text-xs text-muted-foreground sm:ml-auto" aria-live="polite">{data ? `${t.rows.length} shown` : ""}</span>
      </div>
      <div className="surface-panel overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="bg-blue-500/5 hover:bg-blue-500/5">
              <TableHead>Client{t.filter("Client")}</TableHead>
              <TableHead className="hidden md:table-cell">Mobile / Area</TableHead>
              <TableHead className="py-1.5 text-right"><div>Orders{t.filter("Orders")}</div><div>Amount{t.filter("Amount")}</div></TableHead>
              <TableHead className="hidden py-1.5 text-right sm:table-cell"><div>Open{t.filter("Open")}</div><div>Amount{t.filter("Open amount")}</div></TableHead>
              <TableHead className="hidden py-1.5 text-right sm:table-cell"><div>Closed{t.filter("Closed")}</div><div>Amount{t.filter("Closed amount")}</div></TableHead>
              <TableHead className="hidden sm:table-cell">Last order{t.filter("Last order")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isPending ? (
              <SkeletonRows cols={COLS} />
            ) : error ? (
              <TableStateRow colSpan={COLS} error={error} onRetry={() => refetch()} />
            ) : t.rows.length === 0 ? (
              <TableStateRow colSpan={COLS} empty={text || t.narrowed || kind !== "all" ? { icon: SearchX, title: "Nothing matches" } : { title: "No clients yet" }} />
            ) : (
              t.rows.slice(0, limit).map((c) => (
                <TableRow key={c.key} {...rowOpen(() => onOpen(c.key))}>
                  <TableCell className="py-2.5">
                    <span className="font-semibold"><NameText>{c.name}</NameText></span> {c.is_cash && <Tag tone="orange">Cash</Tag>}
                    {c.code && <div className="text-xs text-muted-foreground">{c.code}</div>}
                    {c.phone && <div className="text-xs tabular-nums text-muted-foreground md:hidden">{c.phone}</div>}
                    {c.orders > 0 && (
                      <div className="mt-0.5 text-[13px] tabular-nums sm:hidden">
                        <div>Open {c.open}: {rs(c.open_amount)}</div>
                        <div>Closed {c.orders - c.open}: {rs(closedOf(c).amount)}</div>
                        {c.cancelled > 0 && <div className="text-muted-foreground">Of which cancelled: {c.cancelled}</div>}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    {c.phone && <span className="tabular-nums">{c.phone}</span>}
                    {c.area && <div className="text-xs text-muted-foreground">{c.area}</div>}
                  </TableCell>
                  <TableCell className="text-right align-top tabular-nums"><CountCell orders={c.orders} amount={c.amount} strong /></TableCell>
                  <TableCell className="hidden text-right align-top tabular-nums sm:table-cell"><CountCell orders={c.open} amount={c.open_amount} /></TableCell>
                  <TableCell className="hidden text-right align-top tabular-nums sm:table-cell">
                    <CountCell {...closedOf(c)}>
                      {c.cancelled > 0 && <div className="text-[13px] text-muted-foreground">Of which cancelled: {c.cancelled}</div>}
                    </CountCell>
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap sm:table-cell">{day(c.last)}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        {t.rows.length > limit && (
          <div className="border-t p-3 text-center">
            <Button variant="outline" size="sm" onClick={() => setLimit(limit + SHOWN)}>Show more</Button>
          </div>
        )}
      </div>
      {canAdd && (
        <EntryDialog
          kind="CLIENT"
          open={adding}
          entry={null}
          entries={library?.entries ?? []}
          onSaved={(client) => {
            // No orders yet, so it is last in the list: show it alone.
            setKind("all");
            setQ(client.name);
            void qc.invalidateQueries({ queryKey: ["client-orders"] });
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}

function OneClient({ who, detailed, onSearch }: { who: string; detailed: boolean; onSearch: (s: ClientOrdersSearch) => void }) {
  const query = { who, view: detailed ? ("detailed" as const) : ("simple" as const) };
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["register", "orders", query], queryFn: () => fetchRegister<Book & { period: string }>("orders", query) });
  const { data: one, isLoading: counting, error: countError, refetch: countAgain } = useQuery({ queryKey: ["client-orders", "one", who], queryFn: () => fetchOneClientOrders(who) });
  const [saving, setSaving] = useState(false);
  const download = async () => {
    setSaving(true);
    try {
      await downloadRegister("orders", query);
    } catch (e) {
      toast.error("Couldn't build the Excel file", { description: friendlyError(e) });
    } finally {
      setSaving(false);
    }
  };
  const shown = useMemo(() => data && one && withState(data, one.cancelled_ids), [data, one]);
  const name = data?.period ?? "Client Orders";
  return (
    <>
      <PageHeader
        title={name}
        description="Every order made for this client, open or closed."
        crumbs={[{ label: "Client Orders", to: "/admin/client-orders" }, { label: name }]}
        actions={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => onSearch({})}>
              <ArrowLeft className="mr-2 h-4 w-4" /> All clients
            </Button>
            {data && <EmailExportDialog report={`Orders Of ${name}`} send={(mail) => emailRegister("orders", query, mail)} />}
            <Button className="rounded-xl" onClick={download} disabled={saving || !data}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />} Download Excel
            </Button>
          </>
        }
      />
      {one && <Totals of={one.counts} />}
      <ViewTabs
        className="mb-4"
        label="View"
        views={[{ key: "simple", label: "Simple" }, { key: "detailed", label: "Detailed" }]}
        value={detailed ? "detailed" : "simple"}
        onChange={(v) => onSearch({ who, view: v === "detailed" ? "detailed" : undefined })}
      />
      {isLoading || counting ? (
        <LoadingState label="Loading the orders…" />
      ) : !shown ? (
        <ErrorState error={error ?? countError} onRetry={() => void Promise.all([refetch(), countAgain()])} />
      ) : (
        <BookView key={query.view} name="orders" simple={!detailed} data={shown} isSuper={false} />
      )}
    </>
  );
}
