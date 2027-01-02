import { Search, X } from "lucide-react";
import type { RegisterQuery } from "@/api/registers";
import type { TargetBasis, TargetRow } from "@/api/csmTargets";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * What the Admin narrows the targets by (owner, 2027-01-02): a search, the CSM, the branch, what the
 * target is counted in, reached or not, and the decision. The Excel file takes the same filters.
 */
export interface TargetFilter {
  q: string;
  csm: string;
  branch: string;
  basis: "" | TargetBasis;
  reached: "" | "yes" | "no";
  decision: "" | Decision;
}
type Decision = "BELOW" | "OPEN" | "AGAIN" | "ELIGIBLE" | "NOT_ELIGIBLE" | "PAID";
export const NO_FILTER: TargetFilter = { q: "", csm: "", branch: "", basis: "", reached: "", decision: "" };
export const isFiltered = (f: TargetFilter) => Object.values(f).some((v) => v.trim());

const BASES: [TargetBasis, string][] = [["SALARY", "Salary times"], ["AMOUNT", "Typed amount"], ["ORDERS", "Number of orders"]];
const DECISIONS: [Decision, string][] = [["BELOW", "Below target"], ["OPEN", "Not decided"], ["AGAIN", "Decide again"], ["ELIGIBLE", "Eligible"], ["NOT_ELIGIBLE", "Not eligible"], ["PAID", "Paid"]];

/** Where a month's decision stands. Nothing above the rupee target leaves nothing to decide. */
function decisionOf(r: TargetRow): Decision | null {
  const s = r.incentive.state;
  if (r.target === null) return null;
  if (s === "ELIGIBLE") return r.incentive.changed ? "AGAIN" : s;
  return s === "PAID" || s === "NOT_ELIGIBLE" ? s : r.excess > 0 ? "OPEN" : "BELOW";
}

/** The same rule as the Excel file's, in services/csm-targets.ts of the API. */
export const matchesTarget = (r: TargetRow, f: TargetFilter) =>
  `${r.name} ${r.branch?.name ?? ""}`.toLowerCase().includes(f.q.trim().toLowerCase()) &&
  (!f.csm || String(r.user_id) === f.csm) &&
  (!f.branch || String(r.branch?.id) === f.branch) &&
  (!f.basis || r.basis === f.basis) &&
  (!f.reached || (r.target !== null && r.reached === (f.reached === "yes"))) &&
  (!f.decision || decisionOf(r) === f.decision);

/** The filters as the download takes them. */
export const filterQuery = (f: TargetFilter): RegisterQuery => ({
  q: f.q.trim() || undefined, csm: Number(f.csm) || undefined, branch: Number(f.branch) || undefined, basis: f.basis || undefined, reached: f.reached || undefined, decision: f.decision || undefined,
});

const byName = (a: [string, string], b: [string, string]) => a[1].localeCompare(b[1]);

export function TargetFilters({ value: f, onChange, rows }: { value: TargetFilter; onChange: (f: TargetFilter) => void; rows: TargetRow[] }) {
  const people = [...new Map(rows.flatMap((r): [string, string][] => (r.user_id ? [[String(r.user_id), r.name]] : [])))].sort(byName);
  const branches = [...new Map(rows.flatMap((r): [string, string][] => (r.branch ? [[String(r.branch.id), r.branch.name]] : [])))].sort(byName);
  const pick = (key: keyof TargetFilter, label: string, every: string, options: [string, string][]) => (
    <select aria-label={label} value={f[key]} onChange={(e) => onChange({ ...f, [key]: e.target.value })} className="h-10 w-full min-w-0 rounded-md border bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-auto">
      <option value="">{every}</option>
      {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>
  );
  return (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center" role="group" aria-label="Filters">
      <div className="relative col-span-2 sm:w-56">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input value={f.q} onChange={(e) => onChange({ ...f, q: e.target.value })} aria-label="Search CSMs and branches" placeholder="CSM or branch" className="pl-9" />
      </div>
      {pick("csm", "CSM", "All CSMs", people)}
      {(branches.length > 1 || f.branch) && pick("branch", "Branch", "All branches", branches)}
      {pick("basis", "Target by", "Any target", BASES)}
      {pick("reached", "Reached", "Reached or not", [["yes", "Reached"], ["no", "Not reached"]])}
      {pick("decision", "Decision", "Any decision", DECISIONS)}
      {isFiltered(f) && <Button type="button" variant="ghost" className="justify-self-start" onClick={() => onChange(NO_FILTER)}><X aria-hidden /> Clear filters</Button>}
    </div>
  );
}
