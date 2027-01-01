import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import {
  AlertTriangle,
  Banknote,
  Check,
  Download,
  FileSpreadsheet,
  Loader2,
  MessageCircle,
  RotateCcw,
  Send,
  Trash2,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import {
  addAdjustment,
  answerPay,
  approveMonth,
  downloadPayslips,
  downloadSalarySheet,
  fetchMonth,
  fetchMonths,
  fetchPayMessages,
  PAY,
  paySlips,
  removeAdjustment,
  reopenMonth,
  returnMonth,
  sendMonth,
  type MonthStatus,
  type PayMonth,
  type PayRow,
} from "@/api/payroll";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { rowOpen } from "@/hooks/useRowLink";
import { monthSpanLabel } from "@/lib/attendance-month";
import { useAuth } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { BankPick, count, Field, monthName, rs, Rupees, useAct } from "./bits";
import { SlipLines } from "./SlipLines";

const STATUS: Record<MonthStatus, { label: string; className: string }> = {
  OPEN: { label: "Being prepared", className: "bg-info/15 text-info hover:bg-info/15" },
  REVIEW: {
    label: "Waiting for the Admin",
    className: "bg-warning/15 text-brand-orange hover:bg-warning/15",
  },
  APPROVED: { label: "Approved", className: "bg-success/15 text-success hover:bg-success/15" },
};
const amountOf = (pick: (r: PayRow) => number) => ({ number: pick, unit: "₹" as const });

/** One month's salaries: Cost Control sends them, the Admin changes and approves, Cost Control pays. */
export function PayrollMonth({
  month: asked,
  open,
  onMonth,
  onOpen,
  onPeople,
}: {
  month?: string;
  open?: number;
  onMonth: (m: string) => void;
  onOpen: (id?: number) => void;
  onPeople: () => void;
}) {
  const { user } = useAuth();
  const admin = user?.role === "ADMIN";
  const ccm = user?.role === "COST_CONTROL_MANAGER";
  const list = useQuery({ queryKey: [...PAY, "months"], queryFn: fetchMonths });
  const months = list.data?.months ?? [];
  // The oldest month still to finish is the one to work on; the running month when there is none.
  // For Cost Control a month is finished once every salary in it is paid.
  const running = months[0]?.month;
  const finished = (m: (typeof months)[number]) =>
    m.status === "APPROVED" && (!ccm || m.paid === m.people);
  const month =
    asked && months.some((m) => m.month === asked)
      ? asked
      : (months.filter((m) => m.month !== running && !finished(m)).at(-1)?.month ?? running);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [...PAY, "month", month],
    queryFn: () => fetchMonth(month!),
    enabled: !!month,
  });
  const [picked, setPicked] = useState<number[]>([]);
  const [paying, setPaying] = useState(false);
  const [returning, setReturning] = useState(false);
  useEffect(() => setPicked([]), [month]);

  const t = useTableTools(
    data?.rows,
    {
      Name: (r) => r.name,
      Role: (r) => roleLabel(r.role),
      Salary: amountOf((r) => r.line?.salary ?? 0),
      Cut: amountOf((r) => r.line?.cut ?? 0),
      Overtime: amountOf((r) => r.line?.overtime ?? 0),
      Changes: amountOf((r) => r.line?.adjustment ?? 0),
      Advance: amountOf((r) => r.line?.advance_cut ?? 0),
      Loan: amountOf((r) => r.line?.loan_cut ?? 0),
      "Net pay": amountOf((r) => r.line?.net ?? 0),
      Status: (r) => stateOf(r, data!),
    },
    { more: (r) => r.emp_code, label: "salaries" },
  );
  const keys = [PAY];
  const send = useAct(() => sendMonth(month!), {
    keys,
    done: "Sent to the Admin. Everyone can see their draft payslip.",
  });
  const approve = useAct((net: number) => approveMonth(month!, net), {
    keys,
    done: "Approved. The payslips are ready.",
    after: () => onMonth(month!),
  });
  const reopen = useAct(() => reopenMonth(month!), {
    keys,
    done: "Open again. Approve it when it is right.",
  });
  const file = useMutation({
    mutationFn: (run: () => Promise<void>) => run(),
    onError: (e) => toast.error("Not downloaded", { description: friendlyError(e) }),
  });

  if (list.isLoading || (month && isLoading)) return <LoadingState />;
  if (list.error || error)
    return (
      <ErrorState
        error={list.error ?? error}
        onRetry={() => void (list.error ? list.refetch() : refetch())}
      />
    );
  if (!data)
    return (
      <EmptyState
        icon={Banknote}
        title={`Payroll starts in ${monthName(list.data!.start_month)}`}
        description="Until then, enter each person's salary, joining date and any loan."
        action={<Button onClick={onPeople}>Go to Employees</Button>}
      />
    );

  const asking = data.rows.filter((r) => r.asks).length;
  const wrong = data.rows.filter((r) => r.problems.length);
  const unpaid = data.rows.filter((r) => r.payslip_id && !r.paid_at);
  const canPay = ccm && data.status === "APPROVED" && unpaid.length > 0;
  const chosen = unpaid.filter((r) => picked.includes(r.payslip_id!));
  const shownUnpaid = t.rows.filter((r) => r.payslip_id && !r.paid_at).map((r) => r.payslip_id!);
  const allPicked = shownUnpaid.length > 0 && shownUnpaid.every((id) => picked.includes(id));
  const one = data.rows.find((r) => r.user_id === open);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select value={data.month} onValueChange={onMonth}>
          <SelectTrigger className="w-48" aria-label="Month">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {months.map((m) => (
              <SelectItem key={m.month} value={m.month}>
                {monthName(m.month)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">{monthSpanLabel(data.month)}</span>
        <Badge className={STATUS[data.status].className}>{STATUS[data.status].label}</Badge>
        <span className="text-sm text-muted-foreground">
          {data.rows.length} people,{" "}
          <span className="font-semibold text-foreground">{rs(data.net)}</span>{" "}
          {data.rows.length > 0 && data.rows.every((r) => r.paid_at) ? "paid" : "to pay"}
        </span>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button
            variant="outline"
            disabled={file.isPending}
            onClick={() => file.mutate(() => downloadSalarySheet(data.month))}
          >
            <FileSpreadsheet className="mr-1.5 h-4 w-4" aria-hidden /> Excel
          </Button>
          {data.status === "APPROVED" && (
            <Button
              variant="outline"
              disabled={file.isPending}
              onClick={() => file.mutate(() => downloadPayslips(data.month))}
            >
              <Download className="mr-1.5 h-4 w-4" aria-hidden /> All payslips
            </Button>
          )}
          {data.status === "OPEN" && (ccm || admin) && (
            <Button
              disabled={!data.over || wrong.length > 0 || send.isPending}
              title={
                !data.over
                  ? "The month is not over yet"
                  : wrong.length
                    ? "Put right the people in red first"
                    : undefined
              }
              onClick={() =>
                askConfirm(
                  `Send ${monthName(data.month)} to the Admin? Everyone sees their draft payslip.`,
                ) && send.mutate(undefined)
              }
            >
              <Send className="mr-1.5 h-4 w-4" aria-hidden /> Send to Admin
            </Button>
          )}
          {data.status === "REVIEW" && admin && (
            <>
              <Button variant="outline" onClick={() => setReturning(true)}>
                <Undo2 className="mr-1.5 h-4 w-4" aria-hidden /> Send back
              </Button>
              <Button
                disabled={wrong.length > 0 || approve.isPending}
                onClick={() =>
                  askConfirm(
                    `Approve ${rs(data.net)} for ${data.rows.length} people?${asking ? ` ${count(asking, "question")} about this pay still has no answer.` : ""}`,
                  ) && approve.mutate(data.net)
                }
              >
                <Check className="mr-1.5 h-4 w-4" aria-hidden /> Approve
              </Button>
            </>
          )}
          {data.status === "APPROVED" && admin && unpaid.length === data.rows.length && (
            <Button
              variant="outline"
              disabled={reopen.isPending}
              onClick={() =>
                askConfirm(
                  "Open this month again? Its payslips are taken back until you approve it again.",
                ) && reopen.mutate(undefined)
              }
            >
              <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden /> Open again
            </Button>
          )}
          {canPay && (
            <Button disabled={!chosen.length} onClick={() => setPaying(true)}>
              <Banknote className="mr-1.5 h-4 w-4" aria-hidden />{" "}
              {chosen.length ? `Mark ${chosen.length} paid` : "Tick salaries to pay"}
            </Button>
          )}
        </div>
      </div>

      {data.status === "OPEN" && !data.over && (
        <p className="mb-3 rounded-xl border border-info/40 bg-info/5 px-3 py-2 text-sm">
          This month is still running. The figures below count the days so far, and it can be sent
          once it is over.
        </p>
      )}
      {wrong.length > 0 && (
        <p
          className="mb-3 flex items-center gap-2 rounded-xl border-2 border-destructive bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive"
          role="status"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden /> {wrong.length}{" "}
          {wrong.length === 1 ? "person has" : "people have"} something to put right before this
          month can go on.
        </p>
      )}
      {data.no_account.length > 0 && (
        <p className="mb-3 rounded-xl border border-orange-400 bg-orange-500/5 px-3 py-2 text-sm">
          <strong>Not in this payroll, because they have no CRM account:</strong>{" "}
          {data.no_account.join(", ")}. They punch on the office machine. Add them as users to pay
          them here.
        </p>
      )}
      <div className="mb-3">{t.bar}</div>
      <div className="overflow-x-auto rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              {canPay && (
                <TableHead className="w-10">
                  <Checkbox
                    aria-label="Tick everyone not paid"
                    checked={allPicked}
                    onCheckedChange={(on) => setPicked(on ? shownUnpaid : [])}
                  />
                </TableHead>
              )}
              {["Name", "Role"].map((h) => (
                <TableHead key={h}>
                  {h} {t.filter(h)}
                </TableHead>
              ))}
              {["Salary", "Cut", "Overtime", "Changes", "Advance", "Loan", "Net pay"].map((h) => (
                <TableHead key={h} className="text-right">
                  {h} {t.filter(h)}
                </TableHead>
              ))}
              <TableHead>Status {t.filter("Status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {t.rows.map((r) => {
              const l = r.line;
              const cell = (n: number) => (
                <TableCell className="whitespace-nowrap text-right tabular-nums">
                  {n ? rs(n) : <span className="text-muted-foreground">–</span>}
                </TableCell>
              );
              return (
                <TableRow key={r.user_id} {...rowOpen(() => onOpen(r.user_id))}>
                  {canPay && (
                    <TableCell>
                      {!r.paid_at && (
                        <Checkbox
                          aria-label={`Tick ${r.name}`}
                          checked={picked.includes(r.payslip_id!)}
                          onCheckedChange={(on) =>
                            setPicked((p) =>
                              on ? [...p, r.payslip_id!] : p.filter((x) => x !== r.payslip_id),
                            )
                          }
                        />
                      )}
                    </TableCell>
                  )}
                  <TableCell>
                    <span className="flex items-center gap-1.5 font-medium">
                      {r.name}
                      {r.asks && admin && (
                        <MessageCircle
                          className="h-4 w-4 text-brand-orange"
                          aria-label="Asked a question"
                        />
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground">{r.emp_code}</span>
                  </TableCell>
                  <TableCell>{roleLabel(r.role)}</TableCell>
                  {cell(l?.salary ?? 0)}
                  {cell(-(l?.cut ?? 0))}
                  {cell(l?.overtime ?? 0)}
                  {cell(l?.adjustment ?? 0)}
                  {cell(-(l?.advance_cut ?? 0))}
                  {cell(-(l?.loan_cut ?? 0))}
                  <TableCell className="whitespace-nowrap text-right font-semibold tabular-nums">
                    {l ? rs(l.net) : "–"}
                  </TableCell>
                  <TableCell className="min-w-44 text-sm">
                    {r.problems.length ? (
                      <span className="font-medium text-destructive">{r.problems.join(" ")}</span>
                    ) : r.paid_at ? (
                      <span className="text-success">
                        Paid {format(new Date(r.paid_at), "dd MMM")}, {r.bank}
                      </span>
                    ) : r.payslip_id ? (
                      "To pay"
                    ) : (
                      <span className="text-success">Ready</span>
                    )}
                    {r.notes.map((n) => (
                      <span key={n} className="block text-xs text-muted-foreground">
                        {n}
                      </span>
                    ))}
                  </TableCell>
                </TableRow>
              );
            })}
            {!t.rows.length && <NoMatch cols={canPay ? 12 : 11} />}
          </TableBody>
        </Table>
      </div>

      {one && <PersonPay data={data} row={one} admin={admin} onClose={() => onOpen(undefined)} />}
      {paying && (
        <PayDialog
          rows={chosen}
          month={data.month}
          onClose={() => setPaying(false)}
          onPaid={() => {
            setPicked([]);
            onMonth(data.month);
          }}
        />
      )}
      {returning && <ReturnDialog month={data.month} onClose={() => setReturning(false)} />}
    </>
  );
}
const stateOf = (r: PayRow, m: PayMonth) =>
  r.problems.length
    ? "To put right"
    : r.paid_at
      ? "Paid"
      : m.status === "APPROVED"
        ? "To pay"
        : "Ready";

function ReturnDialog({ month, onClose }: { month: string; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const back = useAct(() => returnMonth(month, reason.trim()), {
    keys: [PAY],
    done: "Sent back to Cost Control",
    after: onClose,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send {monthName(month)} back</DialogTitle>
          <DialogDescription>Cost Control puts it right and sends it again.</DialogDescription>
        </DialogHeader>
        <Field id="back-why" label="What to put right">
          <Textarea
            id="back-why"
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <DialogFooter>
          <Button
            disabled={reason.trim().length < 3 || back.isPending}
            onClick={() => back.mutate(undefined)}
          >
            Send back
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PayDialog({
  rows,
  month,
  onClose,
  onPaid,
}: {
  rows: PayRow[];
  month: string;
  onClose: () => void;
  onPaid: () => void;
}) {
  const [bank, setBank] = useState("");
  const [reference, setReference] = useState("");
  const total = rows.reduce((s, r) => s + (r.line?.net ?? 0), 0);
  const pay = useAct(
    () =>
      paySlips({
        ids: rows.map((r) => r.payslip_id!),
        bank_id: Number(bank),
        reference: reference.trim() || null,
      }),
    {
      keys: [PAY, ["banks"]],
      done: "Marked paid. Each person is told.",
      after: () => {
        onPaid();
        onClose();
      },
    },
  );
  return (
    <Dialog open onOpenChange={(o) => !o && !pay.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Mark {rows.length} {rows.length === 1 ? "salary" : "salaries"} paid
          </DialogTitle>
          <DialogDescription>
            {rs(total)} for {monthName(month)}. Send the money from the bank first: this only
            records it, and takes it off the bank's balance here.
          </DialogDescription>
        </DialogHeader>
        <Field id="pay-bank" label="Bank">
          <BankPick id="pay-bank" value={bank} onChange={setBank} />
        </Field>
        <Field id="pay-ref" label="Reference (optional)">
          <Input
            id="pay-ref"
            className="as-typed"
            maxLength={64}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
        </Field>
        <DialogFooter>
          <Button disabled={!bank || pay.isPending} onClick={() => pay.mutate(undefined)}>
            {pay.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Mark{" "}
            {rs(total)} paid
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One person in the month: their payslip, the Admin's changes, and the questions they asked. */
function PersonPay({
  data,
  row: r,
  admin,
  onClose,
}: {
  data: PayMonth;
  row: PayRow;
  admin: boolean;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [way, setWay] = useState<"add" | "less">("add");
  const [reason, setReason] = useState("");
  const [reply, setReply] = useState("");
  const change = useAct(
    () =>
      addAdjustment(data.month, {
        user_id: r.user_id,
        amount: (way === "add" ? 1 : -1) * Number(amount),
        reason: reason.trim(),
      }),
    {
      keys: [PAY],
      done: "Pay changed",
      after: () => {
        setAmount("");
        setReason("");
      },
    },
  );
  const remove = useAct((id: number) => removeAdjustment(id), {
    keys: [PAY],
    done: "Change removed",
  });
  const answer = useAct(() => answerPay(data.month, r.user_id, reply.trim()), {
    keys: [PAY],
    done: "Sent",
    after: () => setReply(""),
  });
  const talk = useQuery({
    queryKey: [...PAY, "messages", data.month, r.user_id],
    queryFn: () => fetchPayMessages(data.month, r.user_id),
    enabled: admin,
  });
  const file = useMutation({
    mutationFn: () => downloadPayslips(data.month, r.user_id),
    onError: (e) => toast.error("Not downloaded", { description: friendlyError(e) }),
  });
  const canChange = admin && data.status !== "APPROVED";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{r.name}</DialogTitle>
          <DialogDescription>
            {roleLabel(r.role)}, {monthName(data.month)}
            {r.paid_at && `. Paid on ${format(new Date(r.paid_at), "dd MMM yyyy")}`}
          </DialogDescription>
        </DialogHeader>
        {r.problems.map((p) => (
          <p
            key={p}
            className="rounded-lg border-2 border-destructive bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive"
          >
            {p}
          </p>
        ))}
        {r.line ? <SlipLines line={r.line} /> : null}
        {r.line && r.line.days.blank.length > 0 && (
          <p className="text-sm">
            No attendance on:{" "}
            {r.line.days.blank.map((d) => format(new Date(`${d}T00:00:00`), "dd MMM")).join(", ")}
            .{" "}
            <Link
              to={(admin ? "/admin/attendance" : "/cost-control/attendance") as never}
              search={{ tab: "fix" } as never}
              className="font-medium text-primary underline"
            >
              Settle them in To Fix
            </Link>
          </p>
        )}
        {r.notes.map((n) => (
          <p key={n} className="text-sm text-muted-foreground">
            {n}
          </p>
        ))}
        {canChange && r.line && r.line.adjustments.length > 0 && (
          <ul className="divide-y rounded-xl border" aria-label="Changes made">
            {r.line.adjustments.map((a) => (
              <li
                key={a.id}
                className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm"
              >
                <span>
                  {rs(a.amount)}: {a.reason}
                </span>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Remove ${a.reason}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(a.id)}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {canChange && (
          <section className="grid gap-3 rounded-xl border p-3" aria-label="Change the pay">
            <h3 className="text-sm font-semibold">Change the pay</h3>
            <div className="grid grid-cols-2 gap-2">
              <Select value={way} onValueChange={(v) => setWay(v as "add" | "less")}>
                <SelectTrigger aria-label="Add or take off">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="add">Add</SelectItem>
                  <SelectItem value="less">Take off</SelectItem>
                </SelectContent>
              </Select>
              <Rupees
                label="Amount"
                placeholder="Amount"
                max={7}
                value={amount}
                onChange={setAmount}
              />
            </div>
            <Input
              aria-label="Reason"
              placeholder="Reason, shown on the payslip"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <Button
              className="justify-self-end"
              disabled={!Number(amount) || reason.trim().length < 3 || change.isPending}
              onClick={() => change.mutate(undefined)}
            >
              Save change
            </Button>
          </section>
        )}
        {admin && (
          <section className="grid gap-2 rounded-xl border p-3" aria-label="Messages">
            <h3 className="text-sm font-semibold">Talk about this pay</h3>
            {(talk.data ?? []).map((m) => (
              <div
                key={m.id}
                className={
                  m.sender_id === r.user_id
                    ? "mr-8 rounded-lg bg-muted px-3 py-2 text-sm"
                    : "ml-8 rounded-lg bg-primary/10 px-3 py-2 text-sm"
                }
              >
                <p className="as-typed whitespace-pre-wrap">{m.body}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {m.sender.name}, {format(new Date(m.created_at), "dd MMM, h:mm a")}
                </p>
              </div>
            ))}
            <Textarea
              aria-label="Message"
              rows={2}
              maxLength={1000}
              placeholder={`Write to ${r.name}`}
              value={reply}
              onChange={(e) => setReply(e.target.value)}
            />
            <Button
              className="justify-self-end"
              variant="outline"
              disabled={!reply.trim() || answer.isPending}
              onClick={() => answer.mutate(undefined)}
            >
              Send message
            </Button>
          </section>
        )}
        {r.payslip_id && (
          <DialogFooter>
            <Button disabled={file.isPending} onClick={() => file.mutate()}>
              <Download className="mr-1.5 h-4 w-4" aria-hidden /> Download payslip
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
