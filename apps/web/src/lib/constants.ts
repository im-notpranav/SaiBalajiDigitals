import type { UserRole, RemarkType } from "@sb-oms/shared-types";

export const roleHome: Record<UserRole, string> = {
  ADMIN: "/admin/dashboard",
  OPERATION_MANAGER: "/admin/dashboard",
  CSM: "/employee/dashboard",
  PRODUCTION: "/production/dashboard",
  PRODUCTION_MANAGER: "/prod-manager/dashboard",
  ACCOUNTS: "/accountant/dashboard",
  COST_CONTROL_MANAGER: "/cost-control/dashboard",
  DESIGNER: "/designer/dashboard",
  TELECALLER: "/telecaller/dashboard",
  BRANCH_MANAGER: "/admin/overview",
  PETTY_CASH_EXECUTIVE: "/petty/dashboard",
  INVENTORY_EXECUTIVE: "/inventory/dashboard",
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
  { value: "Recce", label: "Recce order" },
  { value: "Other", label: "Other" },
];

/** Remarks offered when closing an order (normal or forced). A written remark is always required. */
export const CLOSE_REMARK_TYPES: { value: RemarkType; label: string }[] = [
  { value: "Reprint", label: "Reprint" },
  { value: "Sample", label: "Sample" },
  { value: "UnderWarranty", label: "Under Warranty" },
  { value: "FreeOfCost", label: "Free of Cost" },
  { value: "Recce", label: "Recce order" },
  { value: "Other", label: "Other" },
];

/** Remarks that take the whole line off the bill. */
export const LOSS_REMARK_TYPES: { value: RemarkType; label: string }[] = [
  { value: "Reprint", label: "Reprint" },
  { value: "Sample", label: "Sample" },
  { value: "UnderWarranty", label: "Under Warranty" },
  { value: "FreeOfCost", label: "Free of Cost" },
  { value: "Recce", label: "Recce order" },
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

/**
 * Assignable roles — single source of truth for every role picker, so kept in A–Z order of
 * label. Must stay in sync with the Prisma `Role` enum and `roleEnum` in the API validators.
 */
export const ROLES: { value: string; label: string; description: string }[] = [
  { value: "ACCOUNTS", label: "Accountant", description: "Billing and payments" },
  { value: "ADMIN", label: "Administrator", description: "Full access" },
  { value: "BRANCH_MANAGER", label: "Branch Manager", description: "Sees everything of one branch with its amounts; changes and approves nothing" },
  { value: "CSM", label: "Client Service Manager", description: "Creates and manages their own orders" },
  { value: "COST_CONTROL_MANAGER", label: "Cost Control Manager", description: "Reviews, pays and closes payment requests" },
  { value: "DESIGNER", label: "Designer", description: "Sees every order without money and sets where its design files are" },
  { value: "DRIVER", label: "Driver", description: "Field staff: sees own jobs and vehicle trips" },
  { value: "HELPER", label: "Helper", description: "Field staff (Sub-Paster / Ast. Paster): sees own jobs" },
  { value: "INVENTORY_EXECUTIVE", label: "Inventory Executive", description: "Keeps the stock and purchase bills, and gives material to orders" },
  { value: "PRODUCTION", label: "Operator", description: "Runs a machine and completes the line items given to them" },
  { value: "OPERATIONS_HEAD", label: "Operations Head", description: "Sees every page and all the money; approves CSMs' requests, and changes nothing else" },
  { value: "PASTER", label: "Paster", description: "Field staff: sees own jobs" },
  { value: "PETTY_CASH_EXECUTIVE", label: "Petty Cash Executive", description: "Keeps a petty cash box: money received, given out, spent and returned" },
  // Renamed 2026-12-11 (labels only, enum keys unchanged): PRODUCTION_MANAGER was "Production
  // Manager", OPERATION_MANAGER was "Operation Manager".
  { value: "PRODUCTION_MANAGER", label: "Production Executive", description: "Assigns line items to machines" },
  { value: "OPERATION_MANAGER", label: "Production Manager", description: "Oversees orders from production to installation; runs field staff and work allocation" },
  { value: "TELECALLER", label: "Telecaller", description: "Adds leads and gives them to a CSM" },
];

export const roleLabel = (value?: string | null) =>
  ROLES.find((r) => r.value === value)?.label ?? value ?? "—";

export function remarkLabel(value: RemarkType | null | undefined): string {
  if (!value) return "—";
  return REMARK_TYPES.find((r) => r.value === value)?.label ?? value;
}
