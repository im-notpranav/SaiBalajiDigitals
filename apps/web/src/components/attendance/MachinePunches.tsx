import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Fingerprint } from "lucide-react";
import { toast } from "sonner";
import { todayIST } from "@/api/allocation";
import { fetchMachineDay, fetchMachineSetup, saveMachine, type MachineDay, type MachineSetup } from "@/api/attendance";
import { ViewTabs } from "@/components/common/ViewTabs";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import type { UserRole } from "@sb-oms/shared-types";
import { dayName, hours } from "./Attendance";
import { DayPicker } from "./DayPicker";
import { MachineMonth } from "./MachineMonth";
import { MachinePeople } from "./MachinePeople";
import { clock } from "./Report";

/** A machine asks the server for news all day long, so ten quiet minutes mean it is cut off. */
const QUIET_MS = 10 * 60_000;
const CLOCK_OFF_MIN = 10;
const NOBODY = "0";

/**
 * Punches from the BioMax machines in the offices (owner, 2026-12-31): the first and the last of
 * each person's day. Cost Control and the Admin also say here whose number is whose.
 */
export function MachinePunches() {
  const role = useAuth().user?.role;
  const canSetUp = role === "ADMIN" || role === "COST_CONTROL_MANAGER";
  const [view, setView] = useState<"day" | "month" | "setup">("day");
  return (
    <>
      <ViewTabs
        label="Machine punches"
        className="mb-4"
        views={[{ key: "day", label: "Day" }, { key: "month", label: "Month" }, ...(canSetUp ? [{ key: "setup" as const, label: "Match employees" }] : [])]}
        value={view}
        onChange={setView}
      />
      {view === "setup" ? <Setup /> : view === "month" ? <MachineMonth /> : <Day onMatch={canSetUp ? () => setView("setup") : undefined} />}
    </>
  );
}

function Day({ onMatch }: { onMatch?: () => void }) {
  const [day, setDay] = useState(todayIST);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["attendance", "machine", day],
    queryFn: () => fetchMachineDay(day),
    placeholderData: keepPreviousData,
    refetchInterval: day === todayIST() ? 30_000 : false,
  });
  if (isLoading) return <LoadingState label="Loading the punches…" />;
  if (!data) return <ErrorState error={error} onRetry={() => refetch()} />;
  const unknown = data.rows.filter((r) => !r.user && !r.listed).length;
  const nameOf = (id: number) => data.machines.find((m) => m.id === id)?.name ?? "";

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <DayPicker day={day} onChange={setDay} />
        <Machines machines={data.machines} />
      </div>
      {unknown > 0 && (
        <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-brand-orange">
          {unknown === 1 ? "1 number has no employee yet." : `${unknown} numbers have no employee yet.`}
          {onMatch && <Button size="sm" variant="outline" onClick={onMatch}>Match employees</Button>}
        </p>
      )}
      {!data.rows.length ? (
        <EmptyState icon={Fingerprint} title={data.machines.length ? "Nobody punched on this day" : "No machine is connected yet"} />
      ) : (
        <section aria-labelledby="machine-day">
          <h2 id="machine-day" className="mb-2 font-semibold">{dayName(data.day)}</h2>
          <div className="surface-panel overflow-x-auto p-0">
            <Table>
              <TableHeader>
                <TableRow className="[&>th]:whitespace-nowrap">
                  <TableHead className="w-16">S.No</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Code</TableHead>
                  <TableHead>First punch</TableHead>
                  <TableHead>Last punch</TableHead>
                  <TableHead className="text-right">Hours</TableHead>
                  <TableHead>All punches</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((r, i) => (
                  <TableRow key={r.user ? `u${r.user.id}` : r.number} className="[&>td]:whitespace-nowrap">
                    <TableCell className="tabular-nums text-muted-foreground">{i + 1}</TableCell>
                    <TableCell>
                      {r.user ? (
                        <>
                          <span className="font-medium">{r.user.name}</span>
                          <div className="text-xs text-muted-foreground">{roleLabel(r.user.role as UserRole)}</div>
                        </>
                      ) : r.listed ? (
                        <>
                          <span className="font-medium">{r.listed.name}</span>
                          <div className="text-xs text-muted-foreground">{[r.listed.designation, "Not linked to a CRM login"].filter(Boolean).join(" · ")}</div>
                        </>
                      ) : (
                        <>
                          <span className="font-medium text-brand-orange">Unknown number {r.number}</span>
                          <div className="text-xs text-muted-foreground">Not in the employee list</div>
                        </>
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums">{r.user?.emp_code ?? r.number}</TableCell>
                    <TableCell className="tabular-nums">{clock(r.first_at, data.day)}</TableCell>
                    <TableCell className="tabular-nums">{r.last_at ? clock(r.last_at, data.day) : <span className="text-muted-foreground">Only one punch</span>}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.minutes === null ? "—" : hours(r.minutes)}</TableCell>
                    <TableCell className="text-xs tabular-nums text-muted-foreground">
                      {r.punches.map((p) => (
                        <div key={`${p.machine_id}-${p.at}`}>{clock(p.at, data.day)}{data.machines.length > 1 && ` · ${nameOf(p.machine_id)}`}</div>
                      ))}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}
    </>
  );
}

/** Each machine, and whether it still reaches the server. */
function Machines({ machines }: { machines: MachineDay["machines"] }) {
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Machines">
      {machines.map((m) => {
        const up = !!m.last_seen && Date.now() - Date.parse(m.last_seen) < QUIET_MS;
        return (
          <li key={m.id} className="rounded-lg border px-3 py-1.5 text-sm">
            <span className="font-medium">{m.name}</span>
            {m.branch && <span className="text-muted-foreground"> · {m.branch}</span>}
            <span className={up ? "ml-2 text-success" : "ml-2 text-destructive"}>
              {up ? "Connected" : m.last_seen ? `Not heard from since ${format(new Date(m.last_seen), "dd MMM, h:mm a")}` : "Not connected"}
            </span>
            {Math.abs(m.clock_off) > CLOCK_OFF_MIN && <div className="text-xs text-brand-orange">Its last punch arrived {hours(Math.abs(m.clock_off))} {m.clock_off > 0 ? "after" : "before"} the time on it. If the machine was not offline then, its clock is wrong.</div>}
          </li>
        );
      })}
    </ul>
  );
}

function Setup() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "machine", "setup"], queryFn: fetchMachineSetup });
  if (isLoading) return <LoadingState label="Loading the machines…" />;
  if (!data) return <ErrorState error={error} onRetry={() => refetch()} />;

  return (
    <div className="space-y-6">
      <section aria-labelledby="machine-list" className="space-y-3">
        <h2 id="machine-list" className="font-semibold">Machines</h2>
        {!data.machines.length && <EmptyState icon={Fingerprint} title="No machine is connected yet" />}
        {data.machines.map((m) => <MachineForm key={m.id} machine={m} branches={data.branches} />)}
      </section>
      <MachinePeople setup={data} />
    </div>
  );
}

function MachineForm({ machine, branches }: { machine: MachineSetup["machines"][number]; branches: MachineSetup["branches"] }) {
  const qc = useQueryClient();
  const [name, setName] = useState(machine.name);
  const [branch, setBranch] = useState(String(machine.branch_id ?? NOBODY));
  const branch_id = Number(branch) || null;
  const save = useMutation({
    mutationFn: () => saveMachine(machine.id, { name: name.trim(), branch_id }),
    onSuccess: () => {
      toast.success("Machine saved");
      return qc.invalidateQueries({ queryKey: ["attendance", "machine"] });
    },
    onError: (err) => toast.error(friendlyError(err, "Could not save the machine")),
  });
  const id = `machine-${machine.id}`;
  return (
    <form
      className="surface-panel flex flex-wrap items-end gap-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor={id}>Name</Label>
        <Input id={id} className="h-10 w-56" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-branch`}>Branch</Label>
        {/* In a form the Select adds a hidden field of its own, which the spacing above must not count. */}
        <div>
          <Select value={branch} onValueChange={setBranch}>
            <SelectTrigger id={`${id}-branch`} className="h-10 w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NOBODY}>Not set</SelectItem>
              {branches.map((b) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      <Button type="submit" disabled={!name.trim() || save.isPending || (name.trim() === machine.name && branch_id === machine.branch_id)}>Save</Button>
      <p className="pb-2.5 text-xs text-muted-foreground">Cloud ID {machine.cloud_id}</p>
    </form>
  );
}
