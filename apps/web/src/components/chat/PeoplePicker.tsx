import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { chatKeys, fetchChatPeople, type ChatPerson } from "@/api/chat";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ROLES, roleLabel } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { ChatAvatar, ClientTag, whoIs } from "./parts";

export const peopleQuery = {
  queryKey: chatKeys.people,
  queryFn: fetchChatPeople,
  staleTime: 5 * 60_000,
};

const holds = (p: ChatPerson, role: string) => p.role === role || !!p.extra_roles?.includes(role);
export const matchesPerson = (p: ChatPerson, q: string) => {
  const text =
    `${p.name} ${whoIs(p)} ${(p.extra_roles ?? []).map(roleLabel).join(" ")}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((w) => text.includes(w));
};

/** The clients in the list are those this person looks after, or every one for an Admin. */
const CLIENTS = { value: "CLIENT", label: "Clients" };

/**
 * People by name and role: the staff, and the clients this person looks after. With `picked` it ticks many, and a chosen role can be ticked whole;
 * without it, a tap picks the one person.
 */
export function PeoplePicker({
  picked,
  onChange,
  onPick,
  exclude,
  clientsOnly,
  busy,
}: {
  picked?: ReadonlySet<number>;
  onChange?: (ids: Set<number>) => void;
  onPick?: (p: ChatPerson) => void;
  exclude?: ReadonlySet<number>;
  /** For someone who does not run the group: they add their own clients to it, and no staff. */
  clientsOnly?: boolean;
  busy?: boolean;
}) {
  const { data, isPending, error, refetch } = useQuery(peopleQuery);
  const [q, setQ] = useState("");
  const [role, setRole] = useState<string | null>(null);
  const all = useMemo(
    () => (data ?? []).filter((p) => !exclude?.has(p.id) && (!clientsOnly || p.role === "CLIENT")),
    [data, exclude, clientsOnly],
  );
  const roles = [CLIENTS, ...ROLES].filter((r) => all.some((p) => holds(p, r.value)));
  const clients = picked ? all.filter((p) => p.role === "CLIENT" && picked.has(p.id)) : [];
  const shown = all.filter(
    (p) => (!role || holds(p, role)) && (!q.trim() || matchesPerson(p, q.trim())),
  );

  if (isPending) return <LoadingState bare label="Loading people…" />;
  if (error) return <ErrorState bare error={error} onRetry={() => refetch()} />;

  const toggle = (id: number) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    onChange?.(next);
  };
  const allTicked = !!picked && shown.length > 0 && shown.every((p) => picked.has(p.id));
  const tickShown = () => {
    const next = new Set(picked);
    for (const p of shown)
      if (allTicked) next.delete(p.id);
      else next.add(p.id);
    onChange?.(next);
  };

  return (
    <div className="grid gap-2">
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search by name"
          aria-label="Search people by name"
          className="pl-9"
        />
      </div>
      <div
        hidden={roles.length < 2}
        className="flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:thin] [&[hidden]]:hidden"
        role="group"
        aria-label="Show one role"
      >
        {[{ value: null, label: "Everyone" }, ...roles].map((r) => (
          <button
            key={r.value ?? "all"}
            type="button"
            aria-pressed={role === r.value}
            onClick={() => setRole(r.value)}
            className={cn(
              "min-h-8 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors",
              role === r.value
                ? "border-primary bg-primary text-primary-foreground"
                : "bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            {r.label}
          </button>
        ))}
      </div>
      {picked && (
        <div className="flex min-h-8 items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground" role="status">
            {picked.size} picked
          </span>
          {(role || q.trim()) && shown.length > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={tickShown}>
              {allTicked ? "Untick" : "Tick"} all {shown.length}
              {role && !q.trim() ? ` · ${roles.find((r) => r.value === role)?.label ?? ""}` : ""}
            </Button>
          )}
        </div>
      )}
      {clients.length > 0 && (
        <p role="status" className="rounded-lg bg-warning/15 px-3 py-2 text-xs font-medium">
          {clients.map((p) => p.name).join(", ")} will read everything written in this group from
          then on, and see who is in it.
        </p>
      )}
      <ul className="max-h-[40dvh] overflow-y-auto overscroll-contain rounded-xl border">
        {shown.map((p) => {
          const text = (
            <>
              <ChatAvatar id={p.id} name={p.name} photo={p.photo_url} className="h-9 w-9" />
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate text-sm font-medium">{p.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {[whoIs(p), ...(p.extra_roles ?? []).map(roleLabel)].join(", ")}
                </span>
              </span>
              {p.role === "CLIENT" && <ClientTag />}
            </>
          );
          const row = "flex w-full cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/60";
          return (
            <li key={p.id} className="border-b last:border-b-0">
              {picked ? (
                <label className={row}>
                  {text}
                  <Checkbox
                    checked={picked.has(p.id)}
                    onCheckedChange={() => toggle(p.id)}
                    aria-label={p.name}
                    className="h-5 w-5"
                  />
                </label>
              ) : (
                <button type="button" className={row} disabled={busy} onClick={() => onPick?.(p)}>
                  {text}
                </button>
              )}
            </li>
          );
        })}
        {!shown.length && (
          <li className="px-3 py-6 text-center text-sm text-muted-foreground">Nobody matches.</li>
        )}
      </ul>
    </div>
  );
}

/** Roles whose people join by themselves, those hired later too. */
export function AutoRoles({
  value,
  onChange,
  disabled,
}: {
  value: string[];
  onChange: (roles: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="grid gap-1.5">
      <legend className="mb-1 text-sm font-medium">Roles that join by themselves</legend>
      <p className="text-xs text-muted-foreground">
        Everyone with a chosen role is in the group, and so is anyone who gets that role later.
      </p>
      <div className="flex flex-wrap gap-1.5">
        {ROLES.map((r) => {
          const on = value.includes(r.value);
          return (
            <button
              key={r.value}
              type="button"
              aria-pressed={on}
              onClick={() =>
                onChange(on ? value.filter((x) => x !== r.value) : [...value, r.value])
              }
              className={cn(
                "min-h-8 rounded-full border px-3 text-xs font-medium transition-colors disabled:opacity-60",
                on
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              {r.label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
