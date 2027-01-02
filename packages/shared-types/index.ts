export type UserRole = "ADMIN" | "OPERATION_MANAGER" | "CSM" | "ACCOUNTS" | "PRODUCTION" | "PRODUCTION_MANAGER" | "COST_CONTROL_MANAGER" | "OPERATIONS_HEAD" | "PASTER" | "HELPER" | "DRIVER" | "CLIENT" | "DESIGNER" | "TELECALLER" | "BRANCH_MANAGER" | "PETTY_CASH_EXECUTIVE" | "INVENTORY_EXECUTIVE";

export type OrderStatus = "Active" | "Installed" | "Pending" | "BillingCompleted" | "PaymentReceived" | "Completed";

export interface ItemAssignment {
  id: number;
  order_item_id: number;
  user_id: number;
  user?: { id: number; name: string };
  assigned_at?: string;
  assigned_by?: number | null;
  completed: boolean;
  completed_at?: string | null;
}

export type RemarkType =
  | "Reprint"
  | "Sample"
  | "UnderWarranty"
  | "Revised"
  | "ExtraAmount"
  | "LessAmount"
  | "FreeOfCost"
  | "Recce"
  | "Other";



export interface AuthUser {
  id: number;
  name: string;
  username: string;
  role: UserRole;
  email?: string | null;
  phone?: string | null;
  /** Turned off WhatsApp messages (in-app notifications still arrive). */
  whatsapp_opt_out?: boolean;
  photo_url?: string | null;
  is_super_admin?: boolean;
  is_active?: boolean;
  last_login_at?: string | null;
  initials: string;
}

/** One machine's part of a line that several machines work on. */
export interface OrderItemPart {
  machine_id: number;
  assigned_at: string;
  started_at: string | null;
  started_by: number | null;
  completed_at: string | null;
  returned_at: string | null;
  machine: { id: number; name: string };
  starter: { id: number; name: string } | null;
}

export interface OrderItem {
  id?: number;
  s_no?: number;
  /** The store this line belongs to (sent with whole item rows). */
  order_store_id?: number;
  media: string;
  /** The line's own PO, for clients that take one per line. */
  po_number?: string | null;
  width_inches: number;
  height_inches: number;
  qty: number;
  total_sft: number;
  rate?: number;
  amount?: number;
  remarks?: RemarkType | null;
  /** The reason for Other, Revised, Extra Amount and Less Amount. */
  remarks_other_text?: string | null;
  /** Extra / Less Amount figure: the CSM's suggestion until confirmed, then the admin's. */
  adjustment_amount?: number | null;
  /** Revised only: the line amount before the admin first corrected it. */
  original_amount?: number | null;
  /** A CSM's rate other than the rate card's, waiting for the admin; the line bills at `rate` till then. */
  rate_requested?: number | null;
  /** Charged by the piece: the amount is qty x rate, and the size may be 0. */
  per_piece?: boolean;
  /** The typed rate is below the standard: PENDING holds the order's bill until it is decided. */
  low_rate_state?: "PENDING" | "APPROVED" | "CHANGED" | null;
  /** Why the CSM typed a rate below the allowed one (2026-12-28). */
  low_rate_reason?: string | null;
  low_rate_asked?: number | null;
  /** Who approved or changed the low rate (owner, 2027-01-02). */
  low_rate_decider?: { id: number; name: string } | null;
  low_rate_standard?: number | null;
  remarks_set_at?: string | null;
  remarks_set_by?: number | null;
  remarks_confirmed?: boolean;
  remarks_confirmed_at?: string | null;
  remarks_confirmed_by?: number | null;
  is_flagged?: boolean;
  flag_reason?: string | null;
  flagged_at?: string | null;
  flagged_by?: number | null;
  assignments?: ItemAssignment[];
  /** Present on production-scoped responses: this user's own completion state. */
  my_assignment_completed?: boolean;
  production_completed?: boolean;
  production_completed_at?: string | null;
  /** Sent back by a production team member as wrongly given to them, until assigned again. */
  returned_reason?: string | null;
  returned_at?: string | null;
  returner?: { id: number; name: string } | null;
  /** Lines are installed one by one (2026-12-20); the store is installed when all are. */
  installed_at?: string | null;
  installed_by?: number | null;
  /** The machine the line waits on or was made on, and when it was given to it. */
  machine_id?: number | null;
  machine?: { id: number; name: string } | null;
  machine_assigned_at?: string | null;
  /** Every machine, when the line is on more than one at once (2026-12-23); empty otherwise. */
  parts?: OrderItemPart[];
  /** Operator's view of an order: a line they are on, and one that is on their machines. */
  mine?: boolean;
  on_my_machine?: boolean;
  /** This operator can complete it now, and on which of their machines (null: given to them with none). */
  my_todo?: boolean;
  my_todo_machines?: (number | null)[];
  /** A line made again: the line it redoes, why, and whether the admin has approved it (2026-12-29). */
  redo_of_id?: number | null;
  redo_kind?: "REPRINT" | "URGENT_REPRINT" | "WARRANTY" | null;
  redo_state?: "PENDING" | "APPROVED" | "REJECTED" | null;
  redo_reason?: string | null;
  redo_at?: string | null;
  /** The order's one transportation line: kilometres x rate, never printed or installed. */
  is_transport?: boolean;
  transport_km?: number | null;
}

/** One physical store within an order, with its own items, PO, installation and invoice. */
export interface OrderStore {
  id: number;
  order_id: number;
  /** 1-based within the order — displayed as "ORD260123 / S03 — Banjara Hills". */
  s_no: number;
  store_name: string;
  location: string;
  po_number?: string | null;
  installed_at?: string | null;
  /** When the field team last completed a job covering this store. */
  field_done_at?: string | null;
  installed_by?: number | null;
  installer?: { id: number; name: string } | null;
  /** The CSM sent the installation back, and why (2026-12-20). */
  install_rejected_at?: string | null;
  install_reject_reason?: string | null;
  /** The invoice this store was billed on; null until accounts raises one covering it. */
  invoice_id?: number | null;
  /** Direct install: its lines are fitted with no printing, so a team can go before production (2026-12-13). */
  no_printing?: boolean;
  items?: OrderItem[];
  /** Billable total of this store's own items — what its invoice is reconciled against. */
  total_amount?: number;
  loss_amount?: number;
  /** Net signed effect of confirmed Revised / Extra / Less on this store. */
  adjustment_amount?: number;
}

export type AdjustmentStatus = "Requested" | "Approved" | "Rejected";

/** A whole-order Extra / Less Amount, carried by one store's invoice. */
export interface OrderAdjustment {
  id: number;
  order_id: number;
  order_store_id: number;
  type: "ExtraAmount" | "LessAmount";
  /** Suggested figure while Requested; the admin's figure once Approved. */
  amount: number;
  requested_amount?: number | null;
  reason: string;
  status: AdjustmentStatus;
  requested_by?: number | null;
  requester?: { id: number; name: string } | null;
  decided_by?: number | null;
  decider?: { id: number; name: string } | null;
  decided_at?: string | null;
  decision_note?: string | null;
  created_at?: string;
}

/** One invoice raised against a specific set of stores in an order. */
export interface Invoice {
  id: number;
  order_id: number;
  invoice_no: string;
  /** Before tax. */
  bill_amount: number;
  tax_amount?: number;
  billing_date?: string | null;
  billing_completed_at?: string | null;
  amount_received?: number | null;
  payment_received_at?: string | null;
  payment_received_by?: number | null;
  /** The client's promotion the bill is for, and who made the bill (owner, 2027-01-02). */
  promo_name?: string | null;
  made_by_name?: string | null;
  is_cash?: boolean;
  second_copy_on?: string | null;
  stores?: OrderStore[];
  created_at?: string;
}

/**
 * The identity and numbering record for a job. Store, installation and billing details
 * belong to its `stores` and `invoices` — an order spans many of each, so none of them
 * can live here.
 */
export interface Order {
  id: number;
  order_no: string;
  client_name: string;
  date?: string;
  /** Job-level PO covering the whole order. Per-store POs live on each store. */
  po_number?: string | null;
  status: OrderStatus;
  remarks?: RemarkType | null;
  remarks_other_text?: string | null;
  /** Optional free remark the CSM added to the order. */
  order_remark?: string | null;
  /** How many notes the order's shared thread has; drives the green Notes button. */
  notes_count?: number;
  /** Set when this order was combined into another; the number stays closed. */
  merged_into_id?: number | null;
  merged_into_no?: string | null;
  /** Set when the order was cancelled: it stands with the closed ones, and its value counts nowhere. */
  cancelled_at?: string | null;
  cancel_reason?: string | null;
  /** Present on detail reads. */
  canceller?: { id: number; name: string } | null;
  created_by?: number;
  creator_name?: string;
  /** The branch it is of: sent to head office once a second branch is open. */
  branch?: { name: string; code: string } | null;
  branch_id?: number | null;
  items: OrderItem[];
  /** Present on list and detail reads. One entry for a single-store order. */
  stores?: OrderStore[];
  /** Present on list reads, so a table can show "N stores" without loading them. */
  store_count?: number;
  /** Present on detail reads. */
  invoices?: Invoice[];
  /** Present on detail reads: whole-order Extra / Less Amounts, every status. */
  adjustments?: OrderAdjustment[];
  /** Balance Bill Pending and 2nd Copy Pending; null when it has neither (owner, 2027-01-02). */
  bill_tags?: { balance: number; copies: string[] } | null;
  total_amount?: number;
  loss_amount?: number;
  /** Net signed effect of confirmed Revised / Extra / Less and approved order adjustments. */
  adjustment_amount?: number;
  created_at?: string;
  /** Where the design files are on the office network, set by the Designer. Optional. */
  design_path?: string | null;
  design_set_at?: string | null;
  designSetter?: { id: number; name: string } | null;
  /** Who a shared "Cash Customer" order is for: shown in place of the client's name. Null for any other. */
  cash_name?: string | null;
  /** Detail reads by office staff: a cash customer's phone and area. Null for any other client. */
  cash_contact?: { name: string | null; phone: string | null; area: string | null } | null;
}

export interface ProductionOrder {
  id: number;
  order_no: string;
  client_name: string;
  store_name: string;
  location: string;
  status: OrderStatus;
  items: Array<{
    s_no: number;
    media: string;
    width_inches: number;
    height_inches: number;
    qty: number;
    total_sft: number;
  }>;
}

export interface AppUser extends AuthUser {
  created_at?: string;
}

export interface AuditLogEntry {
  id: string;
  table_name: string;
  record_id: number;
  action: string;
  changed_by: number | null;
  old_data: unknown;
  new_data: unknown;
  changed_at: string;
}

export interface DashboardData {
  total_orders: number;
  total_revenue: number;
  active_orders: number;
  pending_orders: number;
  completed_orders: number;
  revenue_by_client: Array<{ client: string; revenue: number }>;
  revenue_trend: Array<{ month: string; revenue: number }>;
  orders_by_status: Record<OrderStatus, number>;
  employee_leaderboard: Array<{ name: string; completed: number; revenue: number }>;
  avg_turnaround_days: number;
  /** Whole-number percentage of orders that are closed; null when there are no orders. */
  closure_rate: number | null;
  /** Average working days from creation to closure; null when no order has closed. */
  avg_cycle_days: number | null;
}

export interface CreateOrderItemInput {
  id?: number;
  media: string;
  /** The line's own PO; left out for a client that does not take one per line. */
  po_number?: string | null;
  width_inches: number;
  height_inches: number;
  qty: number;
  rate: number;
  remarks?: RemarkType | null;
  remarks_other_text?: string | null;
  /** Extra / Less Amount figure. */
  adjustment_amount?: number | null;
  /** The transportation line of a saved order; its kilometres stand in qty too. */
  is_transport?: boolean;
  transport_km?: number | null;
}

export interface CreateOrderStoreInput {
  /** OrderStore.id when editing an existing store; absent for a newly added one. */
  id?: number;
  store_name: string;
  location: string;
  po_number?: string | null;
  /** Direct install: the lines are fitted with no printing (new stores only). */
  no_printing?: boolean;
  items: CreateOrderItemInput[];
}

export interface CreateOrderInput {
  /** Up and down kilometres and their rate, when a store is Out of Base City (2026-12-29). */
  transport?: { km: number; rate: number } | null;
  client_name: string;
  /** Who the order is for, when its client is the shared "Cash Customer" (2026-12-29). */
  cash_customer?: { name: string; phone: string; area: string } | null;
  /** The lead this order comes from: it is converted when the order is made (2026-12-27). */
  lead_id?: number | null;
  /** The client's request this order is opened for (2026-12-27). */
  request_id?: number | null;
  date: string;
  /** Job-level PO covering the whole order. Per-store POs live on each store. */
  po_number?: string | null;
  remarks?: RemarkType | null;
  remarks_other_text?: string | null;
  order_remark?: string | null;
  stores: CreateOrderStoreInput[];
  /** Line items (by name) whose typed rate should also go on the client's rate card. */
  rate_card_updates?: string[];
}

/** One note in an order's shared thread. */
export interface OrderNote {
  id: number;
  body: string;
  author_id: number | null;
  author_name: string;
  author_role: string;
  created_at: string;
}

export interface Notification {
  id: number | string;
  user_id: number;
  title: string;
  body: string;
  kind: "info" | "success" | "warning" | string;
  read: boolean;
  order_id?: number | null;
  /** Where clicking it goes, in the /go link form ("order/30", "pr/28", "leave"…). */
  link?: string | null;
  created_at: string;
}
