import { NameText } from "@/components/common/NameText";
import { useLinkParam } from "@/hooks/useLinkParam";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { fetchMyClients, setClientArchived, type MyClient } from "@/api/myClients";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ArchivedBadge } from "@/components/master-library/shared";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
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
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";

export const Route = createFileRoute("/_portal/employee/clients")({
  head: () => ({ meta: [{ title: "My Clients — SBD BMS" }] }),
  component: MyClients,
});

const TH = "px-4 py-2.5 text-left font-medium text-muted-foreground";
const isBusy = (c: MyClient) => c.open_orders > 0 || c.unpaid_bills > 0;

/**
 * A CSM's own clients. Archiving takes effect at once and the Admin is told; an order for an
 * archived client makes it active again (owner, 2026-12-25).
 */
function MyClients() {
  const qc = useQueryClient();
  const [view, setView] = useState<"all" | "active" | "archived">("active");
  const [asking, setAsking] = useState<MyClient | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["my-clients"], queryFn: fetchMyClients, refetchOnMount: "always" });
  const move = useMutation({
    mutationFn: (v: { client: MyClient; archived: boolean }) => setClientArchived(v.client.id, v.archived),
    onSuccess: (_res, v) => {
      toast.success(`${v.client.name} ${v.archived ? "archived" : "restored"}`, { description: "The Admin is told." });
      // The client pickers read lists of their own.
      qc.invalidateQueries();
    },
    onError: (e) => toast.error("Not changed", { description: friendlyError(e) }),
  });
  const all = data?.clients ?? [];
  const shown = all.filter((c) => view === "all" || c.is_active === (view === "active"));
  const t = useTableTools(
    shown,
    {
      "Client no.": (c) => c.code ?? "",
      Client: (c) => c.name,
      "Short name": (c) => c.short_name ?? "",
      Contact: (c) => c.contact_person ?? "",
      "Open orders": { number: (c) => c.open_orders },
      "Unpaid bills": { number: (c) => c.unpaid_bills },
    },
    { more: (c) => c.contact_number ?? "", placeholder: "Search client or contact" },
  );
  useLinkParam("find", t.search);

  return (
    <>
      <PageHeader title="My Clients" description="Archive a client you no longer work with, or restore it. An archived client becomes active again when you open an order for it." crumbs={[{ label: "Employee" }, { label: "My Clients" }]} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <ViewTabs
          label="Clients"
          views={[
            { key: "all", label: "All" },
            { key: "active", label: "Active" },
            { key: "archived", label: "Archived" },
          ]}
          value={view}
          counts={data ? { all: all.length, active: all.filter((c) => c.is_active).length, archived: all.filter((c) => !c.is_active).length } : undefined}
          onChange={setView}
        />
        <div className="min-w-64 flex-1">{t.bar}</div>
      </div>
      {isLoading ? (
        <LoadingState label="Loading your clients…" />
      ) : !data ? (
        <ErrorState title="Couldn't load your clients" error={error} onRetry={() => refetch()} />
      ) : (
        <div className="overflow-hidden rounded-xl border">
          <ScrollTable label="My clients">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-blue-500/5">
                  <th scope="col" className={TH}>Client no.{t.filter("Client no.")}</th>
                  <th scope="col" className={TH}>Client{t.filter("Client")}</th>
                  <th scope="col" className={TH}>Short name{t.filter("Short name")}</th>
                  <th scope="col" className={TH}>Contact{t.filter("Contact")}</th>
                  <th scope="col" className={TH}>Open orders{t.filter("Open orders")}</th>
                  <th scope="col" className={TH}>Unpaid bills{t.filter("Unpaid bills")}</th>
                  <th scope="col" className={TH}><span className="sr-only">Action</span></th>
                </tr>
              </thead>
              <tbody>
                {t.rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-muted-foreground">
                      {t.narrowed ? "No client matches." : view === "archived" ? "No archived client." : "No client is in your name yet."}
                    </td>
                  </tr>
                )}
                {t.rows.map((c) => (
                  <tr key={c.id} className="border-b last:border-0">
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs">{c.code ?? "—"}</td>
                    <td className="px-4 py-2.5 font-medium"><NameText>{c.name}</NameText> {view === "all" && !c.is_active && <ArchivedBadge />}</td>
                    <td className="px-4 py-2.5">{c.short_name ? <NameText>{c.short_name}</NameText> : "—"}</td>
                    <td className="px-4 py-2.5">
                      {c.contact_person ?? "—"}
                      <div className="text-xs text-muted-foreground">{c.contact_number}</div>
                    </td>
                    <td className="px-4 py-2.5 tabular-nums">{c.open_orders}</td>
                    <td className="px-4 py-2.5 tabular-nums">{c.unpaid_bills}</td>
                    <td className="px-4 py-2 text-right">
                      {c.is_active ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isBusy(c) || move.isPending}
                          title={isBusy(c) ? "Close its open orders and collect its unpaid bills first" : undefined}
                          onClick={() => setAsking(c)}
                        >
                          <Archive className="mr-1.5 h-4 w-4" aria-hidden /> Archive
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" disabled={move.isPending} onClick={() => move.mutate({ client: c, archived: false })}>
                          {move.isPending && move.variables.client.id === c.id ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ArchiveRestore className="mr-1.5 h-4 w-4" aria-hidden />}
                          Restore
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        </div>
      )}
      <AlertDialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {asking?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It moves to your Archived list. Its past orders stay as they are. You can restore it here at any time, and a new order for it makes it active again. The Admin is told.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => asking && move.mutate({ client: asking, archived: true })}>Archive</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
