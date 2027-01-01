import type { Role } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { withRole } from "../utils/roles";

/** Tells everyone in a role about pay. Unlike notifyRole, an Admin alert does not go to the Operations Head, who does not see pay. */
export async function tellPayRole(role: Extract<Role, "ADMIN" | "COST_CONTROL_MANAGER" | "ACCOUNTS">, title: string, body: string, link: string) {
  const users = await prisma.user.findMany({ where: { ...withRole(role), is_active: true }, select: { id: true } });
  await prisma.notification.createMany({ data: users.map((u) => ({ user_id: u.id, title, body, kind: "info", link })) }).catch((err) => console.error("[payroll] notify:", err));
}
