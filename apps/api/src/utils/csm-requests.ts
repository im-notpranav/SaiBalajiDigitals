import type { Prisma } from "@prisma/client";
import { FIELD_ROLES, rolesOf } from "./roles";

/** A CSM's leave the Admin is asked to decide: accepted by the cover, or urgent and still without one (owner, 2026-12-30). */
export const CSM_LEAVE_WAITING = {
  OR: [{ status: "WITH_ADMIN" }, { urgent: true, status: { in: ["WITH_COVER", "COVER_REFUSED"] } }],
} satisfies Prisma.CsmLeaveWhereInput;
/** Leave that holds its dates: asked for, or approved. */
export const CSM_LEAVE_LIVE = { status: { in: ["WITH_COVER", "COVER_REFUSED", "WITH_ADMIN", "APPROVED"] } } satisfies Prisma.CsmLeaveWhereInput;

/**
 * Whether CSMs log in and out in the app on a normal office day. Off for now (owner, 2026-12-30):
 * the app login is only for an approved site or client visit. CSM_DAILY_LOGIN=1 brings it back.
 */
export const csmDailyLogin = () => process.env.CSM_DAILY_LOGIN === "1";

export const CSM_DAY_NAME = { NO_UNIFORM: "No-uniform day", VISIT: "Client or site visit" } as const;

/**
 * CSMs whose login is their own kind of attendance (owner, 2026-12-30), kept off the field staff's
 * lists and reports. Someone who also works in the field is on those as before.
 */
export const CSM_STAFF: Prisma.UserWhereInput = {
  OR: [{ role: "CSM" }, { extra_roles: { has: "CSM" } }],
  AND: [{ role: { notIn: [...FIELD_ROLES] } }, { NOT: { extra_roles: { hasSome: [...FIELD_ROLES] } } }],
};
/** The same rule for a person already loaded. */
export const isCsmStaff = (u: { role: string; extra_roles?: readonly string[] | null }) =>
  rolesOf(u).includes("CSM") && !rolesOf(u).some((r) => (FIELD_ROLES as readonly string[]).includes(r));
