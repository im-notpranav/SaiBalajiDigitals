import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { Notification } from "@sb-oms/shared-types";
import { markNotificationRead } from "@/api/notifications";
import { FIELD_ROLES, roleHome, useAuth, type UserRole } from "@/lib/auth-store";

/** This person's page listing all their notifications. Every role's sits beside their home page. */
export const notificationsPath = (role: UserRole) => roleHome[role].replace(/\/[^/]+$/, "/notifications");

/** The order page each role can open, if any. */
function orderPage(role: UserRole, orderId: string): string | null {
  if (role === "CSM") return `/employee/orders/${orderId}`;
  if (role === "ADMIN" || role === "OPERATION_MANAGER" || role === "OPERATIONS_HEAD") return `/admin/orders/${orderId}`;
  if (role === "PRODUCTION") return `/production/orders/${orderId}`;
  if (role === "ACCOUNTS") return `/accountant/billing/${orderId}`;
  if (role === "PRODUCTION_MANAGER") return `/prod-manager/assign?order=${orderId}`;
  return null;
}

/** Each role's payment requests page. */
function paymentsPage(role: UserRole): string | null {
  if (role === "CSM") return "/employee/payments";
  if (FIELD_ROLES.includes(role)) return "/field/payments";
  if (role === "ADMIN" || role === "OPERATIONS_HEAD") return "/admin/payments";
  if (role === "COST_CONTROL_MANAGER") return "/cost-control/dashboard";
  return null;
}

/**
 * Where a link leads for someone in this role; their home page when it means nothing to them.
 * Links are the WhatsApp "Open in app" form (/go/pr/28, /go/job/12/30 for job 12 on order 30,
 * /go/order/30) and what a notification stores: also "payments", "leave", "overtime" and
 * "library/requests". One link can reach many people, so the page is worked out per role.
 */
export function destinationFor(role: UserRole, link: string): string {
  const [kind, a, b] = link.split("/");
  const id = (s?: string) => (s && /^\d+$/.test(s) ? s : null);
  const isField = FIELD_ROLES.includes(role);
  const isManager = role === "ADMIN" || role === "OPERATION_MANAGER" || role === "OPERATIONS_HEAD";

  if (kind === "pr" && id(a)) {
    const page = paymentsPage(role);
    if (page) return `${page}?open=${a}`;
  }
  if (kind === "payments") {
    const page = paymentsPage(role);
    if (page) return page;
  }
  if (kind === "job" && id(a)) {
    if (isField) return "/field/dashboard";
    if (isManager) return "/admin/jobs";
    const page = id(b) && orderPage(role, b!);
    if (page) return page;
    if (role === "CSM") return "/employee/jobs";
  }
  if (kind === "jobs") {
    if (isField) return "/field/dashboard";
    if (isManager) return "/admin/jobs";
    if (role === "CSM") return "/employee/jobs";
  }
  if (kind === "order" && id(a)) {
    const page = orderPage(role, a!);
    if (page) return page;
  }
  if (kind === "leave") {
    if (isManager) return "/admin/leave";
    if (isField) return "/field/leave";
  }
  if (kind === "overtime") {
    if (isManager) return "/admin/overtime";
    if (isField) return "/field/leave";
  }
  // The Master Library is the Admin's alone; the Production Manager does not open it (D2).
  if (kind === "library" && role === "ADMIN") return "/admin/master-library?tab=requests";
  // Recces (owner, 2026-12-12): the paster's own list, or the office list.
  if (kind === "recces") {
    if (role === "PASTER") return "/field/recce";
    if (role === "CSM") return "/employee/recces";
    if (role === "ADMIN" || role === "OPERATIONS_HEAD") return "/admin/recces";
  }
  // A push alert with nowhere more particular to go opens the person's notifications.
  if (kind === "notifications") return notificationsPath(role);
  return roleHome[role];
}

/**
 * Where notifications sent before links were stored lead, by their title. Only for those: a
 * notification with a link, or about an order, never gets here.
 */
const LEGACY_TITLES: [RegExp, string][] = [
  [/^New name request/i, "library/requests"],
  [/^Leave\b/i, "leave"],
  [/^Overtime\b/i, "overtime"],
  [/^(New )?payment request|^Overdue payment requests/i, "payments"],
  [/\bjob\b|^Work details updated/i, "jobs"],
];

/** The link a notification carries; older ones name only an order, or nothing but a title. */
const linkOf = (n: Pick<Notification, "link" | "order_id"> & { title?: string }) =>
  n.link ??
  (n.order_id ? `order/${n.order_id}` : (LEGACY_TITLES.find(([re]) => re.test(n.title ?? ""))?.[1] ?? null));

/** Where clicking a notification goes for this person, or null when it leads nowhere. */
export function notificationHref(
  role: UserRole | undefined,
  n: Pick<Notification, "link" | "order_id" | "title">,
): string | null {
  const link = linkOf(n);
  return role && link ? destinationFor(role, link) : null;
}

/** The words on a notification's link, by what it opens. */
export function notificationLinkLabel(
  n: Pick<Notification, "link" | "order_id" | "title">,
  href: string,
  role?: UserRole,
): string {
  if (role && href === roleHome[role]) return "Open →";
  const kind = linkOf(n)?.split("/")[0];
  if (kind === "order") return "View order →";
  if (kind === "pr") return "Open request →";
  if (kind === "payments") return "Open payment requests →";
  if (kind === "job" || kind === "jobs") return href.includes("/orders") ? "View order →" : "Open jobs →";
  if (kind === "leave") return "Open leave →";
  if (kind === "overtime") return "Open overtime →";
  if (kind === "library") return "Open requests →";
  return "Open →";
}

/** Opening a notification: it is marked read, then the page it is about opens. */
export function useOpenNotification() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  return async (n: Notification) => {
    if (!n.read) {
      try {
        await markNotificationRead(n.id);
        queryClient.invalidateQueries({ queryKey: ["notifications"] });
      } catch {
        /* non-blocking — still navigate */
      }
    }
    const href = notificationHref(user?.role, n);
    if (href) navigate({ href });
  };
}
