import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Trash2 } from "lucide-react";
import { todayIST } from "@/api/allocation";
import {
  addLoan,
  fetchLoan,
  fetchPeople,
  fetchPaySettings,
  PAY,
  removeLoan,
  savePerson,
  saveSalaries,
  type LoanKind,
  type PayPerson,
} from "@/api/payroll";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { rowOpen } from "@/hooks/useRowLink";
import { thisAttendanceMonth } from "@/lib/attendance-month";
import { useAuth } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { askConfirm } from "@/lib/title-case";
import { BankPick, digits, Field, monthName, rs, Rupees, shortDay, useAct } from "./bits";

export const LOAN_LABEL: Record<LoanKind, string> = {
  GIVEN: "Loan or amount owed",
  REPAID: "Paid back",
  CUT: "Cut from salary",
  ADVANCE_LEFT: "Advance the salary could not cover",
};

/** Every employee with their salary, joining date, machine number, overtime rate and loan. */
export function People() {
  const { user } = useAuth();
  const admin = user?.role === "ADMIN";
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [...PAY, "people"],
    queryFn: fetchPeople,
  });
  const settings = useQuery({ queryKey: [...PAY, "settings"], queryFn: fetchPaySettings });
  const [open, setOpen] = useState<number | null>(null);
  /** Salaries typed so far, while many are entered at once; null when they are only shown. */
  const [typed, setTyped] = useState<Record<number, string> | null>(null);
  const [from, setFrom] = useState("");
  const start = settings.data?.payroll_start_month ?? "";
  const now = thisAttendanceMonth();
  const fromMonth = from || (start > now ? start : now);
  const t = useTableTools(
    data,
    {
      Name: (p) => p.name,
      Role: (p) => roleLabel(p.role),
      Salary: { number: (p) => p.salary ?? p.rates[0]?.amount ?? 0, unit: "₹" },
      "Machine no.": (p) => p.machine_no ?? "Not set",
      Loan: { number: (p) => p.owed, unit: "₹" },
      Payroll: (p) => (!p.is_active ? "Left" : p.on_payroll ? "On payroll" : "Not on payroll"),
    },
    { more: (p) => p.emp_code, label: "employees" },
  );
  const rows = Object.entries(typed ?? {})
    .filter(([, v]) => Number(v))
    .map(([id, v]) => ({ user_id: Number(id), amount: Number(v) }));
  const save = useAct(() => saveSalaries(fromMonth, rows), {
    keys: [PAY],
    done: `${rows.length} ${rows.length === 1 ? "salary" : "salaries"} saved`,
    after: () => setTyped(null),
  });
  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  const without = data!.filter((p) => p.is_active && p.on_payroll && !p.rates.length).length;
  const person = data!.find((p) => p.id === open);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">{t.bar}</div>
        {admin && !typed && (
          <Button onClick={() => setTyped({})}>
            <Pencil className="mr-1.5 h-4 w-4" aria-hidden /> Enter salaries
          </Button>
        )}
        {typed && (
          <>
            <Field id="from-month" label="These salaries count from">
              <Input
                id="from-month"
                type="month"
                className="w-44"
                value={fromMonth}
                onChange={(e) => setFrom(e.target.value)}
              />
            </Field>
            <Button variant="outline" onClick={() => setTyped(null)}>
              Cancel
            </Button>
            <Button
              disabled={!rows.length || save.isPending}
              onClick={() => save.mutate(undefined)}
            >
              Save {rows.length || ""} {rows.length === 1 ? "salary" : "salaries"}
            </Button>
          </>
        )}
      </div>
      {without > 0 && (
        <p className="mb-3 rounded-xl border-2 border-destructive bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive">
          {without} {without === 1 ? "person has" : "people have"} no salary yet. The month cannot
          be sent until each has one.
        </p>
      )}
      <div className="overflow-x-auto rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name {t.filter("Name")}</TableHead>
              <TableHead>Role {t.filter("Role")}</TableHead>
              <TableHead className="text-right">Monthly salary {t.filter("Salary")}</TableHead>
              <TableHead>Joined</TableHead>
              <TableHead>Machine no. {t.filter("Machine no.")}</TableHead>
              <TableHead className="text-right">Overtime an hour</TableHead>
              <TableHead className="text-right">Loan {t.filter("Loan")}</TableHead>
              <TableHead>Payroll {t.filter("Payroll")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {t.rows.map((p) => {
              const next = p.rates.find((r) => r.from_month > now);
              return (
                <TableRow key={p.id} {...rowOpen(() => setOpen(p.id))}>
                  <TableCell>
                    <span className="font-medium">{p.name}</span>
                    <span className="block text-xs text-muted-foreground">{p.emp_code}</span>
                  </TableCell>
                  <TableCell>{roleLabel(p.role)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {typed && !p.with_target ? (
                      <Rupees
                        label={`Salary of ${p.name}`}
                        max={7}
                        className="ml-auto w-32 text-right"
                        placeholder={p.salary ? String(p.salary) : "Salary"}
                        value={typed[p.id] ?? ""}
                        onChange={(v) => setTyped({ ...typed, [p.id]: v })}
                      />
                    ) : (
                      <>
                        {p.salary ? (
                          rs(p.salary)
                        ) : !next && p.on_payroll && p.is_active ? (
                          <span className="font-medium text-destructive">Not set</span>
                        ) : (
                          "–"
                        )}
                        {p.with_target && (
                          <span className="block text-xs text-muted-foreground">
                            Set with the CSM target
                          </span>
                        )}
                        {next && (
                          <span className="block text-xs text-muted-foreground">
                            {rs(next.amount)} from {monthName(next.from_month)}
                          </span>
                        )}
                      </>
                    )}
                  </TableCell>
                  <TableCell>
                    {p.joined_on ? (
                      shortDay(p.joined_on)
                    ) : (
                      <span className="text-muted-foreground">Added {shortDay(p.added_on)}</span>
                    )}
                  </TableCell>
                  <TableCell className="as-typed">{p.machine_no ?? "–"}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {p.ot_rate != null ? rs(p.ot_rate) : "–"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {p.owed ? rs(p.owed) : "–"}
                  </TableCell>
                  <TableCell>{!p.is_active ? "Left" : p.on_payroll ? "Yes" : "No"}</TableCell>
                </TableRow>
              );
            })}
            {!t.rows.length && <NoMatch cols={8} />}
          </TableBody>
        </Table>
      </div>
      {person && <PersonDialog key={person.id} person={person} onClose={() => setOpen(null)} />}
    </>
  );
}

function PersonDialog({ person: p, onClose }: { person: PayPerson; onClose: () => void }) {
  const { user } = useAuth();
  const admin = user?.role === "ADMIN";
  const ccm = user?.role === "COST_CONTROL_MANAGER";
  const [on, setOn] = useState(p.on_payroll);
  const [joined, setJoined] = useState(p.joined_on ?? "");
  const [left, setLeft] = useState(p.left_on ?? "");
  const [ot, setOt] = useState(p.ot_rate == null ? "" : String(p.ot_rate));
  const save = useAct(
    () =>
      savePerson(
        p.id,
        {
          on_payroll: on,
          joined_on: joined || null,
          left_on: left || null,
          ot_rate: ot === "" ? null : Number(ot),
        },
      ),
    { keys: [PAY, ["attendance"]], done: "Saved", after: onClose },
  );
  const id = (x: string) => `pay-${x}`;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{p.name}</DialogTitle>
          <DialogDescription>
            {roleLabel(p.role)}, {p.emp_code}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex items-center gap-3 sm:col-span-2">
            <Switch id={id("on")} checked={on} disabled={!admin} onCheckedChange={setOn} />
            <Label htmlFor={id("on")}>On payroll</Label>
          </div>
          <Field id={id("joined")} label="Joining date" hint="Pay is counted from this day.">
            <Input
              id={id("joined")}
              type="date"
              disabled={!admin}
              value={joined}
              onChange={(e) => setJoined(e.target.value)}
            />
          </Field>
          <Field id={id("left")} label="Last working day" hint="Only for someone who leaves.">
            <Input
              id={id("left")}
              type="date"
              disabled={!admin}
              value={left}
              onChange={(e) => setLeft(e.target.value)}
            />
          </Field>
          <Field
            id={id("code")}
            label="Number in the attendance machine"
            hint="Matched on the Attendance page, under Machines."
          >
            <Input id={id("code")} className="as-typed" disabled value={p.machine_no ?? "Not set"} />
          </Field>
          <Field
            id={id("ot")}
            label="Overtime, rupees an hour"
            hint="Empty: the rate in Settings is used."
          >
            <Rupees id={id("ot")} max={4} value={ot} onChange={(v) => admin && setOt(v)} />
          </Field>
        </div>
        {p.rates.length > 0 && (
          <div className="text-sm">
            <h3 className="mb-1 font-semibold">Salary</h3>
            <ul className="divide-y rounded-xl border">
              {p.rates.map((r) => (
                <li key={r.from_month} className="flex justify-between px-3 py-1.5">
                  <span>From {monthName(r.from_month)}</span>
                  <span className="tabular-nums">{rs(r.amount)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <Loan person={p} canEdit={ccm} />
        {admin && (
          <DialogFooter>
            <Button disabled={save.isPending} onClick={() => save.mutate(undefined)}>
              Save
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** What the person owes, how it came about, and Cost Control's entries. */
function Loan({ person, canEdit }: { person: PayPerson; canEdit: boolean }) {
  const { data } = useQuery({
    queryKey: [...PAY, "loan", person.id],
    queryFn: () => fetchLoan(person.id),
  });
  const [kind, setKind] = useState<"GIVEN" | "REPAID">("GIVEN");
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState(todayIST);
  const [note, setNote] = useState("");
  const [bank, setBank] = useState("none");
  const add = useAct(
    () =>
      addLoan({
        user_id: person.id,
        kind,
        amount: Number(amount),
        day,
        note: note.trim() || null,
        bank_id: bank === "none" ? null : Number(bank),
      }),
    {
      keys: [PAY, ["banks"]],
      done: "Loan entry saved",
      after: () => {
        setAmount("");
        setNote("");
      },
    },
  );
  const remove = useAct((id: number) => removeLoan(id), { keys: [PAY], done: "Entry removed" });
  return (
    <section className="grid gap-2 text-sm" aria-label="Loan">
      <h3 className="font-semibold">Loan: {rs(data?.owed ?? person.owed)} owed</h3>
      {!!data?.entries.length && (
        <ul className="max-h-48 divide-y overflow-y-auto rounded-xl border">
          {data.entries.map((e) => (
            <li key={e.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <span className="min-w-0">
                {LOAN_LABEL[e.kind]}
                <span className="block text-xs text-muted-foreground">
                  {shortDay(e.day)}
                  {e.bank && `, ${e.bank}`}
                  {e.note && `, ${e.note}`}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1 tabular-nums">
                {rs(e.amount)}
                {canEdit && !e.payslip_id && !e.bank_id && (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Remove this entry"
                    disabled={remove.isPending}
                    onClick={() => askConfirm("Remove this entry?") && remove.mutate(e.id)}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <div className="grid gap-3 rounded-xl border p-3 sm:grid-cols-2">
          <Field id="loan-kind" label="Entry">
            <Select value={kind} onValueChange={(v) => setKind(v as "GIVEN" | "REPAID")}>
              <SelectTrigger id="loan-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="GIVEN">Amount they owe</SelectItem>
                <SelectItem value="REPAID">Money paid back</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field id="loan-amount" label="Amount">
            <Rupees id="loan-amount" max={7} value={amount} onChange={setAmount} />
          </Field>
          <Field id="loan-day" label="Date">
            <Input
              id="loan-day"
              type="date"
              max={todayIST()}
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
          </Field>
          <Field id="loan-bank" label="Bank" hint="Pick a bank only if the money moves now.">
            <BankPick
              id="loan-bank"
              value={bank}
              onChange={setBank}
              none="No bank, already given"
            />
          </Field>
          <Field id="loan-note" label="Note (optional)">
            <Input
              id="loan-note"
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Button
            className="self-end justify-self-end"
            variant="outline"
            disabled={!Number(digits(amount)) || !day || add.isPending}
            onClick={() => add.mutate(undefined)}
          >
            Add entry
          </Button>
        </div>
      )}
    </section>
  );
}
