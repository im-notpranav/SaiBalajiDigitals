import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { checkLeadMobile, createLead, LEAD_STATUS_LABELS, updateLead, type Lead, type LeadDetails } from "@/api/leads";
import { useDebounce } from "@/hooks/use-debounce";
import { friendlyError } from "@/lib/friendly-error";
import { useLeadOptions } from "./lead-bits";

/** The ten digits of a mobile number typed any usual way, or null. */
const tenDigits = (v: string) => {
  const d = v.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "").replace(/^0(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(d) ? d : null;
};

const Star = () => <span className="text-destructive">*</span>;

/** Adds a lead, or corrects one. The date and time are the server's. */
export function LeadFormDialog({ lead, onClose, onSaved }: { lead?: Lead; onClose: () => void; onSaved: (l: Lead) => void }) {
  const options = useLeadOptions();
  const qc = useQueryClient();
  const [f, setF] = useState({
    company_name: lead?.company_name ?? "",
    contact_name: lead?.contact_name ?? "",
    mobile: lead?.mobile.replace(/^\+91/, "") ?? "",
    email: lead?.email ?? "",
    area_name: lead?.area_name ?? "",
    source: lead?.source ?? "",
    requirements: lead?.requirements ?? "",
    remarks: lead?.remarks ?? "",
  });
  const [csm, setCsm] = useState("none");
  const [tried, setTried] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: v }));

  const digits = tenDigits(f.mobile);
  const checked = useDebounce(digits, 300);
  const same = useQuery({
    queryKey: ["lead-mobile", checked, lead?.id],
    queryFn: () => checkLeadMobile(checked!, lead?.id),
    enabled: !!checked,
  });
  const matches = digits && digits === checked ? (same.data?.matches ?? []) : [];

  const wrong: Partial<Record<keyof typeof f, string>> = {};
  if (!f.company_name.trim()) wrong.company_name = "Enter the company name.";
  if (!f.contact_name.trim()) wrong.contact_name = "Enter the person's name.";
  if (!digits) wrong.mobile = "Enter a 10-digit mobile number.";
  if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) wrong.email = "Enter a valid email address.";
  if (!f.area_name.trim()) wrong.area_name = "Enter the area.";
  if (!f.source) wrong.source = "Pick where it came from.";
  if (!f.requirements.trim()) wrong.requirements = "Write what the client needs.";

  const save = useMutation({
    mutationFn: () => {
      const body: LeadDetails = { ...f, email: f.email.trim() || null, remarks: f.remarks.trim() || null };
      return lead ? updateLead(lead.id, body) : createLead({ ...body, csm_user_id: csm === "none" ? null : Number(csm) });
    },
    onSuccess: (l) => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      toast.success(lead ? `${l.lead_no} saved` : `Lead ${l.lead_no} added${l.csm ? ` and given to ${l.csm.name}` : ""}`);
      onSaved(l);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    const first = Object.keys(wrong)[0];
    if (first) return document.getElementById(`lead-${first}`)?.focus();
    save.mutate();
  };

  const bad = (k: keyof typeof f) => (tried && wrong[k] ? <p className="text-xs text-destructive">{wrong[k]}</p> : null);
  const text = (k: "company_name" | "contact_name" | "mobile" | "email", label: string, max: number, required: boolean, props: React.ComponentProps<typeof Input> = {}) => (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={`lead-${k}`}>
        {label} {required && <Star />}
      </Label>
      <Input id={`lead-${k}`} value={f[k]} maxLength={max} autoComplete="off" aria-invalid={tried && !!wrong[k]} onChange={(e) => set(k)(e.target.value)} {...props} />
      {bad(k)}
    </div>
  );
  // A source since taken off the list stays on the lead that has it.
  const sources = [...new Set([...(options.data?.sources ?? []), ...(lead ? [lead.source] : [])])];

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{lead ? `Edit ${lead.lead_no}` : "Add a lead"}</DialogTitle>
          <DialogDescription>{lead ? "Correct the client's details." : "The lead number, date and time are filled in when you save."}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {text("company_name", "Company name", 100, true, { autoFocus: !lead })}
            {text("contact_name", "Person name", 100, true)}
            {text("mobile", "Mobile number", 20, true, { type: "tel", inputMode: "tel" })}
            {text("email", "Email", 200, false, { type: "email", placeholder: "Optional" })}
            {matches.length > 0 && (
              <div role="status" className="rounded-lg border border-brand-orange/50 bg-brand-orange/10 p-3 text-sm sm:col-span-2">
                <p className="flex items-center gap-2 font-semibold">
                  <AlertTriangle className="h-4 w-4 text-brand-orange" aria-hidden /> This mobile number is already here
                </p>
                <ul className="mt-1 grid gap-0.5">
                  {matches.map((m, i) => (
                    <li key={i}>
                      <span className="font-medium">{m.company_name}</span>
                      {m.kind === "client" ? ", a client" : `, lead ${m.lead_no} (${LEAD_STATUS_LABELS[m.status!]})`} · CSM: {m.csm ?? "none"}
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-muted-foreground">You can still save.</p>
              </div>
            )}
            <div className="grid content-start gap-1.5">
              <Label htmlFor="lead-area_name">
                Area name <Star />
              </Label>
              <Combobox id="lead-area_name" value={f.area_name} onChange={(v) => set("area_name")(v.slice(0, 100))} options={options.data?.areas ?? []} placeholder="Pick or type the area" emptyText="Type the area's name." className="w-full" />
              {bad("area_name")}
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor="lead-source">
                Lead from <Star />
              </Label>
              <Select value={f.source} onValueChange={(v) => v && set("source")(v)}>
                <SelectTrigger id="lead-source" aria-invalid={tried && !!wrong.source}>
                  <SelectValue placeholder="Pick where it came from" />
                </SelectTrigger>
                <SelectContent>
                  {sources.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {bad("source")}
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="lead-requirements">
              Requirements <Star />
            </Label>
            <Textarea id="lead-requirements" rows={3} maxLength={2000} value={f.requirements} placeholder="What the client needs: boards, sizes, stores, dates" aria-invalid={tried && !!wrong.requirements} onChange={(e) => set("requirements")(e.target.value)} />
            {bad("requirements")}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="lead-remarks">Remarks</Label>
            <Textarea id="lead-remarks" rows={2} maxLength={2000} value={f.remarks} placeholder="Optional" onChange={(e) => set("remarks")(e.target.value)} />
          </div>
          {!lead && (
            <div className="grid gap-1.5 sm:max-w-sm">
              <Label htmlFor="lead-csm">Assign to CSM</Label>
              <Select value={csm} onValueChange={setCsm}>
                <SelectTrigger id="lead-csm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Assign later</SelectItem>
                  {options.data?.csms.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {options.error && <p className="text-sm text-destructive">{friendlyError(options.error)}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {lead ? "Save" : "Add lead"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
