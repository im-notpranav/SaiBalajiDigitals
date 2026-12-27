import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { addHoliday, fetchHolidays, removeHoliday, type PublicHoliday } from "@/api/holidays";
import { todayIST } from "@/api/allocation";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { friendlyError } from "@/lib/friendly-error";

const longDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** The days the company is closed. Sundays are closed for everyone without being listed. */
export function HolidaysTab() {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["holidays"], queryFn: fetchHolidays });
  const [day, setDay] = useState("");
  const [name, setName] = useState("");
  const [removing, setRemoving] = useState<PublicHoliday | null>(null);
  const saved = (text: string) => {
    toast.success(text);
    qc.invalidateQueries({ queryKey: ["holidays"] });
  };
  const add = useMutation({
    mutationFn: () => addHoliday({ day, name: name.trim() }),
    onSuccess: () => {
      saved("Holiday added");
      setDay("");
      setName("");
    },
    onError: (e) => toast.error("Not added", { description: friendlyError(e) }),
  });
  const remove = useMutation({
    mutationFn: () => removeHoliday(removing!.id),
    onSuccess: () => {
      saved("Holiday removed");
      setRemoving(null);
    },
    onError: (e) => toast.error("Not removed", { description: friendlyError(e) }),
  });
  const today = todayIST();
  const all = data?.holidays ?? [];
  const groups = [
    { title: "Coming up", rows: all.filter((h) => h.day >= today) },
    { title: "Past", rows: all.filter((h) => h.day < today).reverse() },
  ].filter((g) => g.rows.length);
  return (
    <div className="grid gap-4">
      <form
        className="surface-panel flex flex-wrap items-end gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (day && name.trim() && !add.isPending) add.mutate();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="holiday-day">Date</Label>
          <Input id="holiday-day" type="date" className="w-44" value={day} onChange={(e) => setDay(e.target.value)} />
        </div>
        <div className="grid min-w-0 flex-1 gap-1.5 sm:max-w-sm">
          <Label htmlFor="holiday-name">Holiday</Label>
          <Input id="holiday-name" maxLength={80} placeholder="e.g. Sankranti" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button type="submit" disabled={!day || name.trim().length < 2 || add.isPending}>
          {add.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Plus className="mr-1.5 h-4 w-4" aria-hidden />} Add holiday
        </Button>
        <p className="w-full text-xs text-muted-foreground">Sunday is the week off for everyone and needs no entry. On these days field staff have no normal login, only overtime.</p>
      </form>
      {isLoading ? (
        <LoadingState label="Loading holidays…" />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !all.length ? (
        <EmptyState icon={CalendarDays} title="No public holidays yet" />
      ) : (
        groups.map((g) => (
          <section key={g.title}>
            <h3 className="mb-2 text-sm font-semibold text-muted-foreground">{g.title}</h3>
            <ul className="surface-panel divide-y p-0">
              {g.rows.map((h) => (
                <li key={h.id} className="flex items-center gap-3 px-4 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{h.name}</span>
                    <span className="block text-sm text-muted-foreground">{longDay(h.day)}</span>
                  </span>
                  <Button variant="ghost" size="icon" aria-label={`Remove ${h.name}`} onClick={() => setRemoving(h)}>
                    <Trash2 className="h-4 w-4 text-destructive" aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.name}?</DialogTitle>
            <DialogDescription>{removing && longDay(removing.day)} becomes a normal working day. Attendance already recorded does not change.</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRemoving(null)}>Keep</Button>
            <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>Remove</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
