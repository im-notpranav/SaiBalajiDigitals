import { cn } from "@/lib/utils";
import { SumInput } from "@/components/ui/sum-input";
import { useQuery } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { fetchMachines } from "@/api/machines";
import { MachineMultiSelect } from "@/components/production/MachineMultiSelect";
import { fetchCsmOptions } from "@/api/allocation";
import { useAuth } from "@/lib/auth-store";
import { isNamedCsm } from "@/lib/client-owner";
import { LocationCombobox } from "@/components/orders/AutocompleteComboboxes";
import { useOpenBranches } from "@/api/branches";
import type { BranchCsm, MasterKind } from "@/api/masterLibrary";
import { stateOf, stateOfGstin } from "@/lib/states";
import { StateSelect } from "./StateSelect";

/**
 * The details beside a name, as the company sheets carry them: a client's short name and
 * contact, a line item's default machines, a location's state. Shared by the admin's add/edit
 * dialog, the approve dialog and the CSM's request dialog.
 */

/** Who looks after a client in a branch other than the main one, ids as text, "" for none. */
export interface BranchOwners {
  csm: string;
  backup: string;
  finance: boolean;
  conversion: boolean;
}
const NO_OWNERS: BranchOwners = { csm: "", backup: "", finance: false, conversion: false };

export interface Details {
  short_name: string;
  /** Billing address and GSTIN: required on a new client (2026-12-14). */
  address: string;
  gstin: string;
  contact_person: string;
  contact_number: string;
  email: string;
  csm_name: string;
  /** Clients, admin dialog only: the owning CSM and backup CSM ids as text, "" for none. */
  csm_user_id: string;
  backup_csm_user_id: string;
  backup_finance: boolean;
  backup_conversion: boolean;
  /** Clients, admin dialog only: the same for each other branch, by its id. */
  branch_csms: Record<number, BranchOwners>;
  /** Clients, admin dialog only: days after the billing date a bill falls due (D15), as text. */
  credit_days: string;
  /** Clients, admin dialog only: a Sai Balaji Digitals company (the admin keeps its rate card). */
  is_house: boolean;
  /** Only a name, an area (kept as the address) and a phone (owner, 2026-12-28). */
  is_cash: boolean;
  /** No Bill: no GSTIN, and its orders go straight to Payments (owner, 2026-12-29). */
  no_bill: boolean;
  line_po: boolean;
  /** Line items: every machine it is made on. */
  machine_ids: number[];
  hsn_code: string;
  /** Line items, Super Admin only: the minimum rate as text, and whether the rate varies by job. */
  standard_rate: string;
  /** Line items, Super Admin only, on approving a new one: what it costs to make, as text. */
  production_rate: string;
  rate_varies: boolean;
  /** Line items, admin only: payment requests on an order with it have no order value limit. */
  payment_no_limit: boolean;
  /** Line items, admin only: charged by the piece, not by the square foot. */
  per_piece: boolean;
  /** Clients and locations. */
  state: string;
}

export const EMPTY_DETAILS: Details = { short_name: "", address: "", gstin: "", is_house: false, is_cash: false, no_bill: false, line_po: false, contact_person: "", contact_number: "", email: "", csm_name: "", csm_user_id: "", backup_csm_user_id: "", backup_finance: false, backup_conversion: false, branch_csms: {}, credit_days: "30", machine_ids: [], hsn_code: "", standard_rate: "", production_rate: "", rate_varies: false, payment_no_limit: false, per_piece: false, state: "" };

/** Details from a saved entry or a request's details, blanks where nothing is known. */
export function detailsOf(src: Record<string, unknown> | null | undefined): Details {
  const s = (k: string) => (typeof src?.[k] === "string" ? (src[k] as string) : "");
  // An older request carries one machine_id.
  const machines = src?.machine_ids ?? src?.default_machine_ids ?? (typeof src?.machine_id === "number" ? [src.machine_id] : []);
  return {
    short_name: s("short_name"),
    address: s("address"),
    gstin: s("gstin"),
    is_house: src?.is_house === true,
    is_cash: src?.is_cash === true,
    no_bill: src?.no_bill === true,
    line_po: src?.line_po === true,
    backup_finance: src?.backup_finance === true,
    backup_conversion: src?.backup_conversion === true,
    contact_person: s("contact_person"),
    contact_number: s("contact_number"),
    email: s("email"),
    csm_name: s("csm_name"),
    csm_user_id: typeof src?.csm_user_id === "number" ? String(src.csm_user_id) : "",
    backup_csm_user_id: typeof src?.backup_csm_user_id === "number" ? String(src.backup_csm_user_id) : "",
    branch_csms: Object.fromEntries(
      ((src?.branch_csms ?? []) as BranchCsm[]).map((r) => [r.branch_id, { csm: String(r.csm_user_id ?? ""), backup: String(r.backup_csm_user_id ?? ""), finance: r.backup_finance, conversion: r.backup_conversion }]),
    ),
    credit_days: typeof src?.credit_days === "number" ? String(src.credit_days) : "30",
    machine_ids: Array.isArray(machines) ? machines.filter((x): x is number => typeof x === "number") : [],
    hsn_code: s("hsn_code"),
    standard_rate: typeof src?.standard_rate === "number" ? String(src.standard_rate) : "",
    production_rate: "",
    rate_varies: src?.rate_varies === true,
    payment_no_limit: src?.payment_no_limit === true,
    per_piece: src?.per_piece === true,
    // An older client has no state yet: its GSTIN gives it.
    state: stateOf(s("state")) ?? (s("state") || (stateOfGstin(s("gstin")) ?? "")),
  };
}

/** The fields the API takes for this kind; blanks become null so a cleared field is cleared. */
export function detailsBody(
  kind: MasterKind,
  d: Details,
  machineKey: "machine_ids" | "default_machine_ids" = "machine_ids",
  owners = false,
): Record<string, unknown> {
  const v = (x: string) => x.trim() || null;
  const id = (x: string) => (x ? Number(x) : null);
  // A No Bill client's GSTIN box is hidden, so nothing is sent for it.
  const gst = d.no_bill ? {} : { gstin: d.gstin.replace(/\s+/g, "").toUpperCase() || null };
  if (kind === "CLIENT" && owners)
    // A picked CSM: the server writes its name to csm_name. Otherwise the sheet's name stays
    // as it is, unless the admin chose "Any CSM", which cleared it.
    return { short_name: v(d.short_name), address: v(d.address), state: v(d.state), ...gst, is_house: d.is_house, is_cash: d.is_cash, no_bill: d.no_bill, line_po: d.line_po, backup_finance: d.backup_finance, backup_conversion: d.backup_conversion, contact_person: v(d.contact_person), contact_number: v(d.contact_number), email: v(d.email), branch_csms: Object.entries(d.branch_csms).map(([b, o]) => ({ branch_id: Number(b), csm_user_id: id(o.csm), backup_csm_user_id: o.csm ? id(o.backup) : null, backup_finance: o.finance, backup_conversion: o.conversion })), csm_user_id: id(d.csm_user_id), backup_csm_user_id: id(d.csm_user_id) ? id(d.backup_csm_user_id) : null, ...(d.csm_user_id ? {} : { csm_name: v(d.csm_name) }), ...(creditDaysBad(d) || d.credit_days.trim() === "" ? {} : { credit_days: Number(d.credit_days) }) };
  if (kind === "CLIENT")
    return { is_cash: d.is_cash, no_bill: d.no_bill, short_name: v(d.short_name), address: v(d.address), state: v(d.state), ...gst, contact_person: v(d.contact_person), contact_number: v(d.contact_number), email: v(d.email), csm_name: v(d.csm_name) };
  if (kind === "MEDIA") return { [machineKey]: d.machine_ids, hsn_code: v(d.hsn_code), ...(owners ? mediaRates(d) : {}) };
  return { state: v(d.state) };
}

/** What only the admin sets on a line item. */
export const mediaRates = (d: Details) => ({ rate_varies: d.rate_varies, payment_no_limit: d.payment_no_limit, per_piece: d.per_piece, standard_rate: d.rate_varies || !d.standard_rate.trim() ? null : Number(d.standard_rate) });

/** Eight digits for goods, six for a service (SAC). */
const hsnOk = (code: string) => /^(\d{6}|\d{8})$/.test(code);

/** What is wrong with a line item's HSN code or minimum rate, or null. */
export const mediaProblem = (d: Details): string | null =>
  d.hsn_code && !hsnOk(d.hsn_code)
    ? "An HSN code has 8 digits, or 6 for a service."
    : !d.rate_varies && d.standard_rate.trim() && !(Number(d.standard_rate) > 0)
      ? "The minimum rate must be more than zero."
      : d.production_rate.trim() && !/^\d+(\.\d+)?$/.test(d.production_rate.trim())
        ? "Type the production cost as a number."
        : null;

/** Credit days must be a whole number from 0 to 365; blank keeps what is saved. */
export const creditDaysBad = (d: Details) => {
  const t = d.credit_days.trim();
  return t !== "" && (!/^\d{1,3}$/.test(t) || Number(t) > 365);
};

export const emailBad = (d: Details) => !!d.email.trim() && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(d.email.trim());

/** A GSTIN: 2-digit state, PAN, entity number, Z, check character (the server checks the same). */
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const gstinBad = (d: Details) => {
  const g = d.gstin.replace(/\s+/g, "").toUpperCase();
  return g !== "" && !GSTIN.test(g);
};
const phoneBad = (d: Details) => {
  const n = d.contact_number.replace(/\D/g, "").length;
  return d.contact_number.trim() !== "" && (n < 10 || n > 12);
};

/** What a new client still lacks, by label (empty when it can be saved). */
export function clientMissing(d: Details): string[] {
  const need: [keyof Details, string][] = d.is_cash ? [["address", "area"], ["contact_number", "phone"]] : [
    ["short_name", "short name"],
    ["address", "address"],
    ["state", "state"],
    ...(d.no_bill ? [] : ([["gstin", "GSTIN"]] as [keyof Details, string][])),
    ["contact_person", "contact person"],
    ["contact_number", "phone"],
    ["email", "email"],
  ];
  return need.filter(([k]) => !String(d[k]).trim()).map(([, label]) => label);
}

/** What a new location still lacks, by label: every detail is needed (owner, 2026-12-22). */
export function locationMissing(locality: string, district: string, d: Details): string[] {
  return [
    ...(locality ? [] : ["Base City or Out of Base City"]),
    ...(district.trim() ? [] : ["district"]),
    ...(d.state.trim() ? [] : ["state"]),
  ];
}

/** True when a client's details can be saved: every field filled when `required`, formats right. */
export const clientDetailsOk = (d: Details, required: boolean) =>
  !emailBad(d) && (d.no_bill || !gstinBad(d)) && (!required || (clientMissing(d).length === 0 && !phoneBad(d)));

const opt = <span className="font-normal text-muted-foreground">(optional)</span>;
const req = <span className="text-destructive">*</span>;

/** The CSM and backup of a client in one other branch. */
function BranchOwnerFields({ branch, csms, value, onChange }: { branch: string; csms: { id: number; name: string }[]; value: BranchOwners; onChange: (o: BranchOwners) => void }) {
  const pick = (label: string, none: string, current: string, options: { id: number; name: string }[], set: (v: string) => void, disabled = false) => (
    <div className="grid gap-2">
      <Label>{label} {opt}</Label>
      <Select value={current || "NONE"} onValueChange={(v) => set(v === "NONE" ? "" : v)} disabled={disabled}>
        <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="NONE">{none}</SelectItem>
          {options.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
  return (
    <fieldset className="grid gap-4 rounded-xl border border-blue-500/30 bg-blue-500/5 p-3 sm:col-span-2 sm:grid-cols-2">
      <legend className="px-1 text-sm font-semibold text-blue-600 dark:text-blue-400">{branch}</legend>
      {pick(`CSM in ${branch}`, `Any ${branch} CSM`, value.csm, csms, (v) => onChange(v ? { ...value, csm: v, ...(v === value.backup ? { backup: "", finance: false, conversion: false } : {}) } : NO_OWNERS))}
      {pick(`Backup in ${branch}`, "No backup", value.backup, csms.filter((c) => String(c.id) !== value.csm), (v) => onChange({ ...value, backup: v, finance: false, conversion: false }), !value.csm)}
      {value.backup && (
        <div className="grid gap-2 text-sm sm:col-span-2">
          <label className="flex gap-2"><Checkbox checked={value.finance} onCheckedChange={(v) => onChange({ ...value, finance: v === true })} />Backup may view order financials</label>
          <label className="flex gap-2"><Checkbox checked={value.conversion} onCheckedChange={(v) => onChange({ ...value, conversion: v === true })} />Backup may convert quotations</label>
        </div>
      )}
    </fieldset>
  );
}

export function DetailFields({
  kind,
  value,
  onChange,
  idPrefix,
  owners = false,
  rates = false,
  newItem = false,
  required = false,
  wasCash = false,
}: {
  kind: MasterKind;
  value: Details;
  onChange: (d: Details) => void;
  idPrefix: string;
  /** The admin's dialog: pick the CSM and backup CSM who own the client, not a typed name. */
  owners?: boolean;
  /** The admin's dialogs: a line item's minimum rate (Super Admin only), and whether it varies by job. */
  rates?: boolean;
  /** A line item being approved: the Super Admin must give its minimum rate, and may give its cost. */
  newItem?: boolean;
  /** A new client: short name, address, GSTIN, contact person, phone and email are required.
   *  A new location: the state is. */
  required?: boolean;
  /** A cash customer saved as a client of its own before 2026-12-29: un-tick it to make it a client. */
  wasCash?: boolean;
}) {
  const mark = required ? req : opt;
  const isSuper = !!useAuth().user?.is_super_admin;
  const set = <K extends keyof Details>(k: K, v: Details[K]) => onChange({ ...value, [k]: v });
  const { data: machines } = useQuery({ queryKey: ["machines"], queryFn: fetchMachines, enabled: kind === "MEDIA", staleTime: 60_000 });
  const { data: csmData } = useQuery({ queryKey: ["work-jobs", "csm-options"], queryFn: fetchCsmOptions, enabled: kind === "CLIENT" && owners, staleTime: 60_000 });
  const allCsms = [...(csmData?.csms ?? [])].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  // Each branch has its own CSM for a client: the main branch in the boxes everyone knows, the others below.
  const branches = useOpenBranches();
  const mainBranch = branches.find((b) => b.is_default);
  const otherBranches = branches.filter((b) => !b.is_default);
  const csms = allCsms.filter((c) => !mainBranch || c.branch_id === mainBranch.id);
  const inMain = otherBranches.length > 0 && mainBranch ? ` in ${mainBranch.name}` : "";

  const phoneField = (
    <div className="grid gap-2">
      <Label htmlFor={`${idPrefix}-phone`}>{value.is_cash ? "Phone" : "Contact number"} {mark}</Label>
      <Input id={`${idPrefix}-phone`} value={value.contact_number} onChange={(e) => set("contact_number", e.target.value)} maxLength={30} inputMode="tel" placeholder="e.g. 98480 12345" />
      {value.contact_number.trim() !== "" && value.contact_number.replace(/\D/g, "").length < 10 && (
        <p className="text-xs text-warning">A mobile number has 10 digits.</p>
      )}
    </div>
  );
  const csmField = (
    <div className="grid content-start gap-2">
      <Label>CSM{inMain} {opt}</Label>
      <Select
        value={value.csm_user_id || "OPEN"}
        onValueChange={(v) =>
          onChange({
            ...value,
            csm_user_id: v === "OPEN" ? "" : v,
            backup_csm_user_id: v === "OPEN" || v === value.backup_csm_user_id ? "" : value.backup_csm_user_id,
            // Choosing "Any CSM" drops the old name too, so the client shows as open.
            csm_name: v === "OPEN" ? "" : value.csm_name,
          })
        }
      >
        <SelectTrigger aria-label="CSM"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="OPEN">Any CSM (open client)</SelectItem>
          {csms.map((c) => (
            <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!value.csm_user_id && isNamedCsm(value.csm_name) && (
        <p className="text-xs text-warning">The sheet says &ldquo;{value.csm_name}&rdquo;, which matches no active CSM.</p>
      )}
    </div>
  );
  const cashTick = (
    <div className="flex items-start gap-2 sm:col-span-2">
      <Checkbox
        id={`${idPrefix}-cash`}
        checked={value.is_cash}
        onCheckedChange={(c) => set("is_cash", c === true)}
        className="mt-0.5"
      />
      <div className="grid gap-0.5">
        <Label htmlFor={`${idPrefix}-cash`}>Cash customer</Label>
        <p className="text-xs text-muted-foreground">
          It has no SBDC number and stays off the client list. Take the tick off to make it a client of its own.
        </p>
      </div>
    </div>
  );

  const billChoice = (
    <fieldset className="sm:col-span-2">
      <legend className="mb-2 text-sm font-medium">Billing</legend>
      <div className="grid grid-cols-2 gap-2">
        {([[false, "Bill", "GSTIN needed. Accounts raises its bills."], [true, "No Bill", "No GSTIN. Its orders go straight to Payments."]] as const).map(([noBill, label, hint]) => (
          <label
            key={label}
            className={cn(
              "flex cursor-pointer items-start gap-2 rounded-xl border p-3 transition-colors focus-within:ring-2 focus-within:ring-ring",
              value.no_bill === noBill ? (noBill ? "border-orange-500 bg-orange-500/10" : "border-blue-500 bg-blue-500/10") : "hover:bg-muted/50",
            )}
          >
            <input type="radio" name={`${idPrefix}-billing`} checked={value.no_bill === noBill} onChange={() => set("no_bill", noBill)} className="mt-1" />
            <span className="grid gap-0.5">
              <span className="text-sm font-semibold">{label}</span>
              <span className="text-xs text-muted-foreground">{hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );

  // A cash customer asked for before every CSM shared one: name, area and phone, and nothing else to fill in.
  if (kind === "CLIENT" && required && value.is_cash)
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor={`${idPrefix}-area`}>Area {mark}</Label>
          <LocationCombobox id={`${idPrefix}-area`} value={value.address} onChange={(v) => set("address", v)} keepAsked />
        </div>
        {phoneField}
        {owners && csmField}
      </div>
    );

  if (kind === "CLIENT")
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        {!value.is_cash && billChoice}
        <div className="grid gap-2">
          <Label htmlFor={`${idPrefix}-short`}>Short name {mark}</Label>
          <Input id={`${idPrefix}-short`} value={value.short_name} onChange={(e) => set("short_name", e.target.value)} maxLength={100} />
        </div>
        {!value.no_bill && <div className="grid gap-2">
          <Label htmlFor={`${idPrefix}-gstin`}>GSTIN {mark}</Label>
          <Input
            id={`${idPrefix}-gstin`}
            value={value.gstin}
            onChange={(e) => {
              const gstin = e.target.value.toUpperCase();
              // The GSTIN picks its state, unless another was picked by hand.
              const own = value.state !== "" && value.state !== stateOfGstin(value.gstin);
              onChange({ ...value, gstin, ...(own ? {} : { state: stateOfGstin(gstin) ?? "" }) });
            }}
            maxLength={20}
            placeholder="e.g. 36ABCDE1234F1Z5"
            className="font-mono uppercase"
          />
          {gstinBad(value) && <p className="text-xs text-destructive">A GSTIN has 15 characters, like 36ABCDE1234F1Z5.</p>}
        </div>}
        <div className="grid gap-2 sm:col-span-2">
          <Label htmlFor={`${idPrefix}-address`}>{value.is_cash ? "Area" : "Address"} {mark}</Label>
          <Textarea id={`${idPrefix}-address`} rows={2} value={value.address} onChange={(e) => set("address", e.target.value)} maxLength={500} placeholder="Billing address, with city and PIN" />
        </div>
        {!value.is_cash && (
          <div className="grid content-start gap-2">
            <Label htmlFor={`${idPrefix}-client-state`}>State {mark}</Label>
            <StateSelect id={`${idPrefix}-client-state`} value={value.state} onChange={(s) => set("state", s)} />
            {!value.no_bill && value.state !== "" && value.state === stateOfGstin(value.gstin) && <p className="text-xs text-muted-foreground">Picked from the GSTIN. You can change it.</p>}
          </div>
        )}
        {owners ? (
          csmField
        ) : (
          <div className="grid gap-2">
            <Label htmlFor={`${idPrefix}-csm`}>CSM name {opt}</Label>
            <Input id={`${idPrefix}-csm`} value={value.csm_name} onChange={(e) => set("csm_name", e.target.value)} maxLength={100} />
          </div>
        )}
        {owners && (
          <div className="grid gap-2 sm:col-span-2">
            <Label>Backup CSM{inMain} {opt}</Label>
            {value.backup_csm_user_id && <>
              <label className="flex gap-2"><Checkbox checked={value.backup_finance} onCheckedChange={v=>set("backup_finance",v===true)} />Allow viewing order financials</label>
              <label className="flex gap-2"><Checkbox checked={value.backup_conversion} onCheckedChange={v=>set("backup_conversion",v===true)} />Allow quotation conversion</label>
            </>}
            <Select value={value.backup_csm_user_id || "NONE"} onValueChange={(v) => onChange({ ...value, backup_csm_user_id: v === "NONE" ? "" : v, backup_finance: false, backup_conversion: false })} disabled={!value.csm_user_id}>
              <SelectTrigger aria-label="Backup CSM"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="NONE">No backup</SelectItem>
                {csms.filter((c) => String(c.id) !== value.csm_user_id).map((c) => (
                  <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {value.csm_user_id ? "Only the CSM, the backup and admins can open orders for this client." : "Any CSM can open orders for an open client."}
            </p>
          </div>
        )}
        {owners && otherBranches.map((b) => (
          <BranchOwnerFields
            key={b.id}
            branch={b.name}
            csms={allCsms.filter((c) => c.branch_id === b.id)}
            value={value.branch_csms[b.id] ?? NO_OWNERS}
            onChange={(o) => set("branch_csms", { ...value.branch_csms, [b.id]: o })}
          />
        ))}
        {owners && (
          <div className="flex items-start gap-2 sm:col-span-2">
            <Checkbox id={`${idPrefix}-house`} checked={value.is_house} onCheckedChange={(c) => set("is_house", c === true)} className="mt-0.5" />
            <div className="grid gap-0.5">
              <Label htmlFor={`${idPrefix}-house`}>Sai Balaji Digitals company</Label>
              <p className="text-xs text-muted-foreground">
                Any CSM may open its orders while it has no CSM. Its rate card stays the admin&rsquo;s. Leave it off for an outside client.
              </p>
            </div>
          </div>
        )}
        {owners && wasCash && cashTick}
        {owners && (
          <div className="flex items-start gap-2 sm:col-span-2">
            <Checkbox id={`${idPrefix}-line-po`} checked={value.line_po} onCheckedChange={(c) => set("line_po", c === true)} className="mt-0.5" />
            <div className="grid gap-0.5">
              <Label htmlFor={`${idPrefix}-line-po`}>PO on each line item</Label>
              <p className="text-xs text-muted-foreground">
                Its orders get a PO box on every line, beside the Job PO and Store PO. It may be left blank and filled in later.
              </p>
            </div>
          </div>
        )}
        {owners && (
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor={`${idPrefix}-credit`}>Credit days</Label>
            <Input id={`${idPrefix}-credit`} value={value.credit_days} onChange={(e) => set("credit_days", e.target.value)} inputMode="numeric" className="max-w-[8rem]" />
            <p className={creditDaysBad(value) ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {creditDaysBad(value) ? "Enter whole days from 0 to 365." : "A bill falls due this many days after its billing date, then shows as overdue."}
            </p>
          </div>
        )}
        <div className="grid gap-2">
          <Label htmlFor={`${idPrefix}-person`}>Contact person {mark}</Label>
          <Input id={`${idPrefix}-person`} value={value.contact_person} onChange={(e) => set("contact_person", e.target.value)} maxLength={100} />
        </div>
        {phoneField}
        <div className="grid gap-2 sm:col-span-2">
          <Label htmlFor={`${idPrefix}-email`}>Email {mark}</Label>
          <Input id={`${idPrefix}-email`} type="email" value={value.email} onChange={(e) => set("email", e.target.value)} maxLength={200} />
          {emailBad(value) ? (
            <p className="text-xs text-destructive">That is not an email address.</p>
          ) : (
            <p className="text-xs text-muted-foreground">A new client with an email gets a welcome mail.</p>
          )}
        </div>
      </div>
    );

  if (kind === "MEDIA")
    return (
      <div className="grid gap-2">
        <Label>Default machines {opt}</Label>
        <MachineMultiSelect machines={machines?.machines ?? []} value={value.machine_ids} onChange={(ids) => set("machine_ids", ids)} label="Default machines" className="h-auto min-h-9 w-full text-sm" />
        <p className="text-xs text-muted-foreground">
          {value.machine_ids.length > 1
            ? "New order lines of this item queue on each of these machines, and are done when every one has finished."
            : "New order lines of this item queue on this machine. Tick more than one if it needs several."}
        </p>
        <Label htmlFor={`${idPrefix}-hsn`} className="mt-2">HSN code <span className="font-normal text-muted-foreground">(optional)</span></Label>
        <Input
          id={`${idPrefix}-hsn`}
          value={value.hsn_code}
          onChange={(e) => set("hsn_code", e.target.value.replace(/\D/g, "").slice(0, 8))}
          inputMode="numeric"
          maxLength={8}
          placeholder="8 digits, or 6 for a service"
          className="font-mono"
          aria-invalid={value.hsn_code !== "" && !hsnOk(value.hsn_code)}
        />
        {value.hsn_code !== "" && !hsnOk(value.hsn_code) && <p className="text-xs text-destructive">{value.hsn_code.length} digits typed. It needs 8, or 6 for a service.</p>}
        {rates && (
          <>
            <Label className="mt-2">Charged by</Label>
            <Select value={value.per_piece ? "piece" : "sft"} onValueChange={(v) => set("per_piece", v === "piece")}>
              <SelectTrigger aria-label="Charged by"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="sft">Square foot: size × qty × rate</SelectItem>
                <SelectItem value="piece">Piece: qty × rate, no size needed</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">New order lines use this. Lines already saved keep their amounts.</p>
            {isSuper && <>
            <Label htmlFor={`${idPrefix}-std`} className="mt-2">Minimum rate (₹ per {value.per_piece ? "piece" : "sft"}) {newItem && !value.rate_varies ? req : opt}</Label>
            <SumInput
              id={`${idPrefix}-std`}
              value={value.rate_varies ? "" : value.standard_rate}
              onValue={(v) => set("standard_rate", v)}
              disabled={value.rate_varies}
              placeholder={value.rate_varies ? "Not used" : "e.g. 12.50 or 10*1.25"}
            />
            <p className="text-xs text-muted-foreground">A lower rate typed by a CSM waits for approval. The order is still made; only its bill waits. Only you see this figure.{newItem && " Type 1 when it has no fixed rate."}</p>
            {newItem && <>
            <Label htmlFor={`${idPrefix}-cost`} className="mt-2">Production cost (₹ per {value.per_piece ? "piece" : "sft"}) {opt}</Label>
            <SumInput id={`${idPrefix}-cost`} value={value.production_rate} onValue={(v) => set("production_rate", v)} />
            <p className="text-xs text-muted-foreground">What it costs you to make. Left empty, the minimum rate is used as its cost.</p>
            </>}
            </>}
            <label className="mt-1 flex items-center gap-2 text-sm">
              <Checkbox checked={value.rate_varies} onCheckedChange={(v) => set("rate_varies", v === true)} />
              The rate varies by job, such as transportation
            </label>
            {value.rate_varies && <p className="text-xs text-muted-foreground">It is typed on each order and never kept on a rate card.</p>}
            <label className="mt-1 flex items-center gap-2 text-sm">
              <Checkbox checked={value.payment_no_limit} onCheckedChange={(v) => set("payment_no_limit", v === true)} />
              Payment requests without order value limit, such as recce or rectification
            </label>
            {value.payment_no_limit && <p className="text-xs text-muted-foreground">An order with this line item never shows &ldquo;Over order value&rdquo; on its payment requests.</p>}
          </>
        )}
      </div>
    );

  return (
    <div className="grid gap-2">
      <Label htmlFor={`${idPrefix}-state`}>State {mark}</Label>
      <StateSelect id={`${idPrefix}-state`} value={value.state} onChange={(s) => set("state", s)} />
    </div>
  );
}
