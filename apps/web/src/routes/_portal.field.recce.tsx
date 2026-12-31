import { NameText } from "@/components/common/NameText";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CallLink, MapLink } from "@/components/common/ContactLinks";
import { DueDate } from "@/components/recce/RecceTaskBits";
import { RecceStatusBadge } from "@/components/recce/RecceOffice";
import { deleteRecce, fetchRecces, type RecceRow } from "@/api/recces";
import { friendlyError } from "@/lib/friendly-error";

export const Route = createFileRoute("/_portal/field/recce")({
  head: () => ({ meta: [{ title: "Recce & Details — SBD BMS" }] }),
  component: FieldRecces,
});

/**
 * A paster's recces: unfinished ones to carry on with, submitted ones to open for the PDF and
 * PPT (made on tap, for 60 days after submit).
 */
function FieldRecces() {
  const qc = useQueryClient();
  const [removing, setRemoving] = useState<RecceRow | null>(null);
  const list = useQuery({
    queryKey: ["recces", "mine"],
    queryFn: () => fetchRecces({ page_size: 100 }),
  });
  const del = useMutation({
    mutationFn: (id: number) => deleteRecce(id),
    onSuccess: () => {
      setRemoving(null);
      qc.invalidateQueries({ queryKey: ["recces"] });
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const rows = list.data?.recces ?? [];
  const drafts = rows.filter((r) => r.status === "DRAFT");
  const done = rows.filter((r) => r.status !== "DRAFT");

  return (
    <>
      <PageHeader
        title="Recce & Details"
        description="Survey a store: details, photos and the boards to put up. Photos are kept for 60 days after submit."
        crumbs={[{ label: "My Work", to: "/field/dashboard" }, { label: "Recce & Details" }]}
        actions={
          <Link
            to="/field/recce/new"
            className={buttonVariants({ className: "h-11 w-full sm:h-10 sm:w-auto" })}
          >
            <Plus className="mr-2 h-4 w-4" /> New Recce
          </Link>
        }
      />
      {list.isLoading ? (
        <LoadingState />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : (
        <div className="mx-auto max-w-3xl space-y-6">
          {drafts.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Not submitted yet
              </h2>
              {drafts.map((r) => (
                <div key={r.id} className="surface-panel flex flex-wrap items-center gap-2 p-3">
                  <Link
                    to="/field/recce/$id"
                    params={{ id: String(r.id) }}
                    className="min-w-0 flex-1 basis-40"
                  >
                    <div className="truncate font-medium">
                      {r.store_name || "Store not named yet"}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {[r.area_name, r.client_label].filter(Boolean).join(" · ") ||
                        "Details not filled in"}{" "}
                      · {r.works} works
                    </div>
                    <DueDate due={r.due_date} />
                  </Link>
                  {r.store_name && <MapLink store={r} />}
                  {r.manager_phone && (
                    <CallLink phone={r.manager_phone} name={r.manager_name || r.store_name} />
                  )}
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-10 w-10 text-destructive"
                    onClick={() => setRemoving(r)}
                    aria-label="Delete draft"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                  <Link
                    to="/field/recce/$id"
                    params={{ id: String(r.id) }}
                    className={buttonVariants({ size: "sm", className: "h-10" })}
                  >
                    Continue <ChevronRight className="ml-1 h-4 w-4" />
                  </Link>
                </div>
              ))}
            </section>
          )}
          <section className="space-y-2">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Submitted
            </h2>
            {done.length === 0 && (
              <div className="surface-panel p-8 text-center text-sm text-muted-foreground">
                No Recces submitted yet.
              </div>
            )}
            {done.map((r) => (
              <Link
                key={r.id}
                to="/field/recce/$id"
                params={{ id: String(r.id) }}
                className="surface-panel flex items-center gap-2 p-3 transition hover:bg-muted/50"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold">{r.recce_no}</span>
                    <RecceStatusBadge row={r} />
                  </div>
                  <div className="truncate font-medium">{r.store_name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    <NameText>{r.area_name}</NameText> · {r.client_label} · {r.works} works · {r.total_sft.toFixed(2)}{" "}
                    SFT
                  </div>
                </div>
                <span className="hidden text-xs font-medium text-primary sm:inline">
                  {r.can_make ? "PDF / PPT" : "Details"}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </Link>
            ))}
          </section>
        </div>
      )}
      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this unfinished Recce?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing?.store_name || "This Recce"} and its photos are deleted for good.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction onClick={() => removing && del.mutate(removing.id)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
