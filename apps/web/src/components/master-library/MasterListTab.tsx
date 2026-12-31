import { NameText } from "@/components/common/NameText";
import { useAddLink, useLinkParam } from "@/hooks/useLinkParam";
import { useTableTools } from "@/components/common/TableTools";
import { lazy, Suspense, useDeferredValue, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, ArrowRightLeft, Link2, Loader2, MoreHorizontal, Pencil, Plus, SearchX, SlidersHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableStateRow, errorText } from "@/components/layout/PageStates";
import { cn } from "@/lib/utils";
import { inr } from "@/lib/format";
import { localityText,
  KIND_LABELS,
  deleteMasterEntry,
  fetchMasterEntries,
  linkClientCsms,
  masterKeys,
  updateMasterEntry,
  type MasterEntry,
  type MasterKind,
  type MissingRate,
} from "@/api/masterLibrary";
import { fetchCosts, type CostItem } from "@/api/registers";
import { EntryDialog } from "./EntryDialog";
import { ReassignDialog } from "./ReassignDialog";
import { MediaUsageDialog } from "./MediaUsage";
import { MissingRates } from "./MissingRates";
import { usageText } from "./names";
import { ArchivedBadge, FilterPill, LocalityBadge, NoBillBadge, ReviewBadge, SearchBox, SkeletonRows } from "./shared";
import { useAuth } from "@/lib/auth-store";
import { fetchMachines } from "@/api/machines";
import { isNamedCsm } from "@/lib/client-owner";
import { rowOpen } from "@/hooks/useRowLink";

const CostDialog = lazy(() => import("@/components/reports/CostDialog").then((m) => ({ default: m.CostDialog })));

export const entriesQuery = (kind: MasterKind) => ({
  queryKey: masterKeys.entries(kind),
  queryFn: () => fetchMasterEntries(kind),
  staleTime: 30_000,
});

const PAGE = 200;

const PLURAL: Record<MasterKind, string> = { CLIENT: "clients", MEDIA: "media names", LOCATION: "locations" };

type SortKey = "az" | "za" | "new" | "old";
const SORTS: { value: SortKey; label: string }[] = [
  { value: "az", label: "Name A to Z" },
  { value: "za", label: "Name Z to A" },
  { value: "new", label: "Newest first" },
  { value: "old", label: "Oldest first" },
];

/** A small labelled drop-down for the filter bar. */
function LibrarySelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <div className="grid gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label} className="h-9 w-48"><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** A line item that should have a rate: not one that varies by job, nor transportation (as utils/master-rates.ts). */
const wantsRate = (e: MasterEntry) => e.is_active && !e.rate_varies && !e.is_transport;

/** The day an entry was added, as YYYY-MM-DD in India, to compare with the date boxes. */
const addedDay = (e: MasterEntry) =>
  e.created_at ? new Date(new Date(e.created_at).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : "";
const addedTime = (e: MasterEntry) => (e.created_at ? new Date(e.created_at).getTime() : 0);

/**
 * One list of the Master Library. The whole list is loaded once and filtered on screen, so
 * search and the Active / Archived switch answer at once.
 */
export function MasterListTab({ kind, missing, onMissing }: {
  kind: MasterKind;
  /** Line items: only those without this rate, each with a box to type it (Super Admin). */
  missing?: MissingRate;
  onMissing?: (which: MissingRate | undefined) => void;
}) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "active" | "archived">("active");
  const [reviewOnly, setReviewOnly] = useState(false);
  const [sort, setSort] = useState<SortKey>("az");
  const [csmFilter, setCsmFilter] = useState("all");
  /** Clients: Bill, or No Bill, whose orders go straight to Payments (owner, 2026-12-29). */
  const [billFilter, setBillFilter] = useState("all");
  const [machineFilter, setMachineFilter] = useState("all");
  const [rateFilter, setRateFilter] = useState("all");
  const [onHoldOnly, setOnHoldOnly] = useState(false);
  const [noContactOnly, setNoContactOnly] = useState(false);
  const [missingOnly, setMissingOnly] = useState(false);
  const [needsCsmOnly, setNeedsCsmOnly] = useState(false);
  const [noCodeOnly, setNoCodeOnly] = useState(false);
  /** Clients with no short name show their full one everywhere (owner, 2026-12-25). */
  const [noShortOnly, setNoShortOnly] = useState(false);
  const [addedFrom, setAddedFrom] = useState("");
  const [addedTo, setAddedTo] = useState("");
  const moreFilters = sort !== "az" || csmFilter !== "all" || billFilter !== "all" || machineFilter !== "all" || rateFilter !== "all" || onHoldOnly || noContactOnly || missingOnly || needsCsmOnly || noCodeOnly || noShortOnly || !!addedFrom || !!addedTo;
  // Folded away until asked for: most visits only search.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const clearFilters = () => {
    setSort("az"); setCsmFilter("all"); setBillFilter("all"); setMachineFilter("all"); setRateFilter("all");
    setOnHoldOnly(false); setNoContactOnly(false); setMissingOnly(false); setNeedsCsmOnly(false); setNoCodeOnly(false); setNoShortOnly(false); setAddedFrom(""); setAddedTo("");
  };
  const [editing, setEditing] = useState<MasterEntry | null>(null);
  const [adding, setAdding] = useState(false);
  /** The line item whose orders are shown, for an admin who cannot edit it. */
  const [looking, setLooking] = useState<MasterEntry | null>(null);
  const { data, isPending, error, refetch } = useQuery(entriesQuery(kind));
  // Only the super admin changes the lists; other admins look and approve requests.
  const canEdit = !!useAuth().user?.is_super_admin;
  useLinkParam("find", setQ);
  useAddLink(kind.toLowerCase(), canEdit, () => setAdding(true));
  const { data: machineData } = useQuery({ queryKey: ["machines"], queryFn: fetchMachines, enabled: kind === "MEDIA", staleTime: 60_000 });
  const machineName = useMemo(() => new Map((machineData?.machines ?? []).map((m) => [m.id, m.name])), [machineData]);
  // What each line item costs to make: the Super Admin's alone (owner, 2026-12-28 and 29).
  const seesCost = kind === "MEDIA" && canEdit;
  const { data: costData } = useQuery({ queryKey: ["production-costs"], queryFn: fetchCosts, enabled: seesCost, gcTime: 0 });
  const costs = useMemo(() => new Map((costData?.items ?? []).map((i) => [i.id, i])), [costData]);
  const [costing, setCosting] = useState<CostItem | null>(null);
  /** "CNC + UV Machine": every machine a line item is made on. */
  const machinesOf = (e: MasterEntry) => (e.default_machine_ids ?? []).map((id) => machineName.get(id)).filter(Boolean).join(" + ");
  const search = useDeferredValue(q.trim().toLowerCase());
  // Long lists draw in pages, so typing in the search box stays quick on a phone.
  const [limit, setLimit] = useState(PAGE);
  const [filterKey, setFilterKey] = useState("");
  const key = `${search}|${show}|${reviewOnly}|${sort}|${csmFilter}|${billFilter}|${machineFilter}|${rateFilter}|${onHoldOnly}|${noContactOnly}|${missingOnly}|${needsCsmOnly}|${noCodeOnly}|${noShortOnly}|${addedFrom}|${addedTo}`;
  if (key !== filterKey) {
    setFilterKey(key);
    setLimit(PAGE);
  }

  // Cash customers are in a list of their own (owner, 2026-12-29).
  const all = useMemo(() => (data?.entries ?? []).filter((e) => !e.is_cash), [data]);
  const counts = useMemo(
    () => ({
      active: all.filter((e) => e.is_active).length,
      archived: all.filter((e) => !e.is_active).length,
      review: all.filter((e) => e.is_active && e.needs_confirmation).length,
      unlinked: all.filter((e) => e.is_active && !e.csm_shown && isNamedCsm(e.csm_name)).length,
      onHold: all.filter((e) => e.is_active && e.on_hold).length,
      noContact: all.filter((e) => e.is_active && !e.contact_person && !e.contact_number && !e.email).length,
      noCode: all.filter((e) => e.is_active && !e.code).length,
      noShort: all.filter((e) => e.is_active && !e.short_name?.trim()).length,
      missing: all.filter((e) => e.is_active && (e.details_missing?.length ?? 0) > 0).length,
      needsCsm: all.filter((e) => e.is_active && e.needs_csm).length,
      noStandard: all.filter((e) => wantsRate(e) && e.standard_rate == null).length,
    }),
    [all],
  );
  // The CSMs and machines that appear in this list, for the drop-downs.
  const csmChoices = useMemo(() => {
    const seen = new Map<number, string>();
    for (const e of all) for (const c of (e.branch_csms ?? []).flatMap((r) => [r.csm, r.backup])) if (c) seen.set(c.id, c.name);
    return [...seen].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => ({ value: String(id), label: name }));
  }, [all]);
  const machineChoices = useMemo(() => [...machineName].map(([id, name]) => ({ value: String(id), label: name })), [machineName]);
  const listed = useMemo(
    () =>
      all.filter(
        (e) =>
          (show === "all" || e.is_active === (show === "active")) &&
          (!reviewOnly || e.needs_confirmation) &&
          (!search || `${e.name} ${e.code ?? ""} ${e.district ?? ""} ${e.short_name ?? ""} ${e.contact_person ?? ""} ${e.state ?? ""} ${e.csm_shown ?? ""} ${(e.branch_csms ?? []).map((r) => r.backup?.name ?? "").join(" ")}`.toLowerCase().includes(search)) &&
          // The client's CSM: owner or backup; "open" means no owner at all.
          (csmFilter === "all" || (csmFilter === "open" ? !e.csm_shown : !!e.branch_csms?.some((r) => r.csm_user_id === Number(csmFilter) || r.backup_csm_user_id === Number(csmFilter)))) &&
          (billFilter === "all" || !!e.no_bill === (billFilter === "no")) &&
          (!onHoldOnly || !!e.on_hold) &&
          (!noContactOnly || (!e.contact_person && !e.contact_number && !e.email)) &&
          (!missingOnly || (e.details_missing?.length ?? 0) > 0) &&
          (!needsCsmOnly || !!e.needs_csm) &&
          (!noCodeOnly || !e.code) &&
          (!noShortOnly || !e.short_name?.trim()) &&
          (machineFilter === "all" || (machineFilter === "none" ? !e.default_machine_ids?.length : !!e.default_machine_ids?.includes(Number(machineFilter)))) &&
          (rateFilter === "all" || (rateFilter === "yes" ? (e.rate_cards ?? 0) > 0 : (e.rate_cards ?? 0) === 0)) &&
          (!addedFrom || addedDay(e) >= addedFrom) &&
          (!addedTo || addedDay(e) <= addedTo),
      ).sort((a, b) =>
        sort === "za" ? b.name.localeCompare(a.name) : sort === "new" ? addedTime(b) - addedTime(a) : sort === "old" ? addedTime(a) - addedTime(b) : a.name.localeCompare(b.name),
      ),
    [all, show, reviewOnly, search, csmFilter, billFilter, onHoldOnly, noContactOnly, missingOnly, needsCsmOnly, noCodeOnly, noShortOnly, machineFilter, rateFilter, addedFrom, addedTo, sort],
  );
  const t = useTableTools(listed, {
    Name: (e) => e.name,
    Code: (e) => e.code ?? "",
    CSM: (e) => e.csm_shown ?? (e.is_house ? "Any CSM (house)" : "Needs a CSM"),
    Contact: (e) => e.contact_person ?? "",
    "Default machines": (e) => machinesOf(e),
    "HSN code": (e) => e.hsn_code ?? "",
    "Minimum rate": { number: (e) => (e.rate_varies || e.standard_rate == null ? null : Number(e.standard_rate)), unit: "₹" },
    "Production cost": { number: (e) => costs.get(e.id)?.now?.rate ?? null, unit: "₹" },
    "Base City / Out of Base City": (e) => (e.needs_confirmation ? "Needs review" : localityText(e)),
    District: (e) => e.district ?? "",
    State: (e) => e.state ?? "",
    "Used on": { number: (e) => e.usage },
  });
  const rows = t.rows;

  const link = useMutation({
    mutationFn: linkClientCsms,
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: masterKeys.entries(kind) });
      const missed = r.unmatched.reduce((n, u) => n + u.clients, 0);
      toast.success(`${r.linked} client${r.linked === 1 ? "" : "s"} linked to their CSM`, {
        description: missed
          ? `${missed} still match no active CSM: ${r.unmatched.slice(0, 5).map((u) => `"${u.name}"`).join(", ")}${r.unmatched.length > 5 ? " and more" : ""}. Pick their CSM by hand.`
          : undefined,
      });
    },
    onError: (err) => toast.error(errorText(err)),
  });

  // Archive and restore show at once; the list goes back if the server says no.
  const toggle = useMutation({
    mutationFn: (e: MasterEntry) => updateMasterEntry(kind, e.id, { is_active: !e.is_active }),
    onMutate: async (e) => {
      await qc.cancelQueries({ queryKey: masterKeys.entries(kind) });
      const before = qc.getQueryData<{ entries: MasterEntry[] }>(masterKeys.entries(kind));
      qc.setQueryData<{ entries: MasterEntry[] }>(masterKeys.entries(kind), (old) =>
        old ? { entries: old.entries.map((x) => (x.id === e.id ? { ...x, is_active: !e.is_active } : x)) } : old,
      );
      return { before };
    },
    onError: (err, _e, ctx) => {
      if (ctx?.before) qc.setQueryData(masterKeys.entries(kind), ctx.before);
      toast.error(errorText(err, "Could not change it"));
    },
    onSuccess: (_res, e) => {
      toast.success(e.is_active ? `Archived "${e.name}"` : `Restored "${e.name}"`, {
        description: e.is_active ? "It stays on old orders but leaves the pick-lists." : undefined,
        action: { label: "Undo", onClick: () => toggle.mutate({ ...e, is_active: !e.is_active }) },
      });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: masterKeys.all }),
  });

  /** A wrong line item whose orders move to the correct one (2026-12-28). */
  const [reassigning, setReassigning] = useState<MasterEntry | null>(null);
  /** The line item in the delete box, and why the server would not delete it. */
  const [deleting, setDeleting] = useState<MasterEntry | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (e: MasterEntry) => deleteMasterEntry(kind === "CLIENT" ? "CLIENT" : "MEDIA", e.id),
    onSuccess: (res, e) => {
      qc.setQueryData<{ entries: MasterEntry[] }>(masterKeys.entries(kind), (old) => (old ? { entries: old.entries.filter((x) => x.id !== e.id) } : old));
      qc.invalidateQueries({ queryKey: masterKeys.all });
      if (kind === "CLIENT") for (const k of ["client-short-names", "rate-card-clients", "rate-cards"]) void qc.invalidateQueries({ queryKey: [k] });
      toast.success(`Deleted "${e.name}"`, { description: res.rate_cards ? `Its ${res.rate_cards} rate card entr${res.rate_cards === 1 ? "y" : "ies"} went with it.` : undefined });
      setDeleting(null);
    },
    onError: (err) => setRefusal(errorText(err, "Could not delete it")),
  });

  const isLocation = kind === "LOCATION";
  const isClient = kind === "CLIENT";
  const isMedia = kind === "MEDIA";
  const cols = seesCost ? 7 : 6;

  if (isMedia && missing && canEdit) return <MissingRates key={missing} which={missing} onClose={() => onMissing?.(undefined)} />;

  return (
    <>
      {isLocation && counts.review > 0 && !reviewOnly && (
        <div className="mb-3 flex flex-col gap-2 rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <span>
            {counts.review} location{counts.review === 1 ? "" : "s"} came from old orders and need{counts.review === 1 ? "s" : ""} Base City or Out of Base City checked.
          </span>
          <Button size="sm" variant="outline" className="rounded-xl" onClick={() => { setShow("active"); setReviewOnly(true); }}>
            Show them
          </Button>
        </div>
      )}

      <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <SearchBox value={q} onChange={setQ} placeholder={`Search ${PLURAL[kind]}`} />
        <div className="flex flex-wrap items-center gap-1.5">
          {/* With nothing archived, every name is active and there is nothing to choose. */}
          {(counts.archived > 0 || show !== "active") && (
          <>
          <FilterPill active={show === "all"} onClick={() => { setShow("all"); setReviewOnly(false); }} count={data ? all.length : undefined}>All</FilterPill>
          <FilterPill active={show === "active"} onClick={() => setShow("active")} count={data ? counts.active : undefined}>Active</FilterPill>
          <FilterPill active={show === "archived"} onClick={() => { setShow("archived"); setReviewOnly(false); }} count={data ? counts.archived : undefined}>
            Archived
          </FilterPill>
          </>
          )}
          {isLocation && (
            <FilterPill tone="warning" active={reviewOnly} onClick={() => { setReviewOnly((v) => !v); setShow("active"); }} count={data ? counts.review : undefined}>
              Needs review
            </FilterPill>
          )}
        </div>
        <Button variant="outline" className={cn("rounded-xl", moreFilters && "border-primary text-primary")} aria-expanded={filtersOpen} onClick={() => setFiltersOpen((v) => !v)}>
          <SlidersHorizontal className="mr-1.5 h-4 w-4" aria-hidden /> {moreFilters ? "Filters on" : "Filters"}
        </Button>
        {canEdit && isClient && counts.unlinked > 0 && (
          <Button variant="outline" className="rounded-xl sm:ml-auto" onClick={() => link.mutate()} disabled={link.isPending} title="Match the CSM names from the client sheet to CSM users">
            <Link2 className="mr-1.5 h-4 w-4" /> Link {counts.unlinked} CSM name{counts.unlinked === 1 ? "" : "s"}
          </Button>
        )}
        {canEdit && (
          <Button className={cn("rounded-xl", !(isClient && counts.unlinked > 0) && "sm:ml-auto")} onClick={() => setAdding(true)} disabled={isPending}>
            <Plus className="mr-1.5 h-4 w-4" /> Add {KIND_LABELS[kind].toLowerCase()}
          </Button>
        )}
      </div>


      {/* More ways to narrow the list (3.3): sort, owner, hold, gaps, machine, rate card, date added. */}
      {filtersOpen && (
      <div className="surface-panel mb-3 flex flex-wrap items-end gap-2 p-3">
        <LibrarySelect label="Sort" value={sort} onChange={(v) => setSort(v as SortKey)} options={SORTS} />
        {isClient && (
          <LibrarySelect
            label="CSM"
            value={csmFilter}
            onChange={setCsmFilter}
            options={[{ value: "all", label: "Every CSM" }, { value: "open", label: "Open to all CSMs" }, ...csmChoices]}
          />
        )}
        {isClient && (
          <LibrarySelect
            label="Billing"
            value={billFilter}
            onChange={setBillFilter}
            options={[{ value: "all", label: "Bill and No Bill" }, { value: "yes", label: "Bill" }, { value: "no", label: "No Bill" }]}
          />
        )}
        {isMedia && (
          <LibrarySelect
            label="Machine"
            value={machineFilter}
            onChange={setMachineFilter}
            options={[{ value: "all", label: "Every machine" }, { value: "none", label: "No default machine" }, ...machineChoices]}
          />
        )}
        {isMedia && (
          <LibrarySelect
            label="Rate card"
            value={rateFilter}
            onChange={setRateFilter}
            options={[{ value: "all", label: "Any" }, { value: "yes", label: "Has a rate card" }, { value: "no", label: "No rate card" }]}
          />
        )}
        <div className="grid gap-1">
          <Label htmlFor={`${kind}-from`} className="text-xs text-muted-foreground">Added from</Label>
          <Input id={`${kind}-from`} type="date" value={addedFrom} max={addedTo || undefined} onChange={(e) => setAddedFrom(e.target.value)} className="h-9 w-40" />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${kind}-to`} className="text-xs text-muted-foreground">Added to</Label>
          <Input id={`${kind}-to`} type="date" value={addedTo} min={addedFrom || undefined} onChange={(e) => setAddedTo(e.target.value)} className="h-9 w-40" />
        </div>
        {isClient && (
          <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
            <FilterPill tone="warning" active={onHoldOnly} onClick={() => setOnHoldOnly((v) => !v)} count={data ? counts.onHold : undefined}>On hold</FilterPill>
            <FilterPill active={noContactOnly} onClick={() => setNoContactOnly((v) => !v)} count={data ? counts.noContact : undefined}>No contact</FilterPill>
            <FilterPill active={noCodeOnly} onClick={() => setNoCodeOnly((v) => !v)} count={data ? counts.noCode : undefined}>No code</FilterPill>
            <FilterPill tone="warning" active={noShortOnly} onClick={() => setNoShortOnly((v) => !v)} count={data ? counts.noShort : undefined}>No short name</FilterPill>
            <FilterPill active={missingOnly} onClick={() => setMissingOnly((v) => !v)} count={data ? counts.missing : undefined}>Details missing</FilterPill>
            <FilterPill tone="warning" active={needsCsmOnly} onClick={() => setNeedsCsmOnly((v) => !v)} count={data ? counts.needsCsm : undefined}>Needs a CSM</FilterPill>
          </div>
        )}
        {seesCost && onMissing && (
          <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
            <FilterPill tone="warning" active={false} onClick={() => onMissing("standard")} count={data ? counts.noStandard : undefined}>No minimum rate</FilterPill>
            <FilterPill tone="warning" active={false} onClick={() => onMissing("production")} count={data && costData ? all.filter((e) => wantsRate(e) && !costs.get(e.id)?.now).length : undefined}>No production cost</FilterPill>
          </div>
        )}
        {moreFilters && (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={clearFilters}>
            Clear filters
          </Button>
        )}
      </div>
      )}
      <div className="mb-2 flex min-h-5 items-center gap-2 text-xs text-muted-foreground">
        <span aria-live="polite">{data ? `${rows.length} shown` : ""}</span>
        {t.clearFilters}
      </div>

      <div className="surface-panel overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead>Name{t.filter("Name")}</TableHead>
              {isClient && <TableHead className="hidden sm:table-cell">Code{t.filter("Code")}</TableHead>}
              {isClient && <TableHead className="hidden md:table-cell">CSM{t.filter("CSM")}</TableHead>}
              {isClient && <TableHead className="hidden md:table-cell">Contact{t.filter("Contact")}</TableHead>}
              {isMedia && <TableHead className="hidden sm:table-cell">Default machines{t.filter("Default machines")}</TableHead>}
              {isMedia && <TableHead className="hidden sm:table-cell">HSN code{t.filter("HSN code")}</TableHead>}
              {isMedia && <TableHead className="hidden text-right sm:table-cell">{canEdit ? <>Minimum rate{t.filter("Minimum rate")}</> : "Rate rules"}</TableHead>}
              {seesCost && <TableHead className="hidden text-right sm:table-cell">Production cost{t.filter("Production cost")}</TableHead>}
              {isLocation && <TableHead className="hidden sm:table-cell">Base City / Out of Base City{t.filter("Base City / Out of Base City")}</TableHead>}
              {isLocation && <TableHead className="hidden md:table-cell">District{t.filter("District")}</TableHead>}
              {isLocation && <TableHead className="hidden md:table-cell">State{t.filter("State")}</TableHead>}
              <TableHead className="hidden sm:table-cell">Used on{t.filter("Used on")}</TableHead>
              <TableHead className="w-px text-right"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isPending ? (
              <SkeletonRows cols={cols} />
            ) : error ? (
              <TableStateRow colSpan={cols} error={error} onRetry={() => refetch()} />
            ) : rows.length === 0 ? (
              <TableStateRow
                colSpan={cols}
                empty={
                  search
                    ? { icon: SearchX, title: "Nothing matches", description: `No ${show === "all" ? "" : `${show} `}${PLURAL[kind]} match "${q.trim()}".` }
                    : { title: show === "archived" ? "Nothing archived" : reviewOnly ? "All reviewed" : `No ${PLURAL[kind]} yet`, description: show !== "archived" && !reviewOnly ? "Add one, or import a sheet." : undefined }
                }
              />
            ) : (
              rows.slice(0, limit).map((e) => (
                <TableRow key={e.id} {...(canEdit ? rowOpen(() => setEditing(e)) : isMedia ? rowOpen(() => setLooking(e)) : { className: cn(!e.is_active && "text-muted-foreground") })}>
                  <TableCell className="py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <NameText className="font-medium text-foreground">{e.name}</NameText>
                      {isLocation && e.needs_confirmation && e.is_active && <ReviewBadge />}
                      {!e.is_active && <ArchivedBadge />}
                      {isClient && e.no_bill && <NoBillBadge />}
                      {isClient && e.is_active && e.on_hold && (
                        <span className="rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning" title="New orders are stopped: an open order or an unpaid bill is past its limit.">
                          On hold
                        </span>
                      )}
                    </div>
                    {/* On a phone the other columns fold under the name. */}
                    <div className="mt-0.5 text-xs text-muted-foreground sm:hidden">
                      {[isClient ? e.code : null, isLocation && !e.needs_confirmation && e.locality ? localityText(e) : null, usageText(kind, e)]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </TableCell>
                  {isClient && (
                    <TableCell className="hidden font-mono text-xs sm:table-cell">{e.code || <span className="text-muted-foreground">—</span>}
                      {e.line_po && <div className="mt-0.5 whitespace-nowrap font-sans text-primary" title="Its orders take a PO on each line item">Line PO</div>}
                    </TableCell>
                  )}
                  {isClient && (
                    <TableCell className="hidden text-xs md:table-cell">
                      {e.csm_shown ? (
                        <>
                          <div>{e.csm_shown}</div>
                          {e.branch_csms?.some((r) => r.backup) && <div className="text-muted-foreground">Backup: {e.branch_csms.flatMap((r) => (r.backup ? [r.backup.name] : [])).join(", ")}</div>}
                        </>
                      ) : isNamedCsm(e.csm_name) ? (
                        <span className="text-warning" title="This name from the client sheet matches no active CSM, so any CSM can open orders.">{e.csm_name}?</span>
                      ) : e.is_house ? (
                        <span className="text-muted-foreground" title="A Sai Balaji Digitals company: every CSM may open its orders, and the admin keeps its rate card.">Any CSM (house)</span>
                      ) : (
                        <span className="text-warning" title="No CSM: any CSM may open its orders, but its rate card stays the admin's until a CSM is assigned.">Needs a CSM</span>
                      )}
                    </TableCell>
                  )}
                  {isClient && (
                    <TableCell className="hidden text-xs md:table-cell">
                      {e.contact_person || e.contact_number || e.email ? (
                        <>
                          <div><NameText>{e.short_name}</NameText>{e.short_name && e.contact_person ? " · " : ""}{e.contact_person || (e.short_name ? "" : "—")}</div>
                          <div className="as-typed text-muted-foreground">{[e.contact_number, e.email].filter(Boolean).join(" · ")}</div>
                        </>
                      ) : (
                        <span className="text-muted-foreground">{e.short_name ? <NameText>{e.short_name}</NameText> : "—"}</span>
                      )}
                    </TableCell>
                  )}
                  {isMedia && (
                    <TableCell className="hidden sm:table-cell">
                      {machinesOf(e) || <span className="text-muted-foreground">—</span>}
                    </TableCell>
                  )}
                  {isMedia && <TableCell className="hidden font-mono text-xs sm:table-cell">{e.hsn_code || <span className="text-muted-foreground">—</span>}</TableCell>}
                  {isMedia && (
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">
                      {e.rate_varies ? <span className="text-xs text-muted-foreground">Varies by job</span> : e.standard_rate != null ? <>{inr(e.standard_rate)}<span className="text-xs text-muted-foreground"> / {e.per_piece ? "piece" : "sft"}</span></> : canEdit || !e.payment_no_limit ? <span className="text-muted-foreground">—</span> : null}
                      {e.payment_no_limit && <div className="text-xs text-muted-foreground">No payment limit</div>}
                    </TableCell>
                  )}
                  {seesCost && (
                    <TableCell className="hidden whitespace-nowrap py-1.5 text-right tabular-nums sm:table-cell">
                      {costs.has(e.id) ? (
                        <Button variant="outline" size="sm" onClick={() => setCosting(costs.get(e.id)!)} aria-label={`Production cost of ${e.name}`}>
                          {costs.get(e.id)!.now ? <>{inr(costs.get(e.id)!.now!.rate)}<span className="ml-1 text-xs text-muted-foreground">/ {costs.get(e.id)!.now!.per_piece ? "piece" : "sft"}</span></> : "Add cost"}
                          <Pencil className="ml-1.5 h-3.5 w-3.5" aria-hidden />
                        </Button>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  )}
                  {isLocation && (
                    <TableCell className="hidden sm:table-cell"><LocalityBadge locality={e.locality} code={e.base_code} review={e.needs_confirmation} /></TableCell>
                  )}
                  {isLocation && <TableCell className="hidden md:table-cell">{e.district || <span className="text-muted-foreground">—</span>}</TableCell>}
                  {isLocation && <TableCell className="hidden md:table-cell">{e.state ? <span className="as-typed">{e.state}</span> : <span className="text-muted-foreground">—</span>}</TableCell>}
                  <TableCell className={cn("hidden whitespace-nowrap tabular-nums sm:table-cell", !e.usage && "text-muted-foreground")}>{usageText(kind, e)}</TableCell>
                  <TableCell className="whitespace-nowrap py-1.5 text-right">
                    {canEdit && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="sm" className="px-2" aria-label={`More for ${e.name}`}>
                            <MoreHorizontal className="h-4 w-4" aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setEditing(e)}>
                            <Pencil className="h-4 w-4" aria-hidden /> Edit
                          </DropdownMenuItem>
                          {isMedia && (
                            <DropdownMenuItem onSelect={() => setReassigning(e)}>
                              <ArrowRightLeft className="h-4 w-4" aria-hidden /> Move its orders to the correct line item
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem onSelect={() => toggle.mutate(e)}>
                            {e.is_active ? <Archive className="h-4 w-4" aria-hidden /> : <ArchiveRestore className="h-4 w-4" aria-hidden />}
                            {e.is_active ? "Archive" : "Restore"}
                          </DropdownMenuItem>
                          {(isClient || (isMedia && !e.is_transport)) && (
                            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => { setRefusal(null); setDeleting(e); }}>
                              <Trash2 className="h-4 w-4" aria-hidden /> Delete
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      {data && rows.length > 0 && (
        <div className="mt-2 flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
          <span>
            Showing {Math.min(limit, rows.length).toLocaleString("en-IN")} of {rows.length.toLocaleString("en-IN")}
          </span>
          {rows.length > limit && (
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setLimit((n) => n + PAGE * 5)}>
              Show more
            </Button>
          )}
        </div>
      )}

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && !remove.isPending && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{refusal ? "Not deleted" : `Delete "${deleting?.name}"?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {refusal ??
                (isClient
                  ? "The client and its rate cards are removed for good. This cannot be undone. A client with an order, bill, quotation, Recce, lead, request or login cannot be deleted."
                  : "It is removed from Master Library for good. This cannot be undone. A line item used on an order, quotation, rate card or Recce cannot be deleted.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>{refusal ? "Close" : "Cancel"}</AlertDialogCancel>
            {!refusal ? (
              <Button variant="destructive" disabled={remove.isPending} onClick={() => deleting && remove.mutate(deleting)}>
                {remove.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Delete
              </Button>
            ) : deleting?.is_active ? (
              <Button onClick={() => { toggle.mutate(deleting); setDeleting(null); }}>
                <Archive className="mr-1.5 h-4 w-4" /> Archive instead
              </Button>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <MediaUsageDialog entry={looking} onClose={() => setLooking(null)} />
      <ReassignDialog entry={reassigning} entries={all} onClose={() => setReassigning(null)} />

      {costing && (
        <Suspense fallback={null}>
          <CostDialog item={costs.get(costing.id) ?? costing} onClose={() => setCosting(null)} />
        </Suspense>
      )}

      <EntryDialog
        kind={kind}
        open={adding || !!editing}
        entry={editing}
        entries={data?.entries ?? all}
        onClose={() => { setAdding(false); setEditing(null); }}
      />
    </>
  );
}
