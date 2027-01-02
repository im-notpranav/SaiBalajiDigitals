import { useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Camera, Check, ChevronsUpDown, ImageUp, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { findPettyOrders, MODES, optionsQuery, PETTY, type PettyBalances, type PettyMode, type PettyOrder } from "@/api/petty";
import { ClientName } from "@/components/common/ClientName";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useDebounce } from "@/hooks/use-debounce";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";
import { shrinkImage } from "@/lib/image";
import { plainFigure } from "@/lib/sum";
import { cn } from "@/lib/utils";

/** Small pieces the petty cash pages share. */

export const todayIst = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
export const showDay = (day: string) => format(new Date(`${day}T00:00:00`), "dd MMM yyyy");
/** What is typed in an amount box, or null while it is not an amount. */
export const amountOf = (text: string): number | null => (/^\d+(\.\d{1,2})?$/.test(text) ? Number(text) : null);
/** Adds rupees in paise, so the foot of a filtered list does not drift. */
export const addUp = (amounts: (number | null)[]) => amounts.reduce<number>((n, a) => n + Math.round((a ?? 0) * 100), 0) / 100;

/** One change: says so when saved, says why when not, and loads petty cash again. */
export function usePettySave<T, R>(run: (v: T) => Promise<R>, done: string, after?: (r: R, v: T) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (r, v) => {
      toast.success(done);
      after?.(r, v);
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: PETTY });
      void qc.invalidateQueries({ queryKey: ["pending-tasks"] });
    },
  });
}

export function Field({ id, label, hint, optional, className, children }: { id?: string; label: string; hint?: ReactNode; optional?: boolean; className?: string; children: ReactNode }) {
  return (
    <div className={cn("grid min-w-0 content-start gap-1.5", className)}>
      <Label htmlFor={id}>
        {label} {optional && <span className="font-normal text-muted-foreground">(optional)</span>}
      </Label>
      {children}
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** Rupees and paise, with the number pad of a phone. */
export function AmountInput({ value, onChange, className, ...props }: Omit<React.ComponentProps<typeof Input>, "value" | "onChange"> & { value: string; onChange: (v: string) => void }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-semibold text-muted-foreground" aria-hidden>₹</span>
      <Input
        inputMode="decimal"
        autoComplete="off"
        placeholder="0"
        {...props}
        className={cn("h-11 pl-8 text-lg font-semibold tabular-nums md:text-lg", className)}
        value={value}
        onChange={(e) => onChange(plainFigure(e.target.value).slice(0, 11))}
      />
    </div>
  );
}

/** One of a few, as buttons to press. The arrow keys move along them. */
export function Choices<K extends string>({ label, value, onChange, options, className }: { label: string; value: K | null; onChange: (v: K) => void; options: readonly { key: K; label: string }[]; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("flex flex-wrap gap-1.5", className)}>
      {options.map((o, i) => {
        const on = o.key === value;
        return (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (value === null && i === 0) ? 0 : -1}
            onClick={() => onChange(o.key)}
            className={cn(
              "min-h-11 rounded-lg border px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              on ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** How money goes out or comes in. With `balances` it says what that part of the box holds. */
export function ModePick({ label = "By", value, onChange, balances, amount }: { label?: string; value: PettyMode; onChange: (m: PettyMode) => void; balances?: PettyBalances; amount?: number | null }) {
  const has = balances && (value === "CASH" ? balances.cash : balances.bank);
  const short = has != null && amount != null && amount > has;
  return (
    <Field label={label} hint={has != null && <span className={cn(short && "font-semibold text-destructive")}>{value === "CASH" ? "Cash in counter" : "UPI and bank"}: {inr(has)}{short && ". Not enough."}</span>}>
      <Choices label={label} value={value} onChange={onChange} options={MODES} className="grid grid-cols-3" />
    </Field>
  );
}

export interface PersonValue {
  id: number | null;
  name: string;
}
/** A person here, or a name typed by hand. */
export function PersonPick({ id, value, onChange, placeholder = "Pick or type a name" }: { id: string; value: PersonValue; onChange: (p: PersonValue) => void; placeholder?: string }) {
  const { data, isLoading } = useQuery(optionsQuery);
  const people = data?.people ?? [];
  const nameOf = (key: string) => (key.startsWith("#") ? (people.find((p) => `#${p.id}` === key)?.name ?? value.name) : key);
  return (
    <Combobox
      id={id}
      className="h-11"
      value={value.id ? `#${value.id}` : value.name}
      options={people.map((p) => `#${p.id}`)}
      labelOf={nameOf}
      isLoading={isLoading}
      placeholder={placeholder}
      onChange={(key) => onChange(key.startsWith("#") ? { id: Number(key.slice(1)), name: nameOf(key) } : { id: null, name: key.trim() })}
    />
  );
}

/** Any order, or a general expense number. Shows the client beside it. `find` is where another page looks them up. */
export function OrderPick({ id, value, onChange, find = findPettyOrders, source = "petty-orders" }: { id: string; value: PettyOrder | null; onChange: (o: PettyOrder | null) => void; find?: typeof findPettyOrders; source?: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const typed = useDebounce(q.trim(), 250);
  const { data, isFetching } = useQuery({ queryKey: [source, typed], queryFn: () => find(typed), enabled: open });
  return (
    <div className="flex gap-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} className="h-11 min-w-0 flex-1 justify-between font-normal">
            {value ? (
              <span className="min-w-0 truncate text-left">
                <span className="font-semibold text-primary">{value.order_no}</span> · <ClientName name={value.client_name} />
              </span>
            ) : (
              <span className="text-muted-foreground">Search order number or client</span>
            )}
            <ChevronsUpDown className="opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[var(--radix-popover-trigger-width)] min-w-64 p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput value={q} onValueChange={setQ} placeholder="Order number, client or general expense" />
            <CommandList>
              {isFetching && !data ? <div className="p-4 text-center text-sm text-muted-foreground">Searching…</div> : <CommandEmpty>No order found.</CommandEmpty>}
              <CommandGroup>
                {(data?.orders ?? []).map((o) => (
                  <CommandItem
                    key={o.id}
                    value={String(o.id)}
                    onSelect={() => {
                      onChange(o);
                      setOpen(false);
                    }}
                  >
                    <Check className={cn("mr-2 h-4 w-4", value?.id === o.id ? "opacity-100" : "opacity-0")} />
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-semibold text-primary">{o.order_no}</span> · <ClientName name={o.client_name} />
                    </span>
                    {o.is_general && <span className="ml-2 text-xs text-muted-foreground">General</span>}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value && (
        <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" onClick={() => onChange(null)} aria-label="Clear the order">
          <X aria-hidden />
        </Button>
      )}
    </div>
  );
}

/** A date up to today. */
export function DayInput({ id, value, onChange }: { id: string; value: string; onChange: (day: string) => void }) {
  return <Input id={id} type="date" className="h-11" max={todayIst()} value={value} onChange={(e) => onChange(e.target.value)} />;
}

/** Photos are made smaller on the phone first; a PDF, or one that cannot be opened here, goes as it is. */
async function ready(file: File): Promise<File> {
  if (!file.type.startsWith("image/")) return file;
  try {
    const small = await shrinkImage(file, { maxSide: 1800, quality: 0.8 });
    return small.size < file.size ? new File([small], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : file;
  } catch {
    return file;
  }
}

/** Two equal buttons: take the photo of the bill now, or pick one that is there. */
export function PhotoButtons({ busy, onFiles }: { busy?: boolean; onFiles: (files: File[]) => void }) {
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const [opening, setOpening] = useState(false);
  const take = async (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])];
    input.value = "";
    if (!files.length) return;
    setOpening(true);
    try {
      onFiles(await Promise.all(files.map(ready)));
    } finally {
      setOpening(false);
    }
  };
  const wait = busy || opening;
  return (
    <div className="grid grid-cols-2 gap-2">
      <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" aria-label="Take a photo of the bill" onChange={(e) => void take(e.target)} />
      <input ref={gallery} type="file" multiple accept="image/*,application/pdf" className="hidden" aria-label="Upload the bill" onChange={(e) => void take(e.target)} />
      <Button type="button" variant="outline" className="h-11" disabled={wait} onClick={() => camera.current?.click()}>
        {wait ? <Loader2 className="animate-spin" aria-hidden /> : <Camera className="text-primary" aria-hidden />} Take Photo
      </Button>
      <Button type="button" variant="outline" className="h-11" disabled={wait} onClick={() => gallery.current?.click()}>
        <ImageUp className="text-primary" aria-hidden /> Upload
      </Button>
    </div>
  );
}
