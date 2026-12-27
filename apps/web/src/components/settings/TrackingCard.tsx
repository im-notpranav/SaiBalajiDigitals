import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { friendlyError } from "@/lib/friendly-error";

const KEY = ["tracking-setting"] as const;
type Setting = { track_minutes: number };

/** Settings: how often a phone on duty or overtime notes where it is (owner, 2026-12-27). */
export function TrackingCard() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: KEY, queryFn: () => apiFetch<Setting>("/admin/tracking") });
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (data ? String(data.track_minutes) : "");
  const minutes = Number(shown);
  const valid = /^\d+$/.test(shown) && minutes >= 1 && minutes <= 60;
  const save = useMutation({
    mutationFn: () => apiFetch<Setting>("/admin/tracking", { method: "PUT", data: { track_minutes: minutes } }),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r);
      setDraft(null);
      toast.success("Tracking time saved");
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  return (
    <div className="surface-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">Live location</h3>
      <p className="mb-4 text-xs text-muted-foreground">How often a field phone notes where it is, on duty and on overtime. Fewer minutes give a finer route and use more battery.</p>
      {error && <p className="mb-3 text-xs text-destructive">{friendlyError(error)}</p>}
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && minutes !== data?.track_minutes) save.mutate();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="track-minutes">Every (minutes, 1 to 60)</Label>
          <Input id="track-minutes" inputMode="numeric" className="w-28 font-mono" value={shown} disabled={!data} onChange={(e) => setDraft(e.target.value.trim())} />
        </div>
        <Button type="submit" className="rounded-xl" disabled={!valid || minutes === data?.track_minutes || save.isPending}>Save</Button>
      </form>
      {data && !valid && <p className="mt-2 text-xs text-destructive">Use a whole number from 1 to 60.</p>}
      {valid && minutes > 10 && <p className="mt-2 text-xs text-muted-foreground">Above 10 minutes needs SBD FieldForce 1.1.0 on the phone. An older copy keeps to 10.</p>}
    </div>
  );
}
