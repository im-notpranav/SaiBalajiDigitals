import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { approvalKeys, fetchPermissions, savePermission, type PermissionKind, type PermissionPerson } from "@/api/approvals";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { SearchBox } from "./shared";

const rolesText = (p: PermissionPerson) => p.roles.map((r) => roleLabel(r)).join(", ");
const heldBy = (p: PermissionPerson) => Object.values(p.kinds).filter((k) => k.allowed).length;

/**
 * Who may approve what (owner, 2026-12-27). Pick a person, then switch each approval on or off.
 * The Operations Head has the main ones without being given them. Admins are not listed: they can
 * always decide. Only the super admin changes it.
 */
export function PermissionTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const { data, isPending, error, refetch } = useQuery({ queryKey: approvalKeys.permissions, queryFn: fetchPermissions });
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<number | null>(null);

  // People who hold something first, so the current approvers are in sight at once.
  const people = useMemo(
    () => [...(data?.people ?? [])].sort((a, b) => Number(heldBy(b) > 0) - Number(heldBy(a) > 0) || a.name.localeCompare(b.name)),
    [data],
  );
  const words = query.trim().toLowerCase();
  const shown = words ? people.filter((p) => `${p.name} ${rolesText(p)}`.toLowerCase().includes(words)) : people;
  const person = people.find((p) => p.id === picked) ?? shown[0] ?? null;

  const save = useMutation({
    mutationFn: (v: { person: PermissionPerson; kinds: PermissionKind[]; on: boolean }) => savePermission(v.person.id, v.kinds.map((k) => k.key), v.on),
    onSuccess: (r, v) => {
      qc.setQueryData<{ kinds: PermissionKind[]; people: PermissionPerson[] }>(approvalKeys.permissions, (old) =>
        old ? { ...old, people: old.people.map((p) => (p.id === r.user_id ? { ...p, kinds: r.kinds } : p)) } : old,
      );
      const what = v.kinds.length === 1 ? v.kinds[0]!.label : `${v.kinds.length} approvals`;
      toast.success(v.on ? `${v.person.name} can now approve ${what}` : `${v.person.name} can no longer approve ${what}`);
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });

  if (isPending) return <LoadingState label="Loading permissions…" />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;

  const groups = [
    { title: "Main approvals", note: "The Operations Head has these unless you turn one off.", kinds: data.kinds.filter((k) => k.head) },
    { title: "Other approvals", note: "Decided by the Admin unless you give one to someone.", kinds: data.kinds.filter((k) => !k.head) },
  ];

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Choose who may approve each kind of request. They get the alert and a My Approvals page. Admins can always decide.
        {!canEdit && " Only the super admin can change this."}
      </p>
      <div className="grid items-start gap-4 md:grid-cols-[17rem_minmax(0,1fr)]">
        <div className="surface-panel overflow-hidden p-0">
          <div className="border-b p-3"><SearchBox value={query} onChange={setQuery} placeholder="Search name or role" /></div>
          <ul className="max-h-56 divide-y overflow-y-auto md:max-h-[65vh]" aria-label="People">
            {shown.length === 0 && <li className="p-3 text-sm text-muted-foreground">Nobody matches.</li>}
            {shown.map((p) => {
              const n = heldBy(p);
              const on = p.id === person?.id;
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => setPicked(p.id)}
                    aria-current={on}
                    className={cn("flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted/60", on && "bg-primary/10")}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{p.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{rolesText(p)}</span>
                    </span>
                    {n > 0 && <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary" title={`${n} approvals`}>{n}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        {person && (
          <section className="surface-panel p-0" aria-label={`What ${person.name} may approve`}>
            <header className="border-b px-4 py-3">
              <p className="text-base font-semibold">{person.name}</p>
              <p className="text-xs text-muted-foreground">{rolesText(person)}</p>
            </header>
            {groups.map((g) => {
              const open = g.kinds.filter((k) => !person.kinds[k.key]!.blocked);
              const allOn = open.length > 0 && open.every((k) => person.kinds[k.key]!.allowed);
              return (
                <div key={g.title} className="border-b last:border-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/40 px-4 py-2">
                    <div>
                      <h3 className="text-sm font-semibold">{g.title}</h3>
                      <p className="text-xs text-muted-foreground">{g.note}</p>
                    </div>
                    {canEdit && open.length > 0 && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={save.isPending}
                        onClick={() => save.mutate({ person, kinds: open.filter((k) => person.kinds[k.key]!.allowed === allOn), on: !allOn })}
                      >
                        {save.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                        {allOn ? "Turn all off" : "Turn all on"}
                      </Button>
                    )}
                  </div>
                  <ul className="divide-y">
                    {g.kinds.map((k) => {
                      const s = person.kinds[k.key]!;
                      const others = people.filter((p) => p.id !== person.id && p.kinds[k.key]!.allowed).map((p) => p.name);
                      return (
                        <li key={k.key} className="flex items-center justify-between gap-4 px-4 py-2.5">
                          <div className={cn("min-w-0", s.blocked && "opacity-60")}>
                            <p className="text-sm font-medium">{k.label}</p>
                            <p className="text-xs text-muted-foreground">{s.blocked ?? k.hint}</p>
                            {others.length > 0 && <p className="text-xs text-muted-foreground">Also: {others.join(", ")}</p>}
                          </div>
                          <Switch
                            checked={s.allowed}
                            disabled={!canEdit || !!s.blocked || save.isPending}
                            onCheckedChange={(on) => save.mutate({ person, kinds: [k], on })}
                            aria-label={`${person.name} may approve ${k.label}`}
                          />
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </section>
        )}
      </div>
    </div>
  );
}
