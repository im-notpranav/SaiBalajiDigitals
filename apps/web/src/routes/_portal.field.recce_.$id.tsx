import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, List, Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { buttonVariants } from "@/components/ui/button";
import { RecceWizard } from "@/components/recce/RecceWizard";
import { RecceFiles } from "@/components/recce/RecceFiles";
import { NewAreaBadge, recceDate } from "@/components/recce/RecceOffice";
import { fetchRecce, type Recce } from "@/api/recces";

export const Route = createFileRoute("/_portal/field/recce_/$id")({
  head: () => ({ meta: [{ title: "Recce — SBD OMS" }] }),
  component: OpenRecce,
});

/** An unfinished recce opens in the steps; a submitted one shows its PDF and PPT to share. */
function OpenRecce() {
  const { id } = Route.useParams();
  const recce = useQuery({
    queryKey: ["recce", Number(id)],
    queryFn: () => fetchRecce(Number(id)),
    staleTime: Infinity,
  });
  if (recce.isLoading) return <LoadingState />;
  if (recce.error || !recce.data)
    return <ErrorState error={recce.error} onRetry={() => recce.refetch()} />;
  const r = recce.data;
  if (!r.can_edit) return <RecceDone recce={r} />;
  return (
    <>
      <PageHeader
        title={r.store_name || "New recce"}
        crumbs={[{ label: "Recce", to: "/field/recce" }, { label: r.store_name || "Draft" }]}
      />
      <RecceWizard key={r.id} recce={r} />
    </>
  );
}

/**
 * After submit (owner, 2026-12-12, round 2): the PDF and PPT are made here on tap and shared
 * straight from the page, so the paster never leaves the app.
 */
function RecceDone({ recce: r }: { recce: Recce }) {
  return (
    <>
      <PageHeader
        title={r.recce_no ?? "Recce"}
        crumbs={[{ label: "Recce", to: "/field/recce" }, { label: r.recce_no ?? r.store_name }]}
      />
      <div className="mx-auto max-w-3xl space-y-4 pb-24">
        <div className="surface-panel flex items-start gap-3 p-4">
          <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" />
          <div className="min-w-0">
            <div className="font-semibold">
              Submitted as <span className="font-mono">{r.recce_no}</span>
            </div>
            <div className="text-sm text-muted-foreground">
              {r.store_name}, {r.area_name} · {r.client_name}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {recceDate(r.submitted_at)} · {r.works.length} works · {r.total_sft.toFixed(2)} SFT
              {r.area_is_new && <NewAreaBadge />}
            </div>
          </div>
        </div>

        <section className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Report files
          </h2>
          <RecceFiles recce={r} />
        </section>

        <ul className="surface-panel divide-y text-sm">
          {r.works.map((w) => (
            <li key={w.id} className="flex items-center gap-3 px-3 py-2">
              <span className="w-6 font-mono text-xs text-muted-foreground">
                {String(w.seq).padStart(2, "0")}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{w.media_name}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {w.placement || "No placement noted"}
                </div>
              </div>
              <div className="text-right text-xs">
                <div>
                  {w.width_in} × {w.height_in} in × {w.qty}
                </div>
                <div className="font-semibold">{w.sft.toFixed(2)} SFT</div>
              </div>
            </li>
          ))}
        </ul>

        <div className="flex flex-col gap-2 sm:flex-row">
          <Link to="/field/recce/new" className={buttonVariants({ className: "h-11 flex-1" })}>
            <Plus className="mr-2 h-4 w-4" /> New recce
          </Link>
          <Link
            to="/field/recce"
            className={buttonVariants({ variant: "outline", className: "h-11 flex-1" })}
          >
            <List className="mr-2 h-4 w-4" /> All my recces
          </Link>
        </div>
      </div>
    </>
  );
}
