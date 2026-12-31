import { NameText } from "@/components/common/NameText";
import { createFileRoute, Link, useBlocker } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, List, Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth-store";
import { RecceWizard } from "@/components/recce/RecceWizard";
import { RecceFiles } from "@/components/recce/RecceFiles";
import { NewAreaBadge, recceDate } from "@/components/recce/RecceOffice";
import { fetchRecce, measurementNo, type Recce } from "@/api/recces";

export const Route = createFileRoute("/_portal/field/recce_/$id")({
  head: () => ({ meta: [{ title: "Recce — SBD BMS" }] }),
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
        title={r.store_name || "New Recce"}
        crumbs={[{ label: "Recce", to: "/field/recce" }, { label: r.store_name || "Draft" }]}
      />
      <RecceWizard key={r.id} recce={r} />
    </>
  );
}

/** A Recce submitted within this many hours must be shared before the paster leaves its page. */
const MUST_SHARE_HOURS = 12;

/**
 * After submit (owner, 2026-12-12, round 2): the PDF and PPT are made here on tap and shared
 * straight from the page, so the paster never leaves the app. Since 2026-12-13 (owner) the paster
 * reviews the measurements, picks PDF or PPT and shares it here, and cannot leave the page until
 * one is shared or downloaded, so it is not forgotten.
 */
function RecceDone({ recce: r }: { recce: Recce }) {
  const { user } = useAuth();
  const key = `recce-shared-${r.id}`;
  const [shared, setShared] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const [failed, setFailed] = useState(false);
  /** Closed with "leave anyway" after the file would not make. */
  const [skipped, setSkipped] = useState(false);
  const fresh =
    !!r.submitted_at &&
    Date.now() - new Date(r.submitted_at).getTime() < MUST_SHARE_HOURS * 3600_000;
  // Not someone who only installs it.
  const mustShare = fresh && r.can_make && !shared && r.creator.id === user?.id;
  const markShared = () => {
    try {
      localStorage.setItem(key, "1");
    } catch {
      /* private mode: remembered for this visit only */
    }
    setShared(true);
  };
  const blocker = useBlocker({
    shouldBlockFn: () => mustShare,
    enableBeforeUnload: () => mustShare,
    withResolver: true,
  });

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
              {r.store_name}, <NameText>{r.area_name}</NameText> · {r.client_label}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {recceDate(r.submitted_at)} · {r.works.length}{" "}
              {r.works.length === 1 ? "measurement" : "measurements"} · {r.total_sft.toFixed(2)} SFT
              {r.area_is_new && <NewAreaBadge />}
            </div>
          </div>
        </div>

        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Check the measurements
        </h2>
        <ul className="surface-panel divide-y text-sm">
          {r.works.map((w, i) => (
            <li key={w.id} className="flex items-center gap-3 px-3 py-2">
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                {measurementNo(r.recce_no, i)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium"><NameText>{w.media_name}</NameText></div>
                <div className="truncate text-xs text-muted-foreground">
                  {w.placement || "No placement noted"}
                </div>
              </div>
              <div className="text-right text-xs">
                <div className="whitespace-nowrap">
                  H {w.height_in} × W {w.width_in} in × {w.qty}
                </div>
                <div className="font-semibold">{w.sft.toFixed(2)} SFT</div>
              </div>
            </li>
          ))}
        </ul>

        <section
          className={cn(
            "space-y-2 rounded-xl border-2 p-3",
            mustShare
              ? "border-amber-400 bg-amber-50/60 dark:bg-amber-950/20"
              : "border-emerald-300 bg-emerald-50/40 dark:bg-emerald-950/20",
          )}
        >
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            {mustShare ? (
              <>
                <AlertTriangle className="h-4 w-4 text-amber-600" /> Share the report now: pick PDF
                or PPT
              </>
            ) : (
              <>
                <CheckCircle2 className="h-4 w-4 text-emerald-600" /> Report files
              </>
            )}
          </h2>
          {mustShare && (
            <p className="text-xs text-muted-foreground">
              Tap Make PDF or Make PPT, then Share (WhatsApp, Gmail…) or Download. You can leave
              this page after that.
            </p>
          )}
          <RecceFiles recce={r} onShared={markShared} onFailed={() => setFailed(true)} />
        </section>

        <div className="flex flex-col gap-2 sm:flex-row">
          <Link to="/field/recce/new" className={buttonVariants({ className: "h-11 flex-1" })}>
            <Plus className="mr-2 h-4 w-4" /> New Recce
          </Link>
          <Link
            to="/field/recce"
            className={buttonVariants({ variant: "outline", className: "h-11 flex-1" })}
          >
            <List className="mr-2 h-4 w-4" /> All my Recces
          </Link>
        </div>
      </div>

      {/*
        Right after submit, a pop-up the paster cannot close until the PDF or the PPT link is
        shared (owner, 2026-12-14). It closes by itself once one is shared or downloaded.
      */}
      <AlertDialog open={mustShare && !skipped && blocker.status !== "blocked"}>
        <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-600" /> Share the report now
            </AlertDialogTitle>
            <AlertDialogDescription>
              {r.recce_no} is submitted. Share the PDF or the PPT link (WhatsApp, Gmail…) or
              download one. This closes once you do.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <RecceFiles recce={r} onShared={markShared} onFailed={() => setFailed(true)} />
          {failed && (
            <AlertDialogFooter>
              <Button variant="outline" onClick={() => setSkipped(true)}>
                The file will not make: close
              </Button>
            </AlertDialogFooter>
          )}
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={blocker.status === "blocked"}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Share the report first</AlertDialogTitle>
            <AlertDialogDescription>
              Share or download the PDF or PPT of {r.recce_no} before you leave, so the
              store&rsquo;s report is not forgotten.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {failed && (
              <Button variant="outline" onClick={() => blocker.proceed?.()}>
                The file will not make: leave anyway
              </Button>
            )}
            <Button onClick={() => blocker.reset?.()}>Stay and share</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
