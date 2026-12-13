/**
 * Business settings the Admin can change without a deploy. Each setting has a default here,
 * used until someone saves a value, and a validator for what may be saved.
 */
import { prisma } from "./prisma";
import { isGoogleSheetUrl } from "./google-sheet";

export const SETTINGS = {
  /** A payment request's waiting condition turns red after this many working days. */
  payment_overdue_days: { default: 10, valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 90 },
  /** Payment requests above this many rupees always go to the Admin first (decision D-07). */
  payment_admin_threshold: {
    default: 5_000,
    valid: (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 99_999_999,
  },
  /** The team's Google Sheet, shown in Work Allocation as Sheet View. Google Sheets links only. */
  allocation_sheet_url: {
    default: "https://docs.google.com/spreadsheets/d/11QfGW_viCceR_baPTm-wdy_CS1qGVJ63qkpDDFOEHV4/edit?usp=sharing",
    valid: isGoogleSheetUrl,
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
  recce_monthly_sent: {
    default: "" as string,
    valid: (v: unknown) => typeof v === "string" && (v === "" || /^\d{4}-\d{2}$/.test(v)),
  },
} as const;

export type SettingKey = keyof typeof SETTINGS;
type SettingValue<K extends SettingKey> = (typeof SETTINGS)[K]["default"];

/** Settings change rarely and are read on every list, so they are kept for a minute. */
const CACHE_MS = 60_000;
const cache = new Map<SettingKey, { value: unknown; at: number }>();

export async function getSetting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as SettingValue<K>;
  const row = await prisma.appSetting.findUnique({ where: { key } });
  const value = row && SETTINGS[key].valid(row.value) ? (row.value as SettingValue<K>) : SETTINGS[key].default;
  cache.set(key, { value, at: Date.now() });
  return value;
}

/** Saves a setting; returns false when the value is not allowed. `userId` null = the server. */
export async function setSetting<K extends SettingKey>(key: K, value: unknown, userId: number | null): Promise<boolean> {
  if (!SETTINGS[key].valid(value)) return false;
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value: value as any, updated_by: userId },
    update: { value: value as any, updated_by: userId },
  });
  cache.set(key, { value, at: Date.now() });
  return true;
}
