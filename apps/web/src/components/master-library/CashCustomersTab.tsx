import { NameText } from "@/components/common/NameText";
import { useDeferredValue, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Pencil, SearchX } from "lucide-react";
import { fetchCashCustomers, masterKeys, type CashCustomer, type MasterEntry } from "@/api/masterLibrary";
import { useTableTools } from "@/components/common/TableTools";
import { TableStateRow } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/lib/auth-store";
import { EntryDialog } from "./EntryDialog";
import { entriesQuery } from "./MasterListTab";
import { ArchivedBadge, SearchBox, SkeletonRows } from "./shared";

const COLS = 7;
const none = <span className="text-muted-foreground">—</span>;

/**
 * Every cash customer, apart from the clients (owner, 2026-12-29): the people typed on "Cash Customer"
 * orders, and those saved as clients of their own before that. None has an SBDC number.
 */
export function CashCustomersTab() {
  const canEdit = !!useAuth().user?.is_super_admin;
  const { data, isPending, error, refetch } = useQuery({ queryKey: masterKeys.cash, queryFn: fetchCashCustomers, staleTime: 30_000 });
  const { data: clients } = useQuery(entriesQuery("CLIENT"));
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<MasterEntry | null>(null);
  const search = useDeferredValue(q.trim().toLowerCase());
  const listed = useMemo(
    () => (data?.customers ?? []).filter((c) => !search || [c.name, c.phone, c.area, c.last_order?.order_no, ...c.csms].some((v) => (v ?? "").toLowerCase().includes(search))),
    [data, search],
  );
  const t = useTableTools(listed, {
    Name: (c) => c.name,
    Phone: (c) => c.phone ?? "",
    Area: (c) => c.area ?? "",
    CSM: (c) => c.csms,
    Orders: { number: (c) => c.orders },
    "Last order": { date: (c) => c.last_order?.date ?? null },
  });
  const entryOf = (c: CashCustomer) => (c.client_id ? clients?.entries.find((e) => e.id === c.client_id) : undefined);

  return (
    <>
      <div className="surface-panel mb-3 flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
        <SearchBox value={q} onChange={setQ} placeholder="Search name, phone, area or CSM" />
        {t.clearFilters}
        <span className="text-xs text-muted-foreground sm:ml-auto" aria-live="polite">{data ? `${t.rows.length} shown` : ""}</span>
      </div>
      <div className="surface-panel overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="bg-orange-500/5 hover:bg-orange-500/5">
              <TableHead>Name{t.filter("Name")}</TableHead>
              <TableHead>Phone{t.filter("Phone")}</TableHead>
              <TableHead className="hidden sm:table-cell">Area{t.filter("Area")}</TableHead>
              <TableHead className="hidden md:table-cell">CSM{t.filter("CSM")}</TableHead>
              <TableHead className="text-right">Orders{t.filter("Orders")}</TableHead>
              <TableHead className="hidden sm:table-cell">Last order{t.filter("Last order")}</TableHead>
              <TableHead className="w-px text-right"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isPending ? (
              <SkeletonRows cols={COLS} />
            ) : error ? (
              <TableStateRow colSpan={COLS} error={error} onRetry={() => refetch()} />
            ) : t.rows.length === 0 ? (
              <TableStateRow
                colSpan={COLS}
                empty={search || t.narrowed ? { icon: SearchX, title: "Nothing matches" } : { title: "No cash customers yet", description: "They are listed here once a CSM opens an order for Cash Customer." }}
              />
            ) : (
              t.rows.map((c) => {
                const entry = entryOf(c);
                return (
                  <TableRow key={c.key}>
                    <TableCell className="py-2.5">
                      <span className="font-medium"><NameText>{c.name}</NameText></span> {!c.is_active && <ArchivedBadge />}
                      <div className="text-xs text-muted-foreground sm:hidden">{c.area}</div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">{c.phone ? <a href={`tel:${c.phone}`} className="text-primary hover:underline">{c.phone}</a> : none}</TableCell>
                    <TableCell className="hidden sm:table-cell">{c.area || none}</TableCell>
                    <TableCell className="hidden text-xs md:table-cell">{c.csms.join(", ") || none}</TableCell>
                    <TableCell className="text-right tabular-nums">{c.orders}</TableCell>
                    <TableCell className="hidden whitespace-nowrap text-xs sm:table-cell">
                      {c.last_order ? (
                        <>
                          <Link to="/admin/orders/$id" params={{ id: String(c.last_order.id) }} className="font-mono font-medium text-primary hover:underline">{c.last_order.order_no}</Link>
                          <div className="text-muted-foreground">{format(new Date(c.last_order.date), "dd MMM yyyy")}</div>
                        </>
                      ) : none}
                    </TableCell>
                    <TableCell className="py-1.5 text-right">
                      {canEdit && entry && (
                        <Button variant="ghost" size="sm" onClick={() => setEditing(entry)} aria-label={`Edit ${c.name}`}>
                          <Pencil className="h-4 w-4 sm:mr-1.5" /> <span className="hidden sm:inline">Edit</span>
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>
      <EntryDialog kind="CLIENT" open={!!editing} entry={editing} entries={clients?.entries ?? []} onClose={() => setEditing(null)} />
    </>
  );
}
