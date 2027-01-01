import { useState } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { ChevronDown, QrCode } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QrPicture, QrPickButton, useFileSrc } from "@/components/payments/PayQr";
import { apiErrorMessage } from "@/api/allocation";
import { fetchEmployeeBank, saveEmployeeBank, type BankForm } from "@/api/employeeBank";
import { fetchSavedQr, fileUrl, saveQr } from "@/api/payments";
import { mobileDigits, mobileProblem } from "@/lib/upi";
import { cn } from "@/lib/utils";

/** Bank details and payment QR of an employee (owner, 2026-12-31): optional, and folded away until opened. */

/** What was typed or picked. Nothing is sent until the form is saved; `form` is null while untouched. */
export interface BankDraft {
  form: BankForm | null;
  qr: File | null;
}
export const NO_BANK: BankDraft = { form: null, qr: null };
const BLANK: BankForm = { account_name: "", account_number: "", bank_name: "", ifsc: "", upi_number: "" };

const clean = (f: BankForm): BankForm => ({ account_name: f.account_name.trim(), account_number: f.account_number.replace(/\s/g, ""), bank_name: f.bank_name.trim(), ifsc: f.ifsc.trim().toUpperCase(), upi_number: mobileDigits(f.upi_number) });
const isEmpty = (f: BankForm) => Object.values(clean(f)).every((v) => !v);

/** Why the details can't be saved yet, or null. Each one may be left empty; only what is typed is checked. */
export function bankProblem(draft: BankDraft): string | null {
  if (!draft.form) return null;
  const f = clean(draft.form);
  if (f.account_name.length === 1) return "Enter the account holder's full name.";
  if (f.bank_name.length === 1) return "Enter the bank's full name.";
  if (f.account_number && !/^\d{6,18}$/.test(f.account_number)) return "An account number is 6 to 18 digits.";
  if (f.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(f.ifsc)) return "An IFSC code looks like ABCD0123456.";
  return f.upi_number ? mobileProblem(f.upi_number) : null;
}

/**
 * Sends what was entered once the person exists. Returns why something could not be saved, so the
 * caller can say the rest went through.
 */
export async function applyBankDraft(userId: number, draft: BankDraft, qc: QueryClient): Promise<string | null> {
  const problems: string[] = [];
  const attempt = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (err) {
      problems.push(`${what}: ${err instanceof Error && !("response" in err) ? err.message : apiErrorMessage(err, "try again")}`);
    }
  };
  if (draft.form) await attempt("Bank details", () => saveEmployeeBank(userId, isEmpty(draft.form!) ? null : clean(draft.form!)));
  if (draft.qr) await attempt("QR", () => saveQr(draft.qr!, userId));
  if (draft.form || draft.qr) {
    qc.invalidateQueries({ queryKey: ["employee-bank"] });
    // Their requests fill in, and are checked against, what is saved here.
    qc.invalidateQueries({ queryKey: ["payment-requests"] });
    qc.invalidateQueries({ queryKey: ["pay-qr", userId] });
  }
  return problems.length ? problems.join(" ") : null;
}

/** The boxes and the QR. With `userId`, what is saved already is filled in. */
export function BankFields({ name, userId, draft, onChange, disabled }: { name: string; userId?: number; draft: BankDraft; onChange: (d: BankDraft) => void; disabled?: boolean }) {
  const bank = useQuery({ queryKey: ["employee-bank", userId], queryFn: () => fetchEmployeeBank(userId!), enabled: !!userId, staleTime: 0 });
  const qr = useQuery({ queryKey: ["pay-qr", userId], queryFn: () => fetchSavedQr(userId), enabled: !!userId });
  const picked = useFileSrc(draft.qr);
  const src = picked ?? (qr.data?.qr ? fileUrl(qr.data.qr.url) : null);
  const saved = bank.data?.bank;
  const form = draft.form ?? (saved ? { account_name: saved.account_name, account_number: saved.account_number, bank_name: saved.bank_name, ifsc: saved.ifsc, upi_number: saved.upi_number } : BLANK);
  const set = (part: Partial<BankForm>) => onChange({ ...draft, form: { ...form, ...part } });
  const id = `bank-${userId ?? "new"}`;
  const problem = bankProblem(draft);
  // Saved details that did not load must not be typed over unseen.
  if (userId && bank.isPending) return <div className="h-40 animate-pulse rounded-lg bg-muted" />;
  if (userId && bank.error)
    return (
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-destructive">{apiErrorMessage(bank.error, "Could not load the bank details.")}</span>
        <Button type="button" size="sm" variant="outline" onClick={() => bank.refetch()}>Retry</Button>
      </div>
    );
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-name`}>Account Holder Name</Label>
          <Input id={`${id}-name`} value={form.account_name} maxLength={120} disabled={disabled} autoComplete="off" onChange={(e) => set({ account_name: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-bank`}>Bank Name</Label>
          <Input id={`${id}-bank`} value={form.bank_name} maxLength={120} disabled={disabled} autoComplete="off" onChange={(e) => set({ bank_name: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-no`}>Account Number</Label>
          <Input id={`${id}-no`} inputMode="numeric" value={form.account_number} maxLength={24} disabled={disabled} autoComplete="off" className="tabular-nums" onChange={(e) => set({ account_number: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-ifsc`}>IFSC Code</Label>
          <Input id={`${id}-ifsc`} value={form.ifsc} maxLength={11} disabled={disabled} autoComplete="off" autoCapitalize="characters" spellCheck={false} onChange={(e) => set({ ifsc: e.target.value.toUpperCase() })} />
        </div>
        <div className="grid gap-1.5 sm:col-span-2">
          <Label htmlFor={`${id}-upi`}>UPI Number</Label>
          <Input id={`${id}-upi`} type="tel" inputMode="numeric" value={form.upi_number} maxLength={16} disabled={disabled} autoComplete="off" className="tabular-nums" placeholder="98765 43210" aria-describedby={`${id}-upi-hint`} onChange={(e) => set({ upi_number: e.target.value.replace(/[^\d\s+()-]/g, "") })} />
          <p id={`${id}-upi-hint`} className="text-xs text-muted-foreground">The mobile number for UPI. It fills itself in on their payment requests.</p>
        </div>
      </div>
      {problem && <p role="status" className="text-xs text-destructive">{problem}</p>}
      <div className="flex items-center gap-4">
        {src ? (
          <QrPicture src={src} name={name || "Employee"} className="h-20 w-20" />
        ) : (
          <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-xl border border-dashed text-muted-foreground">
            <QrCode className="h-8 w-8" aria-hidden />
          </div>
        )}
        <div className="grid gap-1.5">
          <p className="text-xs text-muted-foreground">{draft.qr ? "This QR is added when you save." : "Payment QR: a clear photo or screenshot, up to 2 MB."}</p>
          <div className="flex gap-2">
            <QrPickButton label={src ? "Change QR" : "Upload QR"} busy={disabled} onPick={(f) => onChange({ ...draft, qr: f })} />
            {draft.qr && <Button type="button" size="sm" variant="ghost" onClick={() => onChange({ ...draft, qr: null })}>Undo</Button>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The "Bank Details" arrow in the forms that add or edit an employee. */
export function BankDetailsSection(props: { name: string; userId?: number; draft: BankDraft; onChange: (d: BankDraft) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-3 text-left text-sm font-medium transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>Bank Details <span className="font-normal text-muted-foreground">(Optional)</span></span>
        <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && <div className="border-t p-3"><BankFields {...props} /></div>}
    </div>
  );
}
