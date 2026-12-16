import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../utils/prisma";
import { JWT_SECRET, NODE_ENV } from "../utils/config";
import { rolesOf } from "../utils/roles";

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
  /** Set for the Operations Head: `role` reads as "ADMIN" so every list and page opens as the
   *  Admin's, but nothing may be changed. See opsHeadGate below. */
  view_only?: boolean;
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

/**
 * Every request re-reads its user, and that one query is a real share of the small CPU allowance
 * with 150 staff. So a user is remembered briefly: a deactivation or role change takes effect
 * within this time rather than instantly. Tests expect it at once.
 */
const USER_CACHE_MS = NODE_ENV === "test" ? 0 : 15_000;
const recentUsers = new Map<number, {
  user: { id: number; username: string; name: string; role: string; extra_roles: string[]; is_active: boolean; is_super_admin: boolean; password_changed_at: Date | null };
  until: number;
}>();

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const token = req.cookies?.token;
  if (!token) {
    return res.status(401).json({ message: "Session expired. Please log in again." });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET) as { id: number; active_role?: string; iat?: number };

    // Re-validate against the database: ensure user is still active and role hasn't changed
    const recent = recentUsers.get(payload.id);
    let dbUser = recent && recent.until > Date.now() ? recent.user : null;
    if (!dbUser) {
      dbUser = await prisma.user.findUnique({
        where: { id: payload.id },
        select: { id: true, username: true, name: true, role: true, extra_roles: true, is_active: true, is_super_admin: true, password_changed_at: true },
      });
      if (dbUser && USER_CACHE_MS > 0) recentUsers.set(payload.id, { user: dbUser, until: Date.now() + USER_CACHE_MS });
    }

    if (!dbUser || !dbUser.is_active) {
      res.clearCookie("token");
      return res.status(401).json({ message: "Account is inactive or no longer exists. Please contact the administrator." });
    }

    // Tokens minted before the password last changed are stale: a password change or admin
    // reset revokes existing sessions. A 1s allowance covers the token's whole-second `iat`
    // against the millisecond timestamp so a freshly re-issued cookie is never rejected.
    if (dbUser.password_changed_at && payload.iat && payload.iat * 1000 + 1000 < dbUser.password_changed_at.getTime()) {
      res.clearCookie("token");
      return res.status(401).json({ message: "Session expired. Please log in again." });
    }

    // Use the live DB roles, not the (possibly stale) JWT. The token only says which of the
    // person's roles they switched to (D16); a role since taken away falls back to the main one.
    const roles = rolesOf(dbUser);
    const role = payload.active_role && roles.includes(payload.active_role) ? payload.active_role : dbUser.role;
    req.user = { id: dbUser.id, username: dbUser.username, name: dbUser.name, role, main_role: dbUser.role, roles, is_super_admin: dbUser.is_super_admin };
    if (role === OPERATIONS_HEAD) return opsHeadGate(req, res, next);
    if (role === "CLIENT" && !CLIENT_ALLOWED.test(req.originalUrl.split("?")[0])) {
      return res.status(403).json({ message: "This page is not part of the client dashboard." });
    }
    next();
  } catch (err) {
    return res.status(401).json({ message: "Session expired. Please log in again." });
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
 * export. So approving, editing, assigning and closing are all refused at the API (C2).
 */
export const OPERATIONS_HEAD = "OPERATIONS_HEAD";

/**
 * A client's own login (2026-12-16) reaches only its dashboard and its own account: sign-in,
 * profile, password and their notifications. Every other route is refused here, whatever its own role checks say.
 */
const CLIENT_ALLOWED = /^\/api\/(auth|users\/me|notifications|client-portal\/orders)(\/|$)/;

const OPS_HEAD_WRITES: [method: string, path: RegExp][] = [
  ["POST", /^\/api\/auth\/(logout|switch-role)$/],
  ["PUT", /^\/api\/users\/me$/],
  ["PUT", /^\/api\/notifications\/(read-all|[^/]+\/read)$/],
  ["POST", /^\/api\/notifications\/push\/(subscribe|unsubscribe)$/],
  ["POST", /^\/api\/orders\/\d+\/notes$/],
  ["POST", /^\/api\/orders\/export\/email$/],
];

/** Routes about the person themself, answered in their real role. */
const OWN_ACCOUNT = /^\/api\/(auth|users\/me|notifications)(\/|$)/;

export const OPS_HEAD_DENIED = "Operations Head access is view-only. You cannot create, edit, assign, approve or close anything.";

function opsHeadGate(req: Request, res: Response, next: NextFunction) {
  const path = req.originalUrl.split("?")[0];
  const read = req.method === "GET" || req.method === "HEAD";
  if (!read && !OPS_HEAD_WRITES.some(([m, re]) => m === req.method && re.test(path))) {
    return res.status(403).json({ message: OPS_HEAD_DENIED });
  }
  if (!OWN_ACCOUNT.test(path)) req.user = { ...req.user!, role: "ADMIN", view_only: true };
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
  const dbUser = await prisma.user.findUnique({
    where: { id: req.user.id },
    select: { is_super_admin: true },
  });
  if (!dbUser?.is_super_admin) {
    return res.status(403).json({ message: "Only the super administrator can perform this action." });
  }
  next();
}
