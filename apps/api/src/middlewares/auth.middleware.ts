import { coveredBy, withCover } from "../utils/csm-cover";
import { hideMinimumRateIn } from "../utils/minimum-rate";
import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../utils/prisma";
import { JWT_SECRET } from "../utils/config";
import { isOverseer, rolesOf } from "../utils/roles";
import { inBranch } from "../utils/branch-scope";
import { scopeFor } from "../utils/branches";
import { tagBranchesIn } from "../utils/branch-tags";

export interface AuthUser {
  id: number;
  username: string;
  name: string;
  /** The role this request acts in: the main role, or an extra one picked in the switcher (D16). */
  role: string;
  /** The person's main role, where they land at sign-in. */
  main_role: string;
  /** Every role the person holds, main role first. */
  roles: string[];
  is_super_admin: boolean;
  /** The branch this request is held to, or null for head office, which sees all of them. */
  branch_id: number | null;
  /** Set for the Operations Head: `role` reads as "ADMIN" so every list and page opens as the
   *  Admin's, but nothing may be changed. See opsHeadGate below. */
  view_only?: boolean;
  /**
   * Set when a permitted approver decides a request through /api/approvals: `role` reads as
   * "ADMIN" for that one decision, and this is the role the person really acts in.
   */
  acting_role?: string;
  /** The real role of someone whose reads act as the Admin's (`view_only`). */
  overseer?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      /** The financial year picked in the top bar (X-FY), or null for none. See utils/fy.ts. */
      fy?: import("../utils/fy").Fy | null;
    }
  }
}

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const token = req.cookies?.token;
  if (!token) {
    return res.status(401).json({ message: "Session expired. Please log in again." });
  }

  let payload: { id: number; active_role?: string; iat?: number; pwdVersion?: number };
  try {
    payload = jwt.verify(token, JWT_SECRET) as typeof payload;
  } catch {
    return res.status(401).json({ message: "Session expired. Please log in again." });
  }

  try {
    // Re-validate against the database: ensure user is still active and role hasn't changed
    const dbUser = await prisma.user.findUnique({
        where: { id: payload.id },
        select: { id: true, username: true, name: true, role: true, extra_roles: true, is_active: true, is_super_admin: true, password_changed_at: true, branch_id: true },
      });

    if (!dbUser || !dbUser.is_active) {
      res.clearCookie("token");
      return res.status(401).json({ message: "Account is inactive or no longer exists. Please contact the administrator." });
    }

    // Compare the credential epoch exactly, even when reset and login occur in the same second.
    if ((payload.pwdVersion ?? 0) !== (dbUser.password_changed_at?.getTime() ?? 0)) {
      res.clearCookie("token");
      return res.status(401).json({ message: "Session expired. Please log in again." });
    }

    // Use the live DB roles, not the (possibly stale) JWT. The token only says which of the
    // person's roles they switched to (D16); a role since taken away falls back to the main one.
    const roles = rolesOf(dbUser);
    const role = payload.active_role && roles.includes(payload.active_role) ? payload.active_role : dbUser.role;
    req.user = { id: dbUser.id, username: dbUser.username, name: dbUser.name, role, main_role: dbUser.role, roles, is_super_admin: role === "ADMIN" && dbUser.is_super_admin, branch_id: await scopeFor(role, dbUser.branch_id) };
    if (!req.user.is_super_admin) hideMinimumRateIn(res);
    // Everything after this point reads and changes this branch only.
    const pick = await pickedBranch(req);
    if (req.method === "GET" && req.user.branch_id === null && role !== "CLIENT") tagBranchesIn(res);
    // A CSM also works on the clients and orders of whoever they cover today.
    const covered = role === "CSM" ? await coveredBy(dbUser.id) : [];
    const go = () => withCover(dbUser.id, covered, () => inBranch(req.user!.branch_id ?? pick, next, pick !== null));
    if (isOverseer(role)) return opsHeadGate(req, res, go);
    if (role === "CLIENT" && !CLIENT_ALLOWED.test(req.originalUrl.split("?")[0])) {
      return res.status(403).json({ message: "This page is not part of the client dashboard." });
    }
    go();
  } catch (err) {
    // The sign-in is good but could not be checked, as when the database is restarting. A 401 here
    // would send everyone to the login page.
    console.error("authenticate", err);
    return res.status(503).json({ message: "The server is not ready. Please try again in a minute." });
  }
}

/**
 * The Operations Head (change list 2026-12-12 C) sees everything and changes nothing.
 *
 * Reads act as the Admin: `req.user.role` becomes "ADMIN" for the request, so every page, list,
 * dashboard and money figure opens exactly as the Admin's, with no role list to keep in step.
 * Their own account (sign-in, profile, notifications) keeps the real role.
 *
 * Writes are refused here, before any route runs, except the few that change nothing in the
 * business (C5): reading notifications, phone alerts, the profile, order notes and emailing an
 * export. So editing, assigning and closing are all refused at the API (C2), except that they
 * assign leads and write in a lead's chat (owner, 2026-12-27). The requests they
 * approve go through /api/approvals alone (owner, 2026-12-27).
 */
export const OPERATIONS_HEAD = "OPERATIONS_HEAD";

/**
 * A client's own login (2026-12-16) reaches only its dashboard and its own account: sign-in,
 * profile, password and their notifications. Every other route is refused here, whatever its own role checks say.
 * Since 2026-12-31 it chats too, and sees the pictures of the people it chats with (services/chat-clients.ts).
 */
const CLIENT_ALLOWED = /^\/api\/(auth|users\/(me|\d+\/photo)|notifications|nav|client-portal\/(orders|requests)|chat\/(people|unread|rooms|direct|orders|groups\/\d+\/(photo|members)))(\/|$)/;

const OPS_HEAD_WRITES: [method: string, path: RegExp][] = [
  ["POST", /^\/api\/auth\/(logout|switch-role)$/],
  ["PUT", /^\/api\/users\/me$/],
  ["PUT", /^\/api\/notifications\/(read-all|[^/]+\/read)$/],
  ["POST", /^\/api\/notifications\/push\/(subscribe|unsubscribe)$/],
  // Their own menu (owner, 2026-12-29).
  ["PUT", /^\/api\/nav$/],
  ["POST", /^\/api\/nav\/use$/],
  // Their own pay (owner, 2026-12-30): ask for an advance, and ask about a payslip.
  ["POST", /^\/api\/my-pay\/(advances|messages)$/],
  ["POST", /^\/api\/my-pay\/advances\/\d+\/cancel$/],
  ["POST", /^\/api\/orders\/\d+\/notes$/],
  ["POST", /^\/api\/recces\/export\/(pdf|pptx|xlsx)$/],
  ["POST", /^\/api\/work-jobs\/\d+\/remarks$/],
  ["POST", /^\/api\/orders\/export\/email$/],
  ["POST", /^\/api\/reports\/(register\/)?[a-z]+\/email$/],
  // Leads (owner, 2026-12-27): they give one to a CSM, or move it, and write in its chat.
  ["POST", /^\/api\/leads\/\d+\/(assign|messages)$/],
  ["POST", /^\/api\/notes(\/\d+\/(trash|leave))?$/],
  ["DELETE", /^\/api\/notes\/\d+$/],
  // Their own ask, sent back to correct (owner, 2027-01-01): a chat group, for one.
  ["POST", /^\/api\/my-requests\/returns\/\d+\/(again|drop)$/],
  // Their own day, for the Admin to correct (owner, 2027-01-01).
  ["POST", /^\/api\/attendance-requests(\/\d+\/cancel)?$/],
  // Staff chat (owner, 2026-12-27): they write and run their groups like anyone else.
  ["POST", /^\/api\/chat\/(rooms|direct|groups)(\/|$)/],
  ["PUT", /^\/api\/chat\/groups\/\d+(\/owner)?$/],
  ["DELETE", /^\/api\/chat\/groups\/\d+(\/members\/\d+)?$/],
  // The requests they approve (owner, 2026-12-27). Each one is checked against their permissions.
  ["POST", /^\/api\/approvals\/[a-z_]+\/\d+\/(approve|reject)$/],
];

/**
 * The branch head office picked in the top bar (owner, 2026-12-29), sent as `X-Branch`, or null.
 * It narrows what is listed, counted and exported. It never holds back a change, or one record
 * opened by its number: a link to another branch's order still opens. Shared lists and pages that
 * save what they load are left whole, or a branch's CSM could be saved as Hyderabad's.
 */
const NOT_PICKED = /^\/api\/(auth|users\/(me|check)|notifications|nav|notes|chat|branches|banks|fy-archive|master-library|masters|machines\/setup|whatsapp|client-portal|holidays|upload-fixes|my-requests|payroll|my-pay|attendance-requests\/mine|attendance\/machine\/setup|inventory\/items)(\/|$)/;
const LISTS_BY_POST = /^\/api\/orders\/export\/email$/;
async function pickedBranch(req: Request): Promise<number | null> {
  const id = Number(req.headers["x-branch"]);
  if (!Number.isInteger(id) || id < 1 || req.user!.branch_id !== null || req.user!.role === "CLIENT") return null;
  const path = req.originalUrl.split("?")[0]!;
  if (req.method === "GET" ? /\/\d+(\/|$)/.test(path) || NOT_PICKED.test(path) : !LISTS_BY_POST.test(path)) return null;
  return (await prisma.branch.findUnique({ where: { id }, select: { id: true } }))?.id ?? null;
}

/** Pages about the whole company, closed to a Branch Manager: the banks and their balances, and the audit log. */
const WHOLE_COMPANY = /^\/api\/(banks|admin\/audit-log)(\/|$)/i;

/** Routes about the person themself, answered in their real role; their approvals and chats are among them. */
const OWN_ACCOUNT = /^\/api\/(auth|users\/me|notifications|approvals|my-requests|my-pay|pending-tasks|nav|notes|chat)(\/|$)/;

/** What a Branch Manager may not do of the list above: they approve nothing and give no lead (owner, 2027-01-02). */
const NOT_BRANCH_MANAGER = /^\/api\/(approvals|leads)\//;

export const OPS_HEAD_DENIED = "Operations Head access is view-only here. Requests you may approve are on your Approvals page.";

function opsHeadGate(req: Request, res: Response, next: NextFunction) {
  const path = req.originalUrl.split("?")[0];
  const read = req.method === "GET" || req.method === "HEAD";
  // Setup and other people's photos are closed to them; their own photo is not.
  if (read && path !== `/api/users/${req.user!.id}/photo` && !/^\/api\/master-library\/requests\/?$/i.test(path) && /^\/api\/(users\/(check|production-staff|\d+\/photo)|whatsapp|master-library|masters|fuel-cards|branches|machines\/setup|client-portal|admin\/(payment-settings|approval-alerts|delay-limits|order-sequence)|recces\/settings|quotations\/settings|leads\/settings|client-requests\/settings)(\/|$)/i.test(path)) return res.status(403).json({message: OPS_HEAD_DENIED});
  if (req.user!.branch_id !== null && WHOLE_COMPANY.test(path)) return res.status(403).json({ message: "This page is about the whole company. Head office sees it." });
  const manager = req.user!.role === "BRANCH_MANAGER";
  if (!read && ((manager && NOT_BRANCH_MANAGER.test(path)) || !OPS_HEAD_WRITES.some(([m, re]) => m === req.method && re.test(path)))) {
    if (manager) return res.status(403).json({ message: "A Branch Manager can see everything of the branch, but changes and approvals are made by head office." });
    return res.status(403).json({ message: OPS_HEAD_DENIED });
  }
  if (!OWN_ACCOUNT.test(path)) req.user = { ...req.user!, role: "ADMIN", view_only: true, overseer: req.user!.role };
  next();
}

export function authorize(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ message: "You do not have permission to perform this action." });
    }
    next();
  };
}

/**
 * Roles that may read everything but change nothing. Applied after `authenticate`,
 * this blocks every state-changing verb so read-only access is enforced at the API,
 * not merely hidden in the UI.
 */
const READ_ONLY_ROLES = ["OPERATION_MANAGER"];

export function denyReadOnlyMutations(req: Request, res: Response, next: NextFunction) {
  if (req.user && READ_ONLY_ROLES.includes(req.user.role) && req.method !== "GET") {
    return res.status(403).json({
      message: "Production Manager access is view-only. You cannot create, edit, approve or close records.",
    });
  }
  next();
}

export async function requireSuperAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ message: "Not authenticated" });
  }
  try {
  const dbUser = await prisma.user.findUnique({
    where: { id: req.user.id },
    select: { is_super_admin: true },
  });
  if (req.user.role !== "ADMIN" || req.user.view_only || !dbUser?.is_super_admin) {
    return res.status(403).json({ message: "Only the super administrator can perform this action." });
  }
  // Persist authorisation before the controller runs. The ordinary change audit captures the outcome.
  if (!["GET","HEAD"].includes(req.method)) {
    await prisma.auditLog.create({data:{
      table_name:"SuperAdminAccess",record_id:req.user.id,action:"AUTHORIZED",
      changed_by:req.user.id,user_name:req.user.name,
      new_data:{active_role:req.user.role,method:req.method,path:req.originalUrl.split("?")[0]},
    }});
  }
  } catch(err) {
    return next(err);
  }
  next();
}
