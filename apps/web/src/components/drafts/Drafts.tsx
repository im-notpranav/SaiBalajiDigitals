import { NameText } from "@/components/common/NameText";
import { Size } from "@/components/common/Size";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { FileClock, Loader2, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cancelDraft, changeDraft, createDraft, fetchDraft, fetchDrafts, type DraftGap, type DraftView, type UploadDraft } from "@/api/drafts";
import { MASTER_KIND_LABELS, type MissingName } from "@/api/nameRequests";
import { ClientName } from "@/components/common/ClientName";
import { UnfinishedUploads } from "@/components/uploads/UnfinishedUploads";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { ClientCombobox, LocationCombobox, MediaCombobox, RequestNameDialog } from "@/components/orders/AutocompleteComboboxes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

const STATUS: Record<UploadDraft["status"], { label: string; tone: string }> = {
  WAITING: { label: "Waiting for approval", tone: "bg-info/15 text-info hover:bg-info/15" },
  NEEDS_FIX: { label: "Needs a change", tone: "bg-destructive/15 text-destructive hover:bg-destructive/15" },
  READY: { label: "Ready to create", tone: "bg-brand-orange/15 text-brand-orange hover:bg-brand-orange/15" },
  CREATED: { label: "Created", tone: "bg-success/15 text-success hover:bg-success/15" },
  CANCELLED: { label: "Cancelled", tone: "bg-muted text-muted-foreground hover:bg-muted" },
};
const KIND = { ORDER: "Order", RATE_CARD: "Rate card" } as const;
const PICKERS = { CLIENT: ClientCombobox, LOCATION: LocationCombobox, MEDIA: MediaCombobox };
const sizeOf = (d: UploadDraft) =>
  d.kind === "RATE_CARD" ? `${d.counts.rates} rates` : `${d.counts.stores} ${d.counts.stores === 1 ? "store" : "stores"}, ${d.counts.items} items`;

/** The tick box shown wherever something is saved as a draft. On unless the CSM unticks it. */
export function AutoCreateBox({ value, onChange, what = "order", className }: { value: boolean; onChange: (v: boolean) => void; what?: string; className?: string }) {
  return (
    <label className={cn("flex min-h-9 cursor-pointer items-center gap-2 text-sm", className)}>
      <Checkbox checked={value} onCheckedChange={(v) => onChange(v === true)} />
      Create the {what} automatically after approval
    </label>
  );
}

const useRefresh = () => {
  const qc = useQueryClient();
  return () => {
    for (const key of ["drafts", "orders", "rate-cards", "order-sequence"]) qc.invalidateQueries({ queryKey: [key] });
  };
};

/** One name in the way: ask the admin for it, or pick another from the list. */
function GapRow({ draft, gap }: { draft: UploadDraft; gap: DraftGap }) {
  const refresh = useRefresh();
  const [asking, setAsking] = useState(false);
  const Picker = PICKERS[gap.kind];
  const replace = useMutation({
    mutationFn: (to: string) => changeDraft(draft.id, { replace: { kind: gap.kind, from: gap.name, to } }),
    onSuccess: ({ draft: d }) => {
      refresh();
      toast.success(d.order ? `Order ${d.order.order_no} created` : "Name changed");
    },
    onError: (e) => toast.error("Not changed", { description: friendlyError(e) }),
  });
  return (
    <li className="grid gap-2 rounded-xl border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">{MASTER_KIND_LABELS[gap.kind]}</span>
        <span className="font-medium">{gap.name}</span>
        {gap.state === "ASKED" && <Badge className={STATUS.WAITING.tone}>With the admin</Badge>}
        {gap.state === "REJECTED" && <Badge className={STATUS.NEEDS_FIX.tone}>Rejected</Badge>}
        {gap.state === "NEW" && <Badge className={STATUS.READY.tone}>Not requested yet</Badge>}
      </div>
      {gap.reason && <p className="text-sm text-destructive">{gap.reason}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {gap.state !== "ASKED" && (
          <Button size="sm" onClick={() => setAsking(true)}>
            <Send className="mr-1.5 h-3.5 w-3.5" aria-hidden /> {gap.state === "REJECTED" ? "Request again" : "Request approval"}
          </Button>
        )}
        <div className="min-w-[14rem] flex-1">
          <Picker value="" onChange={(v) => v && replace.mutate(v)} disabled={replace.isPending} className="h-9" />
        </div>
      </div>
      {asking && (
        <RequestNameDialog
          kind={gap.kind}
          open
          initialName={gap.name}
          onOpenChange={(o) => !o && setAsking(false)}
          onUseExisting={(v) => replace.mutate(v)}
          onSent={(sent) => {
            // Asked for under another spelling: the draft follows it, or it would never be found.
            if (sent.trim().toLowerCase() !== gap.name.trim().toLowerCase()) toast.info(`The draft still says "${gap.name}". Pick the new name here once it is approved.`);
            refresh();
          }}
        />
      )}
    </li>
  );
}

function DraftDialog({ id, orderLink, onClose }: { id: number | null; orderLink: "/employee/orders/$id" | "/admin/orders/$id"; onClose: () => void }) {
  const refresh = useRefresh();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["drafts", "one", id], queryFn: () => fetchDraft(id!), enabled: id != null });
  const d = data?.draft;
  const open = d && d.status !== "CREATED" && d.status !== "CANCELLED";
  const act = useMutation({
    mutationFn: async (what: "create" | "cancel" | boolean) => {
      if (what === "create") return createDraft(d!.id);
      if (what === "cancel") return cancelDraft(d!.id);
      return changeDraft(d!.id, { auto_create: what });
    },
    onSuccess: (res, what) => {
      refresh();
      if (what === "create") toast.success("draft" in res && res.draft.order ? `Order ${res.draft.order.order_no} created` : "Rate card saved");
      if (what === "cancel") toast.success("Draft cancelled");
      if (typeof what === "string") onClose();
    },
    onError: (e) => {
      refresh();
      toast.error("Not done", { description: friendlyError(e) });
    },
  });
  return (
    <Dialog open={id != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{d ? <ClientName name={d.title} /> : "Draft"}</DialogTitle>
          <DialogDescription>{d ? `${KIND[d.kind]} draft, ${sizeOf(d)}${d.counts.amount ? `, ${inr(d.counts.amount)}` : ""}` : "Loading"}</DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <LoadingState bare label="Loading the draft…" />
        ) : !d ? (
          <ErrorState bare error={error} onRetry={() => refetch()} />
        ) : (
          <div className="grid gap-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge className={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>
              <span className="text-muted-foreground">
                Saved {format(new Date(d.created_at), "dd MMM yyyy, h:mm a")} by {d.owner.name}
              </span>
              {d.order && (
                <Link to={orderLink} params={{ id: String(d.order.id) }} className="font-medium text-primary hover:underline">
                  {d.order.order_no}
                </Link>
              )}
            </div>
            {d.problem && <p className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">{d.problem}</p>}
            {open && d.missing.length > 0 && (
              <ul className="grid gap-2">
                {d.missing.map((g) => (
                  <GapRow key={`${g.kind}:${g.name}`} draft={d} gap={g} />
                ))}
              </ul>
            )}
            {open && d.status !== "READY" && <AutoCreateBox what={d.kind === "ORDER" ? "order" : "rate card"} value={d.auto_create} onChange={(v) => act.mutate(v)} />}
            <div className="max-h-72 overflow-auto rounded-xl border">
              {d.rates ? (
                <Table>
                  <TableHeader>
                    <TableRow>{d.rates[0]?.map((h, i) => <TableHead key={i}>{String(h)}</TableHead>)}</TableRow>
                  </TableHeader>
                  <TableBody>
                    {d.rates.slice(1).map((r, i) => (
                      <TableRow key={i}>{d.rates![0]!.map((_, c) => <TableCell key={c}>{String(r[c] ?? "")}</TableCell>)}</TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Store</TableHead>
                      <TableHead>Line item</TableHead>
                      <TableHead className="text-right">Size</TableHead>
                      <TableHead className="text-right">Qty</TableHead>
                      <TableHead className="text-right">Rate</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {d.stores.flatMap((s, i) =>
                      s.items.map((it, k) => (
                        <TableRow key={`${i}-${k}`}>
                          <TableCell>
                            {k === 0 && (
                              <>
                                <span className="font-medium">{s.store_name}</span>
                                <span className="block text-xs text-muted-foreground"><NameText>{s.location}</NameText></span>
                              </>
                            )}
                          </TableCell>
                          <TableCell><NameText>{it.media}</NameText></TableCell>
                          <TableCell className="whitespace-nowrap text-right tabular-nums"><Size w={it.width_inches} h={it.height_inches} /></TableCell>
                          <TableCell className="text-right tabular-nums">{it.qty}</TableCell>
                          <TableCell className="text-right tabular-nums">{it.rate}</TableCell>
                        </TableRow>
                      )),
                    )}
                  </TableBody>
                </Table>
              )}
            </div>
          </div>
        )}
        {open && (
          <DialogFooter>
            <Button variant="ghost" className="text-destructive" disabled={act.isPending} onClick={() => act.mutate("cancel")}>
              <Trash2 className="mr-1.5 h-4 w-4" aria-hidden /> Cancel draft
            </Button>
            {d.status === "READY" && (
              <Button disabled={act.isPending} onClick={() => act.mutate("create")}>
                {act.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Create {KIND[d.kind].toLowerCase()}
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

const VIEWS: { key: DraftView; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "done", label: "Closed" },
];

/** A CSM's drafts, or everyone's for the admin. */
export function DraftsPage({ admin }: { admin?: boolean }) {
  const [view, setView] = useState<DraftView>("open");
  const [shown, setShown] = useState<number | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["drafts", view], queryFn: () => fetchDrafts(view) });
  const names = (list: MissingName[]) => list.map((m) => m.name).join(", ");
  const t = useTableTools(
    data?.drafts,
    {
      Client: (d) => d.title,
      Type: (d) => KIND[d.kind],
      CSM: (d) => d.owner.name,
      "Waiting for": (d) => (view === "open" ? names(d.missing) : (d.order?.order_no ?? "")),
      Saved: { date: (d) => d.created_at },
      Status: (d) => STATUS[d.status].label,
    },
    { label: "drafts", more: (d) => `${d.order?.order_no ?? ""} ${d.file_name ?? ""} ${d.missing.map((m) => m.name).join(" ")}` },
  );
  return (
    <>
      <UnfinishedUploads />
      <ViewTabs label="Drafts" views={VIEWS} value={view} counts={data?.counts} onChange={setView} className="mb-4" />
      {isLoading ? (
        <LoadingState label="Loading drafts…" />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : data.drafts.length === 0 ? (
        <EmptyState icon={FileClock} title={view === "open" ? "No drafts" : "No closed drafts"} description="An upload with a new client, location or line item waits here until the admin approves the name." />
      ) : (
        <>
          <div className="mb-3">{t.bar}</div>
          <div className="surface-panel overflow-hidden p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="whitespace-nowrap">Client {t.filter("Client")}</TableHead>
                  <TableHead className="whitespace-nowrap">Type {t.filter("Type")}</TableHead>
                  {admin && <TableHead className="whitespace-nowrap">CSM {t.filter("CSM")}</TableHead>}
                  <TableHead>{view === "open" ? "Waiting for" : "Order"}{t.filter("Waiting for")}</TableHead>
                  <TableHead className="whitespace-nowrap">Status {t.filter("Status")}</TableHead>
                  <TableHead>Saved{t.filter("Saved")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {t.rows.map((d) => (
                  <TableRow key={d.id} data-focus={d.id} {...rowOpen(() => setShown(d.id))} className={ROW_CLASS}>
                    <TableCell>
                      <button type="button" className="text-left font-medium text-primary hover:underline" onClick={(e) => { e.stopPropagation(); setShown(d.id); }}>
                        <ClientName name={d.title} />
                      </button>
                      <span className="block text-xs text-muted-foreground">{sizeOf(d)}</span>
                    </TableCell>
                    <TableCell>{KIND[d.kind]}</TableCell>
                    {admin && <TableCell className="text-sm">{d.owner.name}</TableCell>}
                    <TableCell className="max-w-[18rem] text-sm">{view === "open" ? names(d.missing) || d.problem || "Nothing" : (d.order?.order_no ?? "—")}</TableCell>
                    <TableCell><Badge className={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge></TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{format(new Date(d.created_at), "dd MMM yyyy, h:mm a")}</TableCell>
                  </TableRow>
                ))}
                {t.rows.length === 0 && (
                  <TableRow><TableCell colSpan={6} className="p-6 text-center text-muted-foreground">No draft matches your search and filters.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </>
      )}
      <DraftDialog id={shown} orderLink={admin ? "/admin/orders/$id" : "/employee/orders/$id"} onClose={() => setShown(null)} />
    </>
  );
}
