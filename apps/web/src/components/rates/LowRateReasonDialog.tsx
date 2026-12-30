import { NameText } from "@/components/common/NameText";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { inr } from "@/lib/format";
import { useLowRateAsk } from "@/lib/low-rate-ask";

/** The question behind lib/low-rate-ask.ts. It never says what the allowed rate is. */
export function LowRateReasonDialog() {
  const ask = useLowRateAsk();
  const [reason, setReason] = useState("");
  useEffect(() => setReason(""), [ask]);
  if (!ask) return null;
  const ready = reason.trim().length >= 3;
  return (
    <Dialog open onOpenChange={(o) => !o && ask.answer(null)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Why is the rate low?</DialogTitle>
          <DialogDescription>
            {ask.lines.length === 1 ? "This rate is" : "These rates are"} below the allowed rate. The order is made and work goes on. Its bill waits until the admin approves.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            // A dialog's events reach the form behind it through React, which would save it twice.
            e.stopPropagation();
            if (ready) ask.answer(reason.trim());
          }}
        >
          <ul className="max-h-48 divide-y overflow-y-auto rounded-lg border text-sm">
            {ask.lines.map((l) => (
              <li key={`${l.media}-${l.rate}`} className="flex justify-between gap-3 px-3 py-2">
                <span className="font-medium"><NameText>{l.media}</NameText></span>
                <span className="shrink-0 font-semibold tabular-nums text-orange-600 dark:text-orange-400">{inr(l.rate)}</span>
              </li>
            ))}
          </ul>
          <div className="grid gap-1.5">
            <Label htmlFor="low-rate-reason">Reason for the admin *</Label>
            <Textarea id="low-rate-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} placeholder="e.g. Yearly contract, large quantity" autoFocus />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => ask.answer(null)}>
              Go back and change the rate
            </Button>
            <Button type="submit" disabled={!ready}>
              Save with this reason
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
