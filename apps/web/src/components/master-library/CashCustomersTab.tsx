import { NameText } from "@/components/common/NameText";
import { useDeferredValue, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Pencil, SearchX, UserPlus } from "lucide-react";
import { fetchCashCustomers, masterKeys, type CashCustomer, type MasterEntry } from "@/api/masterLibrary";
import { useTableTools } from "@/components/common/TableTools";
import { TableStateRow } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/lib/auth-store";
import { EditCashDialog, MoveCashDialog } from "./CashCustomerDialogs";
import { EntryDialog } from "./EntryDialog";
import { entriesQuery } from "./MasterListTab";
import { ArchivedBadge, SearchBox, SkeletonRows } from "./shared";

const COLS = 7;
const none = <span className="text-muted-foreground">—</span>;

/**
 * Every cash customer, apart from the clients (owner, 2026-12-29): the people typed on "Cash Customer"
 * orders, and those saved as clients of their own before that. None has an SBDC number. The admin
 * corrects their details and moves them to a client (owner, 2026-12-31).
 */
export function CashCustomersTab() {
  // One saved as a client is changed like any client: by the super admin.
  const isSuper = !!useAuth().user?.is_super_admin;
  const { data, isPending, error, refetch } = useQuery({ queryKey: masterKeys.cash, queryFn: fetchCashCustomers, staleTime: 30_000 });
  const { data: clients } = useQuery(entriesQuery("CLIENT"));
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<MasterEntry | null>(null);
  const [editingPerson, setEditingPerson] = useState<CashCustomer | null>(null);
  const [moving, setMoving] = useState<CashCustomer | null>(null);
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
                const canChange = c.client_id ? isSuper && !!entry : !!c.last_order;
                return (
                  <TableRow key={c.key}>
                    <TableCell className="py-2.5">
                      <span className="font-medium"><NameText>{c.name}</NameText></span> {!c.is_active && <ArchivedBadge />}
                      <div className="text-xs text-muted-foreground sm:hidden">{c.area}</div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">{c.phone ? <a href={`tel:${c.phone}`} className="text-primary hover:underline">{c.phone}</a> : none}</TableCell>
                    <TableCell className="hidden sm:table-cell">{c.area || none}</TableCell>
                    <TableCell className="hidden text-xs md:table-cell">{c.csms.join(", ") || none}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {c.orders > 0 ? <Link to="/admin/client-orders" search={{ who: c.client_id ? `c${c.client_id}` : `o${c.last_order!.id}` }} className="font-semibold text-primary hover:underline" aria-label={`All ${c.orders} orders of ${c.name}`}>{c.orders}</Link> : 0}
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap text-xs sm:table-cell">
                      {c.last_order ? (
                        <>
                          <Link to="/admin/orders/$id" params={{ id: String(c.last_order.id) }} className="font-mono font-medium text-primary hover:underline">{c.last_order.order_no}</Link>
                          <div className="text-muted-foreground">{format(new Date(c.last_order.date), "dd MMM yyyy")}</div>
                        </>
                      ) : none}
                    </TableCell>
                    <TableCell className="py-1.5 text-right">
                      {canChange && (
                        <div className="flex flex-col items-end sm:flex-row sm:justify-end sm:gap-1 lg:flex-col lg:items-start lg:gap-0 2xl:flex-row 2xl:justify-end">
                          <Button variant="ghost" size="sm" onClick={() => (entry ? setEditing(entry) : setEditingPerson(c))} aria-label={`Edit ${c.name}`}>
                            <Pencil className="h-4 w-4 lg:mr-1.5" /> <span className="hidden lg:inline">Edit</span>
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => setMoving(c)} aria-label={`Move ${c.name} to a client`} title="Move to client">
                            <UserPlus className="h-4 w-4 lg:mr-1.5" /> <span className="hidden lg:inline">Move to client</span>
                          </Button>
                        </div>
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
      <EditCashDialog customer={editingPerson} customers={data?.customers ?? []} onClose={() => setEditingPerson(null)} />
      <MoveCashDialog customer={moving} entry={moving ? entryOf(moving) : undefined} entries={clients?.entries ?? []} onClose={() => setMoving(null)} />
    </>
  );
}
