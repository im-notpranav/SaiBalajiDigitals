import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  addHoliday,
  editHoliday,
  fetchHolidays,
  removeHoliday,
  type PublicHoliday,
} from "@/api/holidays";
import { todayIST } from "@/api/allocation";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { friendlyError } from "@/lib/friendly-error";
import { HolidayImport } from "./HolidayImport";

const longDay = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/** The list alone, as every member of staff sees it; `actions` are the Admin's buttons on each day. */
export function HolidayList({ actions }: { actions?: (h: PublicHoliday) => ReactNode }) {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["holidays"],
    queryFn: fetchHolidays,
  });
  if (isLoading) return <LoadingState label="Loading holidays…" />;
  if (!data) return <ErrorState error={error} onRetry={() => refetch()} />;
  const today = todayIST();
  const groups = [
    { title: "Coming up", rows: data.holidays.filter((h) => h.day >= today) },
    { title: "Past", rows: data.holidays.filter((h) => h.day < today).reverse() },
  ].filter((g) => g.rows.length);
  if (!groups.length) return <EmptyState icon={CalendarDays} title="No public holidays yet" />;
  return (
    <div className="grid gap-4">
      {groups.map((g) => (
        <section key={g.title}>
          <h3 className="mb-2 text-sm font-semibold text-muted-foreground">{g.title}</h3>
          <ul className="surface-panel divide-y p-0">
            {g.rows.map((h) => (
              <li key={h.id} className="flex items-center gap-3 px-4 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{h.name}</span>
                  <span className="block text-sm text-muted-foreground">{longDay(h.day)}</span>
                </span>
                {actions?.(h)}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The days the company is closed. Sundays are closed for everyone without being listed. */
export function HolidaysTab() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<PublicHoliday | null>(null);
  const [day, setDay] = useState("");
  const [name, setName] = useState("");
  const [removing, setRemoving] = useState<PublicHoliday | null>(null);
  /** The attendance calendar and reports show the holidays too. */
  const refresh = () => {
    for (const key of ["holidays", "attendance", "register"])
      void qc.invalidateQueries({ queryKey: [key] });
  };
  const saved = (text: string) => {
    toast.success(text);
    refresh();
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
  const edit = useMutation({
    mutationFn: (h: PublicHoliday) => editHoliday(h.id, { day: h.day, name: h.name.trim() }),
    onSuccess: () => {
      saved("Holiday saved");
      setEditing(null);
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  return (
    <div className="grid gap-4">
      <form
        className="surface-panel flex flex-wrap items-end gap-3 p-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (add.isPending) return;
          if (!day) return void toast.error("Pick the date.");
          if (name.trim().length < 2) return void toast.error("Write the holiday's name.");
          add.mutate();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="holiday-day">Date</Label>
          <Input
            id="holiday-day"
            type="date"
            className="w-44"
            value={day}
            onChange={(e) => setDay(e.target.value)}
          />
        </div>
        {/* A width of its own: the buttons beside it once squeezed this box to nothing. */}
        <div className="grid w-full gap-1.5 sm:w-72">
          <Label htmlFor="holiday-name">Holiday</Label>
          <Input
            id="holiday-name"
            maxLength={80}
            placeholder="e.g. Sankranti"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={add.isPending}>
          {add.isPending ? (
            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />
          ) : (
            <Plus className="mr-1.5 h-4 w-4" aria-hidden />
          )}{" "}
          Add holiday
        </Button>
        <HolidayImport show={longDay} onSaved={refresh} />
        <p className="w-full text-xs text-muted-foreground">
          Sunday is the week off for everyone and needs no entry. On these days field staff have no
          normal login, only overtime.
        </p>
      </form>
      <HolidayList
        actions={(h) => (
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Edit ${h.name}`}
              onClick={() => setEditing(h)}
            >
              <Pencil className="h-4 w-4" aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Remove ${h.name}`}
              onClick={() => setRemoving(h)}
            >
              <Trash2 className="h-4 w-4 text-destructive" aria-hidden />
            </Button>
          </>
        )}
      />
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit holiday</DialogTitle>
            <DialogDescription>Attendance already recorded does not change.</DialogDescription>
          </DialogHeader>
          {editing && (
            <form
              className="grid gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                edit.mutate(editing);
              }}
            >
              <div className="grid gap-1.5">
                <Label htmlFor="edit-holiday-day">Date</Label>
                <Input
                  id="edit-holiday-day"
                  type="date"
                  value={editing.day}
                  onChange={(e) => setEditing({ ...editing, day: e.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="edit-holiday-name">Holiday</Label>
                <Input
                  id="edit-holiday-name"
                  maxLength={80}
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                />
              </div>
              <DialogFooter className="gap-2">
                <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={!editing.day || editing.name.trim().length < 2 || edit.isPending}
                >
                  Save
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.name}?</DialogTitle>
            <DialogDescription>
              {removing && longDay(removing.day)} becomes a normal working day. Attendance already
              recorded does not change.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRemoving(null)}>
              Keep
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
