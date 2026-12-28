import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatDistance } from "date-fns";
import {
  ArrowLeft,
  BatteryCharging,
  BatteryLow,
  BatteryMedium,
  MapPin,
  Navigation,
  Phone,
  Search,
} from "lucide-react";
import {
  fetchDayRoute,
  fetchLiveTeam,
  fetchTrackPeople,
  type LivePerson,
  type TrackStatus,
} from "@/api/tracking";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { PIN, placeOf, TeamMap } from "@/components/tracking/TeamMap";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { roleLabel } from "@/lib/constants";
import { cn } from "@/lib/utils";
import type { UserRole } from "@sb-oms/shared-types";

const EVERY = 60_000;
const STATUS: Record<TrackStatus, string> = {
  MOVING: "Moving",
  STILL: "Stopped",
  LOCATION_OFF: "Location is off",
  NO_SIGNAL: "Signal lost",
  NOT_STARTED: "Not sending",
  ENDED: "Ended for the day",
};

function Battery({ track }: { track: NonNullable<LivePerson["track"]> }) {
  if (track.battery_pct == null) return null;
  const low = track.battery_pct <= 20 && !track.charging;
  const Icon = track.charging ? BatteryCharging : low ? BatteryLow : BatteryMedium;
  return (
    <span
      className={cn("flex items-center gap-1 tabular-nums", low && "font-medium text-destructive")}
      title={track.power_saver ? "Battery saver is on" : undefined}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden /> {track.battery_pct}%
    </span>
  );
}

function Status({ status }: { status: TrackStatus }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <span className="h-2.5 w-2.5 rounded-full" style={{ background: PIN[status] }} aria-hidden />{" "}
      {STATUS[status]}
    </span>
  );
}

/**
 * Where the field team is now, and one person's route for a day. Admin, Operations Head, Cost
 * Control and Production Manager see everyone; a CSM the people on their own jobs (`ownJobs`).
 */
export function LiveMap({ ownJobs }: { ownJobs?: boolean }) {
  const [find, setFind] = useState("");
  const [who, setWho] = useState<{ id: number; name: string; day: string } | null>(null);
  const live = useQuery({
    queryKey: ["tracking", "live"],
    queryFn: fetchLiveTeam,
    refetchInterval: EVERY,
  });
  const today = live.data?.today ?? "";
  const route = useQuery({
    queryKey: ["tracking", "route", who?.id, who?.day],
    queryFn: () => fetchDayRoute(who!.id, who!.day),
    enabled: !!who,
    refetchInterval: who && who.day >= today ? EVERY : false,
  });
  // Everyone in the field, to look up the day of someone who is not logged in now.
  const staff = useQuery({
    queryKey: ["tracking", "people"],
    queryFn: fetchTrackPeople,
    staleTime: 10 * 60_000,
  });
  const names = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of staff.data?.people ?? [])
      m.set(m.has(p.name) ? `${p.name} (${p.id})` : p.name, p.id);
    return m;
  }, [staff.data]);

  const people = live.data?.people ?? [];
  const now = live.data ? new Date(live.data.now) : new Date();
  const person = who && people.find((p) => p.user.id === who.id);
  const onDay = person && person.day === who.day ? person : null;
  const listed = people.filter((p) =>
    p.user.name.toLowerCase().includes(find.trim().toLowerCase()),
  );
  const shifts = who ? (route.data?.shifts ?? null) : null;
  const points = shifts?.reduce((n, s) => n + s.points.length, 0) ?? 0;
  const open = (id: number) => {
    const p = people.find((x) => x.user.id === id);
    if (p) setWho({ id, name: p.user.name, day: p.day });
  };
  // Kept the same between refreshes when nothing changed, so the map is not redrawn for nothing.
  const pins = useMemo(() => (who ? (onDay ? [onDay] : []) : people), [who, onDay, people]);

  if (live.isLoading) return <LoadingState label="Loading the map…" />;
  if (!live.data) return <ErrorState error={live.error} onRetry={() => live.refetch()} />;

  const [lat, lng] = onDay ? placeOf(onDay) : [0, 0];
  return (
    <div className="grid gap-4 xl:grid-cols-[21rem_minmax(0,1fr)]">
      <div className="order-2 min-w-0 xl:order-1">
        {who ? (
          <section className="surface-panel grid gap-4 p-4" aria-label={`Day of ${who.name}`}>
            <div className="flex items-center gap-2">
              <Button
                size="icon"
                variant="outline"
                className="h-10 w-10 shrink-0"
                onClick={() => setWho(null)}
                aria-label="Back to everyone"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden />
              </Button>
              <h2 className="min-w-0 truncate text-lg font-semibold">{who.name}</h2>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="route-day">Day</Label>
              <Input
                id="route-day"
                type="date"
                value={who.day}
                max={today}
                onChange={(e) => e.target.value && setWho({ ...who, day: e.target.value })}
              />
            </div>
            {onDay && (
              <div className="grid gap-2 rounded-xl border border-info/30 bg-info/5 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
                  <Status status={onDay.status} />
                  {onDay.track && <Battery track={onDay.track} />}
                </div>
                <div className="text-muted-foreground">
                  {onDay.track?.last_at
                    ? `Last place ${formatDistance(new Date(onDay.track.last_at), now, { addSuffix: true })}${onDay.track.last_accuracy_m != null ? `, within ${Math.round(onDay.track.last_accuracy_m)} m` : ""}`
                    : "The phone has sent no place yet. The map shows the login place."}
                </div>
                {onDay.track?.device && (
                  <div className="text-xs text-muted-foreground">{onDay.track.device}</div>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button asChild size="sm" variant="outline">
                    <a
                      href={`https://www.google.com/maps?q=${lat},${lng}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Navigation className="mr-1.5 h-4 w-4" aria-hidden /> Google Maps
                    </a>
                  </Button>
                  {onDay.user.phone && (
                    <Button asChild size="sm" variant="outline">
                      <a href={`tel:${onDay.user.phone}`}>
                        <Phone className="mr-1.5 h-4 w-4" aria-hidden /> Call
                      </a>
                    </Button>
                  )}
                </div>
              </div>
            )}
            {route.isLoading ? (
              <LoadingState bare label="Loading the route…" />
            ) : !route.data ? (
              <ErrorState bare error={route.error} onRetry={() => route.refetch()} />
            ) : !route.data.shifts.length ? (
              <p className="text-sm text-muted-foreground">No login on this day.</p>
            ) : (
              <ol className="grid gap-2 text-sm">
                {route.data.shifts.map((s) => (
                  <li key={s.id} className="rounded-xl border p-3">
                    <Place label="Login" at={s.in_at} address={s.in_address} />
                    {s.out_at && <Place label="Logout" at={s.out_at} address={s.out_address} />}
                    {s.points.some((p) => p.mocked) && (
                      <p className="mt-1 font-medium text-destructive">A fake GPS app was used.</p>
                    )}
                  </li>
                ))}
                {!points && (
                  <li className="text-muted-foreground">The phone sent no route on this day.</li>
                )}
              </ol>
            )}
          </section>
        ) : (
          <section className="surface-panel p-3" aria-label="Logged in now">
            <Combobox
              value=""
              onChange={(name) =>
                names.has(name) && setWho({ id: names.get(name)!, name, day: today })
              }
              options={[...names.keys()].sort()}
              placeholder="See anyone's day"
              emptyText="No one by that name"
              isLoading={staff.isLoading}
              className="mb-3 h-10 w-full"
            />
            <h2 className="mb-2 px-1 text-sm font-semibold">{people.length} logged in now</h2>
            {people.length > 6 && (
              <div className="relative mb-2">
                <Search
                  className="absolute left-3 top-3 h-4 w-4 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  value={find}
                  onChange={(e) => setFind(e.target.value)}
                  placeholder="Search"
                  aria-label="Search the people logged in"
                  className="h-10 pl-9"
                />
              </div>
            )}
            {!people.length ? (
              <EmptyState
                icon={MapPin}
                title={ownJobs ? "No one on your jobs is logged in" : "No one is logged in"}
              />
            ) : (
              <ul className="grid gap-1 xl:max-h-[calc(100dvh-22rem)] xl:overflow-y-auto">
                {listed.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => open(p.user.id)}
                      className="w-full rounded-lg px-3 py-2 text-left hover:bg-info/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate font-medium">{p.user.name}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {roleLabel(p.user.role as UserRole)}
                        </span>
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                        <Status status={p.status} />
                        {p.track?.last_seen_at && (
                          <span>
                            {formatDistance(new Date(p.track.last_seen_at), now, {
                              addSuffix: true,
                            })}
                          </span>
                        )}
                        {p.track && <Battery track={p.track} />}
                      </span>
                    </button>
                  </li>
                ))}
                {!listed.length && (
                  <li className="p-3 text-sm text-muted-foreground">
                    No one by that name is logged in.
                  </li>
                )}
              </ul>
            )}
          </section>
        )}
      </div>
      <div className="order-1 min-w-0 xl:order-2">
        <TeamMap
          people={pins}
          picked={who?.id ?? null}
          shifts={shifts}
          viewKey={!who ? "team" : shifts ? `${who.id} ${who.day}` : ""}
          onPick={open}
        />
      </div>
    </div>
  );
}

function Place({ label, at, address }: { label: string; at: string; address: string | null }) {
  return (
    <p className="py-0.5">
      <span className="font-medium">
        {label} {new Date(at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}
      </span>
      {address && <span className="block text-xs text-muted-foreground">{address}</span>}
    </p>
  );
}
