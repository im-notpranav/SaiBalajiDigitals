import { csmFilter } from "../utils/csm-cover";
import { ATTENDANCE_REQUEST_NAME, attendanceRequestWords } from "../utils/attendance-requests";
import { daysToFix } from "./attendance-fixes";
import { listedPeople } from "./attendance-people";
import { CSM_DAY_NAME, CSM_LEAVE_WAITING, CSM_STAFF } from "../utils/csm-requests";
import { Prisma, type PaymentRequestStatus } from "@prisma/client";
import type { AuthUser } from "../middlewares/auth.middleware";
import { approvalQueue, myApprovals } from "../controllers/approvals.controller";
import { acrossBranches } from "../utils/branch-scope";
import { returnLink } from "./approval-returns";
import { listSentBack } from "./sent-back-list";
import { csmBillScope, overdueBills, toBillRows } from "../controllers/billing.controller";
import { OPEN_TICKET, ticketScope } from "../utils/client-tickets";
import { OTHERS_LINE } from "../utils/install";
import { invokeHandler } from "../utils/invoke-handler";
import { OPEN_LEAD } from "../utils/leads";
import { MISSING_RATE } from "../utils/master-rates";
import { operatorTodo } from "../utils/operator-lines";
import { prisma } from "../utils/prisma";
import { AWAITS_ORDER, recceOfCsm } from "../utils/recce";
import { STORE_LINE, WORKABLE } from "../utils/redo";
import { FIELD_ROLES, ROLE_LABEL } from "../utils/roles";
import { dayKey, parseDay, todayIST } from "../utils/work-allocation";
import { blankDays, monthKey, monthName } from "./payroll-month";
import { daysToClose } from "./petty-cash";
import { quantity, seesStockCost, stockBy } from "./inventory";

/**
 * What is waiting on a person in the role they act in (owner, 2026-12-29). Nothing is stored: each
 * kind is a count and a short list, worked out from the records as they stand. No figures of money,
 * so the same list serves every role. Leave is never among the Admin's: the Production Manager
 * decides it, and the Admin only as backup. A refused request is an answer, not a task: it stays
 * under My Requests and never shows here (owner, 2026-12-30). One sent back to be corrected is a
 * task, and does (owner, 2027-01-01).
 */

/** How many of a kind the page lists; the count is always the whole. */
export const TASKS_SHOWN = 30;
const DAY_MS = 86_400_000;

export interface Task {
  id: string;
  title: string;
  client?: string | null;
  detail?: string | null;
  /** Since when it waits. */
  since: Date | string | null;
  /** In the form notifications use; without one it opens the group's page. */
  link?: string;
  /** A page address of its own. */
  to?: string;
}

interface Kind {
  key: string;
  label: string;
  /** The page that holds them all. */
  to: string;
  count: () => Promise<number>;
  list: () => Promise<Task[]>;
}
export interface TaskGroup {
  key: string;
  label: string;
  /** What to do about them, in a sentence. */
  todo: string;
  to: string;
  count: number;
  tasks: Task[];
}

const take = TASKS_SHOWN;
const orderPick = { select: { id: true, order_no: true, client_name: true, is_general: true } } as const;
const orderTitle = (o: { order_no: string; is_general: boolean }) => (o.is_general ? "General expense" : o.order_no);
const words = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");

/** A kind whose rows are worked out in one go: the count is their number. */
const fromRows = (key: string, label: string, to: string, rows: () => Promise<Task[]>): Kind => {
  let once: Promise<Task[]> | undefined;
  const all = () => (once ??= rows());
  return { key, label, to, count: async () => (await all()).length, list: async () => oldestFirst(await all()).slice(0, take) };
};
const time = (d: Task["since"]) => (d ? new Date(d).getTime() : Infinity);
const oldestFirst = (rows: Task[]) => [...rows].sort((a, b) => time(a.since) - time(b.since));

/* ------------------------------------------------------------------ pieces several roles use */

const dmy = (d: Date) => dayKey(d).split("-").reverse().join("/");
/** Payroll (owner, 2026-12-30). No amounts: this list shows no money. */
const advances = (label: string, status: "PENDING" | "APPROVED"): Kind => ({
  key: "salary_advances", label, to: "/payroll?tab=advances",
  count: () => prisma.salaryAdvance.count({ where: { status } }),
  list: async () =>
    (await prisma.salaryAdvance.findMany({ where: { status }, orderBy: { created_at: "asc" }, take, select: { id: true, reason: true, created_at: true, decided_at: true, user: { select: { name: true } } } })).map((a) => ({
      id: `advance${a.id}`, title: a.user.name, detail: a.reason, since: a.decided_at ?? a.created_at, link: `salary-advances/${a.id}`,
    })),
});
const payrollKinds = (): Kind[] => [
  fromRows("payroll", "Payroll to approve", "/payroll", async () =>
    (await prisma.payrollMonth.findMany({ where: { status: "REVIEW" } })).map((m) => ({ id: monthKey(m.month), title: monthName(monthKey(m.month)), since: m.sent_at, link: `payroll/${monthKey(m.month)}` })),
  ),
  // The employee wrote last, so the answer is still to come.
  fromRows("pay_questions", "Questions about pay", "/payroll", async () => {
    const last = await prisma.payMessage.findMany({ distinct: ["user_id", "month"], orderBy: [{ user_id: "asc" }, { month: "asc" }, { id: "desc" }], include: { user: { select: { name: true } } } });
    return last.filter((m) => m.sender_id === m.user_id).map((m) => ({ id: `pay${m.id}`, title: m.user.name, detail: words(monthName(monthKey(m.month)), m.body), since: m.created_at, link: `payroll/${monthKey(m.month)}/${m.user_id}` }));
  }),
];

const payments = (key: string, label: string, to: string, where: Prisma.PaymentRequestWhereInput): Kind => ({
  key, label, to,
  count: () => prisma.paymentRequest.count({ where }),
  list: async () =>
    (await prisma.paymentRequest.findMany({ where, orderBy: { status_changed_at: "asc" }, take, select: { id: true, purpose: true, status_changed_at: true, order: orderPick, requester: { select: { name: true } } } })).map((p) => ({
      id: `pr${p.id}`, title: orderTitle(p.order), client: p.order.is_general ? null : p.order.client_name, detail: words(p.requester.name, p.purpose), since: p.status_changed_at, link: `pr/${p.id}`,
    })),
});
const paymentsAt = (key: string, label: string, to: string, status: PaymentRequestStatus) => payments(key, label, to, { status });

const leads = (label: string, to: string, where: Prisma.LeadWhereInput): Kind => ({
  key: "leads", label, to,
  count: () => prisma.lead.count({ where }),
  list: async () =>
    (await prisma.lead.findMany({ where, orderBy: { round_started_at: "asc" }, take, select: { id: true, lead_no: true, company_name: true, requirements: true, assigned_at: true, round_started_at: true, next_follow_up: true } })).map((l) => ({
      id: `lead${l.id}`, title: `${l.lead_no} ${l.company_name}`, detail: l.requirements.slice(0, 160), since: l.next_follow_up ?? l.assigned_at ?? l.round_started_at, link: `lead/${l.id}`,
    })),
});

const tickets = (user: AuthUser, to: string): Kind => {
  const where: Prisma.ClientTicketWhereInput = { AND: [ticketScope(user), { status: { in: OPEN_TICKET }, kind: { not: "COMPLAINT" } }] };
  return {
    key: "client_requests", label: "Client requests to answer", to,
    count: () => prisma.clientTicket.count({ where }),
    list: async () =>
      (await prisma.clientTicket.findMany({ where, orderBy: { created_at: "asc" }, take, select: { id: true, ticket_no: true, created_at: true, client: { select: { name: true } } } })).map((t) => ({
        id: `ticket${t.id}`, title: t.ticket_no, client: t.client.name, since: t.created_at, link: `request/${t.id}`,
      })),
  };
};

type ApprovalRow = { source: string; id: number; kind: string; label: string; title: string; client: string | null; requester: { name: string } | null; created_at: string | Date; summary: string; mine: boolean };
/** What they may approve, as their Approvals page has it: one group per kind. Requests of their own are left out. */
async function approvals(user: AuthUser): Promise<{ count: () => Promise<number>; groups: () => Promise<TaskGroup[]> }> {
  return {
    count: async () => {
      const r = await invokeHandler(myApprovals, user, {});
      if (r.status !== 200) throw new Error("The approvals could not be counted.");
      return r.body.total as number;
    },
    groups: async () => {
      const r = await invokeHandler(approvalQueue, user, {});
      if (r.status !== 200) throw new Error("The approvals could not be read.");
      const open = (r.body.requests as ApprovalRow[]).filter((x) => !x.mine);
      return (r.body.kinds as { key: string; label: string }[]).map((k) => {
        const rows = open.filter((x) => x.kind === k.key);
        const tasks = rows.map((x): Task => ({ id: `${x.source}${x.id}`, title: x.title, client: x.client === x.title ? null : x.client, detail: words(x.requester?.name, x.source === "payment" ? null : x.summary), since: x.created_at, link: `approvals/${x.source}/${x.id}` }));
        return { key: `approve_${k.key}`, label: `To approve: ${k.label}`, todo: DECIDE, to: `/my-approvals?kind=${k.key}`, count: rows.length, tasks: oldestFirst(tasks).slice(0, take) };
      });
    },
  };
}

/* ------------------------------------------------------------------------------- each role */

/** The overdue bills are worked out over every open bill, so people asking close together share one reading.
 * It holds every branch's bills, and each reader takes their own from it. */
let overdueRead: { at: number; rows: ReturnType<typeof overdueBills> } | null = null;
function sharedOverdue() {
  if (process.env.NODE_ENV === "test") return overdueBills();
  if (!overdueRead || Date.now() - overdueRead.at > 60_000) {
    const rows = acrossBranches(() => overdueBills());
    overdueRead = { at: Date.now(), rows };
    rows.catch(() => (overdueRead = null));
  }
  return overdueRead.rows;
}

/**
 * What an approver sent back to them to correct (owner, 2027-01-01), in every role: a request is the
 * person's, whichever role they asked in. Payments sent back stay in payments_back.
 */
const sentBack = (user: AuthUser): Kind => ({
  key: "sent_back", label: "Sent back to you", to: requestsPage(user),
  count: () => prisma.approvalReturn.count({ where: { user_id: user.id, resolved_at: null } }),
  list: async () =>
    (await listSentBack(user.id, take)).map((r) => ({ id: `back${r.id}`, title: r.title === r.label ? r.label : `${r.label}: ${r.title}`, client: r.client === r.title ? null : r.client, detail: words(r.returned_by, r.note), since: r.returned_at, link: returnLink(r.id) })),
});
/** Where a person reads their own requests. */
const requestsPage = (user: AuthUser) => `${user.role === "ADMIN" ? "/admin/approvals" : "/my-approvals"}?view=requests`;

/** Leave another CSM asks this one to cover, and their own that needs a new cover (owner, 2026-12-30). */
function csmAsks(userId: number): Kind[] {
  const since = { gte: parseDay(todayIST()) };
  const cover: Prisma.CsmLeaveWhereInput = { cover_id: userId, status: "WITH_COVER", to_date: since };
  const refused: Prisma.CsmLeaveWhereInput = { user_id: userId, status: "COVER_REFUSED", to_date: since };
  const rows = async (where: Prisma.CsmLeaveWhereInput, who: "user" | "cover") =>
    (await prisma.csmLeave.findMany({ where, orderBy: { created_at: "asc" }, take, select: { id: true, reason: true, cover_note: true, created_at: true, updated_at: true, user: { select: { name: true } }, cover: { select: { name: true } } } })).map((l) => ({
      id: `csmleave${l.id}`, title: l[who]?.name ?? "Leave", detail: who === "user" ? l.reason : l.cover_note, since: who === "user" ? l.created_at : l.updated_at, link: `csm-leave/${l.id}`,
    }));
  return [
    { key: "leave_cover", label: "Leave to cover", to: "/employee/leave", count: () => prisma.csmLeave.count({ where: cover }), list: () => rows(cover, "user") },
    { key: "leave_refused", label: "Your leave needs another CSM", to: "/employee/leave", count: () => prisma.csmLeave.count({ where: refused }), list: () => rows(refused, "cover") },
  ];
}

const RECCE_DAYS = 30;

function csm(user: AuthUser): Kind[] {
  const today = parseDay(todayIST());
  const asks: Prisma.ClientAccessRequestWhereInput = { owner_id: csmFilter(user.id), status: "PENDING" };
  // One closed without an order waits on nobody (owner, 2027-01-02).
  const recces: Prisma.RecceWhereInput = { ...AWAITS_ORDER, submitted_at: { gte: new Date(Date.now() - RECCE_DAYS * DAY_MS) }, ...recceOfCsm(user.id) };
  return [
    payments("payments_back", "Payment requests to complete", "/employee/payments", { requested_by: user.id, status: "INFO_REQUESTED" }),
    // The client sees the field team's photos only after this check (owner, 2026-12-30). One row an order.
    fromRows("photos", "Job photos to check", "/employee/orders", async () => {
      const rows = await prisma.jobPhoto.groupBy({ by: ["order_id"], where: { state: "WAITING", order: { AND: [await csmBillScope(user.id), { client_id: { not: null } }] } }, _count: true, _min: { created_at: true } });
      const orders = new Map((await prisma.order.findMany({ where: { id: { in: rows.map((r) => r.order_id) } }, ...orderPick })).map((o) => [o.id, o]));
      return rows.flatMap((r) => {
        const o = orders.get(r.order_id);
        return o ? [{ id: `photos${o.id}`, title: o.order_no, client: o.client_name, detail: `${r._count} ${r._count === 1 ? "photo" : "photos"}`, since: r._min.created_at, link: `order/${o.id}` }] : [];
      });
    }),
    fromRows("bill_to_ask", "Bills to request", "/employee/bill-requests?view=ask", async () =>
      (await toBillRows(null, new Date(), await csmBillScope(user.id))).filter((r) => !r.request_id).map((r) => ({
        id: `order${r.id}`, title: r.order_no, client: r.client_name, since: r.waiting_since, to: "/employee/bill-requests?view=ask",
      })),
    ),
    fromRows("bills_overdue", "Overdue bills", "/employee/orders", async () => {
      const overdue = await sharedOverdue();
      if (!overdue.length) return [];
      const own = new Set((await prisma.order.findMany({ where: { AND: [await csmBillScope(user.id), { id: { in: [...new Set(overdue.map((b) => b.order_id))] } }] }, select: { id: true } })).map((o) => o.id));
      return overdue.filter((b) => own.has(b.order_id)).map((b) => ({ id: `bill${b.invoice_id}`, title: b.order_no, client: b.client_name, detail: `Bill ${b.invoice_no}, ${b.days_overdue} ${b.days_overdue === 1 ? "day" : "days"} overdue`, since: b.due_date, link: `order/${b.order_id}` }));
    }),
    {
      key: "recces", label: "Recces to turn into orders", to: "/employee/recces",
      count: () => prisma.recce.count({ where: recces }),
      list: async () =>
        (await prisma.recce.findMany({ where: recces, orderBy: { submitted_at: "asc" }, take, select: { id: true, recce_no: true, client_name: true, store_name: true, area_name: true, submitted_at: true } })).map((r) => ({
          id: `recce${r.id}`, title: r.recce_no ?? "Recce", client: r.client_name, detail: words(r.store_name, r.area_name), since: r.submitted_at, link: `recces/${r.id}`,
        })),
    },
    ...csmAsks(user.id),
    // One just given, or one whose follow-up is due. The rest wait on the client.
    leads("Leads to follow up", "/employee/leads", { csm_user_id: csmFilter(user.id), status: { in: OPEN_LEAD }, OR: [{ status: "ASSIGNED" }, { next_follow_up: { lte: today } }] }),
    tickets(user, "/employee/client-requests"),
    {
      key: "client_access", label: "Client access to answer", to: "/employee/client-access",
      count: () => prisma.clientAccessRequest.count({ where: asks }),
      list: async () =>
        (await prisma.clientAccessRequest.findMany({ where: asks, orderBy: { created_at: "asc" }, take, select: { id: true, reason: true, created_at: true, client: { select: { name: true } }, requester: { select: { name: true } } } })).map((r) => ({
          id: `access${r.id}`, title: r.requester.name, client: r.client.name, detail: r.reason, since: r.created_at, link: `client-access/${r.id}`,
        })),
    },
  ];
}

const lines = (key: string, label: string, to: string, where: Prisma.OrderItemWhereInput, open: (orderId: number) => Pick<Task, "to" | "link">): Kind => ({
  key, label, to,
  count: () => prisma.orderItem.count({ where }),
  list: async () =>
    (await prisma.orderItem.findMany({ where, orderBy: [{ order: { date: "asc" } }, { id: "asc" }], take, select: { id: true, media: true, qty: true, machine_assigned_at: true, redo_kind: true, order: { select: { id: true, order_no: true, client_name: true, date: true } }, orderStore: { select: { store_name: true } } } })).map((l) => ({
      id: `line${l.id}`, title: l.order.order_no, client: l.order.client_name, detail: words(l.redo_kind === "URGENT_REPRINT" ? "Urgent" : null, l.media, `qty ${Number(l.qty)}`, l.orderStore.store_name), since: l.order.date, ...open(l.order.id),
    })),
});

const operator = (user: AuthUser): Kind[] => [lines("my_lines", "Lines to make", "/production/queue", operatorTodo(user.id), () => ({ to: "/production/queue" }))];

const executive = (): Kind[] => [
  lines(
    "to_assign", "Lines to assign", "/prod-manager/assign?filter=unassigned",
    { production_completed: false, installed_at: null, assignments: { none: {} }, OR: [{ machine_id: null }, { returned_at: { not: null } }], orderStore: { no_printing: false }, AND: [WORKABLE], NOT: OTHERS_LINE },
    (id) => ({ to: `/prod-manager/assign?order=${id}` }),
  ),
];

/** Printed, or with nothing to print, not installed, and on no field job still to run. */
const OPEN_JOB = { status: { in: ["ASSIGNED", "STARTED", "HOLD"] } } satisfies Prisma.WorkJobWhereInput;
const READY_STORE: Prisma.OrderStoreWhereInput = {
  installed_at: null,
  order: { status: "Active", is_lump_sum: false, is_general: false, merged_into_id: null, workJobs: { none: { ...OPEN_JOB, stores: { none: {} } } } },
  workJobs: { none: { job: OPEN_JOB } },
  OR: [{ no_printing: true }, { items: { some: STORE_LINE, none: { AND: [STORE_LINE, { production_completed: false }] } } }],
};

const manager = (): Kind[] => {
  const person = { select: { name: true } } as const;
  return [
    {
      key: "ready_stores", label: "Ready stores to give a team", to: "/admin/board",
      count: () => prisma.orderStore.count({ where: READY_STORE }),
      list: async () =>
        (await prisma.orderStore.findMany({ where: READY_STORE, orderBy: [{ order: { date: "asc" } }, { id: "asc" }], take, select: { id: true, store_name: true, location: true, order: { select: { id: true, order_no: true, client_name: true, date: true } } } })).map((s) => ({
          id: `store${s.id}`, title: s.order.order_no, client: s.order.client_name, detail: words(s.store_name, s.location), since: s.order.date, link: `order/${s.order.id}`,
        })),
    },
    {
      key: "leave", label: "Leave to decide", to: "/admin/leave",
      count: () => prisma.leaveRecord.count({ where: { status: "PENDING", cancelled_at: null } }),
      list: async () =>
        (await prisma.leaveRecord.findMany({ where: { status: "PENDING", cancelled_at: null }, orderBy: { created_at: "asc" }, take, select: { id: true, reason: true, created_at: true, user: person } })).map((l) => ({ id: `leave${l.id}`, title: l.user.name, detail: l.reason, since: l.created_at, link: `leave/${l.id}` })),
    },
    {
      key: "overtime", label: "Overtime to decide", to: "/admin/overtime",
      count: () => prisma.overtimeEntry.count({ where: { status: "PENDING" } }),
      list: async () => {
        const rows = await prisma.overtimeEntry.findMany({ where: { status: "PENDING" }, orderBy: { created_at: "asc" }, take, select: { id: true, start_time: true, end_time: true, remarks: true, created_at: true, number: true, user: person } });
        const listed = await listedPeople(rows);
        return rows.map((o) => ({
          id: `ot${o.id}`, title: o.user?.name ?? listed.get(o.number!)?.name ?? o.number!, detail: words(`${o.start_time} to ${o.end_time}`, o.remarks), since: o.created_at, link: `overtime/${o.id}`,
        }));
      },
    },
    {
      key: "custom_jobs", label: "Custom jobs to decide", to: "/admin/jobs",
      count: () => prisma.customJobRequest.count({ where: { status: "PENDING" } }),
      list: async () =>
        (await prisma.customJobRequest.findMany({ where: { status: "PENDING" }, orderBy: { created_at: "asc" }, take, select: { id: true, name: true, created_at: true, user: person } })).map((j) => ({ id: `job${j.id}`, title: j.name, detail: j.user.name, since: j.created_at, link: `custom-jobs/${j.id}` })),
    },
    payments("general_expenses", "General expenses to approve", "/admin/general-expenses", { status: "ADMIN_REVIEW", order: { is_general: true } }),
  ];
};

/** A bill with something still to come, on an order not closed: what Receivables lists to collect. */
const UNPAID = Prisma.sql`FROM "Invoice" i JOIN "Order" o ON o.id = i.order_id
  WHERE o.status <> 'Completed' AND coalesce(i.bill_amount, 0) + coalesce(i.tax_amount, 0) - i.credit_amount - i.credit_tax - coalesce(i.amount_received, 0) >= 0.005`;

const accounts = (): Kind[] => {
  const asked: Prisma.BillRequestWhereInput = { status: { in: ["REQUESTED", "SUBMITTED"] } };
  const claims: Prisma.ClientPaymentClaimWhereInput = { status: "PENDING" };
  return [
    {
      key: "bill_requests", label: "Bills to make", to: "/accountant/billing?view=open",
      count: () => prisma.billRequest.count({ where: asked }),
      list: async () =>
        (await prisma.billRequest.findMany({ where: asked, orderBy: { created_at: "asc" }, take, select: { id: true, created_at: true, asker: { select: { name: true } }, order: orderPick } })).map((b) => ({
          id: `ask${b.id}`, title: b.order.order_no, client: b.order.client_name, detail: b.asker?.name, since: b.created_at, link: `bill-requests/open/${b.id}`,
        })),
    },
    {
      key: "credit_notes", label: "Credit notes to issue", to: "/accountant/credit-notes",
      count: () => prisma.creditNote.count({ where: { status: "APPROVED" } }),
      list: async () =>
        (await prisma.creditNote.findMany({ where: { status: "APPROVED" }, orderBy: { decided_at: "asc" }, take, select: { id: true, decided_at: true, created_at: true, invoice: { select: { invoice_no: true, order: orderPick } } } })).map((c) => ({
          id: `credit${c.id}`, title: c.invoice.order.order_no, client: c.invoice.order.client_name, detail: `Bill ${c.invoice.invoice_no}`, since: c.decided_at ?? c.created_at, link: `credit-notes/${c.id}`,
        })),
    },
    {
      key: "payment_claims", label: "Client payments to check", to: "/accountant/payments?view=claims",
      count: () => prisma.clientPaymentClaim.count({ where: claims }),
      list: async () =>
        (await prisma.clientPaymentClaim.findMany({ where: claims, orderBy: { created_at: "asc" }, take, select: { id: true, created_at: true, submitter: { select: { name: true } }, order: orderPick } })).map((c) => ({
          id: `claim${c.id}`, title: c.order.order_no, client: c.order.client_name, detail: c.submitter?.name, since: c.created_at, to: `/accountant/payments?view=claims&focus=${c.id}`,
        })),
    },
    {
      key: "to_collect", label: "Bills to collect", to: "/accountant/bills?view=collect",
      count: async () => (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n ${UNPAID}`)[0]!.n,
      list: async () =>
        (await prisma.$queryRaw<{ id: number; order_id: number; order_no: string; client_name: string; invoice_no: string; billed: Date }[]>`
          SELECT i.id, o.id AS order_id, o.order_no, o.client_name, i.invoice_no, coalesce(i.billing_date, i.created_at) AS billed ${UNPAID} ORDER BY billed, i.id LIMIT ${take}`).map((b) => ({
          id: `bill${b.id}`, title: b.order_no, client: b.client_name, detail: `Bill ${b.invoice_no}`, since: b.billed, link: `order/${b.order_id}`,
        })),
    },
  ];
};

const costControl = (): Kind[] => [
  paymentsAt("to_approve", "Payments to approve", "/cost-control/requests/to-approve", "CCM_REVIEW"),
  paymentsAt("to_pay", "Payments to pay", "/cost-control/requests/to-pay", "PAYMENT_PENDING"),
  paymentsAt("to_close", "Payments to close", "/cost-control/requests/to-close", "PAID"),
  // Only the Admin approves the right time; Cost Control asks for whoever does not (owner, 2027-01-01).
  {
    key: "missed_logouts", label: "Days with a missing login or logout", to: "/cost-control/attendance?tab=fix",
    count: async () => (await daysToFix(true)).length,
    list: async () =>
      (await daysToFix(true)).slice(0, take).map((p) => ({ id: `fix${p.key}-${p.day.day}`, title: p.name, detail: p.day.cut === "NO_IN" ? "No punch in" : p.day.source === "MACHINE" ? "No punch out" : "No logout", since: new Date((p.day.in_at ?? p.day.out_at)!), link: "attendance/fix" })),
  },
  // Payroll cannot be sent while a working day of anyone says nothing.
  {
    key: "attendance_gaps", label: "People with nothing recorded on some days", to: "/cost-control/attendance?tab=fix",
    count: async () => (await blankDays()).length,
    list: async () =>
      (await blankDays()).slice(0, take).map((p) => ({ id: `gap${p.user_id}`, title: p.name, detail: `${p.days.length} ${p.days.length === 1 ? "day" : "days"}`, since: parseDay(p.days[0]!), link: "attendance/fix" })),
  },
  advances("Salary advances to pay", "APPROVED"),
];

const field = (user: AuthUser): Kind[] => {
  const today = parseDay(todayIST());
  const jobs: Prisma.WorkJobWhereInput = { ...OPEN_JOB, start_date: { lte: today }, members: { some: { user_id: user.id } } };
  const recces: Prisma.RecceWhereInput = { created_by: user.id, status: "DRAFT" };
  const installs: Prisma.RecceInstallWhereInput = { finished_at: null, members: { some: { user_id: user.id } } };
  return [
    {
      key: "jobs", label: "Jobs for today and late", to: "/field/dashboard",
      count: () => prisma.workJob.count({ where: jobs }),
      list: async () =>
        (await prisma.workJob.findMany({ where: jobs, orderBy: [{ end_date: "asc" }, { id: "asc" }], take, select: { id: true, job_no: true, custom_name: true, start_date: true, end_date: true, order: { select: { order_no: true, client_name: true } }, area: { select: { name: true } } } })).map((j) => ({
          id: `job${j.id}`, title: j.order?.order_no ?? j.custom_name ?? j.job_no ?? "Job", client: j.order?.client_name, detail: words(j.end_date < today ? "Late" : null, j.area?.name), since: j.start_date, link: `job/${j.id}`,
        })),
    },
    ...(user.role === "DRIVER"
      ? []
      : [
          {
            key: "recces", label: "Recces to finish", to: "/field/recce",
            count: () => prisma.recce.count({ where: recces }),
            list: async () =>
              (await prisma.recce.findMany({ where: recces, orderBy: { created_at: "asc" }, take, select: { id: true, client_name: true, store_name: true, area_name: true, created_at: true } })).map((r) => ({
                id: `recce${r.id}`, title: r.store_name || r.client_name || "Recce", client: r.store_name ? r.client_name : null, detail: r.area_name, since: r.created_at, link: `recces/${r.id}`,
              })),
          },
          {
            key: "installs", label: "Installations to do", to: "/field/installations",
            count: () => prisma.recceInstall.count({ where: installs }),
            list: async () =>
              (await prisma.recceInstall.findMany({ where: installs, orderBy: { created_at: "asc" }, take, select: { created_at: true, recce: { select: { id: true, client_name: true, store_name: true, area_name: true } } } })).map((i) => ({
                id: `install${i.recce.id}`, title: i.recce.store_name || i.recce.client_name || "Installation", client: i.recce.store_name ? i.recce.client_name : null, detail: i.recce.area_name, since: i.created_at, link: `installs/${i.recce.id}`,
              })),
          },
        ]),
    // The money went to them: named as the one paid, or asking for themselves.
    payments("bills", "Bills to submit", "/field/payments", {
      status: "PAID", bill_details_required: true, payee_name: null, attachments: { none: { kind: "BILL", deleted_at: null } }, OR: [{ payee_id: user.id }, { payee_id: null, requested_by: user.id }],
    }),
    payments("payments_back", "Payment requests to complete", "/field/payments", { requested_by: user.id, status: "INFO_REQUESTED" }),
  ];
};

const designer = (): Kind[] => {
  const where: Prisma.OrderWhereInput = { status: "Active", is_general: false, merged_into_id: null, items: { some: {} }, design_path: null };
  return [
    {
      key: "designs", label: "Designs to add", to: "/designer/dashboard",
      count: () => prisma.order.count({ where }),
      list: async () =>
        (await prisma.order.findMany({ where, orderBy: [{ created_at: "asc" }], take, select: { id: true, order_no: true, client_name: true, creator_name: true, created_at: true } })).map((o) => ({ id: `order${o.id}`, title: o.order_no, client: o.client_name, detail: o.creator_name, since: o.created_at, link: `order/${o.id}` })),
    },
  ];
};

/** The stock (owner, 2027-01-02). Names and quantities only: this list shows no money. */
const inventory = (): Kind[] => [
  fromRows("stock_low", "Stock that is low", "/inventory/dashboard?show=low", async () => {
    const items = await prisma.stockItem.findMany({ where: { is_active: true, low_at: { not: null } }, orderBy: { name: "asc" } });
    const stock = await stockBy(prisma, { item_id: { in: items.map((i) => i.id) } });
    return items.flatMap((i) => {
      const have = [...(stock.get(i.id)?.values() ?? [])].reduce((s, n) => s + n, 0);
      return have <= Number(i.low_at) ? [{ id: `stock${i.id}`, title: i.name, detail: `${quantity(have, i.unit)} left`, since: null, to: `/inventory/dashboard?show=low` }] : [];
    });
  }),
  {
    key: "purchases_unpaid", label: "Purchase bills not paid", to: "/inventory/purchases?paid=unpaid",
    count: () => prisma.purchaseBill.count({ where: { paid_on: null } }),
    list: async () =>
      (await prisma.purchaseBill.findMany({ where: { paid_on: null }, orderBy: [{ bill_date: "asc" }, { id: "asc" }], take, select: { id: true, bill_no: true, bill_date: true, supplier: { select: { name: true } }, order: orderPick } })).map((b) => ({
        id: `purchase${b.id}`, title: b.supplier.name, client: b.order && !b.order.is_general ? b.order.client_name : null, detail: words(`Bill ${b.bill_no}`, b.order?.order_no), since: b.bill_date, to: `/inventory/purchases?paid=unpaid&bill=${b.id}`,
      })),
  },
];
/** Until its cost is set, what an item of stock adds to an order is not known. */
const stockCosts = (): Kind => ({
  key: "stock_costs", label: "Stock items without a cost", to: "/stock?show=uncosted",
  count: () => prisma.stockItem.count({ where: { is_active: true, cost_rate: null } }),
  list: async () =>
    (await prisma.stockItem.findMany({ where: { is_active: true, cost_rate: null }, orderBy: { created_at: "asc" }, take, select: { id: true, name: true, created_at: true } })).map((i) => ({ id: `stockcost${i.id}`, title: i.name, since: i.created_at, to: "/stock?show=uncosted" })),
});

/** A petty cash box (owner, 2027-01-02). It is the person's own book, whatever branch they were in when an entry was made. */
const pettyCash = (user: AuthUser): Kind[] => {
  const where: Prisma.PettyEntryWhereInput = { user_id: user.id, closed_at: null };
  return [
    {
      key: "petty_open", label: "Petty cash to settle", to: "/petty/dashboard",
      count: () => acrossBranches(() => prisma.pettyEntry.count({ where })),
      list: async () =>
        (await acrossBranches(() => prisma.pettyEntry.findMany({ where, orderBy: [{ day: "asc" }, { id: "asc" }], take, select: { id: true, person_name: true, category: true, details: true, day: true, order: orderPick } }))).map((e) => ({
          id: `petty${e.id}`, title: e.person_name, client: e.order && !e.order.is_general ? e.order.client_name : null, detail: words(e.category, e.details, e.order?.order_no), since: e.day, to: `/petty/dashboard?entry=${e.id}`,
        })),
    },
    fromRows("petty_days", "Petty cash days to close", "/petty/dashboard?tab=days", async () =>
      (await daysToClose(prisma, user.id)).map((d) => ({ id: `pettyday${d}`, title: dmy(parseDay(d)), since: parseDay(d), to: `/petty/dashboard?close=${d}` })),
    ),
  ];
};

/** The Admin decides everything, so each kind comes from its own table, as their dashboard counts them. */
function admin(user: AuthUser): Kind[] {
  const person = { select: { name: true } } as const;
  const order = { select: { id: true, order_no: true, client_name: true } } as const;
  const ofOrder = (src: string, id: number, o: { order_no: string; client_name: string }, detail: string, since: Date | null, link: string): Task => ({ id: `${src}${id}`, title: o.order_no, client: o.client_name, detail, since, link });
  const change: Prisma.ChangeRequestWhereInput = { status: "PENDING" };
  const adjust: Prisma.OrderAdjustmentWhereInput = { status: "Requested" };
  const remark: Prisma.OrderItemWhereInput = { remarks: { not: null }, remarks_confirmed: false, order: { status: { not: "Completed" } } };
  const redo: Prisma.OrderItemWhereInput = { redo_state: "PENDING" };
  // A cash customer's name waiting for its area is not an answer of its own.
  const name: Prisma.MasterNameRequestWhereInput = { status: "PENDING", waits_for_id: null };
  const area: Prisma.AreaWhereInput = { is_active: true, needs_confirmation: true };
  const access: Prisma.ClientAccessRequestWhereInput = { status: "PENDING", OR: [{ owner_id: null }, { owner: { is_active: false } }, { created_at: { lt: new Date(Date.now() - DAY_MS) } }] };
  const group: Prisma.ChatRoomWhereInput = { kind: "GROUP", status: "PENDING" };
  const simple = (key: string, label: string, to: string, count: Kind["count"], list: Kind["list"]): Kind => ({ key, label, to, count, list });
  const superOnly = user.is_super_admin
    ? (["standard", "production"] as const).map((missing) =>
        // One task however many there are: the page it opens lists them.
        fromRows(`missing_${missing}`, missing === "standard" ? "Line items with no standard rate" : "Line items with no production rate", `/admin/master-library?tab=media&missing=${missing}`, async () => {
          const n = await prisma.media.count({ where: MISSING_RATE[missing] });
          return n ? [{ id: missing, title: `${n} line ${n === 1 ? "item has" : "items have"} no ${missing} rate`, since: null, to: `/admin/master-library?tab=media&missing=${missing}` }] : [];
        }),
      )
    : [];
  return [
    simple("changes", "Change requests", "/admin/approvals?tab=change_requests", () => prisma.changeRequest.count({ where: change }), async () =>
      (await prisma.changeRequest.findMany({ where: change, orderBy: { created_at: "asc" }, take, select: { id: true, summary: true, created_at: true, requester: person, order } })).map((r) => ofOrder("change", r.id, r.order, words(r.requester?.name, r.summary), r.created_at, `review/change/${r.id}`))),
    simple("amounts", "Extra and less amounts", "/admin/approvals?tab=change_requests", () => prisma.orderAdjustment.count({ where: adjust }), async () =>
      (await prisma.orderAdjustment.findMany({ where: adjust, orderBy: { created_at: "asc" }, take, select: { id: true, reason: true, created_at: true, requester: person, order } })).map((r) => ofOrder("adjustment", r.id, r.order, words(r.requester?.name, r.reason), r.created_at, `review/adjustment/${r.id}`))),
    simple("remarks", "Line remarks", "/admin/approvals?tab=change_requests", () => prisma.orderItem.count({ where: remark }), async () =>
      (await prisma.orderItem.findMany({ where: remark, orderBy: { remarks_set_at: "asc" }, take, select: { id: true, media: true, remarks_other_text: true, remarks_set_at: true, remarksSetter: person, order } })).map((r) => ofOrder("remark", r.id, r.order, words(r.remarksSetter?.name, r.media, r.remarks_other_text), r.remarks_set_at, `review/line_remark/${r.id}`))),
    simple("redos", "Reprints and warranty jobs", "/admin/approvals?tab=change_requests", () => prisma.orderItem.count({ where: redo }), async () =>
      (await prisma.orderItem.findMany({ where: redo, orderBy: { redo_at: "asc" }, take, select: { id: true, media: true, redo_kind: true, redo_reason: true, redo_at: true, order } })).map((r) => ofOrder("redo", r.id, r.order, words(r.redo_kind === "URGENT_REPRINT" ? "Urgent" : null, r.media, r.redo_reason), r.redo_at, `review/order/${r.order.id}`))),
    fromRows("rate_cards", "Rate cards", "/admin/rate-cards?view=waiting", async () =>
      (await prisma.rateCard.findMany({ where: { status: "PENDING" }, distinct: ["client_id"], orderBy: { created_at: "asc" }, select: { created_at: true, creator: person, client: { select: { id: true, name: true } } } })).map((r) => ({ id: `card${r.client.id}`, title: "Rate card", client: r.client.name, detail: r.creator?.name, since: r.created_at, link: `rates/waiting/${encodeURIComponent(r.client.name)}` }))),
    fromRows("low_rates", "Rates below the allowed rate", "/admin/approvals?tab=low_rates", async () =>
      (await prisma.orderItem.findMany({ where: { low_rate_state: "PENDING", order: { cancelled_at: null } }, distinct: ["order_id"], orderBy: { low_rate_at: "asc" }, select: { low_rate_at: true, low_rate_reason: true, order } })).map((r) => ofOrder("low", r.order.id, r.order, r.low_rate_reason ?? "", r.low_rate_at, "rates/low"))),
    simple("holds", "Clients on hold", "/admin/order-blocks", () => prisma.orderBlockException.count({ where: { status: "PENDING" } }), async () =>
      (await prisma.orderBlockException.findMany({ where: { status: "PENDING" }, orderBy: { created_at: "asc" }, take })).map((r) => ({ id: `hold${r.id}`, title: "One new order", client: r.client_name, detail: r.reason, since: r.created_at, link: `holds/${r.id}` }))),
    simple("client_access", "Client access", "/admin/approvals?tab=client_access", () => prisma.clientAccessRequest.count({ where: access }), async () =>
      (await prisma.clientAccessRequest.findMany({ where: access, orderBy: { created_at: "asc" }, take, select: { id: true, reason: true, created_at: true, client: person, requester: person } })).map((r) => ({ id: `access${r.id}`, title: r.requester.name, client: r.client.name, detail: r.reason, since: r.created_at, link: `client-access/${r.id}` }))),
    simple("lump_sums", "Lump-sum orders", "/admin/lump-sum", () => prisma.lumpSumRequest.count({ where: { status: "Requested" } }), async () =>
      (await prisma.lumpSumRequest.findMany({ where: { status: "Requested" }, orderBy: { created_at: "asc" }, take, select: { id: true, client_name: true, description: true, created_at: true, requester: person } })).map((r) => ({ id: `lump${r.id}`, title: r.requester?.name ?? "Lump-sum order", client: r.client_name, detail: r.description, since: r.created_at, link: `lump-sum/${r.id}` }))),
    paymentsAt("payments", "Payment requests", "/admin/payments", "ADMIN_REVIEW"),
    simple("close_short", "Orders to close short", "/admin/approvals?tab=close_short", () => prisma.closeRequest.count({ where: { status: "Requested" } }), async () =>
      (await prisma.closeRequest.findMany({ where: { status: "Requested" }, orderBy: { created_at: "asc" }, take, select: { id: true, reason: true, created_at: true, requester: person, order } })).map((r) => ofOrder("close", r.id, r.order, words(r.requester?.name, r.reason), r.created_at, `order/${r.order.id}`))),
    simple("credit_notes", "Credit notes", "/admin/approvals?tab=credit_notes", () => prisma.creditNote.count({ where: { status: "REQUESTED" } }), async () =>
      (await prisma.creditNote.findMany({ where: { status: "REQUESTED" }, orderBy: { created_at: "asc" }, take, select: { id: true, reason: true, created_at: true, asker: person, invoice: { select: { order } } } })).map((r) => ofOrder("credit", r.id, r.invoice.order, words(r.asker?.name, r.reason), r.created_at, `approvals/credit_notes/${r.id}`))),
    simple("csm_days", "Visits and no-uniform days", "/admin/approvals?tab=other", () => prisma.csmDayRequest.count({ where: { status: "PENDING" } }), async () =>
      (await prisma.csmDayRequest.findMany({ where: { status: "PENDING" }, orderBy: { created_at: "asc" }, take, select: { id: true, kind: true, reason: true, created_at: true, user: person } })).map((r) => ({ id: `day${r.id}`, title: r.user.name, detail: words(CSM_DAY_NAME[r.kind], r.reason), since: r.created_at, link: `approvals/other/day-${r.id}` }))),
    simple("csm_leave", "CSM leave", "/admin/approvals?tab=other", () => prisma.csmLeave.count({ where: CSM_LEAVE_WAITING }), async () =>
      (await prisma.csmLeave.findMany({ where: CSM_LEAVE_WAITING, orderBy: { created_at: "asc" }, take, select: { id: true, reason: true, urgent: true, created_at: true, user: person } })).map((r) => ({ id: `csmleave${r.id}`, title: r.user.name, detail: words(r.urgent ? "Urgent" : null, r.reason), since: r.created_at, link: `approvals/other/leave-${r.id}` }))),
    simple("attendance_requests", "Attendance corrections and leave", "/admin/approvals?tab=other", () => prisma.attendanceRequest.count({ where: { status: "PENDING" } }), async () => {
      const asks = await prisma.attendanceRequest.findMany({ where: { status: "PENDING" }, orderBy: { created_at: "asc" }, take, include: { user: person } });
      const listed = await listedPeople(asks);
      return asks.map((r) => ({ id: `attreq${r.id}`, title: r.user?.name ?? listed.get(r.number!)?.name ?? r.number!, detail: words(ATTENDANCE_REQUEST_NAME[r.kind], attendanceRequestWords(r), r.reason), since: r.created_at, link: `approvals/other/att-${r.id}` }));
    }),
    advances("Salary advances", "PENDING"),
    ...payrollKinds(),
    simple("names", "New names", "/admin/approvals?tab=names", () => prisma.masterNameRequest.count({ where: name }), async () =>
      (await prisma.masterNameRequest.findMany({ where: name, orderBy: { created_at: "asc" }, take, select: { id: true, name: true, note: true, created_at: true, requester: person } })).map((r) => ({ id: `name${r.id}`, title: r.name, detail: words(r.requester?.name, r.note), since: r.created_at, link: `library/requests/${r.id}` }))),
    simple("locations", "Locations to confirm", "/admin/approvals?tab=locations", () => prisma.area.count({ where: area }), async () =>
      (await prisma.area.findMany({ where: area, orderBy: { created_at: "asc" }, take, select: { id: true, name: true, created_at: true } })).map((r) => ({ id: `area${r.id}`, title: r.name, since: r.created_at, to: "/admin/approvals?tab=locations" }))),
    simple("chat_groups", "Chat groups", "/admin/approvals?tab=chat_groups", () => prisma.chatRoom.count({ where: group }), async () =>
      (await prisma.chatRoom.findMany({ where: group, orderBy: { created_at: "asc" }, take, select: { id: true, name: true, created_at: true, owner: person } })).map((r) => ({ id: `group${r.id}`, title: r.name ?? "Chat group", detail: r.owner?.name, since: r.created_at, link: `chat-groups/${r.id}` }))),
    simple("banks", "Banks", "/admin/master-library?tab=banks", () => prisma.bankAccount.count({ where: { status: "PENDING" } }), async () =>
      (await prisma.bankAccount.findMany({ where: { status: "PENDING" }, orderBy: { created_at: "asc" }, take, select: { id: true, short_name: true, created_at: true, creator: person } })).map((r) => ({ id: `bank${r.id}`, title: r.short_name, detail: r.creator?.name, since: r.created_at, link: `banks/${r.id}` }))),
    ...superOnly,
  ];
}

/* --------------------------------------------------------------------- what to do about them */

const DECIDE = "Open each one, then approve it, send it back or reject it.";
/** By kind, or by role and kind where one key means different work. Kinds not here wait for a decision. */
const TODO: Record<string, string> = {
  sent_back: "Read what to correct, then send it again.",
  payments_back: "Add the missing details and send it again.",
  photos: "Check the photos so the client can see them.",
  bill_to_ask: "The work is installed. Ask Accounts to make the bill.",
  bills_overdue: "The payment is late. Call the client.",
  recces: "The recce is finished. Make the order from it, or close it.",
  leave_cover: "Another CSM is going on leave. Accept or refuse.",
  leave_refused: "The CSM you picked said no. Pick another one.",
  leads: "Call the lead, then write down what they said.",
  client_requests: "Open the request and answer the client.",
  client_access: "Another CSM wants to work with your client. Accept or refuse.",
  my_lines: "Make each line, then mark it complete in My Queue.",
  to_assign: "Give each line a machine or an operator.",
  ready_stores: "The material is ready. Book a team to install it.",
  missed_logouts: "There is no time out. Ask the Admin to put in the right time.",
  attendance_gaps: "Nothing says if they worked. Ask the Admin to count the days as work or leave.",
  salary_advances: "Approved. Pay it, then mark it paid.",
  payroll: "Check the salaries, then approve the month or send it back.",
  pay_questions: "Open the payslip and answer the question.",
  bill_requests: "A CSM asked for the bill. Make it and send it.",
  credit_notes: "The credit note is approved. Issue it to the client.",
  payment_claims: "Check that the money came in.",
  to_collect: "Not fully paid yet. Collect the rest.",
  to_pay: "Approved. Pay the person, then mark it paid.",
  to_close: "Paid. Check the bill, then close the request.",
  jobs: "Go to the site, do the work, then mark the job complete.",
  installs: "Install at the store, then add the photos.",
  petty_open: "Write how much was spent and what came back.",
  petty_days: "Count the cash and close the day.",
  stock_low: "Buy more, then enter the purchase bill.",
  purchases_unpaid: "Once it is paid, mark it paid with the date and the reference.",
  stock_costs: "Write what one costs, so orders count it.",
  bills: "You were paid. Add a photo of the bill.",
  designs: "Add the design to each order.",
  missing_standard: "Open the list and fill in the rates.",
  missing_production: "Open the list and fill in the rates.",
  "ADMIN:client_access": DECIDE,
  "ADMIN:credit_notes": DECIDE,
  "ADMIN:salary_advances": DECIDE,
  "ADMIN:locations": "Check that the place is right, then confirm it.",
  "TELECALLER:leads": "Pick a CSM for each lead.",
};
const todoFor = (user: AuthUser, key: string) =>
  TODO[`${user.role}:${key}`] ?? (key === "recces" && user.role !== "CSM" ? "You started this recce. Finish it and send it." : TODO[key] ?? DECIDE);

const kindsFor = (user: AuthUser): Kind[] => [sentBack(user), ...roleKinds(user)];

function roleKinds(user: AuthUser): Kind[] {
  if ((FIELD_ROLES as readonly string[]).includes(user.role)) return field(user);
  switch (user.role) {
    case "ADMIN": return seesStockCost(user) ? [...admin(user), stockCosts()] : admin(user);
    case "CSM": return csm(user);
    case "PRODUCTION": return operator(user);
    case "PRODUCTION_MANAGER": return executive();
    case "OPERATION_MANAGER": return manager();
    case "ACCOUNTS": return accounts();
    case "COST_CONTROL_MANAGER": return costControl();
    case "DESIGNER": return designer();
    case "PETTY_CASH_EXECUTIVE": return pettyCash(user);
    case "INVENTORY_EXECUTIVE": return inventory();
    case "TELECALLER": return [leads("Leads to give a CSM", "/telecaller/leads", { created_by: user.id, status: "NEW" })];
    default: return [];
  }
}

/** Client logins have no tasks; the Admin's approvals are among their own kinds. */
export const hasTasks = (user: AuthUser) => user.role !== "CLIENT" && user.role in ROLE_LABEL;
const approverToo = (user: AuthUser) => user.role !== "ADMIN";

/** How many tasks wait, for the menu. */
export async function countTasks(user: AuthUser): Promise<number> {
  const own = kindsFor(user).map((k) => k.count());
  const counts = await Promise.all(approverToo(user) ? [...own, (await approvals(user)).count()] : own);
  return counts.reduce((sum, n) => sum + n, 0);
}

/** The tasks by kind, each kind's oldest first. A kind with none is there too, so the page always shows all of them (owner, 2027-01-01). */
export async function listTasks(user: AuthUser): Promise<TaskGroup[]> {
  const [toApprove, own] = await Promise.all([
    approverToo(user) ? approvals(user).then((a) => a.groups()) : [],
    Promise.all(
      kindsFor(user).map(async (k): Promise<TaskGroup> => {
        const [count, tasks] = await Promise.all([k.count(), k.list()]);
        return { key: k.key, label: k.label, todo: todoFor(user, k.key), to: k.to, count, tasks };
      }),
    ),
  ]);
  return [...toApprove, ...own];
}
