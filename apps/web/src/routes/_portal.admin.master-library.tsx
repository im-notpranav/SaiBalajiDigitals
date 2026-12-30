import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileDown, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { EmbeddedPage, PageHeader } from "@/components/layout/PageHeader";
import { LoadingState, errorText } from "@/components/layout/PageStates";
import { ViewTabs } from "@/components/common/ViewTabs";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/lib/auth-store";
import { downloadMasterExport, downloadMasterTemplate, type MissingRate } from "@/api/masterLibrary";
import { MasterListTab, entriesQuery } from "@/components/master-library/MasterListTab";
import { RequestsTab, requestsQuery } from "@/components/master-library/RequestsTab";
import { CashCustomersTab } from "@/components/master-library/CashCustomersTab";
import { BranchesTab } from "@/components/master-library/BranchesTab";
import { HolidaysTab } from "@/components/master-library/HolidaysTab";
import { PermissionTab } from "@/components/master-library/PermissionTab";
import { DuplicatesTab } from "@/components/master-library/DuplicatesTab";
import { ImportDialog } from "@/components/master-library/ImportDialog";
import { useSavedFix } from "@/components/uploads/useSheetFix";
import { MachineSetupPage } from "@/components/production/MachineSetupPage";
import { BanksPanel } from "@/components/payments/Banks";
import { banksQuery } from "@/api/banks";
import { CountBubble } from "@/components/master-library/shared";
import { LIBRARY_SECTIONS, isLibraryTab, sectionOf, type LibraryTab } from "@/components/master-library/tabs";

// Pages of their own until 2026-12-27: each one's code loads when its tab is opened.
const UsersPage = lazy(() => import("@/components/users/UsersPage").then((m) => ({ default: m.UsersPage })));
const ClientLoginsPage = lazy(() => import("@/components/client-portal/ClientLoginsPage").then((m) => ({ default: m.ClientLoginsPage })));
const FieldStaffPage = lazy(() => import("@/components/allocation/FieldStaffPage").then((m) => ({ default: m.FieldStaffPage })));
const CsmCodesTab = lazy(() => import("@/components/allocation/MastersPage").then((m) => ({ default: m.CsmCodesTab })));
const TargetSetup = lazy(() => import("@/components/csm/TargetSetup").then((m) => ({ default: m.TargetSetup })));
const VehiclesTab = lazy(() => import("@/components/allocation/MastersPage").then((m) => ({ default: m.VehiclesTab })));
const FuelCardsPanel = lazy(() => import("@/components/fuel/FuelCards").then((m) => ({ default: m.FuelCardsPanel })));
const RateCardPage = lazy(() => import("@/components/rates/RateCardPage").then((m) => ({ default: m.RateCardPage })));
const ImportPage = lazy(() => import("@/components/orders/BulkImportPage").then((m) => ({ default: m.ImportPage })));

const TAB_LABELS: Record<LibraryTab, string> = {
  clients: "Clients",
  "cash-customers": "Cash Customers",
  media: "Media",
  "rate-cards": "Rate cards",
  locations: "Locations",
  requests: "Requests",
  duplicates: "Duplicates",
  permission: "Permission",
  users: "Users",
  "client-logins": "Client logins",
  "field-staff": "Field staff",
  "csm-codes": "CSM codes",
  "csm-targets": "CSM targets",
  vehicles: "Vehicles",
  cards: "Credit cards",
  machines: "Machines",
  banks: "Banks",
  holidays: "Holiday List",
  branches: "Branches",
  import: "Bulk import",
};

export const Route = createFileRoute("/_portal/admin/master-library")({
  head: () => ({ meta: [{ title: "Master Library — SBD BMS" }] }),
  validateSearch: (search: Record<string, unknown>): { tab?: LibraryTab; client?: string; view?: string; missing?: MissingRate } => ({
    tab: isLibraryTab(search.tab) ? search.tab : undefined,
    // Read by the Rate cards tab: whose card to open, and which list.
    client: typeof search.client === "string" ? search.client : undefined,
    view: typeof search.view === "string" ? search.view : undefined,
    // Line items without a minimum rate or a production cost, ready to fill in (Super Admin).
    missing: search.missing === "standard" || search.missing === "production" ? search.missing : undefined,
  }),
  component: MasterLibraryPage,
});

const CRUMBS = [{ label: "Admin" }, { label: "Master Library" }];

/**
 * The admin's official names: clients (with codes), media and locations, plus the machines
 * they are made on (moved here from the Production menu, 2026-12-25). Order forms pick from
 * these, so spellings stay the same everywhere. Users, logins, vehicles, credit cards and bulk
 * import moved in from the menu on 2026-12-27 (owner). Admin only.
 */
function MasterLibraryPage() {
  const { user } = useAuth();
  if (user?.role !== "ADMIN") {
    return <PageHeader title="Master Library" description="Managed by the Admin." crumbs={CRUMBS} />;
  }
  return <Library />;
}

function Library() {
  // The super admin keeps machines and line items and gives operators their machines; others look.
  const superAdmin = !!useAuth().user?.is_super_admin;
  const qc = useQueryClient();
  const navigate = Route.useNavigate();
  const search = Route.useSearch();
  // The list of missing rates is on the line items tab, whatever the link says.
  const asked = search.tab ?? (search.missing ? "media" : "clients");
  // Bulk import, and the salaries behind the targets, are the super admin's alone.
  const tab: LibraryTab = superAdmin ? asked : asked === "import" ? "machines" : asked === "csm-targets" ? "users" : asked;
  const section = sectionOf(tab);
  const go = (t: LibraryTab) => navigate({ search: { tab: t === "clients" ? undefined : t }, replace: true });
  const [importing, setImporting] = useState(false);
  // An import opened from Drafts shows its dialog by itself.
  const savedFix = useSavedFix("MASTERS");
  useEffect(() => {
    if (savedFix) setImporting(true);
  }, [savedFix]);
  // Drafts remembers this page's address but not the tab a sheet was uploaded on.
  const staffFix = !!useSavedFix("STAFF");
  const loginsFix = !!useSavedFix("CLIENT_LOGINS");
  const ordersFix = !!useSavedFix("ORDERS");
  const fixTab: LibraryTab | null = staffFix ? "users" : loginsFix ? "client-logins" : ordersFix ? "import" : null;
  useEffect(() => {
    if (fixTab) void navigate({ search: { tab: fixTab }, hash: true, replace: true });
  }, [fixTab, navigate]);

  // Every tab's list starts loading with the page, so switching tabs is instant.
  useEffect(() => {
    for (const kind of ["CLIENT", "MEDIA", "LOCATION"] as const) void qc.prefetchQuery(entriesQuery(kind));
    // On leaving, mark the other screens' copies of these lists stale: the job form's areas
    // (["masters"]) and the order forms' pickers (["master-pick"]) cache for minutes, and a
    // name just added, renamed or archived here should show there straight away.
    return () => {
      void qc.invalidateQueries({ queryKey: ["masters"] });
      void qc.invalidateQueries({ queryKey: ["master-pick"] });
    };
  }, [qc]);
  const { data: requests } = useQuery(requestsQuery);
  const { data: banks } = useQuery(banksQuery);
  const { data: locations } = useQuery(entriesQuery("LOCATION"));
  const review = (locations?.entries ?? []).filter((e) => e.is_active && e.needs_confirmation).length;

  const download = useMutation({
    mutationFn: (which: "template" | "export") => (which === "template" ? downloadMasterTemplate() : downloadMasterExport()),
    onError: (err) => toast.error(errorText(err, "Could not download the file")),
  });
  /** What waits on the Admin under each tab. */
  const waiting: Partial<Record<LibraryTab, { n: number; tone?: "warning" }>> = {
    locations: { n: review, tone: "warning" },
    banks: { n: (banks ?? []).filter((b) => b.status === "PENDING").length, tone: "warning" },
    requests: { n: requests?.pending ?? 0 },
  };
  const sectionCounts = Object.fromEntries(
    LIBRARY_SECTIONS.map((s) => [s.key, s.tabs.reduce((n, t) => n + (waiting[t]?.n ?? 0), 0) || undefined]),
  );
  const busy = (which: "template" | "export") => download.isPending && download.variables === which;

  return (
    <>
      <PageHeader
        title="Master Library"
        description="Names that order forms pick from, and everything the Admin sets up: users, logins, vehicles, credit cards, machines and banks."
        crumbs={CRUMBS}
        actions={
          section.key === "names" && tab !== "rate-cards" && <>
            <Button variant="outline" className="rounded-xl" onClick={() => download.mutate("template")} disabled={busy("template")}>
              {busy("template") ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <FileDown className="mr-1.5 h-4 w-4" />}
              Template
            </Button>
            <Button variant="outline" className="rounded-xl" onClick={() => download.mutate("export")} disabled={busy("export")}>
              {busy("export") ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Download className="mr-1.5 h-4 w-4" />}
              Export all
            </Button>
            <Button className="rounded-xl" onClick={() => setImporting(true)}>
              <Upload className="mr-1.5 h-4 w-4" /> Import
            </Button>
          </>
        }
      />

      <ViewTabs
        label="Master Library sections"
        className="mb-3"
        views={LIBRARY_SECTIONS.map((s) => ({ key: s.key, label: s.label }))}
        value={section.key}
        counts={sectionCounts}
        onChange={(key) => go(LIBRARY_SECTIONS.find((s) => s.key === key)!.tabs[0])}
      />
      <Tabs value={tab} onValueChange={(v) => go(v as LibraryTab)}>
        <TabsList className="mb-3">
          {section.tabs
            .filter((t) => superAdmin || (t !== "import" && t !== "csm-targets"))
            .map((t) => (
              <TabsTrigger key={t} value={t}>
                {TAB_LABELS[t]}
                {waiting[t] && <CountBubble n={waiting[t].n} tone={waiting[t].tone} />}
              </TabsTrigger>
            ))}
        </TabsList>
        <TabsContent value="clients"><MasterListTab kind="CLIENT" /></TabsContent>
        <TabsContent value="cash-customers"><CashCustomersTab /></TabsContent>
        <TabsContent value="media"><MasterListTab kind="MEDIA" missing={search.missing} onMissing={(missing) => navigate({ search: { tab: "media", missing } })} /></TabsContent>
        <PageTab value="rate-cards"><RateCardPage mode="admin" /></PageTab>
        <TabsContent value="locations"><MasterListTab kind="LOCATION" /></TabsContent>
        <TabsContent value="requests"><RequestsTab /></TabsContent>
        <TabsContent value="duplicates"><DuplicatesTab /></TabsContent>
        <TabsContent value="permission"><PermissionTab canEdit={superAdmin} /></TabsContent>
        <PageTab value="users"><UsersPage /></PageTab>
        <PageTab value="client-logins"><ClientLoginsPage /></PageTab>
        <PageTab value="field-staff"><FieldStaffPage /></PageTab>
        <PageTab value="csm-codes"><CsmCodesTab /></PageTab>
        {superAdmin && <PageTab value="csm-targets"><TargetSetup /></PageTab>}
        <PageTab value="vehicles"><VehiclesTab /></PageTab>
        <PageTab value="cards"><FuelCardsPanel /></PageTab>
        <TabsContent value="machines">
          <MachineSetupPage heading={false} canEditMasters={superAdmin} canEditOperators={superAdmin} />
        </TabsContent>
        <TabsContent value="banks"><BanksPanel admin /></TabsContent>
        <TabsContent value="holidays"><HolidaysTab /></TabsContent>
        <TabsContent value="branches"><BranchesTab canEdit={superAdmin} /></TabsContent>
        <PageTab value="import"><ImportPage /></PageTab>
      </Tabs>

      <ImportDialog open={importing} saved={savedFix} onClose={() => setImporting(false)} />
    </>
  );
}

/** A tab whose code loads when it is opened, without the page heading it had of its own. */
function PageTab({ value, children }: { value: LibraryTab; children: ReactNode }) {
  return (
    <TabsContent value={value}>
      <Suspense fallback={<LoadingState />}>
        <EmbeddedPage>{children}</EmbeddedPage>
      </Suspense>
    </TabsContent>
  );
}
