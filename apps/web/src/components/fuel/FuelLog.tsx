import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { format } from "date-fns";
import { toast } from "sonner";
import { AlertTriangle, Camera, Check, Fuel, Gauge, ImageUp, Loader2, Trash2, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, LoadingState } from "@/components/layout/PageStates";
import { addFuelFill, deleteFuelFill, fetchFuel, fetchFuelVehicles, FUEL_PHOTOS, fuelPhotoUrl, type FuelFillRow, type FuelPhotoKind } from "@/api/fuel";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { shrinkImage } from "@/lib/image";
import { cn } from "@/lib/utils";

const KEY = ["fuel"];
const km = (n: number) => `${n.toLocaleString("en-IN")} km`;
const todayIst = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
/** "Bill 1234 · Voucher 88", or nothing when neither was written. */
const papers = (f: FuelFillRow) => [f.bill_no && `Bill ${f.bill_no}`, f.voucher_no && `Voucher ${f.voucher_no}`].filter(Boolean).join(" · ");
const day = (iso: string) => format(new Date(`${iso}T00:00:00`), "dd MMM");

function Mileage({ f }: { f: FuelFillRow }) {
  if (f.kmpl === null) {
    return <span className="text-xs text-muted-foreground">{f.full_tank ? "First fill" : "Part fill"}</span>;
  }
  return (
    <span className={cn("inline-flex items-center gap-1 font-semibold tabular-nums", f.low ? "text-destructive" : "text-blue-600 dark:text-blue-400")}>
      {f.low && <AlertTriangle className="h-3.5 w-3.5" aria-label="Below the least mileage allowed" />}
      {f.kmpl} km/l
    </span>
  );
}

function useRemove() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deleteFuelFill,
    onSuccess: () => {
      toast.success("Fill removed");
      qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => toast.error("Could not remove it", { description: friendlyError(e) }),
  });
}

interface Shot {
  /** For the preview: the shrunk photo as a data address. */
  url: string;
  base64: string;
}

/** Shrinks a photo on the phone and reads it, ready to send inside the fill. */
async function readShot(file: File): Promise<Shot> {
  let small: Blob;
  try {
    small = await shrinkImage(file, { maxSide: 1600, quality: 0.8 });
  } catch {
    throw new Error("This photo could not be opened. Take it again or pick another.");
  }
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("This photo could not be read. Take it again."));
    reader.readAsDataURL(small);
  });
  return { url, base64: url.slice(url.indexOf(",") + 1) };
}

/**
 * One photo of the refill. Taking it and uploading it are two buttons of the same size, side by side
 * (owner, 2027-01-02): a photo already on the phone is as good as a new one. They stay under the
 * photo, to replace it.
 */
function PhotoButtons({ label, shot, onShot, disabled }: { label: string; shot?: Shot; onShot: (s: Shot) => void; disabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const take = async (file: File) => {
    setBusy(true);
    try {
      onShot(await readShot(file));
    } catch (e) {
      toast.error("Take the photo again", { description: friendlyError(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="group" aria-label={label} className="space-y-2">
      {shot ? (
        <img src={shot.url} alt={label} className="h-36 w-full rounded-xl border bg-muted/40 object-contain" />
      ) : (
        <p className="text-sm">{label}</p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <PickPhoto icon={Camera} text="Take Photo" label={label} camera busy={busy} disabled={disabled} onFile={take} />
        <PickPhoto icon={ImageUp} text="Upload Photo" label={label} busy={busy} disabled={disabled} onFile={take} />
      </div>
    </div>
  );
}

/** One of the two buttons, with the hidden file box it opens: the camera, or the photos on the phone. */
function PickPhoto({ icon: Icon, text, label, camera, busy, disabled, onFile }: { icon: LucideIcon; text: string; label: string; camera?: boolean; busy: boolean; disabled: boolean; onFile: (f: File) => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture={camera ? "environment" : undefined}
        className="hidden"
        aria-label={`${text}: ${label}`}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void onFile(f);
        }}
      />
      <button
        type="button"
        disabled={disabled || busy}
        aria-label={`${text}: ${label}`}
        onClick={() => input.current?.click()}
        className="flex min-h-14 items-center justify-center gap-2 rounded-xl border border-orange-500/60 bg-orange-500/5 px-2 text-sm font-semibold hover:bg-orange-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        {busy ? <Loader2 className="h-5 w-5 shrink-0 animate-spin text-orange-500" aria-hidden /> : <Icon className="h-5 w-5 shrink-0 text-orange-500" aria-hidden />}
        {text}
      </button>
    </>
  );
}

/** A numbered part of the refill, ticked once it is filled in. */
function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <section className="space-y-3 border-t pt-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <span className={cn("flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs text-white", done ? "bg-blue-500" : "bg-orange-500")}>
          {done ? <Check className="h-3.5 w-3.5" aria-label="Done" /> : n}
        </span>
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The photos of one fill. */
function FillPhotos({ f, onClose }: { f: FuelFillRow | null; onClose: () => void }) {
  return (
    <Dialog open={!!f} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        {f && (
          <>
            <DialogHeader>
              <DialogTitle>
                {f.vehicle.reg_no} · {day(f.filled_on)}
              </DialogTitle>
              <DialogDescription>
                {km(f.odometer_km)} · {f.litres} litres{f.driver && ` · ${f.driver.name}`}
              </DialogDescription>
            </DialogHeader>
            <p className="text-sm">
              Mileage: <Mileage f={f} />
              {f.km !== null && <span className="text-muted-foreground"> over {km(f.km)}</span>}
            </p>
            {papers(f) && <p className="break-words text-sm">{papers(f)}</p>}
            {f.photos.length === 0 ? (
              <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">No photos with this fill.</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {FUEL_PHOTOS.filter((p) => f.photos.includes(p.kind)).map((p) => (
                  <a key={p.kind} href={fuelPhotoUrl(f.id, p.kind)} target="_blank" rel="noreferrer" className="block rounded-xl border p-2 text-sm font-medium">
                    <img src={fuelPhotoUrl(f.id, p.kind)} alt={p.label} loading="lazy" className="mb-2 h-52 w-full rounded-lg bg-muted/40 object-contain" />
                    {p.label}
                  </a>
                ))}
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The driver's form for one refill: the meter, the pump at zero, the pump when done, the bill. */
function FillForm() {
  const qc = useQueryClient();
  const [date, setDate] = useState(todayIst());
  const [reason, setReason] = useState("");
  const { data: vehicles = [], isLoading } = useQuery({ queryKey: [...KEY, "vehicles", date], queryFn: () => fetchFuelVehicles(date) });
  const [vehicleId, setVehicleId] = useState<string>("");
  useEffect(() => { setVehicleId(""); setReason(""); }, [date]);
  const [odo, setOdo] = useState("");
  const [litres, setLitres] = useState("");
  const [amount, setAmount] = useState("");
  const [billNo, setBillNo] = useState("");
  const [voucherNo, setVoucherNo] = useState("");
  const [full, setFull] = useState(true);
  const [shots, setShots] = useState<Partial<Record<FuelPhotoKind, Shot>>>({});

  // The driver's usual vehicle is picked for them.
  useEffect(() => {
    if (!vehicleId && vehicles.length) setVehicleId(String(vehicles[0].id));
  }, [vehicles, vehicleId]);
  const vehicle = vehicles.find((v) => String(v.id) === vehicleId);
  const substitute = !!vehicle && !vehicle.mine && vehicles.some(v => v.mine);
  const since = vehicle?.last_km != null && Number(odo) > vehicle.last_km ? Number(odo) - vehicle.last_km : null;

  const save = useMutation({
    mutationFn: () =>
      addFuelFill({ vehicle_id: Number(vehicleId), filled_on: date, odometer_km: Number(odo), litres: Number(litres), amount: Number(amount), full_tank: full, bill_no: billNo.trim() || undefined, voucher_no: voucherNo.trim() || undefined, substitution_reason: substitute ? reason.trim() : undefined, photos: Object.fromEntries(FUEL_PHOTOS.map((p) => [p.kind, shots[p.kind]!.base64])) as Record<FuelPhotoKind, string> }),
    onSuccess: (r) => {
      if (r.kmpl !== null && r.low) {
        toast.error(`${r.kmpl} km per litre: too low`, {
          description: `${km(r.km ?? 0)} since the last full tank. It must be at least ${r.min_kmpl} km per litre. The office has been told.`,
          duration: 10_000,
        });
      } else if (r.kmpl !== null) {
        toast.success(`${r.kmpl} km per litre`, { description: `${km(r.km ?? 0)} since the last full tank.` });
      } else {
        toast.success("Fill saved", { description: full ? "Mileage shows from the next full tank." : "Part fill: it counts toward the next full tank." });
      }
      setOdo("");
      setLitres("");
      setAmount("");
      setBillNo("");
      setVoucherNo("");
      setReason("");
      setFull(true);
      setShots({});
      qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => toast.error("Could not save the fill", { description: friendlyError(e) }),
  });

  const missing = FUEL_PHOTOS.filter((p) => !shots[p.kind]);
  const photo = (kind: FuelPhotoKind, label: string) => (
    <PhotoButtons label={label} shot={shots[kind]} disabled={save.isPending} onShot={(s) => setShots((old) => ({ ...old, [kind]: s }))} />
  );
  const ready = !missing.length && (!substitute || !!reason.trim()) && vehicleId && date && Number(odo) > 0 && Number(litres) > 0 && Number(amount) > 0;

  if (isLoading) return <LoadingState label="Loading vehicles…" />;
  if (!vehicles.length) {
    return <EmptyState icon={Fuel} title="No vehicle yet" description="Ask the office to add your vehicle." />;
  }
  return (
    <form
      className="space-y-4 rounded-xl border p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Fuel className="h-5 w-5 text-orange-500" aria-hidden /> New refill
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label>Vehicle number</Label>
          <Select value={vehicleId} onValueChange={setVehicleId}>
            <SelectTrigger className="h-11">
              <SelectValue placeholder="Pick the vehicle" />
            </SelectTrigger>
            <SelectContent>
              {vehicles.map((v) => (
                <SelectItem key={v.id} value={String(v.id)}>
                  {v.reg_no} · {v.type}
                  {v.mine ? " (yours)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {substitute && <Label>Reason for using another vehicle<Input value={reason} maxLength={300} required onChange={e => setReason(e.target.value)} /></Label>}
          {vehicle?.last_km != null && <p className="text-xs text-muted-foreground">Last fill at {km(vehicle.last_km)}</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="fuel-date">Date</Label>
          <Input id="fuel-date" type="date" className="h-11" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <Step n={1} title="Vehicle meter" done={Number(odo) > 0 && !!shots.METER}>
        {photo("METER", "Photo of the km meter")}
        <div className="space-y-1.5">
          <Label htmlFor="fuel-odo">Meter reading now (km)</Label>
          <Input id="fuel-odo" inputMode="numeric" className="h-11" value={odo} onChange={(e) => setOdo(e.target.value.replace(/\D/g, ""))} placeholder="e.g. 12760" />
          {since !== null && <p className="text-xs text-muted-foreground">{km(since)} since the last fill</p>}
        </div>
      </Step>
      <Step n={2} title="Pump at 0, before filling" done={!!shots.PUMP_ZERO}>
        {photo("PUMP_ZERO", "Photo of the pump showing 0")}
      </Step>
      <Step n={3} title="Pump after filling" done={!!shots.PUMP_FULL && Number(litres) > 0 && Number(amount) > 0}>
        {photo("PUMP_FULL", "Photo of the pump with litres and amount")}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="fuel-litres">Litres filled</Label>
            <Input id="fuel-litres" inputMode="decimal" className="h-11" value={litres} onChange={(e) => setLitres(e.target.value.replace(/[^\d.]/g, ""))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fuel-amount">Amount paid ₹</Label>
            <Input id="fuel-amount" inputMode="decimal" className="h-11" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
          </div>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={full} onCheckedChange={(v) => setFull(v === true)} className="mt-0.5" />
          <span>
            Tank filled full
            <span className="block text-xs text-muted-foreground">Fill it full each time if you can: mileage is worked out from one full tank to the next.</span>
          </span>
        </label>
      </Step>
      <Step n={4} title="Bill paid by the company credit card" done={!!shots.BILL}>
        {photo("BILL", "Photo of the bill")}
        {/* Not every pump prints them, so neither is asked for (owner, 2027-01-02). */}
        <div className="grid grid-cols-2 items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="fuel-bill">Bill number (optional)</Label>
            <Input id="fuel-bill" className="as-typed h-11" maxLength={40} autoComplete="off" value={billNo} onChange={(e) => setBillNo(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fuel-voucher">Voucher number (optional)</Label>
            <Input id="fuel-voucher" className="as-typed h-11" maxLength={40} autoComplete="off" value={voucherNo} onChange={(e) => setVoucherNo(e.target.value)} />
          </div>
        </div>
      </Step>
      {missing.length > 0 && <p className="text-xs text-muted-foreground">Photos left: {missing.map((p) => p.label).join(", ")}</p>}
      <Button type="submit" className="h-12 w-full text-base" disabled={!ready || save.isPending}>
        {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Save refill
      </Button>
    </form>
  );
}

/** The driver's page: the form, then their last fills with km per litre. */
export function DriverFuel() {
  const { data, isLoading } = useQuery({ queryKey: [...KEY, "mine"], queryFn: () => fetchFuel() });
  const remove = useRemove();
  const [open, setOpen] = useState<FuelFillRow | null>(null);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <FillForm />
      <FillPhotos f={open} onClose={() => setOpen(null)} />
      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Your refills</h2>
        {isLoading || !data ? (
          <LoadingState label="Loading…" />
        ) : data.fills.length === 0 ? (
          <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">No fills yet.</p>
        ) : (
          <ul className="divide-y rounded-xl border">
            {data.fills.map((f) => (
              <li key={f.id} {...rowOpen(() => setOpen(f))} data-focus={f.id} className={cn(ROW_CLASS, "flex items-center justify-between gap-3 px-4 py-3", f.low && "bg-destructive/5")}>
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    {f.vehicle.reg_no} · {km(f.odometer_km)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {day(f.filled_on)} · {f.litres} l · {inr(f.amount)}
                    {!f.full_tank && " · part fill"}
                  </p>
                  {papers(f) && <p className="break-words text-xs text-muted-foreground">{papers(f)}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Mileage f={f} />
                  {f.can_delete && (
                    <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Remove this fill" disabled={remove.isPending} onClick={() => remove.mutate(f.id)}>
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** The office's month view: a line per vehicle, then every fill. */
export function OfficeFuel() {
  // A low mileage alert leads to the month of its fill.
  const { month: asked } = useSearch({ strict: false }) as { month?: unknown };
  const linked = typeof asked === "string" && /^\d{4}-\d{2}$/.test(asked) ? asked : null;
  const [month, setMonth] = useState(linked ?? todayIst().slice(0, 7));
  useEffect(() => {
    if (!linked) return;
    setMonth(linked);
    setVehicleId(undefined);
  }, [linked]);
  const [open, setOpen] = useState<FuelFillRow | null>(null);
  const [vehicleId, setVehicleId] = useState<number | undefined>();
  const { data, isLoading } = useQuery({ queryKey: [...KEY, "office", month, vehicleId], queryFn: () => fetchFuel({ month, vehicle_id: vehicleId }) });
  const remove = useRemove();
  const cars = useTableTools(data?.vehicles, {
    Vehicle: (v) => v.reg_no,
    Type: (v) => v.type,
    Fills: { number: (v) => v.fills },
    km: { number: (v) => v.km },
    Litres: { number: (v) => v.litres },
    Amount: { number: (v) => v.amount, unit: "₹" },
    "km/l": { number: (v) => v.kmpl },
    "Usual km/l": { number: (v) => v.average_kmpl },
    "₹ per km": { number: (v) => v.per_km, unit: "₹" },
  }, { label: "vehicles" });
  const fills = useTableTools(
    data?.fills,
    {
      Date: { date: (f) => f.filled_on },
      Vehicle: (f) => f.vehicle.reg_no,
      Driver: (f) => f.driver?.name ?? "",
      "Bill number": (f) => f.bill_no ?? "",
      "Voucher number": (f) => f.voucher_no ?? "",
      Meter: { number: (f) => f.odometer_km },
      km: { number: (f) => f.km },
      Litres: { number: (f) => f.litres },
      Amount: { number: (f) => f.amount, unit: "₹" },
    },
    { label: "fills" },
  );
  const totals = useMemo(() => {
    const v = data?.vehicles ?? [];
    return { amount: v.reduce((s, x) => s + x.amount, 0), litres: v.reduce((s, x) => s + x.litres, 0), low: v.reduce((s, x) => s + x.low, 0) };
  }, [data]);

  return (
    <div className="space-y-4">
      <FillPhotos f={open} onClose={() => setOpen(null)} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="fuel-month">Month</Label>
          <Input id="fuel-month" type="month" value={month} onChange={(e) => setMonth(e.target.value || todayIst().slice(0, 7))} className="w-44" />
        </div>
        {vehicleId && (
          <Button variant="outline" onClick={() => setVehicleId(undefined)}>
            All vehicles
          </Button>
        )}
      </div>

      {isLoading || !data ? (
        <LoadingState label="Loading…" />
      ) : data.fills.length === 0 ? (
        <EmptyState icon={Fuel} title="No fills this month" description="Drivers enter each fill from Fuel Refill on their phone." />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {!data.hide_costs && <div className="rounded-xl border border-orange-500/30 bg-orange-500/5 p-4">
              <p className="text-xs text-muted-foreground">Spent on fuel</p>
              <p className="text-xl font-semibold tabular-nums text-orange-600">{inr(totals.amount)}</p>
            </div>}
            <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-4">
              <p className="text-xs text-muted-foreground">Litres</p>
              <p className="text-xl font-semibold tabular-nums text-blue-600">{Math.round(totals.litres * 100) / 100}</p>
            </div>
            <div className={cn("rounded-xl border p-4", totals.low ? "border-destructive/30 bg-destructive/5" : "")}>
              <p className="text-xs text-muted-foreground">Fills below {data.min_kmpl} km per litre</p>
              <p className={cn("text-xl font-semibold tabular-nums", totals.low && "text-destructive")}>{totals.low}</p>
            </div>
          </div>

          <section className="overflow-x-auto rounded-xl border">
            <div className="border-b p-3">{cars.bar}</div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Vehicle{cars.filter("Vehicle")}{cars.filter("Type")}</TableHead>
                  <TableHead className="whitespace-nowrap text-right">Fills{cars.filter("Fills")}</TableHead>
                  <TableHead className="whitespace-nowrap text-right">km{cars.filter("km")}</TableHead>
                  <TableHead className="whitespace-nowrap text-right">Litres{cars.filter("Litres")}</TableHead>
                  {!data.hide_costs && <TableHead className="whitespace-nowrap text-right">Amount{cars.filter("Amount")}</TableHead>}
                  <TableHead className="whitespace-nowrap text-right">km/l this month{cars.filter("km/l")}</TableHead>
                  <TableHead className="whitespace-nowrap text-right">Usual km/l{cars.filter("Usual km/l")}</TableHead>
                  {!data.hide_costs && <TableHead className="whitespace-nowrap text-right">₹ per km{cars.filter("₹ per km")}</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {cars.rows.length === 0 && <NoMatch cols={8} />}
                {cars.rows.map((v) => (
                  <TableRow key={v.id} {...rowOpen(() => setVehicleId(v.id))}>
                    <TableCell className="font-medium">
                      {v.reg_no} <span className="text-xs text-muted-foreground">{v.type}</span>
                      {v.low > 0 && <AlertTriangle className="ml-1.5 inline h-3.5 w-3.5 text-destructive" aria-label={`${v.low} low fills`} />}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{v.fills}</TableCell>
                    <TableCell className="text-right tabular-nums">{v.km.toLocaleString("en-IN")}</TableCell>
                    <TableCell className="text-right tabular-nums">{v.litres}</TableCell>
                  {!data.hide_costs && <TableCell className="text-right tabular-nums">{inr(v.amount)}</TableCell>}
                    <TableCell className={cn("text-right font-semibold tabular-nums", v.kmpl !== null && v.kmpl < data.min_kmpl && "text-destructive")}>{v.kmpl ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">{v.average_kmpl ?? "—"}</TableCell>
                  {!data.hide_costs && <TableCell className="text-right tabular-nums">{v.per_km != null ? `₹${v.per_km}` : "—"}</TableCell>}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>

          <section className="overflow-x-auto rounded-xl border">
            <div className="border-b p-3">{fills.bar}</div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date{fills.filter("Date")}</TableHead>
                  <TableHead>Vehicle{fills.filter("Vehicle")}</TableHead>
                  <TableHead>Driver{fills.filter("Driver")}</TableHead>
                  <TableHead className="whitespace-nowrap">Bill number{fills.filter("Bill number")}</TableHead>
                  <TableHead className="whitespace-nowrap">Voucher number{fills.filter("Voucher number")}</TableHead>
                  <TableHead className="whitespace-nowrap text-right">Meter{fills.filter("Meter")}</TableHead>
                  <TableHead className="whitespace-nowrap text-right">km{fills.filter("km")}</TableHead>
                  <TableHead className="whitespace-nowrap text-right">Litres{fills.filter("Litres")}</TableHead>
                  {!data.hide_costs && <TableHead className="whitespace-nowrap text-right">Amount{fills.filter("Amount")}</TableHead>}
                  <TableHead className="text-right">
                    <Gauge className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                    Mileage
                  </TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {fills.rows.length === 0 && <NoMatch cols={11} />}
                {fills.rows.map((f) => (
                  <TableRow key={f.id} {...rowOpen(() => setOpen(f))} data-focus={f.id} className={cn(ROW_CLASS, f.low && "bg-destructive/5")}>
                    <TableCell className="whitespace-nowrap">
                      {day(f.filled_on)}
                      {f.photos.length > 0 && <Camera className="ml-1.5 inline h-3.5 w-3.5 text-blue-500" aria-label="Has photos" />}
                    </TableCell>
                    <TableCell>{f.vehicle.reg_no}{f.substitution_reason && <p className="text-xs">Substitution: {f.substitution_reason}</p>}</TableCell>
                    <TableCell>{f.driver?.name ?? "—"}</TableCell>
                    <TableCell className="as-typed">{f.bill_no ?? "—"}</TableCell>
                    <TableCell className="as-typed">{f.voucher_no ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{f.odometer_km.toLocaleString("en-IN")}</TableCell>
                    <TableCell className="text-right tabular-nums">{f.km?.toLocaleString("en-IN") ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {f.litres}
                      {!f.full_tank && <span className="ml-1 text-xs text-muted-foreground">part</span>}
                    </TableCell>
                  {!data.hide_costs && <TableCell className="text-right tabular-nums">{inr(f.amount)}</TableCell>}
                    <TableCell className="text-right">
                      <Mileage f={f} />
                    </TableCell>
                    <TableCell>
                      {f.can_delete && (
                        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Remove this fill" disabled={remove.isPending} onClick={() => remove.mutate(f.id)}>
                          <Trash2 className="h-4 w-4" aria-hidden />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        </>
      )}
    </div>
  );
}
