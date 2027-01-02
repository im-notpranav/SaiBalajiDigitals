import { NameText } from "@/components/common/NameText";
import { useState } from "react";
import { format } from "date-fns";
import { Pencil, Trash2 } from "lucide-react";
import { ClientName, useShortClient } from "@/components/common/ClientName";
import { NoMatch, TableSearch, useTableTools } from "@/components/common/TableTools";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { RateCard, RateCardClient } from "@/api/rateCards";
import { rowOpen } from "@/hooks/useRowLink";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * The parts of the rate card page that browse live cards (2026-12-27): the clients down the left
 * with how many rates each has, the heading of the card picked, and its rates beside the
 * standard ones.
 */

export const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const day = (iso: string) => format(new Date(iso), "dd MMM yyyy");
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const STATUS_STYLE: Record<string, string> = {
  PENDING: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  ACTIVE: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  REJECTED: "bg-destructive/10 text-destructive",
  REPLACED: "bg-muted text-muted-foreground",
};

const statusOf = (r: RateCard) =>
  r.status === "ACTIVE"
    ? r.in_force
      ? "in force"
      : r.effective_from > istToday()
        ? "upcoming"
        : "older"
    : r.status === "PENDING"
      ? "waiting"
      : r.status.toLowerCase();

/** Who answered a rate card, beside who made it (owner, 2027-01-02). Nothing while it waits, or when it was live as made. */
const decidedBy = (r: RateCard) => (r.decider && r.status !== "PENDING" ? `${r.status === "REJECTED" ? "Rejected" : "Approved"} by ${r.decider.name}` : null);
const belowBy = (r: RateCard, standard: number) =>
  `${inr(Number((standard - r.rate).toFixed(2)))} below`;

/** The clients on a wide screen; narrower ones use the picker above the table. */
export function ClientRail({
  clients,
  loading,
  value,
  onPick,
  showCsm,
}: {
  clients: RateCardClient[];
  loading: boolean;
  value: string;
  onPick: (name: string) => void;
  /** The admin sees whose client each one is. */
  showCsm: boolean;
}) {
  const short = useShortClient();
  const [query, setQuery] = useState("");
  const [onlyEmpty, setOnlyEmpty] = useState(false);
  const empty = clients.filter((c) => !c.rates).length;
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = clients.filter((c) => {
    // With none left the button is gone, so its filter must not stay on.
    if (onlyEmpty && empty > 0 && c.rates) return false;
    const csm = showCsm ? (c.csm?.name ?? "") : "";
    const text = `${c.name} ${short(c.name)} ${c.code ?? ""} ${csm}`.toLowerCase();
    return terms.every((t) => text.includes(t));
  });
  const picked = value.trim().toLowerCase();
  const row = (on: boolean) =>
    cn(
      "flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      on ? "bg-primary/10 text-primary" : "hover:bg-muted/70",
    );

  return (
    <aside
      className="surface-panel sticky top-[calc(5rem+env(safe-area-inset-top))] hidden max-h-[calc(100dvh-6.5rem)] flex-col overflow-hidden xl:flex"
      aria-label="Clients"
    >
      <div className="space-y-2 border-b p-2">
        <TableSearch value={query} onChange={setQuery} placeholder="Search client" />
        {empty > 0 && (
          <button
            type="button"
            aria-pressed={onlyEmpty}
            onClick={() => setOnlyEmpty((v) => !v)}
            className={cn(
              "flex h-9 w-full items-center justify-between rounded-md border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              onlyEmpty
                ? "border-orange-500/50 bg-orange-500/10 text-orange-700 dark:text-orange-300"
                : "text-muted-foreground hover:bg-muted/70",
            )}
          >
            No rates yet
            <span className="tabular-nums">{empty}</span>
          </button>
        )}
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto p-1">
        <li>
          <button
            type="button"
            className={row(!picked)}
            aria-current={!picked}
            onClick={() => onPick("")}
          >
            <span className="flex-1 font-medium">{showCsm ? "All clients" : "All my clients"}</span>
            <span className="text-xs tabular-nums text-muted-foreground">{clients.length}</span>
          </button>
        </li>
        {loading &&
          Array.from({ length: 6 }, (_, i) => (
            <li key={i} className="px-3 py-2">
              <Skeleton className="h-6 w-full" />
            </li>
          ))}
        {shown.map((c) => {
          const on = c.name.toLowerCase() === picked;
          const sub = [c.code, showCsm && (c.csm?.name ?? "No CSM")].filter(Boolean).join(" · ");
          return (
            <li key={c.id}>
              <button
                type="button"
                className={row(on)}
                aria-current={on}
                onClick={() => onPick(c.name)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium"><NameText>{short(c.name)}</NameText></span>
                  {sub && (
                    <span className="block truncate text-xs text-muted-foreground">{sub}</span>
                  )}
                </span>
                <span className="shrink-0 text-right text-xs tabular-nums">
                  <span
                    className={cn(
                      "block",
                      c.rates ? "text-muted-foreground" : "text-orange-600 dark:text-orange-400",
                    )}
                  >
                    {c.rates ? plural(c.rates, "rate") : "No rates"}
                  </span>
                  {c.waiting > 0 && (
                    <span className="block font-medium text-amber-700 dark:text-amber-300">
                      {c.waiting} waiting
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
        {!loading && shown.length === 0 && (
          <li className="px-3 py-6 text-center text-xs text-muted-foreground">
            No client matches.
          </li>
        )}
      </ul>
    </aside>
  );
}

/** Whose card this is, and what stands out on it. */
export function CardHeading({
  picked,
  clients,
  rows,
  belowStandard,
  showCsm,
  onWaiting,
}: {
  /** Undefined for every client at once. */
  picked: RateCardClient | undefined;
  clients: RateCardClient[];
  /** The rates in force on this card (or on all of them). */
  rows: RateCard[];
  belowStandard: number;
  showCsm: boolean;
  onWaiting: () => void;
}) {
  const waiting = picked ? picked.waiting : clients.reduce((n, c) => n + c.waiting, 0);
  const latest = rows.reduce((d, r) => (r.effective_from > d ? r.effective_from : d), "");
  const facts = picked
    ? [
        picked.code,
        showCsm && `CSM ${picked.csm?.name ?? "not set"}`,
        `${plural(rows.length, "rate")} in force`,
        latest && `newest from ${day(latest)}`,
      ]
    : [
        `${clients.filter((c) => c.rates).length} of ${plural(clients.length, "client")} with rates`,
        `${plural(rows.length, "rate")} in force`,
      ];
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pb-1 pt-4">
      <div className="min-w-0">
        <h2 className="truncate text-lg font-semibold tracking-tight">
          {picked ? <ClientName name={picked.name} /> : showCsm ? "All clients" : "All my clients"}
        </h2>
        <p className="text-pretty text-sm tabular-nums text-muted-foreground">
          {facts.filter(Boolean).join(" · ")}
          {belowStandard > 0 && (
            <span className="text-orange-600 dark:text-orange-400">
              {" "}
              · {belowStandard} below minimum
            </span>
          )}
        </p>
      </div>
      {waiting > 0 && (
        <Button
          variant="outline"
          className="border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 hover:text-amber-700 dark:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/20"
          onClick={onWaiting}
        >
          {plural(waiting, "rate")} waiting
        </Button>
      )}
    </div>
  );
}

export function RateTableSkeleton() {
  return (
    <div className="space-y-3 p-4" role="status" aria-label="Loading rates">
      <Skeleton className="h-9 w-full max-w-sm" />
      {Array.from({ length: 7 }, (_, i) => (
        <div key={i} className="flex gap-4">
          <Skeleton className="h-7 flex-1" />
          <Skeleton className="h-7 w-20" />
          <Skeleton className="h-7 w-28" />
        </div>
      ))}
    </div>
  );
}

/**
 * The rates of one client, or of all of them. The Client column shows only for all, and Status
 * only in the history. Mount it with a key per view, so a filter never hides rows of the next.
 */
export function RateTable({
  rows,
  standards,
  history,
  oneClient,
  isAdmin,
  onPickClient,
  onOpenWaiting,
  onEdit,
  onRemove,
}: {
  rows: RateCard[];
  /** The minimum rate by line item, in lower case. Empty for everyone but the Super Admin. */
  standards: Map<string, number>;
  history: boolean;
  oneClient: boolean;
  isAdmin: boolean;
  onPickClient: (name: string) => void;
  onOpenWaiting: (r: RateCard) => void;
  onEdit: (r: RateCard) => void;
  onRemove: (r: RateCard) => void;
}) {
  const standardOf = (r: RateCard) => standards.get(r.media.name.toLowerCase()) ?? null;
  const t = useTableTools(
    rows,
    {
      Client: (r) => r.client.name,
      "Line item": (r) => r.media.name,
      Rate: { number: (r) => r.rate, unit: "₹" },
      Minimum: { number: standardOf, unit: "₹" },
      From: { date: (r) => r.effective_from },
      Status: statusOf,
      By: (r) => r.creator?.name ?? "",
    },
    {
      more: (r) => `${r.client.code ?? ""} ${r.rate} ${r.note ?? ""}`,
      placeholder: oneClient ? "Search line item or rate" : "Search client, line item or rate",
    },
  );
  const actions = isAdmin || (history && rows.some((r) => r.status === "PENDING"));
  const seesMinimum = standards.size > 0;
  const cols = (seesMinimum ? 5 : 4) + (oneClient ? 0 : 1) + (history ? 1 : 0) + (actions ? 1 : 0);
  const today = istToday();
  // The widest table, the admin's with every client, drops who added the rate until there is room.
  const byColumn = cn(
    "hidden whitespace-nowrap",
    isAdmin && !oneClient ? "2xl:table-cell" : "md:table-cell",
  );
  const open = (r: RateCard) =>
    r.status === "PENDING"
      ? () => onOpenWaiting(r)
      : isAdmin && r.status === "ACTIVE"
        ? () => onEdit(r)
        : null;

  return (
    <>
      <div className="px-4 py-3">{t.bar}</div>
      <Table className="border-t">
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            {!oneClient && (
              <TableHead className="hidden pl-4 sm:table-cell">
                Client{t.filter("Client")}
              </TableHead>
            )}
            <TableHead className={cn("pl-4", !oneClient && "sm:pl-2")}>
              Line item{t.filter("Line item")}
            </TableHead>
            <TableHead className="whitespace-nowrap text-right">
              Rate (₹/sft){t.filter("Rate")}
            </TableHead>
            {seesMinimum && (
              <TableHead className="hidden whitespace-nowrap text-right sm:table-cell">
                Minimum{t.filter("Minimum")}
              </TableHead>
            )}
            <TableHead className="hidden whitespace-nowrap pl-4 sm:table-cell">
              From{t.filter("From")}
            </TableHead>
            {history && (
              <TableHead className="hidden whitespace-nowrap sm:table-cell">
                Status{t.filter("Status")}
              </TableHead>
            )}
            <TableHead className={byColumn}>By{t.filter("By")}</TableHead>
            {actions && (
              <TableHead className={cn("pr-4 text-right", !isAdmin && "hidden sm:table-cell")}>
                <span className="sr-only">Actions</span>
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {t.rows.length === 0 && <NoMatch cols={cols} />}
          {t.rows.map((r, i) => {
            const standard = standardOf(r);
            const status = statusOf(r);
            const old = r.status === "REJECTED" || r.status === "REPLACED" || status === "older";
            const below = !old && standard != null && r.rate < standard;
            const sameClient = t.rows[i - 1]?.client.id === r.client.id;
            const chip = (
              <span
                className={cn(
                  "inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium first-letter:uppercase",
                  STATUS_STYLE[status === "older" ? "REPLACED" : r.status],
                )}
              >
                {status}
              </span>
            );
            return (
              <TableRow key={r.id} {...rowOpen(open(r))}>
                {!oneClient && (
                  <TableCell className="hidden pl-4 sm:table-cell">
                    {/* A client's name stands out on its first row only. */}
                    <button
                      type="button"
                      onClick={() => onPickClient(r.client.name)}
                      className={cn(
                        "rounded text-left hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        sameClient ? "text-muted-foreground" : "font-medium",
                      )}
                    >
                      <ClientName name={r.client.name} />
                    </button>
                  </TableCell>
                )}
                <TableCell className={cn("pl-4", oneClient ? "font-medium" : "sm:pl-2")}>
                  <NameText>{r.media.name}</NameText>
                  {/* A phone has room for two columns: the client and the date go under the name. */}
                  <div className="text-xs font-normal tabular-nums text-muted-foreground sm:hidden">
                    {!oneClient && (
                      <>
                        <ClientName name={r.client.name} /> ·{" "}
                      </>
                    )}
                    {!history && r.effective_from > today ? "starts" : "from"}{" "}
                    {day(r.effective_from)}
                    {history && <div className="mt-1">{chip}</div>}
                  </div>
                  {r.note && (
                    <div
                      className="max-w-[180px] truncate text-xs font-normal text-muted-foreground"
                      title={r.note}
                    >
                      {r.note}
                    </div>
                  )}
                </TableCell>
                <TableCell
                  className={cn(
                    "text-right text-[15px] font-semibold tabular-nums",
                    old && "font-normal text-muted-foreground",
                  )}
                >
                  {inr(r.rate)}
                  {below && (
                    <div className="whitespace-nowrap text-xs font-normal text-orange-600 sm:hidden dark:text-orange-400">
                      {belowBy(r, standard)}
                    </div>
                  )}
                </TableCell>
                {seesMinimum && (
                  <TableCell className="hidden text-right tabular-nums text-muted-foreground sm:table-cell">
                    {standard != null ? inr(standard) : "—"}
                    {below && (
                      <div className="text-xs text-orange-600 dark:text-orange-400">
                        {belowBy(r, standard)}
                      </div>
                    )}
                  </TableCell>
                )}
                <TableCell className="hidden whitespace-nowrap pl-4 tabular-nums sm:table-cell">
                  {day(r.effective_from)}
                  {!history && r.effective_from > today && (
                    <div className="text-xs font-medium text-primary">Not started</div>
                  )}
                </TableCell>
                {history && (
                  <TableCell className="hidden sm:table-cell">
                    {chip}
                    {r.decision_note && (
                      <div
                        className="mt-0.5 max-w-[220px] truncate text-xs text-muted-foreground"
                        title={r.decision_note}
                      >
                        {r.decision_note}
                      </div>
                    )}
                  </TableCell>
                )}
                <TableCell className={cn("text-muted-foreground", byColumn)}>
                  {r.creator?.name ?? "—"}
                  {decidedBy(r) && <div className="whitespace-nowrap text-xs">{decidedBy(r)}</div>}
                </TableCell>
                {actions && (
                  <TableCell
                    className={cn("py-1 pr-3 text-right", !isAdmin && "hidden sm:table-cell")}
                  >
                    {r.status === "PENDING" ? (
                      <Button size="sm" variant="ghost" onClick={() => onOpenWaiting(r)}>
                        {isAdmin ? "Review card" : "See card"}
                      </Button>
                    ) : isAdmin && r.status === "ACTIVE" ? (
                      <div className="flex justify-end">
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() => onEdit(r)}
                          aria-label={`Edit ${r.media.name} rate`}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => onRemove(r)}
                          aria-label={`Remove ${r.media.name} rate`}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    ) : null}
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
}
