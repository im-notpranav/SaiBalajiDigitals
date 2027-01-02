import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Wallet } from "lucide-react";
import { boxesQuery } from "@/api/petty";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { PageHeader } from "@/components/layout/PageHeader";
import { PettyBook, pettySearch } from "@/components/petty/PettyBook";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { inr } from "@/lib/format";

/** Every petty cash box, for Admin, Cost Control and the Accountant (owner, 2027-01-02). Only the Admin changes anything. */
export const Route = createFileRoute("/_portal/petty-cash")({
  head: () => ({ meta: [{ title: "Petty Cash — SBD BMS" }] }),
  validateSearch: pettySearch,
  component: PettyCashPage,
});

function PettyCashPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data, error, refetch } = useQuery(boxesQuery);
  const boxes = data?.boxes ?? [];
  const box = boxes.find((b) => b.id === search.box) ?? boxes[0];
  return (
    <>
      <PageHeader
        title="Petty Cash"
        description="Each executive's box: money received, given out, spent and returned."
        actions={
          box && (
            <div className="grid w-full gap-1 sm:w-72">
              <Label htmlFor="petty-box">Executive</Label>
              {/* Another box starts on its first tab: the entry and the person belong to the one left. */}
              <Select value={String(box.id)} onValueChange={(v) => void navigate({ search: { box: Number(v), from: search.from, to: search.to, view: search.view, tab: search.tab }, replace: true })}>
                <SelectTrigger id="petty-box" className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {boxes.map((b) => <SelectItem key={b.id} value={String(b.id)}>{b.name}{b.is_active ? "" : " (left)"} · {inr(b.balances.cash + b.balances.bank)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )
        }
      />
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : !data ? <LoadingState /> : !box ? (
        <EmptyState icon={Wallet} title="No petty cash yet" description="Add a user with the role Petty Cash Executive; their box shows here." />
      ) : (
        <PettyBook key={box.id} box={box.id} search={search} />
      )}
    </>
  );
}
