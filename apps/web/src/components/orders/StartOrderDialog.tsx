import { ClientName } from "@/components/common/ClientName";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiErrorMessage, csmLabel, fetchCsmOptions } from "@/api/allocation";
import { fetchNextOrderNumber, startOrder } from "@/api/orders";
import { fetchClientOwners } from "@/api/nameRequests";
import { checkOrderNo, currentYearCode } from "@/lib/order-number";
import { NO_PERSON, isSharedCash, personProblem, type CashPerson } from "@/lib/cash-customer";
import { ClientCombobox } from "./AutocompleteComboboxes";
import { CashCustomerFields } from "./CashCustomerFields";

/**
 * Allot Order: an admin opens an order for a CSM, who then adds its line items. The number field
 * shows ORD and this financial year's code as a fixed start (ORD26 now, ORD27 from 1 Apr 2027),
 * and takes only the last four digits, typed by the admin: nothing is filled in. The next free
 * number is shown below as a hint. Fewer than four digits are padded: 21 is ORD260021.
 */
export function StartOrderDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [digits, setDigits] = useState("");
  const [client, setClient] = useState("");
  const [person, setPerson] = useState<CashPerson>(NO_PERSON);
  const [csmId, setCsmId] = useState<number | null>(null);

  const { data: series } = useQuery({
    queryKey: ["order-sequence", "next"],
    queryFn: fetchNextOrderNumber,
    enabled: open,
    staleTime: 0,
  });
  const { data: csmData } = useQuery({
    queryKey: ["work-jobs", "csm-options"],
    queryFn: fetchCsmOptions,
    enabled: open,
  });
  const csms = useMemo(
    () => [...(csmData?.csms ?? [])].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" })),
    [csmData],
  );

  // The client's own CSM and backup (D8): only they may hold its orders, so the list narrows to them.
  const pickedClient = client.trim();
  const cash = isSharedCash(pickedClient);
  const { data: owners } = useQuery({
    queryKey: ["clients", "owners", pickedClient.toLowerCase()],
    queryFn: () => fetchClientOwners(pickedClient),
    enabled: open && pickedClient.length > 0,
    retry: false,
    staleTime: 60_000,
  });
  // Each branch has its own: where a branch has none, any CSM of that branch may take the order.
  const csmChoices = useMemo(
    () =>
      csms.filter((c) => {
        const own = owners?.branches?.find((b) => b.branch_id === c.branch_id);
        return !own?.csm || own.csm.id === c.id || own.backup?.id === c.id;
      }),
    [csms, owners],
  );
  useEffect(() => {
    if (!owners?.csm) return;
    setCsmId((cur) => (cur && csmChoices.some((c) => c.id === cur) ? cur : owners.csm!.id));
  }, [owners, csmChoices]);

  const suggested = series?.next ?? undefined;
  // The server's year code, so a computer with the wrong date can't move the year.
  const yy = series?.yearCode ?? currentYearCode();
  const usedUp = !!series && series.next === null;

  useEffect(() => {
    if (!open) return;
    setClient("");
    setPerson(NO_PERSON);
    setCsmId(null);
    setDigits("");
  }, [open]);

  const prefix = `ORD${yy}`;
  const typed = digits !== "";
  const check = checkOrderNo(`${prefix}${digits.padStart(4, "0")}`, yy);
  const number = check.ok ? check.order_no : `${prefix}${digits}`;

  const save = useMutation({
    mutationFn: () =>
      startOrder({
        client_name: client.trim(),
        ...(cash && { cash_customer: person }),
        csm_user_id: csmId!,
        // The suggestion itself goes through the sequence, so the series moves on.
        order_no: number === suggested ? null : number,
      }),
    onSuccess: (order) => {
      const csmName = csms.find((c) => c.id === csmId)?.name ?? "the CSM";
      toast.success(`Order ${order.order_no} allotted to ${csmName}`, {
        description: "They have been told to add its line items.",
      });
      qc.invalidateQueries({ queryKey: ["orders"] });
      qc.invalidateQueries({ queryKey: ["order-sequence"] });
      onClose();
    },
    onError: (err) => {
      toast.error(apiErrorMessage(err, "Could not allot the order"));
      qc.invalidateQueries({ queryKey: ["order-sequence"] });
    },
  });

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Allot Order</DialogTitle>
          <DialogDescription>
            Give it a number, a client and a CSM. The CSM adds the line items.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="start-order-no">Order number</Label>
            <div className="relative">
              <span
                className="pointer-events-none absolute inset-y-0 left-3 flex items-center font-mono text-base text-primary md:text-sm"
                aria-hidden
              >
                {prefix}
              </span>
              <Input
                id="start-order-no"
                value={digits}
                // Digits only, four at most: anything else is not taken.
                onChange={(e) => setDigits(e.target.value.replace(/\D/g, "").slice(0, 4))}
                placeholder=""
                maxLength={4}
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                className="font-mono"
                style={{ paddingLeft: `calc(0.75rem + ${prefix.length}ch)` }}
                aria-label={`Order number, the four digits after ${prefix}`}
                aria-invalid={typed && !check.ok}
                aria-describedby="start-order-no-hint"
              />
            </div>
            {/* One line of help or error, so the dialog doesn't jump as the number is typed. */}
            {typed && !check.ok ? (
              <p id="start-order-no-hint" className="text-xs text-destructive">
                {check.error}
              </p>
            ) : usedUp && !typed ? (
              <p id="start-order-no-hint" className="text-xs text-destructive">
                Order numbers for this financial year are used up (ORD{yy}9999). Contact the super admin.
              </p>
            ) : (
              <p id="start-order-no-hint" className="text-xs text-muted-foreground">
                {typed && digits.length < 4 ? `Will be ${number}. ` : `Type the 4 digits after ORD${yy}. `}
                {suggested ? `Next free: ${suggested.slice(-4)}.` : ""}
              </p>
            )}
          </div>
          <div className="grid gap-2">
            <Label htmlFor="start-order-client">Client</Label>
            <ClientCombobox standard id="start-order-client" value={client} onChange={setClient} />
          </div>
          {cash && <CashCustomerFields idPrefix="start-cash" value={person} onChange={setPerson} />}
          <div className="grid gap-2">
            <Label>CSM</Label>
            <Select value={csmId ? String(csmId) : undefined} onValueChange={(v) => setCsmId(Number(v))}>
              <SelectTrigger aria-label="CSM">
                <SelectValue placeholder="Pick the CSM" />
              </SelectTrigger>
              <SelectContent>
                {csmChoices.map((c) => (
                  <SelectItem key={c.id} value={String(c.id)}>
                    {csmLabel(c)}
                    {owners?.branches?.some((b) => b.backup?.id === c.id) ? " (backup)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {owners?.csm ? (
              <p className="text-xs text-muted-foreground">
                <ClientName name={owners.name} /> is {owners.csm.name}&rsquo;s client{owners.backup ? `, with ${owners.backup.name} as backup` : ""}.
              </p>
            ) : owners ? (
              <p className="text-xs text-muted-foreground">An open client: any CSM.</p>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!check.ok || !client.trim() || (cash && !!personProblem(person)) || !csmId || save.isPending}
            onClick={() => save.mutate()}
          >
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Allot Order
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
