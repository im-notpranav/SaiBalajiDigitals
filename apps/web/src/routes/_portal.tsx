import { LoadingLine } from "@/components/layout/LoadingLine";
import { FocusTarget } from "@/components/notifications/FocusTarget";
import { createFileRoute, Outlet, useNavigate, useLocation } from "@tanstack/react-router";
import { useEffect } from "react";
import { FieldTabBar, PreloadNavPages, Sidebar, isFieldRole } from "@/components/layout/Sidebar";
import { cn } from "@/lib/utils";
import { TopHeader } from "@/components/layout/TopHeader";
import { CoveringBanner } from "@/components/csm/Leaves";
import { OneBranchBanner } from "@/components/layout/BranchPicker";
import { OldFyBanner } from "@/components/layout/FyPicker";
import { NewVersion } from "@/components/layout/NewVersion";
import { BrandLoader } from "@/components/brand/BrandLoader";
import { PushBanner, PushBridge } from "@/components/notifications/PushAlerts";
import { focusPage, useKeyboardNav } from "@/hooks/useKeyboardNav";
import { useShortcuts } from "@/hooks/useShortcuts";
import { KeyboardHelp } from "@/components/layout/KeyboardHelp";
import { watchTables } from "@/lib/fit-tables";
import { ChatDock } from "@/components/chat/ChatDock";
import { rememberWork, useRoomForDock } from "@/lib/chat-dock";
import { isOverseer, useAuth, type UserRole, roleHome } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal")({
  component: PortalLayout,
});

/** Admin pages the Production Manager is sent away from, to their dashboard. */
const PRODUCTION_MANAGER_BLOCKED = new Set([
  "targets",
  "csm-attendance",
  "leads",
  "client-requests",
  "complaints",
  "drafts",
  "csm-orders",
  "rate-cards",
  "overdue",
  "overdue-bills",
  "loss-report",
  "reports",
  "audit",
  "lump-sum",
  "payments",
  "users",
  "settings",
  "import",
  "master-library",
  "machines",
  "whatsapp",
  "order-blocks",
  "change-requests",
  "edit-order",
  "recces",
  "installations",
]);

/** Admin set-up pages the Operations Head is sent away from (C6), and the order editor. */
const OPS_HEAD_BLOCKED = new Set(["settings", "import", "master-library", "machines", "whatsapp", "masters", "edit-order", "complaints"]);

/** About the whole company, or for approving, so not a Branch Manager's. */
const BRANCH_MANAGER_BLOCKED = new Set(["audit", "approvals", "users"]);

function PortalLayout() {
  const { user, isLoading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  useKeyboardNav();
  useShortcuts();
  useEffect(() => watchTables(), []);
  const wide = useRoomForDock();
  useEffect(() => {
    if (location.pathname !== "/chat" && location.pathname !== "/login") rememberWork(location.href);
  }, [location.pathname, location.href]);

  useEffect(() => {
    // On a reload the store starts empty; wait for /auth/me before deciding.
    if (isLoading) return;
    if (!user) {
      // The layout stays mounted while /login loads and sees that location too;
      // don't wrap the redirect inside another one.
      if (location.pathname === "/login") return;
      navigate({
        to: "/login",
        search: { redirect: location.href },
        replace: true,
      });
      return;
    }
    // enforce role prefix — a path section may be shared by more than one role
    // (the admin portal is also the Operation Manager's, read-only).
    const seg = location.pathname.split("/")[1];
    const pathRoleMap: Record<string, UserRole[]> = {
      employee: ["CSM"],
      production: ["PRODUCTION"],
      accountant: ["ACCOUNTS"],
      admin: ["ADMIN", "OPERATION_MANAGER", "OPERATIONS_HEAD", "BRANCH_MANAGER"],
      petty: ["PETTY_CASH_EXECUTIVE"],
      inventory: ["INVENTORY_EXECUTIVE"],
      // The books of those two, to look at (owner, 2027-01-02).
      "petty-cash": ["ADMIN", "COST_CONTROL_MANAGER", "ACCOUNTS"],
      stock: ["ADMIN", "COST_CONTROL_MANAGER", "ACCOUNTS"],
      "prod-manager": ["PRODUCTION_MANAGER"],
      "cost-control": ["COST_CONTROL_MANAGER"],
      designer: ["DESIGNER"],
      telecaller: ["TELECALLER"],
      field: ["PASTER", "HELPER", "DRIVER"],
      client: ["CLIENT"],
      // Payroll (owner, 2026-12-30): one page each for the roles that share it.
      payroll: ["ADMIN", "COST_CONTROL_MANAGER", "ACCOUNTS"],
      "my-pay": (Object.keys(roleHome) as UserRole[]).filter((r) => r !== "CLIENT"),
    };
    const allowedRoles = seg ? pathRoleMap[seg] : undefined;

    if (allowedRoles && !allowedRoles.includes(user.role)) {
      navigate({ to: roleHome[user.role], replace: true });
      return;
    }
    // The Production Manager shares the admin portal but not its money or set-up pages (D2):
    // their dashboard, the tracker, orders and Work Allocation only. The API refuses the rest too.
    if (seg === "admin" && user.role === "OPERATION_MANAGER") {
      const page = location.pathname.split("/")[2] ?? "";
      if (!page || PRODUCTION_MANAGER_BLOCKED.has(page)) navigate({ to: roleHome[user.role], replace: true });
    }
    // The Operations Head sees every admin page except set-up, where only the users list is theirs (C6).
    if (seg === "admin" && isOverseer(user.role)) {
      const page = location.pathname.split("/")[2] ?? "";
      if (!page || OPS_HEAD_BLOCKED.has(page) || (user.role === "BRANCH_MANAGER" && BRANCH_MANAGER_BLOCKED.has(page))) navigate({ to: roleHome[user.role], replace: true });
    }
  }, [user, isLoading, location.pathname, location.href, navigate]);

  if (isLoading && !user) return <BrandLoader label="Signing you in" />;
  if (!user) return null;
  const field = isFieldRole(user.role);
  // Sheet View gets the whole width and height under the header: a sheet needs the room. The
  // layout is locked to the screen there, so the page itself never scrolls: only the sheet (and
  // the sidebar menu, inside itself) do. Elsewhere the page scrolls as usual.
  const sheet = location.pathname === "/sheet" || location.pathname.endsWith("/sheet");

  // Chat fills the screen the same way, edge to edge on a phone. While a conversation is open
  // there, the tab bar makes room for the message box. --app-h is the height above a phone's
  // keyboard (components/chat/ChatPage.tsx).
  const chat = location.pathname === "/chat";
  const full = sheet || chat;
  // Chat over the whole window. A phone has no button for it: chat fills the screen there already.
  const alone = chat && wide && !!(location.search as { full?: boolean }).full;
  const talking = chat && !!(location.search as { room?: number }).room;

  return (
    <div
      className={cn(
        "flex bg-background dark:bg-transparent",
        chat ? "h-[var(--app-h,100dvh)] overflow-hidden overscroll-none" : sheet ? "h-dvh overflow-hidden overscroll-none" : "min-h-screen",
      )}
    >
      {/* The first Tab of a fresh page: past the whole menu in one press. */}
      <button
        type="button"
        onClick={focusPage}
        className="sr-only z-[60] rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:px-4 focus:py-2"
      >
        Skip the menu
      </button>
      {!alone && <Sidebar role={user.role} />}
      <PreloadNavPages role={user.role} />
      <PushBridge />
      <LoadingLine />
      <KeyboardHelp />
      <NewVersion />
      <div className={cn("flex min-w-0 flex-1 flex-col", full && "min-h-0")}>
        {!alone && <TopHeader />}
        {/* The window scrolls these pages, so main must not be a scroll box: one would stop
            sticky bars inside (Approve/Reject, page tabs) from sticking. Clip only stops a wide
            table pushing the whole page sideways on a phone. */}
        {/* Takes the focus on a new page (hooks/useShortcuts.ts), so Tab starts here. */}
        <main id="page" tabIndex={-1} className={cn("flex-1 outline-none", full ? "min-h-0 overflow-hidden" : "min-w-0 overflow-x-clip")}>
          {/* No page transition: people switch pages all day, and it only delayed each one. */}
          <div
            className={cn(
              full
                ? cn("flex h-full w-full flex-col", !alone && "sm:p-3 lg:p-4", sheet && "p-2")
                : "mx-auto w-full max-w-7xl p-4 sm:p-6 2xl:max-w-[96rem] 2xl:p-8",
              // Room for the bottom tab bar (4rem plus the home-indicator inset).
              field &&
                !talking &&
                (full
                  ? "pb-[calc(4.5rem+env(safe-area-inset-bottom))] lg:pb-4"
                  : "pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-8"),
            )}
          >
            {!full && <PushBanner placement="app" />}
            {!field && !chat && <OldFyBanner />}
            {!field && !chat && <OneBranchBanner />}
            {!chat && !sheet && <CoveringBanner />}
            <FocusTarget />
            <Outlet />
          </div>
        </main>
      </div>
      {field && !talking && <FieldTabBar />}
      {!chat && <ChatDock user={user.id} raised={field} />}
    </div>
  );
}
