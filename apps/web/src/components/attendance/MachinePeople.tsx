import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import { linkMachineNumbers, type MachinePerson, type MachineSetup } from "@/api/attendance";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { friendlyError } from "@/lib/friendly-error";
import { MachineListUpload } from "./MachineListUpload";

const NOBODY = "0";

/**
 * Whose number is whose (owner, 2026-12-31). The office's list gives every number a name. Where the
 * person also has a CRM account the two are linked here, so nobody's code has to change.
 */
export function MachinePeople({ setup }: { setup: MachineSetup }) {
  const qc = useQueryClient();
  const link = useMutation({
    mutationFn: linkMachineNumbers,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["attendance", "machine"] }),
    onError: (err) => toast.error(friendlyError(err, "Could not save the link")),
  });
  const staff = new Map(setup.staff.map((s) => [String(s.id), `${s.name} (${s.emp_code})`]));
  const linked = setup.people.filter((p) => p.user);
  const open = setup.people.filter((p) => !p.user);
  const ready = open.filter((p) => p.hint?.kind === "same");
  const check = open.filter((p) => !p.name || p.hint?.kind === "name");
  const none = open.filter((p) => p.name && (!p.hint || p.hint.kind === "clash"));
  const table = (people: MachinePerson[]) => <People people={people} setup={setup} staff={staff} busy={link.isPending} onLink={(number, user_id) => link.mutate([{ number, user_id }])} />;

  return (
    <section aria-labelledby="number-list" className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="number-list" className="font-semibold">Employees</h2>
          <p className="text-sm text-muted-foreground">Upload the list of machine codes and names. A code means the same person on every machine.</p>
        </div>
        <MachineListUpload />
      </div>
      {check.length > 0 && (
        <Group id="people-check" title={`Check these (${check.length})`} note="The code or the name does not agree with the CRM. Pick the right employee.">
          {table(check)}
        </Group>
      )}
      {ready.length > 0 && (
        <Group
          id="people-ready"
          title={`Ready to link (${ready.length})`}
          note="Code and name agree with the CRM. Look them over, then link them together."
          action={<Button disabled={link.isPending} onClick={() => link.mutate(ready.map((p) => ({ number: p.number, user_id: p.hint!.user_id })), { onSuccess: () => toast.success(`${ready.length} employees linked`) })}>Link all {ready.length}</Button>}
        >
          {table(ready)}
        </Group>
      )}
      {none.length > 0 && (
        <Group id="people-none" title={`No CRM login (${none.length})`} note="Their punches show under the name in the list. Nothing more is needed.">
          {table(none)}
        </Group>
      )}
      {linked.length > 0 && <Group id="people-linked" title={`Linked (${linked.length})`}>{table(linked)}</Group>}
    </section>
  );
}

function Group({ id, title, note, action, children }: { id: string; title: string; note?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 id={id} className="text-sm font-semibold">{title}</h3>
          {note && <p className="text-sm text-muted-foreground">{note}</p>}
        </div>
        {action}
      </div>
      <div className="surface-panel max-h-[60dvh] overflow-auto p-0">{children}</div>
    </section>
  );
}

function People({ people, setup, staff, busy, onLink }: { people: MachinePerson[]; setup: MachineSetup; staff: Map<string, string>; busy: boolean; onLink: (number: string, user_id: number | null) => void }) {
  return (
    <Table>
      <TableHeader>
        <TableRow className="[&>th]:whitespace-nowrap">
          <TableHead className="w-20">Code</TableHead>
          <TableHead>Name in the list</TableHead>
          <TableHead>Last punch</TableHead>
          <TableHead>CRM employee</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {people.map((p) => {
          const who = p.hint && staff.get(String(p.hint.user_id));
          return (
            <TableRow key={p.number} className="[&>td]:whitespace-nowrap">
              <TableCell className="font-medium tabular-nums">{p.number}</TableCell>
              <TableCell>
                {p.name ? <span className="font-medium">{p.name}</span> : <span className="text-brand-orange">Not in the list</span>}
                {p.designation && <div className="text-xs text-muted-foreground">{p.designation}</div>}
              </TableCell>
              <TableCell className="tabular-nums">
                {p.last_at ? format(new Date(p.last_at), "dd MMM yyyy, h:mm a") : "—"}
                {p.last_at && <div className="text-xs text-muted-foreground">{setup.machines.find((m) => m.id === p.last_machine_id)?.name}</div>}
              </TableCell>
              <TableCell>
                <div className="flex flex-col items-start gap-1.5">
                  <Combobox
                    listOnly
                    value={p.user ? String(p.user.id) : ""}
                    onChange={(v) => onLink(p.number, v === NOBODY ? null : Number(v))}
                    options={[...(p.user ? [NOBODY] : []), ...staff.keys()]}
                    labelOf={(v) => (v === NOBODY ? "Nobody" : (staff.get(v) ?? `${p.user?.name} (left)`))}
                    placeholder="Pick the employee"
                    emptyText="No one by that name"
                    className="h-10 w-72"
                  />
                  {who && p.hint!.kind === "clash" && <span className="text-xs text-brand-orange">Code {p.number} is {who} in the CRM: another person.</span>}
                  {who && p.hint!.kind !== "clash" && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => onLink(p.number, p.hint!.user_id)}>
                      {p.hint!.kind === "name" ? "Same name" : p.hint!.kind === "code" ? "Same code" : "Same code and name"}: {who}
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
