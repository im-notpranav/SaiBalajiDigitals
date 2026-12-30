import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useOpenBranches } from "@/api/branches";
import type { Locality } from "@/api/masterLibrary";

export type Place = { locality: Locality | ""; base_branch_id: number | null };

/**
 * Base City or Out of Base City. With more than one branch open, Base City is picked for one of
 * them: the branch whose team reaches the place without travelling (owner, 2026-12-29).
 */
export function LocalitySelect({ value, onChange }: { value: Place; onChange: (p: Place) => void }) {
  const branches = useOpenBranches();
  const several = branches.length > 1;
  const known = branches.some((b) => b.id === value.base_branch_id);
  const shown = value.locality === "LOCAL" && several && known ? `LOCAL:${value.base_branch_id}` : value.locality;
  return (
    <Select
      value={shown}
      onValueChange={(v) => {
        const [locality, id] = v.split(":");
        onChange({ locality: locality as Locality, base_branch_id: id ? Number(id) : null });
      }}
    >
      <SelectTrigger aria-label="Base City or Out of Base City"><SelectValue placeholder="Pick one" /></SelectTrigger>
      <SelectContent>
        {several && branches.map((b) => <SelectItem key={b.id} value={`LOCAL:${b.id}`}>Base City of {b.name}</SelectItem>)}
        {/* A request names no branch: it is the asker's. */}
        {(!several || shown === "LOCAL") && <SelectItem value="LOCAL">Base City</SelectItem>}
        <SelectItem value="NON_LOCAL">Out of Base City{several ? " of every branch" : ""}</SelectItem>
      </SelectContent>
    </Select>
  );
}
