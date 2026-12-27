import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { fuelCardsQuery, saveFuelCard, type FuelCard } from "@/api/fuelCards";
import { PickList } from "@/components/common/PickList";
import { useTableTools } from "@/components/common/TableTools";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useAddLink, useLinkParam } from "@/hooks/useLinkParam";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

const TH = "px-4 py-2.5 text-left font-medium text-muted-foreground";
const TD = "px-4 py-2.5";

/**
 * Credit cards that pay for fuel, and the vehicles each is given to (owner, 2026-12-27). The Admin
 * has this in Master Library, Cost Control as a page of its own.
 */
export function FuelCardsPanel() {
  const { data, isLoading, error, refetch } = useQuery(fuelCardsQuery);
  const [open, setOpen] = useState<FuelCard | "new" | null>(null);
  useAddLink("fuel-card", true, () => setOpen("new"));
  const t = useTableTools(
    data?.cards,
    {
      "Short name": (c) => c.short_name,
      Bank: (c) => c.bank_name,
      Vehicles: (c) => c.vehicles.map((v) => v.reg_no),
      Status: (c) => (c.is_active ? "In use" : "Not in use"),
    },
    { more: (c) => `${c.short_name} ${c.bank_name} ${c.vehicles.map((v) => v.reg_no).join(" ")}`, placeholder: "Search cards or vehicles" },
  );
  useLinkParam("find", t.search);
  if (isLoading) return <LoadingState label="Loading credit cards…" />;
  if (!data) return <ErrorState title="Couldn't load credit cards" error={error} onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 sm:min-w-72">{t.bar}</div>
        <Button onClick={() => setOpen("new")}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Add credit card
        </Button>
      </div>
      <div className="overflow-hidden rounded-xl border bg-card">
        <ScrollTable label="Credit cards">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-blue-500/5">
                <th scope="col" className={TH}>Card short name{t.filter("Short name")}</th>
                <th scope="col" className={TH}>Bank name{t.filter("Bank")}</th>
                <th scope="col" className={TH}>Vehicles{t.filter("Vehicles")}</th>
                <th scope="col" className={TH}>Status{t.filter("Status")}</th>
              </tr>
            </thead>
            <tbody>
              {t.rows.length === 0 && (
                <tr>
                  <td colSpan={4} className="p-8 text-center text-muted-foreground">
                    <CreditCard className="mx-auto mb-2 h-6 w-6" aria-hidden />
                    {t.narrowed ? "No credit card matches." : "No credit card yet. Add one, then give it to the vehicles it pays fuel for."}
                  </td>
                </tr>
              )}
              {t.rows.map((c) => (
                <tr key={c.id} data-focus={c.id} {...rowOpen(() => setOpen(c))} className={cn("border-b last:border-0 hover:bg-blue-500/5", ROW_CLASS, !c.is_active && "opacity-60")}>
                  <td className={cn(TD, "whitespace-nowrap font-medium text-primary")}>{c.short_name}</td>
                  <td className={cn(TD, "whitespace-nowrap")}>{c.bank_name}</td>
                  <td className={TD}>
                    {c.vehicles.length === 0 ? (
                      <span className="text-muted-foreground">Not given to a vehicle</span>
                    ) : (
                      <span className="flex flex-wrap gap-1">
                        {c.vehicles.map((v) => (
                          <Badge key={v.id} variant="outline" className="font-mono">{v.reg_no}</Badge>
                        ))}
                      </span>
                    )}
                  </td>
                  <td className={cn(TD, "whitespace-nowrap")}>
                    <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", c.is_active ? "border-success/30 bg-success/10 text-success" : "border-muted bg-muted text-muted-foreground")}>
                      {c.is_active ? "In use" : "Not in use"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
      {open && <CardDialog key={open === "new" ? "new" : open.id} card={open === "new" ? null : open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function CardDialog({ card, onClose }: { card: FuelCard | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { data } = useQuery(fuelCardsQuery);
  const [form, setForm] = useState({
    bank_name: card?.bank_name ?? "",
    short_name: card?.short_name ?? "",
    is_active: card?.is_active ?? true,
    vehicle_ids: card?.vehicles.map((v) => v.id) ?? [],
  });
  const save = useMutation({
    mutationFn: () => saveFuelCard(card?.id ?? null, { ...form, bank_name: form.bank_name.trim(), short_name: form.short_name.trim() }),
    onSuccess: ({ card: saved }) => {
      toast.success(card ? `${saved.short_name} saved` : `${saved.short_name} added`);
      qc.invalidateQueries({ queryKey: fuelCardsQuery.queryKey });
      qc.invalidateQueries({ queryKey: ["masters", "vehicles"] });
      onClose();
    },
    onError: (e) => toast.error("Could not save the credit card", { description: friendlyError(e) }),
  });
  // A vehicle no longer in use stays listed only while it holds this card.
  const vehicles = [...(data?.vehicles ?? []), ...(card?.vehicles.filter((v) => !v.is_active) ?? [])];
  const ready = !!form.bank_name.trim() && !!form.short_name.trim();

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !save.isPending) save.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>{card ? `Edit ${card.short_name}` : "Add credit card"}</DialogTitle>
            <DialogDescription>Only the names are kept. Do not type the card number, CVV or PIN.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="fc-bank">Bank name</Label>
                <Input id="fc-bank" value={form.bank_name} maxLength={100} onChange={(e) => setForm({ ...form, bank_name: e.target.value })} placeholder="HDFC Bank" />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="fc-short">Card short name</Label>
                <Input id="fc-short" value={form.short_name} maxLength={50} onChange={(e) => setForm({ ...form, short_name: e.target.value })} placeholder="HDFC Fuel 1" />
              </div>
            </div>
            <div className="grid gap-2">
              <Label>Vehicles <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <PickList
                label="Vehicles"
                value={form.vehicle_ids}
                onChange={(vehicle_ids) => setForm((f) => ({ ...f, vehicle_ids }))}
                options={vehicles.map((v) => ({ id: v.id, name: v.reg_no, detail: v.is_active ? v.type : `${v.type} · not in use` }))}
                empty="No vehicle yet."
              />
            </div>
            {card && (
              <label className="flex items-center justify-between gap-3 rounded-xl border p-3">
                <span>
                  <span className="block text-sm font-medium">In use</span>
                  <span className="block text-xs text-muted-foreground">A card not in use cannot be given to more vehicles.</span>
                </span>
                <Switch checked={form.is_active} onCheckedChange={(is_active) => setForm({ ...form, is_active })} aria-label="In use" />
              </label>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ready || save.isPending}>
              {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
