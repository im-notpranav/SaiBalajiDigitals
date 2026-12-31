import { shortenClients } from "../utils/client-short-names";
import { ADMIN_EMAIL, EMAIL_READY } from "../utils/config";
import { prisma } from "../utils/prisma";
import { checkEmail, type MailFile } from "./mailer";
import { queueEmail, sendNow } from "./email/outbox";

const adminEmail = ADMIN_EMAIL;

/** Sends one email while the caller waits. Throws an EmailError on any failure. */
const deliver = (to: string, subject: string, html: string, files?: MailFile[]) => sendNow({ kind: "STAFF", to, subject, html, files });

export const initEmailService = checkEmail;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The line every email ends with before the signature, unless it has one of its own (owner, 2026-12-31). */
const CLOSING = "Please open SBD BMS for the full details. For any question, contact the office.";

function wrap(title: string, body: string, closing = CLOSING): string {
  return `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f3f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f3f0;">
  <tr><td align="center" style="padding:32px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;background:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,0.08);">
      <tr><td style="background:#1a5c45;padding:20px 28px;">
        <h1 style="margin:0;color:#ffffff;font-size:18px;font-weight:600;letter-spacing:0.3px;">Sai Balaji Digitals</h1>
        <p style="margin:4px 0 0;color:#a3d9c5;font-size:12px;letter-spacing:0.5px;">SBD BMS</p>
      </td></tr>
      <tr><td style="padding:28px;">
        <h2 style="margin:0 0 16px;font-size:16px;color:#1a1713;font-weight:600;">${title}</h2>
        ${body}
        <p style="margin:20px 0 0;font-size:14px;color:#3d3830;line-height:1.6;">${closing}<br><br>Regards,<br><strong>SBD BMS</strong><br>Sai Balaji Digitals</p>
      </td></tr>
      <tr><td style="padding:16px 28px;background:#f9f8f5;border-top:1px solid #e8e6e0;">
        <p style="margin:0;font-size:11px;color:#8a847a;text-align:center;">This is an automated notification from Sai Balaji Digitals BMS. Do not reply to this email.</p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

function infoRow(label: string, value: string): string {
  return `<tr>
    <td style="padding:8px 12px;border:1px solid #e8e6e0;background:#f9f8f5;font-size:13px;color:#7a7468;font-weight:500;width:140px;vertical-align:top;">${label}</td>
    <td style="padding:8px 12px;border:1px solid #e8e6e0;font-size:13px;color:#1a1713;">${value}</td>
  </tr>`;
}

function table(rows: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:12px 0;">${rows}</table>`;
}

function changeTable(changes: FieldChange[]): string {
  const header = `<tr>
    <th style="padding:8px 12px;border:1px solid #e8e6e0;background:#f9f8f5;font-size:12px;color:#7a7468;text-align:left;font-weight:500;">Field</th>
    <th style="padding:8px 12px;border:1px solid #e8e6e0;background:#f9f8f5;font-size:12px;color:#7a7468;text-align:left;font-weight:500;">Previous value</th>
    <th style="padding:8px 12px;border:1px solid #e8e6e0;background:#f9f8f5;font-size:12px;color:#7a7468;text-align:left;font-weight:500;">New value</th>
  </tr>`;
  const rows = changes
    .map(
      (c) => `<tr>
        <td style="padding:8px 12px;border:1px solid #e8e6e0;font-size:13px;color:#1a1713;font-weight:500;">${esc(c.field)}</td>
        <td style="padding:8px 12px;border:1px solid #e8e6e0;font-size:13px;color:#9f4417;text-decoration:line-through;">${esc(String(c.oldValue || "—"))}</td>
        <td style="padding:8px 12px;border:1px solid #e8e6e0;font-size:13px;color:#145240;font-weight:500;">${esc(String(c.newValue || "—"))}</td>
      </tr>`
    )
    .join("");
  return table(header + rows);
}

/** Queues an alert to staff. Never throws: a mail problem must not fail the save it reports. */
async function sendMail(to: string, subject: string, html: string) {
  if (!to || !EMAIL_READY) return;
  await queueEmail(prisma, { kind: "STAFF", to, subject, html }).catch((err) => console.error(`Email not queued [${subject}]:`, err?.message ?? err));
}

// ─── Types ───────────────────────────────────────────────────────────────────

export interface FieldChange {
  field: string;
  oldValue: string;
  newValue: string;
}

/** Mails to staff name a client by its short name, as the screens do. */
const shortName = async (full: string) => (await shortenClients([full]))[0]!;

// ─── Email functions ─────────────────────────────────────────────────────────

export async function sendOrderEditEmail(
  orderNo: string,
  employeeName: string,
  changes: FieldChange[]
) {
  if (changes.length === 0) return;

  const body = `
    <p style="margin:0 0 16px;font-size:14px;color:#3d3830;line-height:1.6;">
      <strong>${esc(employeeName)}</strong> made the following changes to order <strong>${orderNo}</strong>.
      Please review the changes below and take action if required.
    </p>
    <h3 style="margin:0 0 8px;font-size:13px;color:#7a7468;text-transform:uppercase;letter-spacing:0.5px;">Changes made</h3>
    ${changeTable(changes)}
    <div style="margin:16px 0;padding:12px 16px;background:#fef3e2;border-left:3px solid #b5600e;border-radius:4px;">
      <p style="margin:0;font-size:13px;color:#854f0b;">
        <strong>Action required:</strong> Review these changes in the Admin portal. All edits are recorded in the audit log.
      </p>
    </div>
  `;
  await sendMail(adminEmail, `SBD BMS: order ${orderNo} changed by ${employeeName}`, wrap("Order edited", body));
}

export async function sendItemFlagEmail(
  orderNo: string,
  employeeName: string,
  itemLabel: string,
  note: string
) {
  const body = `
    <p style="margin:0 0 16px;font-size:14px;color:#3d3830;line-height:1.6;">
      <strong>${esc(employeeName)}</strong> has flagged a line item on order <strong>${orderNo}</strong> that requires your attention.
      Line items are append-only for employees — this is a correction request, not a direct edit.
    </p>
    <h3 style="margin:0 0 8px;font-size:13px;color:#7a7468;text-transform:uppercase;letter-spacing:0.5px;">Flagged item details</h3>
    ${table(
      infoRow("Order", `<strong>${orderNo}</strong>`) +
      infoRow("Line Item", esc(itemLabel)) +
      infoRow("Flagged By", esc(employeeName)) +
      infoRow("Reason", note ? esc(note) : "<em style='color:#8a847a;'>(no note provided)</em>")
    )}
    <div style="margin:16px 0;padding:12px 16px;background:#fef0e8;border-left:3px solid #9f4417;border-radius:4px;">
      <p style="margin:0;font-size:13px;color:#9f4417;">
        <strong>Action required:</strong> Review the flagged item in the Admin portal and apply any correction as a new or adjusted line item.
      </p>
    </div>
  `;
  await sendMail(adminEmail, `SBD BMS: line item of order ${orderNo} flagged by ${employeeName}`, wrap("Line item flagged", body));
}

export async function sendBillingEditEmail(
  orderNo: string,
  editorName: string,
  editorRole: string,
  changes: FieldChange[]
) {
  if (changes.length === 0) return;

  const body = `
    <p style="margin:0 0 16px;font-size:14px;color:#3d3830;line-height:1.6;">
      Billing or payment details for order <strong>${orderNo}</strong> have been modified by
      <strong>${esc(editorName)}</strong> (${editorRole}). Please review the changes below.
    </p>
    <h3 style="margin:0 0 8px;font-size:13px;color:#7a7468;text-transform:uppercase;letter-spacing:0.5px;">Changes to billing/payment</h3>
    ${changeTable(changes)}
    <div style="margin:16px 0;padding:12px 16px;background:#fef0e8;border-left:3px solid #9f4417;border-radius:4px;">
      <p style="margin:0;font-size:13px;color:#9f4417;">
        <strong>Attention:</strong> Financial data has been modified. Verify these changes are correct.
        All modifications are recorded in the audit log with full before-and-after snapshots.
      </p>
    </div>
  `;
  await sendMail(adminEmail, `SBD BMS: billing of order ${orderNo} changed by ${editorName}`, wrap("Billing details modified", body));
}

/** Accounts asks a CSM for the invoice details of one or more of their orders. */
export async function sendInvoiceReminderEmail(
  recipientEmail: string,
  csmName: string,
  given: { order_no: string; client_name: string }[],
  accountantName: string
) {
  const orders = await Promise.all(given.map(async (o) => ({ ...o, client_name: await shortName(o.client_name) })));
  const rows = orders.map((o) => infoRow(esc(o.order_no), esc(o.client_name))).join("");
  const one = orders.length === 1;
  const body = `
    <p style="margin:0 0 16px;font-size:14px;color:#3d3830;line-height:1.6;">
      Hello ${esc(csmName)}, <strong>${esc(accountantName)}</strong> from Accounts is waiting for the
      invoice details of ${one ? "this order" : `these ${orders.length} orders`}. Please send them so
      ${one ? "it" : "they"} can be invoiced.
    </p>
    ${table(rows)}
  `;
  const subject = one
    ? `SBD BMS: invoice details needed for order ${orders[0]!.order_no}, ${orders[0]!.client_name}`
    : `SBD BMS: invoice details needed for ${orders.length} orders`;
  await sendMail(recipientEmail, subject, wrap("Invoice details needed", body));
}

/**
 * Send an Excel export as an email attachment.
 */
export async function sendExcelEmail(
  to: string,
  subject: string,
  messageBody: string,
  xlsxBuffer: Buffer,
  filename: string,
  senderName: string,
  title = "Report",
) {
  const body = `
    <p style="margin:0 0 16px;font-size:14px;color:#3d3830;line-height:1.6;">
      ${esc(messageBody).replace(/\n/g, "<br>")}
    </p>
    ${table(
      infoRow("Sent by", esc(senderName)) +
      infoRow("Attachment", `📎 ${esc(filename)}`)
    )}
  `;
  await deliver(to, subject, wrap(esc(title), body, "The report is in the attached Excel file."), [
    { name: filename, data: xlsxBuffer },
  ]);
}

/**
 * The yearly archive (owner, 2026-12-12): every record of a financial year that left the
 * software's window, as one Excel file. The super admin removes the year in Settings after this.
 */
export async function sendFyArchiveEmail(
  to: string,
  fyLabel: string,
  xlsxBuffer: Buffer,
  filename: string,
  counts: Record<string, number>,
  sentBy: string,
) {
  const label: Record<string, string> = {
    orders: "Orders",
    orders_kept: "Orders still open (kept)",
    stores: "Stores",
    line_items: "Line items",
    invoices: "Bills",
    field_jobs: "Field jobs",
    payment_requests: "Payment requests",
    leave: "Leave",
    overtime: "Overtime",
    day_sheets: "Day sheet rows",
  };
  const body = `
    <p style="margin:0 0 16px;font-size:14px;color:#3d3830;line-height:1.6;">
      The software keeps the current financial year and the one before it. Attached is every
      order of <strong>${fyLabel}</strong> with its bills, jobs and payments, to read. Before
      removing ${fyLabel}, the super admin makes its full backup in Settings: one ZIP with every
      record, bill and photo, which can be put back later. Orders still open stay in the software.
    </p>
    ${table(
      Object.entries(label)
        .filter(([k]) => counts[k] != null)
        .map(([k, l]) => infoRow(l, String(counts[k])))
        .join("") +
        infoRow("Sent by", sentBy) +
        infoRow("Attachment", `📎 ${filename}`),
    )}
  `;
  await deliver(to, `SBD BMS reports of ${fyLabel} Archive`, wrap(`${fyLabel} archive`, body), [
    { name: filename, data: xlsxBuffer },
  ]);
}

/**
 * The hidden copy of every recce report (owner, 2026-12-12): sent to the address in the admin
 * setting recce_copy_email. Pasters are not told about it. The PDF is attached unless it is
 * too big for one email; the summary is in the body either way.
 */
export async function sendRecceCopyEmail(
  to: string,
  r: { recce_no: string; client: string; store: string; area: string; date: string; recce_by: string; works: number; total_sft: number },
  pdf: { name: string; data: Buffer } | null,
) {
  const body = `
    <p style="margin:0 0 16px;font-size:14px;color:#3d3830;line-height:1.6;">Hello,<br><br>Please find below the recce of <strong>${esc(r.store)}</strong> for ${esc(r.client)}.</p>
    ${table(
      infoRow("Recce No.", esc(r.recce_no)) +
        infoRow("Client", esc(r.client)) +
        infoRow("Store", `${esc(r.store)}, ${esc(r.area)}`) +
        infoRow("Date", esc(r.date)) +
        infoRow("Recce by", esc(r.recce_by)) +
        infoRow("Works", String(r.works)) +
        infoRow("Total SFT", r.total_sft.toFixed(2)) +
        infoRow("Attachment", pdf ? `📎 ${esc(pdf.name)}` : "Too large to attach. Download it from the Recce & Details page."),
    )}
  `;
  await deliver(
    to,
    `SBD BMS reports of Recce ${r.recce_no}, ${r.store}, ${r.area}`,
    wrap("Recce report", body),
    pdf ? [{ name: pdf.name, data: pdf.data }] : undefined,
  );
}

/**
 * The month's recces for the hidden copy address (owner, 2026-12-12, round 3): sent on the 1st
 * for the month before, with the Excel of every recce and a summary PDF (no photos).
 */
export async function sendRecceMonthlyEmail(
  to: string,
  m: { month: string; recces: number; works: number; total_sft: number },
  files: { name: string; data: Buffer }[],
) {
  const body = `
    <p style="margin:0 0 16px;font-size:14px;color:#3d3830;line-height:1.6;">Hello,<br><br>Please find attached every recce made in ${esc(m.month)}.</p>
    ${table(
      infoRow("Month", esc(m.month)) +
        infoRow("Recces", String(m.recces)) +
        infoRow("Works", String(m.works)) +
        infoRow("Total SFT", m.total_sft.toFixed(2)) +
        infoRow("Attachments", files.map((f) => `📎 ${esc(f.name)}`).join("<br>")),
    )}
  `;
  await deliver(
    to,
    `SBD BMS reports of Recces, ${m.month}`,
    wrap(`Recces of ${esc(m.month)}`, body),
    files.map((f) => ({ name: f.name, data: f.data })),
  );
}

/** The client's unpaid bills, weekly or as the month's reminder, with the statement attached (owner, 2026-12-30). */
export async function sendClientStatementEmail(
  who: { to: string; cc: string[] },
  s: { monthly: boolean; client: string; on: string; bills: number; due: string; overdue: string | null },
  file: MailFile,
) {
  const title = s.monthly ? "Payment reminder" : "Weekly outstanding statement";
  const p = (text: string) => `<p style="margin:0 0 16px;font-size:14px;color:#3d3830;line-height:1.6;">${text}</p>`;
  const body = `
    ${p(`Dear ${esc(s.client)},`)}
    ${p(`${s.monthly ? "This is a reminder of" : "These are"} your bills from Sai Balaji Digitals that are still to be paid, as on ${esc(s.on)}. The statement is attached.`)}
    ${table(
      infoRow("Bills to pay", String(s.bills)) +
        infoRow("Total to pay", `<strong>₹${esc(s.due)}</strong>`) +
        (s.overdue ? infoRow("Of it overdue", `<strong style="color:#9f4417;">₹${esc(s.overdue)}</strong>`) : ""),
    )}
    ${p("If you have paid already, please ignore this email. You can also see your bills under Payments in your client login.")}
  `;
  await sendNow({ kind: "STATEMENT", to: who.to, cc: who.cc, subject: `${title} as on ${s.on} — Sai Balaji Digitals`, html: wrap(title, body, "For any question about a bill, please contact our office."), files: [file] });
}
