import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CheckCircle2, Inbox } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, LoadingState } from "@/components/layout/PageStates";
import { ClientName } from "@/components/common/ClientName";
import { ChangeQueue } from "@/components/change-requests/ChangeQueue";
import { BlockExceptions } from "@/components/order-blocks/BlockExceptions";
import { RequestsTab } from "@/components/master-library/RequestsTab";
import { LocationReview } from "@/components/approvals/LocationReview";
import { WaitingCards } from "@/components/rates/WaitingCards";
import { AdminClientAccess } from "@/components/client-access/ClientAccess";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/api/client";
import { listCloseRequests } from "@/api/billing";
import { useAuth } from "@/lib/auth-store";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

const KEYS = [
  "change_requests",
  "order_blocks",
  "client_access",
  "rate_cards",
  "names",
  "locations",
  "close_short",
  "lump_sums",
  "payments",
] as const;
type Key = (typeof KEYS)[number];

/** The kinds of approval, grouped as the admin thinks of them (change list 2026-12-20 E). */
const GROUPS: { title: string; keys: Key[] }[] = [
  { title: "Orders", keys: ["change_requests", "order_blocks", "client_access"] },
  { title: "Rates and names", keys: ["rate_cards", "names", "locations"] },
  { title: "Money", keys: ["close_short", "lump_sums", "payments"] },
];

const HELP: Record<Key, string> = {
  change_requests:
    "Edits, extra or less amounts and line remarks CSMs asked for. Click one to compare it with the order.",
  order_blocks: "CSMs asking to open one order for a client on hold.",
  client_access:
    "A CSM asking for one order on another CSM's client. That CSM answers; you step in when they are away or have not answered in a day.",
  rate_cards: "A client's first rate card, or a whole new uploaded card. One item per client.",
  names: "New client, line item or location names asked for from order forms.",
  locations: "Locations not yet marked BC or OBC. Confirm many at once.",
  close_short: "Accounts asking to close an order below its value. Open the order to decide.",
  lump_sums: "Lump-sum orders CSMs asked for.",
  payments: "Payment requests waiting for your review.",
};

interface Waiting {
  waiting: { key: string; label: string; count: number; to: string }[];
}

export const Route = createFileRoute("/_portal/admin/approvals")({
  head: () => ({ meta: [{ title: "Approvals — SBD CRM" }] }),
  validateSearch: (s: Record<string, unknown>): { tab?: Key; client?: string } => ({
    tab: KEYS.includes(s.tab as Key) ? (s.tab as Key) : undefined,
    client: typeof s.client === "string" ? s.client : undefined,
  }),
  component: ApprovalsPage,
});

/**
 * Everything waiting on the admin in one place (change list 2026-12-20 E): the kinds with their
 * counts on the left, the chosen kind's own screen on the right.
 */
function ApprovalsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const navigate = Route.useNavigate();
  const search = Route.useSearch();
  const isAdmin = user?.role === "ADMIN";
  const { data, isLoading } = useQuery({
    queryKey: ["admin-waiting"],
    queryFn: () => apiFetch<Waiting>("/dashboard/admin-waiting"),
    refetchInterval: 60_000,
    enabled: isAdmin,
  });
  if (!isAdmin)
    return (
      <PageHeader
        title="Approvals"
        description="Decided by the Admin."
        crumbs={[{ label: "Approvals" }]}
      />
    );

  const by = new Map((data?.waiting ?? []).map((w) => [w.key, w]));
  const count = (k: Key) => by.get(k)?.count ?? 0;
  const total = KEYS.reduce((s, k) => s + count(k), 0);
  const tab: Key = search.tab ?? KEYS.find((k) => count(k) > 0) ?? "change_requests";
  const pick = (k: Key) => navigate({ search: { tab: k }, replace: true });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin-waiting"] });

  return (
    <>
      <PageHeader
        title="Approvals"
        description={
          total
            ? `${total} ${total === 1 ? "decision waits" : "decisions wait"} for you, sorted by kind.`
            : "Nothing waits for your decision."
        }
        crumbs={[{ label: "Approvals" }]}
      />
      {isLoading ? (
        <LoadingState />
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
          <nav
            aria-label="Kinds of approval"
            className="flex gap-2 overflow-x-auto pb-1 lg:surface-panel lg:block lg:space-y-3 lg:p-3"
          >
            {GROUPS.map((g) => (
              <div key={g.title} className="flex shrink-0 gap-2 lg:block lg:space-y-0.5">
                <p className="hidden px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground lg:block">
                  {g.title}
                </p>
                {g.keys.map((k) => {
                  const n = count(k);
                  const on = tab === k;
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => pick(k)}
                      aria-current={on}
                      className={cn(
                        "flex w-max items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm lg:w-full lg:border-0",
                        on
                          ? "border-primary bg-primary/10 font-semibold text-primary"
                          : "bg-card hover:bg-muted/60 lg:bg-transparent",
                      )}
                    >
                      <span>{by.get(k)?.label ?? k}</span>
                      <span
                        className={cn(
                          "min-w-6 rounded-full px-1.5 text-center text-[11px] font-semibold tabular-nums",
                          n > 0
                            ? "bg-orange-500/15 text-orange-700 dark:text-orange-300"
                            : "text-muted-foreground",
                        )}
                      >
                        {n}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          <div className="min-w-0 space-y-3">
            <p className="text-sm text-muted-foreground">{HELP[tab]}</p>
            {tab === "change_requests" && <ChangeQueue />}
            {tab === "order_blocks" && <BlockExceptions decided={false} />}
            {tab === "client_access" && <AdminClientAccess />}
            {tab === "rate_cards" && (
              <WaitingCards
                isAdmin
                client={search.client ?? ""}
                onPick={(c) => navigate({ search: { tab, client: c }, replace: true })}
                onDone={refresh}
              />
            )}
            {tab === "names" && <RequestsTab />}
            {tab === "locations" && <LocationReview onDone={refresh} />}
            {tab === "close_short" && <CloseShortList />}
            {tab === "lump_sums" && (
              <OpenPage n={count("lump_sums")} to="/admin/lump-sum" label="Open Lump-Sum Orders" />
            )}
            {tab === "payments" && (
              <OpenPage n={count("payments")} to="/admin/payments" label="Open Payment Requests" />
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** Kinds decided on their own page, which holds their full flow (payment chain, order making). */
function OpenPage({ n, to, label }: { n: number; to: string; label: string }) {
  return (
    <div className="surface-panel flex flex-wrap items-center justify-between gap-3 p-4">
      <p className="text-sm">
        {n ? (
          <>
            <span className="font-semibold tabular-nums">{n}</span> waiting.
          </>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-success" aria-hidden /> Nothing waiting.
          </span>
        )}
      </p>
      <Button asChild variant={n ? "default" : "outline"}>
        <Link to={to}>
          {label} <ArrowRight className="ml-1 h-4 w-4" />
        </Link>
      </Button>
    </div>
  );
}

function CloseShortList() {
  const { data = [], isLoading } = useQuery({
    queryKey: ["close-requests", "Requested"],
    queryFn: () => listCloseRequests("Requested"),
  });
  if (isLoading) return <LoadingState />;
  if (!data.length) {
    return (
      <EmptyState
        icon={Inbox}
        title="No close-short request"
        description="Accounts' requests to close an order below its value show here."
      />
    );
  }
  return (
    <ul className="grid gap-2">
      {data.map((r) => (
        <li key={r.id}>
          <Link
            to="/admin/orders/$id"
            params={{ id: String(r.order_id) }}
            className="surface-panel flex flex-wrap items-center justify-between gap-2 p-3 text-sm hover:border-primary/40"
          >
            <span className="min-w-0">
              <span className="font-mono font-semibold">
                {r.order?.order_no ?? `Order ${r.order_id}`}
              </span>
              <span className="ml-2 text-muted-foreground">
                <ClientName name={r.order?.client_name} />
              </span>
              <span className="block text-xs text-muted-foreground">
                {r.requester?.name ?? "Accounts"}: {r.reason}
              </span>
            </span>
            <span className="whitespace-nowrap font-semibold text-destructive">
              {inr(r.short_amount)} short
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
