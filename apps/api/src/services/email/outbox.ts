/**
 * Email outbox (2026-12-30), the twin of services/whatsapp/outbox.ts. Business code calls
 * `queueEmail`, in the same transaction as the change it is about where there is one, and goes on;
 * a background sender delivers the rows with retries. A slow or broken mail server can never hold up
 * or fail a save. Whoever pressed Send is told in the app when an email cannot be delivered.
 */
import type { EmailStatus, Prisma } from "@prisma/client";
import { prisma } from "../../utils/prisma";
import { EMAIL_READY } from "../../utils/config";
import { EmailError, NOT_SET_UP, sendEmail, type Mail } from "../mailer";
import { notifyUser } from "../notifications.service";

type Db = Prisma.TransactionClient | typeof prisma;

export interface OutgoingEmail extends Mail {
  /** What it is about, for the log: QUOTATION, INVOICE, RECEIPT, STATEMENT, WELCOME, STAFF. */
  kind: string;
  ref?: { type: "quotation" | "invoice" | "payment" | "statement" | "client"; id: number };
  /** Who pressed Send; empty when the system sent it. */
  sentBy?: number | null;
}

const rowOf = (m: OutgoingEmail) => ({
  kind: m.kind,
  to_email: m.to,
  cc: m.cc ?? [],
  reply_to: m.replyTo ?? null,
  from_name: m.fromName ?? null,
  subject: m.subject,
  html: m.html,
  ref_type: m.ref?.type ?? null,
  ref_id: m.ref?.id ?? null,
  sent_by: m.sentBy ?? null,
});

/** Puts an email in the queue. Throws only when email is not set up on this server at all. */
export async function queueEmail(db: Db, m: OutgoingEmail) {
  if (!EMAIL_READY) throw new EmailError(NOT_SET_UP);
  return db.emailMessage.create({
    data: { ...rowOf(m), files: { create: (m.files ?? []).map((f) => ({ name: f.name, size_bytes: f.data.length, data: f.data })) } },
    select: { id: true },
  });
}

/** Sends at once, for a person or a job that waits for the answer, and keeps a line in the log. */
export async function sendNow(m: OutgoingEmail): Promise<void> {
  const log = (status: EmailStatus, error: string | null) =>
    prisma.emailMessage
      .create({
        data: {
          ...rowOf(m), status, error, attempts: 1, sent_at: status === "SENT" ? new Date() : null,
          files: { create: (m.files ?? []).map((f) => ({ name: f.name, size_bytes: f.data.length })) },
        },
      })
      .catch((err) => console.error("Email log failed:", err?.message ?? err));
  try {
    await sendEmail(m);
  } catch (err) {
    if (EMAIL_READY) await log("FAILED", err instanceof Error ? err.message : String(err));
    throw err;
  }
  await log("SENT", null);
}

// ---------------------------------------------------------------------------
// Sender
// ---------------------------------------------------------------------------

const TICK_MS = 10_000;
export const MAX_ATTEMPTS = 5;
/** Minutes to wait after attempt 1, 2, 3, 4. */
const BACKOFF_MIN = [1, 5, 15, 60];
/** How long a claimed row is held before another sender may take it (crash safety). */
const LEASE_MIN = 5;
/** A failed email can be sent again from the log for this long; then its files go. */
export const KEEP_FAILED_DAYS = 30;

/** Claims one due row; see the WhatsApp outbox for why "now" is taken in UTC. */
async function claimOne(): Promise<number | null> {
  const rows = await prisma.$queryRaw<{ id: number }[]>`
    UPDATE "EmailMessage"
       SET attempts = attempts + 1,
           next_attempt_at = (now() AT TIME ZONE 'UTC') + ${LEASE_MIN} * interval '1 minute',
           updated_at = (now() AT TIME ZONE 'UTC')
     WHERE id = (
       SELECT id FROM "EmailMessage"
        WHERE status = 'QUEUED' AND next_attempt_at <= (now() AT TIME ZONE 'UTC')
        ORDER BY id
        LIMIT 1
        FOR UPDATE SKIP LOCKED)
    RETURNING id`;
  return rows[0]?.id ?? null;
}

async function deliver(id: number) {
  const row = await prisma.emailMessage.findUnique({ where: { id }, include: { files: { orderBy: { id: "asc" } } } });
  if (!row) return;
  const mine = { id, status: "QUEUED" as const };
  try {
    if (row.files.some((f) => !f.data)) throw new EmailError("The attachment is no longer kept. Send a new email instead.", "", false);
    await sendEmail({
      to: row.to_email,
      cc: row.cc,
      replyTo: row.reply_to ?? undefined,
      fromName: row.from_name ?? undefined,
      subject: row.subject,
      html: row.html,
      files: row.files.map((f) => ({ name: f.name, data: Buffer.from(f.data!) })),
    });
  } catch (err) {
    const known = err instanceof EmailError ? err : null;
    const message = known?.message ?? "The email could not be sent.";
    console.error(`Email #${id} (${row.kind}) not sent, attempt ${row.attempts}: ${message} [${known?.detail ?? String(err)}]`);
    if ((known?.retryable ?? true) && row.attempts < MAX_ATTEMPTS) {
      const wait = BACKOFF_MIN[Math.min(row.attempts, BACKOFF_MIN.length) - 1] ?? 60;
      await prisma.emailMessage.updateMany({ where: mine, data: { error: message, next_attempt_at: new Date(Date.now() + wait * 60_000) } });
      return;
    }
    const { count } = await prisma.emailMessage.updateMany({ where: mine, data: { status: "FAILED", error: message } });
    if (count && row.sent_by) {
      const of = { where: { id: row.ref_id ?? 0 }, select: { order_id: true } };
      const about = row.ref_type === "invoice" ? await prisma.invoice.findUnique(of) : row.ref_type === "payment" ? await prisma.orderPayment.findUnique(of) : null;
      const link = row.ref_type === "quotation" && row.ref_id ? `quotation/${row.ref_id}` : null;
      await notifyUser(row.sent_by, "Email not sent", `"${row.subject}" did not reach ${row.to_email}. ${message}`, "warning", about?.order_id ?? null, link).catch(() => {});
    }
    return;
  }
  // The bytes are not needed again; the names stay for the log.
  await prisma.$transaction([
    prisma.emailMessage.updateMany({ where: mine, data: { status: "SENT", sent_at: new Date(), error: null } }),
    prisma.emailFile.updateMany({ where: { email_id: id }, data: { data: null } }),
  ]);
}

let running = false;

/** One pass of the sender: everything due now, one at a time. Exported so tests need no timer. */
export async function sendDueEmails(): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    let n = 0;
    for (let id = await claimOne(); id !== null; id = await claimOne()) {
      await deliver(id);
      n++;
    }
    return n;
  } finally {
    running = false;
  }
}

/** Drops the files of emails that failed long ago. */
export const dropOldFiles = (now = new Date()) =>
  prisma.emailFile.updateMany({
    where: { data: { not: null }, email: { status: "FAILED", updated_at: { lt: new Date(+now - KEEP_FAILED_DAYS * 86_400_000) } } },
    data: { data: null },
  });

/** Puts a failed email back in the queue. False when it is not failed, or its files are gone. */
export async function requeueEmail(id: number): Promise<boolean> {
  const { count } = await prisma.emailMessage.updateMany({
    where: { id, status: "FAILED", html: { not: "" }, files: { none: { data: null } } },
    data: { status: "QUEUED", attempts: 0, next_attempt_at: new Date(), error: null },
  });
  return count > 0;
}

let timer: NodeJS.Timeout | null = null;

export function startEmailSender() {
  if (timer || !EMAIL_READY) return;
  const failed = (what: string) => (err: unknown) => console.error(`${what} failed:`, err instanceof Error ? err.message : err);
  timer = setInterval(() => void sendDueEmails().catch(failed("Email sender pass")), TICK_MS);
  timer.unref();
  setInterval(() => void dropOldFiles().catch(failed("Email file cleanup")), 6 * 3_600_000).unref();
}
