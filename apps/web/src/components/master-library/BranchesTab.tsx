import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, LocateFixed } from "lucide-react";
import { toast } from "sonner";
import { branchesQuery, saveBranch, setBranchOpen, type Branch } from "@/api/branches";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { friendlyError } from "@/lib/friendly-error";
import { takeLocation } from "@/lib/recce-photo";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";

const TH = "px-4 py-2.5 text-left font-medium text-muted-foreground";
const TD = "px-4 py-2.5";

/** The company's branches (owner, 2026-12-29). The super admin corrects their details, and opens or closes one. */
export function BranchesTab({ canEdit }: { canEdit: boolean }) {
  const { data, isLoading, error, refetch } = useQuery(branchesQuery);
  const [open, setOpen] = useState<Branch | null>(null);
  if (isLoading) return <LoadingState label="Loading branches…" />;
  if (!data) return <ErrorState title="Couldn't load branches" error={error} onRetry={() => refetch()} />;

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Staff of a branch see only its own work; head office sees every branch. Open a branch first, then add its people, machines and areas.
      </p>
      <div className="overflow-hidden rounded-xl border bg-card">
        <ScrollTable label="Branches">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-blue-500/5">
                <th scope="col" className={TH}>Branch</th>
                <th scope="col" className={TH}>Address</th>
                <th scope="col" className={TH}>Phone</th>
                <th scope="col" className={cn(TH, "text-right")}>Staff</th>
                <th scope="col" className={cn(TH, "text-right")}>Machines</th>
                <th scope="col" className={cn(TH, "text-right")}>Vehicles</th>
                <th scope="col" className={TH}>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.branches.map((b) => (
                <tr key={b.id} {...rowOpen(canEdit && (() => setOpen(b)))} className={cn("border-b last:border-0", canEdit && ["hover:bg-blue-500/5", ROW_CLASS])}>
                  <td className={cn(TD, "whitespace-nowrap font-medium")}>
                    {b.name} <span className="ml-1 font-mono text-xs text-muted-foreground">{b.code}</span>
                  </td>
                  <td className={TD}><div className="min-w-72">{b.address ?? "—"}</div>
                    {!!b.needs?.length && <p className="mt-1 text-xs text-orange-700 dark:text-orange-400">Still needs: {b.needs.join(", ")}</p>}
                  </td>
                  <td className={cn(TD, "whitespace-nowrap")}>{b.phone ?? "—"}</td>
                  <td className={cn(TD, "text-right tabular-nums")}>{b.staff}</td>
                  <td className={cn(TD, "text-right tabular-nums")}>{b.machines}</td>
                  <td className={cn(TD, "text-right tabular-nums")}>{b.vehicles}</td>
                  <td className={cn(TD, "whitespace-nowrap")}>
                    <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", b.is_active ? "border-success/30 bg-success/10 text-success" : "border-muted bg-muted text-muted-foreground")}>
                      {b.is_active ? "Open" : "Not open yet"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
      {open && <BranchDialog key={open.id} branch={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** "17.38, 78.48" as a point: null when empty, undefined when it cannot be one. */
function readPoint(s: string): { lat: number; lng: number } | null | undefined {
  if (!s.trim()) return null;
  const m = s.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  const lat = Number(m?.[1]), lng = Number(m?.[2]);
  return m && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;
}

function BranchDialog({ branch, onClose }: { branch: Branch; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: branch.name, address: branch.address ?? "", phone: branch.phone ?? "" });
  const [office, setOffice] = useState(branch.office_lat === null ? "" : `${branch.office_lat}, ${branch.office_lng}`);
  const [radius, setRadius] = useState(String(branch.office_radius_m));
  const point = readPoint(office);
  const near = /^\d+$/.test(radius) && Number(radius) >= 50 && Number(radius) <= 5000;
  const find = useMutation({
    mutationFn: () => takeLocation(undefined, 20_000),
    onSuccess: (p) => setOffice(`${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`),
    onError: (e) => toast.error("Location not found", { description: friendlyError(e) }),
  });
  const save = useMutation({
    mutationFn: () => saveBranch(branch.id, { ...form, office_lat: point?.lat ?? null, office_lng: point?.lng ?? null, office_radius_m: Number(radius) }),
    onSuccess: ({ branch: saved }) => {
      toast.success(`${saved.name} saved`);
      qc.invalidateQueries({ queryKey: branchesQuery.queryKey });
      qc.invalidateQueries({ queryKey: ["users"] });
      onClose();
    },
    onError: (e) => toast.error("Could not save the branch", { description: friendlyError(e) }),
  });
  const ready = form.name.trim().length >= 2 && near && point !== undefined;
  const turn = useMutation({
    mutationFn: () => setBranchOpen(branch.id, !branch.is_active),
    onSuccess: ({ branch: saved }) => {
      toast.success(`${saved.name} is ${saved.is_active ? "open" : "closed"}`);
      // The picker in the top bar comes and goes with the second open branch.
      qc.invalidateQueries();
      onClose();
    },
    onError: (e) => toast.error(`Could not ${branch.is_active ? "close" : "open"} the branch`, { description: friendlyError(e) }),
  });
  const ask = branch.is_active
    ? `Close ${branch.name}? No one can be put in it until it is opened again.`
    : `Open ${branch.name}? People can then be put in it, and head office sees the branch on every order.`;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !save.isPending) save.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>Edit {branch.name}</DialogTitle>
            <DialogDescription>Printed quotations keep the addresses in Settings.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="br-name">Branch name</Label>
              <Input id="br-name" value={form.name} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="br-address">Address</Label>
              <Textarea id="br-address" rows={3} value={form.address} maxLength={300} onChange={(e) => setForm({ ...form, address: e.target.value })} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="br-phone">Phone</Label>
              <Input id="br-phone" type="tel" value={form.phone} maxLength={40} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </div>
            <fieldset className="grid gap-2 rounded-xl border p-3">
              <legend className="px-1 text-sm font-medium">Office location</legend>
              <p className="text-xs text-muted-foreground">A CSM's login farther away than this is marked for the Admin. Stand in the office and press the button, or paste the two numbers from Google Maps.</p>
              <div className="flex flex-wrap gap-2">
                <Input aria-label="Office location, latitude and longitude" className="min-w-48 flex-1 font-mono" placeholder="17.385044, 78.486671" value={office} onChange={(e) => setOffice(e.target.value)} />
                <Button type="button" variant="outline" disabled={find.isPending} onClick={() => find.mutate()}>{find.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <LocateFixed aria-hidden />} I am in the office</Button>
              </div>
              {point === undefined && <p role="alert" className="text-xs text-destructive">Type the latitude and longitude with a comma between them.</p>}
              <label className="flex flex-wrap items-center gap-2 text-sm">Counts as the office within <Input inputMode="numeric" className="w-20 font-mono" value={radius} onChange={(e) => setRadius(e.target.value.trim())} /> metres</label>
              {!near && <p role="alert" className="text-xs text-destructive">Use 50 to 5000 metres.</p>}
            </fieldset>
          </div>
          <DialogFooter>
            {!branch.is_default && (
              <Button type="button" variant="outline" className="sm:mr-auto" disabled={turn.isPending} onClick={() => askConfirm(ask) && turn.mutate()}>
                {branch.is_active ? "Close this branch" : "Open this branch"}
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ready || save.isPending}>
              {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
