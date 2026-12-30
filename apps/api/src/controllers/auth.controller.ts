import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { PASSWORD_HASH_ROUNDS } from "../utils/passwords";
import { prisma } from "../utils/prisma";
import { issueAuthCookie, clearAuthCookie } from "../utils/auth-cookie";

import { loginSchema } from "../utils/validators";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { branchView } from "../utils/branches";
import { rolesOf, sessionUserOf } from "../utils/roles";

/**
 * A throwaway hash compared against when the username is unknown, so a missing account costs the
 * same bcrypt time as a wrong password. Without it, unknown usernames answer noticeably faster and
 * can be enumerated by timing (F9). Computed once at startup.
 */
const DUMMY_HASH = bcrypt.hashSync("no-such-account-placeholder", PASSWORD_HASH_ROUNDS);

export const login = async (req: Request, res: Response) => {
  try {
    const parseResult = loginSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const { password } = parseResult.data;
    // Usernames are stored in capitals, so "sbd300", "Sbd300" and "SBD300" all sign in.
    const username = parseResult.data.username.trim().toUpperCase();

    // A permanently deleted account has a random password and is switched off, so it fails
    // below like any wrong password or inactive account.
    const user = await prisma.user.findUnique({ where: { username } });
    if (!user) {
      // Spend the same bcrypt time as a real check so unknown usernames can't be timed apart (F9).
      await bcrypt.compare(password, DUMMY_HASH);
      return res.status(401).json({ message: "Invalid username or password" });
    }

    const isValid = await bcrypt.compare(password, user.password);
    if (!isValid) {
      return res.status(401).json({ message: "Invalid username or password" });
    }

    if (!user.is_active) {
      return res.status(403).json({ message: "Account is inactive. Please contact the administrator." });
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        last_login_at: new Date(),
        // The only moment the plain password is at hand to move an older hash to the current cost.
        ...(bcrypt.getRounds(user.password) > PASSWORD_HASH_ROUNDS
          ? { password: await bcrypt.hash(password, PASSWORD_HASH_ROUNDS) }
          : {}),
      },
    });

    issueAuthCookie(res, user);

    // Sign-in always starts in the main role; the switcher moves to the others (D16).
    return res.status(200).json({
      user: { ...sessionUserOf({
        id: user.id,
        name: user.name,
        username: user.username,
        role: user.role,
        extra_roles: user.extra_roles,
        email: user.email,
        phone: user.phone,
        whatsapp_opt_out: user.whatsapp_opt_out,
        photo_url: user.photo_url,
        is_super_admin: user.is_super_admin,
      }), ...(await branchView(user.role, user.branch_id)) },
    });
  } catch (error) {
    console.error("Login error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const logout = (_req: Request, res: Response) => {
  clearAuthCookie(res);
  return res.status(200).json({ message: "Logged out successfully" });
};

export const getMe = async (req: Request, res: Response) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: {
        id: true,
        name: true,
        username: true,
        role: true,
        extra_roles: true,
        email: true,
        phone: true,
        whatsapp_opt_out: true,
        photo_url: true,
        is_super_admin: true,
        branch_id: true,
      }
    });
    if (!user) return res.status(404).json({ message: "User not found" });
    const { branch_id, ...me } = user;
    return res.status(200).json({ user: { ...sessionUserOf(me, req.user!.role), ...(await branchView(req.user!.role, branch_id)) } });
  } catch (error) {
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/auth/switch-role — moves the session to another of the person's roles (D16). The
 * cookie is issued again with the picked role; every request after it acts in that role, so each
 * portal works exactly as it does for someone who holds only that role.
 */
export const switchRole = async (req: Request, res: Response) => {
  try {
    const wanted = typeof req.body?.role === "string" ? req.body.role : "";
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { id: true, name: true, username: true, role: true, extra_roles: true, email: true, phone: true, whatsapp_opt_out: true, photo_url: true, is_super_admin: true, password_changed_at: true, branch_id: true },
    });
    if (!user) return res.status(404).json({ message: "User not found" });
    if (!rolesOf(user).includes(wanted)) return res.status(403).json({ message: "You do not hold that role." });
    if (wanted !== req.user!.role) {
      await prisma.auditLog.create({
        data: {
          table_name: "UserSession", record_id: user.id, action: "SWITCH_ROLE",
          changed_by: user.id, user_name: user.name,
          old_data: { active_role: req.user!.role },
          new_data: { active_role: wanted },
        },
      });
    }
    issueAuthCookie(res, { ...user, active_role: wanted === user.role ? null : wanted });
    return res.status(200).json({ user: { ...sessionUserOf((({password_changed_at, branch_id, ...safe}) => safe)(user), wanted), ...(await branchView(wanted, user.branch_id)) } });
  } catch (error) {
    console.error("Switch role error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};
