import { NameText } from "@/components/common/NameText";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import { FileSignature, Loader2, Mail, MessageCircle, Pencil, Phone, PhoneCall, PlusCircle, RotateCcw, ScanSearch, Send, UserPlus, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import {
  addLeadFollowUp,
  assignLead,
  fetchLead,
  loseLead,
  METHOD_LABELS,
  reopenLead,
  requestLeadRecce,
  sendLeadMessage,
  type FollowUpMethod,
  type Lead,
} from "@/api/leads";
import { QUOTATION_STATUS_LABELS } from "@/api/quotations";
import { useAuth } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { LeadFormDialog } from "./LeadForm";
import { addDays, dayMonth, LateMark, leadListRoute, LeadStatusBadge, StageStrip, todayIst, useLeadOptions, type LeadBase } from "./lead-bits";

type Open = "edit" | "assign" | "follow_up" | "recce" | "lose" | "reopen" | null;
const when = (iso: string) => format(new Date(iso), "dd MMM yyyy, h:mm a");
const nth = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

export function LeadDetailPage({ base, id }: { base: LeadBase; id: number }) {
  const { user } = useAuth();
  const [dialog, setDialog] = useState<Open>(null);
  // Looked at again while open, so a new chat message or step shows by itself.
  const q = useQuery({ queryKey: ["lead", id], queryFn: () => fetchLead(id), refetchInterval: 30_000 });
  const close = () => setDialog(null);

  if (q.isLoading) return <LoadingState label="Loading the lead…" />;
  if (!q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const l = q.data;
  const can = l.can;
  // Quotations and orders open in the CSM's or the Admin's own pages.
  const office = base === "/telecaller" ? null : base;

  return (
    <>
      <PageHeader
        title={`${l.lead_no} · ${l.company_name}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <LeadStatusBadge status={l.status} />
            <LateMark stages={l.late} />
            <span>
              Added {when(l.created_at)} by {l.creator.name}
            </span>
          </span>
        }
        crumbs={[{ label: "Leads", to: leadListRoute(base) }, { label: l.lead_no }]}
      />

      <div className="mb-5 flex flex-wrap gap-2 empty:hidden [&>*]:flex-1 sm:[&>*]:flex-none">
        {can.follow_up && (
          <Button onClick={() => setDialog("follow_up")}>
            <PhoneCall className="mr-1.5 h-4 w-4" /> Add {nth(l.follow_ups + 1)} follow-up
          </Button>
        )}
        {can.quote && office && (
          <Button asChild variant="outline">
            <Link to={office === "/admin" ? "/admin/quotations/new" : "/employee/quotations/new"} search={{ lead: l.id }}>
              <FileSignature className="mr-1.5 h-4 w-4" /> Make quotation
            </Link>
          </Button>
        )}
        {can.recce && (
          <Button variant="outline" onClick={() => setDialog("recce")}>
            <ScanSearch className="mr-1.5 h-4 w-4" /> Send for Recce
          </Button>
        )}
        {can.order && user?.role === "CSM" && (
          <Button asChild variant="outline">
            <Link to="/employee/new-order" search={{ lead: l.id }}>
              <PlusCircle className="mr-1.5 h-4 w-4" /> Create order
            </Link>
          </Button>
        )}
        {can.assign && (
          <Button variant={l.csm ? "outline" : "default"} onClick={() => setDialog("assign")}>
            <UserPlus className="mr-1.5 h-4 w-4" /> {l.csm ? "Change CSM" : "Assign to CSM"}
          </Button>
        )}
        {can.edit && (
          <Button variant="outline" onClick={() => setDialog("edit")}>
            <Pencil className="mr-1.5 h-4 w-4" /> Edit
          </Button>
        )}
        {can.lose && (
          <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => setDialog("lose")}>
            <XCircle className="mr-1.5 h-4 w-4" /> Close as lost
          </Button>
        )}
        {can.reopen && (
          <Button onClick={() => setDialog("reopen")}>
            <RotateCcw className="mr-1.5 h-4 w-4" /> Reopen lead
          </Button>
        )}
      </div>

      {l.status === "CONVERTED" && (
        <p className="mb-5 rounded-xl border border-success/40 bg-success/10 p-3 text-sm">
          Converted to order{" "}
          {l.order_id && office ? (
            <Link to={office === "/admin" ? "/admin/orders/$id" : "/employee/orders/$id"} params={{ id: String(l.order_id) }} className="font-semibold text-primary underline-offset-2 hover:underline">
              {l.order_no}
            </Link>
          ) : (
            <span className="font-semibold">{l.order_no}</span>
          )}
          {l.closed_at && ` on ${when(l.closed_at)}`}.
        </p>
      )}
      {l.status === "LOST" && (
        <p className="mb-5 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm">
          <span className="font-semibold">Lost: {l.lost_reason}.</span> {l.lost_remark}
          {l.closed_at && <span className="block text-xs text-muted-foreground">{when(l.closed_at)}</span>}
        </p>
      )}

      <section className="mb-5">
        <h2 className="mb-2 text-sm font-semibold">Turnaround time{l.round > 1 ? ` since it was reopened (round ${l.round})` : ""}</h2>
        <StageStrip stages={l.stages} />
      </section>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div className="grid gap-5">
          <Details l={l} />
          <Panel title={`Follow-ups (${l.follow_ups})`} aside={l.next_follow_up && <span className={cn("text-sm", l.follow_up_due ? "font-semibold text-destructive" : "text-muted-foreground")}>Next: {dayMonth(l.next_follow_up)}</span>}>
            {l.follow_up_list.length === 0 ? (
              <p className="text-sm text-muted-foreground">No follow-up yet.</p>
            ) : (
              <ol className="grid gap-3">
                {[...l.follow_up_list].reverse().map((f) => (
                  <li key={f.id} className="rounded-lg border p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-semibold text-primary">{nth(f.seq)} follow-up</span>
                      <span className="rounded-full bg-brand-orange/15 px-2 py-0.5 text-xs font-medium text-orange-800 dark:text-orange-300">{METHOD_LABELS[f.method]}</span>
                      <span className="text-xs text-muted-foreground">
                        {when(f.at)}
                        {f.by && ` · ${f.by}`}
                        {l.round > 1 && ` · round ${f.round}`}
                      </span>
                    </div>
                    <p className="mt-1 whitespace-pre-line break-words">{f.notes}</p>
                    <p className="mt-1 text-xs text-muted-foreground">Next follow-up set for {dayMonth(f.next_date)}</p>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
          <Work l={l} office={office} />
          <Panel title="History">
            <ol className="grid gap-2 border-l-2 border-primary/30 pl-4 text-sm">
              {[...l.history].reverse().map((h) => (
                <li key={h.id}>
                  <p className="break-words">{h.text}</p>
                  <p className="text-xs text-muted-foreground">
                    {when(h.at)}
                    {h.by && ` · ${h.by}`}
                  </p>
                </li>
              ))}
            </ol>
          </Panel>
        </div>
        <Chat l={l} me={user?.id} />
      </div>

      {dialog === "edit" && <LeadFormDialog lead={l} onClose={close} onSaved={(saved) => (q.refetch(), saved && close())} />}
      {dialog === "assign" && <AssignDialog l={l} onClose={close} />}
      {dialog === "follow_up" && <FollowUpDialog l={l} onClose={close} />}
      {dialog === "recce" && <RecceDialog l={l} onClose={close} />}
      {dialog === "lose" && <LoseDialog l={l} onClose={close} />}
      {dialog === "reopen" && <ReopenDialog l={l} onClose={close} />}
    </>
  );
}

function Panel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="surface-panel p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Details({ l }: { l: Lead }) {
  const row = (label: string, value: ReactNode, wide = false) => (
    <div className={cn(wide && "sm:col-span-2")}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="whitespace-pre-line break-words text-sm font-medium">{value}</dd>
    </div>
  );
  return (
    <Panel title="Client details">
      <div className="mb-4 flex flex-wrap gap-2">
        <Button asChild size="sm" variant="outline">
          <a href={`tel:${l.mobile}`}>
            <Phone className="mr-1.5 h-4 w-4" /> Call
          </a>
        </Button>
        <Button asChild size="sm" variant="outline">
          <a href={`https://wa.me/${l.mobile.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer">
            <MessageCircle className="mr-1.5 h-4 w-4" /> WhatsApp
          </a>
        </Button>
        {l.email && (
          <Button asChild size="sm" variant="outline">
            <a href={`mailto:${l.email}`}>
              <Mail className="mr-1.5 h-4 w-4" /> Email
            </a>
          </Button>
        )}
      </div>
      <dl className="grid gap-3 sm:grid-cols-2">
        {row("Company", l.company_name)}
        {row("Person", l.contact_name)}
        {row("Mobile", l.mobile)}
        {row("Email", <span className="as-typed">{l.email ?? "–"}</span>)}
        {row("Area", l.area_name)}
        {row("Lead from", l.source)}
        {row("CSM", l.csm ? `${l.csm.name}${l.assigned_by ? ` (given by ${l.assigned_by})` : ""}` : "Not assigned yet")}
        {row("Added by", l.creator.name)}
        {row("Requirements", l.requirements, true)}
        {l.remarks && row("Remarks", l.remarks, true)}
      </dl>
    </Panel>
  );
}

/** The lead's quotations and Recces, each opening where this person may open it. */
function Work({ l, office }: { l: Lead; office: "/employee" | "/admin" | null }) {
  if (!l.quotations.length && !l.recces.length) return null;
  const line = "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3 text-sm";
  return (
    <Panel title="Quotations and Recces">
      <ul className="grid gap-2">
        {l.quotations.map((q) => (
          <li key={`q${q.id}`} className={line}>
            <FileSignature className="h-4 w-4 text-primary" aria-hidden />
            {office ? (
              <Link to={office === "/admin" ? "/admin/quotations/$id" : "/employee/quotations/$id"} params={{ id: String(q.id) }} className="font-semibold text-primary underline-offset-2 hover:underline">
                {q.quote_no}
                {q.revision ? ` Rev ${q.revision}` : ""}
              </Link>
            ) : (
              <span className="font-semibold">
                {q.quote_no}
                {q.revision ? ` Rev ${q.revision}` : ""}
              </span>
            )}
            <span>{QUOTATION_STATUS_LABELS[q.status]}</span>
            {q.grand_total != null && <span className="ml-auto font-semibold tabular-nums">{inr(q.grand_total)}</span>}
          </li>
        ))}
        {l.recces.map((r) => (
          <li key={`r${r.id}`} className={line}>
            <ScanSearch className="h-4 w-4 text-brand-orange" aria-hidden />
            <span className="font-semibold">{r.recce_no ?? "Recce"}</span>
            <span>
              {r.store_name} · {r.by}
            </span>
            <span className="text-muted-foreground">{r.status === "SUBMITTED" ? "Submitted" : "Waiting for the Paster"}</span>
            {l.can.quote && office && r.status === "SUBMITTED" && (
              <Button asChild size="sm" variant="outline" className="ml-auto">
                <Link to={office === "/admin" ? "/admin/quotations/new" : "/employee/quotations/new"} search={{ recces: String(r.id) }}>
                  Make quotation
                </Link>
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/* ------------------------------------------------------------------ chat */

function Chat({ l, me }: { l: Lead; me?: number }) {
  const [body, setBody] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const send = useStep(l, () => sendLeadMessage(l.id, body.trim()), null, () => setBody(""));
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [l.messages.length]);
  const go = (e: FormEvent) => {
    e.preventDefault();
    if (body.trim() && !send.isPending) send.mutate();
  };
  return (
    <section className="surface-panel flex flex-col p-4 lg:sticky lg:top-20">
      <h2 className="text-base font-semibold">Chat on this lead</h2>
      <p className="mb-3 text-xs text-muted-foreground">Seen by the CSM, the Telecaller who added it, the Operations Head and the Admin.</p>
      <div ref={box} className="grid max-h-[26rem] min-h-24 content-start gap-2 overflow-y-auto pr-1">
        {l.messages.length === 0 && <p className="text-sm text-muted-foreground">No messages yet.</p>}
        {l.messages.map((m) => {
          const mine = m.author_id === me;
          return (
            <div key={m.id} className={cn("max-w-[88%] rounded-xl px-3 py-2 text-sm", mine ? "justify-self-end bg-primary/15" : "justify-self-start bg-brand-orange/15")}>
              <p className="text-xs font-semibold">
                {mine ? "You" : m.author_name} <span className="font-normal text-muted-foreground">{roleLabel(m.author_role)}</span>
              </p>
              <p className="whitespace-pre-line break-words">{m.body}</p>
              <p className="text-[11px] text-muted-foreground">{when(m.at)}</p>
            </div>
          );
        })}
      </div>
      {l.can.message && (
        <form onSubmit={go} className="mt-3 flex items-end gap-2">
          <Textarea
            rows={2}
            maxLength={2000}
            value={body}
            aria-label="Message"
            placeholder="Ask or reply"
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) go(e);
            }}
          />
          <Button type="submit" size="icon" aria-label="Send" disabled={!body.trim() || send.isPending}>
            {send.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </Button>
        </form>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ steps */

/** Runs one step on the lead; the server's answer is the lead as it now stands. */
function useStep(l: Lead, run: () => Promise<Lead>, done: string | null, after: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (next) => {
      qc.setQueryData(["lead", l.id], next);
      qc.invalidateQueries({ queryKey: ["leads"] });
      if (done) toast.success(done);
      after();
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
}

/** One step in a small form. Client requests use it too. */
export function StepDialog({
  title,
  description,
  action,
  ready,
  step,
  danger,
  onClose,
  children,
}: {
  title: string;
  description: string;
  action: string;
  ready: boolean;
  step: { mutate: () => void; isPending: boolean };
  danger?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(o) => !o && !step.isPending && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !step.isPending) step.mutate();
          }}
        >
          {children}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={step.isPending}>
              Cancel
            </Button>
            <Button type="submit" variant={danger ? "destructive" : "default"} disabled={!ready || step.isPending}>
              {step.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Pick({ id, label, value, onChange, options, placeholder }: { id: string; label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; placeholder: string }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {/* The box reports "" while its options load, which is no choice. */}
      <Select value={value} onValueChange={(v) => v && onChange(v)}>
        <SelectTrigger id={id}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

type StepProps = { l: Lead; onClose: () => void };
const csmOptions = (csms: { id: number; name: string }[] | undefined) => (csms ?? []).map((c) => ({ value: String(c.id), label: c.name }));

function AssignDialog({ l, onClose }: StepProps) {
  const { user } = useAuth();
  const options = useLeadOptions();
  const [csm, setCsm] = useState("");
  const step = useStep(l, () => assignLead(l.id, Number(csm)), "Lead assigned", onClose);
  return (
    <StepDialog
      title={l.csm ? `Change the CSM of ${l.lead_no}` : `Assign ${l.lead_no}`}
      description={
        l.csm
          ? `${l.csm.name} has it now and will no longer see it.`
          : user?.role === "TELECALLER"
            ? "The CSM is told at once. After this only the Operations Head or the Admin can change the CSM."
            : "The CSM is told at once."
      }
      action="Assign"
      ready={!!csm}
      step={step}
      onClose={onClose}
    >
      <Pick id="assign-csm" label="CSM *" value={csm} onChange={setCsm} placeholder="Pick the CSM" options={csmOptions(options.data?.csms.filter((c) => c.id !== l.csm?.id))} />
    </StepDialog>
  );
}

function FollowUpDialog({ l, onClose }: StepProps) {
  const today = todayIst();
  const [method, setMethod] = useState<FollowUpMethod | "">("");
  const [notes, setNotes] = useState("");
  const [next, setNext] = useState("");
  const step = useStep(l, () => addLeadFollowUp(l.id, { method: method as FollowUpMethod, notes: notes.trim(), next_date: next }), "Follow-up saved", onClose);
  return (
    <StepDialog
      title={`${nth(l.follow_ups + 1)} follow-up`}
      description={`${l.contact_name}, ${l.company_name}, ${l.mobile}. The date and time are saved by themselves.`}
      action="Save follow-up"
      ready={!!method && !!notes.trim() && next >= today}
      step={step}
      onClose={onClose}
    >
      <div className="grid gap-1.5">
        <Label>How did you contact the client? *</Label>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="Contact method">
          {(Object.keys(METHOD_LABELS) as FollowUpMethod[]).map((m) => (
            <Button key={m} type="button" variant={method === m ? "default" : "outline"} aria-pressed={method === m} onClick={() => setMethod(m)}>
              {METHOD_LABELS[m]}
            </Button>
          ))}
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="fu-notes">What did the client say? *</Label>
        <Textarea id="fu-notes" rows={4} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="fu-next">Next follow-up date *</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input id="fu-next" type="date" className="w-44" min={today} max={addDays(today, 365)} value={next} onChange={(e) => setNext(e.target.value)} />
          {(
            [
              ["Tomorrow", 1],
              ["3 days", 3],
              ["1 week", 7],
            ] as const
          ).map(([label, n]) => (
            <Button key={n} type="button" size="sm" variant="outline" onClick={() => setNext(addDays(today, n))}>
              {label}
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">You get a reminder on this date.</p>
      </div>
    </StepDialog>
  );
}

function RecceDialog({ l, onClose }: StepProps) {
  const options = useLeadOptions();
  const areas = options.data?.areas ?? [];
  const listed = (name: string) => areas.find((a) => a.trim().toLowerCase() === name.trim().toLowerCase());
  const [f, setF] = useState({ store_name: l.company_name, area_name: l.area_name, address: "", manager_name: l.contact_name.slice(0, 80), manager_phone: l.mobile, notes: l.requirements.slice(0, 1000) });
  const [paster, setPaster] = useState("");
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const area = listed(f.area_name);
  const step = useStep(l, () => requestLeadRecce(l.id, { ...f, area_name: area!, paster_id: Number(paster) }), "Recce given out", onClose);
  const text = (k: "store_name" | "address" | "manager_name" | "manager_phone", label: string, max: number) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`rec-${k}`}>{label}</Label>
      <Input id={`rec-${k}`} value={f[k]} maxLength={max} onChange={(e) => set(k)(e.target.value)} />
    </div>
  );
  const people = options.data?.surveyors ?? [];
  return (
    <StepDialog
      title="Send for Recce"
      description="The Paster or Helper is told at once and finds it on their Recce list. The client need not be in the Master Library yet."
      action="Send"
      ready={!!f.store_name.trim() && !!area && !!paster}
      step={step}
      onClose={onClose}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {text("store_name", "Store name *", 120)}
        <div className="grid content-start gap-1.5">
          <Label htmlFor="rec-area">Area *</Label>
          <Combobox id="rec-area" value={area ?? ""} onChange={(v) => listed(v) && set("area_name")(v)} options={areas} placeholder="Pick the area" className="w-full" />
          {!!options.data && !area && f.area_name && <p className="text-xs text-destructive">"<NameText>{f.area_name}</NameText>" is not in Locations. Pick one from the list.</p>}
        </div>
        {text("manager_name", "Contact person", 80)}
        {text("manager_phone", "Contact number", 20)}
      </div>
      {text("address", "Address", 300)}
      <div className="grid gap-1.5">
        <Label htmlFor="rec-paster">Paster or Helper *</Label>
        <Combobox
          id="rec-paster"
          value={paster}
          onChange={(v) => people.some((p) => String(p.id) === v) && setPaster(v)}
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
        <Label htmlFor="rec-notes">Remarks for the Paster</Label>
        <Textarea id="rec-notes" rows={3} maxLength={1000} value={f.notes} onChange={(e) => set("notes")(e.target.value)} />
      </div>
    </StepDialog>
  );
}

function LoseDialog({ l, onClose }: StepProps) {
  const options = useLeadOptions();
  const [reason, setReason] = useState("");
  const [remark, setRemark] = useState("");
  const step = useStep(l, () => loseLead(l.id, { reason, remark: remark.trim() }), "Lead closed as lost", onClose);
  return (
    <StepDialog
      title={`Close ${l.lead_no} as lost`}
      description="Follow-ups and quotations stay on it. The Telecaller who added it, or the Admin, can reopen it."
      action="Close lead"
      danger
      ready={!!reason && !!remark.trim()}
      step={step}
      onClose={onClose}
    >
      <Pick id="lost-reason" label="Why was it lost? *" value={reason} onChange={setReason} placeholder="Pick the reason" options={options.data?.lost_reasons ?? []} />
      <div className="grid gap-1.5">
        <Label htmlFor="lost-remark">Remark *</Label>
        <Textarea id="lost-remark" rows={3} maxLength={1000} value={remark} onChange={(e) => setRemark(e.target.value)} />
      </div>
    </StepDialog>
  );
}

function ReopenDialog({ l, onClose }: StepProps) {
  const options = useLeadOptions();
  // The same CSM, unless they have left.
  const [picked, setPicked] = useState<string | null>(null);
  const csm = picked ?? (options.data?.csms.some((c) => c.id === l.csm?.id) ? String(l.csm!.id) : "");
  const [reason, setReason] = useState("");
  const step = useStep(l, () => reopenLead(l.id, { reason: reason.trim(), csm_user_id: Number(csm) }), "Lead reopened", onClose);
  return (
    <StepDialog
      title={`Reopen ${l.lead_no}`}
      description="The old follow-ups stay, and the turnaround times start again from now."
      action="Reopen"
      ready={!!reason.trim() && !!csm}
      step={step}
      onClose={onClose}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="reopen-reason">Why are you reopening it? *</Label>
        <Textarea id="reopen-reason" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <Pick id="reopen-csm" label="CSM *" value={csm} onChange={setPicked} placeholder="Pick the CSM" options={csmOptions(options.data?.csms)} />
    </StepDialog>
  );
}
