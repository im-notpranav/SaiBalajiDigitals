/**
 * Emails to clients (2026-12-30): quotations, invoices, receipts, statements and the welcome. They come from the
 * company, not from "SBD BMS"; a reply reaches the person who looks after the client; the
 * company's name, GSTIN and address are those of the quotation text in Settings.
 */
import { APP_URL } from "../../utils/config";
import { getSetting, type QuotationText } from "../../utils/app-settings";
import { prisma } from "../../utils/prisma";
import { queueEmail } from "./outbox";

export const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
/** The client's extra addresses (Client.cc_emails), less anything that is not an address. */
export const addressesIn = (list: string | null | undefined, but?: string | null): string[] => [
  ...new Set((list ?? "").split(/[,;\s]+/).map((s) => s.toLowerCase()).filter((s) => EMAIL_RE.test(s) && s !== but?.toLowerCase())),
];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Typed text as paragraphs: a blank line starts a new one. */
const paragraphs = (text: string) =>
  text.trim().split(/\n\s*\n/).map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#1f2937;">${esc(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");

export interface Contact {
  name: string;
  phone: string | null;
  email: string | null;
}
export interface ClientMail {
  message: string;
  /** Label and value lines under the message. */
  facts?: [string, string][];
  /** Rows under the facts, the last column to the right. A cell's second line is small. */
  table?: { head: string[]; rows: string[][][] };
  /** Typed text after the table, such as the bank details. */
  after?: string;
  /** Who signs it; the company alone when left out. */
  contact?: Contact | null;
}

export function clientHtml(m: ClientMail, company: Pick<QuotationText, "from_company" | "from_address" | "from_gstin" | "office_phone" | "email" | "website">): string {
  const logo = /^https:\/\//.test(APP_URL) ? `<td width="56" style="padding-right:12px;"><img src="${esc(APP_URL)}/apple-touch-icon.png" width="48" height="48" alt="" style="display:block;border-radius:8px;"></td>` : "";
  const facts = (m.facts ?? [])
    .map(([k, v]) => `<tr><td style="padding:9px 14px;border-bottom:1px solid #dbe7fb;font-size:14px;color:#4b5563;">${esc(k)}</td><td align="right" style="padding:9px 14px;border-bottom:1px solid #dbe7fb;font-size:14px;font-weight:600;color:#111827;">${esc(v)}</td></tr>`)
    .join("");
  const side = (i: number, all: unknown[]) => (i === all.length - 1 ? "right" : "left");
  const table = m.table
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;border:1px solid #dbe7fb;border-bottom:0;border-collapse:separate;"><tr>${m.table.head
        .map((h, i, all) => `<th align="${side(i, all)}" style="padding:8px 10px;background:#1d4ed8;font-size:12px;font-weight:600;color:#ffffff;">${esc(h)}</th>`)
        .join("")}</tr>${m.table.rows
        .map((cells) => `<tr>${cells
          .map(([main, small], i, all) => `<td align="${side(i, all)}" valign="top" style="padding:8px 10px;border-bottom:1px solid #dbe7fb;font-size:13px;color:#111827;">${esc(main ?? "")}${small ? ` <span style="display:block;font-size:11px;color:#6b7280;">${esc(small)}</span>` : ""}</td>`)
          .join("")}</tr>`)
        .join("")}</table>`
    : "";
  const reach = [m.contact?.phone, m.contact?.email].filter(Boolean).map((s) => esc(s!)).join(" · ");
  const sign = m.contact ? `<strong>${esc(m.contact.name)}</strong><br>${esc(company.from_company)}${reach ? `<br>${reach}` : ""}` : `<strong>${esc(company.from_company)}</strong>`;
  const foot = [company.from_address.replace(/\s*\n\s*/g, ", "), company.from_gstin && `GSTIN ${company.from_gstin}`, [company.office_phone, company.email, company.website].filter(Boolean).join(" | ")].filter(Boolean).map((s) => esc(s as string)).join("<br>");
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f6fb;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f6fb;"><tr><td align="center" style="padding:28px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:10px;overflow:hidden;">
<tr><td style="padding:20px 28px;border-bottom:3px solid #f97316;"><table role="presentation" cellpadding="0" cellspacing="0"><tr>${logo}<td style="font-size:19px;font-weight:700;color:#1d4ed8;">${esc(company.from_company)}</td></tr></table></td></tr>
<tr><td style="padding:26px 28px 10px;">${paragraphs(m.message)}
${facts ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 20px;background:#f5f9ff;border:1px solid #dbe7fb;border-bottom:0;border-collapse:separate;">${facts}</table>` : ""}${table}${m.after ? paragraphs(m.after) : ""}
<p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#1f2937;">Regards,<br>${sign}</p></td></tr>
<tr><td style="padding:14px 28px;background:#f5f9ff;font-size:12px;line-height:1.6;color:#6b7280;">${foot}</td></tr>
</table></td></tr></table>
</body>
</html>`;
}

/** The person whose name is under the email and who gets the reply; the office address when they have none. */
export async function contactOf(userId: number): Promise<Contact> {
  const [u, company] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, phone: true, email: true } }),
    getSetting("quotation_text"),
  ]);
  const own = u.email?.trim();
  return { name: u.name, phone: u.phone, email: own && EMAIL_RE.test(own) ? own : company.email.trim() || null };
}

/** A client newly added to the Master Library (from a CSM's request) is welcomed by email. */
export async function sendClientWelcomeEmail(to: string, clientName: string, contactPerson: string | null, code: string | null, clientId: number) {
  const company = await getSetting("quotation_text");
  const message = `Dear ${contactPerson || clientName},\n\nWelcome to ${company.from_company}. ${clientName} is now set up with us${code ? ` as client ${code}` : ""}. Your client service manager will be in touch about your first order.\n\nThank you for choosing us.`;
  await queueEmail(prisma, {
    kind: "WELCOME",
    to,
    replyTo: company.email.trim() || undefined,
    fromName: company.from_company,
    subject: `Welcome to ${company.from_company}`,
    html: clientHtml({ message }, company),
    ref: { type: "client", id: clientId },
  });
}
