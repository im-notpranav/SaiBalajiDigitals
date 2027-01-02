import { NameText } from "@/components/common/NameText";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { PaymentStatusBadge } from "@/components/payments/PaymentBits";
import { PaymentRequestSheet } from "@/components/payments/PaymentRequestSheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  PAYMENT_STATUS_LABELS,
  expenseText,
  fetchGeneralExpenses,
  fetchPaymentRequests,
  formatRupees,
  formatWhen,
  nameGeneralExpense,
  payeeName,
  type GeneralExpense,
} from "@/api/payments";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { isOverseer, useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { useOpenFromUrl } from "@/lib/use-open-from-url";

export const Route = createFileRoute("/_portal/admin/general-expenses")({
  head: () => ({ meta: [{ title: "General Expenses — SBD BMS" }] }),
  component: GeneralExpenses,
});

type View = "waiting" | "all" | "numbers";
const TH = "px-4 py-2.5 text-left font-medium text-muted-foreground";

/**
 * Office expenses on ORD{YY}0001 to 0020 (owner, 2026-12-25). The Admin or the Production Manager
 * approves each request, one of them is enough, and Cost Control then pays it. The Admin names
 * the numbers.
 */
function GeneralExpenses() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const namesTab = isAdmin || isOverseer(user?.role);
  const [view, setView] = useState<View>("waiting");
  const [openId, setOpenId] = useOpenFromUrl();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["payment-requests", "general"],
    queryFn: () => fetchPaymentRequests({ general: "1" }),
  });
  const requests = data?.requests ?? [];
  const waiting = requests.filter((r) => r.status === "ADMIN_REVIEW");
  const t = useTableTools(
    view === "waiting" ? waiting : requests,
    {
      Expense: (r) => r.order.client_name,
      "Pay to": payeeName,
      "Asked by": (r) => r.requester.name,
      For: expenseText,
      Amount: { number: (r) => r.amount, unit: "₹" },
      Date: { date: (r) => r.created_at },
      Status: (r) => PAYMENT_STATUS_LABELS[r.status],
    },
    { more: (r) => r.order.order_no, placeholder: "Search number, name or person" },
  );

  return (
    <>
      <PageHeader
        title="General Expenses"
        description="Office expenses on the first 20 order numbers. Approve here, then Cost Control pays. No bill needed."
        crumbs={[{ label: "Money" }, { label: "General Expenses" }]}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <ViewTabs<View>
          label="General expenses"
          views={[
            { key: "waiting", label: "To approve" },
            { key: "all", label: "All requests" },
            ...(namesTab ? [{ key: "numbers" as const, label: "Numbers and names" }] : []),
          ]}
          value={view}
          counts={data ? { waiting: waiting.length, all: requests.length } : undefined}
          onChange={setView}
        />
        {view !== "numbers" && <div className="min-w-64 flex-1">{t.bar}</div>}
      </div>

      {view === "numbers" ? (
        <Numbers editable={isAdmin} />
      ) : isLoading ? (
        <LoadingState label="Loading requests…" />
      ) : !data ? (
        <ErrorState title="Couldn't load general expenses" error={error} onRetry={() => refetch()} />
      ) : t.rows.length === 0 && !t.narrowed ? (
        <p className="rounded-xl border p-8 text-center text-sm text-muted-foreground">
          {view === "waiting" ? "Nothing is waiting for approval." : "No general expense has been asked for yet."}
        </p>
      ) : (
        <div className="overflow-hidden rounded-xl border">
          <ScrollTable label="General expense requests">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-blue-500/5">
                  <th scope="col" className={TH}>Expense{t.filter("Expense")}</th>
                  <th scope="col" className={TH}>Pay to{t.filter("Pay to")}</th>
                  <th scope="col" className={TH}>Asked by{t.filter("Asked by")}</th>
                  <th scope="col" className={TH}>For{t.filter("For")}</th>
                  <th scope="col" className={TH}>Amount{t.filter("Amount")}</th>
                  <th scope="col" className={TH}>Asked on{t.filter("Date")}</th>
                  <th scope="col" className={TH}>Status{t.filter("Status")}</th>
                </tr>
              </thead>
              <tbody>
                {t.rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-muted-foreground">No request matches.</td>
                  </tr>
                )}
                {t.rows.map((r) => (
                  <tr key={r.id} {...rowOpen(() => setOpenId(r.id))} className={`${ROW_CLASS} border-b last:border-0 hover:bg-muted/40`}>
                    <td className="px-4 py-2.5">
                      <button type="button" className="text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <span className="block font-medium"><NameText>{r.order.client_name}</NameText></span>
                        <span className="font-mono text-xs text-primary">{r.order.order_no}</span>
                      </button>
                    </td>
                    <td className="px-4 py-2.5">{payeeName(r)}</td>
                    <td className="px-4 py-2.5">{r.requester.name}</td>
                    <td className="max-w-[16rem] truncate px-4 py-2.5">{expenseText(r)}</td>
                    <td className="px-4 py-2.5 font-semibold tabular-nums">{formatRupees(r.amount)}</td>
                    <td className="whitespace-nowrap px-4 py-2.5">{formatWhen(r.created_at)}</td>
                    <td className="px-4 py-2.5"><PaymentStatusBadge status={r.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        </div>
      )}
      <PaymentRequestSheet requestId={openId} onClose={() => setOpenId(null)} />
    </>
  );
}

/** The 20 numbers. A name chosen here is what people find in the payment form's order search. */
function Numbers({ editable }: { editable: boolean }) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["general-expenses"], queryFn: fetchGeneralExpenses });
  if (isLoading) return <LoadingState label="Loading numbers…" />;
  if (!data) return <ErrorState title="Couldn't load the numbers" error={error} onRetry={() => refetch()} />;
  return (
    <div className="overflow-hidden rounded-xl border">
      <ScrollTable label="General expense numbers">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-blue-500/5">
              <th scope="col" className={TH}>Number</th>
              <th scope="col" className={TH}>Name</th>
              <th scope="col" className={TH}>Requests</th>
              <th scope="col" className={TH}>Asked</th>
              <th scope="col" className={TH}>Paid</th>
            </tr>
          </thead>
          <tbody>
            {data.expenses.map((e) => (
              <tr key={e.id} className="border-b last:border-0">
                <td className="px-4 py-2 font-mono text-xs font-semibold">{e.order_no}</td>
                <td className="px-4 py-2"><NameCell key={e.name} expense={e} editable={editable} /></td>
                <td className="px-4 py-2 tabular-nums">{e.requests}</td>
                <td className="px-4 py-2 tabular-nums">{formatRupees(e.asked)}</td>
                <td className="px-4 py-2 tabular-nums">{formatRupees(e.paid)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollTable>
    </div>
  );
}

function NameCell({ expense, editable }: { expense: GeneralExpense; editable: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(expense.name);
  const save = useMutation({
    mutationFn: () => nameGeneralExpense(expense.id, name.trim()),
    onSuccess: () => {
      toast.success(`${expense.order_no} saved`);
      setEditing(false);
      qc.invalidateQueries({ queryKey: ["general-expenses"] });
      qc.invalidateQueries({ queryKey: ["payment-requests"] });
    },
    onError: (e) => toast.error("Couldn't save the name", { description: friendlyError(e) }),
  });
  const label = expense.name || <span className="text-muted-foreground">General Expenses (not named)</span>;
  if (!editable) return <>{label}</>;
  if (!editing)
    return (
      <button type="button" onClick={() => setEditing(true)} className="inline-flex items-center gap-2 text-left hover:text-primary" aria-label={`Name ${expense.order_no}`}>
        {label} <Pencil className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
      </button>
    );
  return (
    <form
      className="flex max-w-md gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Input autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="Rent, Electricity, Tea…" aria-label={`Name for ${expense.order_no}`} />
      <Button type="submit" size="sm" disabled={save.isPending}>
        {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => { setName(expense.name); setEditing(false); }}>
        Cancel
      </Button>
    </form>
  );
}
