import type { PayLine } from "@/api/payroll";
import { hours } from "@/components/attendance/Attendance";
import { cn } from "@/lib/utils";
import { rs } from "./bits";

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** One person's pay, line by line: what is added, what is taken off, and what is left. */
export function SlipLines({ line: l }: { line: PayLine }) {
  const plus: [string, string | null, number][] = [
    [
      l.days.whole_month ? "Salary" : "Salary for the days on the staff",
      l.days.whole_month
        ? `${rs(l.salary)} ÷ 30 = ${l.day_rate.toLocaleString("en-IN")} a day`
        : `${days(l.days.employed_days)} of ${rs(l.salary)}`,
      l.base,
    ],
  ];
  if (l.overtime)
    plus.push(["Overtime", `${hours(l.ot_minutes)} at ${rs(l.ot_rate)} an hour`, l.overtime]);
  const less: [string, string | null, number][] = [];
  if (l.cut)
    less.push([
      "Days missed",
      `${days(l.missed)} missed, ${l.leave_paid} paid as casual leave, ${l.cut_days} cut`,
      -l.cut,
    ]);
  if (l.advance_cut) less.push(["Salary advance", null, -l.advance_cut]);
  if (l.loan_cut) less.push(["Loan", `${rs(l.owed_before)} owed`, -l.loan_cut]);
  for (const a of l.adjustments)
    (a.amount > 0 ? plus : less).push([a.amount > 0 ? "Added" : "Taken off", a.reason, a.amount]);
  const row = ([name, detail, amount]: [string, string | null, number], i: number) => (
    <li key={`${name}${i}`} className="flex items-start justify-between gap-3 px-3 py-2">
      <span className="min-w-0 text-sm">
        {name}
        {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
      </span>
      <span
        className={cn(
          "shrink-0 text-sm font-medium tabular-nums",
          amount < 0 && "text-destructive",
        )}
      >
        {rs(amount)}
      </span>
    </li>
  );
  return (
    <div className="grid gap-3">
      <dl className="grid grid-cols-4 gap-2 text-center">
        {(
          [
            ["Present", l.days.present],
            ["Half days", l.days.half_days],
            ["Leave", l.days.leave],
            ["Absent", l.days.absent],
          ] as const
        ).map(([name, n]) => (
          <div key={name} className="flex flex-col-reverse rounded-lg border px-1 py-2">
            <dt className="text-xs text-muted-foreground">{name}</dt>
            <dd className="text-lg font-semibold tabular-nums">{n}</dd>
          </div>
        ))}
      </dl>
      <ul className="divide-y overflow-hidden rounded-xl border">
        {plus.map(row)}
        {less.map(row)}
        <li className="flex items-center justify-between gap-3 bg-primary/10 px-3 py-3 font-semibold">
          <span>Net pay</span>
          <span className="text-lg tabular-nums">{rs(l.net)}</span>
        </li>
      </ul>
      {l.days.unrecorded > 0 && (
        <p className="text-sm text-muted-foreground">
          {days(l.days.unrecorded)} before the office machines were connected {l.days.unrecorded === 1 ? "is" : "are"} paid in full.
        </p>
      )}
      {(l.owed_before > 0 || l.owed_after > 0) && (
        <p className="text-sm text-muted-foreground">
          Loan left after this month: {rs(l.owed_after)}
        </p>
      )}
    </div>
  );
}
