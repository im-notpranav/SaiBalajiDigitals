import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchPaySettings, PAY, savePaySettings, type PaySettings as Values } from "@/api/payroll";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/auth-store";
import { Field, monthName, rs, Rupees, useAct } from "./bits";

const FIELD_ROLES = [
  ["PASTER", "Paster"],
  ["HELPER", "Helper"],
  ["DRIVER", "Driver"],
  ["OTHER", "Everyone else"],
] as const;

export function PaySettings() {
  const { data, error, refetch } = useQuery({
    queryKey: [...PAY, "settings"],
    queryFn: fetchPaySettings,
  });
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <LoadingState />;
  return <Form key={JSON.stringify(data)} data={data} />;
}

function Form({ data }: { data: Values }) {
  const { user } = useAuth();
  const admin = user?.role === "ADMIN";
  const [start, setStart] = useState(data.payroll_start_month);
  const [leave, setLeave] = useState(String(data.payroll_paid_leave));
  const [ot, setOt] = useState(
    () =>
      Object.fromEntries(
        FIELD_ROLES.map(([r]) => [r, String(data.payroll_ot_rates[r] || "")]),
      ) as Record<string, string>,
  );
  const save = useAct(
    () =>
      savePaySettings({
        payroll_start_month: start,
        payroll_paid_leave: Number(leave),
        payroll_ot_rates: {
          PASTER: Number(ot.PASTER),
          HELPER: Number(ot.HELPER),
          DRIVER: Number(ot.DRIVER),
          OTHER: Number(ot.OTHER),
        },
      }),
    { keys: [PAY], done: "Settings saved" },
  );
  return (
    <fieldset disabled={!admin} className="grid max-w-4xl gap-6">
      <section className="surface-panel grid gap-4 p-4 sm:grid-cols-2">
        <Field
          id="set-start"
          label="First payroll month"
          hint={
            data.started
              ? "Fixed, because a month was sent already."
              : "No month before this is calculated. January is 21 December to 20 January."
          }
        >
          <Input
            id="set-start"
            type="month"
            disabled={data.started}
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </Field>
        <Field
          id="set-leave"
          label="Paid casual leave a month, in days"
          hint="Leave not used is lost at the end of the month."
        >
          <Rupees id="set-leave" max={1} value={leave} onChange={setLeave} />
        </Field>
      </section>
      <section className="surface-panel grid gap-3 p-4">
        <h2 className="font-semibold">Overtime, rupees an hour</h2>
        <div className="grid gap-4 sm:grid-cols-4">
          {FIELD_ROLES.map(([r, label]) => (
            <Field key={r} id={`set-ot-${r}`} label={label}>
              <Rupees
                id={`set-ot-${r}`}
                max={4}
                value={ot[r]!}
                onChange={(v) => setOt({ ...ot, [r]: v })}
              />
            </Field>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          One person's own rate can be typed on the Employees tab. Only approved overtime is paid.
        </p>
      </section>
      <section className="surface-panel grid gap-2 p-4 text-sm">
        <h2 className="font-semibold">Loan cut each month</h2>
        <ul className="divide-y rounded-xl border">
          {data.loan_cuts.map((c, i) => (
            <li key={c.cut} className="flex justify-between px-3 py-1.5 tabular-nums">
              <span>
                {c.to === null
                  ? `Owing more than ${rs(data.loan_cuts[i - 1]!.to!)}`
                  : i === 0
                    ? "Owing less than ₹10,000"
                    : `Owing up to ${rs(c.to)}`}
              </span>
              <span className="font-medium">{rs(c.cut)}</span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          Worked out on what is still owed each month, so the cut gets smaller as the loan does.
        </p>
      </section>
      {admin && (
        <Button
          className="justify-self-start"
          disabled={!start || leave === "" || save.isPending}
          onClick={() => save.mutate(undefined)}
        >
          Save settings
        </Button>
      )}
      {!admin && (
        <p className="text-sm text-muted-foreground">
          The Admin changes these. Payroll starts in {monthName(data.payroll_start_month)}.
        </p>
      )}
    </fieldset>
  );
}
