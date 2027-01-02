import { SENT_BACK, AnswerDialog, answered, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import type { Again } from "@/api/sentBack";
import { NameText } from "@/components/common/NameText";
import { BranchTag } from "@/components/orders/BranchTag";
import { useAddLink } from "@/hooks/useLinkParam";
import { ClientName } from "@/components/common/ClientName";
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { LibrarySearch } from "@/components/master-library/LibrarySearch";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ClientCombobox } from "./AutocompleteComboboxes";
import { apiFetch } from "@/api/client";
import { fetchUsers } from "@/api/users";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/**
 * Lump-sum orders (role review D17): work agreed as one figure, with no sizes or rates. A CSM
 * asks; the admin approves, which gives the order its number and sends it straight to billing.
 * An admin's own request is approved as it is made.
 */

type Status = "Requested" | "Approved" | "Rejected";
interface LumpSumRequest {
  id: number;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  client_name: string;
  store_name: string;
  location: string;
  description: string;
  amount: number;
  po_number: string | null;
  status: Status;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
  csm: { id: number; name: string };
  requester: { id: number; name: string } | null;
  decider: { id: number; name: string } | null;
  order: { id: number; order_no: string; status: string } | null;
}

const fetchLumpSums = () => apiFetch<{ requests: LumpSumRequest[] }>("/lump-sum");
const askLumpSum = (data: Record<string, unknown>) =>
  apiFetch<{ request: LumpSumRequest }>("/lump-sum", { method: "POST", data });
const decide = (id: number, how: "approve" | Answer, note?: string) =>
  apiFetch<{ request: LumpSumRequest }>(`/lump-sum/${id}/${how === "approve" ? "approve" : "reject"}`, {
    method: "POST",
    data: { note: note || null, send_back: how === "back" },
  });

const STATUS_STYLE: Record<Status, string> = {
  Requested: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  Approved: "bg-success/15 text-success",
  Rejected: "bg-destructive/10 text-destructive",
};
const STATUS_LABEL: Record<Status, string> = {
  Requested: "Waiting for admin",
  Approved: "Approved",
  Rejected: "Rejected",
};

export function LumpSumPage({ admin, viewOnly = false }: { admin: boolean; viewOnly?: boolean }) {
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  useAddLink("lump-sum", !viewOnly, () => setAsking(true));
  const [answering, setAnswering] = useState<{ r: LumpSumRequest; how: Answer } | null>(null);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["lump-sum"],
    queryFn: fetchLumpSums,
  });
  const rows = data?.requests ?? [];
  const waiting = rows.filter((r) => r.status === "Requested");
  const rest = rows.filter((r) => r.status !== "Requested");

  const approve = useMutation({
    mutationFn: (id: number) => decide(id, "approve"),
    onSuccess: (res) => {
      toast.success(`Order ${res.request.order?.order_no ?? ""} made`, {
        description: "It goes straight to Accounts for billing.",
      });
      qc.invalidateQueries({ queryKey: ["lump-sum"] });
      qc.invalidateQueries({ queryKey: ["orders"] });
    },
    onError: (err) => toast.error("Couldn't approve it", { description: friendlyError(err) }),
  });

  const orderPath = admin ? "/admin/orders/$id" : "/employee/orders/$id";
  const card = (r: LumpSumRequest) => (
    <div key={r.id} data-focus={r.id} className="surface-panel grid gap-1 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold"><ClientName name={r.client_name} /></span>
          <span
            className={cn("rounded-full px-2 py-0.5 text-xs font-medium", r.sent_back ? SENT_BACK.cls : STATUS_STYLE[r.status])}
          >
            {r.sent_back ? SENT_BACK.label : STATUS_LABEL[r.status]}
          </span>
          {r.order && (
            <Link
              to={orderPath}
              params={{ id: String(r.order.id) }}
              className="font-mono text-sm font-semibold text-primary hover:underline"
            >
              {r.order.order_no}<BranchTag of={r.order} />
            </Link>
          )}
        </div>
        <span className="text-lg font-semibold tabular-nums">{inr(r.amount)}</span>
      </div>
      <div className="text-sm">{r.description}</div>
      <div className="text-xs text-muted-foreground">
        {r.store_name}, <NameText>{r.location}</NameText>
        {r.po_number ? ` · PO ${r.po_number}` : ""} · for {r.csm.name}
        {r.requester && r.requester.id !== r.csm.id ? `, asked by ${r.requester.name}` : ""} ·{" "}
        {format(new Date(r.created_at), "d MMM yyyy")}
      </div>
      {r.status === "Approved" && r.decider && <div className="text-xs text-muted-foreground">Approved by {r.decider.name}{r.decided_at && `, ${format(new Date(r.decided_at), "d MMM yyyy")}`}</div>}
      {r.status === "Rejected" && (r.decider || r.decision_note) && (
        <div className="text-xs text-destructive">{r.sent_back ? "Sent back" : "Rejected"} by {r.decider?.name ?? "the Admin"}{r.decision_note && `: ${r.decision_note}`}</div>
      )}
      {admin && !viewOnly && r.status === "Requested" && (
        <div data-actions="" className="mt-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            className="rounded-lg"
            disabled={approve.isPending}
            onClick={() => approve.mutate(r.id)}
          >
            Approve and make order
          </Button>
          <SendBackButton size="sm" className="rounded-lg" onClick={() => setAnswering({ r, how: "back" })} />
          <Button size="sm" variant="outline" className="rounded-lg" onClick={() => setAnswering({ r, how: "reject" })}>
            Reject
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <>
      <PageHeader
        title="Lump-Sum Orders"
        description={
          admin
            ? "Orders agreed as one amount, with no sizes or rates. Approving gives the order its number and sends it straight to billing."
            : "Ask for an order agreed as one amount, with no sizes or rates. The order gets its number when the admin approves, and goes straight to billing."
        }
        crumbs={[{ label: "Orders" }, { label: "Lump sum" }]}
        actions={
          viewOnly ? undefined : (
            <>
              {admin && <LibrarySearch />}
              <Button className="rounded-xl" onClick={() => setAsking(true)}>
                <Plus className="mr-2 h-4 w-4" /> {admin ? "New lump-sum order" : "Ask for one"}
              </Button>
            </>
          )
        }
      />
      {isLoading ? (
        <LoadingState label="Loading lump-sum orders…" />
      ) : error && !data ? (
        <ErrorState title="Couldn't load lump-sum orders" error={error} onRetry={() => refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No lump-sum orders yet"
          description={admin ? "Requests from CSMs show here." : "Use “Ask for one” to start."}
        />
      ) : (
        <div className="grid gap-6">
          {waiting.length > 0 && (
            <section className="grid gap-3">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                Waiting ({waiting.length})
              </h2>
              {waiting.map(card)}
            </section>
          )}
          {rest.length > 0 && (
            <section className="grid gap-3">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                Decided
              </h2>
              {rest.map(card)}
            </section>
          )}
        </div>
      )}
      <AskDialog open={asking} onClose={() => setAsking(false)} admin={admin} />
      {answering && <AnswerLumpSum {...answering} onClose={() => setAnswering(null)} />}
    </>
  );
}

export function AskDialog({
  open,
  onClose,
  admin,
  back,
}: {
  open: boolean;
  onClose: () => void;
  admin: boolean;
  /** One sent back: the form opens as it was filled in. */
  back?: Again<"lump_sum">;
}) {
  const qc = useQueryClient();
  const was = back?.ask;
  const [reason, setReason] = useState("");
  const [client, setClient] = useState(was?.client_name ?? "");
  const [csmId, setCsmId] = useState(was?.csm_user_id ? String(was.csm_user_id) : "");
  const [store, setStore] = useState(was?.store_name ?? "");
  const [location, setLocation] = useState(was?.location ?? "");
  const [description, setDescription] = useState(was?.description ?? "");
  const [amount, setAmount] = useState(was ? String(was.amount) : "");
  const [po, setPo] = useState(was?.po_number ?? "");
  const { data: users } = useQuery({
    queryKey: ["users"],
    queryFn: fetchUsers,
    enabled: admin && open,
  });
  const csms = (users?.users ?? []).filter((u: any) => (u.role === "CSM" || u.extra_roles?.includes("CSM")) && u.is_active !== false);

  const reset = () => {
    setReason("");
    setClient("");
    setCsmId("");
    setStore("");
    setLocation("");
    setDescription("");
    setAmount("");
    setPo("");
  };
  const ask = useMutation({
    mutationFn: () =>
      askLumpSum({
        client_name: client,
        reason: admin ? reason.trim() : undefined,
        csm_user_id: admin ? Number(csmId) || undefined : undefined,
        store_name: store,
        location,
        description,
        amount: Number(amount),
        po_number: po.trim() || null,
        return_id: back?.id,
      }),
    onSuccess: (res) => {
      toast.success(
        res.request.order ? `Order ${res.request.order.order_no} made` : "Sent to the admin",
      );
      qc.invalidateQueries({ queryKey: ["lump-sum"] });
      reset();
      onClose();
    },
    onError: (err) => toast.error("Couldn't send it", { description: friendlyError(err) }),
  });
  const ready =
    client.trim() &&
    store.trim() &&
    location.trim() &&
    description.trim().length >= 3 &&
    Number(amount) > 0 &&
    (!admin || (csmId && reason.trim().length >= 3));

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{admin ? "New lump-sum order" : "Ask for a lump-sum order"}</DialogTitle>
          <DialogDescription>
            One store and one amount. It skips production and installation and goes straight to
            billing
            {admin ? "." : " once the admin approves."}
          </DialogDescription>
        </DialogHeader>
        {back && <SentBackNote back={back} />}
        <div className="grid gap-3">
          <div>
            {admin && <><Label htmlFor="ls-reason">Reason for direct approval</Label><Textarea id="ls-reason" maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} /></>}
            <Label htmlFor="ls-client">Client</Label>
            <ClientCombobox
              id="ls-client"
              value={client}
              onChange={setClient}
              className="mt-1 h-9"
            />
          </div>
          {admin && (
            <div>
              <Label>CSM</Label>
              <Select value={csmId} onValueChange={setCsmId}>
                <SelectTrigger className="mt-1 h-9">
                  <SelectValue placeholder="Who the order is for" />
                </SelectTrigger>
                <SelectContent>
                  {csms.map((u: any) => (
                    <SelectItem key={u.id} value={String(u.id)}>
                      {u.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="ls-store">Store or site</Label>
              <Input
                id="ls-store"
                value={store}
                onChange={(e) => setStore(e.target.value)}
                className="mt-1 h-9"
              />
            </div>
            <div>
              <Label htmlFor="ls-location">Location</Label>
              <Input
                id="ls-location"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                className="mt-1 h-9"
              />
            </div>
          </div>
          <div>
            <Label htmlFor="ls-desc">What the work is</Label>
            <Textarea
              id="ls-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              className="mt-1"
              maxLength={500}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="ls-amount">Amount (₹)</Label>
              <Input
                id="ls-amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
                className="mt-1 h-9"
              />
            </div>
            <div>
              <Label htmlFor="ls-po">PO number (optional)</Label>
              <Input
                id="ls-po"
                value={po}
                onChange={(e) => setPo(e.target.value)}
                className="mt-1 h-9"
              />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready || ask.isPending} onClick={() => ask.mutate()}>
            {admin ? "Make order" : "Send to admin"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AnswerLumpSum({ r, how, onClose }: { r: LumpSumRequest; how: Answer; onClose: () => void }) {
  const qc = useQueryClient();
  const who = r.requester?.name ?? r.csm.name;
  const send = useMutation({
    mutationFn: (note: string) => decide(r.id, how, note),
    onSuccess: () => {
      toast.success(answered(how, who));
      qc.invalidateQueries({ queryKey: ["lump-sum"] });
      onClose();
    },
    onError: (err) => toast.error("Not saved", { description: friendlyError(err) }),
  });
  return (
    <AnswerDialog how={how} what="this lump-sum order" who={who} busy={send.isPending} onSend={(note) => send.mutate(note)} onClose={onClose}>
      <p className="text-sm"><ClientName name={r.client_name} />, {inr(r.amount)}</p>
    </AnswerDialog>
  );
}
