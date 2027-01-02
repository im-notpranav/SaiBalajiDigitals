import { realDay, shiftProblem } from "./attendance-timing";
import { z } from "zod";
import { validateCustomOrderNo } from "./order-sequence";
import { indianMobile as tenDigitMobile } from "./validators-master";

export const remarkEnum = z.enum([
  "Reprint",
  "Sample",
  "UnderWarranty",
  "Revised",
  "ExtraAmount",
  "LessAmount",
  "FreeOfCost",
  "Recce",
  "Other",
]);

/** Line-item remarks: the five losses plus Revised, Extra Amount and Less Amount. */
const itemRemarkEnum = remarkEnum;
/** The two remarks that carry a rupee figure. */
export const amountAdjustmentEnum = z.enum(["ExtraAmount", "LessAmount"]);

const REMARKS_REQUIRING_TEXT = new Set(["Other", "Revised", "ExtraAmount", "LessAmount"]);

const baseOrderItemSchema = z.object({
  media: z.string().min(1).max(200),
  // 0 only for a line item charged by the piece (sizeProblem in utils/line-money.ts).
  width_inches: z.coerce.number().nonnegative().default(0),
  height_inches: z.coerce.number().nonnegative().default(0),
  qty: z.coerce.number().positive(),
  rate: z.coerce.number().positive(),
  remarks: itemRemarkEnum.optional().nullable(),
  remarks_other_text: z.string().max(500).optional().nullable(),
  /** ExtraAmount / LessAmount only: the figure added or taken off. */
  adjustment_amount: z.coerce.number().positive().optional().nullable(),
  /** The line's own PO. Kept only for clients whose orders take one (Client.line_po). */
  po_number: z.string().trim().max(50).optional().nullable(),
  /** The order's transportation line: its kilometres stand in qty (utils/order-transport.ts). */
  is_transport: z.boolean().optional(),
  transport_km: z.coerce.number().positive("Enter the kilometres.").max(1_000_000).optional().nullable(),
});

/** Kilometres and rate typed when a store Out of Base City is added to, or moved on, a saved order. */
export const transportAskSchema = z.object({
  km: z.coerce.number().positive("Enter the kilometres.").max(1_000_000),
  rate: z.coerce.number().positive("Enter the transportation rate.").max(1_000_000),
});

type ItemRemarkInput = { remarks?: string | null; remarks_other_text?: string | null; adjustment_amount?: number | null };
const hasText = (t?: string | null) => !!(t && t.trim().length > 0);

/** Every line-remark rule in one place, so create, update and the admin dialog agree. */
const refineItemRemark = (data: ItemRemarkInput, ctx: z.RefinementCtx) => {
  if (data.remarks && REMARKS_REQUIRING_TEXT.has(data.remarks) && !hasText(data.remarks_other_text)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["remarks_other_text"],
      message: data.remarks === "Other" ? "Text is required when Other is selected." : "A reason is required for this remark.",
    });
  }
  if ((data.remarks === "ExtraAmount" || data.remarks === "LessAmount") && !(Number(data.adjustment_amount) > 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["adjustment_amount"], message: "Enter the amount." });
  }
};

export const orderItemSchema = baseOrderItemSchema.superRefine(refineItemRemark);

export const updateOrderItemSchema = baseOrderItemSchema.extend({
  id: z.number().int().positive().optional(),
  /** Which store to append this item to. Defaults to the order's first store. */
  store_id: z.number().int().positive().optional(),
}).superRefine(refineItemRemark);

const remarksTextRefine = (data: { remarks?: string | null; remarks_other_text?: string | null }) =>
  !data.remarks || !REMARKS_REQUIRING_TEXT.has(data.remarks) ||
  !!(data.remarks_other_text && data.remarks_other_text.trim().length > 0);

/** One store within an order: its own address, its own PO, its own line items. */
export const createOrderStoreSchema = z.object({
  store_name: z.string().min(1).max(100),
  location: z.string().min(1).max(100),
  po_number: z.string().max(50).optional().nullable(),
  /** Direct install: the lines are fitted with no printing (2026-12-13). */
  no_printing: z.boolean().optional(),
  items: z.array(orderItemSchema).min(1),
});

/**
 * A client cannot hand over the same store twice under one order number. A store is its
 * name AND its location: a chain repeats a name across places, so "MG Road, Bengaluru"
 * and "MG Road, Pune" are two stores rather than one entered twice.
 */
const uniqueStores = (data: { stores: { store_name: string; location: string }[] }) => {
  const seen = new Set<string>();
  for (const s of data.stores) {
    const key = `${s.store_name.trim().toLowerCase()}\u0000${s.location.trim().toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
};
const uniqueStoresConfig = { message: "The same store at the same location appears more than once in this order.", path: ["stores"] };

/** Who the order is for when its client is the shared "Cash Customer" (owner, 2026-12-29). */
export const cashCustomerSchema = z.object({
  name: z.string().trim().min(2, "Enter the customer / client name.").max(100),
  phone: z.string().transform((v, ctx) => {
    const phone = tenDigitMobile(v);
    if (phone) return phone;
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Type a 10-digit Indian mobile number." });
    return z.NEVER;
  }),
  area: z.string().trim().min(1, "Enter the customer's area.").max(100),
});

export const createOrderSchema = z.object({
  /** The lead this order comes from: it is converted with the order (owner, 2026-12-27). */
  lead_id: z.number().int().positive().optional().nullable(),
  /** The client's request this order is opened for (owner, 2026-12-27). */
  request_id: z.number().int().positive().optional().nullable(),
  client_name: z.string().min(1).max(100),
  cash_customer: cashCustomerSchema.optional().nullable(),
  date: z.coerce.date().refine((d) => d.getTime() <= Date.now() + 86400000, "Date cannot be in the future"),
  /** Job-level PO covering the whole order. Per-store POs live on each store. */
  po_number: z.string().max(50).optional().nullable(),
  remarks: remarkEnum.optional().nullable(),
  remarks_other_text: z.string().max(500).optional().nullable(),
  /** Optional free remark the CSM adds to the order (not a closing remark). */
  order_remark: z.string().trim().max(1000).optional().nullable(),
  /** Up to 250 stores per order (owner, 2026-12-20; was 50). */
  stores: z.array(createOrderStoreSchema).min(1).max(250),
  /** Line items whose typed rate should also go on the client's rate card ("Update rate card"). */
  rate_card_updates: z.array(z.string().trim().max(200)).max(200).optional(),
  /** Why a rate is below the minimum; asked for only then (2026-12-28). */
  low_rate_reason: z.string().trim().min(3, "Write the reason for the low rate.").max(500).optional(),
  /** Kilometres and rate for an order Out of Base City whose lines carry no transportation. */
  transport: transportAskSchema.optional().nullable(),
})
  .refine(remarksTextRefine, { message: "A reason is required for this remark type.", path: ["remarks_other_text"] })
  .refine(uniqueStores, uniqueStoresConfig);

/**
 * An admin allots an order to a CSM, who adds the stores and items. A blank number takes the
 * next one in the series; a typed one must follow the order-number rule (validateCustomOrderNo).
 */
export const startOrderSchema = z.object({
  client_name: z.string().trim().min(1).max(100),
  cash_customer: cashCustomerSchema.optional().nullable(),
  csm_user_id: z.number().int().positive(),
  order_no: z.preprocess(
    (v) => (typeof v === "string" && !v.trim() ? null : v),
    z
      .string()
      .transform((v, ctx) => {
        const check = validateCustomOrderNo(v);
        if (!check.ok) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.error });
          return z.NEVER;
        }
        return check.order_no;
      })
      .nullable()
      .optional(),
  ),
});

/**
 * Line items only. Header fields (client, store, location, PO) have their own endpoints;
 * they are still parsed here so that sending one can be rejected with a message naming
 * the right endpoint, rather than silently ignored.
 */
export const updateOrderSchema = z.object({
  client_name: z.string().min(1).max(100).optional(),
  store_name: z.string().min(1).max(100).optional(),
  location: z.string().min(1).max(100).optional(),
  date: z.coerce.date().refine((d) => d.getTime() <= Date.now() + 86400000, "Date cannot be in the future").optional(),
  po_number: z.string().max(50).optional().nullable(),
  remarks: remarkEnum.optional().nullable(),
  remarks_other_text: z.string().max(500).optional().nullable(),
  items: z.array(updateOrderItemSchema).min(1),
  /** Line items whose typed rate should also go on the client's rate card ("Update rate card"). */
  rate_card_updates: z.array(z.string().trim().max(200)).max(200).optional(),
  /** Why a rate is below the minimum; asked for only then (2026-12-28). */
  low_rate_reason: z.string().trim().min(3, "Write the reason for the low rate.").max(500).optional(),
}).refine(remarksTextRefine, { message: "A reason is required for this remark type.", path: ["remarks_other_text"] });

/**
 * Order header fields. Every field is optional; `undefined` leaves it alone and an
 * explicit `null` on po_number clears it — which is how a wrongly-entered PO is removed.
 */
export const updateOrderDetailsSchema = z.object({
  client_name: z.string().min(1).max(100).optional(),
  cash_customer: cashCustomerSchema.optional(),
  po_number: z.string().max(50).optional().nullable(),
  remarks: remarkEnum.optional().nullable(),
  remarks_other_text: z.string().max(500).optional().nullable(),
  order_remark: z.string().trim().max(1000).optional().nullable(),
}).refine(remarksTextRefine, { message: "A reason is required for this remark type.", path: ["remarks_other_text"] });

/** Store header fields. Same null-clears-it convention on po_number. */
export const updateStoreSchema = z.object({
  store_name: z.string().min(1).max(100).optional(),
  location: z.string().min(1).max(100).optional(),
  po_number: z.string().max(50).optional().nullable(),
  transport: transportAskSchema.optional().nullable(),
});

/** POs of saved lines, all together. Null or blank clears one. */
export const linePosSchema = z.object({
  items: z.array(z.object({ id: z.number().int().positive(), po_number: z.string().trim().max(50).nullable() })).min(1).max(5000),
});

export const addStoreSchema = z.object({
  store_name: z.string().min(1).max(100),
  location: z.string().min(1).max(100),
  po_number: z.string().max(50).optional().nullable(),
  no_printing: z.boolean().optional(),
  transport: transportAskSchema.optional().nullable(),
});

/** Mark a store direct install (no printing) or take the mark off (2026-12-13). */
export const storePrintingSchema = z.object({ no_printing: z.boolean() });

export const invoiceSchema = z.object({
  invoice_no: z.string().min(1).max(50),
  bill_amount: z.coerce.number().min(0),
  /** In rupees, on top of bill_amount (owner, 2026-12-25). */
  tax_amount: z.coerce.number().min(0).max(99_999_999).multipleOf(0.01, "Use at most two decimals.").default(0),
  billing_date: z.coerce.date().refine((d) => d.getTime() <= Date.now() + 86400000, "Billing date cannot be in the future"),
  /** The stores this bill covers, if any. Bills belong to the order: none need be named (D13). */
  store_ids: z.array(z.number().int().positive()).default([]),
  /** The promotion the bill is for, for the Tax Invoice report (owner, 2027-01-02). */
  promo_name: z.string().trim().max(150, "The promo name can be up to 150 letters.").nullish(),
});

export const editBillingSchema = z.object({
  invoice_no: z.string().min(1).max(50).optional(),
  bill_amount: z.coerce.number().min(0).optional(),
  tax_amount: z.coerce.number().min(0).max(99_999_999).multipleOf(0.01, "Use at most two decimals.").optional(),
  billing_date: z.coerce.date().refine((d) => d.getTime() <= Date.now() + 86400000, "Billing date cannot be in the future").optional(),
  /** Re-scoping which stores an invoice covers (none is fine). Only while it is unpaid. */
  store_ids: z.array(z.number().int().positive()).optional(),
  /** Empty takes the name off. */
  promo_name: z.string().trim().max(150, "The promo name can be up to 150 letters.").nullish(),
});

export const editPaymentSchema = z.object({
  amount_received: z.coerce.number().min(0).optional(),
  payment_date: z.coerce.date().refine((d) => d.getTime() <= Date.now() + 86400000, "Payment date cannot be in the future").optional(),
});

export const followUpSchema = z.object({
  note: z.string().min(1).max(1000),
});

/**
 * Closing (normal or forced) always needs a written remark. Revised / Extra / Less belong to
 * lines and to the order's money, not to closing, so they are refused here.
 */
const closeRemarkEnum = z.enum(["Reprint", "Sample", "UnderWarranty", "FreeOfCost", "Recce", "Other"], {
  errorMap: () => ({ message: "Pick a closing remark: Reprint, Sample, Under Warranty, Free of Cost or Other." }),
});
const closeShape = z.object({
  remarks: closeRemarkEnum,
  remarks_other_text: z.string().trim().min(3, "Write a remark for closing this order.").max(500),
});
export const closeOrderSchema = closeShape;
/** Super Admin only. The order number is typed out, so the wrong order is never closed. */
export const forceCloseOrderSchema = closeShape.extend({ confirm_order_no: z.string({ required_error: "Type the order number to confirm." }).trim().min(1, "Type the order number to confirm.").max(50) });
export const cancelOrderSchema = z.object({ reason: z.string({ required_error: "Write why this order is cancelled." }).trim().min(3, "Write why this order is cancelled.").max(500) });
export const reopenOrderSchema = z.object({ reason: z.string().trim().min(3, "Write why you are reopening this order.").max(500) });

/**
 * Admin sets, confirms or clears a line remark. Clearing a CSM's proposal rejects it, and
 * `decision_note` (optional) is passed on to the CSM.
 */
export const itemLossRemarkSchema = z.object({
  remarks: itemRemarkEnum.nullable(),
  remarks_other_text: z.string().max(500).optional().nullable(),
  adjustment_amount: z.coerce.number().positive().optional().nullable(),
  decision_note: z.string().max(500).optional().nullable(),
  /** With Reprint: printed before its approval, first in every queue. */
  urgent: z.boolean().optional(),
}).superRefine(refineItemRemark);

/**
 * A CSM asks for Reprint, Sample, Under Warranty, Free of Cost or Other on a saved line (via
 * Change Request). Extra / Less are still accepted by the schema only so the handler can
 * answer that they belong to the whole order.
 */
const reprintNumber = z.number().finite().max(99_999_999.99).multipleOf(0.01);
const reprintItemSchema = z.object({
  media: z.string().trim().min(1).max(200),
  width_inches: reprintNumber.nonnegative().default(0),
  height_inches: reprintNumber.nonnegative().default(0),
  qty: reprintNumber.positive(),
  rate: reprintNumber.positive(),
}).strict();
export type ReprintItem = z.infer<typeof reprintItemSchema>;

export const itemAdjustmentRequestSchema = z.object({
  type: z.enum(["Reprint", "Sample", "UnderWarranty", "FreeOfCost", "Recce", "Other", "ExtraAmount", "LessAmount"]),
  amount: z.coerce.number().positive().optional().nullable(),
  reprint_item: reprintItemSchema.optional(),
  /** With Reprint: printed before its approval, first in every queue. */
  urgent: z.boolean().optional(),
  reason: z.string().trim().min(3, "Write the reason, so the admin can decide without calling you.").max(500),
}).refine((data) => (data.type === "Reprint") === !!data.reprint_item, {
  path: ["reprint_item"],
  message: "Add a replacement line for a reprint only.",
});

/** A whole-order Extra / Less Amount, placed on one store so its invoice carries it. */
export const orderAdjustmentSchema = z.object({
  order_store_id: z.number().int().positive(),
  type: amountAdjustmentEnum,
  amount: z.coerce.number().positive(),
  reason: z.string().trim().min(3, "Write the reason, so the admin can decide without calling you.").max(500),
});

/** Admin approves (optionally with an edited figure) or rejects (with a note) a request. */
export const decideAdjustmentSchema = z.object({
  action: z.enum(["approve", "reject"]),
  amount: z.coerce.number().positive().optional(),
  note: z.string().max(500).optional().nullable(),
}).refine((d) => d.action !== "reject" || hasText(d.note), {
  message: "A reason is required when rejecting.",
  path: ["note"],
});

export const flagItemSchema = z.object({
  is_flagged: z.boolean(),
  flag_reason: z.string().max(500).optional().nullable(),
}).refine(
  (data) => !data.is_flagged || (data.flag_reason && data.flag_reason.trim().length > 0),
  { message: "A reason is required when flagging an item.", path: ["flag_reason"] }
);

/**
 * Line items of one order given to a machine, or to several at once (`machine_ids`). `release`
 * also takes back a line an operator has.
 */
export const itemsMachineSchema = z.object({
  item_ids: z.array(z.number().int().positive()).min(1).max(500),
  machine_id: z.number().int().positive().optional(),
  machine_ids: z.array(z.number().int().positive()).min(1).max(10).optional(),
  release: z.boolean().optional(),
}).refine((v) => v.machine_id || v.machine_ids, { message: "Pick a machine.", path: ["machine_id"] });

/**
 * Where an order's design files sit on the office network, e.g. \\\\SERVER\\Designs\\ORD-12.
 * Windows' "Copy as path" wraps it in quotes, which are taken off. Empty clears it.
 */
export const designPathSchema = z.object({
  path: z
    .string()
    .transform((s) => s.trim().replace(/^"+|"+$/g, "").trim())
    .pipe(z.string().max(500, "Keep the location within 500 characters.").refine((s) => !/[\r\n\t]/.test(s), "Enter one location, on one line."))
    .nullable()
    .transform((s) => s || null),
});

export const completeItemSchema = z.object({
  confirmation_reason: z.string().trim().min(1).max(500).optional(),
  production_completed: z.boolean(),
  /** An operator on a line with several machines: the one they finished. */
  machine_id: z.number().int().positive().optional(),
});

/** Production Manager: mark whole orders, or chosen items on them, as produced. */
export const completeProductionSchema = z.object({
  confirmation_reason: z.string().trim().min(1).max(500),
  unassigned_worker_id: z.number().int().positive().optional(),
  orders: z
    .array(
      z.object({
        order_id: z.number().int().positive(),
        /** Left out: every open item on the order. */
        item_ids: z.array(z.number().int().positive()).min(1).max(1000).optional(),
      })
    )
    .min(1)
    .max(200),
});

/** A production team member sends back an item given to them by mistake. */
export const returnItemSchema = z.object({
  reason: z.string().trim().min(3, "Say why in a few words.").max(500),
});

/** Accounts reminds CSMs to send invoice details for these orders. */
export const invoiceReminderSchema = z.object({
  order_ids: z.array(z.number().int().positive()).min(1).max(200),
});

export const paymentSchema = z.object({
  amount_received: z.coerce.number().min(0),
  payment_date: z.coerce.date().refine((d) => d.getTime() <= Date.now() + 86400000, "Payment date cannot be in the future"),
});

/** Single source of truth for assignable roles — keep in sync with the Prisma Role enum. */
export const roleEnum = z.enum([
  "ADMIN",
  "OPERATION_MANAGER",
  "CSM",
  "ACCOUNTS",
  "PRODUCTION",
  "PRODUCTION_MANAGER",
  "COST_CONTROL_MANAGER",
  "OPERATIONS_HEAD",
  "DESIGNER",
  "PASTER",
  "HELPER",
  "DRIVER",
  "TELECALLER",
  "BRANCH_MANAGER",
  "PETTY_CASH_EXECUTIVE",
  "INVENTORY_EXECUTIVE",
]);

/** The roles an Operation Manager may hand out: field staff only. */
export const fieldRoleEnum = z.enum(["PASTER", "HELPER", "DRIVER"]);

/**
 * An Indian mobile number, normalised to E.164 (+91XXXXXXXXXX) so WhatsApp can use it
 * as-is. Accepts "98765 43210", "09876543210", "919876543210" and "+91 98765-43210".
 */
export const indianMobile = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ""))
  .transform((v) => v.replace(/^\+?91(?=\d{10}$)/, "").replace(/^0(?=\d{10}$)/, ""))
  .refine((v) => /^[6-9]\d{9}$/.test(v), "Enter a 10-digit Indian mobile number")
  .transform((v) => `+91${v}`);

/** An email address on a user form, stored lower-case. */
const userEmail = z.string().trim().toLowerCase().email("Enter a valid email address").max(200);

const empCode = z.string().trim().min(1).max(20);
/**
 * Usernames are kept in capitals (CHECK user_username_upper), so whatever case is typed is
 * trimmed and upper-cased before it is checked and stored.
 */
const username = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(
    z
      .string()
      .min(3, "Username must be at least 3 characters")
      .max(50, "Username can be up to 50 characters")
      .regex(/^[A-Z0-9_]+$/, "Username can only have letters, numbers and underscores")
      // DELETED_<id> is what a permanently deleted account becomes; taking it would make
      // that delete fail.
      .refine((v) => !v.startsWith("DELETED_"), "Usernames can't start with DELETED_"),
  );

/** A CSM's own code (e.g. 300), separate from the employee code. Stored in capitals. */
const csmCodeValue = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(
    z
      .string()
      .min(1, "Enter the CSM code")
      .max(20, "CSM code can be up to 20 characters")
      .regex(/^[A-Z0-9]+$/, "CSM code can only have letters and numbers"),
  );

export const createFieldStaffSchema = z.object({
  name: z.string().trim().min(1).max(100),
  username,
  password: z.string().min(8),
  role: fieldRoleEnum,
  phone: indianMobile,
  email: userEmail,
  emp_code: empCode.optional().nullable(),
});

export const updateFieldStaffSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  /** The super admin may correct a username after the account is made (2026-11-15). */
  username: username.optional(),
  role: fieldRoleEnum.optional(),
  phone: indianMobile,
  email: userEmail,
  emp_code: empCode.optional().nullable(),
});

export const areaSchema = z.object({
  name: z.string().trim().min(1).max(100),
  locality: z.enum(["LOCAL", "NON_LOCAL"]),
  district: z.string().trim().max(100).optional().nullable(),
  needs_confirmation: z.boolean().optional(),
  is_active: z.boolean().optional(),
});

export const vehicleSchema = z.object({
  reg_no: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .transform((v) => v.toUpperCase().replace(/\s+/g, " ")),
  type: z.string().trim().min(1).max(50),
  usual_driver_id: z.number().int().positive().optional().nullable(),
  /** A driver without a login. */
  driver_name: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  is_active: z.boolean().optional(),
  /** Every fuel card the vehicle holds; left out, they stay as they are. */
  card_ids: z.array(z.number().int().positive()).max(100).optional(),
});

export const fuelCardSchema = z.object({
  bank_name: z.string().trim().min(1).max(100),
  short_name: z.string().trim().min(1).max(50),
  is_active: z.boolean().optional(),
  /** Every vehicle that has the card; left out, they stay as they are. */
  vehicle_ids: z.array(z.number().int().positive()).max(1000).optional(),
});

export const csmCodeSchema = z.object({
  code: z.string().trim().min(1).max(20).transform((v) => v.toUpperCase()),
  kind: z.enum(["CSM", "TEAM", "BRANCH", "UNKNOWN"]),
  label: z.string().trim().max(100).optional().nullable(),
  user_id: z.number().int().positive().optional().nullable(),
  is_active: z.boolean().optional(),
});

/** A new CSM must come with their CSM code; other roles leave it out. */
/** Null for head office; left out keeps the branch they have, or gives the default one. */
const branchId = z.number().int().positive().nullable().optional();

/** A branch's own details. Its short code stays, and it is not opened or closed here. */
export const branchSchema = z
  .object({
    name: z.string().trim().min(2, "Enter the branch name").max(60),
    address: z.string().trim().max(300).transform((v) => v || null).nullable(),
    phone: z.string().trim().max(40).transform((v) => v || null).nullable(),
    /** Where the office is: a CSM's login farther away than the radius is marked. */
    office_lat: z.number().min(-90).max(90).nullable(),
    office_lng: z.number().min(-180).max(180).nullable(),
    office_radius_m: z.number().int().min(50, "The distance is at least 50 metres.").max(5000, "The distance is at most 5,000 metres."),
  })
  .partial()
  .strict()
  .refine((b) => (b.office_lat === undefined) === (b.office_lng === undefined) && (b.office_lat == null) === (b.office_lng == null), "Give both parts of the office location.");

/** A person's own office timing, whatever their role (owner, 2027-01-02), and the day it counts from: today when left out. Both empty: the timing of their role. */
const ownTiming = { shift_in: z.string().nullable().optional(), shift_out: z.string().nullable().optional(), shift_from: realDay.nullish() };
const checkOwnTiming = (v: { shift_in?: string | null; shift_out?: string | null }, ctx: z.RefinementCtx) => {
  const message = !v.shift_in && !v.shift_out ? null : !v.shift_in || !v.shift_out ? "Give both times of the person's own timing, or none." : shiftProblem({ in: v.shift_in, out: v.shift_out });
  if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["shift_in"], message });
};

export const createUserSchema = z
  .object({
    name: z.string().min(1).max(100),
    username,
    password: z.string().min(8),
    role: roleEnum,
    /** More roles the person holds (D16); the admin may tick any combination. */
    extra_roles: z.array(roleEnum).max(9).optional(),
    phone: indianMobile,
    email: userEmail,
    csm_code: csmCodeValue.optional().nullable(),
    branch_id: branchId,
    ...ownTiming,
  })
  .superRefine((v, ctx) => {
    checkOwnTiming(v, ctx);
    if ((v.role === "CSM" || v.extra_roles?.includes("CSM")) && !v.csm_code) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["csm_code"], message: "Enter the CSM code" });
    }
  });

/**
 * The CSM code is optional on edit, so CSMs who never had one still save. `replace_csm_code`
 * names the code the new one takes over from; without it the new code is added alongside.
 */
export const updateUserSchema = z.object({
  can_manage_client_logins: z.boolean().optional(),
  name: z.string().min(1).max(100),
  username,
  role: roleEnum,
  /** More roles the person holds (D16). Left out keeps them; an empty list removes them. */
  extra_roles: z.array(roleEnum).max(9).optional(),
  phone: indianMobile,
  email: userEmail,
  whatsapp_opt_out: z.boolean().optional(),
  csm_code: csmCodeValue.optional().nullable(),
  replace_csm_code: z.string().trim().max(20).transform((v) => v.toUpperCase()).optional().nullable(),
  /** Company employee code; null clears it, left out keeps it. */
  emp_code: empCode.optional().nullable(),
  branch_id: branchId,
  ...ownTiming,
}).superRefine(checkOwnTiming);

/** Admin-initiated password reset for another account. */
export const resetPasswordSchema = z.object({
  new_password: z.string().min(8),
});

/** Username, email and mobile are the admin's to change, so sending them here is refused. */
export const updateMeSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  whatsapp_opt_out: z.boolean().optional(),
  current_password: z.string().optional(),
  new_password: z.string().min(8).optional(),
}).strict();

export const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

/** A calendar day as "YYYY-MM-DD" that really exists (no 2026-02-30). */
const dayString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), "Not a real date");

const optionalId = z.number().int().positive().optional().nullable();

/** Work given to an outside vendor ("Others" in the paster picker, 2026-12-25): both or neither. */
const subVendorFields = {
  sub_vendor_name: z.string().trim().max(100).optional().nullable(),
  sub_vendor_phone: z.union([z.literal(""), indianMobile]).optional().nullable(),
};
const vendorComplete = (j: { sub_vendor_name?: string | null; sub_vendor_phone?: string | null }) => !j.sub_vendor_name === !j.sub_vendor_phone;
const VENDOR_MESSAGE = { message: "Enter the sub vendor's name and number.", path: ["sub_vendor_name"] };

export const workJobSchema = z
  .object({
    order_id: optionalId,
    /** A custom job (2026-12-27): the store or place, in place of an order and a CSM. */
    custom_name: z.string().trim().max(100).optional().nullable(),
    store_ids: z.array(z.number().int().positive()).max(250).default([]),
    start_date: dayString,
    end_date: dayString.optional().nullable(),
    /** The CSM the job is for; an order raised by a CSM supplies it when left out. */
    csm_user_id: optionalId,
    csm2_code_id: optionalId,
    work_details: z.string().trim().max(500).optional().nullable(),
    locality: z.enum(["LOCAL", "NON_LOCAL"]).optional().nullable(),
    /** Picked from the active areas (Master Library); a name not in the list is refused. */
    area_name: z.string().trim().max(100).optional().nullable(),
    route: z.string().trim().max(200).optional().nullable(),
    extra_tag: z.string().trim().max(20).optional().nullable(),
    instructions: z.string().trim().max(1000).optional().nullable(),
    allow_double_booking: z.boolean().default(false),
    /**
     * Any number of Pasters, Helpers and Drivers, or nobody yet (Q17/Q18). The cap is above the
     * whole field staff and only stops junk input.
     */
    member_roles: z.record(fieldRoleEnum).optional(),
    member_ids: z.array(z.number().int().positive()).max(300).default([]),
    ...subVendorFields,
  })
  .refine(vendorComplete, VENDOR_MESSAGE)
  .refine((j) => !j.end_date || j.end_date >= j.start_date, { message: "End date cannot be before start date", path: ["end_date"] })
  .refine((j) => new Set(j.member_ids).size === j.member_ids.length, { message: "The same person is listed twice", path: ["member_ids"] })
  .refine((j) => !j.custom_name || !j.order_id, { message: "A custom job has no order", path: ["order_id"] });

/** A custom job a field person asks for. The approver may change any of it. */
export const customJobRequestSchema = z.object({
  name: z.string().trim().min(2, "Write the store name").max(100),
  area_name: z.string().trim().min(1, "Pick the area").max(100),
  work_details: z.string().trim().max(500).optional().nullable(),
  work_date: dayString,
});

/** One client's order from the upload review screen. An admin names its CSM. */
export const bulkOrderSchema = z
        .object({
          client_name: z.string().trim().min(1).max(100),
          date: dayString,
          csm_user_id: z.number().int().positive().optional(),
          stores: z
            .array(
              z.object({
                store_name: z.string().trim().min(1).max(100),
                location: z.string().trim().min(1).max(100),
                items: z
                  .array(
                    z.object({
                      media: z.string().trim().min(1).max(100),
                      // 0 only for a line item charged by the piece (sizeProblem in utils/line-money.ts).
                      width_inches: z.number().nonnegative().default(0),
                      height_inches: z.number().nonnegative().default(0),
                      qty: z.number().int().positive(),
                      rate: z.number().positive(),
                      /** A line remark from the sheet (D20): the losses, Recce or Other. */
                      remarks: z.enum(["Reprint", "Sample", "UnderWarranty", "FreeOfCost", "Recce", "Other"]).optional().nullable(),
                      remarks_other_text: z.string().trim().max(500).optional().nullable(),
                    })
                    .refine((i) => i.remarks !== "Other" || !!i.remarks_other_text, { message: "Write the reason for the Other remark.", path: ["remarks_other_text"] }),
                  )
                  .min(1),
              }),
            )
            .min(1)
            .max(50),
          /** The sheet's kilometres and rate, for an order Out of Base City (owner, 2026-12-29). */
          transport: transportAskSchema.optional().nullable(),
        })
        .refine(uniqueStores, uniqueStoresConfig);

/** The orders on the upload review screen, one per client. */
export const bulkOrdersSchema = z.object({ orders: z.array(bulkOrderSchema).min(1).max(200), low_rate_reason: z.string().trim().min(3, "Write the reason for the low rate.").max(500).optional(), /** For one order whose sheet had none. */ transport: transportAskSchema.optional().nullable() });

/** What a CSM may change on a job they own: its work details, and which of their orders it is on. */
export const csmJobSchema = z.object({
  work_details: z.string().trim().max(500).optional().nullable(),
  order_id: z.number().int().positive().optional(),
});

export const workJobStatusSchema = z
  .object({
    status: z.enum(["ASSIGNED", "STARTED", "COMPLETED", "HOLD", "CANCELLED"]),
    reason: z.string().trim().max(300).optional().nullable(),
  })
  .refine((v) => v.status !== "CANCELLED" || !!v.reason, { message: "Give a reason for cancelling", path: ["reason"] });

export const dayQuery = dayString;

/**
 * Route Plan (D19): one date, one team, several orders in visit order. Each stop becomes a job;
 * the team and date are shared, the rest is per stop.
 */
export const routePlanSchema = z
  .object({
    date: dayString,
    member_roles: z.record(fieldRoleEnum).optional(),
    member_ids: z.array(z.number().int().positive()).max(50),
    ...subVendorFields,
    stops: z
      .array(
        z.object({
          order_id: z.number().int().positive(),
          store_ids: z.array(z.number().int().positive()).max(250).default([]),
          area_name: z.string().trim().max(100).optional().nullable(),
          locality: z.enum(["LOCAL", "NON_LOCAL"]).optional().nullable(),
          work_details: z.string().trim().max(500).optional().nullable(),
          instructions: z.string().trim().max(1000).optional().nullable(),
          /** The grid tag (e.g. CN), as on a single job. */
          extra_tag: z.string().trim().max(20).optional().nullable(),
          csm_user_id: optionalId,
        }),
      )
      .min(2, "A route plan has at least two orders. Use a single job for one.")
      .max(15),
    /** Book the team even if they already have other work that day. */
    allow_double_booking: z.boolean().default(false),
  })
  .refine(vendorComplete, VENDOR_MESSAGE)
  .refine((p) => p.member_ids.length > 0 || !!p.sub_vendor_name, { message: "Pick the team.", path: ["member_ids"] })
  .refine((p) => new Set(p.member_ids).size === p.member_ids.length, { message: "The same person is listed twice", path: ["member_ids"] })
  .refine((p) => new Set(p.stops.map((s) => s.order_id)).size === p.stops.length, { message: "The same order is listed twice", path: ["stops"] });

/** Leave runs over whole days; to_date may be left out for one day. */
export const leaveSchema = z
  .object({
    user_id: z.number().int().positive(),
    from_date: dayString,
    to_date: dayString.optional().nullable(),
    reason: z.string().trim().max(300).optional().nullable(),
    /** Save even though the person is already on jobs over these dates. */
    acknowledge_jobs: z.boolean().default(false),
  })
  .refine((l) => !l.to_date || l.to_date >= l.from_date, { message: "To date cannot be before from date", path: ["to_date"] });

export const leaveCancelSchema = z.object({
  reason: z.string().trim().min(2, "Give a reason for cancelling").max(300),
});

/** A field-staff member asking for their own leave; the reason is required. */
export const leaveRequestSchema = z
  .object({
    from_date: dayString,
    to_date: dayString.optional().nullable(),
    reason: z.string().trim().min(2, "Say why you need the leave").max(300),
  })
  .refine((l) => !l.to_date || l.to_date >= l.from_date, { message: "To date cannot be before from date", path: ["to_date"] });

export const leaveDecisionSchema = z
  .object({
    status: z.enum(["APPROVED", "REJECTED"]),
    reason: z.string().trim().max(300).optional().nullable(),
    /** Approve even though the person is already on jobs over these dates. */
    acknowledge_jobs: z.boolean().default(false),
  })
  .refine((d) => d.status === "APPROVED" || (d.reason?.length ?? 0) >= 2, { message: "Give a reason for rejecting", path: ["reason"] });

/** A correction to one overtime entry: the real logout of a missed one, or (Admin) the hours. */
export const overtimeEditSchema = z
  .object({
    out_at: z.coerce.date().optional(),
    minutes: z.number().int().min(1).max(480, "Overtime counts at most 8 hours").optional(),
    reason: z.string().trim().min(3, "Give the reason for the change").max(300),
  })
  .refine((o) => (o.out_at === undefined) !== (o.minutes === undefined), { message: "Enter the logout time or the hours", path: ["minutes"] });

export const overtimeDecisionSchema = z
  .object({
    ids: z.array(z.number().int().positive()).min(1).max(200),
    status: z.enum(["APPROVED", "REJECTED"]),
    reason: z.string().trim().max(300).optional().nullable(),
  })
  .refine((d) => d.status !== "REJECTED" || !!d.reason, { message: "Give a reason for rejecting", path: ["reason"] });

/** What field staff may do to their own job from My Work. */
export const myJobStatusSchema = z
  .object({
    /** HOLD / CANCELLED / REJECTED are asks: the job goes on hold and the OM decides. */
    status: z.enum(["STARTED", "COMPLETED", "HOLD", "CANCELLED", "REJECTED"]),
    note: z.string().trim().max(500).optional().nullable(),
  })
  .refine((v) => v.status === "STARTED" || v.status === "COMPLETED" || (v.note ?? "").trim().length >= 3, {
    message: "Give a reason.",
    path: ["note"],
  });

/** A CSM (or the OM / admin) sends the team back to a completed job. */
export const sendBackJobSchema = z.object({
  reason: z.string().trim().min(3, "Say what needs redoing.").max(500),
  /** The day the team should go back; today if left out. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/* ---------------------------------------------------------------- payment requests */

const rupees = z
  .number({ invalid_type_error: "Enter an amount" })
  .positive("Amount must be more than zero")
  .max(99_999_999.99, "Amount is too large")
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "Use at most 2 decimals");

export const UPI_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,255}@[a-z][a-z0-9.-]{1,63}$/;
/** Indian mobile numbers, the only kind UPI links to: 10 digits starting 6–9. */
export const UPI_MOBILE_PATTERN = /^[6-9]\d{9}$/;

/**
 * A payee is paid to a UPI ID (name@bank) or to a UPI-linked mobile number. Returns the
 * value as stored: a lower-cased UPI ID, or the bare 10 digits with any +91 / 0 dropped.
 */
export function normaliseUpi(method: "UPI_ID" | "MOBILE", raw: string): { ok: true; value: string } | { ok: false; error: string } {
  if (method === "MOBILE") {
    const digits = raw.replace(/[\s()-]/g, "").replace(/^(\+91|91|0)(?=\d{10}$)/, "");
    return UPI_MOBILE_PATTERN.test(digits)
      ? { ok: true, value: digits }
      : { ok: false, error: "Enter the 10-digit mobile number linked to UPI, e.g. 98765 43210" };
  }
  const id = raw.trim().toLowerCase();
  return UPI_ID_PATTERN.test(id) ? { ok: true, value: id } : { ok: false, error: "Enter a UPI ID like name@bank" };
}

/** Checks upi_id against the chosen method and stores it in its normal form. A QR has no number. */
function withUpi<T extends { upi_method: "UPI_ID" | "MOBILE" | "QR"; upi_id?: string | null }>(v: T, ctx: z.RefinementCtx): T {
  if (v.upi_method === "QR") return { ...v, upi_id: null };
  // Left blank only for someone named by the CSM; the handler checks whose request it is.
  if (!v.upi_id) return { ...v, upi_id: null };
  const r = normaliseUpi(v.upi_method, v.upi_id);
  if (!r.ok) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["upi_id"], message: r.error });
    return z.NEVER;
  }
  return { ...v, upi_id: r.value };
}

/** The parts of a request the requester fills in, and may correct when it is returned. */
const paymentRequestFields = {
  amount: rupees,
  /** The form offers MOBILE and QR (owner, 2026-12-30). UPI_ID is still read, from pages opened before then. */
  upi_method: z.enum(["UPI_ID", "MOBILE", "QR"]).default("UPI_ID"),
  upi_id: z.string().trim().max(300).optional().nullable(),
  /** With QR, for someone given by name: the photo as base64. Field staff use the one they saved. */
  qr: z.object({ data: z.string().min(1).max(2_900_000) }).optional().nullable(),
  category: z.enum([
    "GENERAL", "SCAFFOLDING", "TRANSPORTATION", "TRAVELING", "SALARY_ADVANCE", "SALARY_AMOUNT", "OTHER",
    // Not offered since 2026-12-22, still on older requests.
    "TRAVEL", "MATERIAL", "LABOUR", "FOOD", "ADVANCE",
  ]).optional().nullable(),
  purpose: z.string().trim().min(3, "Say what the money is for").max(300),
  remarks: z.string().trim().max(1000).optional().nullable(),
};

export const paymentRequestSchema = z.object({
  ...paymentRequestFields,
  order_id: z.number().int().positive(),
  work_job_id: optionalId,
  bill_details_required: z.boolean(),
  /** A CSM asking for the paster, helper or driver on the order, or for someone else by name. */
  payee_id: optionalId,
  payee_name: z.string().trim().min(2, "Enter the person's name").max(100).optional().nullable(),
  /** "No need to submit details": the bill comes with the request. The file as base64. */
  bill: z.object({ name: z.string().max(300), data: z.string().min(1).max(7_000_000) }).optional().nullable(),
  /** A fresh value per form, so a double click or a retry creates one request. */
  idempotency_key: z.string().trim().min(8).max(100),
}).refine((v) => !(v.payee_id && v.payee_name), { message: "Pick one person to pay.", path: ["payee_name"] }).transform(withUpi);

export const paymentNoteSchema = z.object({
  note: z.string().trim().max(500).optional().nullable(),
});

/** What Cost Control picks on approval: the company account the money goes from. */
export const paymentApproveSchema = z.object({
  bank_id: z.number().int().positive().optional().nullable(),
});

/** What was really spent of the money paid out, entered by the requester. */
export const paymentExpenseSchema = z.object({
  amount: z.number().finite().min(0, "Enter the amount spent").max(99_999_999).transform((n) => Math.round(n * 100) / 100),
  note: z.string().trim().max(500).optional().nullable(),
});

/** Closing with a balance: how it was settled. */
export const paymentCloseSchema = z.object({
  balance_note: z.string().trim().max(500).optional().nullable(),
});

const moneyKey = z.string().trim().min(8).max(100);
const reference = z.preprocess(
  (v) => (typeof v === "string" && !v.trim() ? null : v),
  z.string().trim().min(4, "Enter the full UTR or bank reference, or leave it blank").max(64).optional().nullable(),
);

/** More money sent on a request already paid (owner, 2026-12-24). */
export const paymentExtraSchema = z.object({
  amount: rupees,
  bank_id: z.number({ required_error: "Pick the bank this is paid from.", invalid_type_error: "Pick the bank this is paid from." }).int().positive(),
  payment_reference: reference,
  note: z.string({ required_error: "Say why more is being paid." }).trim().min(3, "Say why more is being paid.").max(500),
  idempotency_key: moneyKey,
});

/** Money the person paid sent back (owner, 2026-12-24). */
export const paymentReturnSchema = z.object({
  amount: rupees,
  bank_id: z.number({ required_error: "Pick the bank it came into.", invalid_type_error: "Pick the bank it came into." }).int().positive(),
  payment_reference: reference,
  note: z.string().trim().max(500).optional().nullable(),
  idempotency_key: moneyKey,
});

const bankMoney = z.number({ invalid_type_error: "Enter the amount" }).finite().transform((n) => Math.round(n * 100) / 100);

/** What is in each bank now, typed in by Cost Control. An overdrawn account is below zero. */
export const bankBalancesSchema = z.object({
  balances: z
    .array(z.object({ bank_id: z.number().int().positive(), balance: bankMoney.refine((n) => Math.abs(n) <= 99_999_999_999, "That amount is too large") }))
    .min(1, "Enter at least one balance.")
    .max(100)
    .refine((rows) => new Set(rows.map((r) => r.bank_id)).size === rows.length, "Each bank can be entered once."),
});

/** Money that came into a bank, added to its balance. */
export const bankMoneyInSchema = z.object({
  amount: bankMoney.refine((n) => n > 0, "Enter the amount that came in").refine((n) => n <= 99_999_999_999, "That amount is too large"),
  note: z.string().trim().max(500).optional().nullable(),
  idempotency_key: moneyKey,
});

/** A company bank account payments are made from. */
export const bankSchema = z.object({
  account_name: z.string().trim().min(2, "Enter the account name").max(120),
  account_number: z.string().trim().regex(/^\d{6,18}$/, "An account number is 6 to 18 digits"),
  bank_name: z.string().trim().min(2, "Enter the bank name").max(120),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "An IFSC code looks like ABCD0123456"),
  short_name: z.string().trim().min(2, "Enter a short name").max(30, "Keep the short name under 30 letters"),
});

/** An employee's own bank account (owner, 2026-12-31). Every detail is optional on its own; a blank one is saved as "". */
export const employeeBankSchema = z.object({
  account_name: z.string().trim().max(120).regex(/^(.{2,})?$/, "Enter the account holder's full name").default(""),
  account_number: z.string().trim().regex(/^(\d{6,18})?$/, "An account number is 6 to 18 digits").default(""),
  bank_name: z.string().trim().max(120).regex(/^(.{2,})?$/, "Enter the bank's full name").default(""),
  ifsc: z.string().trim().toUpperCase().regex(/^([A-Z]{4}0[A-Z0-9]{6})?$/, "An IFSC code looks like ABCD0123456").default(""),
  /** The mobile number their UPI payments go to (owner, 2027-01-01), kept as ten digits. Left out, the saved one stays. */
  upi_number: z
    .string()
    .trim()
    .max(20, "Enter a 10-digit mobile number for UPI, e.g. 98765 43210")
    .transform((v, ctx) => {
      if (!v) return "";
      const r = normaliseUpi("MOBILE", v);
      if (r.ok) return r.value;
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: r.error });
      return z.NEVER;
    })
    .optional(),
});

/** Sending a rejected request, or one sent back, again: the requester may correct the details (not the route or who is paid). */
export const paymentResubmitSchema = z.object({
  ...paymentRequestFields,
  note: z.string().trim().max(500).optional().nullable(),
}).transform(withUpi);

export const paymentMarkPaidSchema = z.object({
  /** Defaults to the amount asked for. */
  paid_amount: rupees.optional().nullable(),
  /** The bank picked at approval, unless the money went from another one. */
  bank_id: z.number().int().positive().optional().nullable(),
  /** Optional; blank means none was given. */
  payment_reference: z.preprocess(
    (v) => (typeof v === "string" && !v.trim() ? null : v),
    z.string().trim().min(4, "Enter the full UTR or bank reference, or leave it blank").max(64).optional().nullable(),
  ),
  /** Where it was sent, when the request came without a number. */
  upi_method: z.enum(["UPI_ID", "MOBILE"]).default("MOBILE"),
  upi_id: z.string().trim().max(300).optional().nullable(),
  /** The QR the payer was looking at, so a QR replaced meanwhile is not taken as the one paid. */
  qr_id: z.number().int().positive().optional().nullable(),
  note: z.string().trim().max(500).optional().nullable(),
}).transform(withUpi);
