import { useAddLink } from "@/hooks/useLinkParam";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Landmark, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { banksQuery, decideBank, saveBank, type Bank, type BankInput, type BankStatus } from "@/api/banks";
import { SENT_BACK, AnswerDialog, answered, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import type { Again } from "@/api/sentBack";
import { useTableTools } from "@/components/common/TableTools";
import { BalancesPanel } from "./BankBalances";
import { formatRupees } from "@/api/payments";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/**
 * Bank accounts payments are made from (owner, 2026-12-22): the Admin keeps them in the Master
 * Library, Cost Control may ask for a new one, and only the short name is shown when paying.
 */

const STATUS: Record<BankStatus, { label: string; cls: string }> = {
  ACTIVE: { label: "In use", cls: "border-success/30 bg-success/10 text-success" },
  PENDING: { label: "Waiting for Admin", cls: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" },
  REJECTED: { label: "Rejected", cls: "border-destructive/30 bg-destructive/10 text-destructive" },
  ARCHIVED: { label: "Not in use", cls: "border-muted bg-muted text-muted-foreground" },
};
const TH = "px-4 py-2.5 text-left font-medium text-muted-foreground";
const TD = "whitespace-nowrap px-4 py-2.5";

/**
 * Which bank money leaves, or comes back into, with what is in each. Paying more than the balance
 * is warned about and allowed: the balance may be behind (owner, 2026-12-24).
 */
export function BankSelect({ value, onChange, id, paying }: { value: number | null; onChange: (id: number) => void; id?: string; paying?: number }) {
  const { data, isLoading } = useQuery(banksQuery);
  const banks = (data ?? []).filter((b) => b.status === "ACTIVE");
  const bank = banks.find((b) => b.id === value);
  const left = bank?.balance != null && paying ? bank.balance - paying : null;
  return (
    <div className="grid gap-1.5">
      <Select value={bank ? String(bank.id) : ""} onValueChange={(v) => onChange(Number(v))}>
        <SelectTrigger id={id} aria-label={paying == null ? "Bank" : "Pay from bank"}>
          <SelectValue placeholder={isLoading ? "Loading banks…" : banks.length ? "Choose a bank" : "No bank is in use yet"} />
        </SelectTrigger>
        <SelectContent>
          {banks.map((b) => (
            <SelectItem key={b.id} value={String(b.id)}>
              {b.short_name} · {b.balance == null ? "balance not entered" : formatRupees(b.balance)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {bank && (
        <p className="text-xs text-muted-foreground" role="status">
          {left != null && left < 0 ? (
            <span className="font-medium text-orange-600 dark:text-orange-400">
              This is {formatRupees(-left)} more than the balance. You can still pay.
            </span>
          ) : left != null ? (
            <>{formatRupees(left)} left after this payment.</>
          ) : null}
          {!bank.updated_today && <>{left != null && " "}Balance not updated today.</>}
        </p>
      )}
    </div>
  );
}

export function BanksPanel({ admin }: { admin: boolean }) {
  const { data, isLoading, error, refetch } = useQuery(banksQuery);
  const [open, setOpen] = useState<Bank | "new" | null>(null);
  useAddLink("bank", true, () => setOpen("new"));
  const t = useTableTools(
    data,
    {
      "Short name": (b) => b.short_name,
      Status: (b) => (b.sent_back ? SENT_BACK : STATUS[b.status]).label,
      ...(admin ? { "Account name": (b: Bank) => b.account_name ?? "", "Account number": (b: Bank) => b.account_number ?? "", Bank: (b: Bank) => b.bank_name ?? "", "IFSC code": (b: Bank) => b.ifsc ?? "" } : {}),
    },
    { more: (b) => `${b.short_name} ${b.account_name ?? ""} ${b.account_number ?? ""} ${b.ifsc ?? ""}`, placeholder: "Search banks" },
  );
  if (isLoading) return <LoadingState label="Loading banks…" />;
  if (!data) return <ErrorState title="Couldn't load banks" error={error} onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      <BalancesPanel banks={data} canEdit={!admin} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-72">{t.bar}</div>
        <Button onClick={() => setOpen("new")}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden /> {admin ? "Add bank" : "Request a bank"}
        </Button>
      </div>
      <div className="overflow-hidden rounded-xl border bg-card">
        <ScrollTable label="Banks">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-blue-500/5">
                <th scope="col" className={TH}>Short name{t.filter("Short name")}</th>
                {admin && (
                  <>
                    <th scope="col" className={TH}>Account name{t.filter("Account name")}</th>
                    <th scope="col" className={TH}>Account number{t.filter("Account number")}</th>
                    <th scope="col" className={TH}>Bank {t.filter("Bank")}</th>
                    <th scope="col" className={TH}>IFSC code{t.filter("IFSC code")}</th>
                  </>
                )}
                <th scope="col" className={TH}>Status {t.filter("Status")}</th>
              </tr>
            </thead>
            <tbody>
              {t.rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-muted-foreground">
                    <Landmark className="mx-auto mb-2 h-6 w-6" aria-hidden />
                    {t.narrowed ? "No bank matches." : "No bank yet. A payment cannot be approved until one is in use."}
                  </td>
                </tr>
              )}
              {t.rows.map((b) => (
                <tr key={b.id} data-focus={b.id} {...rowOpen(admin && (() => setOpen(b)))} className={cn("border-b last:border-0", admin && ROW_CLASS, admin && "hover:bg-blue-500/5")}>
                  <td className={cn(TD, "font-medium")}>
                    {admin ? (
                      <button type="button" onClick={() => setOpen(b)} className="text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{b.short_name}</button>
                    ) : (
                      b.short_name
                    )}
                  </td>
                  {admin && (
                    <>
                      <td className={TD}>{b.account_name}</td>
                      <td className={cn(TD, "font-mono")}>{b.account_number}</td>
                      <td className={TD}>{b.bank_name}</td>
                      <td className={cn(TD, "font-mono")}>{b.ifsc}</td>
                    </>
                  )}
                  <td className={TD}>
                    <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", (b.sent_back ? SENT_BACK : STATUS[b.status]).cls)}>{(b.sent_back ? SENT_BACK : STATUS[b.status]).label}</span>
                    {b.status === "REJECTED" && b.reject_reason && <span className="ml-2 text-xs text-muted-foreground">{b.reject_reason}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
      {open && <BankDialog key={open === "new" ? "new" : open.id} bank={open === "new" ? null : open} admin={admin} onClose={() => setOpen(null)} />}
    </div>
  );
}

const FIELDS: { key: keyof BankInput; label: string; max: number; numeric?: boolean; hint?: string }[] = [
  { key: "account_name", label: "Account name", max: 120 },
  { key: "account_number", label: "Account number", max: 18, numeric: true },
  { key: "bank_name", label: "Bank name", max: 120 },
  { key: "ifsc", label: "IFSC code", max: 11 },
  { key: "short_name", label: "Short name", max: 30, hint: "The only name shown when a payment is approved." },
];

export function BankDialog({ bank, admin, back, onClose }: { bank: Bank | null; admin: boolean; /** One sent back: the form opens as it was filled in. */ back?: Again<"bank">; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<BankInput>({
    account_name: bank?.account_name ?? back?.ask.account_name ?? "",
    account_number: bank?.account_number ?? back?.ask.account_number ?? "",
    bank_name: bank?.bank_name ?? back?.ask.bank_name ?? "",
    ifsc: bank?.ifsc ?? back?.ask.ifsc ?? "",
    short_name: bank?.short_name ?? back?.ask.short_name ?? "",
  });
  const [answering, setAnswering] = useState<Answer | null>(null);
  const done = (message: string) => {
    toast.success(message);
    qc.invalidateQueries({ queryKey: ["banks"] });
    onClose();
  };
  const onError = (err: unknown) => toast.error("Not saved", { description: friendlyError(err) });
  const save = useMutation({
    mutationFn: () => saveBank(back ? { ...form, return_id: back.id } : form, bank?.id),
    onSuccess: () => done(bank ? "Bank saved" : admin ? "Bank added" : "Sent to the Admin for approval"),
    onError,
  });
  const decide = useMutation({
    mutationFn: ({ action, reason }: { action: "approve" | "reject" | "archive" | "restore"; reason?: string }) => decideBank(bank!.id, action, reason, answering === "back"),
    onSuccess: (_r, { action }) => done({ approve: "Bank approved", reject: answered(answering ?? "reject", bank?.created_by?.name), archive: "Bank taken out of use", restore: "Bank back in use" }[action]),
    onError,
  });
  const busy = save.isPending || decide.isPending;
  const waiting = bank?.status === "PENDING";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy) save.mutate();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{bank ? bank.short_name : admin ? "Add bank" : "Request a bank"}</DialogTitle>
          <DialogDescription>
            {waiting ? `Asked for by ${bank.created_by?.name ?? "Cost Control"}. Check the details before approving.` : admin ? "Payments can be made from it at once." : "The Admin approves it before it can be used."}
          </DialogDescription>
        </DialogHeader>
        {back && <SentBackNote back={back} />}
        <form onSubmit={submit} className="space-y-3">
          {FIELDS.map((f) => (
            <label key={f.key} className="block space-y-1 text-xs font-medium">
              {f.label}
              <Input
                value={form[f.key]}
                maxLength={f.max}
                inputMode={f.numeric ? "numeric" : undefined}
                autoComplete="off"
                required
                onChange={(e) => setForm((c) => ({ ...c, [f.key]: f.numeric ? e.target.value.replace(/\D/g, "") : f.key === "ifsc" ? e.target.value.toUpperCase() : e.target.value }))}
              />
              {f.hint && <span className="font-normal text-muted-foreground">{f.hint}</span>}
            </label>
          ))}
          <DialogFooter className="gap-2 sm:space-x-0">
            {waiting && (
              <Button type="button" variant="destructive" disabled={busy} onClick={() => setAnswering("reject")}>
                Reject
              </Button>
            )}
            {waiting && <SendBackButton disabled={busy} onClick={() => setAnswering("back")} />}
            {bank?.status === "ACTIVE" && (
              <Button type="button" variant="outline" disabled={busy} onClick={() => decide.mutate({ action: "archive" })}>Take out of use</Button>
            )}
            {bank?.status === "ARCHIVED" && (
              <Button type="button" variant="outline" disabled={busy} onClick={() => decide.mutate({ action: "restore" })}>Use again</Button>
            )}
            <Button type="submit" variant={waiting ? "outline" : "default"} disabled={busy}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
              {bank ? "Save changes" : admin ? "Add bank" : "Send for approval"}
            </Button>
            {waiting && (
              <Button type="button" disabled={busy} onClick={() => decide.mutate({ action: "approve" })}>Approve</Button>
            )}
          </DialogFooter>
        </form>
        {answering && <AnswerDialog how={answering} what={bank?.short_name ?? "this bank"} who={bank?.created_by?.name} busy={busy} onSend={(reason) => decide.mutate({ action: "reject", reason })} onClose={() => setAnswering(null)} />}
      </DialogContent>
    </Dialog>
  );
}
