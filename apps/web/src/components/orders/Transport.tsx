import { SumInput } from "@/components/ui/sum-input";
import { useEffect, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchFarLocations } from "@/api/orders";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { inr } from "@/lib/format";
import { useTransportAsk } from "@/lib/transport-ask";

export const TRANSPORT_NOTE =
  "One or more stores are Out of Base City. Work out the up and down kilometres for all of them and enter one transportation rate for the whole order.";

/** The same, when the CSM picked transportation for an order with no store Out of Base City. */
export const TRANSPORT_PICKED_NOTE = "Enter the up and down kilometres and the rate per km. The charge is kilometres x rate, once for the whole order.";

/** The two boxes as typed. */
export interface TransportText {
  km: string;
  rate: string;
}
export const EMPTY_TRANSPORT: TransportText = { km: "", rate: "" };

/** The figures, or null while either one is missing. */
export const transportOf = (t: TransportText) => {
  const km = Number(t.km);
  const rate = Number(t.rate);
  return km > 0 && rate > 0 ? { km, rate } : null;
};
export const transportAmount = (t: TransportText) => {
  const v = transportOf(t);
  return v ? Math.round(v.km * v.rate * 100) / 100 : 0;
};

/** Which of these locations are Out of Base City, and what the transportation line is called (with no location too). */
export function useFarLocations(locations: string[], enabled = true) {
  const names = [...new Set(locations.map((l) => l.trim()).filter(Boolean))].sort();
  return useQuery({
    queryKey: ["out-of-base-city", names],
    queryFn: () => fetchFarLocations(names),
    enabled,
    staleTime: 60_000,
    placeholderData: (before) => before,
  });
}

/** Kilometres and rate, with what they come to. */
export function TransportFields({ value, onChange, disabled, autoFocus }: { value: TransportText; onChange: (v: TransportText) => void; disabled?: boolean; autoFocus?: boolean }) {
  const id = useId();
  return (
    <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
      <div>
        <Label htmlFor={`${id}-km`} className="text-xs font-medium text-muted-foreground">Up and down km *</Label>
        <SumInput id={`${id}-km`} className="mt-1 h-9 tabular-nums" autoFocus={autoFocus} disabled={disabled} value={value.km} onValue={(km) => onChange({ ...value, km })} />
      </div>
      <div>
        <Label htmlFor={`${id}-rate`} className="text-xs font-medium text-muted-foreground">Rate per km (₹) *</Label>
        <SumInput id={`${id}-rate`} className="mt-1 h-9 tabular-nums" disabled={disabled} value={value.rate} onValue={(rate) => onChange({ ...value, rate })} />
      </div>
      <p className="col-span-2 text-right text-sm font-semibold tabular-nums sm:col-span-1 sm:pb-2">{inr(transportAmount(value))}</p>
    </div>
  );
}

/** The question behind lib/transport-ask.ts. */
export function TransportDialog() {
  const ask = useTransportAsk();
  const [value, setValue] = useState(EMPTY_TRANSPORT);
  useEffect(() => setValue(EMPTY_TRANSPORT), [ask]);
  if (!ask) return null;
  const ready = transportOf(value);
  return (
    <Dialog open onOpenChange={(o) => !o && ask.answer(null)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Transportation</DialogTitle>
          <DialogDescription>{TRANSPORT_NOTE}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            // A dialog's events reach the form behind it through React, which would save it twice.
            e.stopPropagation();
            if (ready) ask.answer(ready);
          }}
        >
          <TransportFields value={value} onChange={setValue} autoFocus />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => ask.answer(null)}>
              Go back
            </Button>
            <Button type="submit" disabled={!ready}>
              Save with transportation
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
