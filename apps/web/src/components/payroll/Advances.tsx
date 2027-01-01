import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { HandCoins } from "lucide-react";
import {
  decideAdvance,
  fetchAdvances,
  PAY,
  payAdvance,
  type Advance,
  type AdvanceStatus,
} from "@/api/payroll";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { rowOpen } from "@/hooks/useRowLink";
import { useAuth } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { BankPick, Field, rs, useAct } from "./bits";

export const ADVANCE: Record<AdvanceStatus, { label: string; className: string }> = {
  PENDING: { label: "Waiting for the Admin", className: "text-brand-orange" },
  APPROVED: { label: "Approved, to pay", className: "text-info" },
  PAID: { label: "Paid", className: "text-success" },
  REJECTED: { label: "Rejected", className: "text-destructive" },
  CANCELLED: { label: "Cancelled", className: "text-muted-foreground" },
};

/** Salary advances of everyone: the Admin decides, Cost Control pays. */
export function Advances() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [...PAY, "advances"],
    queryFn: fetchAdvances,
  });
  const [open, setOpen] = useState<number | null>(null);
  const t = useTableTools(
    data,
    {
      Name: (a) => a.name,
      Asked: { date: (a) => a.created_at },
      Amount: { number: (a) => a.amount, unit: "₹" },
      Status: (a) => ADVANCE[a.status].label,
    },
    { more: (a) => `${a.reason} ${a.emp_code}`, label: "advances" },
  );
  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data!.length)
    return (
      <EmptyState
        icon={HandCoins}
        title="No advances asked for"
        description="Employees ask on their My Pay page. It then comes here for the Admin."
      />
    );
  const one = data!.find((a) => a.id === open);
  return (
    <>
      <div className="mb-3">{t.bar}</div>
      <div className="overflow-x-auto rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name {t.filter("Name")}</TableHead>
              <TableHead>Asked {t.filter("Asked")}</TableHead>
              <TableHead className="text-right">Amount {t.filter("Amount")}</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>Status {t.filter("Status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {t.rows.map((a) => (
              <TableRow key={a.id} data-focus={a.id} {...rowOpen(() => setOpen(a.id))}>
                <TableCell>
                  <span className="font-medium">{a.name}</span>
                  <span className="block text-xs text-muted-foreground">{roleLabel(a.role)}</span>
                </TableCell>
                <TableCell>{format(new Date(a.created_at), "dd MMM yyyy")}</TableCell>
                <TableCell className="text-right font-semibold tabular-nums">
                  {rs(a.amount)}
                </TableCell>
                <TableCell className="max-w-72">{a.reason}</TableCell>
                <TableCell className={cn("font-medium", ADVANCE[a.status].className)}>
                  {ADVANCE[a.status].label}
                </TableCell>
              </TableRow>
            ))}
            {!t.rows.length && <NoMatch cols={5} />}
          </TableBody>
        </Table>
      </div>
      {one && <AdvanceDialog key={one.id} advance={one} onClose={() => setOpen(null)} />}
    </>
  );
}

function AdvanceDialog({ advance: a, onClose }: { advance: Advance; onClose: () => void }) {
  const { user } = useAuth();
  const [note, setNote] = useState("");
  const [bank, setBank] = useState("");
  const [reference, setReference] = useState("");
  const decide = useAct(
    (s: "APPROVED" | "REJECTED") => decideAdvance(a.id, s, note.trim() || null),
    { keys: [PAY], done: "Decided", after: onClose },
  );
  const pay = useAct(
    () => payAdvance(a.id, { bank_id: Number(bank), reference: reference.trim() || null }),
    { keys: [PAY, ["banks"]], done: "Marked paid", after: onClose },
  );
  const facts: [string, string | null][] = [
    ["Amount", rs(a.amount)],
    ["Reason", a.reason],
    ["Monthly salary", a.salary ? rs(a.salary) : "Not set"],
    ["Loan already owed", a.owed ? rs(a.owed) : "None"],
    ["Admin's note", a.decision_note],
    ["Paid", a.paid_at ? `${format(new Date(a.paid_at), "dd MMM yyyy")}, ${a.bank}` : null],
    [
      "Cut from salary",
      a.status === "PAID" ? (a.payslip_id ? "Yes" : "In the month it was paid") : null,
    ],
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Advance for {a.name}</DialogTitle>
          <DialogDescription>
            {ADVANCE[a.status].label}. The whole amount comes off the salary of the month it is paid
            in.
          </DialogDescription>
        </DialogHeader>
        <dl className="grid gap-2 text-sm">
          {facts
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="text-right font-medium">{v}</dd>
              </div>
            ))}
        </dl>
        {a.status === "PENDING" && user?.role === "ADMIN" && (
          <>
            <Field id="adv-note" label="Note (needed to reject)">
              <Input
                id="adv-note"
                maxLength={300}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
            <DialogFooter className="gap-2">
              <Button
                variant="outline"
                disabled={note.trim().length < 3 || decide.isPending}
                onClick={() => decide.mutate("REJECTED")}
              >
                Reject
              </Button>
              <Button disabled={decide.isPending} onClick={() => decide.mutate("APPROVED")}>
                Approve
              </Button>
            </DialogFooter>
          </>
        )}
        {a.status === "APPROVED" && user?.role === "COST_CONTROL_MANAGER" && (
          <>
            <Field id="adv-bank" label="Bank" hint="Send the money first: this records it.">
              <BankPick id="adv-bank" value={bank} onChange={setBank} />
            </Field>
            <Field id="adv-ref" label="Reference (optional)">
              <Input
                id="adv-ref"
                className="as-typed"
                maxLength={64}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </Field>
            <DialogFooter>
              <Button disabled={!bank || pay.isPending} onClick={() => pay.mutate(undefined)}>
                Mark {rs(a.amount)} paid
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
