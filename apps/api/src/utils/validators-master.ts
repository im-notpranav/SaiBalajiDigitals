import { z } from "zod";
import { MAX_MACHINES_PER_LINE } from "./line-machines";
import { CODE_PATTERN, cleanCode, cleanName } from "./master-names";
import { STATES, stateOf } from "./states";

/** Request bodies for the Master Library (see controllers/master-library.controller.ts). */

const name = (max: number) =>
  z.preprocess((v) => (typeof v === "string" ? cleanName(v) : v), z.string().min(1, "Type a name.").max(max, `Up to ${max} letters.`));

/** Blank means no code. Codes are kept in capitals. */
const code = z.preprocess(
  (v) => (typeof v === "string" ? cleanCode(v) || null : v),
  z.string().regex(CODE_PATTERN, "Code can only have letters, numbers, - and _ (up to 30).").nullable(),
);

const district = z.preprocess(
  (v) => (typeof v === "string" ? cleanName(v) || null : v),
  z.string().max(100, "Up to 100 letters.").nullable(),
);

/** Optional free text: blank means none. */
const opt = (max: number) =>
  z.preprocess((v) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") || null : v), z.string().max(max, `Up to ${max} letters.`).nullable()).optional();

/** A GSTIN: 2-digit state, PAN, entity number, Z, check character. Kept in capitals. */
export const GSTIN_PATTERN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const gstin = z
  .preprocess(
    (v) => (typeof v === "string" ? v.replace(/\s+/g, "").toUpperCase() || null : v),
    z.string().regex(GSTIN_PATTERN, "GSTIN must be 15 characters, like 36ABCDE1234F1Z5.").nullable(),
  )
  .optional();

/** A state, spelt as the list has it. A location may still carry one typed before the list (owner, 2026-12-30). */
export const anyState = z.preprocess(
  (v) => (typeof v === "string" ? (stateOf(v) ?? (v.trim().replace(/\s+/g, " ") || null)) : v),
  z.string().max(60, "Up to 60 letters.").nullable(),
).optional();
/** A client's state is always one of the list. */
const clientState = anyState.refine((v) => v == null || STATES.includes(v), "Pick the state from the list.");

/** A client's contact details, from the client sheet. */
const clientDetails = {
  short_name: opt(100),
  address: opt(500),
  state: clientState,
  gstin,
  contact_person: opt(100),
  contact_number: opt(30),
  email: opt(200),
  csm_name: opt(100),
};

/** A new location needs its type, district and state (owner, 2026-12-22). */
export function newLocationProblem(d: { locality?: string | null; district?: string | null; state?: string | null }): string | null {
  if (!d.locality) return "Pick Base City or Out of Base City.";
  if (!d.district?.trim()) return "Enter the district.";
  if (!d.state?.trim()) return "Enter the state.";
  return null;
}

/**
 * What a new client must carry (2026-12-14): full name, short name, address, state, GSTIN, contact
 * person, phone and email. A No Bill client has no GSTIN (owner, 2026-12-29). Older clients from the sheet may lack them; this runs on create only.
 * Returns the first problem in words, or null.
 */
export function newClientProblem(d: {
  short_name?: string | null;
  address?: string | null;
  state?: string | null;
  gstin?: string | null;
  contact_person?: string | null;
  contact_number?: string | null;
  email?: string | null;
  is_cash?: boolean;
  no_bill?: boolean;
}): string | null {
  // A cash customer needs only its name, area (kept as the address) and phone (owner, 2026-12-28).
  if (d.is_cash) {
    const gaps = [...(d.address?.trim() ? [] : ["area"]), ...(d.contact_number?.trim() ? [] : ["phone number"])];
    if (gaps.length) return `A cash customer needs its ${gaps.join(" and ")}.`;
    const n = String(d.contact_number).replace(/\D/g, "").length;
    return n < 10 || n > 12 ? "The phone number needs 10 digits (or 11–12 with the code)." : null;
  }
  const need: [keyof typeof d, string][] = [
    ["short_name", "short name"],
    ["address", "address"],
    ["state", "state"],
    ...(d.no_bill ? [] : ([["gstin", "GSTIN"]] as [keyof typeof d, string][])),
    ["contact_person", "contact person's name"],
    ["contact_number", "phone number"],
    ["email", "email"],
  ];
  const missing = need.filter(([k]) => !String(d[k] ?? "").trim()).map(([, label]) => label);
  if (missing.length) return `A new client needs its ${missing.join(", ")}.`;
  const digits = String(d.contact_number).replace(/\D/g, "");
  if (!stateOf(d.state)) return "Pick the state from the list.";
  if (digits.length < 10 || digits.length > 12) return "The phone number needs 10 digits (or 11–12 with the code).";
  if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(String(d.email).trim())) return "Give one valid email address.";
  return null;
}

/**
 * An Indian mobile as its ten digits, or null: "+91 98480 12345", "098480 12345" and "9848012345" are one
 * number (owner, 2026-12-29).
 */
export function indianMobile(raw: unknown): string | null {
  const typed = String(raw ?? "").trim();
  if (!/^\+?[\d\s().-]+$/.test(typed)) return null;
  return /^(?:0|91)?([6-9]\d{9})$/.exec(typed.replace(/\D/g, ""))?.[1] ?? null;
}

/** An HSN code of eight digits for goods, or an SAC code of six for services; or blank (owner, 2026-12-28). */
export const HSN_PATTERN = /^(\d{6}|\d{8})$/;
export const HSN_MESSAGE = "An HSN code has 8 digits, or 6 for a service (SAC).";
const hsn = z.preprocess(
  (v) => (typeof v === "string" ? v.replace(/\s+/g, "") || null : v),
  z.string().regex(HSN_PATTERN, HSN_MESSAGE).nullable(),
);
const standardRate = z.number().positive("The standard rate must be more than zero.").max(10_000_000).transform((n) => Math.round(n * 100) / 100).nullable();

export const masterKindSchema = z.enum(["CLIENT", "MEDIA", "LOCATION"]);
export const localitySchema = z.enum(["LOCAL", "NON_LOCAL"]);

/** Who looks after a client in one branch (owner, 2026-12-29). Null clears it. */
const branchCsm = z.object({
  branch_id: z.number().int().positive(),
  csm_user_id: z.number().int().positive().nullable(),
  backup_csm_user_id: z.number().int().positive().nullable(),
  backup_finance: z.boolean().optional(),
  backup_conversion: z.boolean().optional(),
});

export const clientEntrySchema = z.object({
  name: name(200),
  code: code.optional(),
  is_active: z.boolean().optional(),
  ...clientDetails,
  /** Its CSM in branches other than the default one, which has the plain fields below. */
  branch_csms: z.array(branchCsm).max(20).optional(),
  /** The CSM who owns the client, and an optional backup (D8). Null clears it. */
  csm_user_id: z.number().int().positive().nullable().optional(),
  backup_csm_user_id: z.number().int().positive().nullable().optional(),
  block_orders: z.boolean().optional(),
  pending_block_days: z.number().int().min(0).max(3650).optional(),
  payment_block_days: z.number().int().min(0).max(3650).optional(),
  /** Days after the billing date a bill falls due (D15). */
  credit_days: z.number().int().min(0).max(365).optional(),
  /** A Sai Balaji Digitals company: no CSM of its own, and the admin keeps its rate card. */
  is_house: z.boolean().optional(),
  /** A cash customer: billed on the CASH series by itself once installed (2026-12-20). */
  is_cash: z.boolean().optional(),
  /** No Bill: no GSTIN, and its orders go straight to Payments (2026-12-29). */
  no_bill: z.boolean().optional(),
  /** Its orders take a PO on each line item (2026-12-26). */
  line_po: z.boolean().optional(),
  backup_finance: z.boolean().optional(),
  backup_conversion: z.boolean().optional(),
});

/** Up to ten, as many as one order line can be on. */
const machineIds = z.array(z.number().int().positive()).max(MAX_MACHINES_PER_LINE);

export const mediaEntrySchema = z.object({
  name: name(200),
  is_active: z.boolean().optional(),
  /** The machines it is made on; new order lines wait on each. A single id is what older pages send. */
  default_machine_ids: machineIds.optional(),
  default_machine_id: z.number().int().positive().nullable().optional(),
  hsn_code: hsn.optional(),
  /** The admin's standard rate per sft; a client's rate below it needs approval. */
  standard_rate: standardRate.optional(),
  /** Charged job by job (transportation): never on a rate card. */
  rate_varies: z.boolean().optional(),
  /** Payment requests on an order with this line are never flagged over the order value. */
  payment_no_limit: z.boolean().optional(),
  /** Charged by the piece, not by the square foot (2026-12-28). */
  per_piece: z.boolean().optional(),
});

export const locationEntrySchema = z.object({
  name: name(100),
  locality: localitySchema,
  /** Whose Base City it is (2026-12-29). */
  base_branch_id: z.number().int().positive().nullable().optional(),
  district: district.optional(),
  state: anyState,
  is_active: z.boolean().optional(),
});

export const mergeSchema = z.object({
  kind: masterKindSchema,
  keep_id: z.number().int().positive(),
  merge_ids: z.array(z.number().int().positive()).min(1).max(50),
});

export const notSameSchema = z.object({
  kind: masterKindSchema,
  ids: z.array(z.number().int().positive()).min(2).max(50),
});

export const nameRequestSchema = z.object({
  kind: masterKindSchema,
  name: name(200),
  note: z.preprocess((v) => (typeof v === "string" ? v.trim() || null : v), z.string().max(300).nullable()).optional(),
  /** Everything else the CSM fills in for the new name (see requestDetailsSchema). */
  details: z.record(z.string(), z.unknown()).optional(),
  /** CLIENT: send it although the name is in the list, for the admin to compare the two (2026-12-28). */
  compare: z.boolean().optional(),
});

/** What a CSM fills in beside the name: the whole client, line item or location row. */
export const requestDetailsSchema = z.object({
  ...clientDetails,
  is_cash: z.boolean().optional(),
  no_bill: z.boolean().optional(),
  machine_ids: machineIds.optional(),
  machine_id: z.number().int().positive().nullable().optional(),
  hsn_code: hsn.optional(),
  locality: localitySchema.optional(),
  district: district.optional(),
  state: anyState,
});

export const approveRequestSchema = z.object({
  /**
   * CLIENT: the request is for this client, already in the list. Of the details asked for, only the
   * ones named in `take` replace what it has (2026-12-28).
   */
  same_as_id: z.number().int().positive().optional(),
  take: z.array(z.enum(["name", "short_name", "address", "state", "gstin", "contact_person", "contact_number", "email", "csm_name"])).max(9).optional(),
  /** The spelling to add, when the admin corrects the one asked for. */
  name: name(200).optional(),
  code: code.optional(),
  locality: localitySchema.optional(),
  base_branch_id: z.number().int().positive().nullable().optional(),
  district: district.optional(),
  ...clientDetails,
  state: anyState,
  is_cash: z.boolean().optional(),
  no_bill: z.boolean().optional(),
  machine_ids: machineIds.optional(),
  machine_id: z.number().int().positive().nullable().optional(),
  hsn_code: hsn.optional(),
  /** The Super Admin's alone: a new line item needs the first and may have the second (2026-12-29). */
  standard_rate: standardRate.optional(),
  production_rate: z.number().min(0, "The production cost cannot be below zero.").max(9_999_999).transform((n) => Math.round(n * 100) / 100).nullable().optional(),
  rate_varies: z.boolean().optional(),
  payment_no_limit: z.boolean().optional(),
  /** Charged by the piece, not by the square foot (2026-12-28). */
  per_piece: z.boolean().optional(),
});

export const rejectRequestSchema = z.object({
  reason: z.preprocess((v) => (typeof v === "string" ? v.trim() : v), z.string().min(1, "Say why.").max(300)),
});
