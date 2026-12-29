import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Inbox, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, ErrorState, errorText } from "@/components/layout/PageStates";
import { formatWhen } from "@/api/payments";
import {
  KIND_LABELS,
  approveNameRequest,
  fetchNameRequests,
  masterKeys,
  rejectNameRequest,
  type Locality,
  type MasterEntry,
  type MasterEntryInput,
  type MasterKind,
  type NameRequest,
  type RequestStatus,
} from "@/api/masterLibrary";
import { entriesQuery } from "./MasterListTab";
import { cashNameOf, clashOf, cleanName, lowerKey } from "./names";
import { DetailFields, EMPTY_DETAILS, clientDetailsOk, clientMissing, locationMissing, detailsBody, detailsOf, emailBad, mediaProblem, mediaRates, type Details } from "./DetailFields";
import { FilterPill, NoBillBadge } from "./shared";
import { rowOpen } from "@/hooks/useRowLink";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth-store";
import { LibrarySearch } from "./LibrarySearch";
import { StoredNames } from "./StoredNames";
import { CompareClient, sameClients } from "./CompareClient";

export const requestsQuery = {
  queryKey: masterKeys.requests,
  queryFn: () => fetchNameRequests(),
  staleTime: 15_000,
};

/** How a name is decided when it is not the Admin's own queue: an approver's page passes its own calls. */
export interface NameDecider {
  entries: (kind: MasterKind) => { queryKey: readonly unknown[]; queryFn: () => Promise<{ entries: MasterEntry[] }> };
  approve: (id: number, data: MasterEntryInput) => Promise<{ existed?: boolean; name?: string }>;
  reject: (id: number, reason: string) => Promise<unknown>;
  /** Whether this person may set a line item's standard rate. */
  rates: boolean;
  onDone: () => void;
}

const STATUS_LABELS: Record<RequestStatus, string> = { PENDING: "Waiting", APPROVED: "Added", REJECTED: "Not added" };

/** Names CSMs and managers asked for. Add (the spelling can be corrected first) or say why not. */
export function RequestsTab() {
  const [status, setStatus] = useState<RequestStatus | "ALL">("PENDING");
  const [approving, setApproving] = useState<NameRequest | null>(null);
  const [rejecting, setRejecting] = useState<NameRequest | null>(null);
  const { data, isPending, error, refetch } = useQuery(requestsQuery);

  const all = useMemo(() => data?.requests ?? [], [data]);
  const count = (s: RequestStatus) => all.filter((r) => r.status === s).length;
  // Waiting ones oldest first, so nobody waits longest; decided ones newest first.
  const shown = useMemo(() => {
    const list = status === "ALL" ? all : all.filter((r) => r.status === status);
    return status === "PENDING" ? [...list].reverse() : list;
  }, [all, status]);

  if (isPending) {
    return (
      <div className="grid gap-2" aria-label="Loading requests" role="status">
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20 rounded-2xl" />)}
      </div>
    );
  }
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;

  return (
    <>
      <div className="surface-panel mb-3 flex flex-wrap items-center gap-1.5 p-3">
        {(["PENDING", "APPROVED", "REJECTED"] as const).map((s) => (
          <FilterPill key={s} active={status === s} onClick={() => setStatus(s)} count={count(s)}>
            {STATUS_LABELS[s]}
          </FilterPill>
        ))}
        <FilterPill active={status === "ALL"} onClick={() => setStatus("ALL")} count={all.length}>All</FilterPill>
      </div>

      {shown.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title={status === "PENDING" ? "No requests waiting" : "Nothing here"}
          description={status === "PENDING" ? "When a CSM cannot find a name in a list, their request shows up here." : undefined}
        />
      ) : (
        <div className="grid gap-2">
          {shown.map((r) => {
            const { className: openClass, ...open } = rowOpen(r.status === "PENDING" && (() => setApproving(r)));
            return (
            <div key={r.id} data-focus={r.id} data-row="" {...open} className={cn("surface-panel flex flex-col gap-3 p-3 transition-colors sm:flex-row sm:items-center sm:p-4", openClass && "hover:border-primary/40 hover:bg-primary/[0.03]", openClass)}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{KIND_LABELS[r.kind]}</Badge>
                  {r.details?.is_cash === true && <Badge className="bg-orange-500/15 text-orange-700 hover:bg-orange-500/20 dark:text-orange-300">Cash customer</Badge>}
                  {r.details?.no_bill === true && <NoBillBadge />}
                  <span className="font-semibold">{r.name}</span>
                  {r.status === "PENDING" && r.same_as_id && <Badge className="bg-orange-500/15 text-orange-700 hover:bg-orange-500/20 dark:text-orange-300">Already a client: compare</Badge>}
                  {r.status === "APPROVED" && (
                    <Badge className="bg-success/15 text-success hover:bg-success/20">
                      {r.final_name && r.final_name !== r.name ? `Added as "${r.final_name}"` : "Added"}
                    </Badge>
                  )}
                  {r.status === "REJECTED" && <Badge variant="secondary">Not added</Badge>}
                </div>
                {r.note && <p className="mt-1 text-sm text-muted-foreground">"{r.note}"</p>}
                {detailLine(r.details) && <p className="mt-1 text-xs text-muted-foreground">{detailLine(r.details)}</p>}
                {r.status === "PENDING" && !!r.customers?.length && <p className="mt-1 text-sm">Adding it also adds the cash customer{r.customers.length === 1 ? "" : "s"} {r.customers.join(", ")}.</p>}
                {r.status === "REJECTED" && r.reject_reason && <p className="mt-1 text-sm">Reason: {r.reject_reason}</p>}
                <p className="mt-1 text-xs text-muted-foreground">
                  {r.requester?.name ?? "Someone"} · {formatWhen(r.created_at)}
                  {r.decided_at && ` · ${STATUS_LABELS[r.status].toLowerCase()} by ${r.decider?.name ?? "the admin"} ${formatWhen(r.decided_at)}`}
                </p>
              </div>
              {r.status === "PENDING" && (
                <div data-actions="" className="flex shrink-0 gap-2">
                  <Button variant="outline" size="sm" className="flex-1 rounded-xl sm:flex-none" onClick={() => setRejecting(r)}>
                    <X className="mr-1.5 h-4 w-4" /> Reject
                  </Button>
                  <Button size="sm" className="flex-1 rounded-xl sm:flex-none" onClick={() => setApproving(r)}>
                    <Check className="mr-1.5 h-4 w-4" /> {r.same_as_id ? "Compare" : "Add"}
                  </Button>
                </div>
              )}
            </div>
            );
          })}
        </div>
      )}

      <ApproveDialog
        request={approving}
        onClose={() => setApproving(null)}
        onReject={(r) => {
          setApproving(null);
          setRejecting(r);
        }}
      />
      <RejectDialog request={rejecting} onClose={() => setRejecting(null)} />
    </>
  );
}

/** Puts a decided request in the cached list, so the row moves at once. */
function useReplaceRequest() {
  const qc = useQueryClient();
  return (r: NameRequest) =>
    qc.setQueryData<{ requests: NameRequest[]; pending: number }>(masterKeys.requests, (old) =>
      old
        ? {
            requests: old.requests.map((x) => (x.id === r.id ? r : x)),
            pending: old.requests.filter((x) => x.id !== r.id && x.status === "PENDING").length,
          }
        : old,
    );
}

const DETAIL_LABELS: Record<string, string> = {
  short_name: "Short name",
  contact_person: "Contact",
  contact_number: "Number",
  email: "Email",
  csm_name: "CSM",
  district: "District",
  state: "State",
  locality: "Area",
};

/** What the asker filled in beside the name, in one line. */
function detailLine(d: Record<string, unknown> | null | undefined) {
  if (!d) return "";
  return Object.entries(d)
    .filter(([k, v]) => DETAIL_LABELS[k] && v != null && v !== "")
    .concat(d.is_cash === true && d.address ? [["locality", d.address]] : [])
    .map(([k, v]) => `${DETAIL_LABELS[k]}: ${k === "locality" ? (v === "LOCAL" ? "Base City" : v === "NON_LOCAL" ? "Out of Base City" : String(v)) : String(v)}`)
    .join(" · ");
}

export function ApproveDialog({
  request,
  onClose,
  onReject,
  decider,
}: {
  request: NameRequest | null;
  onClose: () => void;
  /** Turn it down instead: opens the reason box. */
  onReject: (r: NameRequest) => void;
  decider?: NameDecider;
}) {
  const qc = useQueryClient();
  const replace = useReplaceRequest();
  // The minimum rate and the production cost are the Super Admin's alone.
  const isSuper = !!useAuth().user?.is_super_admin && !decider;
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [locality, setLocality] = useState<Locality | "">("");
  const [district, setDistrict] = useState("");
  const [details, setDetails] = useState<Details>(EMPTY_DETAILS);
  const [openedFor, setOpenedFor] = useState<NameRequest | null>(null);
  /** The stored client this request is compared with; "new": it is a different client. */
  const [comparing, setComparing] = useState<number | "new" | null>(null);
  if (request && openedFor !== request) {
    setOpenedFor(request);
    setComparing(request.same_as_id ?? null);
    setName(request.name);
    setCode("");
    const asked = request.details ?? {};
    setLocality(asked.locality === "LOCAL" || asked.locality === "NON_LOCAL" ? asked.locality : "");
    setDistrict(typeof asked.district === "string" ? asked.district : "");
    setDetails(detailsOf(asked));
  } else if (!request && openedFor) {
    setOpenedFor(null);
  }

  const shown = request ?? openedFor;
  const kind: MasterKind = shown?.kind ?? "CLIENT";
  // The list is usually cached already; it tells the admin when the name is in it.
  const { data: list } = useQuery({ ...((decider?.entries(kind) ?? entriesQuery(kind)) as ReturnType<typeof entriesQuery>), enabled: !!request });
  const clean = cleanName(name);
  const cash = kind === "CLIENT" && details.is_cash && clean ? cashNameOf(list?.entries ?? [], clean, details.address, details.contact_number) : null;
  const existing = cash ? cash.clash : clean ? clashOf(list?.entries ?? [], clean) : undefined;

  // A client request that matches one in the list, by name, GSTIN, phone or email (2026-12-28).
  const alike = kind === "CLIENT" && request ? sameClients(request, list?.entries ?? []) : [];
  const other = typeof comparing === "number" ? list?.entries.find((e) => e.id === comparing) : undefined;

  const approve = useMutation({
    mutationFn: async (match?: { same_as_id: number; take: string[] }) => {
      const data: MasterEntryInput = match ?? {
        name: clean,
        ...detailsBody(kind, details),
        ...(kind === "MEDIA" && (decider?.rates ?? true) ? mediaRates(details) : {}),
        ...(kind === "MEDIA" && isSuper && details.production_rate.trim() ? { production_rate: Number(details.production_rate) } : {}),
        ...(kind === "CLIENT" ? { code: code.trim() || null } : {}),
        ...(kind === "LOCATION"
          ? { locality: locality || undefined, district: district.trim() || null }
          : {}),
      };
      if (decider) {
        const res = await decider.approve(shown!.id, data);
        decider.onDone();
        return { existed: !!res.existed, name: res.name ?? clean };
      }
      const res = await approveNameRequest(shown!.id, { ...data });
      replace(res.request);
      qc.invalidateQueries({ queryKey: masterKeys.entries(res.request.kind) });
      if (res.customers?.length) {
        qc.invalidateQueries({ queryKey: masterKeys.entries("CLIENT") });
        qc.invalidateQueries({ queryKey: masterKeys.requests });
      }
      if (res.request.kind === "MEDIA") qc.invalidateQueries({ queryKey: ["production-costs"] });
      return { existed: res.existed, name: res.entry.name };
    },
    onSuccess: (res, match) => {
      toast.success(match ? (match.take.length ? `"${res.name}" updated` : `"${res.name}" kept as it was`) : res.existed ? `"${res.name}" was already in the list` : `"${res.name}" added`, {
        description: "The person who asked has been told.",
      });
      onClose();
    },
    onError: (err) => toast.error(errorText(err, "Could not add it")),
  });

  const codeBad = !/^[A-Za-z0-9_-]{0,30}$/.test(code.trim());
  /** A new location needs every detail; a name already in the list keeps its own. */
  const locationGaps = kind === "LOCATION" && !existing ? locationMissing(locality, district, details) : [];
  const rateMissing = kind === "MEDIA" && isSuper && !existing && !details.rate_varies && !(Number(details.standard_rate) > 0);
  const canAdd =
    !!clean &&
    !rateMissing &&
    !codeBad &&
    !emailBad(details) &&
    (kind !== "MEDIA" || !!existing || !mediaProblem(details)) &&
    (kind !== "CLIENT" || !!existing || clientDetailsOk(details, true)) &&
    locationGaps.length === 0 &&
    !approve.isPending;

  return (
    <Dialog open={!!request} onOpenChange={(o) => !o && !approve.isPending && onClose()}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>{other ? "Compare with the client in the list" : `Add ${KIND_LABELS[kind].toLowerCase()}`}</DialogTitle>
          <DialogDescription>
            {shown?.requester?.name ?? "Someone"} asked for "{shown?.name}". {other ? "Tick what should change on the client. The rest stays as it is." : "Correct the spelling if needed."}
          </DialogDescription>
        </DialogHeader>
        {other && shown ? (
          <CompareClient
            key={other.id}
            request={shown}
            client={other}
            busy={approve.isPending}
            onDifferent={() => setComparing("new")}
            onReject={() => onReject(shown)}
            onSave={(take) => approve.mutate({ same_as_id: other.id, take })}
          />
        ) : (
        <div className="grid gap-5 md:grid-cols-[17rem_minmax(0,1fr)]">
        <StoredNames kind={kind} name={clean} entries={list?.entries} onUse={setName} className="order-last md:order-first" />
        <form
          className="grid content-start gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canAdd) approve.mutate(undefined);
          }}
        >
          {alike.length > 0 && (
            <div className="grid gap-2 rounded-lg border border-orange-500/40 bg-orange-500/10 p-3 text-sm">
              <p className="font-medium">This may already be a client.</p>
              {alike.map(({ entry, why }) => (
                <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0">
                    {entry.name} {entry.code && <span className="font-mono text-xs text-muted-foreground">{entry.code}</span>}
                    <span className="block text-xs text-muted-foreground">Same {why.join(", ")}{!entry.is_active && " · archived"}</span>
                  </span>
                  {/* Only someone who may see a client's details can compare them. */}
                  {"gstin" in entry ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => setComparing(entry.id)}>Compare</Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">The Admin can compare them</span>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="grid gap-2">
            <Label htmlFor="rq-name">Name to add</Label>
            <Input id="rq-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={kind === "LOCATION" ? 100 : 200} />
            {cash && !existing && cash.name !== clean && (
              <p className="text-xs text-muted-foreground">Another client has this name with a different phone. This one is saved as &ldquo;{cash.name}&rdquo;.</p>
            )}
            {existing && (
              <p className="flex items-start gap-1.5 text-xs text-warning">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {lowerKey(existing.name) === lowerKey(clean) ? `"${existing.name}" is` : `"${existing.name}" looks the same and is`} already in the list
                {existing.is_active ? ". Adding marks the request done, nothing new is added." : " but archived. Adding brings it back."}
              </p>
            )}
          </div>
          {kind === "CLIENT" && !existing && !details.is_cash && (
            <div className="grid gap-2">
              <Label htmlFor="rq-code">Code <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="rq-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={30} className="font-mono uppercase" placeholder="Blank gives the next SBDC number" />
              {codeBad && <p className="text-xs text-destructive">Letters, numbers, - and _ only.</p>}
            </div>
          )}
          {kind === "LOCATION" && !existing && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label>Base City / Out of Base City <span className="text-destructive">*</span></Label>
                <Select value={locality} onValueChange={(v) => setLocality(v as Locality)}>
                  <SelectTrigger aria-label="Base City or Out of Base City"><SelectValue placeholder="Pick one" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="LOCAL">Base City</SelectItem>
                    <SelectItem value="NON_LOCAL">Out of Base City</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="rq-district">District <span className="text-destructive">*</span></Label>
                <Input id="rq-district" value={district} onChange={(e) => setDistrict(e.target.value)} maxLength={100} />
              </div>
            </div>
          )}
          {!existing && <DetailFields kind={kind} value={details} onChange={setDetails} idPrefix="rq" rates={decider?.rates ?? true} newItem={isSuper} required={kind !== "MEDIA"} />}
          {rateMissing && <p className="text-xs text-muted-foreground">Still needed: minimum rate.</p>}
          {!!shown?.customers?.length && <p className="text-sm">The cash customer{shown.customers.length === 1 ? "" : "s"} {shown.customers.join(", ")} will be added with it.</p>}
          {locationGaps.length > 0 && <p className="text-xs text-muted-foreground">Still needed: {locationGaps.join(", ")}.</p>}
          {!existing && kind === "CLIENT" && clientMissing(details).length > 0 && (
            <p className="text-xs text-muted-foreground">Still needed: {clientMissing(details).join(", ")}.</p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={approve.isPending}>Cancel</Button>
            <Button type="button" variant="destructive" onClick={() => shown && onReject(shown)} disabled={approve.isPending}>
              <X className="mr-1 h-4 w-4" aria-hidden /> Reject
            </Button>
            <Button type="submit" disabled={!canAdd}>
              {approve.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Add
            </Button>
          </DialogFooter>
        </form>
        </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function RejectDialog({ request, onClose, decider }: { request: NameRequest | null; onClose: () => void; decider?: NameDecider }) {
  const replace = useReplaceRequest();
  const [reason, setReason] = useState("");
  const [openedFor, setOpenedFor] = useState<NameRequest | null>(null);
  if (request && openedFor !== request) {
    setOpenedFor(request);
    setReason("");
  } else if (!request && openedFor) {
    setOpenedFor(null);
  }
  const shown = request ?? openedFor;

  const reject = useMutation({
    mutationFn: async () => {
      if (decider) {
        await decider.reject(shown!.id, reason.trim());
        decider.onDone();
      } else replace((await rejectNameRequest(shown!.id, reason.trim())).request);
    },
    onSuccess: () => {
      toast.success("Request rejected", { description: "The person who asked has been told why." });
      onClose();
    },
    onError: (err) => toast.error(errorText(err, "Could not reject it")),
  });

  return (
    <Dialog open={!!request} onOpenChange={(o) => !o && !reject.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reject "{shown?.name}"</DialogTitle>
          <DialogDescription>Say why, so {shown?.requester?.name ?? "the person"} knows what to use instead.{!!shown?.customers?.length && ` The cash customer${shown.customers.length === 1 ? "" : "s"} waiting for it (${shown.customers.join(", ")}) will be rejected too.`}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim().length >= 3) reject.mutate();
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="rq-reason">Reason</Label>
            <Textarea
              id="rq-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder='e.g. Use "Big C" — it is the same client.'
              maxLength={300}
              rows={3}
              autoFocus
            />
            {!decider && <div><LibrarySearch size="sm" /></div>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={reject.isPending}>Cancel</Button>
            <Button type="submit" variant="destructive" disabled={reason.trim().length < 3 || reject.isPending}>
              {reject.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Reject
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
