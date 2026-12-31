import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Check, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { mergeMasterEntries, moveCashCustomer, updateCashCustomer, type CashCustomer, type MasterEntry } from "@/api/masterLibrary";
import { errorText } from "@/components/layout/PageStates";
import { CashCustomerFields } from "@/components/orders/CashCustomerFields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/lib/auth-store";
import { NO_PERSON, personProblem, samePerson, type CashPerson } from "@/lib/cash-customer";
import { cn } from "@/lib/utils";
import { EntryDialog } from "./EntryDialog";
import { entryMatches } from "./names";
import { SearchBox } from "./shared";

const ordersText = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "order" : "orders"}`;
const tenDigits = (phone: string | null | undefined) => (phone ?? "").replace(/\D/g, "").slice(-10);

/** The admin corrects a cash customer's name, phone and area on every order they have (owner, 2026-12-31). */
export function EditCashDialog({ customer, customers, onClose }: { customer: CashCustomer | null; customers: CashCustomer[]; onClose: () => void }) {
  const qc = useQueryClient();
  const was: CashPerson = customer ? { name: customer.name, phone: customer.phone ?? "", area: customer.area ?? "" } : NO_PERSON;
  const [person, setPerson] = useState<CashPerson>(was);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  if ((customer?.key ?? null) !== openedFor) {
    setOpenedFor(customer?.key ?? null);
    setPerson(was);
  }
  const problem = personProblem(person);
  const phone = tenDigits(person.phone);
  /** Customers are told apart by phone, so taking another's number puts the two together. */
  const other = !problem && phone !== tenDigits(was.phone) ? customers.find((c) => !c.client_id && tenDigits(c.phone) === phone) : undefined;
  const save = useMutation({
    mutationFn: () => updateCashCustomer(customer!.last_order!.id, person),
    onSuccess: (r) => {
      // Orders, payments and bills everywhere show these details.
      void qc.invalidateQueries();
      toast.success("Saved", { description: `Changed on ${ordersText(r.orders)}.` });
      onClose();
    },
    onError: (e) => toast.error(errorText(e, "Could not save")),
  });
  const canSave = !problem && !samePerson(was, person) && !save.isPending;

  return (
    <Dialog open={!!customer} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit cash customer</DialogTitle>
          <DialogDescription>The new details show on {customer?.orders === 1 ? "this customer's order" : `all ${ordersText(customer?.orders ?? 0)} of this customer`}.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSave) save.mutate();
          }}
        >
          <CashCustomerFields idPrefix="edit-cash" value={person} onChange={setPerson} />
          {other && (
            <p className="flex items-start gap-1.5 text-sm text-orange-700 dark:text-orange-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              This phone is already {other.name}&rsquo;s. The two will become one customer in this list.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
            <Button type="submit" disabled={!canSave}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const SHOWN = 50;

/**
 * Moves a cash customer, with all their orders, to a client in the list or to a new one (owner,
 * 2026-12-31). One saved as a client before every CSM shared "Cash Customer" is folded into the
 * picked client, or becomes a client itself.
 */
export function MoveCashDialog({ customer, entry, entries, onClose }: { customer: CashCustomer | null; /** Its own record, for one saved as a client. */ entry?: MasterEntry; entries: MasterEntry[]; onClose: () => void }) {
  const qc = useQueryClient();
  // Adding a client is the super admin's, as on the Clients list.
  const canAdd = !!useAuth().user?.is_super_admin;
  const [q, setQ] = useState("");
  const [to, setTo] = useState<MasterEntry | null>(null);
  const [adding, setAdding] = useState(false);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  if ((customer?.key ?? null) !== openedFor) {
    setOpenedFor(customer?.key ?? null);
    setQ("");
    setTo(null);
    setAdding(false);
  }
  const phone = tenDigits(customer?.phone);
  const found = useMemo(() => {
    const same = (e: MasterEntry) => phone.length === 10 && tenDigits(e.contact_number) === phone;
    return entries
      .filter((e) => e.is_active && !e.is_cash && entryMatches(e, q))
      .map((e) => ({ e, same: same(e) }))
      .sort((a, b) => Number(b.same) - Number(a.same) || a.e.name.localeCompare(b.e.name));
  }, [entries, phone, q]);

  const move = useMutation({
    mutationFn: async () => {
      if (customer!.client_id) await mergeMasterEntries({ kind: "CLIENT", keep_id: to!.id, merge_ids: [customer!.client_id] });
      else await moveCashCustomer(customer!.last_order!.id, to!.id);
    },
    onSuccess: () => {
      // The orders carry the client's name everywhere now.
      void qc.invalidateQueries();
      toast.success(`${customer!.name} moved to ${to!.name}`);
      onClose();
    },
    onError: (e) => toast.error(errorText(e, "Could not move the customer")),
  });

  return (
    <>
      <Dialog open={!!customer && !adding} onOpenChange={(o) => !o && !move.isPending && onClose()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Move &ldquo;{customer?.name}&rdquo; to a client</DialogTitle>
            <DialogDescription>Pick a client{canAdd && ", or add this customer as a new one"}. All their orders move with them.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <SearchBox value={q} onChange={setQ} placeholder="Search the client" />
            {canAdd && (
              <Button type="button" variant="outline" onClick={() => setAdding(true)} disabled={move.isPending}>
                <Plus className="mr-1.5 h-4 w-4" /> New client
              </Button>
            )}
          </div>
          <ul className="max-h-64 overflow-y-auto rounded-lg border" aria-label="Clients">
            {found.slice(0, SHOWN).map(({ e, same }) => (
              <li key={e.id} className="border-b last:border-0">
                <button
                  type="button"
                  aria-pressed={to?.id === e.id}
                  onClick={() => setTo(e)}
                  className={cn("flex min-h-10 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted/60", to?.id === e.id && "bg-primary/10 font-medium")}
                >
                  <span>{e.name}{same && <span className="ml-2 text-xs font-normal text-orange-700 dark:text-orange-300">Same phone</span>}</span>
                  {to?.id === e.id ? <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden /> : <span className="shrink-0 font-mono text-xs text-muted-foreground">{e.code}</span>}
                </button>
              </li>
            ))}
            {found.length === 0 && <li className="p-4 text-center text-sm text-muted-foreground">No client matches.</li>}
            {found.length > SHOWN && <li className="p-2 text-center text-xs text-muted-foreground">{found.length - SHOWN} more. Type to narrow the list.</li>}
          </ul>
          {customer && to && (
            <div className="rounded-lg border border-orange-500/40 bg-orange-500/10 p-3 text-sm">
              <p className="flex flex-wrap items-center gap-2 font-medium">
                {customer.name} <ArrowRight className="h-4 w-4 shrink-0" aria-label="moves to" /> {to.name}
              </p>
              <p className="mt-1 text-muted-foreground">
                {ordersText(customer.orders)} will show {to.name}. Bills and payments already made stay the same. {to.no_bill ? "Orders with no bill yet stay in Payments." : "Orders with no bill yet go to Accounts for billing."} Moving them back means changing each order by hand.
              </p>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={move.isPending}>Cancel</Button>
            <Button type="button" onClick={() => move.mutate()} disabled={!to || move.isPending}>
              {move.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Move to client
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <EntryDialog
        kind="CLIENT"
        open={!!customer && adding}
        entry={entry ?? null}
        entries={entries}
        start={customer ? (entry ? { is_cash: false } : { contact_person: customer.name, contact_number: customer.phone ?? "", address: customer.area ?? "" }) : undefined}
        startName={customer?.name}
        onSaved={(saved) => {
          // One saved as a client is that client now; anyone else still has their orders to move.
          if (entry) onClose();
          else setTo(saved);
        }}
        onClose={() => setAdding(false)}
      />
    </>
  );
}
