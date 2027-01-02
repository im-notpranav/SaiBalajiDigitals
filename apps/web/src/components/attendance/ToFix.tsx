import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { CheckCircle2, Fingerprint } from "lucide-react";
import { fetchToFix, type ToFix as Fixes } from "@/api/attendance";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Panel } from "@/components/reports/parts";
import { Button } from "@/components/ui/button";
import { isOverseer, useAuth } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import type { UserRole } from "@sb-oms/shared-types";
import { dayName } from "./Attendance";
import { CorrectionDialog, SettleDays, useWaitingAttendance, WaitingAttendance } from "./Requests";
import { clock } from "./Report";

/** Corrections and leave are for the Admin and Cost Control; the Production Manager sees the rest. */
const seesRequests = (role?: string) => role === "ADMIN" || role === "COST_CONTROL_MANAGER" || isOverseer(role);
const useFixes = () => useQuery({ queryKey: ["attendance", "to-fix"], queryFn: fetchToFix, refetchInterval: 120_000 });

/** How much is on the tab, for its number. */
export function useToFixCount() {
  const fixes = useFixes();
  const waiting = useWaitingAttendance(seesRequests(useAuth().user?.role));
  return fixes.data ? fixes.data.days.length + fixes.data.unknown.length + fixes.data.blanks.length + (waiting.data?.requests.length ?? 0) : undefined;
}

/** What needs someone (owner, 2027-01-01): requests, days without a time in or out, days that say nothing, and unknown numbers. */
export function ToFix({ onMachine }: { onMachine: () => void }) {
  const role = useAuth().user?.role;
  const asks = seesRequests(role);
  const mayFix = role === "ADMIN" || role === "COST_CONTROL_MANAGER";
  const fixes = useFixes();
  const waiting = useWaitingAttendance(asks);
  const [fix, setFix] = useState<Fixes["days"][number] | null>(null);
  const [settle, setSettle] = useState<{ p: Fixes["blanks"][number]; from: string; to: string } | null>(null);
  if (fixes.isPending || (asks && waiting.isPending)) return <LoadingState label="Looking for what to fix…" />;
  if (!fixes.data || (asks && !waiting.data)) return <ErrorState error={fixes.error ?? waiting.error} onRetry={() => { void fixes.refetch(); void waiting.refetch(); }} />;
  const { days, unknown, blanks } = fixes.data;
  const requests = waiting.data?.requests ?? [];
  if (!days.length && !unknown.length && !blanks.length && !requests.length) return <EmptyState icon={CheckCircle2} title="Nothing to fix" description="Requests, missing punches, days with nothing recorded and unknown numbers show here." />;
  return (
    <div className="grid gap-4">
      {requests.length > 0 && (
        <section aria-labelledby="fix-requests" className="grid gap-2">
          <h2 id="fix-requests" className="font-semibold">Requests <span className="tabular-nums text-orange-600">{requests.length}</span></h2>
          <WaitingAttendance rows={requests} />
        </section>
      )}
      {days.length > 0 && (
        <Panel title={`Login or logout missing (${days.length})`} description="Each counts as a half day until the Admin approves the right time. The employee can ask from their own calendar." className="[&_h3]:text-base">
          <ul className="divide-y">
            {days.map((p) => (
              <li key={`${p.key} ${p.day.day}`} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                <span className="min-w-0 flex-1 basis-48"><strong>{p.name}</strong><span className="block text-xs text-muted-foreground">{[roleLabel(p.role as UserRole), p.emp_code].filter(Boolean).join(" · ")}</span></span>
                <span className="min-w-0 flex-1 basis-48">{dayName(p.day.day)}<span className="block text-xs tabular-nums text-muted-foreground">{p.day.cut === "NO_IN" ? `Login missing, out ${clock(p.day.out_at, p.day.day)}` : `Logout missing, in ${clock(p.day.in_at, p.day.day)}`}</span></span>
                {mayFix && <Button size="sm" variant="outline" onClick={() => setFix(p)}>{role === "ADMIN" ? "Put in the time" : "Ask the Admin"}</Button>}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {blanks.length > 0 && (
        <Panel title={`Nothing recorded (${blanks.length})`} description="Working days on which neither the office machine nor the phone says anything. The month's payroll cannot be sent until each one is settled." className="[&_h3]:text-base">
          <ul className="divide-y">
            {blanks.map((p) => (
              <li key={p.key} className="flex flex-wrap items-start gap-3 py-2.5 text-sm">
                <span className="min-w-0 flex-1 basis-48"><strong>{p.name}</strong><span className="block text-xs text-muted-foreground">{[roleLabel(p.role as UserRole), p.emp_code].filter(Boolean).join(" · ")}</span></span>
                <ul className="grid flex-1 basis-64 gap-2">
                  {p.ranges.map((r) => (
                    <li key={r.from} className="flex flex-wrap items-center justify-between gap-2">
                      <span>{r.from === r.to ? dayName(r.from) : `${dayName(r.from)} to ${dayName(r.to)}`}{r.days > 1 && <span className="block text-xs text-muted-foreground">{r.days} working days</span>}</span>
                      {mayFix && <Button size="sm" variant="outline" aria-label={`Settle ${dayName(r.from)} for ${p.name}`} onClick={() => setSettle({ p, from: r.from, to: r.to })}>{role === "ADMIN" ? "Enter" : "Ask the Admin"}</Button>}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {unknown.length > 0 && (
        <Panel title={`Unknown numbers (${unknown.length})`} description="They punch on the office machine and are in no list, so their days count for nobody." className="[&_h3]:text-base">
          <ul className="flex flex-wrap gap-2">
            {unknown.map((u) => (
              <li key={u.number} className="flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm">
                <Fingerprint className="h-4 w-4 text-orange-600" aria-hidden /> <strong className="tabular-nums">{u.number}</strong>
                <span className="text-xs text-muted-foreground">{u.punches} {u.punches === 1 ? "punch" : "punches"}, last {format(new Date(u.last_at), "dd MMM, h:mm a")}</span>
              </li>
            ))}
          </ul>
          {mayFix && <Button className="mt-3" variant="outline" onClick={onMachine}>Match employees</Button>}
        </Panel>
      )}
      {settle && <SettleDays who={settle.p} name={settle.p.name} from={settle.from} to={settle.to} onClose={() => setSettle(null)} />}
      {fix && <CorrectionDialog name={fix.name} who={fix} day={fix.day.day} now={fix.day} onDone={() => setFix(null)} />}
    </div>
  );
}
