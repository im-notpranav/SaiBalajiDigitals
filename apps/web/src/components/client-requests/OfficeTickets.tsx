import { NameText } from "@/components/common/NameText";
import { useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, ChevronRight, FileSignature, Pencil, Phone, PlusCircle, ScanSearch, UserPlus, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NoMatch, TableSearch, useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { StepDialog } from "@/components/leads/LeadDetailPage";
import {
  fetchOfficeTicket,
  fetchOfficeTicketOptions,
  fetchOfficeTickets,
  fetchTicketLimits,
  officeTicketStep,
  saveTicketLimits,
  type OfficeStep,
  type OfficeTicket,
  type TicketFilters,
  type TicketLimits,
  type TicketType,
} from "@/api/clientRequests";
import { QUOTATION_STATUS_LABELS } from "@/api/quotations";
import { rowOpen } from "@/hooks/useRowLink";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { Facts, mapUrl, MapLink, Pager, Panel, STATUS_LABELS, TicketBadge, TicketHistory, TicketPhotos, TicketThread, when, WordsDialog } from "./ticket-bits";

/** Our side: the CSM's and the Admin's copy of the requests, and the Super Admin's complaints. */
export type TicketBaseRoute = "/employee/client-requests" | "/admin/client-requests" | "/admin/complaints";
const itemOf = (base: TicketBaseRoute) => `${base}/$id` as "/admin/client-requests/$id";
const typeOf = (base: TicketBaseRoute): TicketType => (base === "/admin/complaints" ? "complaint" : "request");

const LateMark = () => (
  <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-semibold text-destructive">
    <AlertTriangle className="h-3 w-3" aria-hidden /> Late
  </span>
);
const AskMark = () => <span className="inline-flex rounded-full bg-brand-orange/20 px-2 py-0.5 text-xs font-semibold text-orange-800 dark:text-orange-300">Decline asked</span>;

export function OfficeTicketsPage({ base }: { base: TicketBaseRoute }) {
  const { user } = useAuth();
  const type = typeOf(base);
  const complaint = type === "complaint";
  const allowed = !complaint || !!user?.is_super_admin;
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");
  const [f, setF] = useState<TicketFilters>({ type, state: "open", q: "", page: 1 });
  useEffect(() => {
    const t = setTimeout(() => setF((p) => (p.q === typed.trim() ? p : { ...p, q: typed.trim(), page: 1 })), 300);
    return () => clearTimeout(t);
  }, [typed]);
  const list = useQuery({ queryKey: ["office-tickets", f], queryFn: () => fetchOfficeTickets(f), placeholderData: keepPreviousData, refetchInterval: 60_000, enabled: allowed });
  const t = useTableTools(list.data?.tickets, {
    Number: (r) => r.ticket_no,
    Sent: { date: (r) => r.created_at },
    Client: (r) => r.client.name,
    Type: (r) => r.complaint_label ?? r.kind_label,
    Store: (r) => r.store_name ?? "",
    Order: (r) => r.order_no ?? "",
    CSM: (r) => r.csm ?? "Not assigned",
    Status: (r) => STATUS_LABELS[r.status],
  });
  const heads = (["Number", "Status", "Sent", "Client", "Type", "Store", "Order", "CSM"] as const).filter((h) => h !== "CSM" || base === "/admin/client-requests");
  if (!allowed) return <EmptyState title="Complaints are for the Super Admin only" description="Client requests are on their own page." />;

  return (
    <>
      <PageHeader
        title={complaint ? "Client Complaints" : "Client Requests"}
        description={
          complaint
            ? "Sent by clients from their login. Only the Super Admin sees these."
            : base === "/employee/client-requests"
              ? "What your clients asked for. Send a Recce or make the quotation straight from the request; accept the others first."
              : "What clients asked for from their login. Their CSM does each one."
        }
        crumbs={[{ label: complaint ? "Client Complaints" : "Client Requests" }]}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <ViewTabs
          label="Which ones"
          views={[
            { key: "open", label: "Open" },
            { key: "closed", label: "Closed" },
            { key: "all", label: "All" },
          ]}
          value={f.state}
          onChange={(state) => setF((p) => ({ ...p, state, page: 1 }))}
        />
        <TableSearch value={typed} onChange={setTyped} placeholder="Search number, client, store or order" className="max-w-md" />
      </div>
      {list.isLoading ? (
        <LoadingState label="Loading…" />
      ) : !list.data ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data.tickets.length ? (
        <EmptyState title={complaint ? "No complaints here" : "No requests here"} description={f.q || f.state !== "open" ? "Change the search or the tab to see others." : "What clients send from their login appears here."} />
      ) : (
        <div className="space-y-3">
          <div className="space-y-2 md:hidden">
            {t.rows.map((r) => (
              <Link key={r.id} to={itemOf(base)} params={{ id: String(r.id) }} className="surface-panel flex items-center gap-3 p-3 active:bg-muted/50">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-primary">{r.ticket_no}</span>
                    <TicketBadge status={r.status} />
                    {r.late && <LateMark />}
                    {r.decline_asked && <AskMark />}
                  </div>
                  <p className="truncate text-sm font-medium"><NameText>{r.client.name}</NameText></p>
                  <p className="truncate text-xs text-muted-foreground">
                    {r.complaint_label ?? r.kind_label}
                    {r.store_name && ` · ${r.store_name}`}
                    {r.area_name && `, ${r.area_name}`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {when(r.created_at)}
                    {base === "/admin/client-requests" && ` · CSM: ${r.csm ?? "not assigned"}`}
                  </p>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              </Link>
            ))}
          </div>
          {t.clearFilters}
          <div className="surface-panel hidden md:block">
            <ScrollTable label={complaint ? "Complaints" : "Requests"}>
              <table className="w-full min-w-[900px] text-sm">
                <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                  <tr>
                    {heads.map((h) => (
                      <th key={h} className="whitespace-nowrap px-3 py-2">
                        {h}
                        {t.filter(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {t.rows.length === 0 && <NoMatch cols={heads.length} />}
                  {t.rows.map((r) => {
                    const { className, ...row } = rowOpen(() => navigate({ to: itemOf(base), params: { id: String(r.id) } }));
                    return (
                      <tr key={r.id} {...row} className={cn("border-b last:border-0 hover:bg-muted/40 [&>td]:px-3 [&>td]:py-2", className)}>
                        <td className="whitespace-nowrap font-semibold text-primary">{r.ticket_no}</td>
                        <td>
                          <span className="flex flex-wrap gap-1">
                            <TicketBadge status={r.status} />
                            {r.late && <LateMark />}
                            {r.decline_asked && <AskMark />}
                          </span>
                        </td>
                        <td className="whitespace-nowrap">{when(r.created_at)}</td>
                        <td className="max-w-[220px] font-medium"><NameText>{r.client.name}</NameText></td>
                        <td>{r.complaint_label ?? r.kind_label}</td>
                        <td>
                          {r.store_name ?? "–"}
                          {r.area_name && <span className="block text-xs text-muted-foreground"><NameText>{r.area_name}</NameText></span>}
                        </td>
                        <td className="whitespace-nowrap">{r.order_no ?? "–"}</td>
                        {base === "/admin/client-requests" && <td>{r.csm ?? <span className="text-muted-foreground">Not assigned</span>}</td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </ScrollTable>
          </div>
          <Pager page={f.page} pages={list.data.pages} onPage={(page) => setF((p) => ({ ...p, page }))} />
        </div>
      )}
    </>
  );
}

type Dialog = "edit" | "accept" | "resolve" | "ask-decline" | "decline" | "keep" | "assign" | "recce" | null;
const DONE: Record<OfficeStep, string | null> = {
  messages: null,
  edit: "Details saved. The client sees the change.",
  accept: "Request accepted. The client is told.",
  resolve: "Marked as resolved. The client is told.",
  "ask-decline": "The Admin is asked to decline it.",
  decline: "Declined. The client is told.",
  keep: "The CSM is told to go on with it.",
  assign: "Given to the CSM.",
  recce: "Recce given out.",
};

export function OfficeTicketPage({ base, id }: { base: TicketBaseRoute; id: number }) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<Dialog>(null);
  const q = useQuery({ queryKey: ["office-ticket", id], queryFn: () => fetchOfficeTicket(id), refetchInterval: 30_000 });
  const step = useMutation({
    mutationFn: (s: { step: OfficeStep; data?: object }) => officeTicketStep(id, s.step, s.data),
    onSuccess: (t, s) => {
      qc.setQueryData(["office-ticket", id], t);
      qc.invalidateQueries({ queryKey: ["office-tickets"] });
      qc.invalidateQueries({ queryKey: ["ticket-counts"] });
      if (DONE[s.step]) toast.success(DONE[s.step]);
      setDialog(null);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  if (q.isLoading) return <LoadingState label="Loading…" />;
  if (!q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const t = q.data;
  const { can } = t;
  const complaint = t.kind === "COMPLAINT";
  const office = base === "/employee/client-requests" ? "/employee" : "/admin";
  const orderTo = office === "/admin" ? "/admin/orders/$id" : "/employee/orders/$id";
  const link = "font-semibold text-primary underline-offset-2 hover:underline";
  const close = () => setDialog(null);
  /** A Recce or an estimation asked for: sending the Recce or making the quotation accepts it. */
  const direct = t.kind === "RECCE" || t.kind === "ESTIMATION";
  const run = (s: OfficeStep, key: "reason" | "note") => ({ isPending: step.isPending, mutate: (text: string) => step.mutate({ step: s, data: { [key]: text } }) });
  const newQuote = office === "/admin" ? "/admin/quotations/new" : "/employee/quotations/new";

  return (
    <>
      <PageHeader
        title={`${t.ticket_no} · ${t.client.name}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <TicketBadge status={t.status} />
            {t.late && <LateMark />}
            {t.chargeable != null && <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold">{t.chargeable ? "Chargeable repair" : "Free repair"}</span>}
            <span>
              {t.complaint_label ?? t.kind_label}, sent {when(t.created_at)}
            </span>
          </span>
        }
        crumbs={[{ label: complaint ? "Client Complaints" : "Client Requests", to: base }, { label: t.ticket_no }]}
      />

      <div className="mb-5 flex flex-wrap gap-2 empty:hidden [&>*]:flex-1 sm:[&>*]:flex-none">
        {can.accept && (
          <Button variant={direct ? "outline" : "default"} onClick={() => setDialog("accept")}>
            <CheckCircle2 className="mr-1.5 h-4 w-4" /> Accept request
          </Button>
        )}
        {can.recce && (
          <Button variant={t.kind === "RECCE" && !t.recces.length ? "default" : "outline"} onClick={() => setDialog("recce")}>
            <ScanSearch className="mr-1.5 h-4 w-4" /> Send for Recce
          </Button>
        )}
        {can.quote && (
          <Button asChild variant={t.kind === "ESTIMATION" && !t.quotations.length ? "default" : "outline"}>
            <Link to={newQuote} search={{ request: t.id }}>
              <FileSignature className="mr-1.5 h-4 w-4" /> Make quotation
            </Link>
          </Button>
        )}
        {can.order && (
          <Button asChild variant="outline">
            <Link to="/employee/new-order" search={{ request: t.id }}>
              <PlusCircle className="mr-1.5 h-4 w-4" /> Create order
            </Link>
          </Button>
        )}
        {can.edit && (
          <Button variant="outline" onClick={() => setDialog("edit")}>
            <Pencil className="mr-1.5 h-4 w-4" /> Edit details
          </Button>
        )}
        {can.assign && (
          <Button variant={t.csms.length ? "outline" : "default"} onClick={() => setDialog("assign")}>
            <UserPlus className="mr-1.5 h-4 w-4" /> {t.csms.length ? "Change CSM" : "Give to a CSM"}
          </Button>
        )}
        {can.resolve && (
          <Button variant={complaint ? "default" : "outline"} onClick={() => setDialog("resolve")}>
            <CheckCircle2 className="mr-1.5 h-4 w-4" /> Mark resolved
          </Button>
        )}
        {can.keep && (
          <Button variant="outline" onClick={() => setDialog("keep")}>
            Do not decline
          </Button>
        )}
        {can.ask_decline && (
          <Button variant="outline" onClick={() => setDialog("ask-decline")}>
            <XCircle className="mr-1.5 h-4 w-4" /> Ask Admin to decline
          </Button>
        )}
        {can.decline && (
          <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => setDialog("decline")}>
            <XCircle className="mr-1.5 h-4 w-4" /> Decline
          </Button>
        )}
      </div>

      {t.decline_ask && (
        <p className="mb-5 rounded-xl border border-brand-orange/50 bg-brand-orange/10 p-3 text-sm">
          <span className="font-semibold">The CSM asks the Admin to decline it:</span> {t.decline_ask.reason}
        </p>
      )}
      {t.close_note && (
        <p className={cn("mb-5 rounded-xl border p-3 text-sm", t.status === "RESOLVED" ? "border-success/40 bg-success/10" : "border-destructive/40 bg-destructive/10")}>
          <span className="font-semibold">{STATUS_LABELS[t.status]}:</span> {t.close_note}
          {t.closed_at && <span className="block text-xs text-muted-foreground">{when(t.closed_at)}</span>}
        </p>
      )}
      {t.status === "OPEN" && !t.late && (
        <p className="mb-5 text-sm text-muted-foreground">
          {complaint ? "Reply" : t.kind === "RECCE" ? "Send the Recce" : t.kind === "ESTIMATION" ? "Send a Recce or make the quotation" : "Accept it"} within {t.limit_hours} hours of its arrival.
        </p>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div className="grid gap-5">
          <Panel title="Details">
            {(t.contact_phone || t.sent_by.phone) && (
              <Button asChild size="sm" variant="outline" className="mb-4">
                <a href={`tel:${t.contact_phone ?? t.sent_by.phone}`}>
                  <Phone className="mr-1.5 h-4 w-4" /> Call
                </a>
              </Button>
            )}
            <Facts
              rows={[
                ["Client", t.client.name],
                ["Sent by", t.sent_by.name],
                [
                  "About order",
                  t.order && (
                    <Link to={orderTo} params={{ id: String(t.order.id) }} className={link}>
                      {t.order.order_no}
                    </Link>
                  ),
                ],
                ["CSM", complaint ? null : t.csms.join(", ") || "Not assigned yet"],
                ["Store", t.store_name],
                ["Area", t.area_name],
                ["Address", t.address],
                ["Map location", t.lat != null && t.lng != null && <MapLink lat={t.lat} lng={t.lng} />],
                ["Contact person", t.contact_name],
                ["Contact number", t.contact_phone],
                [complaint ? "What went wrong" : "What needs to be done", t.description, true],
              ]}
            />
            {t.photos.length > 0 && (
              <div className="mt-4">
                <TicketPhotos side="office" id={t.id} photos={t.photos} />
              </div>
            )}
          </Panel>
          <Work t={t} office={office} orderTo={orderTo} newQuote={newQuote} link={link} />
          <TicketHistory rows={t.history} />
        </div>
        <TicketThread
          note={complaint ? "Between the client and the Super Admin. The client sees your reply as Sai Balaji Digitals." : "Seen by the client, the CSM, the Admin and the Operations Head. The client sees replies as Sai Balaji Digitals."}
          messages={t.messages}
          open={can.message}
          send={(body) => step.mutateAsync({ step: "messages", data: { body } })}
        />
      </div>

      {dialog === "edit" && <EditDialog t={t} pending={step.isPending} onSave={(data) => step.mutate({ step: "edit", data })} onClose={close} />}
      {dialog === "accept" && <AcceptDialog t={t} pending={step.isPending} onAccept={(chargeable) => step.mutate({ step: "accept", data: { chargeable } })} onClose={close} />}
      {dialog === "resolve" && <WordsDialog title={`Mark ${t.ticket_no} as resolved`} description="The client reads this note, and can reopen it within 7 days." label="What was done?" action="Mark resolved" step={run("resolve", "note")} onClose={close} />}
      {dialog === "ask-decline" && <WordsDialog title="Ask the Admin to decline it" description="The client is not told of this. Only the Admin can decline a request." label="Why should it be declined?" action="Ask Admin" step={run("ask-decline", "reason")} onClose={close} />}
      {dialog === "decline" && <WordsDialog title={`Decline ${t.ticket_no}`} description="The client reads this reason. A declined request cannot be reopened." label="Reason for the client" action="Decline" danger step={run("decline", "reason")} onClose={close} />}
      {dialog === "keep" && <WordsDialog title="Do not decline it" description="The CSM is told to go on with it. The client is not told." label="Why should it go on?" action="Tell the CSM" step={run("keep", "reason")} onClose={close} />}
      {dialog === "assign" && <AssignDialog pending={step.isPending} onAssign={(csm_user_id) => step.mutate({ step: "assign", data: { csm_user_id } })} onClose={close} />}
      {dialog === "recce" && <RecceDialog t={t} pending={step.isPending} onSend={(data) => step.mutate({ step: "recce", data })} onClose={close} />}
    </>
  );
}

/** The Recces, quotations and orders made from the request. */
function Work({ t, office, orderTo, newQuote, link }: { t: OfficeTicket; office: "/employee" | "/admin"; orderTo: "/admin/orders/$id" | "/employee/orders/$id"; newQuote: "/admin/quotations/new" | "/employee/quotations/new"; link: string }) {
  if (!t.recces.length && !t.quotations.length && !t.orders.length) return null;
  const line = "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3 text-sm";
  return (
    <Panel title="Work on this request">
      <ul className="grid gap-2">
        {t.recces.map((r) => (
          <li key={`r${r.id}`} className={line}>
            <ScanSearch className="h-4 w-4 text-brand-orange" aria-hidden />
            <span className="font-semibold">{r.recce_no ?? "Recce"}</span>
            <span>
              {r.store_name} · {r.by}
            </span>
            <span className="text-muted-foreground">{r.status === "SUBMITTED" ? "Submitted" : "Waiting for the Paster"}</span>
            {t.can.quote && r.status === "SUBMITTED" && (
              <Button asChild size="sm" variant="outline" className="ml-auto">
                <Link to={newQuote} search={{ recces: String(r.id), request: t.id }}>
                  Make quotation
                </Link>
              </Button>
            )}
          </li>
        ))}
        {t.quotations.map((x) => (
          <li key={`q${x.id}`} className={line}>
            <FileSignature className="h-4 w-4 text-primary" aria-hidden />
            <Link to={office === "/admin" ? "/admin/quotations/$id" : "/employee/quotations/$id"} params={{ id: String(x.id) }} className={link}>
              {x.quote_no}
              {x.revision ? ` Rev ${x.revision}` : ""}
            </Link>
            <span>{QUOTATION_STATUS_LABELS[x.status]}</span>
          </li>
        ))}
        {t.orders.map((o) => (
          <li key={`o${o.id}`} className={line}>
            <PlusCircle className="h-4 w-4 text-primary" aria-hidden />
            <Link to={orderTo} params={{ id: String(o.id) }} className={link}>
              {o.order_no}
            </Link>
            <span>{o.stage}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function AcceptDialog({ t, pending, onAccept, onClose }: { t: OfficeTicket; pending: boolean; onAccept: (chargeable: boolean | null) => void; onClose: () => void }) {
  const [charge, setCharge] = useState<boolean | null>(null);
  const repair = t.kind === "REPAIR";
  return (
    <StepDialog title={`Accept ${t.ticket_no}`} description="The client is told that work on it has started." action="Accept" ready={!repair || charge != null} step={{ isPending: pending, mutate: () => onAccept(charge) }} onClose={onClose}>
      {repair && (
        <div className="grid gap-1.5">
          <Label>Is this repair free or chargeable? *</Label>
          <div className="grid grid-cols-2 gap-2" role="group" aria-label="Free or chargeable">
            {([false, true] as const).map((v) => (
              <Button key={String(v)} type="button" variant={charge === v ? "default" : "outline"} aria-pressed={charge === v} onClick={() => setCharge(v)}>
                {v ? "Chargeable" : "Free"}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">The client sees only the word, never an amount.</p>
        </div>
      )}
    </StepDialog>
  );
}

const useOptions = () => useQuery({ queryKey: ["office-ticket-options"], queryFn: fetchOfficeTicketOptions, staleTime: 60_000 });

function AssignDialog({ pending, onAssign, onClose }: { pending: boolean; onAssign: (id: number) => void; onClose: () => void }) {
  const csms = useOptions().data?.csms ?? [];
  const [csm, setCsm] = useState("");
  return (
    <StepDialog title="Give it to a CSM" description="This client has no CSM. This gives only this request; set the client's CSM in Master Library." action="Give" ready={!!csm} step={{ isPending: pending, mutate: () => onAssign(Number(csm)) }} onClose={onClose}>
      <div className="grid gap-1.5">
        <Label htmlFor="ticket-csm">CSM *</Label>
        <Combobox id="ticket-csm" listOnly value={csm} onChange={setCsm} options={csms.map((c) => String(c.id))} labelOf={(v) => csms.find((c) => String(c.id) === v)?.name ?? ""} placeholder="Pick the CSM" className="w-full" />
      </div>
    </StepDialog>
  );
}

/** Puts right what the client typed. The client reads what it says now; what it said before stays in our history. */
function EditDialog({ t, pending, onSave, onClose }: { t: OfficeTicket; pending: boolean; onSave: (data: object) => void; onClose: () => void }) {
  const options = useOptions().data;
  const [f, setF] = useState({
    store_name: t.store_name ?? "",
    area_name: t.area_name ?? "",
    address: t.address ?? "",
    contact_name: t.contact_name ?? "",
    contact_phone: t.contact_phone ?? "",
    description: t.description,
  });
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const changed = (Object.keys(f) as (keyof typeof f)[]).some((k) => f[k].trim() !== (t[k] ?? ""));
  const text = (k: "store_name" | "address" | "contact_name" | "contact_phone", label: string, max: number) => (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={`te-${k}`}>{label}</Label>
      <Input id={`te-${k}`} value={f[k]} maxLength={max} onChange={(e) => set(k)(e.target.value)} />
    </div>
  );
  return (
    <StepDialog
      title={`Edit ${t.ticket_no}`}
      description="The client sees the new details."
      action="Save"
      ready={changed && !!f.store_name.trim() && (t.kind !== "RECCE" || !!f.area_name.trim()) && f.description.trim().length >= 5}
      step={{ isPending: pending, mutate: () => onSave(f) }}
      onClose={onClose}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {text("store_name", "Store name *", 120)}
        <div className="grid content-start gap-1.5">
          <Label htmlFor="te-area">Area{t.kind === "RECCE" && " *"}</Label>
          <Combobox id="te-area" value={f.area_name} onChange={(v) => set("area_name")(v.slice(0, 80))} options={options?.areas ?? []} placeholder="Pick the area" className="w-full" />
        </div>
        {text("contact_name", "Contact person", 80)}
        {text("contact_phone", "Contact number", 20)}
      </div>
      {text("address", "Address", 300)}
      <div className="grid gap-1.5">
        <Label htmlFor="te-description">What needs to be done *</Label>
        <Textarea id="te-description" rows={4} maxLength={2000} value={f.description} onChange={(e) => set("description")(e.target.value)} />
      </div>
    </StepDialog>
  );
}

function RecceDialog({ t, pending, onSend, onClose }: { t: OfficeTicket; pending: boolean; onSend: (data: object) => void; onClose: () => void }) {
  const options = useOptions().data;
  const people = options?.surveyors ?? [];
  // The Paster gets the map point too: as the address when none was written, else with the remarks.
  const map = t.lat != null && t.lng != null ? mapUrl(t.lat, t.lng) : "";
  const [f, setF] = useState({
    store_name: t.store_name ?? "",
    address: t.address ?? map,
    manager_name: t.contact_name ?? "",
    manager_phone: t.contact_phone ?? "",
    notes: map && t.address ? `${t.description.slice(0, 900)}\nMap: ${map}` : t.description.slice(0, 1000),
  });
  const [picked, setArea] = useState<string | null>(null);
  // Only an area in Locations can be sent; the client may have typed another.
  const listed = options?.areas.find((a) => a.toLowerCase() === t.area_name?.toLowerCase());
  const area = picked ?? listed ?? "";
  const [paster, setPaster] = useState("");
  const text = (k: "store_name" | "address" | "manager_name" | "manager_phone", label: string, max: number) => (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={`tr-${k}`}>{label}</Label>
      <Input id={`tr-${k}`} value={f[k]} maxLength={max} onChange={(e) => setF((p) => ({ ...p, [k]: e.target.value }))} />
    </div>
  );
  return (
    <StepDialog title="Send for Recce" description="The Paster or Helper is told at once. The client sees that a site visit is arranged." action="Send" ready={!!f.store_name.trim() && !!area && !!paster} step={{ isPending: pending, mutate: () => onSend({ ...f, area_name: area, paster_id: Number(paster) }) }} onClose={onClose}>
      <div className="grid gap-4 sm:grid-cols-2">
        {text("store_name", "Store name *", 120)}
        <div className="grid content-start gap-1.5">
          <Label htmlFor="tr-area">Area *</Label>
          <Combobox id="tr-area" listOnly value={area} onChange={setArea} options={options?.areas ?? []} placeholder="Pick the area" className="w-full" />
          {t.area_name && options && !listed && (
            <p className="text-xs text-muted-foreground">
              The client wrote "<NameText>{t.area_name}</NameText>", which is not in Locations.
            </p>
          )}
        </div>
        {text("manager_name", "Contact person", 80)}
        {text("manager_phone", "Contact number", 20)}
      </div>
      {text("address", "Address", 300)}
      <div className="grid gap-1.5">
        <Label htmlFor="tr-paster">Paster or Helper *</Label>
        <Combobox
          id="tr-paster"
          listOnly
          value={paster}
          onChange={setPaster}
          options={people.map((p) => String(p.id))}
          labelOf={(v) => {
            const p = people.find((x) => String(x.id) === v);
            return p ? `${p.name} (${p.username})` : "";
          }}
          placeholder="Pick who does it"
          className="w-full"
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="tr-notes">Remarks for the Paster</Label>
        <Textarea id="tr-notes" rows={3} maxLength={1000} value={f.notes} onChange={(e) => setF((p) => ({ ...p, notes: e.target.value }))} />
      </div>
    </StepDialog>
  );
}

/** Settings: how long a request or complaint may wait before the late alert goes. */
export function TicketLimitsCard() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ["ticket-limits"], queryFn: fetchTicketLimits });
  const [draft, setDraft] = useState<Partial<Record<keyof TicketLimits, string>>>({});
  const shown = (k: keyof TicketLimits) => draft[k] ?? (data ? String(data[k]) : "");
  const next: TicketLimits = { request_hours: Number(shown("request_hours")), complaint_hours: Number(shown("complaint_hours")) };
  const valid = (["request_hours", "complaint_hours"] as const).every((k) => /^\d+$/.test(shown(k)) && next[k] >= 1 && next[k] <= 720);
  const changed = !!data && (next.request_hours !== data.request_hours || next.complaint_hours !== data.complaint_hours);
  const save = useMutation({
    mutationFn: saveTicketLimits,
    onSuccess: (r) => {
      qc.setQueryData(["ticket-limits"], r);
      setDraft({});
      toast.success("Time limits saved");
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  const field = (k: keyof TicketLimits, label: string) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`limit-${k}`}>{label} (hours)</Label>
      <Input id={`limit-${k}`} inputMode="numeric" className="w-28 font-mono" value={shown(k)} disabled={!data} onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value.trim() }))} />
    </div>
  );
  return (
    <div className="surface-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">Client requests and complaints</h3>
      <p className="mb-4 text-xs text-muted-foreground">
        The longest each may wait, nights and Sundays counted. A late request alerts its CSM and the Operations Head. A late complaint alerts only the Super Admin.
      </p>
      {error && <p className="mb-3 text-xs text-destructive">{friendlyError(error)}</p>}
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && changed) save.mutate(next);
        }}
      >
        {field("request_hours", "Accept a request")}
        {field("complaint_hours", "Answer a complaint")}
        <Button type="submit" className="rounded-xl" disabled={!valid || !changed || save.isPending}>
          Save
        </Button>
      </form>
      {data && !valid && <p className="mt-2 text-xs text-destructive">Use whole numbers from 1 to 720.</p>}
    </div>
  );
}
