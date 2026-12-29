import { SumInput } from "@/components/ui/sum-input";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { removeCost, setCost, type CostItem } from "@/api/registers";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { friendlyError } from "@/lib/friendly-error";

/** The usual cost of a line item, from Reports or from the Master Library: the Super Admin's alone. */

export const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
export const unit = (piece: boolean) => (piece ? "piece" : "sq ft");
export const digits = (v: string) => v.replace(/[^\d.]/g, "");
export const isRate = (v: string) => /^\d+(\.\d+)?$/.test(v.trim());
export const failed = (e: unknown) => toast.error("Not done", { description: friendlyError(e) });
const num = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

/** Every page that a cost changes. An order's expenses are kept under its own key. */
export function useCostRefresh() {
  const qc = useQueryClient();
  return () => Promise.all(["production-costs", "overheads", "register", "profit-order", "order"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

export function CostDialog({ item, onClose }: { item: CostItem; onClose: () => void }) {
  const refresh = useCostRefresh();
  const [rate, setRate] = useState(item.now ? String(item.now.rate) : "");
  const [from, setFrom] = useState(today());
  const save = useMutation({
    mutationFn: () => setCost(item.id, { rate: Number(rate), from }),
    onSuccess: async () => {
      await refresh();
      toast.success(`Cost of ${item.name} saved`);
      onClose();
    },
    onError: failed,
  });
  const remove = useMutation({ mutationFn: removeCost, onSuccess: refresh, onError: failed });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{item.name}</DialogTitle>
          <DialogDescription>What one {unit(item.per_piece)} costs you to make. Type 0 if it costs nothing.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (isRate(rate) && from) save.mutate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="cost-rate">Cost (₹ per {unit(item.per_piece)})</Label>
              <SumInput id="cost-rate" value={rate} onValue={setRate} autoFocus />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cost-from">From</Label>
              <Input id="cost-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
          </div>
          {item.history.length > 0 && (
            <ul className="divide-y rounded-lg border text-sm">
              {item.history.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-3 px-3 py-1.5">
                  <span>From {day(h.from)}</span>
                  <span className="ml-auto font-semibold tabular-nums">₹{num(h.rate)} per {unit(h.per_piece)}</span>
                  <Button type="button" size="icon" variant="ghost" className="h-8 w-8" disabled={remove.isPending} onClick={() => remove.mutate(h.id)} aria-label={`Remove the cost from ${day(h.from)}`}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!isRate(rate) || !from || save.isPending}>Save the cost</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
