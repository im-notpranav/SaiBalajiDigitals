import { createFileRoute, useLocation } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { PageTabs, usePageTab } from "@/components/common/PageTabs";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { REMARK_TYPES } from "@/lib/constants";
import { toast } from "sonner";
import { useEffect, useState, type ReactNode } from "react";
import { apiClient, apiFetch } from "@/api/client";
import { apiErrorMessage } from "@/api/allocation";
import { fetchPaymentSettings, updatePaymentSettings } from "@/api/payments";
import { useAuth } from "@/lib/auth-store";
import { RESERVED_NUMBERS, checkOrderNo } from "@/lib/order-number";
import { SheetLinkCard } from "@/components/allocation/SheetLinkCard";
import { IncentiveSlabsCard } from "@/components/settings/IncentiveSlabsCard";
import { TimingCard } from "@/components/settings/TimingCard";
import { TrackingCard } from "@/components/settings/TrackingCard";
import { FyArchiveCard } from "@/components/settings/FyArchiveCard";
import { RecceContactsCard, RecceCopyEmailCard, RecceHouseAdminCard } from "@/components/recce/RecceOffice";
import { ApprovalAlertsCard } from "@/components/approvals/ApprovalAlertsCard";
import { QuotationTextCard } from "@/components/quotation/Quotations";
import { TicketLimitsCard } from "@/components/client-requests/OfficeTickets";
import { LeadSettingsCard } from "@/components/leads/LeadSettingsCard";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { friendlyError } from "@/lib/friendly-error";

export const Route = createFileRoute("/_portal/admin/settings")({
  head: () => ({ meta: [{ title: "System Settings — SBD BMS" }] }),
  component: SettingsPage,
});

const TABS = [
  { key: "orders", label: "Orders", spots: ["order-numbers", "delay-limits", "approval-alerts"] },
  { key: "payments", label: "Payments", spots: ["payment-overdue", "payment-review", "incentive-slabs"] },
  { key: "field", label: "Attendance, Field & Recce", spots: ["attendance-timing", "tracking", "sheet-link", "recce-email", "recce-house"] },
  { key: "documents", label: "Printed text", spots: ["quotation-text", "recce-contacts"], adminOnly: true },
  { key: "leads", label: "Leads & requests", spots: ["lead-settings", "ticket-limits"], adminOnly: true },
  { key: "archive", label: "Year archive", spots: ["fy-archive"], superOnly: true },
] as const;
type SettingsTab = (typeof TABS)[number]["key"];

function SettingsPage() {
  const queryClient = useQueryClient();
  // The yearly archive is the super admin's alone (owner, 2026-12-12).
  const { user } = useAuth();
  const isSuper = !!user?.is_super_admin;
  const isAdmin = user?.role === "ADMIN";
  const shownTabs = TABS.filter((t) => (!("adminOnly" in t) || isAdmin) && (!("superOnly" in t) || isSuper)).map(({ key, label }) => ({ key, label }));
  const [tab, setTab] = usePageTab<SettingsTab>(shownTabs.map((t) => t.key));
  // The menu's search leads to one card (?focus=): open the tab that holds it, and FocusTarget
  // finds the card once it is drawn.
  const focus = useLocation({ select: (l) => (l.search as { focus?: string }).focus });
  const holder = focus ? TABS.find((t) => (t.spots as readonly string[]).includes(focus))?.key : undefined;
  useEffect(() => {
    if (holder && holder !== tab) setTab(holder);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a link asks for a card
  }, [holder]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [newOrderNo, setNewOrderNo] = useState("");

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["order-sequence"],
    queryFn: async () => {
      const res = await apiClient.get("/admin/order-sequence");
      return res.data;
    }
  });

  const mutation = useMutation({
    mutationFn: async (payload: { next_order_number?: string, is_locked?: boolean }) => {
      const res = await apiClient.put("/admin/order-sequence", payload);
      return res.data;
    },
    onSuccess: () => {
      toast.success("Sequence updated successfully");
      queryClient.invalidateQueries({ queryKey: ["order-sequence"] });
      setDialogOpen(false);
      setNewOrderNo("");
    },
    onError: (err: any) => {
      toast.error(friendlyError(err, "Failed to update sequence"));
    }
  });

  if (isLoading) return <LoadingState label="Loading settings…" />;
  if (error && !data)
    return <ErrorState title="Couldn't load settings" error={error} onRetry={() => refetch()} />;

  const seq = data?.seq;
  // Null once this year's numbers are used up (past ORD{YY}9999).
  const nextOrderNumber: string | null | undefined = data?.next_order_number;
  // The server's rule for a typed number, plus the series floor of 0021.
  const seriesCheck = checkOrderNo(newOrderNo, seq?.year_code);
  const seriesError = !newOrderNo.trim()
    ? null
    : !seriesCheck.ok
      ? seriesCheck.error
      : seriesCheck.number <= RESERVED_NUMBERS
        ? `0001–${String(RESERVED_NUMBERS).padStart(4, "0")} are kept for general expenses. The earliest you can set is ORD${seq?.year_code}${String(RESERVED_NUMBERS + 1).padStart(4, "0")}.`
        : null;

  return (
    <>
      <PageHeader title="Settings" />
      <PageTabs label="Settings" tabs={shownTabs} value={tab} onChange={setTab} />

      <div className="grid items-start gap-4 lg:grid-cols-2">
        {tab === "orders" && <>
        <div data-focus="order-numbers" className="surface-panel p-4">
          <h3 className="mb-4 text-sm font-semibold">Order Number Sequence</h3>
          <div className="grid gap-3">
            <div><Label htmlFor="seq-prefix">Current prefix</Label><Input id="seq-prefix" readOnly value={seq ? `ORD${seq.year_code}` : ""} className="mt-1.5 font-mono" /></div>
            <div><Label htmlFor="seq-next">Next number</Label><Input id="seq-next" readOnly value={nextOrderNumber || (seq ? "Used up for this year" : "")} className="mt-1.5 font-mono" /></div>
            <div className="flex items-center justify-between rounded-lg border bg-background p-3">
              <div>
                <div className="text-sm font-semibold">Lock sequence adjustments</div>
                <div className="text-xs text-muted-foreground">Prevent manual overrides.</div>
              </div>
              <Switch 
                checked={seq?.is_locked || false} 
                onCheckedChange={(checked) => mutation.mutate({ is_locked: checked })}
                aria-label="Lock sequence adjustments"
                disabled={mutation.isPending}
              />
            </div>
            
            <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
              <DialogTrigger asChild>
                <Button variant="outline" className="rounded-xl" disabled={seq?.is_locked}>
                  Request sequence adjustment
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Adjust Next Order Number</DialogTitle>
                  <DialogDescription>
                    Warning: Changing the sequence can cause duplicate order numbers if set lower than the current value.
                    Current next number is <strong>{nextOrderNumber ?? "none, this year's numbers are used up"}</strong>.
                  </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                  <div className="grid gap-2">
                    <Label htmlFor="next_no">Desired Next Order Number</Label>
                    <Input 
                      id="next_no" 
                      value={newOrderNo} 
                      onChange={e => setNewOrderNo(e.target.value)}
                      placeholder={nextOrderNumber ?? undefined}
                      maxLength={12}
                      className="font-mono"
                      aria-invalid={!!seriesError}
                      aria-describedby="next_no_hint"
                    />
                    <p id="next_no_hint" className={seriesError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                      {seriesError ?? `ORD${seq?.year_code ?? ""} and 4 digits, from 0021 to 9999.`}
                    </p>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
                  <Button 
                    variant="destructive" 
                    onClick={() => seriesCheck.ok && mutation.mutate({ next_order_number: seriesCheck.order_no })}
                    disabled={mutation.isPending || !seriesCheck.ok || !!seriesError}
                  >
                    Confirm Override
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            
          </div>
        </div>

        <div className="surface-panel p-4">
          <h3 className="mb-4 text-sm font-semibold">Reference data</h3>
          <div className="space-y-4">
            <div>
              <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Order remark types</div>
              <div className="flex flex-wrap gap-1.5">
                {REMARK_TYPES.map((r) => <Badge key={r.value} variant="outline">{r.label}</Badge>)}
              </div>
            </div>
          </div>
        </div>

        <Spot id="delay-limits"><DelayLimitsCard /></Spot>
        <Spot id="approval-alerts"><ApprovalAlertsCard /></Spot>
        </>}
        {tab === "payments" && <>
          <Spot id="payment-overdue"><PaymentOverdueCard /></Spot>
          <Spot id="payment-review"><PaymentThresholdCard /></Spot>
          {isAdmin && <Spot id="incentive-slabs"><IncentiveSlabsCard /></Spot>}
        </>}
        {tab === "field" && <>
          {isAdmin && <Spot id="attendance-timing"><TimingCard /></Spot>}
          {isAdmin && <Spot id="tracking"><TrackingCard /></Spot>}
          <Spot id="sheet-link"><SheetLinkCard /></Spot>
          {isAdmin && <Spot id="recce-email"><RecceCopyEmailCard /></Spot>}
          {isAdmin && <Spot id="recce-house"><RecceHouseAdminCard /></Spot>}
        </>}
        {tab === "documents" && <>
          <Spot id="quotation-text"><QuotationTextCard /></Spot>
          <Spot id="recce-contacts"><RecceContactsCard /></Spot>
        </>}
        {tab === "leads" && <>
          <Spot id="lead-settings"><LeadSettingsCard /></Spot>
          <Spot id="ticket-limits"><TicketLimitsCard /></Spot>
        </>}
        {tab === "archive" && <Spot id="fy-archive"><FyArchiveCard /></Spot>}
      </div>
    </>
  );
}

/** A card the menu's search can lead to: ?focus=<id> scrolls to it and marks it (FocusTarget). */
const Spot = ({ id, children }: { id: string; children: ReactNode }) => (
  <div data-focus={id} className="grid scroll-mt-24 rounded-xl">{children}</div>
);

const STAGES = [
  { key: "production", label: "Production" },
  { key: "installation", label: "Installation" },
  { key: "invoice", label: "Invoice" },
  { key: "payment", label: "Payment" },
] as const;
type Limits = Record<(typeof STAGES)[number]["key"], number>;

/** Days an order may spend in each stage before the Delay report shows it red. */
function DelayLimitsCard() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canEdit = user?.role === "ADMIN";
  const { data } = useQuery({ queryKey: ["delay-limits"], queryFn: () => apiFetch<{ delay_limits: Limits }>("/admin/delay-limits") });
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const saved = data?.delay_limits;
  const shown = draft ?? (saved ? Object.fromEntries(STAGES.map((s) => [s.key, String(saved[s.key])])) : null);
  const parsed = shown ? Object.fromEntries(STAGES.map((s) => [s.key, Number(shown[s.key])])) as Limits : null;
  const valid = !!parsed && STAGES.every((s) => Number.isInteger(parsed[s.key]) && parsed[s.key] >= 1 && parsed[s.key] <= 365);
  const changed = !!parsed && !!saved && STAGES.some((s) => parsed[s.key] !== saved[s.key]);
  const save = useMutation({
    mutationFn: () => apiFetch<{ delay_limits: Limits }>("/admin/delay-limits", { method: "PUT", data: { delay_limits: parsed } }),
    onSuccess: () => {
      toast.success("Delay limits saved");
      setDraft(null);
      queryClient.invalidateQueries({ queryKey: ["delay-limits"] });
      queryClient.invalidateQueries({ queryKey: ["report", "delay"] });
    },
    onError: (err) => toast.error(friendlyError(err, "Could not save")),
  });
  return (
    <div className="surface-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">Stage delay limits</h3>
      <p className="mb-4 text-xs text-muted-foreground">
        Calendar days an order may spend in each stage. Reports → Delay shows an order red in a stage it stayed in longer.
      </p>
      {shown && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && changed) save.mutate();
          }}
        >
          {STAGES.map((st) => (
            <div key={st.key} className="grid gap-1.5">
              <Label htmlFor={`delay-${st.key}`}>{st.label}</Label>
              <Input
                id={`delay-${st.key}`}
                inputMode="numeric"
                value={shown[st.key]}
                onChange={(e) => setDraft({ ...shown, [st.key]: e.target.value.trim() })}
                disabled={!canEdit}
                className="w-20 font-mono"
              />
            </div>
          ))}
          {canEdit && (
            <Button type="submit" className="rounded-xl" disabled={!valid || !changed || save.isPending}>
              Save
            </Button>
          )}
        </form>
      )}
      {shown && !valid && <div className="mt-2 text-xs text-destructive">Each stage needs a whole number of days from 1 to 365.</div>}
      {!canEdit && <div className="mt-2 text-xs text-muted-foreground">Only the Admin can change this.</div>}
    </div>
  );
}

/** How many working days a payment request may wait on one thing before it turns red. */
function PaymentOverdueCard() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canEdit = user?.role === "ADMIN";
  const [days, setDays] = useState("");
  const { data } = useQuery({ queryKey: ["payment-settings"], queryFn: fetchPaymentSettings });
  const saved = data?.payment_overdue_days;

  useEffect(() => {
    if (saved != null) setDays(String(saved));
  }, [saved]);

  const value = Number(days);
  const valid = /^\d+$/.test(days) && value >= 1 && value <= 90;

  const save = useMutation({
    mutationFn: () => updatePaymentSettings({ payment_overdue_days: value }),
    onSuccess: () => {
      toast.success(`Payment requests now turn red after ${value} working days`);
      queryClient.invalidateQueries({ queryKey: ["payment-settings"] });
      queryClient.invalidateQueries({ queryKey: ["payment-requests"] });
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not save the limit")),
  });

  return (
    <div className="surface-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">Payment request overdue limit</h3>
      <p className="mb-4 text-xs text-muted-foreground">
        Each thing a request waits on (Admin approval, Cost Control review, a returned request, payment,
        closing, a promised bill) gets its own timer. Past this many working days it shows red and bold
        on the dashboards, and the people it waits on get a daily reminder. Sundays are not counted.
      </p>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && value !== saved) save.mutate();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="overdue_days">Working days</Label>
          <Input
            id="overdue_days"
            inputMode="numeric"
            value={days}
            onChange={(e) => setDays(e.target.value.trim())}
            disabled={!canEdit}
            className="w-28 font-mono"
            aria-invalid={days !== "" && !valid}
          />
        </div>
        {canEdit && (
          <Button type="submit" className="rounded-xl" disabled={!valid || value === saved || save.isPending}>
            Save
          </Button>
        )}
      </form>
      {days !== "" && !valid && (
        <div className="mt-2 text-xs text-destructive">Enter a whole number from 1 to 90.</div>
      )}
      {!canEdit && <div className="mt-2 text-xs text-muted-foreground">Only the Admin can change this.</div>}
    </div>
  );
}

/** Above this amount every payment request starts with the Admin, bill or not (D-07). */
function PaymentThresholdCard() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canEdit = user?.role === "ADMIN";
  const [amount, setAmount] = useState("");
  const { data } = useQuery({ queryKey: ["payment-settings"], queryFn: fetchPaymentSettings });
  const saved = data?.payment_admin_threshold;

  useEffect(() => {
    if (saved != null) setAmount(String(saved));
  }, [saved]);

  const value = Number(amount);
  const valid = /^\d+$/.test(amount) && value <= 99_999_999;
  const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

  const save = useMutation({
    mutationFn: () => updatePaymentSettings({ payment_admin_threshold: value }),
    onSuccess: () => {
      toast.success(`Requests above ${rupees(value)} now go to the Admin first`);
      queryClient.invalidateQueries({ queryKey: ["payment-settings"] });
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not save the limit")),
  });

  return (
    <div className="surface-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">Admin review limit for payment requests</h3>
      <p className="mb-4 text-xs text-muted-foreground">
        A request that needs details submitted normally goes straight to Cost Control. Above this
        amount it starts with the Admin instead. Requests already raised keep their route.
      </p>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && value !== saved) save.mutate();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="admin_threshold">Amount (₹)</Label>
          <Input
            id="admin_threshold"
            inputMode="numeric"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))}
            disabled={!canEdit}
            className="w-36 font-mono"
            aria-invalid={amount !== "" && !valid}
          />
        </div>
        {canEdit && (
          <Button type="submit" className="rounded-xl" disabled={!valid || value === saved || save.isPending}>
            Save
          </Button>
        )}
      </form>
      {amount !== "" && !valid && (
        <div className="mt-2 text-xs text-destructive">Enter a whole rupee amount.</div>
      )}
      {!canEdit && <div className="mt-2 text-xs text-muted-foreground">Only the Admin can change this.</div>}
    </div>
  );
}
