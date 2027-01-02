import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { LucideIcon } from "lucide-react";
import { ChevronDown, ContactRound, LogOut, Menu, QrCode, FileSignature, Inbox, Search, X } from "lucide-react";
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
  Package,
  PackageOpen,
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
  ListChecks,
  SlidersHorizontal,
  Target,
  FileMinus2,
  Banknote,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import { fetchRateCardCount } from "@/api/rateCards";
import { fetchBlockExceptionCount } from "@/api/orderBlocks";
import { fetchDailyBoard, todayIST } from "@/api/allocation";
import { fetchOverdueTaskCount } from "@/api/overdueTasks";
import { type UserRole, seesAsAdmin, useAuth } from "@/lib/auth-store";
import { cn } from "@/lib/utils";
import { useMyApprovals } from "@/api/approvals";
import { BrandLockup } from "@/components/brand/Logo";
import { fetchMyNotifications } from "@/api/notifications";
import { fetchTicketCounts } from "@/api/clientRequests";
import { useNavPrefs, type NavPrefs } from "@/api/nav";
import { usePendingCount } from "@/api/pendingTasks";
import { notificationsPath } from "@/lib/use-order-nav";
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
  /** The folding group the item sits under. The pages a role uses every day have none, and are
   *  always in sight (owner, 2026-12-30). */
  group?: NavGroup;
}

/** The folding groups, in the order they stand below a role's daily pages. */
type NavGroup = "Orders" | "Clients" | "Work Allocation" | "Team" | "Money" | "Setup" | "More" | "My Desk";

const inGroup = (group: NavGroup, items: NavItem[]): NavItem[] => items.map((i) => ({ ...i, group }));

/** What waits on them, for all staff (owner, 2026-12-29). */
const PENDING_TASKS: NavItem = { to: "/pending-tasks", label: "Pending Tasks", icon: ListTodo };
/** What this person may approve, and every request they sent (owner, 2026-12-29). The Admin has their own page. */
const MY_APPROVALS: NavItem = { to: "/my-approvals", label: "Approvals", icon: UserCheck };
/** For all staff (owner, 2026-12-27). The Admin keeps the holidays in Master Library. */
const HOLIDAYS: NavItem = { to: "/holidays", label: "Holiday List", icon: CalendarDays };
/** Everyone's bank account and payment QR; the field staff's QR alone for a CSM (owner, 2026-12-31). */
const BANK_DETAILS: NavItem = { to: "/bank-details", label: "Employee Bank Details", icon: QrCode };
const DAY_SHEET: NavItem = { to: "/day-sheet", label: "Day Sheet", icon: NotebookPen };

/** Office and production staff's own days (owner, 2027-01-01). Field staff and CSMs have their own page for it. */
const MY_ATTENDANCE: NavItem = { to: "/my-attendance", label: "My Attendance", icon: UserCheck };
/** Payroll (owner, 2026-12-30). Everyone has My Pay; the Operations Head does not see other people's. */
const PAYROLL: NavItem = { to: "/payroll", label: "Payroll", icon: Banknote };
/** Every petty cash box (owner, 2027-01-02). Its keeper has /petty/dashboard instead. */
const PETTY_CASH: NavItem = { to: "/petty-cash", label: "Petty Cash", icon: Wallet };
/** Stock and purchases, to look at; the Admin also sets what an item costs. Its keeper has /inventory instead. */
const STOCK: NavItem = { to: "/stock", label: "Stock And Purchases", icon: Package };
const MY_PAY: NavItem = { to: "/my-pay", label: "My Pay", icon: IndianRupee };

/** The person's own things, the last group of every staff menu. */
const myDesk = (...first: NavItem[]) => inGroup("My Desk", [...first, MY_PAY, DAY_SHEET, HOLIDAYS, MY_APPROVALS]);
const officeDesk = () => myDesk(MY_ATTENDANCE);

/**
 * In the top bar on every page, on phones too, so the menu leaves them out (owner, 2026-12-30).
 * The menu's search still finds them.
 */
const topBarPages = (role: UserRole): NavItem[] => [
  { to: "/chat", label: "Chat", icon: MessagesSquare },
  { to: notificationsPath(role), label: "Notifications", icon: Bell },
  { to: "/profile", label: "Profile", icon: UserCircle },
];

/** Clients' complaints: in the menu of the Super Admin alone (owner, 2026-12-27). */
const COMPLAINTS = "/admin/complaints";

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

const MY_WORK: NavItem = { to: "/field/dashboard", label: "My Work", icon: ClipboardList };
const FIELD_PAYMENTS: NavItem = { to: "/field/payments", label: "Payments", icon: Wallet };
const FIELD_LEAVE: NavItem = { to: "/field/leave", label: "Leave & Overtime", icon: CalendarOff };

/** Field staff's menu, with the pages of one kind of worker below My Work. */
const fieldNav = (...own: NavItem[]): NavItem[] => [
  MY_WORK,
  PENDING_TASKS,
  ...own,
  { to: "/field/completed", label: "Completed", icon: CheckCircle2 },
  { to: "/field/grid", label: "Weekly Grid", icon: CalendarRange },
  { to: "/sheet", label: "GS-WAS", icon: FileSpreadsheet, was: "GS" },
  { to: "/field/attendance", label: "Attendance", icon: Clock },
  FIELD_PAYMENTS,
  ...myDesk(FIELD_LEAVE),
];

const FIELD_RECCE: NavItem = { to: "/field/recce", label: "Recce & Details", icon: ScanSearch };
const FIELD_FUEL: NavItem = { to: "/field/fuel", label: "Fuel Refill", icon: Fuel };

/**
 * Pasters do recces (owner, 2026-12-12), and Helpers work exactly as Pasters (2026-12-20): one
 * menu for both, only the role name differs.
 */
const PASTER_NAV = fieldNav(FIELD_RECCE, { to: "/field/installations", label: "Installations", icon: Hammer });

/** A Driver has the same screens plus Fuel Refill (2026-12-20). */
const DRIVER_NAV = fieldNav(FIELD_FUEL);

/**
 * The phone tab bar's five items, with shorter labels to share one row: a paster's has Recce
 * (owner, 2026-12-12), a driver's Fuel Refill. Everything else is in the menu.
 */
const fieldTabs = (own: NavItem, label: string): NavItem[] => [
  { ...MY_WORK, label: "Work" },
  { ...own, label },
  FIELD_PAYMENTS,
  { to: "/field/notifications", label: "Alerts", icon: Bell },
  { to: "/profile", label: "Profile", icon: UserCircle },
];
const PASTER_TABS = fieldTabs(FIELD_RECCE, "Recce");
const DRIVER_TABS = fieldTabs(FIELD_FUEL, "Fuel");

const FIELD_ROLES: UserRole[] = ["PASTER", "HELPER", "DRIVER"];
export const isFieldRole = (role: UserRole) => FIELD_ROLES.includes(role);

/** The Admin's groups; the Operations Head sees the same ones without what only the Admin sets up. */
const ADMIN_ORDERS = inGroup("Orders", [
  { to: "/admin/completed", label: "Completed", icon: CheckCircle2 },
  { to: "/admin/lump-sum", label: "Lump-Sum Orders", icon: IndianRupee },
  { to: "/admin/recces", label: "Recce & Details", icon: ScanSearch },
  { to: "/admin/installations", label: "Installations", icon: Hammer },
  { to: "/admin/quotations", label: "Quotations", icon: FileSignature },
  { to: "/admin/order-blocks", label: "Order Blocks", icon: Lock },
  { to: "/admin/drafts", label: "Drafts", icon: FileClock },
]);
const ADMIN_CLIENTS = inGroup("Clients", [
  { to: "/admin/client-orders", label: "Client Orders", icon: ContactRound },
  { to: "/admin/leads", label: "Leads", icon: Contact },
  { to: "/admin/client-requests", label: "Client Requests", icon: Wrench },
  { to: COMPLAINTS, label: "Client Complaints", icon: MessageSquareWarning },
]);
const ADMIN_ALLOCATION = inGroup(
  "Work Allocation",
  allocationPages("/admin/grid", "/admin/board", "/admin/zones", "/admin/sheet", "/admin/jobs", "/admin/route-plan", "/admin/live-map", "/admin/fuel"),
);
const ADMIN_DAY_SHEETS: NavItem = { ...DAY_SHEET, label: "Day Sheets" };
const ADMIN_TEAM = inGroup("Team", [
  ...allocationPages("/admin/attendance", "/admin/leave", "/admin/overtime"),
  ADMIN_DAY_SHEETS,
]);
const ADMIN_MONEY = inGroup("Money", [
  { to: "/admin/rate-cards", label: "Rate Cards", icon: Tags },
  { to: "/admin/targets", label: "CSM Targets", icon: Target },
  { to: "/admin/overdue", label: "Overdue Orders", icon: AlarmClock },
  { to: "/admin/general-expenses", label: "General Expenses", icon: Receipt },
  { to: "/admin/loss-report", label: "Loss Report", icon: FileBarChart2 },
]);
const AUDIT: NavItem = { to: "/admin/audit", label: "Audit Logs", icon: ShieldCheck };
const ADMIN_DASHBOARD: NavItem = { to: "/admin/dashboard", label: "Dashboard", icon: LayoutDashboard };
/** The office pages both open every day. */
const ADMIN_DAILY: NavItem[] = [
  { to: "/admin/orders", label: "Orders", icon: Boxes },
  { to: "/admin/tracker", label: "Production Tracker", icon: Factory },
  { to: "/admin/payments", label: "Payment Requests", icon: Wallet },
  { to: "/admin/reports", label: "Reports", icon: FileBarChart2 },
];

/**
 * Each role's menu: first the pages of its working day, always in sight, then the rest in groups
 * that fold away (owner, 2026-12-30). A page left out here is out of the menu and its search.
 */
const NAV: Record<UserRole, NavItem[]> = {
  CSM: [
    { to: "/employee/dashboard", label: "Dashboard", icon: LayoutDashboard },
    PENDING_TASKS,
    // In this order (owner, 2026-12-23).
    { to: "/employee/orders", label: "My Orders", icon: ClipboardList },
    { to: "/employee/new-order", label: "New Order", icon: PlusCircle },
    { to: "/employee/upload-orders", label: "Bulk Upload", icon: Upload },
    { to: "/employee/lump-sum", label: "Lump-Sum Orders", icon: IndianRupee },
    { to: "/employee/recces", label: "Recce & Details", icon: ScanSearch },
    { to: "/employee/installations", label: "Installations", icon: Hammer },
    { to: "/employee/quotations", label: "Quotations", icon: FileSignature },
    ...inGroup("Orders", [
      { to: "/employee/drafts", label: "Drafts", icon: FileClock },
      { to: "/employee/completed", label: "Completed", icon: CheckCircle2 },
    ]),
    ...inGroup("Clients", [
      { to: "/employee/leads", label: "Leads", icon: Contact },
      { to: "/employee/client-requests", label: "Client Requests", icon: Wrench },
      { to: "/employee/clients", label: "My Clients", icon: Building2 },
      { to: "/employee/rate-cards", label: "Rate Cards", icon: Tags },
      // One order on another CSM's client, with their approval (2026-12-20).
      { to: "/employee/client-access", label: "Client Access", icon: KeyRound },
    ]),
    ...inGroup("Work Allocation", [
      { to: "/employee/grid", label: "Weekly Grid", icon: CalendarRange },
      { to: "/employee/board", label: "Daily Board", icon: LayoutGrid },
      // The people on their own jobs only.
      { to: "/employee/live-map", label: "Live Map", icon: Navigation },
      { to: "/employee/sheet", label: "GS-WAS", icon: FileSpreadsheet, was: "GS" },
      { to: "/employee/jobs", label: "Field Jobs", icon: Truck },
    ]),
    ...inGroup("Money", [
      { to: "/employee/bill-requests", label: "Bill Requests", icon: Receipt },
      { to: "/employee/payments", label: "Payment Requests", icon: Wallet },
      { ...BANK_DETAILS, label: "Field Staff QR" },
    ]),
    ...myDesk(
      { to: "/employee/targets", label: "My Target", icon: Target },
      { to: "/employee/attendance", label: "My Attendance", icon: UserCheck },
      { to: "/employee/leave", label: "Leave", icon: CalendarOff },
    ),
  ],
  PRODUCTION: [
    { to: "/production/dashboard", label: "Dashboard", icon: LayoutDashboard },
    PENDING_TASKS,
    { to: "/production/orders", label: "My Orders", icon: ClipboardList },
    { to: "/production/queue", label: "My Queue", icon: Workflow },
    { to: "/production/completed", label: "Completed", icon: CheckCircle2 },
    { to: "/production/report", label: "My Report", icon: FileBarChart2 },
    ...officeDesk(),
  ],
  ACCOUNTS: [
    { to: "/accountant/dashboard", label: "Dashboard", icon: LayoutDashboard },
    PENDING_TASKS,
    // Work to bill, the bills raised (Overdue is a view there), and payments, which are
    // recorded on the order apart from its bills (named by the owner, 2026-12-22).
    { to: "/accountant/billing", label: "Pending Invoicing", icon: Receipt },
    { to: "/accountant/bills", label: "Receivables", icon: Wallet },
    { to: "/accountant/payments", label: "Payment Update", icon: IndianRupee },
    { to: "/accountant/credit-notes", label: "Credit Notes", icon: FileMinus2 },
    { to: "/accountant/orders", label: "All Orders", icon: Boxes },
    { to: "/accountant/completed", label: "Completed", icon: CheckCircle2 },
    { to: "/accountant/reports", label: "Financial Reports", icon: FileBarChart2 },
    PAYROLL,
    ...inGroup("Money", [PETTY_CASH, STOCK]),
    ...officeDesk(),
  ],
  PRODUCTION_MANAGER: [
    { to: "/prod-manager/dashboard", label: "Dashboard", icon: LayoutDashboard },
    PENDING_TASKS,
    { to: "/prod-manager/assign", label: "Assign Work", icon: Workflow },
    { to: "/prod-manager/completed", label: "Completed", icon: CheckCircle2 },
    { to: "/prod-manager/machines", label: "Machines", icon: Cog },
    { to: "/prod-manager/reports", label: "Reports", icon: FileBarChart2 },
    { to: "/sheet", label: "GS-WAS", icon: FileSpreadsheet, was: "GS" },
    ...officeDesk(),
  ],
  COST_CONTROL_MANAGER: [
    { to: "/cost-control/dashboard", label: "Dashboard", icon: LayoutDashboard },
    PENDING_TASKS,
    { to: "/cost-control/requests/to-approve", label: "To Approve", icon: ClipboardList },
    { to: "/cost-control/requests/to-pay", label: "To Pay", icon: IndianRupee },
    { to: "/cost-control/requests/to-close", label: "To Close", icon: Lock },
    { to: "/cost-control/requests/overdue", label: "Overdue", icon: AlarmClock },
    PAYROLL,
    { to: "/cost-control/banks", label: "Banks", icon: Landmark },
    { to: "/cost-control/reports", label: "Reports", icon: FileBarChart2 },
    ...inGroup("Money", [
      { to: "/cost-control/requests/completed", label: "Completed", icon: CheckCircle2 },
      { to: "/cost-control/requests/rejected", label: "Rejected", icon: X },
      { to: "/cost-control/cards", label: "Credit Cards", icon: CreditCard },
      PETTY_CASH,
      STOCK,
      BANK_DETAILS,
    ]),
    ...inGroup("Team", [
      { to: "/cost-control/attendance", label: "Attendance", icon: UserCheck },
      { to: "/cost-control/live-map", label: "Live Map", icon: Navigation },
      { to: "/sheet", label: "GS-WAS", icon: FileSpreadsheet, was: "GS" },
    ]),
    ...officeDesk(),
  ],
  // Optional role (owner, 2026-12-22): puts the design files' location on each order.
  DESIGNER: [
    { to: "/designer/dashboard", label: "Dashboard", icon: LayoutDashboard },
    PENDING_TASKS,
    { to: "/designer/orders", label: "Orders", icon: Boxes },
    { to: "/designer/completed", label: "Completed", icon: CheckCircle2 },
    ...officeDesk(),
  ],
  // Adds enquiries and gives them to a CSM (owner, 2026-12-27).
  TELECALLER: [
    { to: "/telecaller/dashboard", label: "Dashboard", icon: LayoutDashboard },
    PENDING_TASKS,
    { to: "/telecaller/leads", label: "Leads", icon: Contact },
    ...officeDesk(),
  ],
  // A client's own login (2026-12-16): their orders and, from 2026-12-25, their own bills.
  CLIENT: [
    { to: "/client/dashboard", label: "Dashboard", icon: LayoutDashboard },
    // Owner, 2026-12-30: requests first, then the orders in two pages.
    { to: "/client/requests", label: "New Request", icon: Wrench },
    // Every order with its amount, state and age (owner, 2026-12-31).
    { to: "/client/order-status", label: "Order Status", icon: ListChecks },
    { to: "/client/pending", label: "Pending Orders", icon: Loader },
    { to: "/client/completed", label: "Completed Orders", icon: CheckCircle2 },
    { to: "/client/billing", label: "Billing", icon: ReceiptText },
    { to: "/client/payments", label: "Payments", icon: IndianRupee },
    { to: "/client/complaints", label: "Complaints", icon: MessageSquareWarning },
  ],
  PASTER: PASTER_NAV,
  HELPER: PASTER_NAV,
  DRIVER: DRIVER_NAV,
  // The Production Manager (role key OPERATION_MANAGER) follows orders from production start to
  // installation and runs all of Work Allocation. No money pages: no rate cards, overdue, loss
  // report, reports or audit (role review D2, 2026-12-11). The orders list and order page come
  // without money figures for this role.
  OPERATION_MANAGER: [
    ADMIN_DASHBOARD,
    PENDING_TASKS,
    // In this order (owner, 2026-12-26). Three of them carry a count. The Daily Board is in its
    // group below (owner, 2027-01-01).
    ...allocationPages("/admin/grid"),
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
    ...inGroup("Work Allocation", allocationPages("/admin/board", "/admin/sheet", "/admin/jobs", "/admin/route-plan")),
    ...inGroup("Team", [...allocationPages("/admin/field-staff", "/admin/leave", "/admin/overtime", "/admin/attendance"), ADMIN_DAY_SHEETS]),
    ...inGroup("More", [
      { to: "/admin/general-expenses", label: "General Expenses", icon: Receipt },
      ...allocationPages("/admin/fuel", "/admin/masters"),
      MY_ATTENDANCE,
      MY_PAY,
      HOLIDAYS,
      MY_APPROVALS,
    ]),
  ],
  // The Operations Head (change list 2026-12-12 C) sees every admin page, money included, except
  // set-up, where only the users list is theirs (C6). Nothing on these pages can be changed by them.
  OPERATIONS_HEAD: [
    ADMIN_DASHBOARD,
    PENDING_TASKS,
    // Their work, so near the top.
    MY_APPROVALS,
    { to: "/admin/approvals", label: "Approval Oversight", icon: Inbox },
    { to: "/admin/overview", label: "Overview", icon: Eye },
    // Every CSM's orders with their amounts (owner, 2026-12-26).
    { to: "/admin/csm-orders", label: "CSM Orders", icon: Users },
    ...ADMIN_DAILY.filter((i) => i.to !== "/admin/payments"),
    ...ADMIN_ORDERS,
    ...ADMIN_CLIENTS,
    ...ADMIN_ALLOCATION,
    ...ADMIN_TEAM,
    ...inGroup("Team", [...allocationPages("/admin/field-staff"), { to: "/admin/users", label: "Users", icon: Users }, HOLIDAYS]),
    ...inGroup("Money", ADMIN_DAILY.filter((i) => i.to === "/admin/payments")),
    ...ADMIN_MONEY,
    ...inGroup("More", [MY_ATTENDANCE, MY_PAY, AUDIT]),
  ],
  // One branch and everything in it, to look at (owner, 2027-01-02). They approve nothing.
  BRANCH_MANAGER: [
    { to: "/admin/overview", label: "Branch Overview", icon: Eye },
    ADMIN_DASHBOARD,
    PENDING_TASKS,
    { to: "/admin/csm-orders", label: "CSM Orders", icon: Users },
    ...ADMIN_DAILY.filter((i) => i.to !== "/admin/payments"),
    ...ADMIN_ORDERS,
    ...ADMIN_CLIENTS,
    ...ADMIN_ALLOCATION,
    ...ADMIN_TEAM,
    ...inGroup("Team", [...allocationPages("/admin/field-staff"), HOLIDAYS]),
    ...inGroup("Money", ADMIN_DAILY.filter((i) => i.to === "/admin/payments")),
    ...ADMIN_MONEY,
    ...inGroup("More", [MY_ATTENDANCE, MY_PAY]),
  ],
  // The pages of the two roles below are in routes/_portal.petty.* and _portal.inventory.*.
  PETTY_CASH_EXECUTIVE: [
    { to: "/petty/dashboard", label: "Petty Cash", icon: Wallet },
    PENDING_TASKS,
    ...officeDesk(),
  ],
  INVENTORY_EXECUTIVE: [
    { to: "/inventory/dashboard", label: "Stock", icon: Boxes },
    { to: "/inventory/give", label: "Give Material", icon: PackageOpen },
    { to: "/inventory/purchases", label: "Purchases", icon: ReceiptText },
    PENDING_TASKS,
    ...officeDesk(),
  ],
  ADMIN: [
    ADMIN_DASHBOARD,
    PENDING_TASKS,
    // Every approval in one place, by kind (change list 2026-12-20 E), change requests too (owner, 2027-01-01).
    { to: "/admin/approvals", label: "Approvals", icon: Inbox },
    ...ADMIN_DAILY,
    ...ADMIN_ORDERS,
    ...ADMIN_CLIENTS,
    // Field staff and the allocation masters are in Master Library for the Admin.
    ...ADMIN_ALLOCATION,
    ...ADMIN_TEAM,
    ...inGroup("Team", [MY_ATTENDANCE, MY_PAY]),
    ...ADMIN_MONEY,
    ...inGroup("Money", [PETTY_CASH, STOCK, PAYROLL]),
    // Users, client logins, field staff, vehicles, credit cards and bulk import are tabs of
    // Master Library (owner, 2026-12-27).
    ...inGroup("Setup", [
      { to: "/admin/master-library", label: "Master Library", icon: Library },
      BANK_DETAILS,
      { to: "/admin/whatsapp", label: "WhatsApp", icon: MessageCircle },
      { to: "/admin/emails", label: "Emails", icon: Mail },
      { to: "/admin/settings", label: "Settings", icon: Settings },
      AUDIT,
    ]),
  ],
};

const roleLabels: Record<UserRole, string> = {
  CSM: "Client Service Manager",
  PRODUCTION: "Operator",
  ACCOUNTS: "Accountant",
  ADMIN: "Administrator",
  OPERATION_MANAGER: "Production Manager",
  OPERATIONS_HEAD: "Operations Head",
  BRANCH_MANAGER: "Branch Manager",
  PETTY_CASH_EXECUTIVE: "Petty Cash Executive",
  INVENTORY_EXECUTIVE: "Inventory Executive",
  PRODUCTION_MANAGER: "Production Executive",
  COST_CONTROL_MANAGER: "Cost Control",
  DESIGNER: "Designer",
  TELECALLER: "Telecaller",
  PASTER: "Paster",
  HELPER: "Helper",
  DRIVER: "Driver",
  CLIENT: "Client",
};

/** Change requests are part of Approvals (owner, 2027-01-01): old favourites and open requests belong there. */
const CHANGE_REQUESTS = "/admin/change-requests";
const APPROVALS = "/admin/approvals";

/** The person's saved menu, with a favourite page that has moved kept as a favourite. */
function useMenuPrefs(role: UserRole): NavPrefs | undefined {
  const { data } = useNavPrefs(role);
  return useMemo(() => data && { ...data, favourites: [...new Set(data.favourites.map((to) => (to === CHANGE_REQUESTS ? APPROVALS : to)))] }, [data]);
}

/** The menu this person gets, in its usual order. */
function useUsualItems(role: UserRole) {
  const { user } = useAuth();
  const isSuper = !!user?.is_super_admin;
  return useMemo(
    () => [...NAV[role], ...(role === "CLIENT" ? [] : inGroup("My Desk", [{ to: "/notes", label: "Notes", icon: NotebookPen }]))].filter((i) => (i.to !== COMPLAINTS || isSuper)),
    [role, isSuper],
  );
}

/** The same in the order the person chose, with their favourites, and every page the search finds. */
function useNavItems(role: UserRole) {
  const usual = useUsualItems(role);
  const prefs = useMenuPrefs(role);
  return useMemo(() => {
    const items = arrange(usual, prefs?.ordered ?? []);
    const starred = new Set(prefs?.favourites);
    const all = [...items, ...topBarPages(role)];
    return { items, all, home: usual[0]!.to, favourites: items.filter((i) => starred.has(i.to)) };
  }, [usual, prefs, role]);
}

/** The window to star and move pages, opened from the menu and from the Profile page. */
export function CustomiseMenu({ role, open, onClose }: { role: UserRole; open: boolean; onClose: () => void }) {
  const pages = useUsualItems(role);
  const prefs = useMenuPrefs(role);
  return <CustomiseMenuDialog role={role} pages={pages} prefs={prefs} open={open} onClose={onClose} />;
}

/**
 * Once the browser is idle, fetch the code of this person's other pages, so the first tap on each
 * opens at once. Phones have no hover to do it for them. Skipped when the phone asks to save data.
 */
export function PreloadNavPages({ role }: { role: UserRole }) {
  const router = useRouter();
  const { all } = useNavItems(role);
  const paths = all.map((i) => i.to).join();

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

const within = (pathname: string, to: string) => pathname === to || pathname.startsWith(to + "/");
/** A change request opened to compare is still inside Approvals. */
const isActive = (pathname: string, to: string) => within(pathname, to) || (to === APPROVALS && within(pathname, CHANGE_REQUESTS));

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
 * The one group open in the menu. Opening another shuts it, and going to a page opens that page's
 * own, so the menu stays short however long the day (owner, 2026-12-30).
 */
function useOpenGroup(activeGroup: NavGroup | undefined) {
  const [open, setOpen] = useState<NavGroup | null>(activeGroup ?? null);
  useEffect(() => {
    if (activeGroup) setOpen(activeGroup);
  }, [activeGroup]);
  const toggle = (group: NavGroup) => setOpen((now) => (now === group ? null : group));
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
  const { items, all, home, favourites } = useNavItems(role);
  const [customising, setCustomising] = useState(false);
  const { data: mine } = useMyApprovals(role);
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
  // Everything waiting on the admin, change requests among it, for the Approvals item's badge.
  const { data: adminWaiting } = useQuery({
    queryKey: ["admin-waiting"],
    queryFn: () => apiFetch<{ waiting: { count: number }[] }>("/dashboard/admin-waiting"),
    enabled: seesAsAdmin(role),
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
  const { data: pendingTasks } = usePendingCount(role !== "CLIENT");
  /** Plain figures, shown even at 0; `waitingFor` below is for what needs doing. */
  const counts: Record<string, number | undefined> = {
    // Always there, as a plain number and never a notification (owner, 2026-12-31).
    [PENDING_TASKS.to]: pendingTasks?.count,
    ...(isPm
      ? {
          "/admin/free-staff": board?.counts.free_pasters,
          "/admin/allocated-staff": board?.busy.filter((p) => p.role === "PASTER").length,
        }
      : {}),
  };
  const waitingFor: Record<string, number> = {
    "/my-approvals": mine?.total ?? 0,
    "/employee/client-requests": tickets?.requests ?? 0,
    "/admin/client-requests": tickets?.requests ?? 0,
    [COMPLAINTS]: tickets?.complaints ?? 0,
    "/admin/overdue-tasks": overdue?.count ?? 0,
    [APPROVALS]: (adminWaiting?.waiting ?? []).reduce((n, w) => n + w.count, 0),
    "/admin/order-blocks": blockCount?.pending ?? 0,
    "/admin/rate-cards": rateCount?.pending ?? 0,
  };

  const sections = sectionsOf(items);
  const activeGroup = items.find((i) => isActive(location.pathname, i.to))?.group;
  const [openGroup, toggleGroup] = useOpenGroup(activeGroup);

  // The search box (change list 2026-12-20 K): type "rate", press Enter. It finds pages, and tabs and
  // actions inside them, never records (owner, 2026-12-29). A client's short menu does without it.
  const searchable = role !== "CLIENT";
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    return all.filter((i) => {
      const text = `${i.label} ${i.group ?? ""}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [all, query]);
  const isSuper = !!user?.is_super_admin;
  const features = useMemo(() => matchFeatures(query, new Map(all.map((i) => [i.to, i.label])), role, isSuper), [all, query, role, isSuper]);

  const openHref = (href: string) => {
    setQuery("");
    navigate({ href });
    onNavigate?.();
  };
  // Ctrl+K (Cmd+K on a Mac) jumps to the search box. Both copies of the menu are mounted, so only
  // the one on screen answers. Alt+Q does the same with the left hand (hooks/useShortcuts.ts).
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
    try {
      await logout();
      navigate({ to: "/login" });
    } catch {
      // On a bad signal the server never hears it, and this phone would stay signed in unnoticed.
      toast.error("Could not sign out", { description: "Check the connection and try again." });
    }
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
          // min-h-11 keeps every row at a comfortable touch target on a phone and a tablet.
          "group relative flex min-h-11 items-center gap-3 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors lg:min-h-9",
          active
            ? "bg-primary/10 font-semibold text-primary dark:bg-transparent dark:text-foreground"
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
          <span
            className={cn(
              "ml-auto flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums",
              // The company orange for the pending tasks (owner, 2026-12-31).
              item.to === PENDING_TASKS.to ? "bg-brand-orange/15 text-orange-600 dark:text-brand-orange" : "bg-primary/15 text-primary",
            )}
          >
            {count}
            <span className="sr-only">{item.to === PENDING_TASKS.to ? " pending" : " today"}</span>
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
        className="flex min-h-16 shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2.5 transition-colors hover:bg-sidebar-accent"
      >
        <BrandLockup logoSize={32} />
        {/* Branch staff see which branch they are in (owner, 2026-12-29); head office has the picker. */}
        {user?.branch && <span className="rounded-full bg-blue-500/15 px-2.5 py-0.5 text-xs font-semibold text-blue-700 dark:text-blue-300">{user.branch.name} branch</span>}
      </Link>
      <AllocationSwitch role={role} layoutGroup={layoutGroup} onNavigate={onNavigate} />
      <CustomiseMenu role={role} open={customising} onClose={() => setCustomising(false)} />
      {searchable && (
        <div className="flex shrink-0 items-center gap-1 px-3 pt-3">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            ref={searchRef}
            data-key="menu-search"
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
            placeholder="Search menu"
            aria-label="Search pages, tabs and actions"
            className="h-10 w-full rounded-xl border bg-background pl-9 pr-16 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 [&::-webkit-search-cancel-button]:hidden"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear the search"
              className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : (
            // One under the other: side by side they would cover the words in the box.
            <span aria-hidden className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 flex-col gap-0.5 text-center font-mono text-[10px] leading-[15px] text-muted-foreground lg:flex">
              <kbd className="rounded border bg-muted px-1.5">Alt Q</kbd>
              <kbd className="rounded border bg-muted px-1.5">Ctrl K</kbd>
            </span>
          )}
        </div>
        {/* A client has this on their Profile page only. */}
        <button
          type="button"
          onClick={() => setCustomising(true)}
          title="Customise Menu"
          aria-label="Customise Menu"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden />
        </button>
        </div>
      )}
      {/* Scrolls on its own, so a long menu stays reachable on a short screen without pushing the
          sign-out row off the bottom. */}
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
        {!matches && favourites.length > 0 && (
          <section aria-label="Favourites" className="mb-2 space-y-0.5 border-b pb-2">
            <h3 className="px-3 pt-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Favourites</h3>
            {favourites.map((i) => renderItem(i, true))}
          </section>
        )}
        {!matches && sections.map((section, s) => {
          // Pages the person moved below a group belong to none: a rule above.
          const ruled = !section.group && !!sections[s - 1]?.group;
          if (!section.group) {
            return (
              <div key={section.items[0]!.to} className="space-y-0.5">
                {ruled && <div className="mx-3 my-2 border-t" />}
                {section.items.map((i) => renderItem(i))}
              </div>
            );
          }
          const group = section.group;
          const isOpen = openGroup === group;
          const waiting = section.items.reduce((n, i) => n + (waitingFor[i.to] ?? 0), 0);
          const id = `${layoutGroup}-${group.replace(/\s+/g, "-").toLowerCase()}`;
          return (
            <div key={group} className={cn("pt-0.5", s > 0 && !sections[s - 1]!.group && "mt-2 border-t pt-2")}>
              <button
                type="button"
                onClick={() => toggleGroup(group)}
                aria-expanded={isOpen}
                aria-controls={id}
                className={cn(
                  "flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-[13px] font-medium transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-9",
                  isOpen ? "text-foreground" : "text-muted-foreground",
                )}
              >
                <span className="flex-1 truncate">{group}</span>
                {/* Folded away, a module still shows what is waiting inside it. */}
                {!isOpen && waiting > 0 && (
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 text-[11px] font-bold text-white">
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
                <div className="ml-3 min-h-0 space-y-0.5 overflow-hidden border-l pl-1.5">
                  {section.items.map((i) => renderItem(i))}
                </div>
              </div>
            </div>
          );
        })}
      </nav>
      <div className="mt-auto flex shrink-0 items-center gap-2 border-t py-2 pl-5 pr-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{user?.name}</div>
          <div className="truncate text-[11px] text-muted-foreground">
            {roleLabels[role]}
          </div>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          title="Sign out"
          className="flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-3 text-sm font-medium text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <LogOut className="h-4 w-4" aria-hidden />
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
    <aside data-nav-menu="" className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col self-start border-r bg-sidebar lg:flex">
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
  const tabs = user?.role === "PASTER" || user?.role === "HELPER" ? PASTER_TABS : DRIVER_TABS;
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
                {item.label}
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
