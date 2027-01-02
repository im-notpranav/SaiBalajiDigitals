import { useId, useState, type FormEvent } from "react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { addNoteFile, askCreditNote, type CreditBill, type CreditKind, type OrderCredits } from "@/api/creditNotes";
import type { Again } from "@/api/sentBack";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import { NameText } from "@/components/common/NameText";
import { Size } from "@/components/common/Size";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { FileBox } from "./BillPapers";

/**
 * Asking for a credit note: on chosen line items with an amount each, or a lump sum on one bill,
 * with its files. The CSM, the Admin and the Accountant use the same form (owner, 2027-01-02).
 */

export const CREDIT_KIND: Record<CreditKind, { label: string; about: string }> = {
  REBILL: { label: "Bill the work again", about: "The work goes back to be billed again, on a new bill." },
  REDUCE: { label: "Lower the bill for good", about: "The client pays less, and the work is not billed again." },
};
export const refreshCredits = (qc: QueryClient) => {
  for (const key of ["order-credits", "credit-notes", "order", "orders", "admin-waiting", "billing-bills", "billing-to-bill", "billing-overdue", "bill-requests", "payment-orders", "order-payments", "accountant-dashboard", "csm-targets", "top-clients", "register", "my-requests"])
    void qc.invalidateQueries({ queryKey: [key] });
};

/** Attaches every file, one after another. Returns what could not be attached, and why. */
export async function sendNoteFiles(noteId: number, files: File[]): Promise<string[]> {
  const failed: string[] = [];
  for (const file of files) await addNoteFile(noteId, file).catch((err) => failed.push(`${file.name}: ${friendlyError(err)}`));
  return failed;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
/** Enough lines that finding one by eye is slow. */
const MANY_LINES = 12;

export function CreditNoteForm({ credits, billId, back, onDone, onCancel }: { credits: OrderCredits; /** The bill it opens on. */ billId: number; back?: Again<"credit_note">; onDone: () => void; onCancel?: () => void }) {
  const qc = useQueryClient();
  const uid = useId();
  const direct = useAuth().user?.role === "ADMIN";
  const today = format(new Date(), "yyyy-MM-dd");
  const ask = back?.ask;
  const bills = credits.bills.filter((b) => b.can_ask || b.id === billId);
  const [id, setId] = useState(billId);
  const bill = bills.find((b) => b.id === id) ?? bills[0]!;
  const lines = bill.lines.filter((l) => l.left > 0);
  const [bySum, setBySum] = useState(ask ? !ask.lines.length : false);
  const sum = bySum || !lines.length;
  // A line that has left the bill since it was asked for is not ticked again.
  const [picked, setPicked] = useState<Record<number, string>>(() => Object.fromEntries((ask?.lines ?? []).filter((l) => lines.some((x) => x.id === l.order_item_id)).map((l) => [l.order_item_id, String(l.amount)])));
  const lost = ask ? ask.lines.filter((l) => !lines.some((x) => x.id === l.order_item_id)).length : 0;
  const [find, setFind] = useState("");
  const [amount, setAmount] = useState(ask && !ask.lines.length ? String(ask.amount) : "");
  const [kind, setKind] = useState<CreditKind>(ask?.kind === "REBILL" && !credits.can_rebill ? "REDUCE" : (ask?.kind ?? "REDUCE"));
  const [reason, setReason] = useState(ask?.reason ?? "");
  const [files, setFiles] = useState<File[]>([]);
  const [no, setNo] = useState(ask?.note_no ?? "");
  const [on, setOn] = useState(ask?.issued_on ?? "");
  const [tax, setTax] = useState(ask?.note_no ? String(ask.tax_amount) : "");

  const chosen = lines.filter((l) => picked[l.id] !== undefined);
  const lineOver = (l: CreditBill["lines"][number]) => Number(picked[l.id]) > l.left + 0.005;
  const value = sum ? Number(amount) : round2(chosen.reduce((s, l) => s + (Number(picked[l.id]) || 0), 0));
  const over = value > bill.room + 0.005;
  const linesOk = chosen.length > 0 && chosen.every((l) => Number(picked[l.id]) > 0 && !lineOver(l));
  const numbered = credits.can_number && !!(no.trim() || on);
  const numberOk = !numbered || (!!no.trim() && !!on);
  const taxOver = numbered && Number(tax) > bill.room_tax + 0.005;
  const ready = value > 0 && !over && (sum || linesOk) && reason.trim().length >= 3 && numberOk && !taxOver;

  const save = useMutation({
    mutationFn: async () => {
      const note = await askCreditNote({
        invoice_id: bill.id,
        kind,
        ...(sum ? { amount: value } : { lines: chosen.map((l) => ({ order_item_id: l.id, amount: Number(picked[l.id]) })) }),
        reason: reason.trim(),
        ...(numbered ? { note_no: no.trim(), issued_on: on, ...(tax !== "" ? { tax_amount: Number(tax) } : {}) } : {}),
        return_id: back?.id,
      });
      return sendNoteFiles(note.id, files);
    },
    onSuccess: (failed) => {
      toast.success(direct ? "Sent to Accounts to issue" : "Sent to the Admin", {
        description: numbered ? "The credit note is issued as soon as the Admin approves it." : "The bill changes once Accounts issues the credit note.",
      });
      if (failed.length) toast.error("Some files were not attached. Add them on the credit note", { description: failed.join(" "), duration: 15_000 });
      refreshCredits(qc);
      onDone();
    },
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });

  const pickBill = (next: number) => {
    setId(next);
    setPicked({});
    setAmount("");
    setFind("");
  };
  const toggle = (l: CreditBill["lines"][number]) =>
    setPicked((cur) => {
      const { [l.id]: was, ...rest } = cur;
      return was === undefined ? { ...cur, [l.id]: String(l.left) } : rest;
    });
  const term = find.trim().toLowerCase();
  const shown = term ? lines.filter((l) => `${l.store} ${l.media} ${l.width}x${l.height}`.toLowerCase().includes(term)) : lines;
  const box = "grid gap-1 text-xs font-medium";

  return (
    <form
      className="grid min-w-0 gap-4"
      aria-label="Credit note"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (ready && !save.isPending) save.mutate();
      }}
    >
      {back && <SentBackNote back={back} />}
      {lost > 0 && <p className="text-xs text-orange-700 dark:text-orange-400">{lost === 1 ? "One line item" : `${lost} line items`} asked for before can no longer be credited on this bill.</p>}
      {!back && bills.length > 1 && (
        <label className={box}>
          Bill
          <select value={bill.id} onChange={(e) => pickBill(Number(e.target.value))} className="as-typed h-10 w-full rounded-md border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {bills.map((b) => (
              <option key={b.id} value={b.id}>{b.invoice_no}: up to {inr(b.room)}</option>
            ))}
          </select>
        </label>
      )}

      {lines.length > 0 && (
        <div role="radiogroup" aria-label="What it is for" className="grid grid-cols-2 gap-1 rounded-lg border bg-muted/40 p-1 text-sm">
          {[{ on: false, label: "Line items" }, { on: true, label: "Lump sum" }].map((m) => (
            <label key={m.label} className={cn("cursor-pointer rounded-md px-3 py-1.5 text-center font-medium focus-within:ring-2 focus-within:ring-ring", bySum === m.on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
              <input type="radio" name={`${uid}-for`} className="sr-only" checked={bySum === m.on} onChange={() => setBySum(m.on)} />
              {m.label}
            </label>
          ))}
        </div>
      )}

      {sum ? (
        <label className={box}>
          Amount before tax (₹)
          <Input type="number" inputMode="decimal" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required aria-invalid={over} />
        </label>
      ) : (
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-1.5 text-xs font-medium">Line items, with the amount before tax to take off each</legend>
          {lines.length > MANY_LINES && <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search store or line item" aria-label="Search store or line item" />}
          <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border">
            {shown.map((l) => {
              const ticked = picked[l.id] !== undefined;
              return (
                <li key={l.id} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-sm", ticked && "bg-primary/5")}>
                  <label className="flex min-w-0 flex-1 basis-48 cursor-pointer items-start gap-2.5">
                    <Checkbox className="mt-0.5" checked={ticked} onCheckedChange={() => toggle(l)} />
                    <span className="min-w-0">
                      <span className="block break-words font-medium"><NameText>{l.media}</NameText></span>
                      <span className="block text-xs text-muted-foreground"><NameText>{l.store}</NameText>, line {l.s_no}{(l.width > 0 || l.height > 0) && <> · <Size w={l.width} h={l.height} /></>}, qty {l.qty}</span>
                      <span className="block text-xs tabular-nums text-muted-foreground">{inr(l.amount)}{l.left < l.amount - 0.005 && `, up to ${inr(l.left)}`}</span>
                    </span>
                  </label>
                  {ticked && (
                    <Input
                      type="number" inputMode="decimal" step="0.01" min="0.01" required
                      aria-label={`Amount for ${l.media}, line ${l.s_no} of ${l.store}`}
                      aria-invalid={lineOver(l)}
                      value={picked[l.id]}
                      onChange={(e) => setPicked((cur) => ({ ...cur, [l.id]: e.target.value }))}
                      className="ml-auto h-9 w-28 text-right tabular-nums"
                    />
                  )}
                  {ticked && lineOver(l) && <p role="alert" className="w-full text-right text-xs text-destructive">Only {inr(l.left)} is left on this line.</p>}
                </li>
              );
            })}
            {shown.length === 0 && <li className="p-3 text-center text-xs text-muted-foreground">No line item matches.</li>}
          </ul>
          <p className="flex justify-between gap-3 text-sm" role="status">
            <span className="text-muted-foreground">{chosen.length} picked</span>
            <span className="font-semibold tabular-nums">{inr(value)} before tax</span>
          </p>
        </fieldset>
      )}
      <p className={cn("text-xs", over ? "text-destructive" : "text-muted-foreground")} role={over ? "alert" : undefined}>
        {over ? `Only ${inr(bill.room)} is left on this bill.` : <>Up to {inr(bill.room)} before tax can be credited on bill <span className="as-typed">{bill.invoice_no}</span>. The tax follows the bill.</>}
      </p>

      <fieldset className="grid gap-2">
        <legend className="mb-1.5 text-xs font-medium">What happens to the work?</legend>
        {(["REDUCE", "REBILL"] as const).map((k) => {
          const shut = k === "REBILL" && !credits.can_rebill;
          return (
            <label key={k} className={cn("flex items-start gap-2.5 rounded-lg border p-3 text-sm", kind === k && "border-primary bg-primary/5", shut ? "opacity-60" : "cursor-pointer")}>
              <input type="radio" name={`${uid}-kind`} className="mt-0.5 h-4 w-4 accent-primary" checked={kind === k} disabled={shut} onChange={() => setKind(k)} />
              <span>
                <span className="block font-medium">{CREDIT_KIND[k].label}</span>
                <span className="block text-xs text-muted-foreground">{shut ? "This order is closed. Reopen it first." : CREDIT_KIND[k].about}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      <label className={box}>
        Reason
        <Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} required />
      </label>

      {credits.can_number && (
        <fieldset className="grid gap-2 rounded-xl border p-3">
          <legend className="px-1 text-xs font-medium">Number and date <span className="font-normal text-muted-foreground">(Optional)</span></legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className={box}>Credit note number<Input value={no} maxLength={50} onChange={(e) => setNo(e.target.value)} required={numbered} /></label>
            <label className={box}>Date<Input type="date" max={today} value={on} onChange={(e) => setOn(e.target.value)} required={numbered} /></label>
            <label className={box}>Tax (₹)<Input type="number" inputMode="decimal" min="0" step="0.01" placeholder="As on the bill" value={tax} disabled={!numbered} aria-invalid={taxOver} onChange={(e) => setTax(e.target.value)} /></label>
          </div>
          <p className={cn("text-xs", taxOver ? "text-destructive" : "text-muted-foreground")}>{taxOver ? `Only ${inr(bill.room_tax)} of tax is left on this bill.` : "With both filled in, the credit note is issued as soon as the Admin approves it."}</p>
        </fieldset>
      )}

      <div>
        <FileBox
          label="Files"
          busy={save.isPending}
          files={files.map((f, i) => ({ key: `${i}-${f.name}`, name: f.name, size: f.size, onRemove: () => setFiles(files.filter((_, at) => at !== i)) }))}
          onAdd={(more) => setFiles([...files, ...more])}
          taken={ask?.files}
        />
        <p className="mt-1 text-xs text-muted-foreground">
          {ask?.files ? `The ${ask.files === 1 ? "file" : `${ask.files} files`} sent before ${ask.files === 1 ? "goes" : "go"} along. ` : ""}Photos, PDF, Word, Excel or PowerPoint, up to 10 MB each.
        </p>
      </div>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onCancel && <Button type="button" variant="outline" disabled={save.isPending} onClick={onCancel}>Close</Button>}
        <Button type="submit" disabled={!ready || save.isPending}>
          {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />} {direct ? "Send to Accounts" : "Ask the Admin"}
        </Button>
      </div>
    </form>
  );
}
