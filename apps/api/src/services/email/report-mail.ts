/**
 * Emailing an Excel report (owner, 2026-12-31): the orders export and every report with a Download
 * button. The subject and the message are filled in by default; whoever sends may change them.
 */
import type { Request, Response } from "express";
import { EXPORT_EMAIL_ALLOWED_DOMAINS } from "../../utils/config";
import { prisma } from "../../utils/prisma";
import * as email from "../email.service";
import { EmailError } from "../mailer";

/** The words on the send screen are the same: apps/web/src/lib/report-email.ts. */
export const reportSubject = (report: string) => `SBD BMS reports of ${report}`;
export const reportMessage = (report: string, period?: string) =>
  `Hello,\n\nPlease find attached the ${report} report from SBD BMS${period ? `, ${period}` : ""}.\n\nPlease check it and tell us if anything needs to be corrected.`;

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Who this email may go to, or the refusal, already sent. */
export function reportRecipient(req: Request, res: Response): string | null {
  const to = text(req.body?.to, 200).toLowerCase();
  if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(to)) {
    res.status(400).json({ message: "A valid recipient email is required." });
    return null;
  }
  // When an allowlist is configured, exports may only be mailed to those domains, so order
  // data can't be sent to an arbitrary external address (F8). Empty list = no restriction.
  if (EXPORT_EMAIL_ALLOWED_DOMAINS.length && !EXPORT_EMAIL_ALLOWED_DOMAINS.includes(to.slice(to.lastIndexOf("@") + 1))) {
    res.status(403).json({ message: "Exports can only be emailed to approved company domains." });
    return null;
  }
  return to;
}

/** Sends the file and remembers the address for next time. Throws an EmailError when it did not go. */
export async function emailReport(req: Request, to: string, file: { data: Buffer; filename: string }, report: string, period?: string) {
  const user = req.user!;
  // Trace who sent data where, so an export to an outside address is never invisible (F8).
  console.info(`[export-email] user=${user.id}(${user.role}) to=${to} file=${file.filename}`);
  const subject = text(req.body?.subject, 200).replace(/\s+/g, " ") || reportSubject(report);
  await email.sendExcelEmail(to, subject, text(req.body?.message, 3000) || reportMessage(report, period), file.data, file.filename, user.name, `${report} Report`);
  // The email has gone by now, so a failure here must not read as "not sent" and have it sent twice.
  await prisma.emailRecipient
    .upsert({
      where: { email_used_by: { email: to, used_by: user.id } },
      create: { email: to, used_by: user.id },
      update: { used_at: new Date() },
    })
    .catch((err) => console.error("Email export: recipient not remembered:", err));
}

export function emailFailed(res: Response, err: unknown) {
  if (err instanceof EmailError) {
    console.error(`Email export not sent: ${err.message} [${err.detail}]`);
    return res.status(503).json({ message: err.message });
  }
  console.error("Email export error:", err);
  return res.status(500).json({ message: "Failed to send email. Please try again." });
}
