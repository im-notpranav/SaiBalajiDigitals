import { ClientName, useShortClient } from "@/components/common/ClientName";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  ImageIcon,
  Loader2,
  MapPin,
  MapPinned,
  Pencil,
  Phone,
  Plus,
  Search,
  Send,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Combobox } from "@/components/ui/combobox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { isLink, storeMapHref } from "@/lib/store-map";
import { finishPhoto, loadPhoto, takeLocation, type Mark, type PhotoTag } from "@/lib/recce-photo";
import { MarkupEditor } from "./MarkupEditor";
import { DueDate } from "./RecceTaskBits";
import {
  addWork,
  createRecce,
  findRecceAddress,
  fetchRecceOptions,
  pickRecceAddress,
  searchRecceAddress,
  type PlaceHit,
  type PlacePicked,
  reccePhotoUrl,
  removeWork,
  submitRecce,
  updateRecce,
  updateWork,
  uploadReccePhoto,
  type PhotoRef,
  type PhotoSlot,
  type Recce,
  type RecceHeader,
  type RecceWork,
} from "@/api/recces";

/**
 * A paster's recce, step by step (owner, 2026-12-12): store details and location, the three store
 * photos, the works with their marked board photos, then a review screen where every part can
 * still be changed before submit. Each step saves to the server as it goes, so nothing is lost
 * if the phone locks. After submit nothing changes; the report is made on the server.
 */

const STEPS = ["Store", "Photos", "Works", "Review"] as const;
const pad2 = (n: number) => String(n).padStart(2, "0");
const sftOf = (w: number, h: number, q: number) => Math.round(((w * h) / 144) * q * 100) / 100;

function firstOpenStep(r: Recce): number {
  if (!(r.client_id || r.lead) || !r.store_name || !r.area_name || r.lat == null) return 0;
  if (!r.photos.outside || !r.photos.inside1 || !r.photos.inside2) return 1;
  if (!r.works.length || r.works.some((w) => !w.photo)) return 2;
  return 3;
}

const tagFor = (r: Recce, by: string, label: string): PhotoTag => ({
  store: r.store_name,
  area: r.area_name,
  address: r.address ?? "",
  lat: r.lat ?? 0,
  lng: r.lng ?? 0,
  accuracy: r.accuracy_m,
  when: new Date(),
  by,
  label,
});

/** Digits and one point, at most two decimal places (owner, 2026-12-13). */
/** Google Maps at this point; the latitude and longitude are shown as this link (owner, 2026-12-13). */
const mapUrl = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;

/** A fresh token for one address search (Google bills a session as one search). */
const newSession = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/**
 * Typing the address (owner, 2026-12-13): Google suggests addresses as the paster types; picking
 * one fills the address, an empty Area and the map point.
 */
function AddressSearch({
  near,
  onPick,
}: {
  near: { lat: number; lng: number } | null;
  onPick: (p: PlacePicked) => void;
}) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PlaceHit[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const session = useRef(newSession());

  useEffect(() => {
    const text = q.trim();
    if (text.length < 3) {
      setHits([]);
      setNote(null);
      return;
    }
    let live = true;
    const t = window.setTimeout(async () => {
      setBusy(true);
      try {
        const out = await searchRecceAddress(text, session.current, near);
        if (!live) return;
        setHits(out.places);
        setOpen(true);
        setNote(
          out.places.length
            ? null
            : "No address found. Try other words, like the road or landmark.",
        );
      } catch (e) {
        if (!live) return;
        setHits([]);
        setNote(friendlyError(e, "Address search is not working right now. Use your location."));
      } finally {
        if (live) setBusy(false);
      }
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
    // near only biases the results; a new search waits for new typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const pick = async (h: PlaceHit) => {
    setOpen(false);
    setBusy(true);
    try {
      const p = await pickRecceAddress(h.id, session.current);
      onPick(p);
      setQ("");
      setHits([]);
      setNote(null);
    } catch (e) {
      setNote(friendlyError(e, "Could not get that address. Try again or use your location."));
    } finally {
      setBusy(false);
      // The session ends with the pick; the next search starts a new one.
      session.current = newSession();
    }
  };

  return (
    <div className="relative space-y-1.5">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id="rc-search"
          className="h-11 pl-9 pr-9"
          placeholder="Type the shop, road or landmark"
          value={q}
          autoComplete="off"
          onChange={(e) => setQ(e.target.value.slice(0, 100))}
          onFocus={() => hits.length && setOpen(true)}
          aria-label="Search the address"
          aria-expanded={open && hits.length > 0}
          aria-controls="rc-search-list"
          role="combobox"
        />
        {busy && (
          <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />
        )}
      </div>
      {open && hits.length > 0 && (
        <ul
          id="rc-search-list"
          role="listbox"
          className="absolute left-0 right-0 top-12 z-30 max-h-72 overflow-y-auto overscroll-contain rounded-lg border bg-popover p-1 shadow-lg"
        >
          {hits.map((h) => (
            <li key={h.id} role="option" aria-selected={false}>
              <button
                type="button"
                className="flex w-full items-start gap-2 rounded-md px-2 py-2.5 text-left hover:bg-accent focus:bg-accent focus:outline-none"
                onClick={() => void pick(h)}
              >
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{h.main}</span>
                  {h.secondary && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {h.secondary}
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
          <li className="px-2 pb-1 pt-1.5 text-right text-[10px] text-muted-foreground">
            Suggestions by Google
          </li>
        </ul>
      )}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

function twoDecimals(v: string): string {
  const [whole, ...rest] = v.replace(/[^\d.]/g, "").split(".");
  return rest.length ? `${whole}.${rest.join("").slice(0, 2)}` : whole;
}

export function RecceWizard({ recce }: { recce: Recce | null }) {
  const [step, setStep] = useState(() => (recce ? firstOpenStep(recce) : 0));
  const qc = useQueryClient();
  const keep = (r: Recce) => qc.setQueryData(["recce", r.id], r);
  const options = useQuery({
    queryKey: ["recce-options"],
    queryFn: fetchRecceOptions,
    staleTime: 5 * 60_000,
  });

  const canGo = (i: number) => {
    if (!recce) return i === 0;
    if (i === 0) return true;
    return (
      (!!recce.client_id || !!recce.lead) &&
      !!recce.store_name &&
      !!recce.area_name &&
      recce.lat != null
    );
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-24">
      {recce?.assigned_by && <TaskDetails recce={recce} />}
      <ol className="grid grid-cols-4 gap-1.5" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button
              type="button"
              disabled={!canGo(i)}
              onClick={() => setStep(i)}
              className={cn(
                "flex w-full flex-col items-center gap-1 rounded-lg border px-1 py-2 text-xs font-medium transition",
                i === step
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-card text-muted-foreground hover:bg-muted",
                !canGo(i) && "opacity-50",
              )}
              aria-current={i === step ? "step" : undefined}
            >
              <span className="text-[11px] opacity-80">{i + 1}</span>
              {s}
            </button>
          </li>
        ))}
      </ol>

      {step === 0 && (
        <StoreStep recce={recce} options={options.data} onSaved={(r) => (keep(r), setStep(1))} />
      )}
      {recce && step === 1 && (
        <PhotosStep
          recce={recce}
          onChange={keep}
          onNext={() => setStep(2)}
          onBack={() => setStep(0)}
        />
      )}
      {recce && step === 2 && (
        <WorksStep
          recce={recce}
          media={options.data?.media ?? []}
          onChange={keep}
          onNext={() => setStep(3)}
          onBack={() => setStep(1)}
        />
      )}
      {recce && step === 3 && <ReviewStep recce={recce} onChange={keep} onEdit={setStep} />}
    </div>
  );
}

/** What the office gave with the task: who to meet, how to call them and how to get there. */
function TaskDetails({ recce: r }: { recce: Recce }) {
  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div>
          <p className="font-semibold">{r.store_name}</p>
          <p className="text-sm text-muted-foreground">
            {[r.client_label, r.area_name].filter(Boolean).join(" · ")} · Given by {r.assigned_by}
          </p>
          <DueDate due={r.due_date} className="mt-1 text-sm" />
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Manager</dt>
          <dd>{r.manager_name || "–"}</dd>
          <dt className="text-muted-foreground">Phone</dt>
          <dd>
            {r.manager_phone ? (
              <a
                className="font-medium text-primary underline underline-offset-2"
                href={`tel:${r.manager_phone}`}
              >
                {r.manager_phone}
              </a>
            ) : (
              "–"
            )}
          </dd>
          <dt className="text-muted-foreground">Location</dt>
          <dd className="min-w-0 break-words">
            {r.address ? (isLink(r.address) ? "Google Maps link" : r.address) : "–"}
          </dd>
          {r.planned_media.length > 0 && (
            <>
              <dt className="text-muted-foreground">Measure</dt>
              <dd>{r.planned_media.join(", ")}</dd>
            </>
          )}
          {r.notes && (
            <>
              <dt className="text-muted-foreground">Remarks</dt>
              <dd className="whitespace-pre-wrap break-words">{r.notes}</dd>
            </>
          )}
        </dl>
        <div className="flex gap-2">
          {r.manager_phone && (
            <Button asChild className="h-11 flex-1">
              <a href={`tel:${r.manager_phone}`}>
                <Phone className="mr-2 h-4 w-4" /> Call manager
              </a>
            </Button>
          )}
          <Button asChild variant="outline" className="h-11 flex-1">
            <a href={storeMapHref(r)} target="_blank" rel="noreferrer">
              <MapPinned className="mr-2 h-4 w-4" /> Open map
            </a>
          </Button>
        </div>
        {r.assigned_by_phone && (
          <Button asChild variant="outline" className="h-11 w-full">
            <a href={`tel:${r.assigned_by_phone}`}>
              <Phone className="mr-2 h-4 w-4" /> Call {r.assigned_by} (office)
            </a>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

/* ================================================================== 1. store */

function StoreStep({
  recce,
  options,
  onSaved,
}: {
  recce: Recce | null;
  options?: { clients: { id: number; name: string }[]; areas: string[] };
  onSaved: (r: Recce) => void;
}) {
  const navigate = useNavigate();
  const short = useShortClient();
  const [f, setF] = useState(() => ({
    client: recce?.client_name ?? "",
    store_name: recce?.store_name ?? "",
    area_name: recce?.area_name ?? "",
    address: recce?.address ?? "",
    manager_name: recce?.manager_name ?? "",
    manager_phone: recce?.manager_phone ?? "",
    lat: recce?.lat ?? null,
    lng: recce?.lng ?? null,
    accuracy_m: recce?.accuracy_m ?? null,
  }));
  const [locating, setLocating] = useState(false);
  /** How the store's place is given: the phone's location, or a typed address (owner, 2026-12-13). */
  const [mode, setMode] = useState<"gps" | "type">("gps");
  const set = (k: keyof typeof f, v: unknown) => setF((p) => ({ ...p, [k]: v }));
  const clientId = options?.clients.find((c) => c.name === f.client)?.id ?? null;
  /** A lead's Recce keeps the lead's company name; there is no client to pick yet. */
  const forLead = !!recce?.lead && !recce.client_id;
  /** The office picked the client of a Recce it gave out, so it cannot be changed here. */
  const given = !!recce?.assigned_by && !!recce.client_id;

  const save = useMutation({
    mutationFn: async () => {
      if (!clientId && !forLead && !given) throw new Error("Pick the client from the list.");
      if (!f.store_name.trim()) throw new Error("Enter the store name.");
      if (!f.area_name.trim()) throw new Error("Enter the area.");
      if (f.lat == null)
        throw new Error(
          mode === "type"
            ? "Pick the address from the suggestions first."
            : "Take the store location first.",
        );
      const body: RecceHeader = {
        ...(forLead || given ? {} : { client_id: clientId }),
        store_name: f.store_name.trim(),
        area_name: f.area_name.trim(),
        address: f.address.trim() || null,
        manager_name: f.manager_name.trim() || null,
        manager_phone: f.manager_phone.trim() || null,
        lat: f.lat,
        lng: f.lng,
        accuracy_m: f.accuracy_m,
      };
      return recce ? updateRecce(recce.id, body) : createRecce(body);
    },
    onSuccess: (r) => {
      if (!recce) navigate({ to: "/field/recce/$id", params: { id: String(r.id) }, replace: true });
      else onSaved(r);
    },
    onError: (e) => toast.error(friendlyError(e, (e as Error).message)),
  });

  const [liveAccuracy, setLiveAccuracy] = useState<number | null>(null);
  /** The last address filled from the location: replaced on "Take again" unless edited since. */
  const autoAddress = useRef<string | null>(null);
  const [addressNote, setAddressNote] = useState<string | null>(null);

  /** Fills the address (and an empty area) from the location; never overwrites typing. */
  const fillAddress = async (lat: number, lng: number) => {
    try {
      const found = await findRecceAddress(lat, lng);
      if (!found.address) {
        setAddressNote("No address found here. Type it in.");
        return;
      }
      setF((prev) => {
        // A map link the office gave is not an address: the found one takes its place.
        const mayReplace =
          !prev.address.trim() || isLink(prev.address) || prev.address === autoAddress.current;
        if (!mayReplace) return prev;
        autoAddress.current = found.address;
        return {
          ...prev,
          address: found.address!,
          area_name: prev.area_name.trim() ? prev.area_name : (found.area ?? ""),
        };
      });
      setAddressNote("Filled in from the location. Check it and correct it if needed.");
    } catch (e) {
      // 503: lookup not set up; the paster types the address as before.
      const status = (e as { response?: { status?: number } })?.response?.status;
      setAddressNote(status === 503 ? null : "Could not find the address. Type it in.");
    }
  };

  /** The location being taken now; stopped when the form closes or "Take again" starts over. */
  const locating$ = useRef<AbortController | null>(null);
  const locate = async () => {
    locating$.current?.abort();
    const ctl = new AbortController();
    locating$.current = ctl;
    setLocating(true);
    setLiveAccuracy(null);
    try {
      const p = await takeLocation(
        (fix) => setLiveAccuracy(Math.round(fix.accuracy)),
        25_000,
        ctl.signal,
      );
      setF((prev) => ({ ...prev, lat: p.lat, lng: p.lng, accuracy_m: Math.round(p.accuracy) }));
      void fillAddress(p.lat, p.lng);
      if (p.accuracy > 50)
        toast.warning(
          `Location is only accurate to ${Math.round(p.accuracy)} m. Step outside and take it again if you can.`,
        );
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast.error((e as Error).message);
    } finally {
      if (locating$.current === ctl) {
        locating$.current = null;
        setLocating(false);
      }
    }
  };

  // Faster location (owner, 2026-12-12, round 3): the GPS starts as soon as the form opens and
  // sharpens while the paster fills in the client and store, so it is usually ready by the end.
  useEffect(() => {
    if (recce?.lat == null) void locate();
    return () => locating$.current?.abort();
    // Once, when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Card>
      <CardContent className="space-y-4 p-4 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold">Store details</h2>
          {(given || forLead) && (
            <p className="text-sm text-muted-foreground">
              Filled in by the office. Correct anything that is wrong at the store.
            </p>
          )}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="rc-client">Client</Label>
          {forLead ? (
            <Input
              id="rc-client"
              className="h-11"
              value={`${recce!.client_name} (${recce!.lead!.lead_no})`}
              readOnly
            />
          ) : given ? (
            <Input
              id="rc-client"
              className="h-11 bg-muted/50"
              value={recce!.client_label}
              readOnly
            />
          ) : (
            <Combobox
              id="rc-client"
              value={f.client}
              onChange={(v) => set("client", v)}
              options={options?.clients.map((c) => c.name) ?? []}
              labelOf={short}
              placeholder="Pick the client"
              emptyText="No client by that name. Ask the office to add it."
              className="h-11 w-full"
            />
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="rc-store">Store name</Label>
            <Input
              id="rc-store"
              className="h-11"
              value={f.store_name}
              onChange={(e) => set("store_name", e.target.value)}
              maxLength={120}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rc-area">Area</Label>
            {/* A picker, not a typed list: Android phones ignore <datalist>, so no list opened.
                Search, tap an area, or type a new one and tap "Use ...". */}
            <Combobox
              id="rc-area"
              value={f.area_name}
              onChange={(v) => set("area_name", v.slice(0, 80))}
              options={options?.areas ?? []}
              placeholder="Pick or type the area"
              emptyText="No areas yet. Type the area's name."
              className="h-11 w-full"
            />
            {f.area_name.trim() &&
              options &&
              !options.areas.some((a) => a.toLowerCase() === f.area_name.trim().toLowerCase()) && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  New area. You can use it; the office approves it before an order is made.
                </p>
              )}
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="rc-mgr">Store manager</Label>
            <Input
              id="rc-mgr"
              className="h-11"
              value={f.manager_name}
              onChange={(e) => set("manager_name", e.target.value)}
              maxLength={80}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rc-phone">Manager phone</Label>
            <Input
              id="rc-phone"
              className="h-11"
              type="tel"
              inputMode="tel"
              value={f.manager_phone}
              onChange={(e) => set("manager_phone", e.target.value)}
              maxLength={20}
            />
          </div>
        </div>

        <div className="space-y-3 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-sm font-semibold">Store location</Label>
          </div>
          {/* Two ways to give the store's place (owner, 2026-12-13). */}
          <div
            className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1"
            role="tablist"
            aria-label="How to give the location"
          >
            {(
              [
                ["gps", Crosshair, "Use my location"],
                // A map pin by the typed-address choice (owner, 2026-12-14).
                ["type", MapPinned, "Type the address"],
              ] as const
            ).map(([m, Icon, text]) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => {
                  setMode(m);
                  // Typing stops the GPS, so it cannot replace the picked address's point.
                  if (m === "type") locating$.current?.abort();
                }}
                className={cn(
                  "flex h-11 items-center justify-center gap-2 rounded-md text-sm font-medium transition-colors",
                  mode === m
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="h-4 w-4" />
                {text}
              </button>
            ))}
          </div>
          {mode === "type" && (
            <AddressSearch
              near={f.lat != null && f.lng != null ? { lat: f.lat, lng: f.lng } : null}
              onPick={(p) => {
                autoAddress.current = p.address;
                setF((prev) => ({
                  ...prev,
                  address: p.address,
                  area_name: prev.area_name.trim() ? prev.area_name : (p.area ?? ""),
                  lat: p.lat,
                  lng: p.lng,
                  accuracy_m: null,
                }));
                setAddressNote(
                  "Filled in from the address you picked. Add the shop or floor number if needed.",
                );
              }}
            />
          )}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="rc-address" className="flex items-center gap-1.5">
                <MapPin className="h-4 w-4 text-primary" /> Address
              </Label>
              {(f.address.trim() || f.lat != null) && (
                <a
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary underline underline-offset-2"
                  href={
                    f.lat != null
                      ? mapUrl(f.lat, f.lng ?? 0)
                      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(f.address.trim())}`
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  <MapPinned className="h-3.5 w-3.5" /> Check on map
                </a>
              )}
            </div>
            <Textarea
              id="rc-address"
              rows={2}
              value={f.address}
              placeholder={
                mode === "gps"
                  ? "Fills in from your location"
                  : "Fills in when you pick an address above"
              }
              onChange={(e) => set("address", e.target.value)}
              maxLength={300}
            />
            {addressNote && <p className="text-xs text-muted-foreground">{addressNote}</p>}
          </div>
          {mode === "gps" ? (
            <div className="rounded-lg bg-muted/40 p-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2 text-sm">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  {f.lat != null ? (
                    <div>
                      <a
                        className="font-medium text-primary underline underline-offset-2"
                        href={mapUrl(f.lat, f.lng ?? 0)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {f.lat.toFixed(6)}, {f.lng?.toFixed(6)}
                      </a>
                      <div className="text-xs text-muted-foreground">
                        {f.accuracy_m != null
                          ? `±${f.accuracy_m} m · `
                          : "From the typed address · "}
                        stamped on every photo
                      </div>
                    </div>
                  ) : (
                    <div className="text-muted-foreground">
                      {locating
                        ? "Finding the store's location while you fill in the details."
                        : "Stand at the store and take its location. It is stamped on every photo."}
                    </div>
                  )}
                </div>
                <Button
                  type="button"
                  variant={f.lat != null ? "outline" : "default"}
                  className="h-11"
                  onClick={locate}
                  disabled={locating}
                >
                  {locating ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Crosshair className="mr-2 h-4 w-4" />
                  )}
                  {locating
                    ? liveAccuracy != null
                      ? `Sharpening… ±${liveAccuracy} m`
                      : "Finding you…"
                    : f.lat != null
                      ? "Take again"
                      : "Take location"}
                </Button>
              </div>
              {locating && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Keep filling in the form. The location sharpens by itself for up to 25 seconds and
                  stops as soon as it is within 15 m.
                </p>
              )}
            </div>
          ) : (
            f.lat != null && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <MapPin className="h-3.5 w-3.5 text-primary" />
                Map point:{" "}
                <a
                  className="text-primary underline underline-offset-2"
                  href={mapUrl(f.lat, f.lng ?? 0)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {f.lat.toFixed(6)}, {f.lng?.toFixed(6)}
                </a>
              </p>
            )
          )}
        </div>

        <div className="flex justify-end">
          <Button
            className="h-11 w-full sm:w-auto"
            onClick={() => save.mutate()}
            disabled={save.isPending}
          >
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save and next <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/* ================================================================== photo picking */

/** Two ways to add a photo: the camera, or the gallery (owner, 2026-12-12). */
function PickButtons({
  onPick,
  busy,
  compact,
}: {
  onPick: (f: File) => void;
  busy?: boolean;
  compact?: boolean;
}) {
  const cam = useRef<HTMLInputElement>(null);
  const gal = useRef<HTMLInputElement>(null);
  const take = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) onPick(file);
  };
  return (
    <div className="grid grid-cols-2 gap-2">
      <input
        ref={cam}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={take}
      />
      <input ref={gal} type="file" accept="image/*" className="hidden" onChange={take} />
      <Button
        type="button"
        className={cn("h-11 min-w-0 px-2", compact && "h-10")}
        onClick={() => cam.current?.click()}
        disabled={busy}
      >
        <Camera className="mr-1.5 h-4 w-4 shrink-0" /> <span className="truncate">Camera</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        className={cn("h-11 min-w-0 px-2", compact && "h-10")}
        onClick={() => gal.current?.click()}
        disabled={busy}
      >
        <ImageIcon className="mr-1.5 h-4 w-4 shrink-0" /> <span className="truncate">Gallery</span>
      </Button>
    </div>
  );
}

/**
 * A photo in a frame of fixed size (the className sets it). The picture is fitted inside the
 * frame, so photos of any shape never spill over what is next to them.
 */
function Thumb({
  recceId,
  photo,
  src,
  className,
  cover,
}: {
  recceId: number;
  photo: PhotoRef | null;
  /** A local preview to show instead (a photo not uploaded yet). */
  src?: string;
  className?: string;
  /** Fill the frame and cut the edges (small list icons) instead of showing the whole photo. */
  cover?: boolean;
}) {
  const url = src ?? (photo ? reccePhotoUrl(recceId, photo.id) : null);
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-md border bg-muted/40",
        !url && "border-dashed",
        className,
      )}
    >
      {url ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          className={cn(
            "absolute inset-0 h-full w-full",
            cover ? "object-cover" : "object-contain",
          )}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center text-muted-foreground">
          <ImageIcon className="h-6 w-6" />
        </div>
      )}
    </div>
  );
}

/** One store photo: shows what is there and replaces it from the camera or gallery. */
function StorePhoto({
  recce,
  slot,
  label,
  photo,
  onChange,
}: {
  recce: Recce;
  slot: PhotoSlot;
  label: string;
  photo: PhotoRef | null;
  onChange: (r: Recce) => void;
}) {
  const { user } = useAuth();
  const [pct, setPct] = useState<number | null>(null);
  const pick = async (file: File) => {
    setPct(0);
    try {
      const bmp = await loadPhoto(file);
      const blob = await finishPhoto(bmp, tagFor(recce, user?.name ?? "", label));
      bmp.close();
      onChange(await uploadReccePhoto(recce.id, slot, blob, setPct));
    } catch (e) {
      toast.error(friendlyError(e, (e as Error).message));
    } finally {
      setPct(null);
    }
  };
  return (
    <div className="min-w-0 space-y-2 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-2 text-sm font-medium">
        <span>{label}</span>
        {photo ? (
          <span className="flex items-center gap-1 text-xs text-emerald-600">
            <Check className="h-3.5 w-3.5" />{" "}
            {photo.width >= photo.height ? "Landscape" : "Portrait"}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">Needed</span>
        )}
      </div>
      <Thumb recceId={recce.id} photo={photo} className="h-48 w-full" />
      {pct !== null ? (
        <div className="flex h-11 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />{" "}
          {pct ? `Uploading ${pct}%` : "Preparing photo…"}
        </div>
      ) : (
        <PickButtons onPick={pick} />
      )}
    </div>
  );
}

/* ================================================================== 2. photos */

function PhotosStep({
  recce,
  onChange,
  onNext,
  onBack,
}: {
  recce: Recce;
  onChange: (r: Recce) => void;
  onNext: () => void;
  onBack: () => void;
}) {
  const done = !!recce.photos.outside && !!recce.photos.inside1 && !!recce.photos.inside2;
  return (
    <Card>
      <CardContent className="space-y-4 p-4 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold">Store photos</h2>
          <p className="text-sm text-muted-foreground">
            Hold the phone the way the shot looks best. Landscape stays landscape in the report.
            Photos are kept for 60 days after you submit.
          </p>
        </div>
        {/* As many cards per row as fit (3 on a wide screen, 1 on a phone), never squeezed. */}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-3">
          <StorePhoto
            recce={recce}
            slot="outside"
            label="Outside"
            photo={recce.photos.outside}
            onChange={onChange}
          />
          <StorePhoto
            recce={recce}
            slot="inside1"
            label="Inside 1"
            photo={recce.photos.inside1}
            onChange={onChange}
          />
          <StorePhoto
            recce={recce}
            slot="inside2"
            label="Inside 2"
            photo={recce.photos.inside2}
            onChange={onChange}
          />
        </div>
        <StepNav
          onBack={onBack}
          onNext={onNext}
          nextLabel={done ? "Next: works" : "Skip for now"}
        />
      </CardContent>
    </Card>
  );
}

function StepNav({
  onBack,
  onNext,
  nextLabel,
}: {
  onBack: () => void;
  onNext: () => void;
  nextLabel: string;
}) {
  return (
    <div className="flex gap-2">
      <Button type="button" variant="outline" className="h-11" onClick={onBack}>
        <ChevronLeft className="mr-1 h-4 w-4" /> Back
      </Button>
      <Button type="button" className="h-11 flex-1 sm:flex-none" onClick={onNext}>
        {nextLabel} <ChevronRight className="ml-1 h-4 w-4" />
      </Button>
    </div>
  );
}

/* ================================================================== 3. works */

/** Media the office asked for with no work yet. */
const notMeasured = (r: Recce) =>
  r.planned_media.filter((m) => !r.works.some((w) => w.media_name === m));

function WorksStep({
  recce,
  media,
  onChange,
  onNext,
  onBack,
}: {
  recce: Recce;
  media: { id: number; name: string }[];
  onChange: (r: Recce) => void;
  onNext: () => void;
  onBack: () => void;
}) {
  const [editing, setEditing] = useState<RecceWork | "new" | { plan: string } | null>(null);
  const toMeasure = notMeasured(recce);
  const [removing, setRemoving] = useState<RecceWork | null>(null);
  const del = useMutation({
    mutationFn: (w: RecceWork) => removeWork(recce.id, w.id),
    onSuccess: (r) => {
      onChange(r);
      setRemoving(null);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });

  return (
    <Card>
      <CardContent className="space-y-4 p-4 sm:p-6">
        <div className="flex items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Works</h2>
            <p className="text-sm text-muted-foreground">
              One work per board or panel: photo with the board marked, media and size.
            </p>
          </div>
          <div className="text-right text-sm">
            <div className="font-semibold">{recce.total_sft.toFixed(2)} SFT</div>
            <div className="text-xs text-muted-foreground">{recce.works.length} works</div>
          </div>
        </div>

        {toMeasure.length > 0 && (
          <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
            <p className="text-sm font-medium">Asked for by the office</p>
            {toMeasure.map((m) => (
              <Button
                key={m}
                type="button"
                variant="outline"
                className="h-auto min-h-11 w-full justify-start whitespace-normal bg-background text-left"
                onClick={() => setEditing({ plan: m })}
              >
                <Plus className="mr-2 h-4 w-4 shrink-0" /> {m}
              </Button>
            ))}
          </div>
        )}
        {recce.works.length === 0 && !toMeasure.length && (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            No works yet.
          </p>
        )}
        <ul className="space-y-2">
          {recce.works.map((w) => (
            <li key={w.id} className="flex items-center gap-3 rounded-lg border p-2.5">
              <Thumb recceId={recce.id} photo={w.photo} className="h-16 w-16 shrink-0" cover />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-primary">WORK {pad2(w.seq)}</div>
                <div className="truncate text-sm font-medium">{w.media_name}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {w.width_in} × {w.height_in} in · qty {w.qty} ·{" "}
                  <span className="font-medium text-foreground">{w.sft.toFixed(2)} SFT</span>
                </div>
                {!w.photo && <div className="text-xs font-medium text-amber-600">Photo needed</div>}
              </div>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-10 w-10"
                onClick={() => setEditing(w)}
                aria-label={`Edit work ${w.seq}`}
              >
                <Pencil className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-10 w-10 text-destructive"
                onClick={() => setRemoving(w)}
                aria-label={`Remove work ${w.seq}`}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full border-dashed"
          onClick={() => setEditing("new")}
        >
          <Plus className="mr-2 h-4 w-4" /> Add work
        </Button>
        <StepNav onBack={onBack} onNext={onNext} nextLabel="Review" />
      </CardContent>

      {editing && (
        <WorkDialog
          recce={recce}
          work={editing === "new" || "plan" in editing ? null : editing}
          plan={editing !== "new" && "plan" in editing ? editing.plan : undefined}
          media={media}
          onChange={onChange}
          onClose={() => setEditing(null)}
        />
      )}
      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove work {removing ? pad2(removing.seq) : ""}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its photo goes too. The works after it move up one number.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction onClick={() => removing && del.mutate(removing)}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function WorkDialog({
  recce,
  work,
  plan,
  media,
  onChange,
  onClose,
}: {
  recce: Recce;
  work: RecceWork | null;
  /** A new work for this media, asked for by the office. */
  plan?: string;
  media: { id: number; name: string }[];
  onChange: (r: Recce) => void;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const seq = work?.seq ?? recce.works.length + 1;
  const [f, setF] = useState({
    media: work?.media_name ?? plan ?? "",
    placement: work?.placement ?? "",
    w: work ? String(work.width_in) : "",
    h: work ? String(work.height_in) : "",
    qty: work ? String(work.qty) : "1",
  });
  const [picked, setPicked] = useState<ImageBitmap | null>(null);
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => () => void (photo && URL.revokeObjectURL(photo.url)), [photo]);

  const w = Number(f.w);
  const h = Number(f.h);
  const q = Number(f.qty);
  const sft = w > 0 && h > 0 && q > 0 ? sftOf(w, h, q) : null;
  const mediaId = media.find((m) => m.name === f.media)?.id ?? null;

  const pick = async (file: File) => {
    try {
      setPicked(await loadPhoto(file));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const marked = async (marks: Mark[]) => {
    const bmp = picked!;
    setPicked(null);
    try {
      const blob = await finishPhoto(
        bmp,
        tagFor(recce, user?.name ?? "", `Work ${pad2(seq)}`),
        marks,
      );
      bmp.close();
      setPhoto((old) => {
        if (old) URL.revokeObjectURL(old.url);
        return { blob, url: URL.createObjectURL(blob) };
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const save = async () => {
    if (!mediaId) return toast.error("Pick the media from the list.");
    if (!(w > 0) || !(h > 0)) return toast.error("Enter the width and height in inches.");
    if (!(q >= 1) || !Number.isInteger(q))
      return toast.error("Qty must be a whole number, at least 1.");
    if (!work && !photo) return toast.error("Add the photo of this work.");
    const body = {
      media_id: mediaId,
      placement: f.placement.trim(),
      width_in: w,
      height_in: h,
      qty: q,
    };
    try {
      setBusy("Saving…");
      let r: Recce;
      let workId: number;
      if (work) {
        r = await updateWork(recce.id, work.id, body);
        workId = work.id;
      } else {
        const out = await addWork(recce.id, body);
        r = out.recce;
        workId = out.work_id;
      }
      onChange(r);
      if (photo) {
        setBusy("Uploading photo…");
        onChange(
          await uploadReccePhoto(recce.id, `work-${workId}`, photo.blob, (p) =>
            setBusy(`Uploading photo ${p}%`),
          ),
        );
      }
      onClose();
    } catch (e) {
      toast.error(friendlyError(e, (e as Error).message));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Dialog open={!picked} onOpenChange={(o) => !o && !busy && onClose()}>
        <DialogContent className="max-h-[95vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {work ? "Edit" : "Add"} work {pad2(seq)}
            </DialogTitle>
            <DialogDescription>
              Photo with the board marked, then the media and size in inches.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Thumb
                recceId={recce.id}
                photo={work?.photo ?? null}
                src={photo?.url}
                className="h-56 w-full"
              />
              <PickButtons onPick={pick} busy={!!busy} compact />
            </div>
            <div className="space-y-1.5">
              <Label>Media</Label>
              <Combobox
                value={f.media}
                onChange={(v) => setF((p) => ({ ...p, media: v }))}
                options={media.map((m) => m.name)}
                placeholder="Pick the media"
                className="h-11 w-full"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="wk-w">Width (in)</Label>
                <Input
                  id="wk-w"
                  className="h-11"
                  inputMode="decimal"
                  value={f.w}
                  onChange={(e) => setF((p) => ({ ...p, w: twoDecimals(e.target.value) }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wk-h">Height (in)</Label>
                <Input
                  id="wk-h"
                  className="h-11"
                  inputMode="decimal"
                  value={f.h}
                  onChange={(e) => setF((p) => ({ ...p, h: twoDecimals(e.target.value) }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wk-q">Qty</Label>
                <Input
                  id="wk-q"
                  className="h-11"
                  inputMode="numeric"
                  value={f.qty}
                  onChange={(e) => setF((p) => ({ ...p, qty: e.target.value.replace(/\D/g, "") }))}
                />
              </div>
            </div>
            <div className="rounded-md bg-muted/60 px-3 py-2 text-sm">
              SFT: <span className="font-semibold">{sft != null ? sft.toFixed(2) : "–"}</span>
              <span className="ml-2 text-xs text-muted-foreground">W × H ÷ 144 × Qty</span>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="wk-place">Placement / Remark</Label>
              <Input
                id="wk-place"
                className="h-11"
                placeholder="e.g. Outside, main fascia above the entrance"
                value={f.placement}
                maxLength={200}
                onChange={(e) => setF((p) => ({ ...p, placement: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={onClose}
              disabled={!!busy}
            >
              Cancel
            </Button>
            <Button type="button" className="h-11" onClick={save} disabled={!!busy}>
              {busy ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> {busy}
                </>
              ) : (
                "Save work"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {picked && (
        <MarkupEditor
          bitmap={picked}
          onDone={marked}
          onCancel={() => (picked.close(), setPicked(null))}
        />
      )}
    </>
  );
}

/* ================================================================== 4. review */

function ReviewStep({
  recce,
  onChange,
  onEdit,
}: {
  recce: Recce;
  onChange: (r: Recce) => void;
  onEdit: (step: number) => void;
}) {
  const qc = useQueryClient();
  const [notes, setNotes] = useState(recce.notes ?? "");
  const [confirm, setConfirm] = useState(false);
  const saveNotes = async () => {
    if ((recce.notes ?? "") === notes.trim()) return recce;
    const r = await updateRecce(recce.id, { notes: notes.trim() || null });
    onChange(r);
    return r;
  };
  const submit = useMutation({
    mutationFn: async () => {
      await saveNotes();
      return submitRecce(recce.id);
    },
    onSuccess: (r) => {
      onChange(r);
      qc.invalidateQueries({ queryKey: ["recces"] });
      // The page now shows the done screen with Make, Download and Share for the PDF and PPT.
      toast.success(`Submitted as ${r.recce_no}.`);
      window.scrollTo({ top: 0 });
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const media = useMemo(() => new Set(recce.works.map((w) => w.media_name)).size, [recce.works]);

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-1 p-4 sm:p-6">
          <h2 className="text-lg font-semibold">Check everything before you submit</h2>
          <p className="text-sm text-muted-foreground">
            Tap Edit on any part to change it. After submit the Recce cannot be changed.
          </p>
          {recce.missing.length > 0 && (
            <div className="mt-3 space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              <div className="flex items-center gap-1.5 font-medium">
                <AlertTriangle className="h-4 w-4" /> Still needed
              </div>
              <ul className="list-disc pl-5">
                {recce.missing.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          )}
          {notMeasured(recce).length > 0 && (
            <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              The office asked for these and they are not measured:{" "}
              <span className="font-medium">{notMeasured(recce).join(", ")}</span>. You can still
              submit. Say why in the notes.
            </p>
          )}
        </CardContent>
      </Card>

      <ReviewSection title="Store" onEdit={() => onEdit(0)}>
        <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Client</dt>
          <dd>{recce.client_name ? <ClientName name={recce.client_name} /> : "–"}</dd>
          <dt className="text-muted-foreground">Store</dt>
          <dd className="font-medium">{recce.store_name || "–"}</dd>
          <dt className="text-muted-foreground">Area</dt>
          <dd>{recce.area_name || "–"}</dd>
          <dt className="text-muted-foreground">Address</dt>
          <dd>{recce.address || "–"}</dd>
          <dt className="text-muted-foreground">Manager</dt>
          <dd>{[recce.manager_name, recce.manager_phone].filter(Boolean).join(" · ") || "–"}</dd>
          <dt className="text-muted-foreground">Location</dt>
          <dd>
            {recce.lat != null ? (
              <a
                className="text-primary underline underline-offset-2"
                href={mapUrl(recce.lat, recce.lng ?? 0)}
                target="_blank"
                rel="noreferrer"
              >
                {recce.lat.toFixed(6)}, {recce.lng?.toFixed(6)}
                {recce.accuracy_m != null ? ` (±${recce.accuracy_m} m)` : ""}
              </a>
            ) : (
              "–"
            )}
          </dd>
        </dl>
      </ReviewSection>

      <ReviewSection title="Store photos" onEdit={() => onEdit(1)}>
        <div className="grid grid-cols-3 gap-2">
          {(["outside", "inside1", "inside2"] as const).map((k, i) => (
            <div key={k} className="space-y-1">
              <Thumb recceId={recce.id} photo={recce.photos[k]} className="h-28 w-full" />
              <div className="text-center text-xs text-muted-foreground">
                {["Outside", "Inside 1", "Inside 2"][i]}
              </div>
            </div>
          ))}
        </div>
      </ReviewSection>

      <ReviewSection
        title={`Works · ${recce.works.length} · ${recce.total_sft.toFixed(2)} SFT · ${media} media`}
        onEdit={() => onEdit(2)}
      >
        <ul className="divide-y text-sm">
          {recce.works.map((w) => (
            <li key={w.id} className="flex items-center gap-3 py-2">
              <Thumb recceId={recce.id} photo={w.photo} className="h-14 w-14 shrink-0" cover />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">
                  {pad2(w.seq)} · {w.media_name}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {w.placement || "No placement noted"}
                </div>
              </div>
              <div className="text-right text-xs">
                <div className="whitespace-nowrap">
                  {w.width_in} × {w.height_in} in × {w.qty}
                </div>
                <div className="font-semibold">{w.sft.toFixed(2)} SFT</div>
              </div>
            </li>
          ))}
        </ul>
      </ReviewSection>

      <Card>
        <CardContent className="space-y-2 p-4 sm:p-6">
          <Label htmlFor="rc-notes">Site notes (optional)</Label>
          <Textarea
            id="rc-notes"
            rows={3}
            maxLength={1000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={() => void saveNotes().catch(() => {})}
            placeholder="Anything the office should know about this store"
          />
        </CardContent>
      </Card>

      <div className="sticky bottom-3 z-10">
        <Button
          className="h-12 w-full text-base shadow-lg"
          disabled={recce.missing.length > 0 || submit.isPending}
          onClick={() => setConfirm(true)}
        >
          {submit.isPending ? (
            <Loader2 className="mr-2 h-5 w-5 animate-spin" />
          ) : (
            <Send className="mr-2 h-5 w-5" />
          )}
          Submit Recce
        </Button>
      </div>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Submit this Recce?</AlertDialogTitle>
            <AlertDialogDescription>
              {recce.works.length} works, {recce.total_sft.toFixed(2)} SFT for {recce.store_name}.
              After submit it cannot be changed. The PDF and PPT are made on the server.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Check again</AlertDialogCancel>
            <AlertDialogAction onClick={() => submit.mutate()}>Submit</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ReviewSection({
  title,
  onEdit,
  children,
}: {
  title: string;
  onEdit: () => void;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardContent className="space-y-3 p-4 sm:p-6">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold">{title}</h3>
          <Button type="button" variant="outline" size="sm" className="h-9" onClick={onEdit}>
            <Pencil className="mr-1.5 h-3.5 w-3.5" /> Edit
          </Button>
        </div>
        {children}
      </CardContent>
    </Card>
  );
}
