import { BranchTag } from "@/components/orders/BranchTag";
import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { ClientName } from "@/components/common/ClientName";
import { useAuth } from "@/lib/auth-store";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Panel } from "./parts";

/** The registers' colours: bright orange, light orange and blue, for the owner. */
export const BLUE = "#1d6ff2";
export const ORANGE = "#ff7a00";
const LIGHT_BLUE = "#9cc3ff";
const LIGHT_ORANGE = "#ffc98a";
/** Light to strong, for amounts that get worse as they get older. */
export const AGES = ["#ffe0bd", LIGHT_ORANGE, "#ffab4d", "#ff8f1f", "#f26a00"];

const whole = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
/** Rupees without paise, for a table. The Excel file and the opened row have the exact figure. */
export const rs = (n: number) => whole.format(n).replace("-", "−");
export const num = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
export const day = (d: string | null | undefined) =>
  d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—";
export const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;

/** An amount in a table; nothing is written small and grey, so the real figures stand out. */
export function Rs({ v, strong, tone }: { v: number; strong?: boolean; tone?: "good" | "bad" }) {
  if (!v) return <span className="text-muted-foreground">₹0</span>;
  return (
    <span
      title={inr(v)}
      className={cn("whitespace-nowrap tabular-nums", strong && "font-bold", tone === "good" && "text-[#1557c4] dark:text-[#7db1ff]", tone === "bad" && "text-[#c24e00] dark:text-[#ffa04d]")}
    >
      {rs(v)}
    </span>
  );
}
/** The second line of a cell. */
export const Sub = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cn("mt-0.5 text-[13px] font-normal text-muted-foreground", className)}>{children}</div>;

/** The order as the person reading opens it: a CSM's own page, the Accountant's billing page, or the admin's. */
const ORDER_PAGE: Record<string, string> = { CSM: "/employee/orders/$id", ACCOUNTS: "/accountant/billing/$id" };

export function OrderNo({ id, no, sub, of }: { id: number; no: string; sub?: ReactNode; of?: object }) {
  const { user } = useAuth();
  return (
    <>
      <Link to={(ORDER_PAGE[user?.role ?? ""] ?? "/admin/orders/$id") as "/admin/orders/$id"} params={{ id: String(id) }} className="whitespace-nowrap font-bold text-[#1557c4] underline-offset-4 hover:underline dark:text-[#7db1ff]">
        {no}
      </Link>
      <BranchTag of={of} />
      {sub && <Sub>{sub}</Sub>}
    </>
  );
}
export function Who({ client, csm }: { client: string; csm: string }) {
  return (
    <>
      <ClientName name={client} className="font-semibold" />
      <Sub>{csm}</Sub>
    </>
  );
}

const TAGS = {
  blue: "bg-[#1d6ff2]/15 text-[#1557c4] dark:text-[#9cc3ff]",
  orange: "bg-[#ff7a00]/15 text-[#a84300] dark:text-[#ffb870]",
  strong: "bg-[#ff7a00]/35 text-[#7a3000] dark:text-[#ffd0a0]",
  green: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
  grey: "bg-muted text-muted-foreground",
};
export type Tone = keyof typeof TAGS;
export const Tag = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <span className={cn("inline-block rounded-md px-2 py-0.5 text-[13px] font-semibold", TAGS[tone])}>{children}</span>
);
/** Free work is named in the row; ordinary billed work needs no label. */
export const Cases = ({ cases }: { cases: string[] }) => {
  const shown = cases.filter((c) => c !== "Normal");
  return shown.length ? <Sub className="font-medium text-[#a84300] dark:text-[#ffb870]">{shown.join(", ")}</Sub> : null;
};

// ---------------------------------------------------------------------------------------

/** The one figure a report is about, with the others beside it. */
export function Hero({ label, value, note, tone = "blue", children }: { label: string; value: string; note?: ReactNode; tone?: "blue" | "orange"; children?: ReactNode }) {
  const orange = tone === "orange";
  return (
    <section className={cn("grid gap-4 rounded-2xl border p-4 sm:p-5 lg:grid-cols-[minmax(15rem,1fr)_2fr] lg:items-center", orange ? "border-[#ff7a00]/40 bg-[#ff7a00]/10" : "border-[#1d6ff2]/40 bg-[#1d6ff2]/10")}>
      <div className="min-w-0">
        <p className="text-sm font-semibold">{label}</p>
        <p className={cn("mt-1 text-3xl font-bold tabular-nums tracking-tight sm:text-4xl", orange ? "text-[#c24e00] dark:text-[#ffa04d]" : "text-[#1557c4] dark:text-[#7db1ff]")}>{value}</p>
        {note && <p className="mt-1 text-sm text-muted-foreground">{note}</p>}
      </div>
      {children}
    </section>
  );
}
export function Figures({ items }: { items: { label: string; value: string; note?: string; onClick?: () => void; on?: boolean }[] }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
      {items.map((f) => {
        const body = (
          <>
            <span className="block text-[13px] text-muted-foreground">{f.label}</span>
            <span className="mt-0.5 block text-lg font-bold tabular-nums">{f.value}</span>
            {f.note && <span className="block text-[13px] text-muted-foreground">{f.note}</span>}
          </>
        );
        const box = "rounded-xl border bg-card p-3 text-left";
        return f.onClick ? (
          <button key={f.label} type="button" aria-pressed={!!f.on} onClick={f.onClick} className={cn(box, "transition-colors hover:border-[#1d6ff2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", f.on && "border-[#1d6ff2] ring-2 ring-[#1d6ff2]/40")}>
            {body}
          </button>
        ) : (
          <div key={f.label} className={box}>
            {body}
          </div>
        );
      })}
    </div>
  );
}

/** The steps an order goes through, in order. Clicking one keeps only its orders in the table. */
export function Pipeline({ steps, value, onPick }: { steps: { name: string; big: string; small: string; share: number }[]; value: string | null; onPick: (name: string | null) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:flex" role="group" aria-label="Stages">
      {steps.map((s, i) => {
        const on = value === s.name;
        const last = i === steps.length - 1;
        return (
          <button
            key={s.name}
            type="button"
            aria-pressed={on}
            onClick={() => onPick(on ? null : s.name)}
            className={cn(
              "relative min-w-0 flex-1 rounded-xl border p-3 text-left transition-colors hover:border-[#1d6ff2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              on ? "border-[#1d6ff2] bg-[#1d6ff2]/15" : "bg-card",
            )}
          >
            <span className="block text-[13px] font-medium leading-tight">{s.name}</span>
            <span className="mt-1 block text-2xl font-bold tabular-nums">{s.big}</span>
            <span className="block truncate text-[13px] tabular-nums text-muted-foreground">{s.small}</span>
            <span className="mt-2 block h-2 overflow-hidden rounded-full bg-muted">
              <span className="block h-full rounded-full" style={{ width: `${Math.max(s.share > 0 ? 4 : 0, s.share * 100)}%`, background: last ? BLUE : ORANGE }} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** One bar split into its parts, each named with its figure below. */
export function SplitBar({ parts, value, onPick, stacked }: { stacked?: boolean; parts: { name: string; amount: number; text: string; color: string }[]; value?: string | null; onPick?: (name: string | null) => void }) {
  const sum = parts.reduce((n, p) => n + p.amount, 0);
  return (
    <div>
      <div className="flex h-9 gap-0.5 overflow-hidden rounded-lg bg-muted" aria-hidden>
        {parts.map((p) => p.amount > 0 && <span key={p.name} title={`${p.name}: ${p.text}`} style={{ width: `${(p.amount / sum) * 100}%`, background: p.color }} />)}
      </div>
      <ul className={cn("mt-3 grid gap-x-4 gap-y-1", !stacked && "sm:grid-cols-2")}>
        {parts.map((p) => {
          const body = (
            <>
              <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: p.color }} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              <span className="font-semibold tabular-nums">{p.text}</span>
            </>
          );
          return (
            <li key={p.name}>
              {onPick ? (
                <button
                  type="button"
                  aria-pressed={value === p.name}
                  onClick={() => onPick(value === p.name ? null : p.name)}
                  className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", value === p.name && "bg-[#1d6ff2]/15")}
                >
                  {body}
                </button>
              ) : (
                <div className="flex items-center gap-2 px-2 py-1.5 text-sm">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
export const PARTS = [BLUE, ORANGE, LIGHT_BLUE, LIGHT_ORANGE, "#5b93f5", "#c24e00"];

/** Columns that grow taller and stronger: money by how old it is. */
export function AgeLadder({ steps, value, onPick }: { steps: { name: string; label: string; amount: number; count: string }[]; value: string | null; onPick: (name: string | null) => void }) {
  const max = Math.max(...steps.map((s) => s.amount), 1);
  return (
    <div className="flex items-end gap-2" role="group" aria-label="By age">
      {steps.map((s, i) => (
        <button
          key={s.name}
          type="button"
          aria-pressed={value === s.name}
          onClick={() => onPick(value === s.name ? null : s.name)}
          className={cn("min-w-0 flex-1 rounded-lg p-1.5 text-center hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", value === s.name && "bg-[#1d6ff2]/15")}
        >
          <span className="block text-sm font-bold tabular-nums">{rs(s.amount)}</span>
          <span className="mt-1 flex h-32 items-end">
            <span className="block w-full rounded-t-md" style={{ height: `${Math.max(3, (s.amount / max) * 100)}%`, background: AGES[Math.min(AGES.length - 1, Math.round((i / Math.max(1, steps.length - 1)) * (AGES.length - 1)))] }} />
          </span>
          <span className="mt-1.5 block text-[13px] font-semibold">{s.label}</span>
          <span className="block text-[13px] text-muted-foreground">{s.count}</span>
        </button>
      ))}
    </div>
  );
}

/** What the dashboard above narrowed the table to, with a way back. */
export function Picked({ value, onClear }: { value: string | null; onClear: () => void }) {
  if (!value) return null;
  return (
    <button type="button" onClick={onClear} className="inline-flex items-center gap-1.5 rounded-full bg-[#ff7a00]/20 px-3 py-1 text-sm font-semibold hover:bg-[#ff7a00]/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      Only: {value} <X className="h-3.5 w-3.5" aria-hidden />
      <span className="sr-only">Show all again</span>
    </button>
  );
}
export const TablePanel = ({ title, description, picked, onClear, actions, children }: { title: string; description?: string; picked?: string | null; onClear?: () => void; actions?: ReactNode; children: ReactNode }) => (
  <Panel title={title} description={description} actions={<>{actions}{onClear && <Picked value={picked ?? null} onClear={onClear} />}</>} className="[&_h3]:text-base">
    {children}
  </Panel>
);
