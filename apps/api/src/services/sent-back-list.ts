import type { ApprovalReturn } from "@prisma/client";
import { KIND_LABEL } from "../controllers/change-requests.controller";
import { AMOUNT_LABEL, REMARK_LABEL } from "../controllers/send-back.controller";
import { KIND_LABELS, type MasterKind } from "../utils/master-names";
import { CSM_DAY_NAME } from "../utils/csm-requests";
import { REDO_LABEL, remarkOfRedo } from "../utils/order-redo";
import { lineAsAsked } from "../utils/order-returns";
import { prisma } from "../utils/prisma";
import { dayKey } from "../utils/work-allocation";
import { leaveDates } from "./csm-leave";
import { attendancePersonName } from "./attendance-people";
import { ATTENDANCE_REQUEST_NAME, attendanceRequestWords } from "../utils/attendance-requests";
import type { ReturnSource } from "./approval-returns";

/**
 * What was sent back to one person and not corrected yet, each with what they had asked for, so its
 * form opens filled in (owner, 2027-01-01). Only ever read for the person who asked. `ask` is null
 * when the thing it was about is gone: then it can only be dropped.
 */

export interface SentBack {
  id: number;
  source: ReturnSource;
  label: string;
  title: string;
  client: string | null;
  order: { id: number; order_no: string } | null;
  /** What to correct, and who says so. */
  note: string;
  returned_by: string | null;
  returned_at: Date;
  /** What they had asked for, in a sentence or a few lines. */
  asked: string;
  /** The values its form takes, by source: web api/sentBack.ts has their shapes. */
  ask: Record<string, unknown> | null;
}

type Found = Pick<SentBack, "label" | "title" | "asked"> & { client?: string | null; order?: SentBack["order"]; ask: SentBack["ask"] };
const words = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");
const inr = (n: unknown) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const num = (n: unknown) => Number(n);
const orderPick = { select: { id: true, order_no: true, client_name: true, cancelled_at: true, merged_into_id: true } } as const;
type Order = { id: number; order_no: string; client_name: string; cancelled_at: Date | null; merged_into_id: number | null };
/** Nothing more is asked for on an order that was cancelled or went into another one. */
const live = (o: Order) => !o.cancelled_at && !o.merged_into_id;
const ofOrder = (o: Order) => ({ title: o.order_no, client: o.client_name, order: { id: o.id, order_no: o.order_no } });

const LABEL: Record<ReturnSource, string> = {
  change: "Order change", adjustment: "Order amount", line_remark: "Line remark", low_rate: "Rate below the allowed rate", rate_card: "Rate card", name: "New name",
  client_access: "Borrow a client", order_block: "Client on hold", close_short: "Close short", lump_sum: "Lump-sum order", credit_note: "Credit note", payment_claim: "Client payment",
  csm_day: "Visit or no-uniform day", csm_leave: "Leave", leave: "Leave", overtime: "Overtime", custom_job: "Custom job", chat_group: "Chat group", bank: "Bank", attendance: "Attendance",
};

async function lineRemark(itemId: number, returnedAt: Date): Promise<Found | null> {
  const was = await lineAsAsked(prisma, itemId, returnedAt);
  if (!was) return null;
  const redo = was.redo_state === "PENDING" && was.redo_kind ? String(was.redo_kind) : null;
  const order = await prisma.order.findUnique({ where: { id: num(was.order_id) }, ...orderPick });
  if (!order) return null;
  const line = await prisma.orderItem.findUnique({ where: { id: redo ? num(was.redo_of_id) : itemId }, select: { id: true, s_no: true, media: true, orderStore: { select: { store_name: true } } } });
  const type = redo ? remarkOfRedo(redo) : String(was.remarks);
  const reason = (redo ? was.redo_reason : was.remarks_other_text) ?? "";
  const label = redo ? REDO_LABEL[redo]! : REMARK_LABEL[type] ?? type;
  const mayAsk = line && live(order) && ["Reprint", "Sample", "UnderWarranty", "FreeOfCost", "Recce", "Other"].includes(type);
  return {
    label, ...ofOrder(order),
    asked: words(line ? `Line ${line.s_no}, ${line.media}, ${line.orderStore.store_name}` : String(was.media), type === "Reprint" && `to print ${was.media}, ${num(was.width_inches)} x ${num(was.height_inches)}, qty ${num(was.qty)}, rate ${inr(was.rate)}`, reason),
    ask: mayAsk
      ? {
          order_id: order.id, item_id: line.id, type, reason, urgent: redo === "URGENT_REPRINT",
          reprint_item: type === "Reprint" ? { media: was.media, width_inches: num(was.width_inches), height_inches: num(was.height_inches), qty: num(was.qty), rate: num(was.rate) } : null,
        }
      : null,
  };
}

/** What was asked for, or null when it is gone. */
export async function askedFor(r: Pick<ApprovalReturn, "source" | "ref_id" | "user_id" | "returned_at">): Promise<Found | null> {
  const where = { id: r.ref_id };
  switch (r.source as ReturnSource) {
    case "change": {
      const c = await prisma.changeRequest.findUnique({ where, include: { order: orderPick } });
      if (!c) return null;
      const other = c.other_order_id ? await prisma.order.findUnique({ where: { id: c.other_order_id }, select: { id: true, order_no: true } }) : null;
      return { label: KIND_LABEL[c.kind] ?? c.kind, ...ofOrder(c.order), asked: c.kind === "OTHER" ? c.reason : words(c.summary, c.reason), ask: live(c.order) ? { kind: c.kind, order_id: c.order_id, reason: c.reason, payload: c.payload, other_order: other } : null };
    }
    case "adjustment": {
      const a = await prisma.orderAdjustment.findUnique({ where, include: { order: orderPick, orderStore: { select: { store_name: true } } } });
      if (!a) return null;
      const amount = num(a.requested_amount ?? a.amount);
      return { label: AMOUNT_LABEL[a.type] ?? a.type, ...ofOrder(a.order), asked: words(inr(amount), a.orderStore.store_name, a.reason), ask: live(a.order) ? { order_id: a.order_id, type: a.type, amount, reason: a.reason, order_store_id: a.order_store_id } : null };
    }
    case "line_remark":
      return lineRemark(r.ref_id, r.returned_at);
    case "low_rate": {
      const [line, lines] = await Promise.all([prisma.orderItem.findUnique({ where, select: { order_id: true, low_rate_reason: true, media: true, low_rate_asked: true, order: orderPick } }), sentBackRates(r)]);
      if (!line) return null;
      const shown = lines.length ? lines : [line];
      return {
        label: LABEL.low_rate, ...ofOrder(line.order), asked: words(shown.map((l) => `${l.media} ${inr(l.low_rate_asked)}`).join(", "), line.low_rate_reason),
        ask: lines.length && live(line.order)
          ? { order_id: line.order_id, reason: line.low_rate_reason ?? "", lines: lines.map((l) => ({ id: l.id, s_no: l.s_no, media: l.media, store: l.orderStore.store_name, asked: num(l.low_rate_asked), rate: num(l.rate) })) }
          : null,
      };
    }
    case "rate_card": {
      const first = await prisma.rateCard.findUnique({ where, select: { client_id: true, created_by: true, decided_at: true, client: { select: { id: true, name: true, is_active: true } } } });
      if (!first) return null;
      const rates = await prisma.rateCard.findMany({
        where: { client_id: first.client_id, created_by: first.created_by, decided_at: first.decided_at, status: "REJECTED" },
        select: { rate: true, effective_from: true, note: true, media: { select: { name: true } } }, orderBy: { id: "asc" },
      });
      return {
        label: LABEL.rate_card, title: first.client.name, client: first.client.name,
        asked: words(rates.slice(0, 6).map((x) => `${x.media.name} ${inr(x.rate)}`).join(", ") + (rates.length > 6 ? ` and ${rates.length - 6} more` : ""), rates.find((x) => x.note)?.note),
        ask: first.client.is_active
          ? { client_id: first.client.id, client_name: first.client.name, note: rates.find((x) => x.note)?.note ?? "", rates: rates.map((x) => ({ media: x.media.name, rate: num(x.rate), effective_from: dayKey(x.effective_from) })) }
          : null,
      };
    }
    case "name": {
      const n = await prisma.masterNameRequest.findUnique({ where });
      return n && { label: `New ${KIND_LABELS[n.kind as MasterKind]}`, title: n.name, asked: words(n.name, n.note), ask: { kind: n.kind, name: n.name, note: n.note ?? "", details: n.details ?? {}, same_as_id: n.same_as_id } };
    }
    case "client_access": {
      const a = await prisma.clientAccessRequest.findUnique({ where, include: { client: { select: { id: true, name: true, is_active: true } } } });
      return a && { label: LABEL.client_access, title: a.client.name, client: a.client.name, asked: words("One order", a.reason), ask: a.client.is_active ? { client_id: a.client.id, client_name: a.client.name, reason: a.reason ?? "" } : null };
    }
    case "order_block": {
      const b = await prisma.orderBlockException.findUnique({ where });
      return b && { label: LABEL.order_block, title: b.client_name, client: b.client_name, asked: words("One new order", b.reason), ask: { client_name: b.client_name, reason: b.reason } };
    }
    case "close_short": {
      const c = await prisma.closeRequest.findUnique({ where, include: { order: orderPick } });
      return c && { label: LABEL.close_short, ...ofOrder(c.order), asked: words(`${inr(c.short_amount)} not received`, c.reason), ask: live(c.order) ? { order_id: c.order_id, reason: c.reason } : null };
    }
    case "lump_sum": {
      const l = await prisma.lumpSumRequest.findUnique({ where });
      return l && {
        label: LABEL.lump_sum, title: l.client_name, client: l.client_name, asked: words(l.store_name, l.location, l.description, inr(l.amount)),
        ask: { client_name: l.client_name, csm_user_id: l.csm_user_id, store_name: l.store_name, location: l.location, description: l.description, amount: num(l.amount), po_number: l.po_number ?? "" },
      };
    }
    case "credit_note": {
      const n = await prisma.creditNote.findUnique({ where, include: { lines: { select: { order_item_id: true, media: true, amount: true }, orderBy: { id: "asc" } }, _count: { select: { files: true } }, invoice: { select: { id: true, invoice_no: true, order: { select: { ...orderPick.select, status: true } } } } } });
      return n && {
        label: LABEL.credit_note, ...ofOrder(n.invoice.order), asked: words(`Bill ${n.invoice.invoice_no}`, `${inr(n.amount)} before tax`, n.lines.length ? `for ${n.lines.map((l) => `${l.media} ${inr(l.amount)}`).join(", ")}` : "a lump sum", n.kind === "REBILL" ? "the work is billed again" : "the bill is lowered for good", n.reason),
        ask: live(n.invoice.order) ? { invoice_id: n.invoice_id, invoice_no: n.invoice.invoice_no, order_id: n.invoice.order.id, kind: n.kind, amount: num(n.amount), reason: n.reason, can_rebill: n.invoice.order.status !== "Completed", lines: n.lines.flatMap((l) => (l.order_item_id ? [{ order_item_id: l.order_item_id, amount: num(l.amount) }] : [])), files: n._count.files, note_no: n.note_no ?? "", issued_on: n.issued_on ? dayKey(n.issued_on) : "", tax_amount: num(n.tax_amount) } : null,
      };
    }
    case "payment_claim": {
      const c = await prisma.clientPaymentClaim.findUnique({ where, select: { id: true, amount: true, remarks: true, status: true, order: orderPick } });
      return c && { label: LABEL.payment_claim, ...ofOrder(c.order), asked: words(inr(c.amount), c.remarks), ask: c.status === "REJECTED" ? { claim_id: c.id, order_id: c.order.id } : null };
    }
    case "csm_day": {
      const d = await prisma.csmDayRequest.findUnique({ where });
      return d && { label: CSM_DAY_NAME[d.kind], title: leaveDates({ from_date: d.day, to_date: d.day }), client: d.client_name, asked: words(d.client_name, d.area, d.reason), ask: { kind: d.kind, day: dayKey(d.day), reason: d.reason, client_name: d.client_name ?? "", area: d.area ?? "" } };
    }
    case "csm_leave": {
      const l = await prisma.csmLeave.findUnique({ where, include: { cover: { select: { name: true } } } });
      return l && { label: LABEL.csm_leave, title: leaveDates(l), asked: words(l.cover && `Cover: ${l.cover.name}`, l.reason), ask: { from: dayKey(l.from_date), to: dayKey(l.to_date), reason: l.reason, urgent: l.urgent, cover_id: l.cover_id } };
    }
    case "leave": {
      const l = await prisma.leaveRecord.findUnique({ where });
      return l && { label: LABEL.leave, title: leaveDates(l), asked: l.reason ?? "", ask: { from: dayKey(l.from_date), to: dayKey(l.to_date), reason: l.reason ?? "" } };
    }
    case "overtime": {
      const o = await prisma.overtimeEntry.findUnique({ where });
      return o && { label: LABEL.overtime, title: leaveDates({ from_date: o.work_date, to_date: o.work_date }), asked: words(`${o.start_time} to ${o.end_time}`, o.remarks), ask: o.status === "REJECTED" ? { start_time: o.start_time, end_time: o.end_time, remarks: o.remarks ?? "" } : null };
    }
    case "custom_job": {
      const j = await prisma.customJobRequest.findUnique({ where, include: { area: { select: { name: true } } } });
      return j && { label: LABEL.custom_job, title: j.name, asked: words(j.area.name, leaveDates({ from_date: j.work_date, to_date: j.work_date }), j.work_details), ask: { name: j.name, area_name: j.area.name, work_details: j.work_details ?? "", work_date: dayKey(j.work_date) } };
    }
    case "chat_group": {
      const g = await prisma.chatRoom.findUnique({ where, include: { members: { where: { left_at: null, user: { is_active: true } }, select: { user: { select: { id: true, name: true } } } } } });
      const others = g?.members.map((m) => m.user).filter((u) => u.id !== g.owner_id) ?? [];
      return g && { label: LABEL.chat_group, title: g.name ?? "Chat group", asked: `${others.length + 1} people`, ask: { name: g.name ?? "", members: others, auto_roles: g.auto_roles } };
    }
    case "attendance": {
      const a = await prisma.attendanceRequest.findUnique({ where, include: { user: { select: { name: true } } } });
      if (!a) return null;
      const other = a.user_id !== a.asked_by ? await attendancePersonName(a) : null;
      const clock = (d: Date | null) => (d ? new Date(d.getTime() + 330 * 60_000).toISOString().slice(11, 16) : "");
      return {
        label: ATTENDANCE_REQUEST_NAME[a.kind], title: words(other, attendanceRequestWords(a)), asked: a.reason,
        ask: { kind: a.kind, day: dayKey(a.day), to_day: dayKey(a.to_day), in_time: clock(a.in_at), out_time: clock(a.out_at), reason: a.reason, name: other, user_id: other ? a.user_id : null, number: a.number },
      };
    }
    case "bank": {
      const b = await prisma.bankAccount.findUnique({ where });
      // They typed these themselves. The bank lists still show Cost Control the short names only.
      return b && { label: LABEL.bank, title: b.short_name, asked: b.bank_name, ask: { short_name: b.short_name, account_name: b.account_name, account_number: b.account_number, bank_name: b.bank_name, ifsc: b.ifsc } };
    }
  }
}

/** The lines of one send back of low rates that still stand as it left them, on an order with no bill yet. */
export async function sentBackRates(r: Pick<ApprovalReturn, "ref_id" | "user_id">, db: Pick<typeof prisma, "orderItem"> = prisma) {
  const first = await db.orderItem.findUnique({ where: { id: r.ref_id }, select: { order_id: true, low_rate_decided_at: true } });
  if (!first?.low_rate_decided_at) return [];
  return db.orderItem.findMany({
    where: { order_id: first.order_id, low_rate_state: "CHANGED", low_rate_by: r.user_id, low_rate_decided_at: first.low_rate_decided_at, order: { status: { not: "Completed" }, invoices: { none: {} } } },
    include: { order: { select: { client_name: true, date: true, created_by: true } }, orderStore: { select: { store_name: true } } },
    orderBy: { id: "asc" },
  });
}

/** One person's open ones, oldest first. */
export async function listSentBack(userId: number, take?: number): Promise<SentBack[]> {
  const rows = await prisma.approvalReturn.findMany({ where: { user_id: userId, resolved_at: null }, include: { returner: { select: { name: true } } }, orderBy: { returned_at: "asc" }, take });
  return Promise.all(
    rows.map(async ({ returner, ...r }): Promise<SentBack> => {
      const source = r.source as ReturnSource;
      const label = LABEL[source] ?? "Request";
      const f = (await askedFor(r)) ?? { label, title: label, asked: "It cannot be sent again: what it was about has changed since.", ask: null };
      return { id: r.id, source, label: f.label, title: f.title, client: f.client ?? null, order: f.order ?? null, note: r.note, returned_by: returner?.name ?? null, returned_at: r.returned_at, asked: f.asked, ask: f.ask };
    }),
  );
}
