import { currentBranch } from "../utils/branch-scope";
import { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { APPROVAL_KINDS } from "../utils/approval-kinds";
import { shortenClients } from "../utils/client-short-names";
import { returnLink } from "./approval-returns";
import { dayWindow } from "./day-sheet";

/**
 * Every request of every kind as one list, read by "My Requests" and by the admin's History (owner,
 * 2026-12-29). The tables are joined into one query, so the database filters, sorts and pages.
 *
 * A line's minimum rate, its cost and its profit are never selected here: the rate shown for a low
 * rate is the one that was asked for. Someone recording a thing at once with their own approval did
 * not ask anybody, so it is in neither list.
 */

const EXTRA_KINDS = [
  { key: "LOW_RATE", label: "Rate below the allowed rate" },
  { key: "PAYMENT", label: "Payment request" },
  { key: "PAYMENT_CLAIM", label: "Client payment" },
  { key: "LEAVE", label: "Leave" },
  { key: "OVERTIME", label: "Overtime" },
  { key: "CUSTOM_JOB", label: "Custom job" },
  { key: "CHAT_GROUP", label: "Chat group" },
  { key: "BANK", label: "Bank" },
  { key: "ATTENDANCE", label: "Attendance" },
] as const;

export const LOG_KINDS: { key: string; label: string }[] = [
  // Every payment request is one kind here, whatever stage it was decided at.
  ...APPROVAL_KINDS.filter((k) => !("payment" in k)).map(({ key, label }) => ({ key, label })),
  ...EXTRA_KINDS,
];
const LABEL = new Map(LOG_KINDS.map((k) => [k.key, k.label]));
export const isLogKind = (k: unknown): k is string => typeof k === "string" && LABEL.has(k);

export const LOG_STATUSES = ["WAITING", "APPROVED", "REJECTED", "RETURNED", "CANCELLED"] as const;
export type LogStatus = (typeof LOG_STATUSES)[number];

export const LOG_PAGE = 50;

export interface LogFilter {
  /** "mine" is what this person asked for; "history" is everything decided. */
  view: { mine: number } | "history";
  kinds?: string[];
  status?: LogStatus;
  /** Who asked or who decided. */
  person?: number;
  /** Days in India, by the date decided (history) or asked (mine). */
  from?: string;
  to?: string;
  q?: string;
  page: number;
  /** False for a role that sees no money: no amounts, and no summaries that may hold one. */
  money: boolean;
}

export interface LogRow {
  key: string;
  source: string;
  id: number;
  kind: string;
  label: string;
  title: string;
  client: string | null;
  order: { id: number; order_no: string } | null;
  asked_by: { id: number; name: string } | null;
  asked_at: Date;
  status: LogStatus;
  decided_by: { id: number; name: string; role: string } | null;
  decided_at: Date | null;
  note: string | null;
  detail: string | null;
  amount: number | null;
  /** Where it opens, in the form notifications use; null when it has no page. */
  link: string | null;
}

const { sql, empty, join } = Prisma;

/** The columns are plain timestamps in UTC, so a moment is compared as one. */
const at = (d: Date) => sql`${d.toISOString().slice(0, 23)}::text::timestamp`;

const remarkKind = (col: Prisma.Sql) => sql`CASE ${col} WHEN 'Reprint' THEN 'REPRINT' WHEN 'Sample' THEN 'SAMPLE' WHEN 'UnderWarranty' THEN 'UNDER_WARRANTY'
  WHEN 'FreeOfCost' THEN 'FREE_OF_COST' WHEN 'Recce' THEN 'RECCE_ORDER' WHEN 'ExtraAmount' THEN 'EXTRA_AMOUNT' WHEN 'LessAmount' THEN 'LESS_AMOUNT'
  WHEN 'Revised' THEN 'ORDER_CHANGE' ELSE 'OTHER_REQUEST' END`;

/** PENDING, Requested and the like, in one set of words. */
const state = (col: Prisma.Sql) => sql`CASE lower(${col}::text) WHEN 'pending' THEN 'WAITING' WHEN 'requested' THEN 'WAITING' WHEN 'approved' THEN 'APPROVED'
  WHEN 'active' THEN 'APPROVED' WHEN 'replaced' THEN 'APPROVED' WHEN 'used' THEN 'APPROVED' WHEN 'rejected' THEN 'REJECTED' ELSE 'CANCELLED' END`;

const none = sql`NULL::text`;
const noInt = sql`NULL::int`;
const noSum = sql`NULL::numeric`;

/**
 * An answer to a line's remark that took the remark off, or put another in its place, is on the line
 * no more. The change history still has it. Only the newest part of that long table is read.
 */
const AUDIT_ROWS = 100_000;
/** The database writes this one by its own clock, in its own time zone. */
const changedAt = sql`a.changed_at::timestamptz AT TIME ZONE 'UTC'`;
const clearedRemarks = (asker?: number) => sql`
  SELECT 'line_remark_past', a.record_id, ${remarkKind(sql`a.old_data->>'remarks'`)}, (a.old_data->>'order_id')::int, ${none},
    (a.old_data->>'remarks_set_by')::int, a.changed_by, ${none},
    CASE WHEN a.changed_by = (a.old_data->>'remarks_set_by')::int THEN 'CANCELLED' WHEN a.new_data->>'remarks' IS NULL THEN 'REJECTED' ELSE 'APPROVED' END,
    (a.old_data->>'remarks_set_at')::timestamp, ${changedAt}, ${none},
    concat_ws(' · ', a.old_data->>'media', a.old_data->>'remarks_other_text', CASE WHEN a.new_data->>'remarks' IS NOT NULL THEN 'Changed to ' || (a.new_data->>'remarks') END),
    (a.old_data->>'adjustment_amount')::numeric
  FROM (
    SELECT record_id, old_data, new_data, changed_by, changed_at FROM "AuditLog"
    WHERE id > (SELECT coalesce(max(id), 0) - ${AUDIT_ROWS} FROM "AuditLog") AND table_name = 'OrderItem' AND action = 'UPDATE'
      ${asker ? sql`AND record_id IN (SELECT i.id FROM "OrderItem" i JOIN "Notification" n ON n.order_id = i.order_id WHERE n.user_id = ${asker} AND n.title LIKE 'Request %')` : empty}
    OFFSET 0
  ) a
  WHERE a.old_data->>'remarks' IS NOT NULL AND a.old_data->>'remarks_confirmed' = 'false' AND a.old_data->>'remarks_set_by' IS NOT NULL
    AND a.old_data->>'remarks' IS DISTINCT FROM a.new_data->>'remarks' AND a.changed_by IS NOT NULL
    ${asker ? sql`AND a.old_data->>'remarks_set_by' = ${String(asker)}` : empty}`;

/** A reprint or warranty line refused before its printing began is deleted, so it too is only in the history. */
const deletedRedos = (asker?: number) => sql`
  SELECT 'redo_past', a.record_id, CASE a.old_data->>'redo_kind' WHEN 'WARRANTY' THEN 'UNDER_WARRANTY' ELSE 'REPRINT' END, (a.old_data->>'order_id')::int, ${none},
    (a.old_data->>'redo_by')::int, coalesce((a.old_data->>'redo_decided_by')::int, a.changed_by), ${none},
    CASE WHEN a.changed_by = (a.old_data->>'redo_by')::int THEN 'CANCELLED' ELSE 'REJECTED' END,
    (a.old_data->>'redo_at')::timestamp, ${changedAt}, a.old_data->>'redo_note',
    concat_ws(' · ', CASE WHEN a.old_data->>'redo_kind' = 'URGENT_REPRINT' THEN 'Urgent' END, a.old_data->>'media', a.old_data->>'redo_reason'), ${noSum}
  FROM (
    SELECT record_id, old_data, changed_by, changed_at FROM "AuditLog"
    WHERE id > (SELECT coalesce(max(id), 0) - ${AUDIT_ROWS} FROM "AuditLog") AND table_name = 'OrderItem' AND action = 'DELETE' OFFSET 0
  ) a
  WHERE a.old_data->>'redo_state' IN ('PENDING', 'REJECTED') AND a.changed_by IS NOT NULL
    -- An order deleted whole takes its lines with it: nobody refused those.
    AND EXISTS (SELECT 1 FROM "Order" x WHERE x.id = (a.old_data->>'order_id')::int)
    ${asker ? sql`AND a.old_data->>'redo_by' = ${String(asker)}` : empty}`;

/** Every payment as its asker sees it: one row, with the last answer it had. */
const paymentsAsked = sql`
  SELECT 'payment', p.id, 'PAYMENT', p.order_id, ${none}, p.requested_by,
    CASE WHEN p.status IN ('ADMIN_REVIEW', 'CCM_REVIEW', 'CANCELLED') THEN NULL ELSE e.actor_id END, e.actor_role::text,
    CASE p.status::text WHEN 'ADMIN_REVIEW' THEN 'WAITING' WHEN 'CCM_REVIEW' THEN 'WAITING' WHEN 'INFO_REQUESTED' THEN 'RETURNED' WHEN 'REJECTED' THEN 'REJECTED' WHEN 'CANCELLED' THEN 'CANCELLED' ELSE 'APPROVED' END,
    p.created_at, CASE WHEN p.status IN ('ADMIN_REVIEW', 'CCM_REVIEW', 'CANCELLED') THEN NULL ELSE e.created_at END,
    CASE WHEN p.status IN ('ADMIN_REVIEW', 'CCM_REVIEW', 'CANCELLED') THEN NULL ELSE e.note END, p.purpose, p.amount
  FROM "PaymentRequest" p
  LEFT JOIN LATERAL (SELECT x.actor_id, x.actor_role, x.created_at, x.note FROM "PaymentRequestEvent" x
    WHERE x.request_id = p.id AND x.action IN ('APPROVE', 'REJECT', 'RETURN') ORDER BY x.id DESC LIMIT 1) e ON true`;

/** Every answer to a payment, each with who gave it: the Admin's and Cost Control's are two rows. */
const paymentsAnswered = sql`
  SELECT 'payment', p.id, 'PAYMENT', p.order_id, ${none}, p.requested_by, e.actor_id, e.actor_role::text,
    CASE e.action::text WHEN 'APPROVE' THEN 'APPROVED' WHEN 'REJECT' THEN 'REJECTED' ELSE 'RETURNED' END,
    p.created_at, e.created_at, e.note, p.purpose, p.amount
  FROM "PaymentRequestEvent" e JOIN "PaymentRequest" p ON p.id = e.request_id WHERE e.action IN ('APPROVE', 'REJECT', 'RETURN')`;

/** source, id, kind, order_id, ref, asker, decider, decider_role, status, asked, decided, note, detail, amount */
const entries = (asker?: number) => join([
  sql`SELECT 'change', id, CASE kind::text WHEN 'LINE_EDIT' THEN 'ORDER_CHANGE' WHEN 'RATE_CHANGE' THEN 'ORDER_CHANGE' WHEN 'COMBINE_ORDERS' THEN 'COMBINE_ORDERS' WHEN 'REOPEN' THEN 'REOPEN_ORDER' WHEN 'CANCEL_ORDER' THEN 'CANCEL_ORDER' ELSE 'OTHER_REQUEST' END,
      order_id, ${none}, requested_by, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, decision_note, concat_ws(' · ', nullif(summary, ''), reason), ${noSum} FROM "ChangeRequest"`,
  sql`SELECT 'adjustment', id, ${remarkKind(sql`type::text`)}, order_id, ${none}, requested_by, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, decision_note, reason, amount FROM "OrderAdjustment"`,
  // A reprint or warranty line speaks for itself below, and so for the old line it made a loss.
  sql`SELECT 'line_remark', i.id, ${remarkKind(sql`i.remarks::text`)}, i.order_id, ${none}, i.remarks_set_by, i.remarks_confirmed_by, ${none},
      CASE WHEN i.remarks_confirmed THEN 'APPROVED' WHEN o.status = 'Completed' THEN 'CANCELLED' ELSE 'WAITING' END,
      i.remarks_set_at, i.remarks_confirmed_at, ${none}, concat_ws(' · ', i.media, i.remarks_other_text), i.adjustment_amount
    FROM "OrderItem" i JOIN "Order" o ON o.id = i.order_id
    WHERE i.remarks IS NOT NULL AND i.remarks_set_by IS NOT NULL AND i.redo_state IS NULL AND (NOT i.remarks_confirmed OR i.remarks_confirmed_by IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM "OrderItem" r WHERE r.redo_of_id = i.id AND r.redo_state = 'APPROVED' AND r.redo_kind <> 'WARRANTY')`,
  clearedRemarks(asker),
  deletedRedos(asker),
  sql`SELECT 'redo', id, CASE redo_kind::text WHEN 'WARRANTY' THEN 'UNDER_WARRANTY' ELSE 'REPRINT' END, order_id, ${none}, redo_by, redo_decided_by, ${none}, ${state(sql`redo_state`)},
      redo_at, redo_decided_at, redo_note, concat_ws(' · ', CASE WHEN redo_kind = 'URGENT_REPRINT' THEN 'Urgent' END, media, redo_reason), ${noSum} FROM "OrderItem" WHERE redo_state IS NOT NULL`,
  // One row for the lines of an order asked and answered together.
  sql`SELECT 'low_rate', min(id), 'LOW_RATE', order_id, ${none}, low_rate_by, low_rate_decided_by, ${none},
      CASE WHEN low_rate_state = 'PENDING' THEN 'WAITING' WHEN low_rate_state = 'CHANGED' AND low_rate_by = low_rate_decided_by THEN 'CANCELLED' ELSE 'APPROVED' END,
      min(low_rate_at), max(low_rate_decided_at), CASE WHEN low_rate_state = 'CHANGED' THEN 'The rate was changed.' END,
      concat_ws(' · ', CASE WHEN count(*) = 1 THEN min(media) ELSE count(*) || ' lines' END, max(low_rate_reason)), CASE WHEN count(*) = 1 THEN min(low_rate_asked) END
    FROM "OrderItem" WHERE low_rate_state IS NOT NULL GROUP BY order_id, low_rate_by, low_rate_decided_by, low_rate_state, date_trunc('minute', coalesce(low_rate_decided_at, low_rate_at))`,
  // One row for the rates of a client asked and answered together. A rate that needed nobody is left out.
  sql`SELECT 'rate_card', min(r.id), 'RATE_CARD', ${noInt}, c.name, r.created_by, r.decided_by, ${none},
      CASE WHEN r.status = 'REJECTED' AND r.decided_by IS NULL THEN 'CANCELLED' ELSE ${state(sql`r.status`)} END,
      min(r.created_at), max(r.decided_at), max(r.decision_note), CASE WHEN count(*) = 1 THEN min(m.name) ELSE count(*) || ' rates' END, CASE WHEN count(*) = 1 THEN min(r.rate) END
    FROM "RateCard" r JOIN "Client" c ON c.id = r.client_id JOIN "Media" m ON m.id = r.media_id
    WHERE r.status IN ('PENDING', 'REJECTED') OR r.decided_by IS NOT NULL
    GROUP BY c.name, r.created_by, r.decided_by, r.status, date_trunc('minute', coalesce(r.decided_at, r.created_at))`,
  sql`SELECT 'name', id, CASE kind::text WHEN 'LOCATION' THEN 'AREA_NAME' WHEN 'MEDIA' THEN 'LINE_ITEM' ELSE 'NEW_CLIENT' END, ${noInt}, name, requested_by, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, reject_reason,
      concat_ws(' · ', CASE WHEN status::text = 'PENDING' AND waits_for_id IS NOT NULL THEN 'Waiting for its area to be approved' || coalesce(': ' || (SELECT area.name FROM "MasterNameRequest" area WHERE area.id = n.waits_for_id), '') END,
        note, CASE WHEN final_name <> name THEN 'Added as ' || final_name END), ${noSum} FROM "MasterNameRequest" n`,
  sql`SELECT 'client_access', r.id, 'CLIENT_ACCESS', ${noInt}, c.name, r.requester_id, r.decided_by, ${none}, ${state(sql`r.status`)}, r.created_at, r.decided_at, r.decision_note, r.reason, ${noSum}
    FROM "ClientAccessRequest" r JOIN "Client" c ON c.id = r.client_id`,
  sql`SELECT 'order_block', id, 'CLIENT_HOLD', ${noInt}, client_name, requested_by, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, decision_note, reason, ${noSum} FROM "OrderBlockException"`,
  sql`SELECT 'close_short', id, 'CLOSE_SHORT', order_id, ${none}, requested_by, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, decision_note, reason, short_amount FROM "CloseRequest"`,
  sql`SELECT 'lump_sum', id, 'LUMP_SUM', order_id, client_name, requested_by, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, decision_note, concat_ws(' · ', store_name, location, description), amount FROM "LumpSumRequest"`,
  sql`SELECT 'credit_note', c.id, 'CREDIT_NOTE', i.order_id, ${none}, c.asked_by, c.decided_by, ${none}, CASE WHEN c.status = 'ISSUED' THEN 'APPROVED' ELSE ${state(sql`c.status`)} END, c.created_at, c.decided_at, c.decision_note,
      concat_ws(' · ', 'Bill ' || i.invoice_no, CASE WHEN c.kind = 'REBILL' THEN 'To be billed again' ELSE 'Bill lowered' END, c.reason, 'No ' || c.note_no), c.amount
    FROM "CreditNote" c JOIN "Invoice" i ON i.id = c.invoice_id`,
  asker ? paymentsAsked : paymentsAnswered,
  sql`SELECT 'payment_claim', id, 'PAYMENT_CLAIM', order_id, ${none}, submitted_by, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, decision_note, remarks, amount FROM "ClientPaymentClaim"`,
  sql`SELECT 'csm_day', id, CASE kind::text WHEN 'VISIT' THEN 'CSM_VISIT' ELSE 'NO_UNIFORM' END, ${noInt}, client_name, user_id, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, decision_note,
      concat_ws(' · ', to_char(day, 'DD Mon YYYY'), area, reason), ${noSum} FROM "CsmDayRequest"`,
  sql`SELECT 'csm_leave', l.id, 'CSM_LEAVE', ${noInt}, ${none}, l.user_id, l.decided_by, ${none},
      CASE l.status::text WHEN 'APPROVED' THEN 'APPROVED' WHEN 'REJECTED' THEN 'REJECTED' WHEN 'CANCELLED' THEN 'CANCELLED' ELSE 'WAITING' END, l.created_at, l.decided_at, l.decision_note,
      concat_ws(' · ', to_char(l.from_date, 'DD Mon YYYY') || CASE WHEN l.to_date > l.from_date THEN ' to ' || to_char(l.to_date, 'DD Mon YYYY') ELSE '' END, 'Cover: ' || c.name, l.reason), ${noSum}
    FROM "CsmLeave" l LEFT JOIN "User" c ON c.id = l.cover_id`,
  // Only leave the person asked for; the office recording it for them asked nobody.
  sql`SELECT 'leave', id, 'LEAVE', ${noInt}, ${none}, user_id, decided_by, ${none}, CASE WHEN cancelled_at IS NOT NULL THEN 'CANCELLED' ELSE ${state(sql`status`)} END, created_at, decided_at, reject_reason,
      concat_ws(' · ', to_char(from_date, 'DD Mon YYYY') || CASE WHEN to_date > from_date THEN ' to ' || to_char(to_date, 'DD Mon YYYY') ELSE '' END, reason), ${noSum} FROM "LeaveRecord" WHERE created_by = user_id`,
  sql`SELECT 'overtime', id, 'OVERTIME', ${noInt}, ${none}, user_id, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, reject_reason,
      concat_ws(' · ', to_char(work_date, 'DD Mon YYYY'), start_time || ' to ' || end_time, remarks), ${noSum} FROM "OvertimeEntry"`,
  sql`SELECT 'custom_job', id, 'CUSTOM_JOB', ${noInt}, name, user_id, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, reject_reason, concat_ws(' · ', to_char(work_date, 'DD Mon YYYY'), work_details), ${noSum} FROM "CustomJobRequest"`,
  sql`SELECT 'chat_group', id, 'CHAT_GROUP', ${noInt}, name, owner_id, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, reject_reason, ${none}, ${noSum}
    FROM "ChatRoom" WHERE kind = 'GROUP' AND (status <> 'ACTIVE' OR decided_by IS NOT NULL)`,
  sql`SELECT 'bank', id, 'BANK', ${noInt}, short_name, created_by, decided_by, ${none}, ${state(sql`status`)}, created_at, decided_at, reject_reason, ${none}, ${noSum} FROM "BankAccount" WHERE status <> 'ARCHIVED'`,
  sql`SELECT 'attendance', q.id, 'ATTENDANCE', ${noInt}, ${none}, q.asked_by, q.decided_by, ${none}, ${state(sql`q.status`)}, q.created_at, q.decided_at, q.decision_note,
      concat_ws(' · ', CASE WHEN q.user_id IS DISTINCT FROM q.asked_by THEN coalesce(u.name, p.name, q.number) END,
        CASE q.kind::text WHEN 'TIMES' THEN 'Time correction' WHEN 'FULL_DAY' THEN 'Count as present' WHEN 'LATE' THEN 'Late permission' WHEN 'EARLY' THEN 'Early permission' ELSE 'Leave' END,
        to_char(q.day, 'DD Mon YYYY') || CASE WHEN q.to_day > q.day THEN ' to ' || to_char(q.to_day, 'DD Mon YYYY') ELSE '' END,
        to_char(q.in_at + interval '330 minutes', 'HH12:MI am') || ' to ' || to_char(q.out_at + interval '330 minutes', 'HH12:MI am'), q.reason), ${noSum}
    FROM "AttendanceRequest" q LEFT JOIN "User" u ON u.id = q.user_id LEFT JOIN "BioPerson" p ON p.number = q.number`,
], " UNION ALL ");

/**
 * A request sent back is closed in its own table as a refusal is; the row beside it says what really
 * happened (services/approval-returns). A line can be asked about more than once, so the two must be
 * of the same moment. A rate sent back was lowered to the allowed one meanwhile, which reads as approved.
 */
const sentBack = sql`LEFT JOIN "ApprovalReturn" b ON b.source = CASE WHEN r.source IN ('line_remark_past', 'redo', 'redo_past') THEN 'line_remark' ELSE r.source END
  AND b.ref_id = r.id AND (r.status = 'REJECTED' OR (r.source = 'low_rate' AND r.status = 'APPROVED')) AND abs(extract(epoch FROM b.returned_at - r.decided)) < 60`;

interface Raw {
  source: string; id: number; kind: string; order_id: number | null; ref: string | null; status: LogStatus;
  asked: Date; decided: Date | null; note: string | null; detail: string | null; amount: Prisma.Decimal | null;
  order_no: string | null; client: string | null; is_general: boolean | null;
  /** Still to be corrected by whoever asked. */
  back_id: number | null;
  asker: number | null; asker_name: string | null; decider: number | null; decider_name: string | null; decider_role: string | null;
}

const linkOf = (r: Raw, mine: boolean): string | null => {
  if (mine && r.back_id) return returnLink(r.back_id);
  if (r.source === "payment") return `pr/${r.id}`;
  if (r.order_id && !r.is_general) return `order/${r.order_id}`;
  switch (r.source) {
    case "rate_card": return `rates/card/${encodeURIComponent(r.ref ?? "")}`;
    case "csm_leave": return `csm-leave/${r.id}`;
    case "csm_day": return "my-days";
    case "leave": return `leave/${r.id}`;
    case "overtime": return `overtime/${r.id}`;
    case "custom_job": return `custom-jobs/${r.id}`;
    case "client_access": return `client-access/${r.id}`;
    case "lump_sum": return `lump-sum/${r.id}`;
    case "attendance": return mine ? `my-attendance/${r.id}` : "attendance";
    case "bank": return `banks/${r.id}`;
    case "chat_group": return r.status === "APPROVED" ? `chat/${r.id}` : null;
    default: return null;
  }
};

const CLIENT_REF = new Set(["rate_card", "client_access", "order_block", "lump_sum", "csm_day"]);

/** One page of the list, the newest first, and whether another follows. */
export async function requestLog(f: LogFilter): Promise<{ rows: LogRow[]; more: boolean }> {
  const mine = f.view === "history" ? undefined : f.view.mine;
  const branch = currentBranch();
  const when = mine ? sql`e.asked` : sql`e.decided`;
  const q = f.q?.trim().toLowerCase();
  // Pages show clients by their short names, so those are searched as well.
  const named = q ? (await prisma.client.findMany({ where: { short_name: { contains: q, mode: "insensitive" } }, select: { name: true }, take: 100 })).map((c) => c.name.toLowerCase()) : [];
  const has = (col: Prisma.Sql) => sql`strpos(lower(coalesce(${col}, '')), ${q}) > 0`;
  const client = sql`coalesce(CASE WHEN o.is_general THEN NULL ELSE o.client_name END, e.ref)`;

  const where = [
    mine
      ? sql`e.asker = ${mine}`
      : sql`e.status IN ('APPROVED', 'REJECTED', 'RETURNED') AND e.decided IS NOT NULL AND e.decider IS NOT NULL`,
    // A person's own requests stay theirs; the history keeps to the reader's branch.
    ...(!mine && branch !== null ? [sql`(o.branch_id = ${branch} OR (o.branch_id IS NULL AND a.branch_id = ${branch}))`] : []),
    sql`NOT (e.asker IS NOT NULL AND e.decider IS NOT NULL AND e.asker = e.decider AND e.decided IS NOT NULL AND abs(extract(epoch FROM e.decided - e.asked)) < 2)`,
    ...(f.kinds?.length ? [sql`e.kind IN (${join(f.kinds)})`] : []),
    ...(f.status ? [sql`e.status = ${f.status}`] : []),
    ...(f.person ? [sql`(e.asker = ${f.person} OR e.decider = ${f.person})`] : []),
    ...(f.from ? [sql`${when} >= ${at(dayWindow(f.from).start)}`] : []),
    ...(f.to ? [sql`${when} < ${at(dayWindow(f.to).end)}`] : []),
    ...(q
      ? [sql`(${has(sql`o.order_no`)} OR ${has(client)} OR ${has(sql`a.name`)} OR ${has(sql`d.name`)} OR ${has(sql`e.note`)} OR ${has(sql`e.detail`)}
          ${named.length ? sql`OR lower(${client}) IN (${join(named)})` : empty})`]
      : []),
  ];

  const raw = await prisma.$queryRaw<Raw[]>`
    WITH r(source, id, kind, order_id, ref, asker, decider, decider_role, status, asked, decided, note, detail, amount) AS (${entries(mine)}),
    e AS (SELECT r.source, r.id, r.kind, r.order_id, r.ref, r.asker, r.decider, r.decider_role, CASE WHEN b.id IS NULL THEN r.status ELSE 'RETURNED' END AS status,
      r.asked, r.decided, coalesce(b.note, r.note) AS note, r.detail, r.amount, CASE WHEN b.resolved_at IS NULL THEN b.id END AS back_id FROM r ${sentBack})
    SELECT e.source, e.id, e.kind, e.order_id, e.ref, e.status, e.asked, e.decided, e.note, e.detail, e.amount, e.back_id,
      o.order_no, o.client_name AS client, o.is_general, e.asker, a.name AS asker_name, e.decider, d.name AS decider_name, coalesce(e.decider_role, d.role::text) AS decider_role
    FROM e LEFT JOIN "Order" o ON o.id = e.order_id LEFT JOIN "User" a ON a.id = e.asker LEFT JOIN "User" d ON d.id = e.decider
    WHERE ${join(where, " AND ")}
    ORDER BY ${when} DESC NULLS LAST, e.source, e.id DESC
    LIMIT ${LOG_PAGE + 1} OFFSET ${(f.page - 1) * LOG_PAGE}`;

  const page = raw.slice(0, LOG_PAGE);
  await addRemarkNotes(page);
  const texts = await shortenClients(page.flatMap((r) => [r.note ?? "", r.detail ?? ""]));
  const rows = page.map((r, i): LogRow => {
    const order = r.order_id && r.order_no && !r.is_general ? { id: r.order_id, order_no: r.order_no } : null;
    const label = LABEL.get(r.kind) ?? "Request";
    return {
      key: `${r.source}-${r.id}-${r.decided?.getTime() ?? 0}`,
      source: r.source,
      id: r.id,
      kind: r.kind,
      label,
      title: order?.order_no ?? (r.is_general ? "General expense" : (r.ref ?? label)),
      client: order ? r.client : CLIENT_REF.has(r.source) ? r.ref : null,
      order,
      asked_by: r.asker && r.asker_name ? { id: r.asker, name: r.asker_name } : null,
      asked_at: r.asked,
      status: r.status,
      decided_by: r.decider && r.decider_name ? { id: r.decider, name: r.decider_name, role: r.decider_role ?? "" } : null,
      decided_at: r.decided,
      note: texts[i * 2] || null,
      detail: f.money || r.source !== "change" ? texts[i * 2 + 1] || null : null,
      amount: f.money && r.amount != null ? Number(r.amount) : null,
      link: linkOf(r, !!mine),
    };
  });
  return { rows, more: raw.length > LOG_PAGE };
}

/** What the admin wrote when refusing a line's remark went only to whoever asked, in their alert. */
async function addRemarkNotes(rows: Raw[]) {
  const past = rows.filter((r) => (r.source === "line_remark_past" || r.source === "redo_past") && !r.note && r.status !== "CANCELLED" && r.asker && r.order_id && r.decided);
  if (!past.length) return;
  const alerts = await prisma.notification.findMany({
    where: { user_id: { in: past.map((r) => r.asker!) }, order_id: { in: past.map((r) => r.order_id!) }, title: { startsWith: "Request " } },
    select: { user_id: true, order_id: true, body: true, created_at: true },
  });
  for (const r of past) {
    const own = alerts.find((n) => n.user_id === r.asker && n.order_id === r.order_id && Math.abs(n.created_at.getTime() - r.decided!.getTime()) < 15_000);
    r.note = own?.body.split(". Note: ").slice(1).join(". Note: ") || null;
  }
}
