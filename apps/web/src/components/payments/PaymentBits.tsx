import { ClientName } from "@/components/common/ClientName";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronsUpDown, Loader2, Lock, Minus, Plus } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiErrorMessage } from "@/api/allocation";
import {
  CATEGORY_LABELS,
  EXPENSE_OPTIONS,
  PAYMENT_STATUS_LABELS,
  FILE_ACCEPT,
  billForRequest,
  fileUrl,
  qrForRequest,
  createPaymentRequest,
  roleLabel,
  uploadPaymentFile,
  type AttachmentKind,
  fetchPaymentOrderOptions,
  type PayTo,
  type PayQr,
  type PaymentCategory,
  type PaymentOrderOption,
  type PaymentRequestInput,
  type PaymentStatus,
  type UpiMethod,
} from "@/api/payments";
import { formatJobDates } from "@/api/allocation";
import { useAuth } from "@/lib/auth-store";
import { QrPickButton, QrPicture, qrWhen, useFileSrc, useSaveQr } from "./PayQr";

/** Shared pieces of the payment-request pages: status badge, request form, new-request dialog. */

const statusStyles: Record<PaymentStatus, string> = {
  ADMIN_REVIEW: "bg-info/15 text-info border-info/30",
  CCM_REVIEW: "bg-info/15 text-info border-info/30",
  INFO_REQUESTED: "bg-warning/15 text-warning-foreground border-warning/30",
  PAYMENT_PENDING: "bg-primary/15 text-primary border-primary/30",
  PAID: "bg-success/15 text-success border-success/30",
  CLOSED: "bg-muted text-muted-foreground border-border",
  REJECTED: "bg-destructive/10 text-destructive border-destructive/30",
  CANCELLED: "bg-muted text-muted-foreground border-border line-through",
};

export function PaymentStatusBadge({
  status,
  className,
}: {
  status: PaymentStatus;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium",
        statusStyles[status],
        className,
      )}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" />
      {PAYMENT_STATUS_LABELS[status]}
    </span>
  );
}

/** The same check as the API (normaliseUpi in utils/validators.ts). */
const UPI_MOBILE_PATTERN = /^[6-9]\d{9}$/;
const NONE = "__none__";
const SELF = "__self__";
const OTHER = "__other__";

/** "+91 98765 43210", "098765-43210" → "9876543210". */
const mobileDigits = (raw: string) =>
  raw.replace(/[\s()-]/g, "").replace(/^(\+91|91|0)(?=\d{10}$)/, "");

/** What is wrong with this mobile number, or null when it is fine. */
const mobileProblem = (raw: string): string | null =>
  UPI_MOBILE_PATTERN.test(mobileDigits(raw)) ? null : "Enter the 10-digit mobile number linked to UPI, e.g. 98765 43210.";

/** "98765 43210", "UPI QR", or the "name@bank" of an older request. */
export const payeeText = (p: { upi_method: UpiMethod; upi_id: string | null }) =>
  p.upi_method === "QR"
    ? "UPI QR"
    : !p.upi_id
      ? "Number not given yet"
      : p.upi_method === "MOBILE" && p.upi_id.length === 10
        ? `${p.upi_id.slice(0, 5)} ${p.upi_id.slice(5)}`
        : p.upi_id;

export const UPI_METHOD_LABELS: Record<UpiMethod, string> = {
  UPI_ID: "UPI ID",
  MOBILE: "UPI mobile number",
  QR: "UPI QR",
};

/**
 * The editable details of a request, as typed. The mobile number and the QR photo are kept apart
 * so switching between them never loses either.
 */
export interface RequestDraft {
  amount: string;
  upi_method: "MOBILE" | "QR";
  upi_mobile: string;
  /** The QR photo chosen for someone given by name. */
  qr_file: File | null;
  category: PaymentCategory;
  /** Asked for only with Others; the other expenses say what they are for themselves. */
  purpose: string;
  /** Optional notes. */
  remarks: string;
}

/**
 * Which QR the form can offer: the one the person saved (`own`: they are filling in the form and
 * can add it there), or a photo for someone given by name (`kept`: the one already on the request).
 * Left out, only a mobile number is asked for.
 */
export type QrChoice =
  | { kind: "saved"; name: string; qr: PayQr | null; own?: boolean }
  | { kind: "photo"; name: string; kept: PayQr | null };

/** A draft from an existing request, or a blank one. */
export const draftFrom = (
  r?: Partial<PaymentRequestInput> | null,
): RequestDraft => {
  // A request from before the current list keeps what it says, as Others.
  const category: PaymentCategory = !r?.purpose ? "GENERAL" : r.category && EXPENSE_OPTIONS.includes(r.category) ? r.category : "OTHER";
  return {
    amount: r?.amount != null ? String(r.amount) : "",
    upi_method: r?.upi_method === "QR" ? "QR" : "MOBILE",
    upi_mobile: r?.upi_method === "MOBILE" ? (r.upi_id ?? "") : "",
    qr_file: null,
    category,
    purpose: category === "OTHER" ? (r?.purpose ?? "") : "",
    remarks: r?.remarks ?? "",
  };
};

/** Where to pay a person: their number, else their saved QR, else a number to type. */
const payToDraft = (p: PayTo | null | undefined, qr: PayQr | null | undefined): Pick<RequestDraft, "upi_method" | "upi_mobile" | "qr_file"> => ({
  upi_method: !p && qr ? "QR" : "MOBILE",
  upi_mobile: p?.upi_id ?? "",
  qr_file: null,
});

/** Check a typed mobile number; returns it in the form the API stores. */
export function readMobile(raw: string): { value: PayTo } | { error: string } {
  const problem = mobileProblem(raw);
  return problem ? { error: problem } : { value: { upi_method: "MOBILE", upi_id: mobileDigits(raw) } };
}

/** Where the draft says to pay, or what is missing. */
function readPayTo(d: RequestDraft, qr: QrChoice | undefined, numberOptional: boolean): { value: Pick<PaymentRequestInput, "upi_method" | "upi_id"> } | { error: string } {
  if (d.upi_method === "QR" && qr) {
    if (qr.kind === "saved" && !qr.qr) return { error: qr.own ? "Add your QR first, or enter the mobile number." : `${qr.name} has no QR saved yet. Enter the mobile number.` };
    if (qr.kind === "photo" && !d.qr_file && !qr.kept) return { error: "Add the QR photo." };
    return { value: { upi_method: "QR", upi_id: null } };
  }
  if (numberOptional && !d.upi_mobile.trim()) return { value: { upi_method: "MOBILE", upi_id: null } };
  return readMobile(d.upi_mobile);
}

/**
 * Check a draft; returns the API body or a message to show. The number may stay blank only for
 * someone given by name, whom Cost Control pays on the number they enter.
 */
export function readDraft(d: RequestDraft, qr: QrChoice | undefined, numberOptional = false): { input: PaymentRequestInput } | { error: string } {
  const amount = Number(d.amount);
  if (!d.amount.trim() || !Number.isFinite(amount) || amount <= 0)
    return { error: "Enter an amount above zero." };
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6)
    return { error: "Use at most 2 decimals in the amount." };
  const payTo = readPayTo(d, qr, numberOptional);
  if ("error" in payTo) return payTo;
  if (d.category === "OTHER" && d.purpose.trim().length < 3) return { error: "Enter the remarks for Others." };
  return {
    input: {
      amount,
      ...payTo.value,
      category: d.category,
      purpose: d.category === "OTHER" ? d.purpose.trim() : CATEGORY_LABELS[d.category],
      remarks: d.remarks.trim() || null,
    },
  };
}

/** The QR photo to send along: only for someone given by name, and only when one was chosen. */
export const qrOfDraft = async (d: RequestDraft, qr: QrChoice | undefined) =>
  d.upi_method === "QR" && qr?.kind === "photo" && d.qr_file ? await qrForRequest(d.qr_file) : null;

const QUICK_AMOUNTS = [1000, 2000, 3000, 5000];
const AMOUNT_STEP = 100;

/** A UPI-linked mobile number. */
export function MobileField({ value, onChange, optional }: { value: string; onChange: (v: string) => void; optional?: boolean }) {
  const [touched, setTouched] = useState(false);
  const problem = touched && value.trim() ? mobileProblem(value) : null;
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor="pr-upi">UPI Mobile Number{optional && <span className="font-normal text-muted-foreground"> (Optional)</span>}</Label>
      <div className="flex items-center gap-2">
        <span className="shrink-0 rounded-lg border bg-muted/40 px-2.5 py-2 text-sm text-muted-foreground">+91</span>
        <Input
          id="pr-upi"
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          maxLength={16}
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/[^\d\s+()-]/g, ""))}
          onBlur={() => setTouched(true)}
          aria-invalid={!!problem}
          placeholder="98765 43210"
        />
      </div>
      {problem && <p className="text-xs text-destructive">{problem}</p>}
    </div>
  );
}

/** A mobile number or a QR, with a switch between the two when there can be a QR. */
function PayToField({ draft, onChange, optional, qr }: { draft: RequestDraft; onChange: (patch: Partial<RequestDraft>) => void; optional?: boolean; qr?: QrChoice }) {
  const byQr = !!qr && draft.upi_method === "QR";
  return (
    <div className="grid content-start gap-1.5">
      {byQr ? <QrField qr={qr} file={draft.qr_file} onFile={(qr_file) => onChange({ qr_file })} /> : <MobileField value={draft.upi_mobile} onChange={(upi_mobile) => onChange({ upi_mobile })} optional={optional} />}
      {qr && (
        <div role="radiogroup" aria-label="Pay on" className="grid grid-cols-2 gap-1.5">
          {(["MOBILE", "QR"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={draft.upi_method === m}
              onClick={() => onChange({ upi_method: m })}
              className={cn(
                "min-h-8 rounded-lg border px-2 text-xs font-medium transition-colors",
                draft.upi_method === m ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted/60",
              )}
            >
              {m === "QR" ? "QR" : "Mobile Number"}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function QrField({ qr, file, onFile }: { qr: QrChoice; file: File | null; onFile: (f: File) => void }) {
  const picked = useFileSrc(file);
  const save = useSaveQr();
  const shown = qr.kind === "saved" ? qr.qr : qr.kept;
  const src = picked ?? (shown ? fileUrl(shown.url) : null);
  const canPick = qr.kind === "photo" || !!qr.own;
  return (
    <div className="grid gap-1.5">
      <Label>UPI QR</Label>
      <div className="flex items-center gap-3">
        {src && <QrPicture src={src} name={qr.name} className="h-20 w-20" />}
        <div className="grid min-w-0 gap-1.5">
          {!picked && shown && <p className="text-xs text-muted-foreground">{qrWhen(shown)}</p>}
          {!src && (
            <p className="text-xs text-orange-600 dark:text-orange-400" role="status">
              {canPick ? "Add a clear photo or screenshot of the QR." : `${qr.name} has no QR saved yet. They or the Admin can add it.`}
            </p>
          )}
          {canPick && (
            <div>
              <QrPickButton label={src ? "Update QR" : "Add QR"} primary={!src} busy={save.isPending} onPick={(f) => (qr.kind === "photo" ? onFile(f) : save.mutate(f))} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Amount, where to pay, what it is for, notes: used to raise and to correct a request. */
export function RequestFields({
  draft,
  onChange,
  numberOptional,
  qr,
}: {
  draft: RequestDraft;
  onChange: (d: RequestDraft) => void;
  numberOptional?: boolean;
  /** The QR this person can be paid on, when they can have one. */
  qr?: QrChoice;
}) {
  const set = (patch: Partial<RequestDraft>) => onChange({ ...draft, ...patch });
  const amount = Number(draft.amount) || 0;
  const step = (by: number) => {
    const next = Math.max(0, Math.round((amount + by) * 100) / 100);
    set({ amount: next ? String(next) : "" });
  };
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="grid content-start gap-1.5">
        <Label htmlFor="pr-amount">Amount Requested (₹)</Label>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="shrink-0"
            aria-label={`Take ${AMOUNT_STEP} off`}
            disabled={amount <= 0}
            onClick={() => step(-AMOUNT_STEP)}
          >
            <Minus className="h-4 w-4" />
          </Button>
          <Input
            id="pr-amount"
            inputMode="decimal"
            className="text-center font-semibold tabular-nums"
            value={draft.amount}
            onChange={(e) => set({ amount: e.target.value.replace(/[^\d.]/g, "") })}
            placeholder="0"
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="shrink-0"
            aria-label={`Add ${AMOUNT_STEP}`}
            onClick={() => step(AMOUNT_STEP)}
          >
            <Plus className="h-4 w-4" />
          </Button>
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {QUICK_AMOUNTS.map((a) => (
            <button
              key={a}
              type="button"
              aria-pressed={amount === a}
              onClick={() => set({ amount: String(a) })}
              className={cn(
                "min-h-8 rounded-lg border text-xs font-medium tabular-nums transition-colors",
                amount === a ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted/60",
              )}
            >
              {a.toLocaleString("en-IN")}
            </button>
          ))}
        </div>
      </div>
      <PayToField draft={draft} onChange={set} optional={numberOptional} qr={qr} />
      <div className="grid content-start gap-1.5">
        <Label>Details for Expenses</Label>
        <Select value={draft.category} onValueChange={(v) => set({ category: v as PaymentCategory })}>
          <SelectTrigger aria-label="Details for Expenses">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {EXPENSE_OPTIONS.map((c) => (
              <SelectItem key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {draft.category === "OTHER" && (
          <Input
            id="pr-purpose"
            aria-label="Remarks"
            value={draft.purpose}
            maxLength={300}
            onChange={(e) => set({ purpose: e.target.value })}
            placeholder="Remarks *"
          />
        )}
      </div>
      <div className="grid content-start gap-1.5">
        <Label htmlFor="pr-remarks">Notes (Optional)</Label>
        <Textarea
          id="pr-remarks"
          rows={1}
          className="min-h-10"
          maxLength={1000}
          value={draft.remarks}
          onChange={(e) => set({ remarks: e.target.value })}
        />
      </div>
    </div>
  );
}

/** Raise a request on one of the requester's orders. */
export function NewPaymentRequestDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const me = useAuth().user;
  const isCsm = me?.role === "CSM";
  /** Who is paid: someone on the order's team, the one asking, or a name typed in. Empty until picked. */
  const [person, setPerson] = useState(SELF);
  const [otherName, setOtherName] = useState("");
  // The form's first order list also says what number this person is paid on.
  const { data: options } = useQuery({
    queryKey: ["payment-requests", "order-options", ""],
    queryFn: () => fetchPaymentOrderOptions(""),
    enabled: open,
  });
  const myPayTo = options?.my_pay_to;
  // A CSM is paid on a number; only field staff have a saved QR (owner, 2026-12-30).
  const myQr = isCsm ? null : options?.my_qr;
  const [order, setOrder] = useState<PaymentOrderOption | null>(null);
  const [jobId, setJobId] = useState(NONE);
  const [draft, setDraft] = useState<RequestDraft>(draftFrom(null));
  const [billChoice, setBill] = useState(true);
  /** An office expense needs no bill, now or later (owner, 2026-12-25). */
  const general = !!order?.is_general;
  const bill = billChoice && !general;
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<{ kind: AttachmentKind; file: File }[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFiles([]);
    setUploading(null);
    setOrder(null);
    setJobId(NONE);
    setPerson(SELF);
    setOtherName("");
    setDraft({ ...draftFrom(null), ...payToDraft(myPayTo, myQr) });
    setBill(true);
    setError(null);
    // One key per form: a double click or a retry after a timeout cannot create two.
    setKey(crypto.randomUUID());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the dialog opens
  }, [open]);
  // The number arrives after the form opens: fill it in unless something was typed already.
  useEffect(() => {
    if (open && (myPayTo || myQr)) setDraft((d) => (person === SELF && d.upi_method === "MOBILE" && !d.upi_mobile ? { ...d, ...payToDraft(myPayTo, myQr) } : d));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the number arrives
  }, [open, !!options]);

  /** The order's team first, then everyone else in the field (owner, 2026-12-24). */
  const othersFor = (o: PaymentOrderOption | null) => (options?.field_people ?? []).filter((p) => !o?.people.some((x) => x.id === p.id));
  const peopleFor = (o: PaymentOrderOption | null) => [...(o?.people ?? []), ...othersFor(o)];
  const pickPerson = (value: string, from = order) => {
    setPerson(value);
    const p = peopleFor(from).find((x) => String(x.id) === value);
    setDraft((d) => ({ ...d, ...(value === SELF ? payToDraft(myPayTo, myQr) : payToDraft(p?.pay_to, p?.qr)) }));
    if (p && from?.jobs.some((j) => j.id === p.work_job_id)) setJobId(String(p.work_job_id));
  };

  const picked = peopleFor(order).find((p) => String(p.id) === person);

  const qr: QrChoice | undefined =
    person === OTHER
      ? { kind: "photo", name: otherName.trim() || "This person", kept: null }
      : picked
        ? { kind: "saved", name: picked.name, qr: picked.qr }
        : person === SELF && !isCsm
          ? { kind: "saved", name: me?.name ?? "Me", qr: myQr ?? null, own: true }
          : undefined;

  const billFile = files.find((f) => f.kind === "BILL");
  /** The bill that goes inside the request; the rest are added after it. */
  const inline = bill || general ? undefined : billFile;

  const save = useMutation({
    mutationFn: async (data: Omit<Parameters<typeof createPaymentRequest>[0], "bill" | "qr">) =>
      createPaymentRequest({ ...data, qr: await qrOfDraft(draft, qr), bill: inline ? await billForRequest(inline.file) : null }),
    onSuccess: async (res) => {
      // The request exists now; files go up one by one. One failing does not undo it:
      // the requester can add it again from the request.
      const failed: string[] = [];
      for (const f of general ? [] : files.filter((x) => x !== inline)) {
        setUploading(f.file.name);
        try {
          await uploadPaymentFile(res.request.id, f.kind, f.file);
        } catch (err) {
          const why =
            err instanceof Error && !("response" in err)
              ? err.message
              : apiErrorMessage(err, "could not be added");
          failed.push(`${f.file.name}: ${why}`);
        }
      }
      setUploading(null);
      toast.success(`Request on ${res.request.order.order_no} sent for review`);
      if (res.warning) toast.warning(res.warning);
      if (failed.length)
        toast.error(
          `Some files were not added. Open the request to try again. ${failed.join("; ")}`,
        );
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
      onClose();
    },
    onError: (err) => setError(err instanceof Error && !("response" in err) ? err.message : apiErrorMessage(err, "Could not send the request")),
  });

  const submit = () => {
    setError(null);
    if (!order) return setError("Pick the order this is for.");
    if (!order.eligibility.eligible) return setError(order.eligibility.reason);
    if (!person) return setError("Choose who the money is for.");
    if (person === OTHER && otherName.trim().length < 2) return setError("Enter the name of the person to pay.");
    const read = readDraft(draft, qr, person === OTHER);
    if ("error" in read) return setError(read.error);
    if (picked?.held) return setError(`${picked.name} cannot be paid yet. ${picked.held}`);
    if (!bill && !general && !billFile) return setError("Add the bill photo. It is needed when no details are to be submitted later.");
    save.mutate({
      ...read.input,
      order_id: order.id,
      work_job_id: jobId === NONE ? null : Number(jobId),
      bill_details_required: bill,
      payee_id: person === SELF || person === OTHER ? null : Number(person),
      payee_name: person === OTHER ? otherName.trim() : null,
      idempotency_key: key,
    });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[96dvh] gap-3 overflow-y-auto p-4 sm:max-w-2xl sm:p-6">
        <DialogHeader>
          <DialogTitle>New Payment Request</DialogTitle>
          <DialogDescription className="sr-only">Ask for money spent on one of your orders.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label>Order</Label>
            <PaymentOrderPicker
              value={order}
              onChange={(o) => {
                setOrder(o);
                setJobId(o.jobs.length === 1 ? String(o.jobs[0].id) : NONE);
                // A CSM says who the money is for, so it is never sent to them by
                // default (owner, 2026-12-24). Someone from another order's team does not carry over.
                if (person !== OTHER) pickPerson(isCsm ? "" : SELF, o);
              }}
            />
            {order && !order.eligibility.eligible && (
              <p className="flex items-start gap-1.5 text-xs text-destructive">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {order.eligibility.reason}
              </p>
            )}
          </div>

          {order && order.jobs.length > 1 && (
            <div className="grid gap-1.5">
              <Label>Field Job (Optional)</Label>
              <Select value={jobId} onValueChange={setJobId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Not for a particular job</SelectItem>
                  {order.jobs.map((j) => (
                    <SelectItem key={j.id} value={String(j.id)}>
                      {formatJobDates(j.start_date, j.start_date)}
                      {j.work_details ? ` · ${j.work_details.slice(0, 40)}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {isCsm && order && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid content-start gap-1.5">
                <Label>Pay To</Label>
                <Select value={person} onValueChange={(v) => pickPerson(v)}>
                  <SelectTrigger aria-label="Pay to">
                    <SelectValue placeholder="Choose the person to pay" />
                  </SelectTrigger>
                  <SelectContent>
                    {[
                      { label: "Assigned to this order", list: order.people },
                      { label: "Other field staff", list: othersFor(order) },
                    ].map((g) => g.list.length > 0 && (
                      <SelectGroup key={g.label}>
                        <SelectLabel>{g.label}</SelectLabel>
                        {g.list.map((p) => (
                          <SelectItem key={p.id} value={String(p.id)} disabled={!!p.held} title={p.held ?? undefined}>
                            {p.name} · {roleLabel(p.slot_role)} · {p.held ? "bills missing, cannot be paid yet" : (p.pay_to ? <span className="as-typed">{p.pay_to.upi_id}</span> : p.qr ? "QR saved" : "no number or QR saved")}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    ))}
                    <SelectGroup>
                      <SelectLabel>Someone else</SelectLabel>
                      <SelectItem value={SELF}>Myself</SelectItem>
                      <SelectItem value={OTHER}>Other, by name</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {order.people.length === 0 && !general && <p className="text-xs text-muted-foreground">Nobody is assigned to this order yet. Pick from all field staff.</p>}
                {picked && (
                  <p className={cn("text-xs", picked.pay_to || picked.qr ? "text-muted-foreground" : "text-orange-600 dark:text-orange-400")} role="status">
                    {picked.pay_to ? `${picked.name}'s number is filled in below.` : picked.qr ? `${picked.name}'s saved QR is used below.` : `No number or QR is saved for ${picked.name}. Enter the number below.`}
                  </p>
                )}
              </div>
              {person === OTHER && (
                <div className="grid content-start gap-1.5">
                  <Label htmlFor="pr-other">Person's Name</Label>
                  <Input id="pr-other" value={otherName} maxLength={100} onChange={(e) => setOtherName(e.target.value)} />
                  <p className="text-xs text-muted-foreground">Add their QR, or leave the number blank for Cost Control to enter when paying.</p>
                </div>
              )}
            </div>
          )}

          <RequestFields draft={draft} onChange={setDraft} numberOptional={person === OTHER} qr={qr} />

          {general ? (
            <p className="rounded-xl border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-sm">
              General expense: no bill needed. The Admin or the Production Manager approves it, then Cost Control pays.
            </p>
          ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <Label>Bill Details</Label>
              <div className="grid grid-cols-2 gap-1.5">
                {[
                  { v: true, label: "Need to submit details" },
                  { v: false, label: "No need to submit details" },
                ].map((o) => (
                  <button
                    key={String(o.v)}
                    type="button"
                    onClick={() => setBill(o.v)}
                    className={cn(
                      "min-h-11 rounded-lg border px-2 py-1 text-sm font-medium leading-tight transition-colors",
                      bill === o.v ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted/60",
                    )}
                    aria-pressed={bill === o.v}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {bill ? "Give the bill and what was spent after it is paid." : "Add the bill photo now. It goes to the Admin, then Cost Control."}
              </p>
            </div>
            <div
              className={cn(
                "grid content-start gap-1.5",
                !bill && !billFile && "rounded-xl border border-orange-400/60 bg-orange-500/10 p-2",
              )}
            >
              <Label>{bill ? "Attach (Optional)" : "Bill Photo (Required)"}</Label>
              <div className="flex flex-wrap gap-1.5">
                <FilePickButton
                  label="Add Bill"
                  kind="BILL"
                  primary={!bill && !billFile}
                  onPick={(f) => setFiles((x) => [...x, ...f])}
                />
                <FilePickButton
                  label="Add Photos"
                  kind="PHOTO"
                  multiple
                  onPick={(f) => setFiles((x) => [...x, ...f])}
                />
              </div>
            </div>
          </div>
          )}
            {!general && files.length > 0 && (
              <ul className="grid gap-1 text-xs">
                {files.map((f, i) => (
                  <li
                    key={`${f.file.name}-${i}`}
                    className="flex items-center justify-between gap-2 rounded-lg bg-muted/60 px-2 py-1"
                  >
                    <span className="truncate">
                      {f.kind === "BILL" ? "Bill" : "Photo"} · {f.file.name}
                    </span>
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-destructive"
                      onClick={() => setFiles((x) => x.filter((_, j) => j !== i))}
                    >
                      Take out
                    </button>
                  </li>
                ))}
              </ul>
            )}

          {error && (
            <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={save.isPending}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {uploading ? `Adding ${uploading}…` : "Send Request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PaymentOrderPicker({
  value,
  onChange,
}: {
  value: PaymentOrderOption | null;
  onChange: (o: PaymentOrderOption) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data, isFetching } = useQuery({
    queryKey: ["payment-requests", "order-options", debounced],
    queryFn: () => fetchPaymentOrderOptions(debounced),
    enabled: open,
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          className="h-auto min-h-10 w-full justify-between rounded-xl py-2 text-left font-normal"
        >
          {value ? (
            <span className="min-w-0 truncate">
              <span className="font-mono font-semibold">{value.order_no}</span> ·{" "}
              <ClientName name={value.client_name} />
            </span>
          ) : (
            <span className="text-muted-foreground">Search your orders</span>
          )}
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput value={q} onValueChange={setQ} placeholder="Order no or client" />
          <CommandList>
            {isFetching && !data ? (
              <div className="p-4 text-center text-sm text-muted-foreground">Searching…</div>
            ) : (
              <CommandEmpty>No orders found.</CommandEmpty>
            )}
            <CommandGroup>
              {(data?.orders ?? []).map((o) => (
                <CommandItem
                  key={o.id}
                  value={String(o.id)}
                  onSelect={() => {
                    onChange(o);
                    setOpen(false);
                  }}
                  className={cn(!o.eligibility.eligible && "opacity-60")}
                >
                  <Check
                    className={cn("mr-2 h-4 w-4", value?.id === o.id ? "opacity-100" : "opacity-0")}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate">
                      <span className="font-mono font-semibold">{o.order_no}</span> ·{" "}
                      <ClientName name={o.client_name} />
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {o.is_general ? "General expense, no bill needed" : o.eligibility.eligible ? "Open for requests" : o.eligibility.reason}
                    </div>
                  </div>
                  {!o.eligibility.eligible && <Lock className="ml-2 h-3.5 w-3.5 shrink-0" />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** A button that opens the file picker and hands back the chosen files with their kind. */
function FilePickButton({
  label,
  kind,
  multiple,
  primary,
  onPick,
}: {
  label: string;
  kind: AttachmentKind;
  multiple?: boolean;
  primary?: boolean;
  onPick: (files: { kind: AttachmentKind; file: File }[]) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button type="button" size="sm" variant={primary ? "default" : "outline"} onClick={() => ref.current?.click()}>
        {label}
      </Button>
      <input
        ref={ref}
        type="file"
        accept={FILE_ACCEPT}
        multiple={multiple}
        className="hidden"
        onChange={(e) => {
          onPick(Array.from(e.target.files ?? []).map((file) => ({ kind, file })));
          e.target.value = "";
        }}
      />
    </>
  );
}
