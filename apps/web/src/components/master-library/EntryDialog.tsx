import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorText } from "@/components/layout/PageStates";
import {
  KIND_LABELS,
  createMasterEntry,
  masterKeys,
  updateMasterEntry,
  type Locality,
  type MasterEntry,
  type MasterEntryInput,
  type MasterKind,
} from "@/api/masterLibrary";
import { byName, cleanName, clashOf, lowerKey, usageText } from "./names";
import { LocalitySelect } from "./LocalitySelect";
import { MediaUsage } from "./MediaUsage";
import { NameInput } from "./NameInput";
import { DetailFields, clientDetailsOk, clientMissing, locationMissing, detailsBody, detailsOf, emailBad, mediaProblem, creditDaysBad, type Details } from "./DetailFields";

type Form = { name: string; code: string; locality: Locality | ""; base_branch_id: number | null; district: string; details: Details };

const formOf = (e: MasterEntry | null): Form => ({
  name: e?.name ?? "",
  code: e?.code ?? "",
  // A location still waiting for review has only a placeholder locality: make the admin pick.
  locality: e?.locality && !e.needs_confirmation ? e.locality : "",
  base_branch_id: e?.base_branch_id ?? null,
  district: e?.district ?? "",
  details: detailsOf(e as unknown as Record<string, unknown> | null),
});

const CODE_OK = /^[A-Za-z0-9_-]{0,30}$/;

/** Add or edit one name. A rename is a spelling fix and changes the name on every order too. */
export function EntryDialog({
  kind,
  open,
  entry,
  entries,
  start,
  startName,
  onSaved,
  onClose,
}: {
  kind: MasterKind;
  open: boolean;
  /** Null to add a new name. */
  entry: MasterEntry | null;
  /** The whole list, to warn about a lookalike while typing. */
  entries: MasterEntry[];
  /** Details to open with, over the entry's own: a cash customer becoming a client. */
  start?: Partial<Details>;
  /** The name a new entry opens with. */
  startName?: string;
  /** Called with the saved entry, before onClose. */
  onSaved?: (entry: MasterEntry) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const opening = (): Form => {
    const f = formOf(entry);
    return { ...f, name: f.name || (startName ?? ""), details: { ...f.details, ...start } };
  };
  const [form, setForm] = useState<Form>(opening);
  // Reset when the dialog opens for another entry, during render so the first frame is right.
  const [openedFor, setOpenedFor] = useState<MasterEntry | null | undefined>(undefined);
  if (open && openedFor !== entry) {
    setOpenedFor(entry);
    setForm(opening());
  } else if (!open && openedFor !== undefined) {
    setOpenedFor(undefined);
  }

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const label = KIND_LABELS[kind].toLowerCase();
  const name = cleanName(form.name);
  const renamed = !!entry && name !== entry.name;
  const clash = name && (!entry || lowerKey(name) !== lowerKey(entry.name)) ? clashOf(entries, name, entry?.id) : undefined;
  const codeBad = !CODE_OK.test(form.code.trim());

  const save = useMutation({
    mutationFn: () => {
      const body: MasterEntryInput = { name, ...detailsBody(kind, form.details, "default_machine_ids", true) };
      if (kind === "CLIENT") body.code = form.code.trim() || null;
      if (kind === "LOCATION") {
        body.locality = form.locality as Locality;
        if (form.locality === "LOCAL" && form.base_branch_id) body.base_branch_id = form.base_branch_id;
        body.district = form.district.trim() || null;
      }
      return entry ? updateMasterEntry(kind, entry.id, body) : createMasterEntry(kind, body);
    },
    onSuccess: (res) => {
      // Put the saved entry straight into the list rather than waiting for a refetch.
      qc.setQueryData<{ entries: MasterEntry[] }>(masterKeys.entries(kind), (old) =>
        old
          ? { entries: [...old.entries.filter((e) => e.id !== res.entry.id), res.entry].sort(byName) }
          : old,
      );
      qc.invalidateQueries({ queryKey: masterKeys.all });
      // Short names and which clients take a line PO, as every other page reads them.
      if (kind === "CLIENT") qc.invalidateQueries({ queryKey: ["client-short-names"] });
      const moved = (res as { moved?: number }).moved ?? 0;
      toast.success(entry ? "Saved" : `${KIND_LABELS[kind]} added`, {
        description: moved ? `Changed on ${moved.toLocaleString("en-IN")} ${kind === "CLIENT" ? "orders" : kind === "MEDIA" ? "order items" : "stores"} too.` : undefined,
      });
      onSaved?.(res.entry);
      onClose();
    },
    onError: (err) => toast.error(errorText(err, "Could not save")),
  });

  // A new client or location needs every detail; an older one may be saved as it is.
  const required = kind !== "MEDIA" && !entry;
  const missing = !required ? [] : kind === "CLIENT" ? clientMissing(form.details) : locationMissing(form.locality, form.district, form.details);
  /** Back to Bill, or out of the cash list: its GSTIN is needed now (the server checks the same). */
  const gstinNeeded = kind === "CLIENT" && !!entry && !form.details.no_bill && !form.details.is_cash && !!(entry.no_bill || entry.is_cash || entry.gstin) && !form.details.gstin.trim();
  const canSave =
    !!name &&
    !gstinNeeded &&
    !clash &&
    !codeBad &&
    !emailBad(form.details) &&
    (kind !== "MEDIA" || !mediaProblem(form.details)) &&
    (kind !== "CLIENT" || clientDetailsOk(form.details, required)) &&
    !creditDaysBad(form.details) &&
    (kind !== "LOCATION" || (!!form.locality && missing.length === 0)) &&
    !save.isPending;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{entry ? `Edit ${label}` : `Add ${label}`}</DialogTitle>
          {entry && <DialogDescription>Used on {usageText(kind, entry).toLowerCase()}.</DialogDescription>}
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSave) save.mutate();
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="ml-name">Name</Label>
            <NameInput id="ml-name" value={form.name} onValue={(v) => set("name", v)} autoFocus maxLength={kind === "LOCATION" ? 100 : 200} />
            {clash ? (
              <p className="flex items-start gap-1.5 text-xs text-destructive">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {lowerKey(clash.name) === lowerKey(name)
                  ? `"${clash.name}" is already in the list.`
                  : `Looks the same as "${clash.name}". Use that one, or merge them in Duplicates.`}
              </p>
            ) : renamed && entry.usage > 0 ? (
              <p className="text-xs text-muted-foreground">
                The new spelling replaces "{entry.name}" on {usageText(kind, entry).toLowerCase()}.
              </p>
            ) : null}
          </div>

          {kind === "CLIENT" && !form.details.is_cash && (
            <div className="grid gap-2">
              <Label htmlFor="ml-code">Code <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input
                id="ml-code"
                value={form.code}
                onChange={(e) => set("code", e.target.value.toUpperCase())}
                placeholder={entry ? "e.g. SBDC012" : "Blank gives the next SBDC number"}
                maxLength={30}
                className="font-mono uppercase"
              />
              {codeBad && <p className="text-xs text-destructive">Letters, numbers, - and _ only.</p>}
            </div>
          )}

          {kind === "LOCATION" && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label>Base City / Out of Base City <span className="text-destructive">*</span></Label>
                <LocalitySelect value={form} onChange={(p) => setForm((f) => ({ ...f, ...p }))} />
                {entry?.needs_confirmation && <p className="text-xs text-muted-foreground">Saving marks it reviewed.</p>}
              </div>
              <div className="grid gap-2">
                <Label htmlFor="ml-district">District {required ? <span className="text-destructive">*</span> : <span className="font-normal text-muted-foreground">(optional)</span>}</Label>
                <Input id="ml-district" value={form.district} onChange={(e) => set("district", e.target.value)} maxLength={100} />
              </div>
            </div>
          )}

          <DetailFields kind={kind} value={form.details} onChange={(d) => set("details", d)} idPrefix="ml" owners rates required={required} wasCash={!!entry?.is_cash} />
          {gstinNeeded && <p className="text-xs text-destructive">A Bill client needs its GSTIN.</p>}
          {required && missing.length > 0 && (
            <p className="text-xs text-muted-foreground">Still needed: {missing.join(", ")}.{kind === "CLIENT" && " The client gets its SBDC number when saved."}</p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!canSave}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {entry ? "Save" : "Add"}
            </Button>
          </DialogFooter>
        </form>
        {kind === "MEDIA" && entry && <MediaUsage key={entry.id} id={entry.id} />}
      </DialogContent>
    </Dialog>
  );
}
