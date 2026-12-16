import type { UserRole, RemarkType } from "@sb-oms/shared-types";

export const roleHome: Record<UserRole, string> = {
  ADMIN: "/admin/dashboard",
  OPERATION_MANAGER: "/admin/tracker",
  CSM: "/employee/dashboard",
  PRODUCTION: "/production/dashboard",
  PRODUCTION_MANAGER: "/prod-manager/dashboard",
  ACCOUNTS: "/accountant/dashboard",
  COST_CONTROL_MANAGER: "/cost-control/dashboard",
  OPERATIONS_HEAD: "/admin/overview",
  PASTER: "/field/dashboard",
  HELPER: "/field/dashboard",
  DRIVER: "/field/dashboard",
  CLIENT: "/client/dashboard",
};

export const REMARK_TYPES: { value: RemarkType; label: string }[] = [
  { value: "Reprint", label: "Reprint" },
  { value: "Sample", label: "Sample" },
  { value: "UnderWarranty", label: "Under Warranty" },
  { value: "Revised", label: "Revised" },
  { value: "ExtraAmount", label: "Extra Amount" },
  { value: "LessAmount", label: "Less Amount" },
  { value: "FreeOfCost", label: "Free of Cost" },
  { value: "Recce", label: "Recce" },
  { value: "Other", label: "Other" },
];

/** Remarks offered when closing an order (normal or forced). A written remark is always required. */
export const CLOSE_REMARK_TYPES: { value: RemarkType; label: string }[] = [
  { value: "Reprint", label: "Reprint" },
  { value: "Sample", label: "Sample" },
  { value: "UnderWarranty", label: "Under Warranty" },
  { value: "FreeOfCost", label: "Free of Cost" },
  { value: "Recce", label: "Recce" },
  { value: "Other", label: "Other" },
];

/** Remarks that take the whole line off the bill. */
export const LOSS_REMARK_TYPES: { value: RemarkType; label: string }[] = [
  { value: "Reprint", label: "Reprint" },
  { value: "Sample", label: "Sample" },
  { value: "UnderWarranty", label: "Under Warranty" },
  { value: "FreeOfCost", label: "Free of Cost" },
  { value: "Recce", label: "Recce" },
  { value: "Other", label: "Other" },
];

/**
 * Remarks that change what a line is billed at. Revised is an admin's correction of a saved
 * line; Extra / Less carry a rupee figure that a CSM may request and only an admin confirms.
 */
export const ADJUSTMENT_REMARK_TYPES: { value: RemarkType; label: string }[] = [
  { value: "Revised", label: "Revised" },
  { value: "ExtraAmount", label: "Extra Amount" },
  { value: "LessAmount", label: "Less Amount" },
];

/** The default line remark: billed as worked out. */
export const NORMAL_REMARK_LABEL = "Normal";

export const isLossRemark = (r: string | null | undefined) => !!r && LOSS_REMARK_TYPES.some((t) => t.value === r);
export const isAmountRemark = (r: string | null | undefined) => r === "ExtraAmount" || r === "LessAmount";
export const remarkNeedsReason = (r: string | null | undefined) =>
  r === "Other" || r === "Revised" || r === "ExtraAmount" || r === "LessAmount";

/** What one line is billed at once its remark is confirmed. Mirrors the API's itemBillable. */
export function lineBillable(amount: number, remarks: string | null | undefined, adjustment?: number | null): number {
  if (isLossRemark(remarks)) return 0;
  const adj = Number(adjustment) || 0;
  if (remarks === "ExtraAmount") return amount + adj;
  if (remarks === "LessAmount") return Math.max(0, amount - adj);
  return amount;
}

export const ORDER_STATUSES = ["Active", "Installed", "Pending", "BillingCompleted", "PaymentReceived", "Completed"] as const;

/**
 * Assignable roles — single source of truth for every role picker, so kept in A–Z order of
 * label. Must stay in sync with the Prisma `Role` enum and `roleEnum` in the API validators.
 */
export const ROLES: { value: string; label: string; description: string }[] = [
  { value: "ACCOUNTS", label: "Accountant", description: "Billing and payments" },
  { value: "ADMIN", label: "Administrator", description: "Full access" },
  { value: "CSM", label: "Client Service Manager", description: "Creates and manages their own orders" },
  { value: "COST_CONTROL_MANAGER", label: "Cost Control Manager", description: "Reviews, pays and closes payment requests" },
  { value: "DRIVER", label: "Driver", description: "Field staff: sees own jobs and vehicle trips" },
  { value: "HELPER", label: "Helper", description: "Field staff (Sub-Paster / Ast. Paster): sees own jobs" },
  { value: "PRODUCTION", label: "Operator", description: "Runs a machine and completes the line items given to them" },
  { value: "OPERATIONS_HEAD", label: "Operations Head", description: "Sees every page and all the money; changes and approves nothing" },
  { value: "PASTER", label: "Paster", description: "Field staff: sees own jobs" },
  // Renamed 2026-12-11 (labels only, enum keys unchanged): PRODUCTION_MANAGER was "Production
  // Manager", OPERATION_MANAGER was "Operation Manager".
  { value: "PRODUCTION_MANAGER", label: "Production Executive", description: "Assigns line items to operators" },
  { value: "OPERATION_MANAGER", label: "Production Manager", description: "Oversees orders from production to installation; runs field staff and work allocation" },
];

export const roleLabel = (value?: string | null) =>
  ROLES.find((r) => r.value === value)?.label ?? value ?? "—";

export function remarkLabel(value: RemarkType | null | undefined): string {
  if (!value) return "—";
  return REMARK_TYPES.find((r) => r.value === value)?.label ?? value;
}

export interface Notification {
  id: string;
  title: string;
  body: string;
  at: string;
  read: boolean;
  kind: "info" | "success" | "warning";
}

export const NOTIFICATIONS: Notification[] = [
  { id: "n1", title: "Order ORD261004 billed", body: "Your order has been marked as billed by accounts.", at: "2m ago", read: false, kind: "success" },
  { id: "n2", title: "New order in production queue", body: "ORD261012 needs stage advancement.", at: "18m ago", read: false, kind: "info" },
  { id: "n3", title: "FY rollover due in 6 days", body: "Financial year FY26 closes on 31 May.", at: "1h ago", read: false, kind: "warning" },
  { id: "n4", title: "Order ORD260998 closed", body: "Closure remark: Delivered.", at: "3h ago", read: true, kind: "success" },
  { id: "n5", title: "Admin override applied", body: "ORD261000 edited by Administrator.", at: "1d ago", read: true, kind: "info" },
];



