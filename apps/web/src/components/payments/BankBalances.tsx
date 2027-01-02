import { useAuth } from "@/lib/auth-store";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { History, Loader2, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { addMoneyIn, banksQuery, fetchBankEntries, saveBalances, type Bank, type BankEntryKind } from "@/api/banks";
import { formatRupees, formatWhen } from "@/api/payments";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/**
 * What is in each bank (owner, 2026-12-24). Cost Control enters it every morning and whenever it
 * changes; a payment takes its amount off by itself. The Admin sees the same figures, live.
 */

const KIND: Record<BankEntryKind, string> = {
  BALANCE: "Balance updated",
  MONEY_IN: "Money came in",
  PAYMENT: "Payment",
  EXTRA: "More money paid",
  RETURN: "Money returned",
};

/** Rupees typed by hand: digits, one point, and a minus for an overdrawn account. */
const readMoney = (text: string) => (/^-?\d+(\.\d{1,2})?$/.test(text.trim()) ? Number(text) : null);

export function BalancesPanel({ banks, canEdit, action }: { banks: Bank[]; canEdit: boolean; action?: ReactNode }) {
  const live = banks.filter((b) => b.status === "ACTIVE");
  const [open, setOpen] = useState<"update" | null>(null);
  const [moneyIn, setMoneyIn] = useState<Bank | null>(null);
  const [history, setHistory] = useState<Bank | null>(null);
  if (live.length === 0) return null;
  const known = live.filter((b) => b.balance != null);
  const behind = live.filter((b) => !b.updated_today).length;

  return (
    <section className="rounded-xl border bg-card p-3 sm:p-4" aria-label="Bank balances">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Bank balances</h2>
          <p className="text-xs text-muted-foreground">
            {known.length > 0 && <>{formatRupees(known.reduce((s, b) => s + b.balance!, 0))} in all. </>}
            {behind === 0 ? "All updated today." : `${behind} of ${live.length} not updated today.`}
          </p>
        </div>
        {canEdit ? (
          <Button onClick={() => setOpen("update")}>
            <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden /> Update balances
          </Button>
        ) : (
          action
        )}
      </div>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {live.map((b) => (
          <li key={b.id} data-focus={b.id} className={cn("rounded-lg border-l-4 bg-blue-500/5 p-3", b.updated_today ? "border-l-blue-500" : "border-l-orange-500")}>
            <div className="truncate text-sm font-medium">{b.short_name}</div>
            <div className={cn("text-xl font-bold tabular-nums", b.balance != null && b.balance < 0 && "text-destructive")}>{b.balance == null ? "Not entered yet" : formatRupees(b.balance)}</div>
            <div className={cn("text-xs", b.updated_today ? "text-muted-foreground" : "font-medium text-orange-600 dark:text-orange-400")}>
              {b.updated_today ? `Updated ${formatWhen(b.balance_set_at)}` : "Not updated today"}
              {b.balance_set_by && b.updated_today && ` by ${b.balance_set_by.name}`}
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {canEdit && b.balance != null && (
                <Button size="sm" variant="outline" className="h-8" onClick={() => setMoneyIn(b)}>
                  <Plus className="mr-1 h-3.5 w-3.5" aria-hidden /> Money came in
                </Button>
              )}
              <Button size="sm" variant="ghost" className="h-8" onClick={() => setHistory(b)}>
                <History className="mr-1 h-3.5 w-3.5" aria-hidden /> History
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {open && <UpdateDialog banks={live} onClose={() => setOpen(null)} />}
      {moneyIn && <MoneyInDialog bank={moneyIn} onClose={() => setMoneyIn(null)} />}
      {history && <HistoryDialog bank={history} onClose={() => setHistory(null)} />}
    </section>
  );
}

/** The same panel where the page has not loaded the banks itself. Silent until there are some. */
export function LiveBalances({ canEdit, action }: { canEdit: boolean; action?: ReactNode }) {
  // The banks are head office's: a Branch Manager is refused them.
  const { user } = useAuth();
  const { data } = useQuery({ ...banksQuery, refetchInterval: 60_000, enabled: !user?.branch });
  return data ? <BalancesPanel banks={data} canEdit={canEdit} action={action} /> : null;
}

function UpdateDialog({ banks, onClose }: { banks: Bank[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: saveBalances,
    onSuccess: (res) => {
      qc.setQueryData(banksQuery.queryKey, res.banks);
      const left = res.banks.filter((b) => b.status === "ACTIVE" && !b.updated_today).length;
      toast.success("Balances saved", { description: left ? `${left} still to update today.` : "All banks are updated. The Admin can see them." });
      onClose();
    },
    onError: (err) => setError(friendlyError(err)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (save.isPending) return;
    const typed = banks.filter((b) => (form[b.id] ?? "").trim() !== "");
    if (!typed.length) return setError("Enter at least one balance.");
    const wrong = typed.find((b) => readMoney(form[b.id]!) == null);
    if (wrong) return setError(`${wrong.short_name}: enter the balance in rupees, such as 125000.50.`);
    setError(null);
    save.mutate(typed.map((b) => ({ bank_id: b.id, balance: readMoney(form[b.id]!)! })));
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Update balances</DialogTitle>
          <DialogDescription>Enter what each bank shows right now. A bank left blank keeps its balance.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          {banks.map((b, i) => (
            <div key={b.id} className="grid grid-cols-[minmax(0,1fr)_10rem] items-center gap-3">
              <Label htmlFor={`balance-${b.id}`} className="min-w-0">
                <span className="block truncate">{b.short_name}</span>
                <span className="block text-xs font-normal text-muted-foreground">
                  {b.balance == null ? "Not entered yet" : `Now ${formatRupees(b.balance)}`}
                </span>
              </Label>
              <Input
                id={`balance-${b.id}`}
                inputMode="decimal"
                autoComplete="off"
                autoFocus={i === 0}
                placeholder="₹"
                className="text-right tabular-nums"
                value={form[b.id] ?? ""}
                onChange={(e) => setForm((f) => ({ ...f, [b.id]: e.target.value.replace(/[^\d.-]/g, "") }))}
              />
            </div>
          ))}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />} Save balances
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MoneyInDialog({ bank, onClose }: { bank: Bank; onClose: () => void }) {
  const qc = useQueryClient();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  // One key for this window, so a retry after a dropped connection adds the money once.
  const [key] = useState(() => crypto.randomUUID());
  const value = readMoney(amount);
  const ok = value != null && value > 0;
  const save = useMutation({
    mutationFn: () => addMoneyIn(bank.id, { amount: value!, note: note.trim() || null, idempotency_key: key }),
    onSuccess: (res) => {
      qc.setQueryData(banksQuery.queryKey, res.banks);
      toast.success(`${formatRupees(value)} added to ${bank.short_name}`);
      onClose();
    },
    onError: (err) => toast.error("Not saved", { description: friendlyError(err) }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Money came into {bank.short_name}</DialogTitle>
          <DialogDescription>
            Balance now {formatRupees(bank.balance)}.{ok && ` It becomes ${formatRupees((bank.balance ?? 0) + value)}.`}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (ok && !save.isPending) save.mutate();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="money-in">Amount (₹)</Label>
            <Input id="money-in" inputMode="decimal" autoFocus autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="money-in-note">
              From <span className="font-normal text-muted-foreground">(Optional)</span>
            </Label>
            <Input id="money-in-note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ok || save.isPending}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />} Add money
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function HistoryDialog({ bank, onClose }: { bank: Bank; onClose: () => void }) {
  const q = useInfiniteQuery({
    queryKey: ["banks", "entries", bank.id],
    queryFn: ({ pageParam }) => fetchBankEntries(bank.id, pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.more ? last.entries.at(-1)?.id : undefined),
  });
  const entries = q.data?.pages.flatMap((p) => p.entries) ?? [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{bank.short_name} history</DialogTitle>
          <DialogDescription>Every change to the balance, the newest first.</DialogDescription>
        </DialogHeader>
        {q.isLoading && <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" aria-label="Loading" />}
        {q.error && <p role="alert" className="text-sm text-destructive">{friendlyError(q.error)}</p>}
        {q.data && entries.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">Nothing yet.</p>}
        <ul className="divide-y">
          {entries.map((e) => (
            <li key={e.id} className="flex items-start justify-between gap-3 py-2.5 text-sm">
              <div className="min-w-0">
                <div className="font-medium">
                  {KIND[e.kind]}
                  {e.request && <span className="font-normal text-muted-foreground"> · {e.request.person} · {e.request.order_no}</span>}
                </div>
                <div className="text-xs text-muted-foreground">
                  {formatWhen(e.created_at)}
                  {e.by && ` · ${e.by.name}`}
                  {e.reference && ` · ref ${e.reference}`}
                </div>
                {e.note && <div className="text-xs text-muted-foreground">{e.note}</div>}
              </div>
              <div className="shrink-0 text-right tabular-nums">
                <div className={cn("font-semibold", e.amount > 0 ? "text-success" : e.amount < 0 ? "text-orange-600 dark:text-orange-400" : "")}>
                  {e.amount > 0 ? "+" : e.amount < 0 ? "−" : ""}
                  {formatRupees(Math.abs(e.amount))}
                </div>
                <div className="text-xs text-muted-foreground">Balance {formatRupees(e.balance_after)}</div>
              </div>
            </li>
          ))}
        </ul>
        {q.hasNextPage && (
          <Button variant="ghost" size="sm" className="justify-self-center" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            Show older
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
