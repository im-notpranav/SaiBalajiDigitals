import { coveredNow } from "../utils/csm-cover";
import { todayIst } from "../utils/report-range";
import { KIND_LABELS, LOCALITY_SHEET_LABELS, type MasterKind } from "../utils/master-names";
import { peopleOf } from "../utils/branch-scope";
import { prisma } from "../utils/prisma";
import { kindOfName } from "../utils/approval-kinds";
import { notifyApprovers } from "./approval-alerts";
import { withAnyRole, withRole } from "../utils/roles";

/** News about work, as against a person's own leave, attendance or pay. */
const WORK_LINK = /^(order|leads|recces|client-requests|client-access|quotations|credit-notes|bill)/;

/** While a CSM is on leave, whoever covers them hears the news of their work too (owner, 2026-12-30). */
async function tellCover(userId: number, title: string, body: string, kind: string, orderId?: number | null, link?: string | null) {
  const today = new Date(`${todayIst()}T00:00:00Z`);
  const leave = await prisma.csmLeave.findFirst({ where: { user_id: userId, status: "APPROVED", from_date: { lte: today }, to_date: { gte: today } }, select: { cover_id: true, user: { select: { name: true } } } });
  // Not of what the cover is doing at this moment.
  if (!leave?.cover_id || coveredNow(leave.cover_id).length) return;
  await prisma.notification.create({ data: { user_id: leave.cover_id, title, body: `For ${leave.user.name}, on leave. ${body}`, kind, order_id: orderId ?? null, link: linkFor(orderId, link) } });
}

/**
 * Where a notification leads, in the same form as the WhatsApp "Open in app" links (/go/...):
 * "order/30", "pr/28", "job/12/30", "leave", "overtime", "library/requests". The web app works
 * out the page from the reader's role. Left out, a notification about an order leads to it.
 */
const linkFor = (orderId?: number | null, link?: string | null) => link ?? (orderId ? `order/${orderId}` : null);

export const notifyUser = async (userId: number, title: string, body: string, kind: string = "info", orderId?: number | null, link?: string | null) => {
  if (orderId || (link && WORK_LINK.test(link))) await tellCover(userId, title, body, kind, orderId, link).catch((err) => console.error("[notify] cover:", err));
  return prisma.notification.create({
    data: {
      user_id: userId,
      title,
      body,
      kind,
      order_id: orderId ?? null,
      link: linkFor(orderId, link),
    },
  });
};

/** The branch an order belongs to; null without an order. */
export const branchOfOrder = async (orderId?: number | null, db: Pick<typeof prisma, "order"> = prisma) =>
  orderId ? ((await db.order.findUnique({ where: { id: orderId }, select: { branch_id: true } }))?.branch_id ?? null) : null;

/**
 * Everyone active who holds `role`, as their main role or an extra one (D16). The Operations Head
 * oversees what the Admin oversees, so every Admin alert reaches them too (change list 2026-12-12 C5).
 * Only the branch it is about is told, with head office: the order's branch, or `branch` when there
 * is no order. Inside a branch person's request it keeps to their branch by itself.
 */
export const notifyRole = async (role: "ADMIN" | "CSM" | "ACCOUNTS" | "PRODUCTION" | "PRODUCTION_MANAGER" | "OPERATION_MANAGER" | "COST_CONTROL_MANAGER" | "PETTY_CASH_EXECUTIVE" | "INVENTORY_EXECUTIVE", title: string, body: string, kind: string = "info", orderId?: number | null, link?: string | null, branch?: number | null) => {
  const who = role === "ADMIN" ? withAnyRole(["ADMIN", "OPERATIONS_HEAD"]) : withRole(role);
  const of = branch ?? (await branchOfOrder(orderId));
  const users = await prisma.user.findMany({ where: { ...who, ...peopleOf(of), is_active: true }, select: { id: true } });

  if (users.length === 0) return;

  return prisma.notification.createMany({
    data: users.map(u => ({
      user_id: u.id,
      title,
      body,
      kind,
      order_id: orderId ?? null,
      link: linkFor(orderId, link),
    })),
  });
};

/** "Kompally" → what the asker filled in, short enough for a phone alert: "Base City, Medchal, Telangana". */
function askedDetails(kind: MasterKind, d: AskedDetails): string {
  const parts =
    kind === "LOCATION"
      ? [d.locality ? LOCALITY_SHEET_LABELS[d.locality] : null, d.district, d.state]
      : kind === "CLIENT"
        ? [d.short_name ? `short name ${d.short_name}` : null, d.contact_person ? `contact ${d.contact_person}` : null]
        : [d.hsn_code ? `HSN ${d.hsn_code}` : null];
  const text = parts.filter(Boolean).join(", ");
  return text ? ` (${text})` : "";
}

interface AskedDetails {
  locality?: "LOCAL" | "NON_LOCAL";
  district?: string | null;
  state?: string | null;
  short_name?: string | null;
  contact_person?: string | null;
  hsn_code?: string | null;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Ends a person's own words with a full stop, so the next sentence does not run on. */
export const sentence = (s: string) => (/[.!?…]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** Master Library: someone asked for a name missing from a pick-list. Whoever may approve it is told. */
export const notifyNameRequested = (r: { id: number; kind: MasterKind; name: string; by: string; by_id: number; details: AskedDetails; note?: string | null }) =>
  notifyApprovers({
    kinds: [kindOfName(r.kind)],
    parties: [r.by_id],
    title: `New ${KIND_LABELS[r.kind]} request: ${r.name}`,
    body: `${r.by} asked to add the ${KIND_LABELS[r.kind]} "${r.name}"${askedDetails(r.kind, r.details)}.${r.note ? ` Note: ${sentence(r.note)}` : ""} Approve or reject it in Approvals.`,
    tone: "info",
    adminLink: `library/requests/${r.id}`,
    item: `name/${r.id}`,
  });

/** Master Library: tells the person who asked what the admin decided. */
export const notifyNameRequestDecided = (
  userId: number,
  d: { approved: true; kind: MasterKind; asked: string; added: string } | { approved: false; kind: MasterKind; asked: string; reason: string },
) => {
  const label = KIND_LABELS[d.kind];
  if (!d.approved)
    return notifyUser(
      userId,
      `${capital(label)} rejected: ${d.asked}`,
      `Your request to add the ${label} "${d.asked}" was rejected. Reason: ${sentence(d.reason)}`,
      "warning",
      null,
      "library/decided",
    );
  return notifyUser(
    userId,
    `${capital(label)} approved: ${d.added}`,
    d.added === d.asked
      ? `"${d.added}" is now in the ${label} list. You can use it in your orders.`
      : `You asked for "${d.asked}". It is in the ${label} list as "${d.added}". Use that name in your orders.`,
    "success",
    null,
    "library/decided",
  );
};
