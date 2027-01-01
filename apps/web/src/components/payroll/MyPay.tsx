import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import { CalendarCheck, ChevronRight, Download, HandCoins, Wallet } from "lucide-react";
import { toast } from "sonner";
import {
  askAboutPay,
  askAdvance,
  cancelAdvance,
  downloadMyPayslip,
  fetchMyPay,
  MY_PAY,
  PAY,
  type MyPay as Pay,
} from "@/api/payroll";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAddLink } from "@/hooks/useLinkParam";
import { monthSpanLabel } from "@/lib/attendance-month";
import { useAuth } from "@/lib/auth-store";
import { destinationFor } from "@/lib/use-order-nav";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { ADVANCE } from "./Advances";
import { Field, monthName, rs, Rupees, shortDay, useAct } from "./bits";
import { LOAN_LABEL } from "./People";
import { SlipLines } from "./SlipLines";

const STATE = {
  DRAFT: "Draft, not approved yet",
  APPROVED: "Approved, to be paid",
  PAID: "Paid",
} as const;

/** What an employee sees of their own pay: payslips, days, advances and loan. */
export function MyPay() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: MY_PAY, queryFn: fetchMyPay });
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  useAddLink("advance", true, () => setAsking(true));
  const cancel = useAct((id: number) => cancelAdvance(id), {
    keys: [MY_PAY, PAY],
    done: "Request cancelled",
  });
  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  const d = data!;
  const slip = d.months.find((m) => m.month === open);
  const waiting = d.advances.some((a) => a.status === "PENDING");
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <section className="surface-panel p-4" aria-labelledby="slips">
        <h2 id="slips" className="mb-3 flex items-center gap-2 font-semibold">
          <Wallet className="h-5 w-5 text-orange-500" aria-hidden /> Payslips
        </h2>
        {!d.months.length ? (
          <p className="text-sm text-muted-foreground">
            Your payslips appear here once a month is prepared.
          </p>
        ) : (
          <ul className="divide-y rounded-xl border">
            {d.months.map((m) => (
              <li key={m.month}>
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-3 px-3 py-3 text-left hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setOpen(m.month)}
                >
                  <span>
                    <span className="font-medium">{monthName(m.month)}</span>
                    <span className="ml-1.5 text-xs text-muted-foreground">
                      {monthSpanLabel(m.month)}
                    </span>
                    <span
                      className={cn(
                        "block text-xs",
                        m.status === "PAID" ? "text-success" : "text-brand-orange",
                      )}
                    >
                      {STATE[m.status]}
                    </span>
                  </span>
                  <span className="flex items-center gap-1 font-semibold tabular-nums">
                    {rs(m.line.net)}{" "}
                    <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="surface-panel p-4" aria-labelledby="advances">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 id="advances" className="flex items-center gap-2 font-semibold">
            <HandCoins className="h-5 w-5 text-orange-500" aria-hidden /> Salary advance
          </h2>
          <Button
            size="sm"
            disabled={waiting}
            title={waiting ? "One request is waiting already" : undefined}
            onClick={() => setAsking(true)}
          >
            Ask for an advance
          </Button>
        </div>
        {!d.advances.length ? (
          <p className="text-sm text-muted-foreground">
            Ask here when you need part of your salary early. The whole amount comes off that
            month's salary.
          </p>
        ) : (
          <ul className="max-h-80 divide-y overflow-y-auto rounded-xl border">
            {d.advances.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-semibold tabular-nums">{rs(a.amount)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {format(new Date(a.created_at), "dd MMM yyyy")}, {a.reason}
                  </span>
                  {a.decision_note && (
                    <span className="block text-xs">Admin: {a.decision_note}</span>
                  )}
                </span>
                <span className="shrink-0 text-right">
                  <span className={cn("text-xs font-medium", ADVANCE[a.status].className)}>
                    {ADVANCE[a.status].label}
                  </span>
                  {a.status === "PENDING" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="mt-1 block"
                      disabled={cancel.isPending}
                      onClick={() => askConfirm("Cancel this request?") && cancel.mutate(a.id)}
                    >
                      Cancel
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <MyDays />

      <div className="grid gap-4">
        {(d.owed > 0 || d.loan_entries.length > 0) && (
          <section className="surface-panel p-4" aria-labelledby="loan">
            <h2 id="loan" className="mb-2 font-semibold">
              Loan: {rs(d.owed)} left
            </h2>
            <ul className="max-h-64 divide-y overflow-y-auto rounded-xl border text-sm">
              {d.loan_entries.map((e) => (
                <li key={e.id} className="flex justify-between gap-3 px-3 py-1.5">
                  <span>
                    {LOAN_LABEL[e.kind]}
                    <span className="block text-xs text-muted-foreground">
                      {shortDay(e.day)}
                      {e.note && `, ${e.note}`}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums">{rs(e.amount)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      {asking && <AskAdvance onClose={() => setAsking(false)} />}
      {slip && (
        <MySlip
          slip={slip}
          messages={d.messages.filter((m) => m.month === slip.month)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

/** The days behind the pay are on the person's attendance page, where a wrong one is corrected. */
function MyDays() {
  const { user } = useAuth();
  const to = destinationFor(user!.role, "my-attendance");
  return (
    <section className="surface-panel p-4" aria-labelledby="days">
      <h2 id="days" className="mb-2 flex items-center gap-2 font-semibold">
        <CalendarCheck className="h-5 w-5 text-orange-500" aria-hidden /> My days
      </h2>
      <p className="mb-3 text-sm text-muted-foreground">
        A month's pay counts the days from the 21st to the 20th. If a day is wrong, ask the Admin to
        correct it before the month is approved.
      </p>
      <Button asChild variant="outline">
        <Link to={to as never}>Open my attendance</Link>
      </Button>
    </section>
  );
}

function AskAdvance({ onClose }: { onClose: () => void }) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const send = useAct(() => askAdvance(Number(amount), reason.trim()), {
    keys: [MY_PAY, PAY],
    done: "Sent to the Admin",
    after: onClose,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ask for an advance</DialogTitle>
          <DialogDescription>
            The Admin decides, then Cost Control pays it. The whole amount comes off your salary of
            the month it is paid in.
          </DialogDescription>
        </DialogHeader>
        <Field id="ask-amount" label="Amount">
          <Rupees id="ask-amount" max={7} value={amount} onChange={setAmount} />
        </Field>
        <Field id="ask-reason" label="Reason">
          <Input
            id="ask-reason"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <DialogFooter>
          <Button
            disabled={!Number(amount) || reason.trim().length < 3 || send.isPending}
            onClick={() => send.mutate(undefined)}
          >
            Send to Admin
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MySlip({
  slip,
  messages,
  onClose,
}: {
  slip: Pay["months"][number];
  messages: Pay["messages"];
  onClose: () => void;
}) {
  const [body, setBody] = useState("");
  const ask = useAct(() => askAboutPay(slip.month, body.trim()), {
    keys: [MY_PAY],
    done: "Sent to the Admin",
    after: () => setBody(""),
  });
  const file = useMutation({
    mutationFn: () => downloadMyPayslip(slip.month),
    onError: (e) => toast.error("Not downloaded", { description: friendlyError(e) }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{monthName(slip.month)}</DialogTitle>
          <DialogDescription>
            {monthSpanLabel(slip.month)}. {STATE[slip.status]}
            {slip.paid_at && ` on ${format(new Date(slip.paid_at), "dd MMM yyyy")}`}
          </DialogDescription>
        </DialogHeader>
        <SlipLines line={slip.line} />
        <section className="grid gap-2" aria-label="Questions">
          <h3 className="text-sm font-semibold">Ask the Admin about this pay</h3>
          {messages.map((m) => (
            <div
              key={m.id}
              className={cn(
                "rounded-lg px-3 py-2 text-sm",
                m.mine ? "ml-8 bg-primary/10" : "mr-8 bg-muted",
              )}
            >
              <p className="as-typed whitespace-pre-wrap">{m.body}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {m.mine ? "You" : m.sender}, {format(new Date(m.created_at), "dd MMM, h:mm a")}
              </p>
            </div>
          ))}
          <Textarea
            aria-label="Your question"
            rows={2}
            maxLength={1000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <Button
            variant="outline"
            className="justify-self-end"
            disabled={body.trim().length < 2 || ask.isPending}
            onClick={() => ask.mutate(undefined)}
          >
            Send question
          </Button>
        </section>
        {slip.status !== "DRAFT" && (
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
