import type { Prisma, Role } from "@prisma/client";

/**
 * Role groups. Routes authorise against these instead of repeating role lists, so a new
 * role cannot silently gain access to a surface by being left off a list.
 */

/** Roles that use the order management system. Field staff and the Cost Control Manager
 *  are deliberately absent: they reach order details only through their own portals. */
export const OMS_ROLES = [
  "ADMIN",
  "OPERATION_MANAGER",
  "CSM",
  "ACCOUNTS",
  "PRODUCTION",
  "PRODUCTION_MANAGER",
] as const;

/** Role names as the portal shows them. */
export const ROLE_LABEL: Record<string, string> = {
  ACCOUNTS: "Accountant",
  ADMIN: "Administrator",
  BRANCH_MANAGER: "Branch Manager",
  CSM: "Client Service Manager",
  COST_CONTROL_MANAGER: "Cost Control Manager",
  DESIGNER: "Designer",
  DRIVER: "Driver",
  HELPER: "Helper",
  INVENTORY_EXECUTIVE: "Inventory Executive",
  // Renamed 2026-12-11: OPERATION_MANAGER is shown as "Production Manager" and
  // PRODUCTION_MANAGER as "Production Executive". The enum keys did not change.
  OPERATION_MANAGER: "Production Manager",
  OPERATIONS_HEAD: "Operations Head",
  PRODUCTION: "Operator",
  PASTER: "Paster",
  PETTY_CASH_EXECUTIVE: "Petty Cash Executive",
  PRODUCTION_MANAGER: "Production Executive",
  TELECALLER: "Telecaller",
};

/** Pasters, Helpers and Drivers: field staff who log in to see their own work. */
export const FIELD_ROLES = ["PASTER", "HELPER", "DRIVER"] as const;
export type FieldRole = (typeof FIELD_ROLES)[number];

export const isFieldRole = (role: string | null | undefined): role is FieldRole =>
  (FIELD_ROLES as readonly string[]).includes(role ?? "");

/** A single roster entry per person. Never expose unrelated office roles to field lists. */
export function fieldPerson<T extends { role: string; extra_roles?: readonly string[] | null }>(user: T) {
  const { extra_roles, role, ...person } = user;
  const field_roles = Array.from(new Set([role, ...(extra_roles ?? [])].filter(isFieldRole)));
  return { ...person, role: field_roles[0], field_roles, primary_field: isFieldRole(role) };
}

/**
 * They see everything and change nothing: the Operations Head the whole company, a Branch Manager
 * one branch (owner, 2027-01-02). Their reads act as the Admin's (middlewares/auth.middleware.ts).
 */
export const OVERSEER_ROLES = ["OPERATIONS_HEAD", "BRANCH_MANAGER"] as const;
export const isOverseer = (role: string | null | undefined) => (OVERSEER_ROLES as readonly string[]).includes(role ?? "");

/** Who may read the petty cash book and the stock beside the person who keeps them (owner, 2027-01-02). */
export const BOOK_VIEWERS = ["ADMIN", "COST_CONTROL_MANAGER", "ACCOUNTS"] as const;

/** Who runs the work-allocation portal: staff, masters, and (from Phase C) jobs. */
export const ALLOCATION_MANAGER_ROLES = ["ADMIN", "OPERATION_MANAGER"] as const;

/**
 * Combined roles (D16): a person has a main `role` and may hold `extra_roles` as well. A request
 * acts in one role at a time (the one picked in the header switcher, see auth.middleware.ts), so
 * permission checks on `req.user.role` stay as they are. These helpers are for the other side:
 * finding the people who hold a role, for pick-lists, checks on a chosen person and notifications.
 */

/** Every role the person holds, main role first. */
export const rolesOf = (u: { role: string; extra_roles?: readonly string[] | null }): string[] => [
  u.role,
  ...(u.extra_roles ?? []).filter((r) => r !== u.role),
];

/** True when the person holds `role`, as their main role or an extra one. */
export const holdsRole = (u: { role: string; extra_roles?: readonly string[] | null }, role: string) =>
  rolesOf(u).includes(role);

/** A user filter for "holds this role", main or extra. */
export const withRole = (role: Role): Prisma.UserWhereInput => ({
  OR: [{ role }, { extra_roles: { has: role } }],
});

/** A user filter for "holds any of these roles", main or extra. */
export const withAnyRole = (roles: readonly Role[]): Prisma.UserWhereInput => ({
  OR: [{ role: { in: [...roles] } }, { extra_roles: { hasSome: [...roles] } }],
});

/**
 * The signed-in person as the browser sees them: `role` is the role they act in now,
 * `main_role` where they land at sign-in, `roles` every role they can switch to.
 */
export function sessionUserOf<T extends { role: string; extra_roles?: string[] | null }>(u: T, activeRole?: string | null) {
  const { extra_roles: _extra, ...rest } = u;
  const roles = rolesOf(u);
  const role = activeRole && roles.includes(activeRole) ? activeRole : u.role;
  return { ...rest, ...("is_super_admin" in u && role !== "ADMIN" ? { is_super_admin:false } : {}), role, main_role: u.role, roles };
}
