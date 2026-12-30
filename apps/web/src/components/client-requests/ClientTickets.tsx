import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, ImagePlus, Loader2, Plus, RotateCcw, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { TableSearch } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { StepDialog } from "@/components/leads/LeadDetailPage";
import {
  addTicketPhoto,
  createTicket,
  fetchMyTicket,
  fetchMyTicketOptions,
  fetchMyTickets,
  MAX_TICKET_PHOTOS,
  myTicketStep,
  type MyTicket,
  type TicketFilters,
  type TicketKind,
  type TicketRow,
  type TicketType,
} from "@/api/clientRequests";
import { useAddLink } from "@/hooks/useLinkParam";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { shrinkImage } from "@/lib/image";
import { Facts, Pager, Panel, TicketBadge, TicketHistory, TicketPhotos, TicketThread, when, WordsDialog } from "./ticket-bits";

/** The client's own pages: requests to their CSM, and complaints to the management. */
const TEXT = {
  request: {
    title: "Requests",
    about: "Ask for a repair, new signage or branding. Your request goes to the person who looks after your account.",
    add: "New request",
    empty: "No requests here",
  },
  complaint: {
    title: "Complaints",
    about: "Tell the management of Sai Balaji Digitals about a problem. Only the management sees it.",
    add: "New complaint",
    empty: "No complaints here",
  },
} as const;
const pageOf = (type: TicketType) => (type === "complaint" ? "/client/complaints" : "/client/requests") as "/client/requests";
const itemOf = (type: TicketType) => `${pageOf(type)}/$id` as "/client/requests/$id";

const KINDS: { value: TicketKind; label: string }[] = [
  { value: "REPAIR", label: "Repair and service" },
  { value: "NEW_SIGNAGE", label: "New signage" },
  { value: "BRANDING", label: "Branding" },
];

/** One request or complaint in a list; it opens its page. */
function TicketCard({ type, t }: { type: TicketType; t: TicketRow }) {
  return (
    <Link to={itemOf(type)} params={{ id: String(t.id) }} className="surface-panel flex items-center gap-3 p-4 hover:bg-muted/40">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-primary">{t.ticket_no}</span>
          <TicketBadge status={t.status} />
        </div>
        <p className="text-sm font-medium">
          {t.complaint_label ?? t.kind_label}
          {t.store_name && ` · ${t.store_name}`}
          {t.order_no && ` · Order ${t.order_no}`}
        </p>
        <p className="truncate text-sm text-muted-foreground">{t.description}</p>
        <p className="text-xs text-muted-foreground">{when(t.created_at)}</p>
      </div>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  );
}

/** The client's open requests on their dashboard. The page behind it has the search and the closed ones. */
export const openRequests = {
  queryKey: ["my-tickets", "dashboard"],
  queryFn: () => fetchMyTickets({ type: "request", state: "open", q: "", page: 1 }),
  refetchInterval: 60_000,
};
export function OpenRequests() {
  const list = useQuery(openRequests);
  if (list.isLoading) return <LoadingState label="Loading…" />;
  if (!list.data) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  if (!list.data.tickets.length) return <EmptyState title="No open requests" description="Press New request to ask for a repair, new signage or branding." />;
  return (
    <div className="space-y-2">
      {list.data.tickets.slice(0, 5).map((t) => (
        <TicketCard key={t.id} type="request" t={t} />
      ))}
    </div>
  );
}

export function ClientTicketsPage({ type }: { type: TicketType }) {
  const text = TEXT[type];
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [typed, setTyped] = useState("");
  const [f, setF] = useState<TicketFilters>({ type, state: "open", q: "", page: 1 });
  useAddLink(type, true, () => setAdding(true));
  useEffect(() => {
    const t = setTimeout(() => setF((p) => (p.q === typed.trim() ? p : { ...p, q: typed.trim(), page: 1 })), 300);
    return () => clearTimeout(t);
  }, [typed]);
  const list = useQuery({ queryKey: ["my-tickets", f], queryFn: () => fetchMyTickets(f), placeholderData: keepPreviousData, refetchInterval: 60_000 });

  return (
    <>
      <PageHeader
        title={text.title}
        description={text.about}
        actions={
          <Button size="lg" className="rounded-xl" onClick={() => setAdding(true)}>
            <Plus className="mr-1.5 h-4 w-4" /> {text.add}
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <ViewTabs
          label={text.title}
          views={[
            { key: "open", label: "Open" },
            { key: "closed", label: "Closed" },
            { key: "all", label: "All" },
          ]}
          value={f.state}
          onChange={(state) => setF((p) => ({ ...p, state, page: 1 }))}
        />
        <TableSearch value={typed} onChange={setTyped} placeholder="Search number, store or order" className="max-w-md" />
      </div>
      {list.isLoading ? (
        <LoadingState label="Loading…" />
      ) : !list.data ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data.tickets.length ? (
        <EmptyState title={text.empty} description={f.q || f.state !== "open" ? "Change the search or the tab to see others." : `Press ${text.add} to send one.`} />
      ) : (
        <div className="space-y-2">
          {list.data.tickets.map((t) => (
            <TicketCard key={t.id} type={type} t={t} />
          ))}
          <Pager page={f.page} pages={list.data.pages} onPage={(page) => setF((p) => ({ ...p, page }))} />
        </div>
      )}
      {adding && <NewTicketDialog type={type} onClose={() => setAdding(false)} onSent={(t) => navigate({ to: itemOf(type), params: { id: String(t.id) } })} />}
    </>
  );
}

/** Shrinks and sends each picture; answers how many did not go. */
async function sendPhotos(id: number, files: File[]) {
  let failed = 0;
  let last: MyTicket | null = null;
  let why = "";
  for (const file of files) {
    try {
      last = await addTicketPhoto(id, await shrinkImage(file, { maxSide: 1600 }));
    } catch (e) {
      failed++;
      why = friendlyError(e);
    }
  }
  if (failed) toast.error(`${failed} photo${failed === 1 ? " was" : "s were"} not added`, { description: why });
  return last;
}

const NO_ORDER = "none";

function NewTicketDialog({ type, onClose, onSent }: { type: TicketType; onClose: () => void; onSent: (t: MyTicket) => void }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const complaint = type === "complaint";
  const options = useQuery({ queryKey: ["my-ticket-options"], queryFn: fetchMyTicketOptions, staleTime: 60_000 });
  const [kind, setKind] = useState<TicketKind | "">(complaint ? "COMPLAINT" : "");
  const [about, setAbout] = useState("");
  const [order, setOrder] = useState(NO_ORDER);
  const [f, setF] = useState({ store_name: "", address: "", contact_name: user?.name ?? "", contact_phone: "", description: "" });
  const [files, setFiles] = useState<File[]>([]);
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: v }));

  const orders = options.data?.orders ?? [];
  const picked = orders.find((o) => String(o.id) === order);
  const storeNames = useMemo(() => [...new Set((picked ? picked.stores : orders.flatMap((o) => o.stores)).map((s) => s.store_name))].slice(0, 200), [picked, orders]);
  const pickOrder = (v: string) => {
    setOrder(v);
    const stores = orders.find((o) => String(o.id) === v)?.stores ?? [];
    if (stores.length === 1 && !f.store_name) set("store_name")(stores[0]!.store_name);
  };

  const step = useMutation({
    mutationFn: async () => {
      const t = await createTicket({ ...f, kind: kind as TicketKind, ...(complaint ? { complaint_type: about } : {}), order_id: picked?.id ?? null });
      // It is sent by now: a photo that fails can be added on its page.
      return (await sendPhotos(t.id, files)) ?? t;
    },
    onSuccess: (t) => {
      qc.setQueryData(["my-ticket", t.id], t);
      qc.invalidateQueries({ queryKey: ["my-tickets"] });
      toast.success(`${t.ticket_no} sent`);
      onSent(t);
    },
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });
  const choice = (label: string, items: { value: string; label: string }[], value: string, pick: (v: string) => void) => (
    <div className="grid gap-1.5">
      <Label>{label} *</Label>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="group" aria-label={label}>
        {items.map((i) => (
          <Button key={i.value} type="button" variant={value === i.value ? "default" : "outline"} className="h-auto min-h-10 whitespace-normal px-3" aria-pressed={value === i.value} onClick={() => pick(i.value)}>
            {i.label}
          </Button>
        ))}
      </div>
    </div>
  );
  const input = (k: "store_name" | "address" | "contact_name" | "contact_phone", label: string, max: number, extra: React.ComponentProps<typeof Input> = {}) => (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={`ticket-${k}`}>{label}</Label>
      <Input id={`ticket-${k}`} value={f[k]} maxLength={max} onChange={(e) => set(k)(e.target.value)} {...extra} />
    </div>
  );

  return (
    <StepDialog
      title={TEXT[type].add}
      description={complaint ? "It goes to the management of Sai Balaji Digitals only." : "It goes to the person who looks after your account, who will reply here."}
      action="Send"
      ready={!!kind && (!complaint || !!about) && f.description.trim().length >= 5 && (complaint || !!f.store_name.trim())}
      step={step}
      onClose={onClose}
    >
      {complaint ? choice("What is it about?", options.data?.complaint_types ?? [], about, setAbout) : choice("What do you need?", KINDS, kind, (v) => setKind(v as TicketKind))}
      {options.error && <p className="text-xs text-destructive">{friendlyError(options.error)}</p>}
      <div className="grid gap-1.5">
        <Label htmlFor="ticket-order">About an order (optional)</Label>
        <Combobox
          id="ticket-order"
          listOnly
          value={order}
          onChange={pickOrder}
          options={[NO_ORDER, ...orders.map((o) => String(o.id))]}
          labelOf={(v) => {
            const o = orders.find((x) => String(x.id) === v);
            return o ? `${o.order_no} (${o.stores.map((s) => s.store_name).slice(0, 2).join(", ")}${o.stores.length > 2 ? "…" : ""})` : "No particular order";
          }}
          className="w-full"
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {input("store_name", complaint ? "Store name" : "Store name *", 120, { list: "ticket-stores", autoComplete: "off" })}
        {input("address", "Store address", 300)}
        {input("contact_name", "Contact person", 80)}
        {input("contact_phone", "Contact number", 20, { inputMode: "tel" })}
      </div>
      <datalist id="ticket-stores">
        {storeNames.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      <div className="grid gap-1.5">
        <Label htmlFor="ticket-description">{complaint ? "What went wrong? *" : "What needs to be done? *"}</Label>
        <Textarea id="ticket-description" rows={4} maxLength={2000} value={f.description} onChange={(e) => set("description")(e.target.value)} />
      </div>
      <div className="grid gap-1.5">
        <Label>Photos (optional, up to {MAX_TICKET_PHOTOS})</Label>
        <div className="flex flex-wrap items-center gap-2">
          {files.map((file, i) => (
            <span key={`${file.name}${i}`} className="inline-flex max-w-[12rem] items-center gap-1 rounded-full border bg-background py-0.5 pl-3 pr-1 text-xs">
              <span className="truncate">{file.name}</span>
              <button type="button" aria-label={`Remove ${file.name}`} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full hover:bg-muted" onClick={() => setFiles((all) => all.filter((_, x) => x !== i))}>
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </span>
          ))}
          <PhotoButton left={MAX_TICKET_PHOTOS - files.length} onPick={(more) => setFiles((all) => [...all, ...more])} />
        </div>
      </div>
    </StepDialog>
  );
}

function PhotoButton({ left, busy, onPick }: { left: number; busy?: boolean; onPick: (files: File[]) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  if (left <= 0) return null;
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        aria-label="Photos"
        onChange={(e) => {
          const all = [...(e.target.files ?? [])];
          if (all.length > left) toast.info(`Only ${left} more photo${left === 1 ? "" : "s"} can be added.`);
          if (all.length) onPick(all.slice(0, left));
          e.target.value = "";
        }}
      />
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ImagePlus className="mr-1.5 h-4 w-4" />} Add photo
      </Button>
    </>
  );
}

export function ClientTicketPage({ type, id }: { type: TicketType; id: number }) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<"cancel" | "reopen" | null>(null);
  const q = useQuery({ queryKey: ["my-ticket", id], queryFn: () => fetchMyTicket(id), refetchInterval: 30_000 });
  const saved = (t: MyTicket | null) => {
    if (t) qc.setQueryData(["my-ticket", id], t);
    qc.invalidateQueries({ queryKey: ["my-tickets"] });
  };
  const step = useMutation({
    mutationFn: (s: { step: "messages" | "cancel" | "reopen"; data?: object }) => myTicketStep(id, s.step, s.data),
    onSuccess: (t) => {
      saved(t);
      setDialog(null);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const photos = useMutation({ mutationFn: (files: File[]) => sendPhotos(id, files), onSuccess: saved });

  if (q.isLoading) return <LoadingState label="Loading…" />;
  if (!q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const t = q.data;
  const word = type === "complaint" ? "complaint" : "request";
  const work = [
    ...t.visits.map((v) => ({ key: `v${v.id}`, what: `Site visit, ${v.store_name}`, state: v.done ? "Done" : "Arranged" })),
    ...t.quotations.map((x) => ({ key: `q${x.id}`, what: `Quotation ${x.quote_no}${x.revision ? ` Rev ${x.revision}` : ""}`, state: "Sent to you" })),
    ...t.orders.map((o) => ({ key: `o${o.id}`, what: `Order ${o.order_no}`, state: o.stage })),
  ];

  return (
    <>
      <PageHeader
        title={`${t.ticket_no} · ${t.complaint_label ?? t.kind_label}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <TicketBadge status={t.status} />
            {t.chargeable != null && <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold">{t.chargeable ? "Chargeable repair" : "Free repair"}</span>}
            <span>Sent {when(t.created_at)}</span>
          </span>
        }
        crumbs={[{ label: TEXT[type].title, to: pageOf(type) }, { label: t.ticket_no }]}
      />
      {(t.can.cancel || t.can.reopen) && (
        <div className="mb-5 flex flex-wrap gap-2">
          {t.can.reopen && (
            <Button onClick={() => setDialog("reopen")}>
              <RotateCcw className="mr-1.5 h-4 w-4" /> Not solved, reopen
            </Button>
          )}
          {t.can.cancel && (
            <Button variant="outline" onClick={() => setDialog("cancel")}>
              <XCircle className="mr-1.5 h-4 w-4" /> Cancel {word}
            </Button>
          )}
        </div>
      )}
      {t.close_note && (
        <p className={`mb-5 rounded-xl border p-3 text-sm ${t.status === "RESOLVED" ? "border-success/40 bg-success/10" : "border-destructive/40 bg-destructive/10"}`}>
          <span className="font-semibold">{t.status === "RESOLVED" ? "Resolved" : "Declined"}:</span> {t.close_note}
          {t.can.reopen && <span className="mt-1 block text-xs text-muted-foreground">You can reopen it within 7 days if something is not right.</span>}
        </p>
      )}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div className="grid gap-5">
          {work.length > 0 && (
            <Panel title="Progress">
              <ul className="grid gap-2">
                {work.map((w) => (
                  <li key={w.key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                    <span className="font-medium">{w.what}</span>
                    <span className="rounded-full bg-brand-orange/15 px-2.5 py-0.5 text-xs font-semibold text-orange-800 dark:text-orange-300">{w.state}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <Panel title="Details">
            <Facts
              rows={[
                ["Order", t.order?.order_no],
                ["Store", t.store_name],
                ["Address", t.address],
                ["Contact person", t.contact_name],
                ["Contact number", t.contact_phone],
                [type === "complaint" ? "What went wrong" : "What needs to be done", t.description, true],
              ]}
            />
            {(t.photos.length > 0 || t.can.add_photo) && (
              <div className="mt-4 grid justify-items-start gap-2">
                <p className="text-xs text-muted-foreground">
                  Photos ({t.photos.length} of {MAX_TICKET_PHOTOS})
                </p>
                <TicketPhotos side="mine" id={t.id} photos={t.photos} />
                {t.can.add_photo && <PhotoButton left={MAX_TICKET_PHOTOS - t.photos.length} busy={photos.isPending} onPick={(files) => photos.mutate(files)} />}
              </div>
            )}
          </Panel>
          <TicketHistory rows={t.history} />
        </div>
        <TicketThread
          note={type === "complaint" ? "Between you and the management." : "Between you and the person who looks after your account."}
          messages={t.messages}
          open={t.can.message}
          send={(body) => step.mutateAsync({ step: "messages", data: { body } })}
        />
      </div>
      {dialog === "reopen" && (
        <WordsDialog title={`Reopen ${t.ticket_no}`} description="We look at it again at once." label="What is still not right?" action="Reopen" step={{ isPending: step.isPending, mutate: (reason) => step.mutate({ step: "reopen", data: { reason } }) }} onClose={() => setDialog(null)} />
      )}
      {dialog === "cancel" && (
        <StepDialog title={`Cancel ${t.ticket_no}?`} description={`Do this if you no longer need it. A cancelled ${word} cannot be reopened.`} action={`Cancel ${word}`} danger ready step={{ isPending: step.isPending, mutate: () => step.mutate({ step: "cancel" }) }} onClose={() => setDialog(null)}>
          {null}
        </StepDialog>
      )}
    </>
  );
}
