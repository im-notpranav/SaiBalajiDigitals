/**
 * Business settings the Admin can change without a deploy. Each setting has a default here,
 * used until someone saves a value, and a validator for what may be saved.
 */
import { prisma } from "./prisma";
import { DEFAULT_TIMING, validTimings, type Timing } from "./attendance-timing";
import { isGoogleSheetUrl } from "./google-sheet";

export const SETTINGS = {
  /** A payment request's waiting condition turns red after this many working days. */
  payment_overdue_days: { default: 10, valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 90 },
  /** Payment requests above this many rupees always go to the Admin first (decision D-07). */
  payment_admin_threshold: {
    default: 5_000,
    valid: (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 99_999_999,
  },
  /**
   * Whether the Admins are also alerted when a request the Operations Head approves comes in
   * (owner, 2026-12-27). The Admins can open and decide those requests either way.
   */
  admin_approval_alerts: { default: true as boolean, valid: (v: unknown) => typeof v === "boolean" },
  /**
   * How long a lead may wait at each step before it shows red and is alerted (owner, 2026-12-27).
   * Clock hours and days, nights and Sundays included.
   */
  lead_tat_limits: {
    default: { assign_hours: 4, follow_up_hours: 24, proposal_days: 3, order_days: 15 } as { assign_hours: number; follow_up_hours: number; proposal_days: number; order_days: number },
    valid: (v: unknown) =>
      !!v &&
      typeof v === "object" &&
      (["assign_hours", "follow_up_hours", "proposal_days", "order_days"] as const).every(
        (k) => Number.isInteger((v as any)[k]) && (v as any)[k] >= 1 && (v as any)[k] <= (k.endsWith("_hours") ? 720 : 365),
      ),
  },
  /**
   * Hours a client's request may wait to be accepted, and a complaint for its first answer, before
   * it shows red and is alerted (owner, 2026-12-27). Clock hours, nights and Sundays included.
   */
  client_ticket_limits: {
    default: { request_hours: 24, complaint_hours: 24 } as { request_hours: number; complaint_hours: number },
    valid: (v: unknown) =>
      !!v && typeof v === "object" && (["request_hours", "complaint_hours"] as const).every((k) => Number.isInteger((v as any)[k]) && (v as any)[k] >= 1 && (v as any)[k] <= 720),
  },
  /** Minutes between the location points of a phone on duty or overtime (owner, 2026-12-27). */
  track_minutes: { default: 1 as number, valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 60 },
  /** The office timing by role, each change with the day it counts from (owner, 2027-01-02). */
  attendance_timing: { default: DEFAULT_TIMING as Timing[], valid: validTimings },
  /** The first month payroll covers, as 2027-01 (owner, 2026-12-30). Nothing before it is worked out. */
  payroll_start_month: { default: "2027-01" as string, valid: (v: unknown) => typeof v === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(v) },
  /** Days of casual leave paid in each month. One not used is lost. */
  payroll_paid_leave: { default: 1 as number, valid: (v: unknown) => typeof v === "number" && v >= 0 && v <= 5 && Number.isInteger(v * 2) },
  /** Rupees an hour of approved overtime, by role, and for everyone else. 0: not set yet. */
  payroll_ot_rates: {
    default: { PASTER: 0, HELPER: 0, DRIVER: 0, OTHER: 0 } as Record<"PASTER" | "HELPER" | "DRIVER" | "OTHER", number>,
    valid: (v: unknown) => !!v && typeof v === "object" && (["PASTER", "HELPER", "DRIVER", "OTHER"] as const).every((k) => typeof (v as any)[k] === "number" && (v as any)[k] >= 0 && (v as any)[k] <= 5000),
  },
  /** Where leads come from: the "Lead from" list. */
  lead_sources: {
    default: ["Meta Ads", "Google Ads", "Instagram", "Website", "WhatsApp", "IndiaMART", "Justdial", "Reference", "Walk-in", "Other"] as string[],
    valid: (v: unknown) =>
      Array.isArray(v) &&
      v.length >= 1 &&
      v.length <= 50 &&
      v.every((s) => typeof s === "string" && s.trim().length >= 1 && s.length <= 60) &&
      new Set(v.map((s) => s.trim().toLowerCase())).size === v.length,
  },
  /** The team's Google Sheet, shown in Work Allocation as Sheet View. Google Sheets links only. */
  allocation_sheet_url: {
    default: "https://docs.google.com/spreadsheets/d/11QfGW_viCceR_baPTm-wdy_CS1qGVJ63qkpDDFOEHV4/edit?usp=sharing",
    valid: isGoogleSheetUrl,
  },
  /**
   * The CSMs' incentive on what they bill above their target (owner, 2026-12-30). Each part of the
   * excess earns its own slab's percent; the last slab has no end.
   */
  csm_incentive_slabs: {
    default: [{ upto: null, percent: 1.5 }] as { upto: number | null; percent: number }[],
    valid: (v: unknown) =>
      Array.isArray(v) && v.length >= 1 && v.length <= 10 &&
      v.every((s, i) =>
        !!s && typeof s === "object" && typeof s.percent === "number" && s.percent >= 0 && s.percent <= 100 &&
        (i === v.length - 1 ? s.upto === null : typeof s.upto === "number" && s.upto > (i ? v[i - 1].upto : 0) && s.upto <= 9_999_999_999)),
  },
  /** Days an order may spend in each stage before the Delay report flags it. */
  delay_limits: {
    default: { production: 3, installation: 3, invoice: 5, payment: 45 } as { production: number; installation: number; invoice: number; payment: number },
    valid: (v: unknown) =>
      !!v &&
      typeof v === "object" &&
      ["production", "installation", "invoice", "payment"].every((k) => Number.isInteger((v as any)[k]) && (v as any)[k] >= 1 && (v as any)[k] <= 365),
  },
  /**
   * Where a hidden copy of every recce report goes (owner, 2026-12-12). Empty sends nothing.
   * Admin only; pasters never see it.
   */
  recce_copy_email: {
    default: "" as string,
    valid: (v: unknown) => typeof v === "string" && (v === "" || (v.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))),
  },
  /**
   * The company's contact details on the last page of every recce PDF and PPT (owner,
   * 2026-12-12: "keep in the admin settings: he can add the contact details"). Empty lines
   * are left out of the page.
   */
  recce_contacts: {
    default: {
      company: "Sai Balaji Digitals Pvt Ltd",
      phone: "",
      email: "saibalajidigitals@gmail.com",
      website: "www.saibalajidigitals.com",
      address: "",
    } as { company: string; phone: string; email: string; website: string; address: string },
    valid: (v: unknown) =>
      !!v &&
      typeof v === "object" &&
      typeof (v as any).company === "string" &&
      (v as any).company.trim().length >= 2 &&
      (["company", "phone", "email", "website", "address"] as const).every(
        (k) => typeof (v as any)[k] === "string" && (v as any)[k].length <= (k === "address" ? 300 : 120),
      ) &&
      ((v as any).email === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((v as any).email)),
  },
  /**
   * The company's social pages, shown as linked icons on the last page of every recce PDF and
   * PPT (owner, 2026-12-12). Defaults are the links on saibalajidigitals.com; an empty link
   * leaves that icon out.
   */
  recce_social: {
    default: {
      instagram: "https://www.instagram.com/sai_balaji_digitals",
      x: "https://x.com/sbdigitals",
      linkedin: "https://www.linkedin.com/company/sbdigitals",
      youtube: "https://www.youtube.com/@Sai_Balaji_Digitals",
      facebook: "https://www.facebook.com/saibalajidigitalss",
    } as { instagram: string; x: string; linkedin: string; youtube: string; facebook: string },
    valid: (v: unknown) =>
      !!v &&
      typeof v === "object" &&
      (["instagram", "x", "linkedin", "youtube", "facebook"] as const).every(
        (k) =>
          typeof (v as any)[k] === "string" &&
          ((v as any)[k] === "" || ((v as any)[k].length <= 220 && /^https:\/\/\S+$/.test((v as any)[k]))),
      ),
  },
  /**
   * The Admin who stands in for the CSM on recces of clients with no CSM of their own, such as
   * those whose CSM is "Sai Balaji Digitals" (owner, 2026-12-13). Shown as the client's CSM in
   * the PDF and PPT and told when such a recce is submitted. 0 means nobody.
   */
  recce_house_admin: {
    default: 0 as number,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 0,
  },
  /**
   * The last month ("2026-11") whose recces went to the hidden copy address (owner,
   * 2026-12-12). Kept by the server so the monthly email is sent once; not shown anywhere.
   */
  /**
   * The fixed text of every quotation PDF (owner, 2026-12-14: an Admin Settings card), started
   * from the owner's sample quotation SBD26328. `terms` is one "Label: text" per line.
   */
  quotation_text: {
    default: {
      from_company: "Sai Balaji Digitals Pvt Ltd",
      from_address: "# 2-3-790/4/A, Shanthinagar\nAmberpet, Hyderabad - 500013",
      from_gstin: "36ABDCS4276M1ZT",
      intro:
        "We sincerely thank you for your enquiry and the interest shown in Sai Balaji Digitals. In response to your request, we are pleased to submit our best quotation as detailed below.",
      validity_days: 30,
      tagline: 'Now in Sai Balaji Digitals "All Kinds of Printing, Marketing, Promotion Displays & All types of Sign Boards will be done here".',
      terms: [
        "Job Commencement: Work starts after final soft copy approval (TIFF & CMYK open file) and PO.",
        "Timeline: As discussed / Approx 10 working days from approval to installation.",
        "Payment Terms: As discussed / 50% Advance & 50% Against Completion of Work",
        "Additional Charges: MS Poles, Fabrication, Transport, Jula, Scaffolding – extra.",
        "File Format: High-resolution TIFF & CMYK, CDR, PDF only. Low-quality files may delay production.",
        "Site Readiness: Installation only if site is safe and accessible.",
        "Revisions: Changes post-approval are chargeable.",
        "Liability: We are not responsible for damage after installation.",
      ].join("\n"),
      bank: "Sai Balaji Digitals Pvt Ltd, A/C: 59234333666999, IFSC: HDFC0000218",
      closing: "For queries, feel free to contact us. Thank you. Looking forward to your valued order.",
      office_phone: "8143222000",
      branches: "Telangana, Andhra Pradesh, Karnataka",
      offices:
        "Reg office: # 2-3-790/4/A, Zinda Tilsmat Road, Shanthinagar, Golnaka, Amberpet, Hyderabad, Telangana - 500013  Call : +91 8143222100\nSBDV: # 17-6-140/1, Near Ratnadeep Supermarket, Umashankar Nagar, Kanuru, Vijayawada, Andhra Pradesh - 520007  Call : +91 9779770999\nSBDB: 195/175/3, Opp. Village Panchayath Office, Bannerghatta Road, Bilekahalli, Bengaluru - 500076  Call : +91 8143222900",
      care_phone: "+91 7999000555",
      email: "info@saibalajidigitals.com",
      website: "www.saibalajidigitals.com",
    } as QuotationText,
    valid: (v: unknown) => {
      if (!v || typeof v !== "object") return false;
      const o = v as Record<string, unknown>;
      const short = ["from_company", "from_gstin", "office_phone", "care_phone", "email", "website", "branches"];
      const long = ["from_address", "intro", "tagline", "terms", "bank", "closing", "offices"];
      return (
        short.every((k) => typeof o[k] === "string" && (o[k] as string).length <= 200) &&
        long.every((k) => typeof o[k] === "string" && (o[k] as string).length <= 3000) &&
        Number.isInteger(o.validity_days) &&
        (o.validity_days as number) >= 1 &&
        (o.validity_days as number) <= 365
      );
    },
  },
  recce_monthly_sent: {
    default: "" as string,
    valid: (v: unknown) => typeof v === "string" && (v === "" || /^\d{4}-\d{2}$/.test(v)),
  },
} as const;

export interface QuotationText {
  from_company: string;
  from_address: string;
  from_gstin: string;
  intro: string;
  validity_days: number;
  tagline: string;
  terms: string;
  bank: string;
  closing: string;
  /** The number after the CSM's own under "Yours Faithfully". */
  office_phone: string;
  branches: string;
  offices: string;
  care_phone: string;
  email: string;
  website: string;
}

export type SettingKey = keyof typeof SETTINGS;
type SettingValue<K extends SettingKey> = (typeof SETTINGS)[K]["default"];

/** Settings change rarely and are read on every list, so they are kept for a minute. */
const CACHE_MS = 60_000;
const cache = new Map<SettingKey, { value: unknown; at: number }>();

/** What is saved now, past the cache: for a change that builds on it, inside that change's transaction. */
export async function readSetting<K extends SettingKey>(key: K, db: Pick<typeof prisma, "appSetting"> = prisma): Promise<SettingValue<K>> {
  const row = await db.appSetting.findUnique({ where: { key } });
  return row && SETTINGS[key].valid(row.value) ? (row.value as SettingValue<K>) : SETTINGS[key].default;
}

export async function getSetting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as SettingValue<K>;
  const value = await readSetting(key);
  cache.set(key, { value, at: Date.now() });
  return value;
}

/** Drops what is kept of a setting, when the transaction that saved it did not go through. */
export const forgetSetting = (key: SettingKey) => void cache.delete(key);

/** Saves a setting; returns false when the value is not allowed. `userId` null = the server. */
export async function setSetting<K extends SettingKey>(key: K, value: unknown, userId: number | null, db: Pick<typeof prisma, "appSetting"> = prisma): Promise<boolean> {
  if (!SETTINGS[key].valid(value)) return false;
  await db.appSetting.upsert({
    where: { key },
    create: { key, value: value as any, updated_by: userId },
    update: { value: value as any, updated_by: userId },
  });
  cache.set(key, { value, at: Date.now() });
  return true;
}
