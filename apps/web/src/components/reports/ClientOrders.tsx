import { useDeferredValue, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Download, Loader2, SearchX } from "lucide-react";
import { toast } from "sonner";
import { downloadRegister, emailRegister, fetchClientOrders, fetchRegister, type Book, type ClientOrdersRow } from "@/api/registers";
import { NameText } from "@/components/common/NameText";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ErrorState, LoadingState, TableStateRow } from "@/components/layout/PageStates";
import { PageHeader } from "@/components/layout/PageHeader";
import { SearchBox, SkeletonRows } from "@/components/master-library/shared";
import { EmailExportDialog } from "@/components/orders/EmailExportDialog";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { rowOpen } from "@/hooks/useRowLink";
import { friendlyError } from "@/lib/friendly-error";
import { BookView } from "./BookView";
import { day, Tag } from "./register-parts";

/** Every order of a client or a cash customer, for the admin (owner, 2026-12-31). */
export interface ClientOrdersSearch {
  who?: string;
  view?: "detailed";
}

const COLS = 6;
const SHOWN = 100;

export function ClientOrdersPage({ search, onSearch }: { search: ClientOrdersSearch; onSearch: (s: ClientOrdersSearch) => void }) {
  return search.who ? <OneClient key={search.who} who={search.who} detailed={search.view === "detailed"} onSearch={onSearch} /> : <ClientList onOpen={(who) => onSearch({ who })} />;
}

function ClientList({ onOpen }: { onOpen: (who: string) => void }) {
  const { data, isPending, error, refetch } = useQuery({ queryKey: ["client-orders"], queryFn: fetchClientOrders });
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | "clients" | "cash">("all");
  const [limit, setLimit] = useState(SHOWN);
  const text = useDeferredValue(q.trim().toLowerCase());
  const all = useMemo(() => data?.clients ?? [], [data]);
  const listed = useMemo(
    () => all.filter((c) => (kind === "all" || (kind === "cash") === c.is_cash) && (!text || [c.name, c.code, c.phone, c.area].some((v) => (v ?? "").toLowerCase().includes(text)))),
    [all, kind, text],
  );
  const t = useTableTools(listed, {
    Client: (c: ClientOrdersRow) => c.name,
    Orders: { number: (c: ClientOrdersRow) => c.orders },
    Open: { number: (c: ClientOrdersRow) => c.open },
    Closed: { number: (c: ClientOrdersRow) => c.orders - c.open },
    "Last order": { date: (c: ClientOrdersRow) => c.last },
  });
  return (
    <>
      <PageHeader title="Client Orders" description="Press a client or a cash customer to see all their orders." crumbs={[{ label: "Client Orders" }]} />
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
              <TableHead className="text-right">Orders{t.filter("Orders")}</TableHead>
              <TableHead className="hidden text-right sm:table-cell">Open{t.filter("Open")}</TableHead>
              <TableHead className="hidden text-right sm:table-cell">Closed{t.filter("Closed")}</TableHead>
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
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    {c.phone && <span className="tabular-nums">{c.phone}</span>}
                    {c.area && <div className="text-xs text-muted-foreground">{c.area}</div>}
                  </TableCell>
                  <TableCell className="text-right text-base font-bold tabular-nums text-[#1557c4] dark:text-[#7db1ff]">{c.orders}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{c.open}</TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{c.orders - c.open}</TableCell>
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
    </>
  );
}

function OneClient({ who, detailed, onSearch }: { who: string; detailed: boolean; onSearch: (s: ClientOrdersSearch) => void }) {
  const query = { who, view: detailed ? ("detailed" as const) : ("simple" as const) };
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["register", "orders", query], queryFn: () => fetchRegister<Book & { period: string }>("orders", query) });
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
      <ViewTabs
        className="mb-4"
        label="View"
        views={[{ key: "simple", label: "Simple" }, { key: "detailed", label: "Detailed" }]}
        value={detailed ? "detailed" : "simple"}
        onChange={(v) => onSearch({ who, view: v === "detailed" ? "detailed" : undefined })}
      />
      {isLoading ? <LoadingState label="Loading the orders…" /> : !data ? <ErrorState error={error} onRetry={() => refetch()} /> : <BookView key={query.view} name="orders" simple={!detailed} data={data} isSuper={false} />}
    </>
  );
}
