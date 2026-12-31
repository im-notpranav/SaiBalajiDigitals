import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Info, Loader2, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchUsers } from "@/api/users";
import { useAuth } from "@/lib/auth-store";
import { useTableTools } from "@/components/common/TableTools";
import { rowOpen } from "@/hooks/useRowLink";
import { useAddLink, useLinkParam } from "@/hooks/useLinkParam";
import { fuelCardsQuery } from "@/api/fuelCards";
import { PickList } from "@/components/common/PickList";
import type { MastersTab } from "./masters-tabs";
import {
  CSM_CODE_KIND_LABELS,
  LOCALITY_LABELS,
  apiErrorMessage,
  createCsmCode,
  createVehicle,
  fetchAreas,
  fetchCsmCodes,
  fetchFieldStaff,
  fetchVehicles,
  updateCsmCode,
  updateVehicle,
  type AreaLocality,
  type CsmCodeKind,
  type Vehicle,
  type VehicleInput,
} from "@/api/allocation";

const NONE = "__none__";
/** In the driver picker: a driver without a login, typed by name. */
const TYPED = "__typed__";

/**
 * The Production Manager's page. The Admin has the same tabs in Master Library (owner, 2026-12-27).
 */
export function MastersPage({ tab, onTab }: { tab: MastersTab; onTab: (tab: MastersTab) => void }) {
  return (
    <>
      <PageHeader
        title="Allocation Masters"
        description="Lists used for work allocation. Deactivate, do not delete."
        crumbs={[{ label: "Work Allocation" }, { label: "Allocation Masters" }]}
      />
      <Tabs value={tab} onValueChange={(v) => onTab(v as MastersTab)}>
        <TabsList className="mb-4">
          <TabsTrigger value="csm-codes">CSM codes</TabsTrigger>
          <TabsTrigger value="areas">Areas</TabsTrigger>
          <TabsTrigger value="vehicles">Vehicles</TabsTrigger>
        </TabsList>
        <TabsContent value="csm-codes"><CsmCodesTab /></TabsContent>
        <TabsContent value="areas"><AreasTab /></TabsContent>
        <TabsContent value="vehicles"><VehiclesTab /></TabsContent>
      </Tabs>
    </>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

function Toolbar({ q, setQ, placeholder, onAdd, addLabel, children }: {
  q: string;
  setQ: (v: string) => void;
  placeholder: string;
  /** Left out for a read-only list. */
  onAdd?: () => void;
  addLabel?: string;
  children?: ReactNode;
}) {
  return (
    <div className="surface-panel mb-4 flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
      <div className="relative flex-1 sm:max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} aria-label={placeholder} className="pl-9" />
      </div>
      {children}
      {onAdd && (
        <Button className="rounded-xl sm:ml-auto" onClick={onAdd}>
          <Plus className="mr-2 h-4 w-4" /> {addLabel}
        </Button>
      )}
    </div>
  );
}

function ActiveBadge({ active }: { active: boolean }) {
  return active ? (
    <Badge className="bg-success/15 text-success hover:bg-success/20">Active</Badge>
  ) : (
    <Badge variant="secondary">Inactive</Badge>
  );
}

function EditDialog({ open, title, onClose, onSave, saving, canSave, children }: {
  open: boolean;
  title: string;
  onClose: () => void;
  onSave: () => void;
  saving: boolean;
  canSave: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <div className="grid gap-4 py-2">{children}</div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={onSave} disabled={saving || !canSave}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ActiveSwitch({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between rounded-xl border p-3">
      <div>
        <div className="text-sm font-medium">Active</div>
        <div className="text-xs text-muted-foreground">Inactive entries are hidden from pickers but kept for history.</div>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label="Active" />
    </div>
  );
}

const EmptyRow = ({ cols, text }: { cols: number; text: string }) => (
  <TableRow><TableCell colSpan={cols} className="p-8 text-center text-muted-foreground">{text}</TableCell></TableRow>
);

// ---------------------------------------------------------------------------
// CSM codes
// ---------------------------------------------------------------------------

type CodeForm = { id?: number; code: string; kind: CsmCodeKind; label: string; user_id: number | null; is_active: boolean };

export function CsmCodesTab() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [form, setForm] = useState<CodeForm | null>(null);
  useAddLink("csm-code", true, () => setForm({ code: "", kind: "CSM", label: "", user_id: null, is_active: true }));
  const { data, isLoading } = useQuery({ queryKey: ["masters", "csm-codes"], queryFn: fetchCsmCodes });
  const { data: usersData } = useQuery({ queryKey: ["users"], queryFn: fetchUsers });
  const csms = (usersData?.users ?? []).filter((u) => u.role === "CSM" && u.is_active !== false);

  const save = useMutation({
    mutationFn: (f: CodeForm) => {
      const body = { code: f.code, kind: f.kind, label: f.label || null, user_id: f.kind === "CSM" ? f.user_id : null, is_active: f.is_active };
      return f.id ? updateCsmCode(f.id, body) : createCsmCode(body);
    },
    onSuccess: () => {
      toast.success("Saved");
      setForm(null);
      qc.invalidateQueries({ queryKey: ["masters", "csm-codes"] });
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not save the code")),
  });

  const codes = (data?.codes ?? []).filter((c) =>
    `${c.code} ${c.label ?? ""} ${c.user?.name ?? ""}`.toLowerCase().includes(q.toLowerCase()),
  );
  const t = useTableTools(codes, {
    Code: (c) => c.code,
    Type: (c) => CSM_CODE_KIND_LABELS[c.kind],
    "Belongs to": (c) => c.user?.name ?? c.label ?? "",
    Status: (c) => (c.is_active ? "Active" : "Inactive"),
  });
  const editCode = (c: (typeof codes)[number]) =>
    setForm({ id: c.id, code: c.code, kind: c.kind, label: c.label ?? "", user_id: c.user_id, is_active: c.is_active });
  const unconfirmed = (data?.codes ?? []).filter((c) => c.kind === "UNKNOWN" && c.is_active).length;

  return (
    <>
      {unconfirmed > 0 && (
        <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
          {unconfirmed} code{unconfirmed === 1 ? " is" : "s are"} not confirmed yet. Mark each one as a CSM (and link the CSM), a team or a branch.
        </div>
      )}
      <Toolbar q={q} setQ={setQ} placeholder="Search codes" addLabel="Add code"
        onAdd={() => setForm({ code: "", kind: "CSM", label: "", user_id: null, is_active: true })}>{t.clearFilters}</Toolbar>
      <div className="surface-panel overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead>Code{t.filter("Code")}</TableHead>
              <TableHead>Type{t.filter("Type")}</TableHead>
              <TableHead>Belongs to{t.filter("Belongs to")}</TableHead>
              <TableHead>Status{t.filter("Status")}</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? <EmptyRow cols={5} text="Loading…" /> : t.rows.length === 0 ? <EmptyRow cols={5} text={data?.codes.length ? "No code matches." : "No codes yet."} /> : t.rows.map((c) => (
              <TableRow key={c.id} {...rowOpen(() => editCode(c))}>
                <TableCell className="font-mono font-semibold">{c.code}</TableCell>
                <TableCell>
                  <Badge variant="outline" className={c.kind === "UNKNOWN" ? "border-amber-500/40 text-amber-600" : ""}>
                    {CSM_CODE_KIND_LABELS[c.kind]}
                  </Badge>
                </TableCell>
                <TableCell>{c.user?.name ?? c.label ?? <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell><ActiveBadge active={c.is_active} /></TableCell>
                <TableCell className="text-right">
                  <Button variant="ghost" size="sm" onClick={() => editCode(c)}>
                    Edit
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <EditDialog open={!!form} title={form?.id ? `Edit code ${form.code}` : "Add CSM code"} onClose={() => setForm(null)}
        onSave={() => form && save.mutate(form)} saving={save.isPending}
        canSave={!!form?.code && (form.kind !== "CSM" || form.user_id != null)}>
        {form && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-2">
                <Label htmlFor="cc-code">Code</Label>
                <Input id="cc-code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} placeholder="600" />
              </div>
              <div className="grid gap-2">
                <Label>Type</Label>
                <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v as CsmCodeKind })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(CSM_CODE_KIND_LABELS) as CsmCodeKind[]).map((k) => (
                      <SelectItem key={k} value={k}>{CSM_CODE_KIND_LABELS[k]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {form.kind === "CSM" ? (
              <div className="grid gap-2">
                <Label>CSM</Label>
                <Select value={form.user_id != null ? String(form.user_id) : NONE} onValueChange={(v) => setForm({ ...form, user_id: v === NONE ? null : Number(v) })}>
                  <SelectTrigger><SelectValue placeholder="Pick the CSM" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Pick the CSM</SelectItem>
                    {csms.map((u) => (
                      <SelectItem key={u.id} value={String(u.id)}>{u.name} (@{u.username})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="grid gap-2">
                <Label htmlFor="cc-label">What it means</Label>
                <Input id="cc-label" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="e.g. Vizag branch" />
              </div>
            )}
            {form.id && <ActiveSwitch checked={form.is_active} onChange={(v) => setForm({ ...form, is_active: v })} />}
          </>
        )}
      </EditDialog>
    </>
  );
}

// ---------------------------------------------------------------------------
// Areas
// ---------------------------------------------------------------------------

/**
 * Areas are the Master Library's Locations: the same list gives field-job areas and store
 * locations on orders. Only the admin adds or changes them, in Master Library, so this tab
 * only shows them.
 */
function AreasTab() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const [q, setQ] = useState("");
  const [locality, setLocality] = useState<"ALL" | AreaLocality>("ALL");
  const { data, isLoading } = useQuery({ queryKey: ["masters", "areas"], queryFn: fetchAreas });

  const all = data?.areas ?? [];
  const areas = all.filter(
    (a) => (locality === "ALL" || a.locality === locality) && `${a.name} ${a.district ?? ""}`.toLowerCase().includes(q.toLowerCase()),
  );
  const f = useTableTools(areas, {
    Area: (a) => a.name,
    Locality: (a) => LOCALITY_LABELS[a.locality],
    District: (a) => a.district ?? "",
    Status: (a) => (a.is_active ? "Active" : "Inactive"),
  });
  const toConfirm = all.filter((a) => a.needs_confirmation && a.is_active).length;

  return (
    <>
      <div className="mb-4 flex flex-col gap-2 rounded-xl border bg-muted/30 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
        <span className="flex items-center gap-2">
          <Info className="h-4 w-4 shrink-0 text-muted-foreground" />
          Locations are managed in Master Library.
        </span>
        {isAdmin && (
          <Button asChild size="sm" variant="outline" className="shrink-0">
            <a href="/admin/master-library?tab=locations">
              <ExternalLink className="mr-2 h-4 w-4" /> Open Locations
            </a>
          </Button>
        )}
      </div>
      {toConfirm > 0 && (
        <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
          {toConfirm} area{toConfirm === 1 ? "" : "s"} still need{toConfirm === 1 ? "s" : ""} Base City / Out of Base City confirmed.{" "}
          {isAdmin ? "Confirm them in Master Library." : "The admin confirms them in Master Library."}
        </div>
      )}
      <Toolbar q={q} setQ={setQ} placeholder="Search areas">
        <Select value={locality} onValueChange={(v) => setLocality(v as typeof locality)}>
          <SelectTrigger className="sm:w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All areas</SelectItem>
            <SelectItem value="LOCAL">Base City only</SelectItem>
            <SelectItem value="NON_LOCAL">Out of Base City only</SelectItem>
          </SelectContent>
        </Select>
      </Toolbar>
      <div className="surface-panel overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead>Area{f.filter("Area")}</TableHead>
              <TableHead>Locality{f.filter("Locality")}</TableHead>
              <TableHead>District / notes{f.filter("District")}</TableHead>
              <TableHead>Status{f.filter("Status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? <EmptyRow cols={4} text="Loading…" /> : f.rows.length === 0 ? <EmptyRow cols={4} text="No areas match." /> : f.rows.map((a) => (
              <TableRow key={a.id} className={a.is_active ? "" : "opacity-60"}>
                <TableCell className="font-semibold">
                  {a.name}
                  {a.needs_confirmation && <Badge variant="outline" className="ml-2 border-amber-500/40 text-amber-600">Confirm</Badge>}
                </TableCell>
                <TableCell>
                  <Badge variant="outline" className={a.locality === "NON_LOCAL" ? "border-orange-500/40 font-semibold text-orange-600" : ""}>
                    {LOCALITY_LABELS[a.locality]}
                  </Badge>
                </TableCell>
                <TableCell className="text-muted-foreground">{a.district ?? "—"}</TableCell>
                <TableCell><ActiveBadge active={a.is_active} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Vehicles
// ---------------------------------------------------------------------------

type VehicleForm = {
  id?: number;
  reg_no: string;
  type: string;
  usual_driver_id: number | null;
  /** Null when no name is being typed; "" while the box is open and empty. */
  driver_name: string | null;
  notes: string;
  is_active: boolean;
  card_ids: number[];
};

const driverOf = (v: Vehicle) => v.usualDriver?.name ?? v.driver_name ?? "";

const newVehicle = (): VehicleForm => ({ reg_no: "", type: "Auto / Tempo", usual_driver_id: null, driver_name: null, notes: "", is_active: true, card_ids: [] });

export function VehiclesTab() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [form, setForm] = useState<VehicleForm | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ["masters", "vehicles"], queryFn: fetchVehicles });
  const { data: staffData } = useQuery({ queryKey: ["field-staff"], queryFn: fetchFieldStaff });
  const { data: cardData } = useQuery(fuelCardsQuery);
  useLinkParam("find", setQ);
  useAddLink("vehicle", true, () => setForm(newVehicle()));
  const drivers = (staffData?.staff ?? []).filter((s) => s.role === "DRIVER" && s.is_active);

  const save = useMutation({
    mutationFn: (f: VehicleForm) => {
      const body: VehicleInput = {
        reg_no: f.reg_no,
        type: f.type,
        usual_driver_id: f.usual_driver_id,
        driver_name: f.driver_name?.trim() || null,
        notes: f.notes || null,
        is_active: f.is_active,
        // Until the cards have loaded they cannot be picked, so nothing is said about them.
        ...(cardData ? { card_ids: f.card_ids } : {}),
      };
      return f.id ? updateVehicle(f.id, body) : createVehicle(body);
    },
    onSuccess: () => {
      toast.success("Saved");
      setForm(null);
      qc.invalidateQueries({ queryKey: ["masters", "vehicles"] });
      qc.invalidateQueries({ queryKey: fuelCardsQuery.queryKey });
      qc.invalidateQueries({ queryKey: ["fuel"] });
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not save the vehicle")),
  });

  const vehicles = (data?.vehicles ?? []).filter((v) =>
    `${v.reg_no} ${v.type} ${driverOf(v)} ${v.cards.map((c) => `${c.short_name} ${c.bank_name}`).join(" ")}`.toLowerCase().includes(q.toLowerCase()),
  );
  const t = useTableTools(vehicles, {
    Registration: (v) => v.reg_no,
    Type: (v) => v.type,
    Driver: driverOf,
    "Credit cards": (v) => v.cards.map((c) => c.short_name),
    Status: (v) => (v.is_active ? "Active" : "Inactive"),
  });
  const editVehicle = (v: (typeof vehicles)[number]) =>
    setForm({ id: v.id, reg_no: v.reg_no, type: v.type, usual_driver_id: v.usual_driver_id, driver_name: v.driver_name, notes: v.notes ?? "", is_active: v.is_active, card_ids: v.cards.map((c) => c.id) });

  return (
    <>
      <Toolbar q={q} setQ={setQ} placeholder="Search vehicles" addLabel="Add vehicle"
        onAdd={() => setForm(newVehicle())}>{t.clearFilters}</Toolbar>
      <div className="surface-panel overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead>Registration{t.filter("Registration")}</TableHead>
              <TableHead>Type{t.filter("Type")}</TableHead>
              <TableHead>Driver{t.filter("Driver")}</TableHead>
              <TableHead>Credit cards{t.filter("Credit cards")}</TableHead>
              <TableHead>Status{t.filter("Status")}</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? <EmptyRow cols={6} text="Loading…" /> : t.rows.length === 0 ? <EmptyRow cols={6} text={data?.vehicles.length ? "No vehicle matches." : "No vehicles yet. Add each vehicle once, with its real number plate."} /> : t.rows.map((v) => (
              <TableRow key={v.id} {...rowOpen(() => editVehicle(v))}>
                <TableCell className="font-mono font-semibold">{v.reg_no}</TableCell>
                <TableCell>{v.type}</TableCell>
                <TableCell>{driverOf(v) || <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell>
                  {v.cards.length === 0 ? (
                    <span className="text-muted-foreground">—</span>
                  ) : (
                    <span className="flex flex-wrap gap-1">
                      {v.cards.map((c) => (
                        <Badge key={c.id} variant="outline" className={c.is_active ? "border-blue-500/40 text-blue-600 dark:text-blue-400" : "text-muted-foreground"}>
                          {c.short_name}
                          {!c.is_active && " · not in use"}
                        </Badge>
                      ))}
                    </span>
                  )}
                </TableCell>
                <TableCell><ActiveBadge active={v.is_active} /></TableCell>
                <TableCell className="text-right">
                  <Button variant="ghost" size="sm" onClick={() => editVehicle(v)}>
                    Edit
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <EditDialog open={!!form} title={form?.id ? `Edit ${form.reg_no}` : "Add vehicle"} onClose={() => setForm(null)}
        onSave={() => form && save.mutate(form)} saving={save.isPending} canSave={!!form?.reg_no.trim() && !!form?.type.trim()}>
        {form && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-2">
                <Label htmlFor="vh-reg">Registration no.</Label>
                <Input id="vh-reg" value={form.reg_no} onChange={(e) => setForm({ ...form, reg_no: e.target.value.toUpperCase() })} placeholder="TS 09 AB 1234" />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="vh-type">Type</Label>
                <Input id="vh-type" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} />
              </div>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="vh-driver">Driver <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Select
                value={form.driver_name !== null ? TYPED : form.usual_driver_id != null ? String(form.usual_driver_id) : NONE}
                onValueChange={(v) =>
                  setForm({ ...form, usual_driver_id: v === NONE || v === TYPED ? null : Number(v), driver_name: v === TYPED ? (form.driver_name ?? "") : null })
                }
              >
                <SelectTrigger id="vh-driver"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No driver</SelectItem>
                  <SelectItem value={TYPED}>Type a name (driver without a login)</SelectItem>
                  {drivers.map((d) => (
                    <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {form.driver_name !== null && (
                <Input value={form.driver_name} onChange={(e) => setForm({ ...form, driver_name: e.target.value })} maxLength={100} placeholder="Driver's name" aria-label="Driver's name" />
              )}
            </div>
            <div className="grid gap-2">
              <Label>Fuel credit cards <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <PickList
                label="Fuel credit cards"
                value={form.card_ids}
                onChange={(card_ids) => setForm({ ...form, card_ids })}
                // One not in use stays listed only while this vehicle holds it.
                options={(cardData?.cards ?? []).filter((c) => c.is_active || form.card_ids.includes(c.id)).map((c) => ({ id: c.id, name: c.short_name, detail: c.is_active ? c.bank_name : `${c.bank_name} · not in use` }))}
                empty={cardData ? "No credit card yet. The Admin or Cost Control adds them." : "Loading cards…"}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="vh-notes">Notes</Label>
              <Input id="vh-notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Optional" />
            </div>
            {form.id && <ActiveSwitch checked={form.is_active} onChange={(v) => setForm({ ...form, is_active: v })} />}
          </>
        )}
      </EditDialog>
    </>
  );
}
