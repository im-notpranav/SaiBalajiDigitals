import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, ChevronDown } from "lucide-react";
import { ClientName } from "@/components/common/ClientName";
import type { CsmStageOrder } from "@/api/dashboard";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { STAGE_AGING, formatCurrency } from "./DashboardBits";

/**
 * Clients whose payment is late, one card each, the oldest first (owner, 2027-01-01). A card opens
 * to its orders. "Late" is as it always was here: billed more than seven working days ago.
 */

interface LateClient {
  key: string;
  name: string;
  /** Who a cash order is for: each cash customer is a client of their own here. */
  person?: string;
  csms: string[];
  orders: CsmStageOrder[];
  due: number;
  oldest: number;
}

const dueOf = (o: CsmStageOrder) => o.due ?? o.total_amount;
const FIRST = 10;

function byClient(orders: CsmStageOrder[]): LateClient[] {
  const clients = new Map<string, LateClient>();
  for (const o of orders) {
    const key = `${o.client_name.trim().toLowerCase()} ${o.person?.phone ?? ""}`;
    const c = clients.get(key) ?? { key, name: o.client_name, person: o.person?.name, csms: [], orders: [], due: 0, oldest: 0 };
    c.orders.push(o);
    c.due += dueOf(o);
    c.oldest = Math.max(c.oldest, o.days_in_stage);
    if (o.csm_name && !c.csms.includes(o.csm_name)) c.csms.push(o.csm_name);
    clients.set(key, c);
  }
  for (const c of clients.values()) c.orders.sort((a, b) => b.days_in_stage - a.days_in_stage || dueOf(b) - dueOf(a));
  return [...clients.values()].sort((a, b) => b.oldest - a.oldest || b.due - a.due);
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const late = (days: number) => `${plural(days, "day")} late`;

export function LatePayments({ id, orders }: { id: string; orders: CsmStageOrder[] }) {
  const clients = useMemo(() => byClient(orders), [orders]);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const shown = all ? clients : clients.slice(0, FIRST);

  if (!clients.length) {
    return (
      <p id={id} className="flex scroll-mt-20 items-center gap-2 rounded-xl border bg-card px-3.5 py-3 text-sm text-muted-foreground">
        <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden /> No client payment on these orders is late.
      </p>
    );
  }
  return (
    <section id={id} className="scroll-mt-20 overflow-hidden rounded-xl border border-brand-orange/40 bg-card" aria-labelledby={`${id}-heading`}>
      <div className="bg-brand-orange/10 px-4 py-3">
        <h3 id={`${id}-heading`} className="flex items-center gap-2 text-base font-semibold">
          <AlertTriangle className="h-4 w-4 shrink-0 text-orange-600 dark:text-brand-orange" aria-hidden /> Late client payments, the oldest first
        </h3>
        <p className="mt-1 text-lg font-bold tabular-nums">
          {formatCurrency(clients.reduce((n, c) => n + c.due, 0))} due from {plural(clients.length, "client")}
        </p>
        <p className="text-sm text-muted-foreground">
          {plural(orders.length, "order")}, worth {formatCurrency(orders.reduce((n, o) => n + o.total_amount, 0))} without tax. Billed more than {STAGE_AGING.severe} working days ago and not paid
          in full. The amount due is what was billed, with tax, less what was received. Days late are working days since the bill.
        </p>
      </div>
      <ul className="divide-y">
        {shown.map((c, n) => {
          const on = open === c.key;
          const panel = `${id}-${n}`;
          return (
            <li key={c.key}>
              <button
                type="button"
                aria-expanded={on}
                aria-controls={on ? panel : undefined}
                onClick={() => setOpen(on ? null : c.key)}
                className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-6 gap-y-1">
                  <span className="min-w-0">
                    <ClientName name={c.name} person={c.person} className="block break-words text-base font-semibold" />
                    <span className="block text-sm text-muted-foreground">
                      {plural(c.orders.length, "late order")}
                      {c.csms.length > 0 && ` · CSM ${c.csms.join(", ")}`}
                    </span>
                  </span>
                  <span className="sm:text-right">
                    <span className="block whitespace-nowrap text-xl font-bold tabular-nums text-orange-700 dark:text-brand-orange">{formatCurrency(c.due)} due</span>
                    <span className="block text-sm font-medium tabular-nums">Oldest {late(c.oldest)}</span>
                  </span>
                </span>
                <ChevronDown className={cn("h-5 w-5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", on && "rotate-180")} aria-hidden />
              </button>
              {on && (
                <ul id={panel} aria-label="Late orders of this client" className="grid gap-2 border-t bg-muted/30 p-3 sm:px-4">
                  {c.orders.map((o) => (
                    <li key={o.id}>
                      <Link
                        to="/admin/orders/$id"
                        params={{ id: String(o.id) }}
                        className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 rounded-lg border bg-card px-3 py-2.5 text-sm transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="min-w-0">
                          <span className="font-mono font-semibold text-primary">{o.order_no}</span>
                          <span className="block break-words">{o.bills?.length ? `Bill ${o.bills.join(", ")}` : "No bill number"}</span>
                          <span className="block break-words text-muted-foreground">
                            {o.store_name} · {o.total_qty} {o.total_qty === 1 ? "piece" : "pieces"}, worth {inr(o.total_amount)}
                          </span>
                        </span>
                        <span className="sm:text-right">
                          <span className="block whitespace-nowrap text-base font-bold tabular-nums">{inr(dueOf(o))} due</span>
                          <span className="block font-medium tabular-nums">{late(o.days_in_stage)}</span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {clients.length > FIRST && (
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t p-3 text-sm">
          <span className="text-muted-foreground" role="status">
            Showing {shown.length} of {clients.length} clients
          </span>
          <button type="button" onClick={() => setAll(!all)} className="min-h-10 rounded-md px-3 font-semibold text-primary hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {all ? "Show fewer" : "Show all"}
          </button>
        </div>
      )}
    </section>
  );
}
