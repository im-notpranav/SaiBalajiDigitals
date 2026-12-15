import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  CheckCircle2,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  Loader2,
  Pencil,
  Plus,
  Send,
  Share2,
  ShoppingCart,
  Trash2,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { PageHeader } from "@/components/layout/PageHeader";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { isReadOnlyRole, useAuth } from "@/lib/auth-store";
import { createOrder } from "@/api/orders";
import { saveFile, shareFile } from "@/components/recce/RecceFiles";
import {
  QUOTATION_STATUS_LABELS,
  deleteQuotation,
  fetchQuotation,
  fetchQuotationText,
  fetchQuotations,
  markQuotationConverted,
  quotationPdf,
  quotationXlsx,
  quoteTotals,
  saveQuotationText,
  setQuotationStatus,
  type Quotation,
  type QuotationLine,
  type QuotationStatus,
  type QuotationText,
} from "@/api/quotations";
import { QuotationEditor } from "./QuotationEditor";
import {
  ddmmyyyy,
  detailRoute,
  num,
  orderRoute,
  storeKey,
  todayIst,
  type QuoteBase,
} from "./quote-shared";

/**
 * Quotations / estimations (owner, 2026-12-14): the list, the form (lines typed, uploaded from
 * Excel or taken from Recce measurements), the quotation page with its PDF, Excel and status,
 * and making an order from the approved lines. The Admin works under /admin, a CSM under
 * /employee; the Operations Head reads the Admin's pages.
 */

export type { QuoteBase };

const STATUS_STYLE: Record<QuotationStatus, string> = {
  DRAFT: "bg-muted text-muted-foreground",
  SENT: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200",
  APPROVED: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  LOST: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200",
  CONVERTED: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200",
};

export function QuotationStatusBadge({ status }: { status: QuotationStatus }) {
  return (
    <Badge variant="secondary" className={STATUS_STYLE[status]}>
      {QUOTATION_STATUS_LABELS[status]}
    </Badge>
  );
}

/* ------------------------------------------------------------------ list */

export function QuotationListPage({ base }: { base: QuoteBase }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const readOnly = isReadOnlyRole(user?.role);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<QuotationStatus | "">("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const list = useQuery({
    queryKey: ["quotations", { search, status, page }],
    queryFn: () => fetchQuotations({ q: search, status, page }),
    placeholderData: keepPreviousData,
  });
  const rows = list.data?.quotations ?? [];
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.page_size)) : 1;

  return (
    <>
      <PageHeader
        title="Quotations"
        description="Estimations sent to clients, with 18% GST. Approved lines become an order."
        crumbs={[{ label: "Quotations" }]}
        actions={
          readOnly ? null : (
            <Button asChild>
              <Link to={base === "/admin" ? "/admin/quotations/new" : "/employee/quotations/new"}>
                <Plus className="mr-1.5 h-4 w-4" />
                New quotation
              </Link>
            </Button>
          )
        }
      />
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Input
            className="w-full sm:max-w-xs"
            placeholder="Search number, client, subject or store"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Select
            value={status || "all"}
            onValueChange={(v) => {
              setStatus(v === "all" ? "" : (v as QuotationStatus));
              setPage(1);
            }}
          >
            <SelectTrigger className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              {(Object.keys(QUOTATION_STATUS_LABELS) as QuotationStatus[]).map((st) => (
                <SelectItem key={st} value={st}>
                  {QUOTATION_STATUS_LABELS[st]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {list.isLoading ? (
          <LoadingState label="Loading quotations…" />
        ) : list.error ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : rows.length === 0 ? (
          <div className="surface-panel p-10 text-center text-sm text-muted-foreground">
            No quotations yet.
            {readOnly
              ? ""
              : " Make one with New quotation, or tick Recces on the Recces page and tap Make quotation."}
          </div>
        ) : (
          <>
            {/* Phones: one card per quotation. */}
            <div className="space-y-2 md:hidden">
              {rows.map((r) => (
                <Link
                  key={r.id}
                  to={detailRoute(base)}
                  params={{ id: String(r.id) }}
                  className="surface-panel flex items-center gap-3 p-3 active:bg-muted/50"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-primary">{r.quote_no}</span>
                      <QuotationStatusBadge status={r.status} />
                    </div>
                    <p className="truncate text-sm font-medium">{r.client_label}</p>
                    <p className="truncate text-xs text-muted-foreground">{r.subject}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {ddmmyyyy(r.quote_date)} · {r.lines} line{r.lines === 1 ? "" : "s"} ·{" "}
                      {r.creator.name}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-semibold tabular-nums">{inr(r.grand_total)}</p>
                    <ChevronRight className="ml-auto mt-1 h-4 w-4 text-muted-foreground" />
                  </div>
                </Link>
              ))}
            </div>
            <div className="surface-panel hidden overflow-x-auto md:block">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Quote No</th>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Client</th>
                    <th className="px-3 py-2">Subject</th>
                    <th className="px-3 py-2 text-center">Lines</th>
                    <th className="px-3 py-2 text-right">Grand total</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">By</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={r.id}
                      className="cursor-pointer border-b last:border-0 hover:bg-muted/40"
                      onClick={() =>
                        navigate({ to: detailRoute(base), params: { id: String(r.id) } })
                      }
                    >
                      <td className="px-3 py-2 font-medium text-primary">{r.quote_no}</td>
                      <td className="whitespace-nowrap px-3 py-2">{ddmmyyyy(r.quote_date)}</td>
                      <td className="px-3 py-2">{r.client_name}</td>
                      <td className="max-w-[260px] truncate px-3 py-2" title={r.subject}>
                        {r.subject}
                      </td>
                      <td className="px-3 py-2 text-center">{r.lines}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right">
                        {inr(r.grand_total)}
                      </td>
                      <td className="px-3 py-2">
                        <QuotationStatusBadge status={r.status} />
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">{r.creator.name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-end gap-2 text-sm">
            <Button
              size="sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </Button>
            <span>
              Page {page} of {pages}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={page >= pages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

export { QuotationEditor };

/* ------------------------------------------------------------------ the quotation page */

export function QuotationDetailPage({ base, id }: { base: QuoteBase; id: number }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const readOnly = isReadOnlyRole(user?.role);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<"pdf" | "share" | "xlsx" | null>(null);
  const [converting, setConverting] = useState(false);
  const q = useQuery({ queryKey: ["quotation", id], queryFn: () => fetchQuotation(id) });
  const listPath = base === "/admin" ? "/admin/quotations" : "/employee/quotations";

  const refresh = (data: Quotation) => {
    qc.setQueryData(["quotation", id], data);
    qc.invalidateQueries({ queryKey: ["quotations"] });
  };
  const status = useMutation({
    mutationFn: (st: Exclude<QuotationStatus, "CONVERTED">) => setQuotationStatus(id, st),
    onSuccess: (data) => {
      refresh(data);
      toast.success(`Marked ${QUOTATION_STATUS_LABELS[data.status].toLowerCase()}.`);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const remove = useMutation({
    mutationFn: () => deleteQuotation(id),
    onSuccess: () => {
      toast.success("Draft deleted.");
      qc.invalidateQueries({ queryKey: ["quotations"] });
      navigate({ to: listPath });
    },
    onError: (e) => toast.error(friendlyError(e)),
  });

  const file = async (kind: "pdf" | "share" | "xlsx") => {
    setBusy(kind);
    try {
      if (kind === "xlsx") saveFile(await quotationXlsx(id));
      else {
        const f = await quotationPdf(id);
        if (kind === "pdf" || !(await shareFile(f, `Quotation ${q.data?.quote_no ?? ""}`)))
          saveFile(f);
      }
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };

  if (q.isLoading) return <LoadingState label="Loading quotation…" />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const openLines = d.items.filter((i) => !i.order_id);

  return (
    <>
      <PageHeader
        title={`Quotation ${d.quote_no}`}
        description={`${d.client_name} · ${ddmmyyyy(d.quote_date)} · by ${d.creator.name}`}
        crumbs={[{ label: "Quotations", to: listPath }, { label: d.quote_no }]}
      />
      {editing ? (
        <QuotationEditor
          base={base}
          quotation={d}
          onSaved={(saved) => {
            refresh(saved);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <div className="space-y-5">
          <div className="z-10 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-2.5 shadow-sm md:sticky md:top-2">
            <QuotationStatusBadge status={d.status} />
            <div className="flex flex-1 gap-2 sm:flex-none">
              <Button
                size="sm"
                className="flex-1 sm:flex-none"
                onClick={() => file("pdf")}
                disabled={!!busy}
              >
                {busy === "pdf" ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <FileText className="mr-1.5 h-4 w-4" />
                )}
                PDF
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="flex-1 sm:flex-none"
                onClick={() => file("share")}
                disabled={!!busy}
              >
                {busy === "share" ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Share2 className="mr-1.5 h-4 w-4" />
                )}
                Share
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="flex-1 sm:flex-none"
                onClick={() => file("xlsx")}
                disabled={!!busy}
              >
                {busy === "xlsx" ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <FileSpreadsheet className="mr-1.5 h-4 w-4" />
                )}
                Excel
              </Button>
            </div>
            {!readOnly && (
              <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto [&>button]:flex-1 sm:[&>button]:flex-none">
                {d.can_edit && (
                  <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                    <Pencil className="mr-1.5 h-4 w-4" />
                    Edit
                  </Button>
                )}
                {d.status === "DRAFT" && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => status.mutate("SENT")}
                    disabled={status.isPending}
                  >
                    <Send className="mr-1.5 h-4 w-4" />
                    Mark sent
                  </Button>
                )}
                {(d.status === "SENT" || d.status === "LOST") && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => status.mutate(d.status === "LOST" ? "SENT" : "APPROVED")}
                    disabled={status.isPending}
                  >
                    <CheckCircle2 className="mr-1.5 h-4 w-4" />
                    {d.status === "LOST" ? "Reopen as sent" : "Client approved"}
                  </Button>
                )}
                {(d.status === "SENT" || d.status === "APPROVED") && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => status.mutate("LOST")}
                    disabled={status.isPending}
                  >
                    <XCircle className="mr-1.5 h-4 w-4" />
                    Lost
                  </Button>
                )}
                {(d.status === "APPROVED" || d.status === "CONVERTED") && openLines.length > 0 && (
                  <Button size="sm" onClick={() => setConverting(true)}>
                    <ShoppingCart className="mr-1.5 h-4 w-4" />
                    Make order
                  </Button>
                )}
                {d.status === "DRAFT" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    disabled={remove.isPending}
                    onClick={() => {
                      if (confirm(`Delete draft ${d.quote_no}? This cannot be undone.`))
                        remove.mutate();
                    }}
                  >
                    <Trash2 className="mr-1.5 h-4 w-4" />
                    Delete
                  </Button>
                )}
              </div>
            )}
          </div>

          <div className="surface-panel grid gap-3 p-5 text-sm md:grid-cols-2">
            <div>
              <p className="text-xs text-muted-foreground">To</p>
              <p className="font-medium">M/s. {d.client_name}</p>
              <p className="whitespace-pre-line">{d.to_address || "—"}</p>
              <p>GST: {d.to_gstin || "—"}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Kind Attn.</p>
              <p>{d.attn_name ? `${d.attn_title} ${d.attn_name}` : "—"}</p>
              <p className="mt-2 text-xs text-muted-foreground">Subject</p>
              <p>{d.subject}</p>
            </div>
          </div>

          <QuoteLinesMobile base={base} quotation={d} />
          <div className="surface-panel hidden overflow-x-auto md:block">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-center">S.No</th>
                  <th className="px-3 py-2 text-left">Store Name</th>
                  <th className="px-3 py-2 text-left">Area Name</th>
                  <th className="px-3 py-2 text-left">Description</th>
                  <th className="px-3 py-2 text-center">W</th>
                  <th className="px-3 py-2 text-center">H</th>
                  <th className="px-3 py-2 text-center">Qty</th>
                  <th className="px-3 py-2 text-center">SFT</th>
                  <th className="px-3 py-2 text-right">Rate</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                  <th className="px-3 py-2 text-left">Order</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((i) => (
                  <tr key={i.id} className="border-b last:border-0">
                    <td className="px-3 py-2 text-center">
                      {i.s_no}
                      {i.measurement_no && (
                        <div className="text-[10px] text-muted-foreground">{i.measurement_no}</div>
                      )}
                    </td>
                    <td className="px-3 py-2">{i.store_name}</td>
                    <td className="px-3 py-2">{i.area_name}</td>
                    <td className="px-3 py-2">{i.description}</td>
                    <td className="px-3 py-2 text-center">{num(i.width_in)}</td>
                    <td className="px-3 py-2 text-center">{num(i.height_in)}</td>
                    <td className="px-3 py-2 text-center">{num(i.qty)}</td>
                    <td className="px-3 py-2 text-center">{num(i.total_sft)}</td>
                    <td className="px-3 py-2 text-right">{inr(i.rate)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">{inr(i.amount)}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {i.order_id ? (
                        <Link
                          className="text-primary underline"
                          to={orderRoute(base)}
                          params={{ id: String(i.order_id) }}
                        >
                          {i.order_no}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={9} className="px-3 py-1 text-right">
                    Total
                  </td>
                  <td className="whitespace-nowrap px-3 py-1 text-right">{inr(d.total)}</td>
                  <td />
                </tr>
                <tr>
                  <td colSpan={9} className="px-3 py-1 text-right">
                    GST (18%)
                  </td>
                  <td className="whitespace-nowrap px-3 py-1 text-right">{inr(d.gst)}</td>
                  <td />
                </tr>
                <tr className="font-semibold">
                  <td colSpan={9} className="px-3 py-1 text-right">
                    Grand Total
                  </td>
                  <td className="whitespace-nowrap px-3 py-1 text-right">{inr(d.grand_total)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
      {converting && (
        <MakeOrderDialog
          base={base}
          quotation={d}
          onClose={() => setConverting(false)}
          onDone={refresh}
        />
      )}
    </>
  );
}

/** The lines on a phone: grouped by store like the form, then the totals. */
function QuoteLinesMobile({ base, quotation: d }: { base: QuoteBase; quotation: Quotation }) {
  const groups = useMemo(() => {
    const map = new Map<string, { store: string; area: string; items: QuotationLine[] }>();
    for (const i of d.items) {
      const k = storeKey(i.store_name, i.area_name);
      if (!map.has(k)) map.set(k, { store: i.store_name, area: i.area_name, items: [] });
      map.get(k)!.items.push(i);
    }
    return [...map.values()];
  }, [d.items]);
  return (
    <div className="space-y-3 md:hidden">
      {groups.map((g) => (
        <div key={`${g.store}|${g.area}`} className="surface-panel overflow-hidden">
          <div className="border-b bg-muted/30 px-3 py-2">
            <p className="truncate text-sm font-medium">{g.store}</p>
            <p className="text-xs text-muted-foreground">{g.area}</p>
          </div>
          <ul className="divide-y">
            {g.items.map((i) => (
              <li key={i.id} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                <span className="w-5 shrink-0 pt-0.5 text-xs text-muted-foreground">{i.s_no}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{i.description}</p>
                  <p className="text-xs text-muted-foreground">
                    {num(i.width_in)} × {num(i.height_in)} in × {num(i.qty)} = {num(i.total_sft)}{" "}
                    sft @ {inr(i.rate)}
                  </p>
                  {(i.measurement_no || i.order_id) && (
                    <p className="text-[11px] text-muted-foreground">
                      {i.measurement_no}
                      {i.order_id && (
                        <>
                          {i.measurement_no ? " · " : ""}Order{" "}
                          <Link
                            className="text-primary underline"
                            to={orderRoute(base)}
                            params={{ id: String(i.order_id) }}
                          >
                            {i.order_no}
                          </Link>
                        </>
                      )}
                    </p>
                  )}
                </div>
                <span className="shrink-0 font-medium tabular-nums">{inr(i.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="surface-panel space-y-1 p-3 text-sm">
        <div className="flex justify-between">
          <span>Total</span>
          <span className="tabular-nums">{inr(d.total)}</span>
        </div>
        <div className="flex justify-between">
          <span>GST (18%)</span>
          <span className="tabular-nums">{inr(d.gst)}</span>
        </div>
        <div className="flex justify-between border-t pt-1 font-semibold">
          <span>Grand Total</span>
          <span className="tabular-nums">{inr(d.grand_total)}</span>
        </div>
      </div>
    </div>
  );
}

/**
 * The approved lines the CSM ticks become one order, a store per store-and-area, through the
 * normal order API (so every order rule applies); the quotation then records the order number.
 */
function MakeOrderDialog({
  base,
  quotation: d,
  onClose,
  onDone,
}: {
  base: QuoteBase;
  quotation: Quotation;
  onClose: () => void;
  onDone: (q: Quotation) => void;
}) {
  const navigate = useNavigate();
  const openLines = d.items.filter((i) => !i.order_id);
  const [ticked, setTicked] = useState<Set<number>>(new Set(openLines.map((i) => i.id)));
  const [date, setDate] = useState(todayIst());
  const picked = openLines.filter((i) => ticked.has(i.id));
  const stores = useMemo(() => {
    const map = new Map<string, { store_name: string; location: string; items: typeof picked }>();
    for (const i of picked) {
      const k = storeKey(i.store_name, i.area_name);
      if (!map.has(k)) map.set(k, { store_name: i.store_name, location: i.area_name, items: [] });
      map.get(k)!.items.push(i);
    }
    return [...map.values()];
  }, [picked]);

  const make = useMutation({
    mutationFn: async () => {
      const { order } = await createOrder({
        client_name: d.client_name,
        date,
        stores: stores.map((st) => ({
          store_name: st.store_name,
          location: st.location,
          items: st.items.map((i) => ({
            media: i.description,
            width_inches: i.width_in,
            height_inches: i.height_in,
            qty: i.qty,
            rate: i.rate,
          })),
        })),
      });
      const q = await markQuotationConverted(
        d.id,
        order.id,
        picked.map((i) => i.id),
      );
      return { order, q };
    },
    onSuccess: ({ order, q }) => {
      onDone(q);
      onClose();
      toast.success(
        `Order ${order.order_no} made from ${picked.length} line${picked.length === 1 ? "" : "s"}.`,
        {
          action: {
            label: "Open order",
            onClick: () => navigate({ to: orderRoute(base), params: { id: String(order.id) } }),
          },
        },
      );
    },
    onError: (e) => toast.error(friendlyError(e)),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && !make.isPending && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Make an order from {d.quote_no}</DialogTitle>
          <DialogDescription>
            Tick the lines the client approved. They become one order for {d.client_name}, with a
            store for each store and area. The client, each area and each media must be in the
            Master Library.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="order-date">Order date</Label>
          <Input
            id="order-date"
            type="date"
            className="w-44"
            value={date}
            max={todayIst()}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
        <div className="max-h-[45vh] space-y-1 overflow-y-auto rounded-md border p-2">
          {openLines.map((i) => (
            <label
              key={i.id}
              className="flex cursor-pointer items-start gap-2 rounded p-1.5 text-sm hover:bg-muted/50"
            >
              <Checkbox
                checked={ticked.has(i.id)}
                onCheckedChange={() =>
                  setTicked((t) => {
                    const n = new Set(t);
                    if (n.has(i.id)) n.delete(i.id);
                    else n.add(i.id);
                    return n;
                  })
                }
              />
              <span className="flex-1">
                <span className="font-medium">
                  {i.s_no}. {i.store_name}, {i.area_name}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {i.description} · {num(i.width_in)} × {num(i.height_in)} in × {num(i.qty)} ·{" "}
                  {inr(i.amount)}
                  {i.measurement_no ? ` · ${i.measurement_no}` : ""}
                </span>
              </span>
            </label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          {picked.length} line{picked.length === 1 ? "" : "s"} in {stores.length} store
          {stores.length === 1 ? "" : "s"} · {inr(quoteTotals(picked.map((i) => i.amount)).total)}{" "}
          before GST
          {stores.length > 50 ? " · An order can hold up to 50 stores." : ""}
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={make.isPending}>
            Cancel
          </Button>
          <Button
            onClick={() => make.mutate()}
            disabled={picked.length === 0 || stores.length > 50 || make.isPending}
          >
            {make.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Make order
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ settings */

const TEXT_FIELDS: {
  key: Exclude<keyof QuotationText, "validity_days">;
  label: string;
  rows?: number;
  hint?: string;
}[] = [
  { key: "from_company", label: "Our company name" },
  { key: "from_address", label: "Our address", rows: 2, hint: "One line per line on the PDF." },
  { key: "from_gstin", label: "Our GST No" },
  { key: "intro", label: "Opening lines", rows: 2 },
  { key: "tagline", label: "Tagline under the totals", rows: 2 },
  {
    key: "terms",
    label: "Terms & Conditions",
    rows: 8,
    hint: "One per line. Text before a colon is shown in bold.",
  },
  { key: "bank", label: "Bank details", rows: 2 },
  { key: "closing", label: "Closing line", rows: 2 },
  { key: "office_phone", label: "Office number after the CSM's number" },
  { key: "branches", label: "Branches in the footer", hint: "Separated by commas." },
  { key: "offices", label: "Office addresses in the footer", rows: 3, hint: "One per line." },
  { key: "care_phone", label: "Care number" },
  { key: "email", label: "E-mail" },
  { key: "website", label: "Website" },
];

export function QuotationTextCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["quotation-text"], queryFn: fetchQuotationText });
  const [draft, setDraft] = useState<QuotationText | null>(null);
  const [days, setDays] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (t: QuotationText) => saveQuotationText(t),
    onSuccess: (t) => {
      qc.setQueryData(["quotation-text"], t);
      setDraft(null);
      setDays(null);
      toast.success("Quotation text saved. New PDFs will show it.");
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const shown = draft ?? data;
  if (!shown) return null;
  const daysText = days ?? String(shown.validity_days);
  const daysNum = Number(daysText);
  const daysOk = Number.isInteger(daysNum) && daysNum >= 1 && daysNum <= 365;
  const changed = !!draft || (days !== null && daysNum !== data?.validity_days);
  return (
    <div className="surface-panel p-6">
      <h3 className="mb-1 text-sm font-semibold">Quotation PDF text</h3>
      <p className="mb-4 text-xs text-muted-foreground">
        Printed on every quotation. The CSM&rsquo;s name and number go under &ldquo;Yours
        Faithfully&rdquo; by themselves, followed by the office number below.
      </p>
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && daysOk) save.mutate({ ...shown, validity_days: daysNum });
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="qt-validity">Valid for (days)</Label>
          <Input
            id="qt-validity"
            inputMode="numeric"
            className="w-28"
            value={daysText}
            aria-invalid={!daysOk}
            onChange={(e) => setDays(e.target.value)}
          />
        </div>
        {TEXT_FIELDS.map((f) => (
          <div key={f.key} className="grid gap-1.5">
            <Label htmlFor={`qt-${f.key}`}>{f.label}</Label>
            {f.rows ? (
              <Textarea
                id={`qt-${f.key}`}
                rows={f.rows}
                value={shown[f.key]}
                onChange={(e) => setDraft({ ...shown, [f.key]: e.target.value })}
              />
            ) : (
              <Input
                id={`qt-${f.key}`}
                value={shown[f.key]}
                onChange={(e) => setDraft({ ...shown, [f.key]: e.target.value })}
              />
            )}
            {f.hint && <p className="text-xs text-muted-foreground">{f.hint}</p>}
          </div>
        ))}
        <div>
          <Button type="submit" disabled={!changed || !daysOk || save.isPending}>
            {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Save
          </Button>
        </div>
      </form>
    </div>
  );
}
