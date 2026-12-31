import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Download, FileDown, FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { EmbeddedPage, PageHeader } from "@/components/layout/PageHeader";
import { LoadingState, errorText } from "@/components/layout/PageStates";
import { PageIndex, PageSwitch } from "@/components/common/PageIndex";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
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
import { LIBRARY_INFO, libraryGroups } from "@/components/master-library/library-index";
import { isLibraryTab, type LibraryTab } from "@/components/master-library/tabs";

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

/** These say what they are for themselves, under the title. */
const OWN_ABOUT = new Set<LibraryTab>(["rate-cards", "users", "client-logins", "field-staff", "permission", "csm-targets", "branches", "import"]);
/** The three lists the Excel template and upload hold. */
const IN_EXCEL = new Set<LibraryTab>(["clients", "media", "locations"]);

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

/**
 * The admin's official names: clients (with codes), media and locations, plus the machines
 * they are made on (moved here from the Production menu, 2026-12-25). Order forms pick from
 * these, so spellings stay the same everywhere. Users, logins, vehicles, credit cards and bulk
 * import moved in from the menu on 2026-12-27 (owner). It opens on a list of its parts (owner,
 * 2026-12-31). Admin only.
 */
function MasterLibraryPage() {
  const { user } = useAuth();
  if (user?.role !== "ADMIN") {
    return <PageHeader title="Master Library" description="Managed by the Admin." />;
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
  const asked = search.tab ?? (search.missing ? "media" : undefined);
  // Bulk import, and the salaries behind the targets, are the super admin's alone.
  const tab: LibraryTab | undefined = superAdmin ? asked : asked === "import" ? "machines" : asked === "csm-targets" ? "users" : asked;
  const go = (t: LibraryTab) => navigate({ search: { tab: t } });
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
  /** What waits on the Admin in each part. */
  const groups = libraryGroups((t) => superAdmin || (t !== "import" && t !== "csm-targets"), {
    locations: review,
    banks: (banks ?? []).filter((b) => b.status === "PENDING").length,
    requests: requests?.pending ?? 0,
  });

  return (
    <>
      <PageHeader
        title={tab ? LIBRARY_INFO[tab].label : "Master Library"}
        description={!tab ? "The names, people and set-up the whole app uses." : OWN_ABOUT.has(tab) ? undefined : LIBRARY_INFO[tab].about}
        crumbs={tab ? [{ label: "Master Library", to: "/admin/master-library" }, { label: LIBRARY_INFO[tab].label }] : []}
        actions={
          <>
            {tab && <PageSwitch label="Open another part of Master Library" groups={groups} value={tab} onChange={go} />}
            {(!tab || IN_EXCEL.has(tab)) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="rounded-xl" disabled={download.isPending}>
                    {download.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <FileSpreadsheet aria-hidden />} Excel <ChevronDown aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuItem onSelect={() => setImporting(true)}>
                    <Upload aria-hidden /> Upload a filled sheet
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => download.mutate("template")}>
                    <FileDown aria-hidden /> Download a blank sheet
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => download.mutate("export")}>
                    <Download aria-hidden /> Download all names
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
      />

      {!tab && <PageIndex groups={groups} searchOf={(key) => ({ tab: key })} />}
      {tab === "clients" && <MasterListTab key="clients" kind="CLIENT" />}
      {tab === "cash-customers" && <CashCustomersTab />}
      {tab === "media" && <MasterListTab key="media" kind="MEDIA" missing={search.missing} onMissing={(missing) => navigate({ search: { tab: "media", missing } })} />}
      {tab === "rate-cards" && <PageTab><RateCardPage mode="admin" /></PageTab>}
      {tab === "locations" && <MasterListTab key="locations" kind="LOCATION" />}
      {tab === "requests" && <RequestsTab />}
      {tab === "duplicates" && <DuplicatesTab />}
      {tab === "permission" && <PermissionTab canEdit={superAdmin} />}
      {tab === "users" && <PageTab><UsersPage /></PageTab>}
      {tab === "client-logins" && <PageTab><ClientLoginsPage /></PageTab>}
      {tab === "field-staff" && <PageTab><FieldStaffPage /></PageTab>}
      {tab === "csm-codes" && <PageTab><CsmCodesTab /></PageTab>}
      {superAdmin && tab === "csm-targets" && <PageTab><TargetSetup /></PageTab>}
      {tab === "vehicles" && <PageTab><VehiclesTab /></PageTab>}
      {tab === "cards" && <PageTab><FuelCardsPanel /></PageTab>}
      {tab === "machines" && <MachineSetupPage heading={false} canEditMasters={superAdmin} canEditOperators={superAdmin} />}
      {tab === "banks" && <BanksPanel admin />}
      {tab === "holidays" && <HolidaysTab />}
      {tab === "branches" && <BranchesTab canEdit={superAdmin} />}
      {tab === "import" && <PageTab><ImportPage /></PageTab>}

      <ImportDialog open={importing} saved={savedFix} onClose={() => setImporting(false)} />
    </>
  );
}

/** A tab whose code loads when it is opened, without the page heading it had of its own. */
function PageTab({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<LoadingState />}>
      <EmbeddedPage>{children}</EmbeddedPage>
    </Suspense>
  );
}
