import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CheckCircle2, ChevronDown, ChevronUp, Inbox } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { LibrarySearch } from "@/components/master-library/LibrarySearch";
import { EmptyState, LoadingState } from "@/components/layout/PageStates";
import { ClientName } from "@/components/common/ClientName";
import { ViewTabs } from "@/components/common/ViewTabs";
import { LeaveBackup } from "@/components/approvals/LeaveBackup";
import { PaymentClaimsTable } from "@/components/billing/PaymentClaims";
import { CreditNotesTable } from "@/components/billing/CreditNotes";
import { OtherApprovals } from "@/components/csm/OtherApprovals";
import { ApprovalHistory, MyRequests } from "@/components/approvals/RequestLog";
import { ChangeQueue } from "@/components/change-requests/ChangeQueue";
import { BlockExceptions } from "@/components/order-blocks/BlockExceptions";
import { RequestsTab } from "@/components/master-library/RequestsTab";
import { LocationReview } from "@/components/approvals/LocationReview";
import { WaitingCards } from "@/components/rates/WaitingCards";
import { LowRates } from "@/components/rates/LowRates";
import { ChatGroupsReview } from "@/components/chat/ChatGroupsReview";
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
  "low_rates",
  "rate_cards",
  "names",
  "locations",
  "close_short",
  "lump_sums",
  "payments",
  "credit_notes",
  "other",
  "chat_groups",
  "client_payments",
  "leave",
] as const;
type Key = (typeof KEYS)[number];

/** The kinds of approval, grouped as the admin thinks of them (change list 2026-12-20 E). */
const GROUPS: { title: string; keys: Key[] }[] = [
  { title: "Orders", keys: ["change_requests", "order_blocks", "client_access"] },
  { title: "Rates and names", keys: ["low_rates", "rate_cards", "names", "locations"] },
  { title: "Money", keys: ["close_short", "lump_sums", "payments", "credit_notes"] },
  { title: "Other Approvals", keys: ["other"] },
  { title: "Chat", keys: ["chat_groups"] },
  { title: "Backup", keys: ["client_payments", "leave"] },
];

/**
 * Somebody else's to decide, with the Admin as backup (owner, 2026-12-29): always in the strip, and
 * never counted as waiting for the Admin.
 */
const BACKUP: Partial<Record<Key, string>> = { client_payments: "Client Payments", leave: "Leave" };

const HELP: Record<Key, string> = {
  change_requests:
    "Edits, extra or less amounts and line remarks CSMs asked for. Click one to compare it with the order.",
  order_blocks: "CSMs asking to open one order for a client on hold.",
  client_access:
    "A CSM asking for one order on another CSM's client. That CSM answers; you step in when they are away or have not answered in a day.",
  low_rates:
    "Orders with a rate below the allowed rate and below the client's own approved rate. The order is made and work goes on; only its bill waits for you.",
  rate_cards: "A client's first rate card, or a whole new uploaded card. One item per client.",
  names: "New client, line item or location names asked for from order forms.",
  locations: "Locations not yet marked Base City or Out of Base City. Confirm many at once.",
  close_short: "Accounts asking to close an order below its value. Open the order to decide.",
  lump_sums: "Lump-sum orders CSMs asked for.",
  payments: "Payment requests waiting for your review.",
  credit_notes: "Credit notes CSMs asked for. After you approve one, Accounts issues it with its number and date.",
  other: "CSM leave with the CSM who covers it, site and client visits, and no-uniform days.",
  chat_groups: "Staff asking for a chat group. You see who is in it, not its messages.",
  client_payments: "Payments CSMs say their clients made. Accounts checks them; you can when they are away. They are not counted as waiting for you.",
  leave: "Field staff leave. The Production Manager decides it; you can when they are away. It is not counted as waiting for you.",
};

/** "To Approve" is the page without a view. */
const VIEWS = [
  { key: "approve", label: "To Approve" },
  { key: "history", label: "History" },
  { key: "requests", label: "My Requests" },
] as const;
type View = (typeof VIEWS)[number]["key"];

interface Waiting {
  waiting: { key: string; label: string; count: number; to: string }[];
}

export const Route = createFileRoute("/_portal/admin/approvals")({
  head: () => ({ meta: [{ title: "Approvals — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): { view?: View; tab?: Key; client?: string } => ({
    view: s.view === "history" || s.view === "requests" ? s.view : undefined,
    tab: KEYS.includes(s.tab as Key) ? (s.tab as Key) : undefined,
    client: typeof s.client === "string" ? s.client : undefined,
  }),
  component: ApprovalsPage,
});

/**
 * Everything waiting on the admin in one place (change list 2026-12-20 E): the kinds with their
 * counts in a strip on top, the chosen kind's own screen below at full width.
 */
function OversightInbox() {
  const navigate = Route.useNavigate();
  const history = Route.useSearch().view === "history";
  const [picked,setPicked]=useState("waiting");
  const section = history ? "history" : picked;
  const [page,setPage]=useState(1);
  type Entry={kind:string;id:number;reference:string;status:string;opened:string|null;decided:string|null;detail:string;actor:string|null};
  const q=useQuery({queryKey:["oversight",section,page],refetchInterval:60000,enabled:!history,
    queryFn:()=>apiFetch<{rows:Entry[];more:boolean}>(`/dashboard/oversight?section=${section}&page=${page}`)});
  return <div className="space-y-4">
    <PageHeader title="Approval Oversight" description="Read-only review of requests and direct decisions." crumbs={[{label:"Approvals"}]} actions={<Button asChild><Link to="/my-approvals">Open Approvals</Link></Button>} />
    <div className="flex flex-wrap gap-2">{["waiting","history","exceptions"].map(k=><Button key={k} variant={section===k?"default":"outline"} onClick={()=>{setPage(1);if(k!=="history")setPicked(k);navigate({search:k==="history"?{view:"history"}:{},replace:true});}} className="capitalize">{k}</Button>)}</div>
    {history ? <ApprovalHistory /> : <>
    {q.isLoading && <LoadingState/>}
    {q.isError && <p role="alert">Unable to open the review. <button onClick={()=>q.refetch()}>Retry</button></p>}
    {!q.data?.rows.length && q.isSuccess && <p>No records in this view.</p>}
    {q.data?.rows.map(r=><article key={r.kind+r.id} className="rounded-xl border bg-card p-4 space-y-1">
      <p className="text-sm text-muted-foreground">{r.kind} #{r.id} · {r.status}</p>
      <h3 className="font-semibold">{r.reference}</h3>
      <p className="text-sm break-words">{r.detail}</p>
      <p className="text-xs text-muted-foreground">{r.actor} {r.decided ? new Date(r.decided).toLocaleString() : r.opened ? new Date(r.opened).toLocaleString() : ""}
        {section==="waiting" && r.opened && " · Waiting "+Math.max(0,Math.floor((Date.now()-Date.parse(r.opened))/3600000))+" h"}</p>
    </article>)}
    <div className="flex items-center gap-3"><Button disabled={page===1} onClick={()=>setPage(page-1)}>Previous</Button>Page {page}<Button disabled={!q.data?.more} onClick={()=>setPage(page+1)}>Next</Button></div>
    </>}
  </div>;
}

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
  // On a phone the strip scrolls sideways: keep the chosen kind in view when it changes.
  const activeChip = useRef<HTMLButtonElement>(null);
  const [showAll, setShowAll] = useState(false);
  const shownTab = search.tab;
  useEffect(() => {
    activeChip.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [shownTab, isLoading]);
  if (user?.role === "OPERATIONS_HEAD") return <OversightInbox />;
  if (!isAdmin)
    return (
      <PageHeader
        title="Approvals"
        description="Decided by the Admin."
        crumbs={[{ label: "Approvals" }]}
      />
    );

  const by = new Map((data?.waiting ?? []).map((w) => [w.key, w]));
  // CSM leave, visits and no-uniform days are counted as one kind (owner, 2026-12-30).
  const entry = (k: Key) => by.get(k === "other" ? "csm_requests" : k);
  const count = (k: Key) => entry(k)?.count ?? 0;
  const total = KEYS.reduce((s, k) => s + count(k), 0);
  const tab: Key = search.tab ?? KEYS.find((k) => count(k) > 0) ?? "change_requests";
  const pick = (k: Key) => navigate({ search: { tab: k }, replace: true });
  // Only the kinds with something waiting (and the one open) show; the rest fold into one chip,
  // so the strip stays one row on a laptop.
  const visible = (k: Key) => showAll || k === tab || k in BACKUP || count(k) > 0;
  const shownGroups = GROUPS.map((g) => ({ ...g, keys: g.keys.filter(visible) })).filter((g) => g.keys.length);
  const hiddenCount = KEYS.filter((k) => !visible(k)).length;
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
        actions={<LibrarySearch />}
      />
      <ViewTabs
        label="Approvals"
        className="mb-4"
        views={[...VIEWS]}
        value={search.view ?? "approve"}
        counts={{ approve: total }}
        onChange={(v) => navigate({ search: v === "approve" ? {} : { view: v }, replace: true })}
      />
      {search.view === "history" ? (
        <ApprovalHistory />
      ) : search.view === "requests" ? (
        <MyRequests />
      ) : isLoading ? (
        <LoadingState />
      ) : (
        <div className="space-y-4">
          {/* The kinds as one strip of chips, on every screen (2026-12-20): it stays under the
              header while the list scrolls, and leaves the whole width to the decision itself. */}
          <nav
            aria-label="Kinds of approval"
            className="sticky top-[calc(4rem+env(safe-area-inset-top))] z-20 -mx-4 border-b bg-background/95 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8"
          >
            <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:thin] lg:flex-wrap lg:overflow-visible lg:pb-0">
              {shownGroups.map((g, gi) => (
                <div key={g.title} className="flex shrink-0 items-center gap-2">
                  {gi > 0 && <span className="mx-1 h-6 w-px shrink-0 bg-border" aria-hidden />}
                  <span className="hidden shrink-0 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground md:inline">
                    {g.title}
                  </span>
                  {g.keys.map((k) => {
                    const n = count(k);
                    const on = tab === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        ref={on ? activeChip : undefined}
                        onClick={() => pick(k)}
                        aria-current={on}
                        className={cn(
                          "flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-sm transition-colors",
                          on
                            ? "border-primary bg-primary text-primary-foreground shadow-sm"
                            : n > 0
                              ? "border-orange-500/40 bg-orange-500/10 font-medium text-foreground hover:bg-orange-500/15"
                              : "bg-card text-muted-foreground hover:bg-muted/60",
                        )}
                      >
                        <span className="whitespace-nowrap">{BACKUP[k] ?? entry(k)?.label ?? k}</span>
                        {!(k in BACKUP) && <span
                          className={cn(
                            "min-w-6 rounded-full px-1.5 text-center text-[11px] font-bold tabular-nums",
                            on
                              ? "bg-white/25 text-primary-foreground"
                              : n > 0
                                ? "bg-orange-500 text-white"
                                : "bg-muted text-muted-foreground",
                          )}
                        >
                          {n}
                        </span>}
                      </button>
                    );
                  })}
                </div>
              ))}
              {hiddenCount > 0 || showAll ? (
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  aria-expanded={showAll}
                  className="flex min-h-10 shrink-0 items-center gap-1 rounded-full border border-dashed px-3.5 text-sm text-muted-foreground hover:bg-muted/60"
                >
                  {showAll ? (
                    <>
                      <ChevronUp className="h-4 w-4" aria-hidden /> Hide the empty ones
                    </>
                  ) : (
                    <>
                      <ChevronDown className="h-4 w-4" aria-hidden /> {hiddenCount} with nothing waiting
                    </>
                  )}
                </button>
              ) : null}
            </div>
          </nav>

          <div className="min-w-0 space-y-3">
            <p className="text-sm text-muted-foreground">{HELP[tab]}</p>
            {tab === "leave" && <LeaveBackup />}
            {tab === "client_payments" && <PaymentClaimsTable />}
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
            {tab === "low_rates" && <LowRates onDone={refresh} />}
            {tab === "names" && <RequestsTab />}
            {tab === "locations" && <LocationReview onDone={refresh} />}
            {tab === "close_short" && <CloseShortList />}
            {tab === "lump_sums" && (
              <OpenPage n={count("lump_sums")} to="/admin/lump-sum" label="Open Lump-Sum Orders" />
            )}
            {tab === "credit_notes" && <CreditNotesTable views={["waiting", "issue", "done"]} />}
            {tab === "other" && <OtherApprovals />}
            {tab === "chat_groups" && <ChatGroupsReview onDone={refresh} />}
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
