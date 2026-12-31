import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Calculator, ChevronDown, Loader2, MapPin, Paintbrush, ScanSearch, Send, Signpost, Wrench, X, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { createTicket, fetchMyTicketOptions, type MyTicket, type TicketKind } from "@/api/clientRequests";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { PhotoPicker, sendPhotos } from "./ticket-photos";
import { mapUrl } from "./ticket-bits";

type RequestKind = Exclude<TicketKind, "COMPLAINT">;

/** What a client can ask for, in the owner's order (2026-12-31). */
const KINDS: { value: RequestKind; label: string; about: string; icon: LucideIcon; ask: string; hint: string }[] = [
  { value: "RECCE", label: "Recce request", about: "We visit and measure", icon: ScanSearch, ask: "What should we look at?", hint: "Example: measure the front board and two side walls" },
  { value: "ESTIMATION", label: "Estimation request", about: "Know the cost first", icon: Calculator, ask: "What should we estimate?", hint: "Example: a 10 x 4 ft glow sign board with fixing" },
  { value: "REPAIR", label: "Repair and service", about: "Something needs fixing", icon: Wrench, ask: "What needs to be repaired?", hint: "Example: the lights in the main board are off" },
  { value: "BRANDING", label: "Branding", about: "Brand a store or a wall", icon: Paintbrush, ask: "What branding do you need?", hint: "Example: glass and wall branding for the new offer" },
  { value: "NEW_SIGNAGE", label: "New signage", about: "A new board or sign", icon: Signpost, ask: "What signage do you need?", hint: "Example: a new name board for the entrance" },
];

const NO_ORDER = "none";
type Pin = { lat: number; lng: number };

/** Takes the map point of where the client stands. The map code loads only when it is asked for. */
function PinField({ pin, onChange }: { pin: Pin | null; onChange: (pin: Pin | null) => void }) {
  const [busy, setBusy] = useState(false);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);
  const take = async () => {
    const ctl = (stop.current = new AbortController());
    setBusy(true);
    try {
      const { takeLocation } = await import("@/lib/recce-photo");
      const fix = await takeLocation(undefined, 15_000, ctl.signal);
      onChange({ lat: fix.lat, lng: fix.lng });
    } catch (e) {
      if (!ctl.signal.aborted) toast.error("Location not added", { description: friendlyError(e) });
    } finally {
      if (!ctl.signal.aborted) setBusy(false);
    }
  };
  if (pin)
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-success/40 bg-success/10 px-3 py-2 text-sm">
        <MapPin className="h-4 w-4 shrink-0 text-success" aria-hidden />
        <span className="font-medium">Location added</span>
        <a href={mapUrl(pin.lat, pin.lng)} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
          See on map
        </a>
        <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => onChange(null)}>
          <X className="mr-1 h-4 w-4" /> Remove
        </Button>
      </div>
    );
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button type="button" variant="outline" disabled={busy} onClick={take}>
        {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <MapPin className="mr-1.5 h-4 w-4 text-brand-orange" />}
        {busy ? "Finding your location…" : "Use my location"}
      </Button>
      <span className="text-xs text-muted-foreground">Press this when you are at the store.</span>
    </div>
  );
}

/** Five large buttons; the one pressed opens its form below, on the same page. */
export function NewRequest({ onSent }: { onSent: (t: MyTicket) => void }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const options = useQuery({ queryKey: ["my-ticket-options"], queryFn: fetchMyTicketOptions, staleTime: 60_000 });
  const [kind, setKind] = useState<RequestKind | null>(null);
  const [f, setF] = useState({ store_name: "", area_name: "", address: "", contact_name: user?.name ?? "", contact_phone: "", description: "" });
  const [order, setOrder] = useState(NO_ORDER);
  const [pin, setPin] = useState<Pin | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [more, setMore] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const picked = KINDS.find((k) => k.value === kind);

  const orders = useMemo(() => options.data?.orders ?? [], [options.data]);
  const about = orders.find((o) => String(o.id) === order);
  const stores = useMemo(() => (about ? about.stores : orders.flatMap((o) => o.stores)), [about, orders]);
  const storeNames = useMemo(() => [...new Set(stores.map((s) => s.store_name))].slice(0, 200), [stores]);
  /** A store we know brings its area, unless it stands in more than one. */
  const pickStore = (name: string) => {
    const areas = [...new Set(stores.filter((s) => s.store_name.toLowerCase() === name.trim().toLowerCase()).map((s) => s.location))];
    setF((p) => ({ ...p, store_name: name, ...(areas.length === 1 ? { area_name: areas[0]! } : {}) }));
  };
  const pickOrder = (v: string) => {
    setOrder(v);
    const only = orders.find((o) => String(o.id) === v)?.stores ?? [];
    if (only.length === 1) setF((p) => ({ ...p, store_name: only[0]!.store_name, area_name: only[0]!.location }));
  };
  const open = (k: RequestKind) => {
    setKind((now) => (now === k ? null : k));
    requestAnimationFrame(() => form.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  };

  const step = useMutation({
    mutationFn: async () => {
      const t = await createTicket({ ...f, kind: kind!, lat: pin?.lat ?? null, lng: pin?.lng ?? null, order_id: about?.id ?? null });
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
  const missing = !f.store_name.trim() ? "Write the store name." : kind === "RECCE" && !f.area_name.trim() ? "Pick the area we should visit." : f.description.trim().length < 5 ? "Write a few words about the work." : "";
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!missing && !step.isPending) step.mutate();
  };

  const orderField = (
    <div className="grid gap-1.5">
      <Label htmlFor="request-order">About an order (optional)</Label>
      <Combobox
        id="request-order"
        listOnly
        value={order}
        onChange={pickOrder}
        options={[NO_ORDER, ...orders.map((o) => String(o.id))]}
        labelOf={(v) => {
          const o = orders.find((x) => String(x.id) === v);
          return o ? `${o.order_no} (${o.stores.map((s) => s.store_name).slice(0, 2).join(", ")}${o.stores.length > 2 ? "…" : ""})` : "No particular order";
        }}
      />
    </div>
  );

  return (
    <section className="space-y-3" aria-labelledby="new-request">
      <h2 id="new-request" className="text-base font-semibold">
        What do you need?
      </h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" role="group" aria-labelledby="new-request">
        {KINDS.map((k) => {
          const on = k.value === kind;
          return (
            <button
              key={k.value}
              type="button"
              aria-pressed={on}
              onClick={() => open(k.value)}
              className={cn(
                "flex min-h-24 flex-col items-start gap-2 rounded-2xl border bg-card p-3 text-left transition-[border-color,box-shadow,background-color] hover:border-primary/50 hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                on && "border-primary bg-primary/10 ring-1 ring-primary",
              )}
            >
              <span className={cn("rounded-xl p-2", on ? "bg-primary text-primary-foreground" : "bg-brand-orange/15 text-brand-orange")}>
                <k.icon className="h-5 w-5" aria-hidden />
              </span>
              <span>
                <span className="block text-sm font-semibold">{k.label}</span>
                <span className="block text-xs text-muted-foreground">{k.about}</span>
              </span>
            </button>
          );
        })}
      </div>
      {picked && (
        <form ref={form} onSubmit={send} className="surface-panel scroll-mt-20 space-y-4 p-4" aria-label={picked.label}>
          <div>
            <h3 className="text-base font-semibold">{picked.label}</h3>
            <p className="text-xs text-muted-foreground">It goes straight to the person who looks after your account, who will reply here.</p>
          </div>
          {options.error && <p className="text-xs text-destructive">{friendlyError(options.error)}</p>}
          {kind === "REPAIR" && orderField}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <Label htmlFor="request-store">Store name *</Label>
              <Input id="request-store" value={f.store_name} maxLength={120} list="request-stores" autoComplete="off" onChange={(e) => pickStore(e.target.value)} />
              <datalist id="request-stores">
                {storeNames.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor="request-area">Area {kind === "RECCE" ? "*" : "(optional)"}</Label>
              <Combobox id="request-area" value={f.area_name} onChange={(v) => set("area_name")(v.slice(0, 80))} options={options.data?.areas ?? []} isLoading={options.isLoading} placeholder="Pick or type the area" emptyText="Type the area name" />
            </div>
            <div className="grid content-start gap-1.5 sm:col-span-2">
              <Label htmlFor="request-address">Address (optional)</Label>
              <Input id="request-address" value={f.address} maxLength={300} placeholder="Street, landmark, city" onChange={(e) => set("address")(e.target.value)} />
            </div>
          </div>
          <PinField pin={pin} onChange={setPin} />
          <div className="grid gap-1.5">
            <Label htmlFor="request-description">{picked.ask} *</Label>
            <Textarea id="request-description" rows={3} maxLength={2000} value={f.description} placeholder={picked.hint} onChange={(e) => set("description")(e.target.value)} />
          </div>
          <PhotoPicker files={files} onChange={setFiles} />
          <div className="space-y-3">
            <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className="inline-flex items-center gap-1 rounded text-sm font-medium text-primary hover:underline">
              More details <ChevronDown className={cn("h-4 w-4 transition", more && "rotate-180")} aria-hidden />
            </button>
            {more && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid content-start gap-1.5">
                  <Label htmlFor="request-person">Contact person</Label>
                  <Input id="request-person" value={f.contact_name} maxLength={80} onChange={(e) => set("contact_name")(e.target.value)} />
                </div>
                <div className="grid content-start gap-1.5">
                  <Label htmlFor="request-phone">Contact number</Label>
                  <Input id="request-phone" value={f.contact_phone} maxLength={20} inputMode="tel" onChange={(e) => set("contact_phone")(e.target.value)} />
                </div>
                {kind !== "REPAIR" && <div className="sm:col-span-2">{orderField}</div>}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t pt-4">
            <Button type="submit" size="lg" className="rounded-xl" disabled={!!missing || step.isPending}>
              {step.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />} Send request
            </Button>
            <Button type="button" variant="ghost" disabled={step.isPending} onClick={() => setKind(null)}>
              Close
            </Button>
            {missing && <p className="text-xs text-muted-foreground">{missing}</p>}
          </div>
        </form>
      )}
    </section>
  );
}
