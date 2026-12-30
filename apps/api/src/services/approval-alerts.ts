/**
 * Tells the people who can decide a request that it waits (owner, 2026-12-27).
 *
 * The main kinds go to whoever may approve them (the Operations Head, and anyone given the kind)
 * and, while Settings > Approval alerts is on, to the Admins as well. The other kinds go to the
 * Admins and the Operations Head as before, and to anyone given the kind. When nobody else can
 * decide a request, the Admins are always told, whatever the setting.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { peopleOf } from "../utils/branch-scope";
import { branchOfOrder } from "./notifications.service";
import { withAnyRole } from "../utils/roles";
import { getSetting } from "../utils/app-settings";
import { approversOf, isHeadKind, type ApprovalKind } from "../utils/approval-kinds";

type Db = Prisma.TransactionClient | typeof prisma;

export interface ApprovalAlert {
  kinds: ApprovalKind[];
  /** Who asked, and anyone else who must not decide it. */
  parties?: (number | null | undefined)[];
  title: string;
  body: string;
  tone?: string;
  orderId?: number | null;
  /** Where it opens for an Admin, as before. */
  adminLink?: string | null;
  /** The request on the approver's page: "adjustment/12". Left out, the page's list opens. */
  item?: string;
}

/** The link that opens a request on the approver's own page. */
export const approverLink = (item?: string) => (item ? `approvals/${item}` : "approvals");

/** Sends the alert and returns who got it, so the caller can send WhatsApp to the same people. */
export async function notifyApprovers(a: ApprovalAlert, db: Db = prisma) {
  const parties = (a.parties ?? []).filter((x): x is number => typeof x === "number");
  const branch = await branchOfOrder(a.orderId, db);
  const approvers = (await approversOf(a.kinds, parties, db, branch)).map((u) => u.id);
  const mainOnly = a.kinds.every(isHeadKind);
  const toAdmins = !mainOnly || approvers.length === 0 || (await getSetting("admin_approval_alerts"));
  const admins = toAdmins
    ? (
        await db.user.findMany({
          where: { ...withAnyRole(mainOnly ? ["ADMIN"] : ["ADMIN", "OPERATIONS_HEAD"]), ...peopleOf(branch), is_active: true, id: { notIn: approvers } },
          select: { id: true },
        })
      ).map((u) => u.id)
    : [];
  const row = (user_id: number, link: string | null) => ({ user_id, title: a.title, body: a.body, kind: a.tone ?? "warning", order_id: a.orderId ?? null, link });
  const data = [
    ...approvers.map((id) => row(id, approverLink(a.item))),
    ...admins.map((id) => row(id, a.adminLink ?? (a.orderId ? `order/${a.orderId}` : null))),
  ];
  if (data.length) await db.notification.createMany({ data });
  return { approvers, admins };
}
