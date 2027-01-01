import { useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { SentBackNote } from "./SentBackNote";
import { NameText } from "@/components/common/NameText";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SumInput } from "@/components/ui/sum-input";
import { Textarea } from "@/components/ui/textarea";
import { createChangeRequest } from "@/api/changeRequests";
import { askClientAccess } from "@/api/clientAccess";
import { requestBlockException } from "@/api/orderBlocks";
import { sendAgain, type Again } from "@/api/sentBack";
import { friendlyError } from "@/lib/friendly-error";

/** The forms of what was asked from a screen of its own: words only, or a list of rates. */

function AgainDialog({ back, asked = true, ready, send, onClose, children }: { back: Again; /** Say what was asked; not when the form itself shows it. */ asked?: boolean; ready: boolean; send: () => Promise<unknown>; onClose: () => void; children: ReactNode }) {
  const go = useMutation({
    mutationFn: send,
    onSuccess: () => {
      toast.success("Sent again. You are told when it is decided.");
      onClose();
    },
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && !go.isPending && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{back.label} · {back.title}</DialogTitle>
          <DialogDescription>Correct it and send it again.</DialogDescription>
        </DialogHeader>
        <SentBackNote back={back} asked={asked} />
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !go.isPending) go.mutate();
          }}
        >
          {children}
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={go.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ready || go.isPending}>{go.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Send again</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const Words = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => (
  <label className="grid gap-1.5 text-sm font-medium">
    {label}
    <Textarea rows={3} maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} className="as-typed font-normal" />
  </label>
);

type WordsSource = "change" | "client_access" | "order_block" | "close_short" | "overtime";
/** Reopening or cancelling an order, borrowing a client, a client on hold, closing short, and overtime remarks. */
export function WordsAgain({ back, onClose }: { back: Again<WordsSource>; onClose: () => void }) {
  const [text, setText] = useState(back.source === "overtime" ? back.ask.remarks : back.ask.reason);
  const words = text.trim();
  const send = (): Promise<unknown> => {
    switch (back.source) {
      case "change":
        return createChangeRequest(back.ask.order_id, { kind: back.ask.kind as "REOPEN" | "CANCEL_ORDER", reason: words, return_id: back.id });
      case "client_access":
        return askClientAccess(back.ask.client_id, words, back.id);
      case "order_block":
        return requestBlockException(back.ask.client_name, words, back.id);
      case "close_short":
        return sendAgain(back, { reason: words });
      case "overtime":
        return sendAgain(back, { remarks: words });
    }
  };
  return (
    <AgainDialog back={back} ready={words.length >= 3} send={send} onClose={onClose}>
      <Words label={back.source === "overtime" ? "Remarks" : "Reason"} value={text} onChange={setText} />
    </AgainDialog>
  );
}

const good = (v: string) => /^\d+(\.\d{1,2})?$/.test(v.trim()) && Number(v) > 0;

export function LowRatesAgain({ back, onClose }: { back: Again<"low_rate">; onClose: () => void }) {
  const [rates, setRates] = useState<Record<number, string>>(Object.fromEntries(back.ask.lines.map((l) => [l.id, String(l.asked)])));
  const [reason, setReason] = useState(back.ask.reason);
  return (
    <AgainDialog
      back={back}
      asked={false}
      ready={back.ask.lines.every((l) => good(rates[l.id]!)) && reason.trim().length >= 3}
      send={() => sendAgain(back, { reason: reason.trim(), rates: back.ask.lines.map((l) => ({ id: l.id, rate: Number(rates[l.id]) })) })}
      onClose={onClose}
    >
      <ul className="grid gap-2">
        {back.ask.lines.map((l) => (
          <li key={l.id} className="flex items-center justify-between gap-3 rounded-lg border p-2.5 text-sm">
            <span className="min-w-0"><span className="font-medium"><NameText>{l.media}</NameText></span><span className="block text-xs text-muted-foreground">{l.store}, line {l.s_no}. Now {l.rate}</span></span>
            <SumInput aria-label={`Rate for ${l.media}, line ${l.s_no}`} aria-invalid={!good(rates[l.id]!)} value={rates[l.id]!} onValue={(v) => setRates({ ...rates, [l.id]: v })} className="h-10 w-24 shrink-0 text-right tabular-nums" />
          </li>
        ))}
      </ul>
      <Words label="Reason" value={reason} onChange={setReason} />
    </AgainDialog>
  );
}

export function RateCardAgain({ back, onClose }: { back: Again<"rate_card">; onClose: () => void }) {
  const [rows, setRows] = useState(back.ask.rates.map((r) => ({ ...r, rate: String(r.rate), take: true })));
  const [note, setNote] = useState(back.ask.note);
  const taken = rows.filter((r) => r.take);
  const set = (i: number, d: Partial<(typeof rows)[number]>) => setRows(rows.map((r, n) => (n === i ? { ...r, ...d } : r)));
  return (
    <AgainDialog
      back={back}
      asked={false}
      ready={taken.length > 0 && taken.every((r) => good(r.rate) && !!r.effective_from)}
      send={() => sendAgain(back, { note: note.trim() || null, rates: taken.map((r) => ({ media: r.media, rate: Number(r.rate), effective_from: r.effective_from })) })}
      onClose={onClose}
    >
      <ul className="grid gap-2">
        {rows.map((r, i) => (
          <li key={r.media} className="flex flex-wrap items-center gap-2 rounded-lg border p-2.5 text-sm">
            <label className="flex min-h-9 min-w-40 flex-1 items-center gap-2 font-medium">
              <input type="checkbox" className="h-4 w-4 accent-primary" checked={r.take} onChange={(e) => set(i, { take: e.target.checked })} /> <NameText>{r.media}</NameText>
            </label>
            <Input type="date" aria-label={`${r.media}, from`} value={r.effective_from} disabled={!r.take} onChange={(e) => set(i, { effective_from: e.target.value })} className="h-10 w-36" />
            <SumInput aria-label={`Rate for ${r.media}`} aria-invalid={r.take && !good(r.rate)} value={r.rate} disabled={!r.take} onValue={(v) => set(i, { rate: v })} className="h-10 w-24 text-right tabular-nums" />
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Untick a rate to leave it out.</p>
      <Words label="Note (optional)" value={note} onChange={setNote} />
    </AgainDialog>
  );
}
