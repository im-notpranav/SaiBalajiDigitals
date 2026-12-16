import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { useEffect, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { ChevronDown, LogOut, Menu, FileSignature } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  LayoutDashboard,
  PlusCircle,
  ClipboardList,
  Bell,
  UserCircle,
  Workflow,
  MessageSquare,
  MessageCircle,
  Wallet,
  Receipt,
  AlarmClock,
  FileBarChart2,
  Users,
  ShieldCheck,
  Eye,
  Settings,
  Boxes,
  Upload,
  HardHat,
  MapPinned,
  CalendarRange,
  CalendarOff,
  Clock,
  LayoutGrid,
  Truck,
  FileSpreadsheet,
  Library,
  Map as MapIcon,
  GitPullRequestArrow,
  Tags,
  Cog,
  Lock,
  NotebookPen,
  IndianRupee,
  Factory,
  Route as RouteIcon,
  ScanSearch,
  KeyRound,
} from "lucide-react";
import { fetchChangeQueueCount } from "@/api/changeRequests";
import { fetchRateCardCount } from "@/api/rateCards";
import { fetchBlockExceptionCount } from "@/api/orderBlocks";
import { type UserRole, seesAsAdmin, useAuth } from "@/lib/auth-store";
import { cn } from "@/lib/utils";
import { BrandLockup } from "@/components/brand/Logo";
import { fetchMyNotifications } from "@/api/notifications";
import { AllocationSwitch } from "./AllocationSwitch";
import { WasMark, type WasKind } from "@/components/brand/WasMark";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shown as the coloured OMS-WAS / GS-WAS mark instead of plain text. */
  was?: WasKind;
  /** The module the item sits under (admin portal, and the CSM's Work Allocation); items
   *  without one are listed plainly. */
  group?: NavGroup;
}

/**
 * The admin portal is four modules: the dashboard, the order system (orders, their reports
 * and the automation around them), work allocation, and payment requests.
 */
type NavGroup = "Automated System" | "Work Allocation" | "Payment Request";

const DASHBOARD: NavItem[] = [
  { to: "/admin/dashboard", label: "Dashboard", icon: LayoutDashboard },
];

const ORDER_SYSTEM: NavItem[] = (
  [
    { to: "/admin/orders", label: "Orders", icon: Boxes },
    { to: "/admin/tracker", label: "Production Tracker", icon: Factory },
    { to: "/admin/rate-cards", label: "Rate Cards", icon: Tags },
    { to: "/admin/lump-sum", label: "Lump-Sum Orders", icon: IndianRupee },
    { to: "/admin/overdue", label: "Overdue Orders", icon: AlarmClock },
    { to: "/admin/loss-report", label: "Loss Report", icon: FileBarChart2 },
    { to: "/admin/reports", label: "Reports", icon: FileBarChart2 },
    { to: "/admin/audit", label: "Audit Logs", icon: ShieldCheck },
  ] as NavItem[]
).map((i) => ({ ...i, group: "Automated System" as const }));

const WORK_ALLOCATION: NavItem[] = (
  [
    { to: "/admin/grid", label: "Weekly Grid", icon: CalendarRange },
    { to: "/admin/board", label: "Daily Board", icon: LayoutGrid },
    { to: "/admin/zones", label: "Zone Board", icon: MapIcon },
    { to: "/admin/sheet", label: "GS-WAS", icon: FileSpreadsheet, was: "GS" },
    { to: "/admin/jobs", label: "Field Jobs", icon: Truck },
    { to: "/admin/route-plan", label: "Route Plan", icon: RouteIcon },
    { to: "/admin/leave", label: "Leave", icon: CalendarOff },
    { to: "/admin/overtime", label: "Overtime", icon: Clock },
    { to: "/admin/field-staff", label: "Field Staff", icon: HardHat },
    { to: "/admin/masters", label: "Allocation Masters", icon: MapPinned },
  ] as NavItem[]
).map((i) => ({ ...i, group: "Work Allocation" as const }));

const FIELD_NAV: NavItem[] = [
  { to: "/field/dashboard", label: "My Work", icon: ClipboardList },
  { to: "/field/grid", label: "Weekly Grid", icon: CalendarRange },
  { to: "/sheet", label: "GS-WAS", icon: FileSpreadsheet, was: "GS" },
  { to: "/field/leave", label: "Leave & Overtime", icon: CalendarOff },
  { to: "/field/payments", label: "Payments", icon: Wallet },
  { to: "/day-sheet", label: "Day Sheet", icon: NotebookPen },
  { to: "/field/notifications", label: "Notifications", icon: Bell },
  { to: "/profile", label: "Profile", icon: UserCircle },
];

/** Only pasters do recces (owner, 2026-12-12). */
const PASTER_NAV: NavItem[] = [
  FIELD_NAV[0],
  { to: "/field/recce", label: "Recce", icon: ScanSearch },
  ...FIELD_NAV.slice(1),
];

/**
 * The phone tab bar's five items, with shorter labels to share one row. The Weekly Grid is not
 * one of them: it is in the menu, and the OMS-WAS shortcut at its top.
 */
const FIELD_TAB_LABELS: Record<string, string> = {
  "/field/dashboard": "Work",
  "/field/recce": "Recce",
  "/field/leave": "Leave",
  "/field/payments": "Payments",
  "/field/notifications": "Alerts",
  "/profile": "Profile",
};

const FIELD_TABS = FIELD_NAV.filter((i) => i.to in FIELD_TAB_LABELS);
/** A paster's bar has Recce in place of Leave, which stays in the menu (owner, 2026-12-12). */
const PASTER_TABS = PASTER_NAV.filter((i) => i.to in FIELD_TAB_LABELS && i.to !== "/field/leave");

const FIELD_ROLES: UserRole[] = ["PASTER", "HELPER", "DRIVER"];
export const isFieldRole = (role: UserRole) => FIELD_ROLES.includes(role);

const NAV: Record<UserRole, NavItem[]> = {
  CSM: [
    { to: "/employee/dashboard", label: "Dashboard", icon: LayoutDashboard },
    { to: "/employee/new-order", label: "New Order", icon: PlusCircle },
    { to: "/employee/upload-orders", label: "Bulk Upload", icon: Upload },
    { to: "/employee/orders", label: "My Orders", icon: ClipboardList },
    { to: "/employee/rate-cards", label: "Rate Cards", icon: Tags },
    { to: "/employee/lump-sum", label: "Lump-Sum Orders", icon: IndianRupee },
    { to: "/employee/recces", label: "Recces", icon: ScanSearch },
    { to: "/employee/quotations", label: "Quotations", icon: FileSignature },
    { to: "/day-sheet", label: "Day Sheet", icon: NotebookPen },
    { to: "/employee/grid", label: "Weekly Grid", icon: CalendarRange, group: "Work Allocation" },
    { to: "/employee/board", label: "Daily Board", icon: LayoutGrid, group: "Work Allocation" },
    {
      to: "/employee/sheet",
      label: "GS-WAS",
      icon: FileSpreadsheet,
      was: "GS",
      group: "Work Allocation",
    },
    { to: "/employee/jobs", label: "Field Jobs", icon: Truck, group: "Work Allocation" },
    { to: "/employee/payments", label: "Payment Requests", icon: Wallet },
    { to: "/employee/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  PRODUCTION: [
    { to: "/production/dashboard", label: "Dashboard", icon: LayoutDashboard },
    { to: "/production/queue", label: "Queue", icon: Workflow },
    { to: "/production/report", label: "My Report", icon: FileBarChart2 },
    { to: "/production/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  ACCOUNTS: [
    { to: "/accountant/dashboard", label: "Dashboard", icon: LayoutDashboard },
    { to: "/accountant/billing", label: "Billing Queue", icon: Receipt },
    { to: "/accountant/overdue", label: "Overdue", icon: AlarmClock },
    { to: "/accountant/orders", label: "All Orders", icon: Boxes },
    { to: "/accountant/reports", label: "Financial Reports", icon: FileBarChart2 },
    { to: "/accountant/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  PRODUCTION_MANAGER: [
    { to: "/prod-manager/dashboard", label: "Dashboard", icon: LayoutDashboard },
    { to: "/prod-manager/assign", label: "Assign Work", icon: Workflow },
    { to: "/prod-manager/machines", label: "Machines", icon: Cog },
    { to: "/prod-manager/reports", label: "Reports", icon: FileBarChart2 },
    { to: "/sheet", label: "GS-WAS", icon: FileSpreadsheet, was: "GS" },
    { to: "/prod-manager/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  COST_CONTROL_MANAGER: [
    { to: "/cost-control/dashboard", label: "Dashboard", icon: Wallet },
    { to: "/cost-control/reports", label: "Reports", icon: FileBarChart2 },
    { to: "/sheet", label: "GS-WAS", icon: FileSpreadsheet, was: "GS" },
    { to: "/cost-control/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  // A client's own login (2026-12-16): their orders only.
  CLIENT: [
    { to: "/client/dashboard", label: "My Orders", icon: ClipboardList },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  PASTER: PASTER_NAV,
  HELPER: FIELD_NAV,
  DRIVER: FIELD_NAV,
  // The Production Manager (role key OPERATION_MANAGER) follows orders from production start to
  // installation and runs all of Work Allocation. No money pages: no rate cards, overdue, loss
  // report, reports or audit (role review D2, 2026-12-11). The orders list and order page come
  // without money figures for this role.
  OPERATION_MANAGER: [
    { to: "/admin/tracker", label: "Production Tracker", icon: Factory },
    { to: "/admin/orders", label: "Orders", icon: Boxes },
    ...WORK_ALLOCATION,
    { to: "/admin/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  // The Operations Head (change list 2026-12-12 C) sees every admin page, money included, except
  // set-up, where only the users list is theirs (C6). Nothing on these pages can be changed by them.
  OPERATIONS_HEAD: [
    { to: "/admin/overview", label: "Overview", icon: Eye },
    { to: "/admin/dashboard", label: "Admin Dashboard", icon: LayoutDashboard },
    ...ORDER_SYSTEM,
    {
      to: "/admin/change-requests",
      label: "Change Requests",
      icon: GitPullRequestArrow,
      group: "Automated System",
    },
    { to: "/admin/recces", label: "Recces", icon: ScanSearch, group: "Automated System" },
    {
      to: "/admin/quotations",
      label: "Quotations",
      icon: FileSignature,
      group: "Automated System",
    },
    { to: "/day-sheet", label: "Day Sheets", icon: NotebookPen, group: "Automated System" },
    { to: "/admin/order-blocks", label: "Order Blocks", icon: Lock, group: "Automated System" },
    { to: "/admin/users", label: "Users", icon: Users, group: "Automated System" },
    ...WORK_ALLOCATION.filter((i) => i.to !== "/admin/masters"),
    { to: "/admin/payments", label: "Payment Requests", icon: Wallet, group: "Payment Request" },
    { to: "/admin/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  ADMIN: [
    ...DASHBOARD,
    ...ORDER_SYSTEM,
    {
      to: "/admin/change-requests",
      label: "Change Requests",
      icon: GitPullRequestArrow,
      group: "Automated System",
    },
    { to: "/admin/recces", label: "Recces", icon: ScanSearch, group: "Automated System" },
    {
      to: "/admin/quotations",
      label: "Quotations",
      icon: FileSignature,
      group: "Automated System",
    },
    { to: "/day-sheet", label: "Day Sheets", icon: NotebookPen, group: "Automated System" },
    { to: "/admin/order-blocks", label: "Order Blocks", icon: Lock, group: "Automated System" },
    { to: "/admin/import", label: "Bulk Import", icon: Upload, group: "Automated System" },
    { to: "/admin/users", label: "Users", icon: Users, group: "Automated System" },
    {
      to: "/admin/client-logins",
      label: "Client Logins",
      icon: KeyRound,
      group: "Automated System",
    },
    {
      to: "/admin/master-library",
      label: "Master Library",
      icon: Library,
      group: "Automated System",
    },
    { to: "/admin/machines", label: "Machines", icon: Cog, group: "Automated System" },
    { to: "/admin/whatsapp", label: "WhatsApp", icon: MessageCircle, group: "Automated System" },
    { to: "/admin/settings", label: "Settings", icon: Settings, group: "Automated System" },
    ...WORK_ALLOCATION,
    { to: "/admin/payments", label: "Payment Requests", icon: Wallet, group: "Payment Request" },
    { to: "/admin/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
};

const roleLabels: Record<UserRole, string> = {
  CSM: "Client Service Manager",
  PRODUCTION: "Operator",
  ACCOUNTS: "Accountant Portal",
  ADMIN: "Administrator Portal",
  OPERATION_MANAGER: "Production Manager",
  OPERATIONS_HEAD: "Operations Head · View only",
  PRODUCTION_MANAGER: "Production Executive",
  COST_CONTROL_MANAGER: "Cost Control",
  PASTER: "Field Staff · Paster",
  HELPER: "Field Staff · Helper",
  DRIVER: "Field Staff · Driver",
  CLIENT: "Client",
};

/** The nav items this user actually gets. Bulk import is super-admin only. */
function useNavItems(role: UserRole) {
  const { user } = useAuth();
  return NAV[role].filter((i) => i.to !== "/admin/import" || user?.is_super_admin);
}

/**
 * Once the browser is idle, fetch the code of this person's other pages, so the first tap on each
 * opens at once. Phones have no hover to do it for them. Skipped when the phone asks to save data.
 */
export function PreloadNavPages({ role }: { role: UserRole }) {
  const router = useRouter();
  const items = useNavItems(role);
  const paths = items.map((i) => i.to).join();

  useEffect(() => {
    if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const preload = () =>
      paths.split(",").forEach((to) => void router.preloadRoute({ to } as never).catch(() => {}));
    if (!("requestIdleCallback" in window)) {
      const timer = setTimeout(preload, 1500);
      return () => clearTimeout(timer);
    }
    const idle = requestIdleCallback(preload, { timeout: 3000 });
    return () => cancelIdleCallback(idle);
  }, [paths, router]);

  return null;
}

const isActive = (pathname: string, to: string) => pathname === to || pathname.startsWith(to + "/");

/** Runs of nav items: each module's items together, and the plain items between them. */
function sectionsOf(items: NavItem[]) {
  const sections: { group?: NavGroup; items: NavItem[] }[] = [];
  for (const item of items) {
    const last = sections[sections.length - 1];
    if (last && last.group === item.group) last.items.push(item);
    else sections.push({ group: item.group, items: [item] });
  }
  return sections;
}

/**
 * Which modules are open in the menu. The admin menu lists close to thirty pages, so each module
 * folds away. A first visit opens only the module of the page on screen; after that the person's
 * own choice is kept, per role, in this browser. Going to a page always opens its module.
 */
function useOpenGroups(role: UserRole, activeGroup: NavGroup | undefined) {
  const key = `sbd:nav-open:${role}`;
  const [open, setOpen] = useState<ReadonlySet<NavGroup>>(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved) return new Set(JSON.parse(saved) as NavGroup[]);
    } catch {
      /* Private mode or a damaged value: start from the page on screen. */
    }
    return new Set(activeGroup ? [activeGroup] : []);
  });

  useEffect(() => {
    if (activeGroup) setOpen((s) => (s.has(activeGroup) ? s : new Set(s).add(activeGroup)));
  }, [activeGroup]);

  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify([...open]));
    } catch {
      /* Not saved: the menu still works, it just won't remember. */
    }
  }, [key, open]);

  const toggle = (group: NavGroup) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });

  return [open, toggle] as const;
}

/**
 * The sidebar's contents, shared by the permanent desktop rail and the mobile drawer so
 * the two can never drift apart.
 *
 * `layoutGroup` scopes the sliding active-indicator: both copies are mounted at once
 * (the desktop rail is only hidden with CSS), and two elements sharing one layoutId
 * makes framer-motion animate between them.
 */
function SidebarBody({
  role,
  layoutGroup,
  onNavigate,
}: {
  role: UserRole;
  layoutGroup: string;
  onNavigate?: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const items = useNavItems(role);
  const home = items[0]!.to;
  // The admin's waiting Request Change asks, shown as a count on their nav item.
  const { data: changeCount } = useQuery({
    queryKey: ["change-requests", "count"],
    queryFn: fetchChangeQueueCount,
    enabled: seesAsAdmin(role),
    refetchInterval: 60_000,
  });
  const { data: rateCount } = useQuery({
    queryKey: ["rate-card-count"],
    queryFn: fetchRateCardCount,
    enabled: seesAsAdmin(role),
    refetchInterval: 60_000,
  });
  const { data: blockCount } = useQuery({
    queryKey: ["order-blocks", "count"],
    queryFn: fetchBlockExceptionCount,
    enabled: seesAsAdmin(role),
    refetchInterval: 60_000,
  });
  const waitingFor: Record<string, number> = {
    "/admin/order-blocks": blockCount?.pending ?? 0,
    "/admin/change-requests": changeCount?.pending ?? 0,
    "/admin/rate-cards": rateCount?.pending ?? 0,
  };

  const sections = sectionsOf(items);
  const activeGroup = items.find((i) => isActive(location.pathname, i.to))?.group;
  const [openGroups, toggleGroup] = useOpenGroups(role, activeGroup);

  const handleLogout = async () => {
    onNavigate?.();
    await logout();
    navigate({ to: "/login" });
  };

  const renderItem = (item: NavItem) => {
    const active = isActive(location.pathname, item.to);
    const Icon = item.icon;
    const waiting = waitingFor[item.to] ?? 0;
    return (
      <Link
        key={item.to}
        to={item.to}
        onClick={onNavigate}
        className={cn(
          // min-h-11 keeps every row at a comfortable touch target on a phone.
          "group relative flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-[color,background-color,border-color,box-shadow,opacity,transform]",
          active
            ? "bg-primary/10 text-primary shadow-sm dark:bg-transparent dark:text-foreground dark:shadow-none"
            : "text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
        )}
      >
        {active && (
          <motion.span
            layoutId={`${layoutGroup}-active`}
            className="nav-glide absolute inset-y-1.5 left-0 w-1 rounded-r-full bg-primary"
            transition={{ type: "spring", stiffness: 380, damping: 30 }}
          />
        )}
        <Icon className="h-[18px] w-[18px] shrink-0" />
        {item.was ? (
          <WasMark kind={item.was} muted={!active} />
        ) : (
          <span className="truncate">{item.label}</span>
        )}
        {waiting > 0 && (
          <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 text-[11px] font-bold text-white">
            {waiting > 99 ? "99+" : waiting}
            <span className="sr-only"> waiting</span>
          </span>
        )}
      </Link>
    );
  };

  return (
    <>
      <Link
        to={home}
        onClick={onNavigate}
        className="block shrink-0 border-b p-5 transition-colors hover:bg-sidebar-accent"
      >
        <BrandLockup logoSize={44} />
      </Link>
      <AllocationSwitch role={role} layoutGroup={layoutGroup} onNavigate={onNavigate} />
      <div className="shrink-0 px-5 pt-5 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
        {roleLabels[role]}
      </div>
      {/* Scrolls on its own so a long nav (admin has four modules) stays reachable on a
          short screen without pushing the sign-out block off the bottom. */}
      <nav className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
        {sections.map((section, s) => {
          // Notifications and Profile after the modules belong to none of them: a rule above.
          const ruled = !section.group && !!sections[s - 1]?.group;
          if (!section.group) {
            return (
              <div key={section.items[0]!.to} className="space-y-1">
                {ruled && <div className="mx-3 my-2 border-t" />}
                {section.items.map(renderItem)}
              </div>
            );
          }
          const group = section.group;
          const isOpen = openGroups.has(group);
          const waiting = section.items.reduce((n, i) => n + (waitingFor[i.to] ?? 0), 0);
          const id = `${layoutGroup}-${group.replace(/\s+/g, "-").toLowerCase()}`;
          return (
            <div key={group} className="pt-2">
              <button
                type="button"
                onClick={() => toggleGroup(group)}
                aria-expanded={isOpen}
                aria-controls={id}
                className="flex min-h-9 w-full items-center gap-2 rounded-lg px-3 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              >
                <span className="flex-1 truncate">{group}</span>
                {/* Folded away, a module still shows what is waiting inside it. */}
                {!isOpen && waiting > 0 && (
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 text-[11px] font-bold normal-case tracking-normal text-white">
                    {waiting > 99 ? "99+" : waiting}
                    <span className="sr-only"> waiting</span>
                  </span>
                )}
                <ChevronDown
                  aria-hidden
                  className={cn(
                    "h-4 w-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
                    !isOpen && "-rotate-90",
                  )}
                />
              </button>
              {/* 0fr to 1fr rows slide the module open and shut at its own height. */}
              <div
                id={id}
                inert={!isOpen}
                className={cn(
                  "grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none",
                  isOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
                )}
              >
                <div className="min-h-0 space-y-1 overflow-hidden pt-1">
                  {section.items.map(renderItem)}
                </div>
              </div>
            </div>
          );
        })}
      </nav>
      <div className="mt-auto shrink-0 border-t p-3">
        <div className="px-2 pb-2">
          <div className="truncate text-sm font-semibold">{user?.name}</div>
          <div className="truncate text-[11px] text-muted-foreground">@{user?.username}</div>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-destructive transition-[color,background-color,border-color,box-shadow,opacity,transform] hover:bg-destructive/10"
        >
          <LogOut className="h-[18px] w-[18px]" />
          Sign out
        </button>
      </div>
    </>
  );
}

/**
 * The permanent rail, from `lg` up. Below that the same nav lives in `MobileNav`. It stays put,
 * a screen tall, while the page scrolls past it, so the menu and Sign out are always in reach
 * and the menu scrolls on its own.
 */
export function Sidebar({ role }: { role: UserRole }) {
  return (
    <aside className="sticky top-0 hidden h-dvh w-72 shrink-0 flex-col self-start border-r bg-sidebar lg:flex">
      <SidebarBody role={role} layoutGroup="sidebar" />
    </aside>
  );
}

/**
 * Field staff work from a phone, so below `lg` their five destinations also sit in a bottom
 * tab bar within thumb reach — no menu to open to get to leave or payments.
 */
export function FieldTabBar() {
  const location = useLocation();
  const { user } = useAuth();
  const tabs = user?.role === "PASTER" ? PASTER_TABS : FIELD_TABS;
  const { data: notifications = [] } = useQuery({
    queryKey: ["notifications"],
    queryFn: fetchMyNotifications,
  });
  const unread = notifications.filter((n) => !n.read).length;
  return (
    <nav
      aria-label="Main"
      className="liquid-bar fixed inset-x-0 bottom-0 z-30 border-t bg-card/95 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur-xl lg:hidden"
    >
      <ul className="grid grid-cols-5">
        {tabs.map((item) => {
          const active =
            location.pathname === item.to || location.pathname.startsWith(item.to + "/");
          const Icon = item.icon;
          const badge = item.to === "/field/notifications" && unread > 0;
          return (
            <li key={item.to}>
              <Link
                to={item.to}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors [-webkit-tap-highlight-color:transparent]",
                  active ? "text-primary" : "text-muted-foreground active:text-foreground",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="field-tab-active"
                    className="tab-glide absolute inset-x-4 top-0 h-0.5 rounded-b-full bg-primary"
                    transition={{ type: "spring", stiffness: 380, damping: 30 }}
                  />
                )}
                <span className="relative">
                  <Icon className="h-5 w-5" />
                  {badge && (
                    <span className="absolute -right-2 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground">
                      {unread > 9 ? "9+" : unread}
                    </span>
                  )}
                </span>
                {FIELD_TAB_LABELS[item.to] ?? item.label}
                {badge && <span className="sr-only">, {unread} unread</span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The same navigation as a slide-in drawer, for phones and any desktop window too narrow
 * for the rail. Without this there is no navigation at all below `lg`.
 */
export function MobileNav({ role }: { role: UserRole }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();

  // Close on navigation, including a back/forward that did not come from a link click.
  useEffect(() => setOpen(false), [location.pathname]);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="-ml-1 shrink-0 rounded-xl lg:hidden"
          aria-label="Open navigation menu"
        >
          <Menu className="h-5 w-5" />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="left"
        className="flex w-[19rem] max-w-[85vw] flex-col gap-0 bg-sidebar p-0 pl-[env(safe-area-inset-left)]"
      >
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <SheetDescription className="sr-only">
          Links to every section of the {roleLabels[role]}.
        </SheetDescription>
        <SidebarBody role={role} layoutGroup="mobile-nav" onNavigate={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}
