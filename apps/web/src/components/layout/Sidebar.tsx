import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { ChevronDown, LogOut, Menu, FileSignature, Inbox, Search, X } from "lucide-react";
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
  Navigation,
  UserCheck,
  UserPlus,
  Contact,
  UserCircle,
  Workflow,
  Mail,
  MessageCircle,
  MessagesSquare,
  CalendarDays,
  Wallet,
  Landmark,
  Receipt,
  AlarmClock,
  FileBarChart2,
  FileClock,
  Users,
  ShieldCheck,
  Eye,
  Settings,
  Boxes,
  Upload,
  HardHat,
  Hammer,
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
  Loader,
  ReceiptText,
  Factory,
  Route as RouteIcon,
  ScanSearch,
  KeyRound,
  CreditCard,
  CornerDownRight,
  Fuel,
  CheckCircle2,
  Building2,
  MessageSquareWarning,
  Wrench,
  ListTodo,
  SlidersHorizontal,
  Target,
  FileMinus2,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import { fetchChangeQueueCount } from "@/api/changeRequests";
import { fetchRateCardCount } from "@/api/rateCards";
import { fetchBlockExceptionCount } from "@/api/orderBlocks";
import { fetchDailyBoard, todayIST } from "@/api/allocation";
import { fetchOverdueTaskCount } from "@/api/overdueTasks";
import { type UserRole, seesAsAdmin, useAuth } from "@/lib/auth-store";
import { cn } from "@/lib/utils";
import { useMyApprovals } from "@/api/approvals";
import { BrandLockup } from "@/components/brand/Logo";
import { fetchMyNotifications } from "@/api/notifications";
import { useUnreadChats } from "@/api/chat";
import { fetchTicketCounts } from "@/api/clientRequests";
import { recordNavUse, useNavPrefs } from "@/api/nav";
import { usePendingCount } from "@/api/pendingTasks";
import { matchFeatures, type NavMatch } from "./nav-search";
import { arrange } from "./nav-order";
import { CustomiseMenuDialog } from "./CustomiseMenu";
import { AllocationSwitch } from "./AllocationSwitch";
import { WasMark, type WasKind } from "@/components/brand/WasMark";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shown as the coloured BMS-WAS / GS-WAS mark instead of plain text. */
  was?: WasKind;
  /** The module the item sits under (admin portal, and the CSM's Work Allocation); items
   *  without one are listed plainly. */
  group?: NavGroup;
}

/**
 * The admin menu's modules (change list 2026-12-20 K). The old "Automated System" held some
 * twenty pages; they are now split by what the admin is doing, and a search box sits on top.
 */
type NavGroup = "Orders" | "Production" | "Work Allocation" | "Team" | "Money" | "Reports" | "Setup" | "More";

const DASHBOARD: NavItem[] = [
  { to: "/admin/dashboard", label: "Dashboard", icon: LayoutDashboard },
];

const inGroup = (group: NavGroup, items: NavItem[]): NavItem[] => items.map((i) => ({ ...i, group }));

/** Clients' complaints: in the menu of the Super Admin alone (owner, 2026-12-27). */
const COMPLAINTS = "/admin/complaints";

/** The same order as the CSM's menu: orders, lump-sum, recce, quotations, then the rest. */
const ORDERS_MODULE = inGroup("Orders", [
  { to: "/admin/orders", label: "Orders", icon: Boxes },
  { to: "/admin/completed", label: "Completed", icon: CheckCircle2 },
  { to: "/admin/lump-sum", label: "Lump-Sum Orders", icon: IndianRupee },
  { to: "/admin/recces", label: "Recce & Details", icon: ScanSearch },
  { to: "/admin/installations", label: "Installations", icon: Hammer },
  { to: "/admin/quotations", label: "Quotations", icon: FileSignature },
  { to: "/admin/change-requests", label: "Change Requests", icon: GitPullRequestArrow },
  { to: "/admin/order-blocks", label: "Order Blocks", icon: Lock },
  { to: "/admin/drafts", label: "Drafts", icon: FileClock },
  { to: "/admin/leads", label: "Leads", icon: Contact },
  { to: "/admin/client-requests", label: "Client Requests", icon: Wrench },
  { to: COMPLAINTS, label: "Client Complaints", icon: MessageSquareWarning },
  { to: "/day-sheet", label: "Day Sheets", icon: NotebookPen },
]);

const PRODUCTION_MODULE = inGroup("Production", [
  { to: "/admin/tracker", label: "Production Tracker", icon: Factory },
]);

const MONEY_MODULE = inGroup("Money", [
  { to: "/admin/rate-cards", label: "Rate Cards", icon: Tags },
  { to: "/admin/targets", label: "CSM Targets", icon: Target },
  { to: "/admin/overdue", label: "Overdue Orders", icon: AlarmClock },
  { to: "/admin/payments", label: "Payment Requests", icon: Wallet },
  { to: "/admin/general-expenses", label: "General Expenses", icon: Receipt },
  { to: "/admin/loss-report", label: "Loss Report", icon: FileBarChart2 },
]);

const REPORTS_MODULE = inGroup("Reports", [
  { to: "/admin/reports", label: "Reports", icon: FileBarChart2 },
  { to: "/admin/audit", label: "Audit Logs", icon: ShieldCheck },
]);

/**
 * Pages used rarely go here, out of the way. Users, client logins, field staff, vehicles, credit
 * cards and bulk import are tabs of Master Library (owner, 2026-12-27).
 */
const SETUP_MODULE = inGroup("Setup", [
  { to: "/admin/master-library", label: "Master Library", icon: Library },
  { to: "/admin/whatsapp", label: "WhatsApp", icon: MessageCircle },
  { to: "/admin/emails", label: "Emails", icon: Mail },
  { to: "/admin/settings", label: "Settings", icon: Settings },
]);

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
    { to: "/admin/attendance", label: "Attendance", icon: UserCheck },
    { to: "/admin/csm-attendance", label: "CSM Attendance", icon: UserCheck },
    { to: "/admin/live-map", label: "Live Map", icon: Navigation },
    { to: "/admin/field-staff", label: "Field Staff", icon: HardHat },
    { to: "/admin/fuel", label: "Fuel Refill", icon: Fuel },
    { to: "/admin/masters", label: "Allocation Masters", icon: MapPinned },
  ] as NavItem[]
).map((i) => ({ ...i, group: "Work Allocation" as const }));

/** Work Allocation pages by address, in the order given, for a role that groups them its own way. */
const allocationPages = (...paths: string[]): NavItem[] =>
  paths.map((to) => {
    const { group: _group, ...item } = WORK_ALLOCATION.find((i) => i.to === to)!;
    return item;
  });

const FIELD_NAV: NavItem[] = [
  { to: "/field/dashboard", label: "My Work", icon: ClipboardList },
  { to: "/field/completed", label: "Completed", icon: CheckCircle2 },
  { to: "/field/grid", label: "Weekly Grid", icon: CalendarRange },
  { to: "/sheet", label: "GS-WAS", icon: FileSpreadsheet, was: "GS" },
  { to: "/field/attendance", label: "Attendance", icon: Clock },
  { to: "/field/leave", label: "Leave & Overtime", icon: CalendarOff },
  { to: "/field/payments", label: "Payments", icon: Wallet },
  { to: "/day-sheet", label: "Day Sheet", icon: NotebookPen },
  { to: "/field/notifications", label: "Notifications", icon: Bell },
  { to: "/profile", label: "Profile", icon: UserCircle },
];

/**
 * Pasters do recces (owner, 2026-12-12), and Helpers work exactly as Pasters (2026-12-20): one
 * menu for both, only the role name differs.
 */
const PASTER_NAV: NavItem[] = [
  FIELD_NAV[0],
  { to: "/field/recce", label: "Recce & Details", icon: ScanSearch },
  { to: "/field/installations", label: "Installations", icon: Hammer },
  ...FIELD_NAV.slice(1),
];

/** A Driver has the same screens plus Fuel Refill (2026-12-20). */
const DRIVER_NAV: NavItem[] = [
  FIELD_NAV[0],
  { to: "/field/fuel", label: "Fuel Refill", icon: Fuel },
  ...FIELD_NAV.slice(1),
];

/**
 * The phone tab bar's five items, with shorter labels to share one row. The Weekly Grid is not
 * one of them: it is in the menu, and the BMS-WAS shortcut at its top.
 */
const FIELD_TAB_LABELS: Record<string, string> = {
  "/field/dashboard": "Work",
  "/field/recce": "Recce",
  "/field/fuel": "Fuel",
  "/field/leave": "Leave",
  "/field/payments": "Payments",
  "/field/notifications": "Alerts",
  "/profile": "Profile",
};

const FIELD_TABS = FIELD_NAV.filter((i) => i.to in FIELD_TAB_LABELS);
/** A paster's bar has Recce in place of Leave, which stays in the menu (owner, 2026-12-12). */
const PASTER_TABS = PASTER_NAV.filter((i) => i.to in FIELD_TAB_LABELS && i.to !== "/field/leave");
/** A driver's bar has Fuel Refill in place of Leave. */
const DRIVER_TABS = DRIVER_NAV.filter((i) => i.to in FIELD_TAB_LABELS && i.to !== "/field/leave");

const FIELD_ROLES: UserRole[] = ["PASTER", "HELPER", "DRIVER"];
export const isFieldRole = (role: UserRole) => FIELD_ROLES.includes(role);

const NAV: Record<UserRole, NavItem[]> = {
  CSM: [
    { to: "/employee/dashboard", label: "Dashboard", icon: LayoutDashboard },
    // The first seven in this order (owner, 2026-12-23).
    { to: "/employee/orders", label: "My Orders", icon: ClipboardList },
    { to: "/employee/new-order", label: "New Order", icon: PlusCircle },
    { to: "/employee/upload-orders", label: "Bulk Upload", icon: Upload },
    { to: "/employee/lump-sum", label: "Lump-Sum Orders", icon: IndianRupee },
    { to: "/employee/recces", label: "Recce & Details", icon: ScanSearch },
    { to: "/employee/installations", label: "Installations", icon: Hammer },
    { to: "/employee/quotations", label: "Quotations", icon: FileSignature },
    { to: "/employee/drafts", label: "Drafts", icon: FileClock },
    { to: "/employee/leads", label: "Leads", icon: Contact },
    { to: "/employee/client-requests", label: "Client Requests", icon: Wrench },
    { to: "/employee/completed", label: "Completed", icon: CheckCircle2 },
    { to: "/employee/clients", label: "My Clients", icon: Building2 },
    { to: "/employee/rate-cards", label: "Rate Cards", icon: Tags },
    // One order on another CSM's client, with their approval (2026-12-20).
    { to: "/employee/client-access", label: "Client Access", icon: KeyRound },
    { to: "/day-sheet", label: "Day Sheet", icon: NotebookPen },
    { to: "/employee/targets", label: "My Target", icon: Target },
    { to: "/employee/attendance", label: "My Attendance", icon: UserCheck },
    { to: "/employee/leave", label: "Leave", icon: CalendarOff },
    { to: "/employee/grid", label: "Weekly Grid", icon: CalendarRange, group: "Work Allocation" },
    { to: "/employee/board", label: "Daily Board", icon: LayoutGrid, group: "Work Allocation" },
    // The people on their own jobs only.
    { to: "/employee/live-map", label: "Live Map", icon: Navigation, group: "Work Allocation" },
    {
      to: "/employee/sheet",
      label: "GS-WAS",
      icon: FileSpreadsheet,
      was: "GS",
      group: "Work Allocation",
    },
    { to: "/employee/jobs", label: "Field Jobs", icon: Truck, group: "Work Allocation" },
    { to: "/employee/bill-requests", label: "Bill Requests", icon: Receipt },
    { to: "/employee/payments", label: "Payment Requests", icon: Wallet },
    { to: "/employee/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  PRODUCTION: [
    { to: "/production/dashboard", label: "Dashboard", icon: LayoutDashboard },
    { to: "/production/orders", label: "My Orders", icon: ClipboardList },
    { to: "/production/queue", label: "My Queue", icon: Workflow },
    { to: "/production/completed", label: "Completed", icon: CheckCircle2 },
    { to: "/production/report", label: "My Report", icon: FileBarChart2 },
    { to: "/day-sheet", label: "Day Sheet", icon: NotebookPen },
    { to: "/production/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  ACCOUNTS: [
    { to: "/accountant/dashboard", label: "Dashboard", icon: LayoutDashboard },
    // Work to bill, the bills raised (Overdue is a view there), and payments, which are
    // recorded on the order apart from its bills (named by the owner, 2026-12-22).
    { to: "/accountant/billing", label: "Pending Invoicing", icon: Receipt },
    { to: "/accountant/bills", label: "Receivables", icon: Wallet },
    { to: "/accountant/payments", label: "Payment Update", icon: IndianRupee },
    { to: "/accountant/credit-notes", label: "Credit Notes", icon: FileMinus2 },
    { to: "/accountant/orders", label: "All Orders", icon: Boxes },
    { to: "/accountant/completed", label: "Completed", icon: CheckCircle2 },
    { to: "/accountant/reports", label: "Financial Reports", icon: FileBarChart2 },
    { to: "/day-sheet", label: "Day Sheet", icon: NotebookPen },
    { to: "/accountant/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  PRODUCTION_MANAGER: [
    { to: "/prod-manager/dashboard", label: "Dashboard", icon: LayoutDashboard },
    { to: "/prod-manager/assign", label: "Assign Work", icon: Workflow },
    { to: "/prod-manager/completed", label: "Completed", icon: CheckCircle2 },
    { to: "/prod-manager/machines", label: "Machines", icon: Cog },
    { to: "/prod-manager/reports", label: "Reports", icon: FileBarChart2 },
    { to: "/day-sheet", label: "Day Sheet", icon: NotebookPen },
    { to: "/sheet", label: "GS-WAS", icon: FileSpreadsheet, was: "GS" },
    { to: "/prod-manager/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  COST_CONTROL_MANAGER: [
    { to: "/cost-control/dashboard", label: "Dashboard", icon: Wallet },
    { to: "/cost-control/requests/to-approve", label: "To Approve", icon: ClipboardList },
    { to: "/cost-control/requests/to-pay", label: "To Pay", icon: IndianRupee },
    { to: "/cost-control/requests/to-close", label: "To Close", icon: Lock },
    { to: "/cost-control/requests/overdue", label: "Overdue", icon: AlarmClock },
    { to: "/cost-control/requests/rejected", label: "Rejected", icon: X },
    { to: "/cost-control/requests/completed", label: "Completed", icon: CheckCircle2 },
    { to: "/cost-control/attendance", label: "Attendance", icon: UserCheck },
    { to: "/cost-control/csm-attendance", label: "CSM Attendance", icon: UserCheck },
    { to: "/cost-control/live-map", label: "Live Map", icon: Navigation },
    { to: "/cost-control/banks", label: "Banks", icon: Landmark },
    { to: "/cost-control/cards", label: "Credit Cards", icon: CreditCard },
    { to: "/cost-control/reports", label: "Reports", icon: FileBarChart2 },
    { to: "/day-sheet", label: "Day Sheet", icon: NotebookPen },
    { to: "/sheet", label: "GS-WAS", icon: FileSpreadsheet, was: "GS" },
    { to: "/cost-control/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  // Optional role (owner, 2026-12-22): puts the design files' location on each order.
  DESIGNER: [
    { to: "/designer/dashboard", label: "Dashboard", icon: LayoutDashboard },
    { to: "/designer/orders", label: "Orders", icon: Boxes },
    { to: "/designer/completed", label: "Completed", icon: CheckCircle2 },
    { to: "/day-sheet", label: "Day Sheet", icon: NotebookPen },
    { to: "/designer/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  // Adds enquiries and gives them to a CSM (owner, 2026-12-27).
  TELECALLER: [
    { to: "/telecaller/dashboard", label: "Dashboard", icon: LayoutDashboard },
    { to: "/telecaller/leads", label: "Leads", icon: Contact },
    { to: "/day-sheet", label: "Day Sheet", icon: NotebookPen },
    { to: "/telecaller/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  // A client's own login (2026-12-16): their orders and, from 2026-12-25, their own bills.
  CLIENT: [
    { to: "/client/dashboard", label: "Dashboard", icon: LayoutDashboard },
    // Owner, 2026-12-30: requests first, then the orders in two pages.
    { to: "/client/requests", label: "New Request", icon: Wrench },
    { to: "/client/pending", label: "Pending Orders", icon: Loader },
    { to: "/client/completed", label: "Completed Orders", icon: CheckCircle2 },
    { to: "/client/billing", label: "Billing", icon: ReceiptText },
    { to: "/client/payments", label: "Payments", icon: IndianRupee },
    { to: "/client/complaints", label: "Complaints", icon: MessageSquareWarning },
    { to: "/client/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  PASTER: PASTER_NAV,
  HELPER: PASTER_NAV,
  DRIVER: DRIVER_NAV,
  // The Production Manager (role key OPERATION_MANAGER) follows orders from production start to
  // installation and runs all of Work Allocation. No money pages: no rate cards, overdue, loss
  // report, reports or audit (role review D2, 2026-12-11). The orders list and order page come
  // without money figures for this role.
  OPERATION_MANAGER: [
    // Always in sight, in this order (owner, 2026-12-26). Three of them carry a count.
    ...DASHBOARD,
    ...allocationPages("/admin/grid", "/admin/board"),
    { to: "/admin/free-staff", label: "Free Pasters", icon: UserPlus },
    { to: "/admin/allocated-staff", label: "Allocated Pasters", icon: UserCheck },
    ...allocationPages("/admin/zones"),
    { to: "/admin/overdue-tasks", label: "Overdue Tasks", icon: AlarmClock },
    { to: "/admin/live-map", label: "Live Location", icon: Navigation },
    { to: "/admin/tracker", label: "Production Tracker", icon: Factory },
    ...inGroup("Orders", [
      { to: "/admin/orders", label: "Orders", icon: Boxes },
      { to: "/admin/completed", label: "Completed", icon: CheckCircle2 },
    ]),
    ...inGroup(
      "Work Allocation",
      allocationPages("/admin/sheet", "/admin/jobs", "/admin/route-plan"),
    ),
    // Attendance since 2026-12-27: this role enters missed logouts too.
    ...inGroup("Team", allocationPages("/admin/field-staff", "/admin/leave", "/admin/overtime", "/admin/attendance")),
    ...inGroup("More", [
      { to: "/admin/general-expenses", label: "General Expenses", icon: Receipt },
      ...allocationPages("/admin/fuel", "/admin/masters"),
      { to: "/day-sheet", label: "Day Sheets", icon: NotebookPen },
    ]),
    { to: "/admin/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  // The Operations Head (change list 2026-12-12 C) sees every admin page, money included, except
  // set-up, where only the users list is theirs (C6). Nothing on these pages can be changed by them.
  OPERATIONS_HEAD: [
    { to: "/admin/dashboard", label: "Admin Dashboard", icon: LayoutDashboard },
    { to: "/admin/approvals", label: "Approval Oversight", icon: Inbox },
    { to: "/admin/overview", label: "Overview", icon: Eye },
    // Every CSM's orders with their amounts (owner, 2026-12-26).
    { to: "/admin/csm-orders", label: "CSM Orders", icon: Users },
    ...ORDERS_MODULE,
    ...PRODUCTION_MODULE,
    ...WORK_ALLOCATION.filter((i) => i.to !== "/admin/masters"),
    ...MONEY_MODULE,
    ...REPORTS_MODULE,
    ...inGroup("Setup", [{ to: "/admin/users", label: "Users", icon: Users }]),
    { to: "/admin/notifications", label: "Notifications", icon: Bell },
    { to: "/profile", label: "Profile", icon: UserCircle },
  ],
  ADMIN: [
    ...DASHBOARD,
    // Every approval in one place, by kind (change list 2026-12-20 E).
    { to: "/admin/approvals", label: "Approvals", icon: Inbox },
    ...ORDERS_MODULE,
    ...PRODUCTION_MODULE,
    // Field staff and the allocation masters are in Master Library for the Admin.
    ...WORK_ALLOCATION.filter((i) => i.to !== "/admin/field-staff" && i.to !== "/admin/masters"),
    ...MONEY_MODULE,
    ...REPORTS_MODULE,
    ...SETUP_MODULE,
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
  OPERATIONS_HEAD: "Operations Head",
  PRODUCTION_MANAGER: "Production Executive",
  COST_CONTROL_MANAGER: "Cost Control",
  DESIGNER: "Designer",
  TELECALLER: "Telecaller",
  PASTER: "Field Staff · Paster",
  HELPER: "Field Staff · Helper",
  DRIVER: "Field Staff · Driver",
  CLIENT: "Client",
};

/** A role's modules as shortcuts for its dashboard: every page but the dashboard itself. */
export const shortcutsFor = (role: UserRole) => NAV[role].filter((i) => i.to !== COMPLAINTS && !i.to.endsWith("/dashboard"));

/** What this person may approve, and every request they sent (owner, 2026-12-29). The Admin has their own page. */
const MY_APPROVALS: NavItem = { to: "/my-approvals", label: "Approvals", icon: UserCheck };
/** What waits on them, for all staff (owner, 2026-12-29). */
const PENDING_TASKS: NavItem = { to: "/pending-tasks", label: "Pending Tasks", icon: ListTodo };

/** For all staff (owner, 2026-12-27). The Admin keeps the holidays in Master Library. */
const CHAT: NavItem = { to: "/chat", label: "Chat", icon: MessagesSquare };
const HOLIDAYS: NavItem = { to: "/holidays", label: "Holiday List", icon: CalendarDays };
const sharedPages = (role: UserRole) => (role === "CLIENT" ? [] : role === "ADMIN" ? [CHAT] : [CHAT, HOLIDAYS]);

/** The menu this person gets, in its usual order. */
function useUsualItems(role: UserRole) {
  const { user } = useAuth();
  const isSuper = !!user?.is_super_admin;
  // The audit log is about the whole company, so a Branch Head has no page for it.
  const branchHead = role === "OPERATIONS_HEAD" && !!user?.branch;
  return useMemo(() => {
    const [home, ...rest] = NAV[role].filter((i) => (i.to !== COMPLAINTS || isSuper) && (i.to !== "/admin/audit" || !branchHead));
    if (role === "CLIENT") return [home!, ...rest];
    const bell = rest.findIndex((i) => i.to.endsWith("/notifications"));
    // Near the top for the Operations Head, whose work it is; above Notifications for anyone else,
    // so the order of their own pages stays as it was.
    const top = role === "OPERATIONS_HEAD" ? [PENDING_TASKS, MY_APPROVALS] : [PENDING_TASKS];
    const low = role === "OPERATIONS_HEAD" || role === "ADMIN" ? [] : [MY_APPROVALS];
    return [home!, ...top, ...rest.slice(0, bell), ...sharedPages(role), ...low, ...rest.slice(bell)];
  }, [role, isSuper, branchHead]);
}

/** The same in the order the person chose, with their favourites and the pages they use most. */
function useNavItems(role: UserRole) {
  const usual = useUsualItems(role);
  const { data: prefs } = useNavPrefs(role);
  return useMemo(() => {
    const items = arrange(usual, prefs?.ordered ?? []);
    const starred = new Set(prefs?.favourites);
    const home = usual[0]!.to;
    const by = new Map(items.map((i) => [i.to, i]));
    const used = (prefs?.used ?? []).flatMap((to) => (to !== home && !starred.has(to) && by.get(to)) || []);
    return { items, home, favourites: items.filter((i) => starred.has(i.to)), used: used.slice(0, MOST_USED) };
  }, [usual, prefs]);
}
const MOST_USED = 5;

/** The window to star and move pages, opened from the menu and from the Profile page. */
export function CustomiseMenu({ role, open, onClose }: { role: UserRole; open: boolean; onClose: () => void }) {
  const pages = useUsualItems(role);
  const { data: prefs } = useNavPrefs(role);
  return <CustomiseMenuDialog role={role} pages={pages} prefs={prefs} open={open} onClose={onClose} />;
}

/**
 * Once the browser is idle, fetch the code of this person's other pages, so the first tap on each
 * opens at once. Phones have no hover to do it for them. Skipped when the phone asks to save data.
 * It also counts each page opened, for "Most Used and Recent": this is on screen once, the menu twice.
 */
export function PreloadNavPages({ role }: { role: UserRole }) {
  const router = useRouter();
  const { items, home } = useNavItems(role);
  const paths = items.map((i) => i.to).join();
  const pathname = useLocation({ select: (l) => l.pathname });
  const page = items.find((i) => isActive(pathname, i.to))?.to;

  // Once for each move to another page of the menu, however long they stay in it. The first page is
  // always on top, so it needs no counting.
  useEffect(() => {
    if (page && page !== home) recordNavUse(page);
  }, [page, home]);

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
  const { items, home, favourites, used } = useNavItems(role);
  const [customising, setCustomising] = useState(false);
  const { data: pendingTasks } = usePendingCount(role !== "CLIENT");
  const { data: mine } = useMyApprovals(role);
  const unreadChats = useUnreadChats(role);
  // The admin's waiting change requests, shown as a count on their nav item.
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
  // Everything waiting on the admin, for the Approvals item's badge.
  const { data: adminWaiting } = useQuery({
    queryKey: ["admin-waiting"],
    queryFn: () => apiFetch<{ waiting: { count: number }[] }>("/dashboard/admin-waiting"),
    enabled: role === "ADMIN",
    refetchInterval: 60_000,
  });
  const { data: tickets } = useQuery({
    queryKey: ["ticket-counts"],
    queryFn: fetchTicketCounts,
    enabled: role === "CSM" || role === "ADMIN",
    refetchInterval: 60_000,
  });
  // The Production Manager's counts beside their pages (owner, 2026-12-26), today's for the pasters.
  const isPm = role === "OPERATION_MANAGER";
  const today = todayIST();
  const { data: board } = useQuery({
    queryKey: ["work-jobs", "board", today],
    queryFn: () => fetchDailyBoard(today),
    enabled: isPm,
    refetchInterval: 60_000,
  });
  const { data: overdue } = useQuery({
    queryKey: ["overdue-tasks", "count"],
    queryFn: fetchOverdueTaskCount,
    enabled: isPm,
    refetchInterval: 60_000,
  });
  /** Plain figures, shown even at 0; `waitingFor` below is for what needs doing. */
  const counts: Record<string, number | undefined> = isPm
    ? {
        "/admin/free-staff": board?.counts.free_pasters,
        "/admin/allocated-staff": board?.busy.filter((p) => p.role === "PASTER").length,
      }
    : {};
  const waitingFor: Record<string, number> = {
    "/chat": unreadChats,
    "/pending-tasks": pendingTasks?.count ?? 0,
    "/my-approvals": mine?.total ?? 0,
    "/employee/client-requests": tickets?.requests ?? 0,
    "/admin/client-requests": tickets?.requests ?? 0,
    [COMPLAINTS]: tickets?.complaints ?? 0,
    "/admin/overdue-tasks": overdue?.count ?? 0,
    "/admin/approvals": (adminWaiting?.waiting ?? []).reduce((n, w) => n + w.count, 0),
    "/admin/order-blocks": blockCount?.pending ?? 0,
    "/admin/change-requests": changeCount?.pending ?? 0,
    "/admin/rate-cards": rateCount?.pending ?? 0,
  };

  const sections = sectionsOf(items);
  const activeGroup = items.find((i) => isActive(location.pathname, i.to))?.group;
  const [openGroups, toggleGroup] = useOpenGroups(role, activeGroup);

  // The search box (change list 2026-12-20 K): type "rate", press Enter. It finds pages, and tabs and
  // actions inside them, never records (owner, 2026-12-29). A client's short menu does without it.
  const searchable = role !== "CLIENT";
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    return items.filter((i) => {
      const text = `${i.label} ${i.group ?? ""}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [items, query]);
  const isSuper = !!user?.is_super_admin;
  const features = useMemo(() => matchFeatures(query, new Map(items.map((i) => [i.to, i.label])), role, isSuper), [items, query, role, isSuper]);

  const openHref = (href: string) => {
    setQuery("");
    navigate({ href });
    onNavigate?.();
  };
  // Ctrl+K (Cmd+K on a Mac) jumps to the search box. Both copies of the menu are mounted, so only
  // the one on screen answers.
  useEffect(() => {
    if (!searchable) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        const input = searchRef.current;
        if (!input || input.offsetParent === null) return;
        e.preventDefault();
        input.focus();
        input.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [searchable]);

  const handleLogout = async () => {
    onNavigate?.();
    await logout();
    navigate({ to: "/login" });
  };

  /** `onTop` is a copy above the usual menu: its marker does not slide, as the item's own one does. */
  const renderItem = (item: NavItem, onTop = false) => {
    const active = isActive(location.pathname, item.to);
    const Icon = item.icon;
    const waiting = waitingFor[item.to] ?? 0;
    const count = counts[item.to];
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
        {active && onTop && <span className="absolute inset-y-1.5 left-0 w-1 rounded-r-full bg-primary" />}
        {active && !onTop && (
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
        {count != null && (
          <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/15 px-1.5 text-[11px] font-bold tabular-nums text-primary">
            {count}
            <span className="sr-only"> today</span>
          </span>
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
        {/* Branch staff see which branch they are in (owner, 2026-12-29); head office has the picker. */}
        {user?.branch && <span className="mt-2 inline-block rounded-full bg-blue-500/15 px-2.5 py-0.5 text-xs font-semibold text-blue-700 dark:text-blue-300">{user.branch.name} branch</span>}
      </Link>
      <AllocationSwitch role={role} layoutGroup={layoutGroup} onNavigate={onNavigate} />
      <div className="flex shrink-0 items-center justify-between gap-2 pl-5 pr-3 pt-3 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
        {role === "OPERATIONS_HEAD" && user?.branch ? "Branch Head" : roleLabels[role]}
        <button
          type="button"
          onClick={() => setCustomising(true)}
          title="Customise Menu"
          aria-label="Customise Menu"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <CustomiseMenu role={role} open={customising} onClose={() => setCustomising(false)} />
      {/* Scrolls on its own so a long nav (admin has four modules) stays reachable on a
          short screen without pushing the sign-out block off the bottom. */}
      {searchable && (
        <div className="relative shrink-0 px-3 pt-3">
          <Search className="pointer-events-none absolute left-6 top-1/2 mt-1.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                e.currentTarget.blur();
              }
              if (e.key === "Enter") {
                const first = matches?.[0]?.to ?? features[0]?.href;
                if (!first) return;
                e.preventDefault();
                openHref(first);
              }
            }}
            placeholder="Search the menu"
            aria-label="Search pages, tabs and actions"
            className="h-10 w-full rounded-xl border bg-background pl-9 pr-14 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 [&::-webkit-search-cancel-button]:hidden"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear the search"
              className="absolute right-5 top-1/2 mt-1.5 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-5 top-1/2 mt-1.5 hidden -translate-y-1/2 rounded border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground lg:block">
              Ctrl K
            </kbd>
          )}
        </div>
      )}
      <nav className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
        {matches && (
          <div className="space-y-1">
            {matches.map((item) => (
              <div key={item.to} onClick={() => setQuery("")}>
                {renderItem(item)}
                {item.group && <p className="-mt-1 pb-1 pl-11 text-[11px] text-muted-foreground">{item.group}</p>}
              </div>
            ))}
            <Found title="Inside pages" rows={features} onOpen={openHref} />
            {!matches.length && !features.length && (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">Nothing matches &ldquo;{query.trim()}&rdquo;.</p>
            )}
          </div>
        )}
        {!matches &&
          ([["Favourites", favourites], ["Most Used and Recent", used]] as const).map(([title, rows]) =>
            rows.length ? (
              <section key={title} aria-label={title} className="mb-2 space-y-1 border-b pb-2">
                <h3 className="px-3 pt-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{title}</h3>
                {rows.map((i) => renderItem(i, true))}
              </section>
            ) : null,
          )}
        {!matches && sections.map((section, s) => {
          // Notifications and Profile after the modules belong to none of them: a rule above.
          const ruled = !section.group && !!sections[s - 1]?.group;
          if (!section.group) {
            return (
              <div key={section.items[0]!.to} className="space-y-1">
                {ruled && <div className="mx-3 my-2 border-t" />}
                {section.items.map((i) => renderItem(i))}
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
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 text-[11px] font-bold capitalize tracking-normal text-white">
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
                  {section.items.map((i) => renderItem(i))}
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

/** One kind of search result below the matching pages. A real link, so it opens in a new tab too. */
function Found({ title, rows, onOpen }: { title: string; rows: NavMatch[]; onOpen: (href: string) => void }) {
  if (!rows.length) return null;
  return (
    <section aria-label={title}>
      <h3 className="px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{title}</h3>
      {rows.map((r) => (
        <a
          key={r.key}
          href={r.href}
          onClick={(e) => {
            if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
            e.preventDefault();
            onOpen(r.href);
          }}
          className="flex min-h-11 items-center gap-3 rounded-xl px-3 py-1.5 text-sm text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
        >
          <CornerDownRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0">
            <span className="block truncate font-medium">{r.label}</span>
            <span className="block truncate text-[11px] text-muted-foreground">{r.under}</span>
          </span>
        </a>
      ))}
    </section>
  );
}

/**
 * The permanent rail, from `lg` up. Below that the same nav lives in `MobileNav`. It stays put,
 * a screen tall, while the page scrolls past it, so the menu and Sign out are always in reach
 * and the menu scrolls on its own.
 */
export function Sidebar({ role }: { role: UserRole }) {
  return (
    <aside data-nav-menu="" className="sticky top-0 hidden h-dvh w-72 shrink-0 flex-col self-start border-r bg-sidebar lg:flex">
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
  const tabs = user?.role === "PASTER" || user?.role === "HELPER" ? PASTER_TABS : user?.role === "DRIVER" ? DRIVER_TABS : FIELD_TABS;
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
          data-key="menu"
        >
          <Menu className="h-5 w-5" />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="left"
        data-nav-menu=""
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
