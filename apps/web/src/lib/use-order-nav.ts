import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { Notification } from "@sb-oms/shared-types";
import { fetchMyNotifications, markNotificationRead } from "@/api/notifications";
import { FIELD_ROLES, isOverseer, roleHome, useAuth, type UserRole } from "@/lib/auth-store";

/** This person's page listing all their notifications. Every role's sits beside their home page. */
export const notificationsPath = (role: UserRole) =>
  roleHome[role].replace(/\/[^/]+$/, "/notifications");

/** The order page each role can open, if any. */
export function orderPage(role: UserRole, orderId: string): string | null {
  if (role === "CSM") return `/employee/orders/${orderId}`;
  if (role === "ADMIN" || role === "OPERATION_MANAGER" || isOverseer(role))
    return `/admin/orders/${orderId}`;
  if (role === "DESIGNER") return `/designer/orders/${orderId}`;
  if (role === "PRODUCTION") return `/production/orders/${orderId}`;
  if (role === "ACCOUNTS") return `/accountant/billing/${orderId}`;
  if (role === "PRODUCTION_MANAGER") return `/prod-manager/assign?order=${orderId}`;
  if (role === "CLIENT") return `/client/orders?open=${orderId}`;
  return null;
}

/** Each role's payment requests page. */
export function paymentsPage(role: UserRole): string | null {
  if (role === "CSM") return "/employee/payments";
  if (FIELD_ROLES.includes(role)) return "/field/payments";
  if (role === "ADMIN" || isOverseer(role)) return "/admin/payments";
  if (role === "COST_CONTROL_MANAGER") return "/cost-control/dashboard";
  // The Production Manager approves general expenses only.
  if (role === "OPERATION_MANAGER") return "/admin/general-expenses";
  return null;
}

/**
 * Where a link leads for someone in this role; their home page when it means nothing to them.
 * Links are the WhatsApp "Open in app" form (/go/pr/28, /go/job/12/30 for job 12 on order 30,
 * /go/order/30) and what a notification stores: also "payments", "leave", "overtime" and
 * "library/requests". One link can reach many people, so the page is worked out per role.
 * Also (2026-12-20): "review/<source>/<id>" (one waiting request), "reviews" (the queue),
 * "rates/waiting/<client>", "rates/card/<client>", "rates/changes" (the admin's daily summary), and older notifications that stored a
 * page path ("/admin/rate-cards").
 * A last number names one item in a list ("leave/12"): ?focus=12 scrolls to it and opens it
 * (components/notifications/FocusTarget.tsx). "review/order/30" is what waits on one order.
 */
export function destinationFor(role: UserRole, link: string): string {
  if (link.startsWith("/")) return pathFor(role, link);
  const [kind, a, b] = link.split("/");
  const id = (s?: string) => (s && /^\d+$/.test(s) ? s : null);
  const focus = (v?: string, join = "?") => (id(v) ? `${join}focus=${v}` : "");
  const isField = FIELD_ROLES.includes(role);
  const isManager = role === "ADMIN" || role === "OPERATION_MANAGER" || isOverseer(role);
  const isAdminView = role === "ADMIN" || isOverseer(role);

  // A request for someone who may approve it (owner, 2026-12-27): their own page. An Admin who is
  // also an approver gets the Admin's screen for it.
  if (kind === "approvals") {
    if (role === "CLIENT") return roleHome[role];
    if (role !== "ADMIN") return a && id(b) ? `/my-approvals?open=${a}/${b}` : "/my-approvals";
    if ((a === "change" || a === "adjustment" || a === "line_remark") && id(b)) return `/admin/change-requests/${a}/${b}`;
    if (a === "name") return `/admin/master-library?tab=requests${focus(b, "&")}`;
    if (a === "payment" && id(b)) return `/admin/payments?open=${b}`;
    const tab = { rate_card: "rate_cards", order_block: "order_blocks", client_access: "client_access", close_short: "close_short", lump_sum: "lump_sums", low_rate: "low_rates", credit_note: "credit_notes", credit_notes: "credit_notes", csm_day: "other", csm_leave: "other", other: "other" }[a ?? ""];
    // "day-12" and "leave-7" name one request among the other approvals.
    const one = a === "csm_day" ? `day-${b}` : a === "csm_leave" ? `leave-${b}` : a === "other" || tab === "credit_notes" ? b : null;
    return tab ? `/admin/approvals?tab=${tab}${one && /^(day-|leave-|att-)?\d+$/.test(one) ? `&focus=${one}` : ""}` : "/admin/approvals";
  }
  // A CSM's request waiting for the admin: that request's compare page.
  if (
    kind === "review" &&
    isAdminView &&
    (a === "change" || a === "adjustment" || a === "line_remark") &&
    id(b)
  ) {
    return `/admin/change-requests/${a}/${b}`;
  }
  if (kind === "review" && a === "order" && id(b) && isAdminView) return `/admin/approvals?tab=change_requests&order=${b}`;
  if ((kind === "review" || kind === "reviews") && isAdminView) return "/admin/approvals?tab=change_requests";
  // Their own request, sent back to correct and send again (owner, 2027-01-01).
  if (kind === "sent-back" && role !== "CLIENT")
    return `${role === "ADMIN" ? "/admin/approvals" : "/my-approvals"}?view=requests${id(a) ? `&return=${a}` : ""}`;
  // Rate cards: the admin's waiting list for that client; the CSM's card for that client.
  if (kind === "rates") {
    // The client's name may itself hold a "/" once decoded, so take the rest of the link.
    const rest = link.split("/").slice(2).join("/");
    const client = rest ? `&client=${encodeURIComponent(safeDecode(rest))}` : "";
    if (isAdminView && a === "low") return "/admin/approvals?tab=low_rates";
    if (isAdminView)
      return `/admin/rate-cards?view=${a === "card" ? "current" : a === "changes" ? "changes" : "waiting"}${client}`;
    if (role === "CSM") return `/employee/rate-cards?view=current${client}`;
  }

  if (kind === "pr" && id(a)) {
    const page = paymentsPage(role);
    if (page) return `${page}?open=${a}`;
  }
  if (kind === "payments") {
    const page = paymentsPage(role);
    if (page) return a === "overdue" && !isField && role !== "CSM" ? `${page}?overdue=1` : page;
  }
  if (kind === "job" && id(a)) {
    if (isField) return `/field/dashboard${focus(a)}`;
    if (isManager) return `/admin/jobs${focus(a)}`;
    const page = id(b) && orderPage(role, b!);
    if (page) return page;
    if (role === "CSM") return `/employee/jobs${focus(a)}`;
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
  // Leads (owner, 2026-12-27): each portal has its own copy of the page.
  if (kind === "lead") {
    const page = role === "TELECALLER" ? "/telecaller/leads" : role === "CSM" ? "/employee/leads" : isAdminView ? "/admin/leads" : null;
    if (page) return id(a) ? `${page}/${a}` : page;
  }
  // An email of a quotation that did not go (2026-12-30).
  if (kind === "quotation" && id(a)) {
    if (isAdminView) return `/admin/quotations/${a}`;
    if (role === "CSM") return `/employee/quotations/${a}`;
  }
  // Client requests and complaints (owner, 2026-12-27): the client's own page, or our side's.
  if (kind === "request" || kind === "complaint") {
    const page = role === "CLIENT" ? `/client/${kind}s` : kind === "complaint" ? (role === "ADMIN" ? "/admin/complaints" : null) : role === "CSM" ? "/employee/client-requests" : isAdminView ? "/admin/client-requests" : null;
    if (page) return id(a) ? `${page}/${a}` : page;
  }
  // A client's statement of unpaid bills (owner, 2026-12-30).
  if (kind === "my-bills" && role === "CLIENT") return "/client/payments";
  // Chat (owner, 2026-12-27): one page for every role, a client's too (2026-12-31); a group waiting is the Admin's.
  if (kind === "chat-groups" && role === "ADMIN") return "/admin/approvals?tab=chat_groups";
  if ((kind === "chat" || kind === "chat-groups")) return id(a) ? `/chat?room=${a}${id(b) ? `&msg=${b}` : ""}` : "/chat";
  // A reminder set on a manual job (2026-12-25).
  if (kind === "daysheet") return "/day-sheet";
  if (kind === "leave") {
    if (isManager) return `/admin/leave${focus(a)}`;
    if (isField) return `/field/leave${focus(a)}`;
  }
  if (kind === "overtime") {
    if (isManager) return `/admin/overtime${focus(a)}`;
    if (isField) return id(a) ? `/field/leave?focus=ot${a}` : "/field/leave";
    // Office staff and CSMs work it out of their punches, and see it on their own calendar.
    return role === "CSM" ? "/employee/attendance" : "/my-attendance";
  }
  // A custom job asked for, or refused (2026-12-27).
  if (kind === "custom-jobs") {
    if (isManager) return `/admin/jobs${focus(a)}`;
    if (isField) return "/field/dashboard";
  }
  // The Master Library is the Admin's alone; the Production Manager does not open it (D2).
  if (kind === "library" && role === "ADMIN") return `/admin/master-library?tab=requests${focus(b, "&")}`;
  // A name decided: the one who asked was filling in an order.
  if (kind === "library" && role === "CSM") return "/employee/new-order";
  if (kind === "lump-sum") {
    if (isAdminView) return `/admin/lump-sum${focus(a)}`;
    if (role === "CSM") return `/employee/lump-sum${focus(a)}`;
  }
  // A CSM asking for one order on a client on hold.
  if (kind === "holds" && isAdminView) return `/admin/order-blocks${focus(a)}`;
  // Bills Accounts has waited on too long.
  if (kind === "bills-overdue" && isManager) return "/admin/overdue-bills";
  // Recces (owner, 2026-12-12): the paster's own list, or the office list.
  if (kind === "recces") {
    if (role === "PASTER" || role === "HELPER") return `/field/recce${focus(a)}`;
    if (role === "CSM") return `/employee/recces${focus(a)}`;
    if (role === "ADMIN" || isOverseer(role)) return `/admin/recces${focus(a)}`;
  }
  // An installation on a recce (owner, 2026-12-27): its own page in the field, opened in the office list.
  if (kind === "installs") {
    if (role === "PASTER" || role === "HELPER") return id(a) ? `/field/installations/${a}` : "/field/installations";
    if (role === "CSM") return `/employee/installations${id(a) ? `?open=${a}` : ""}`;
    if (isAdminView) return `/admin/installations${id(a) ? `?open=${a}` : ""}`;
  }
  // A bank waiting for the Admin, or decided (2026-12-22).
  if (kind === "banks") {
    if (role === "ADMIN") return `/admin/master-library?tab=banks${focus(a, "&")}`;
    if (role === "COST_CONTROL_MANAGER") return `/cost-control/banks${focus(a)}`;
  }
  // An upload waiting for a name, or ready to create (2026-12-22).
  if (kind === "drafts") {
    if (role === "CSM") return `/employee/drafts${focus(a)}`;
    if (role === "ADMIN") return `/admin/drafts${focus(a)}`;
  }
  // The office's attendance page: To Fix, the machines, a day ("today/2027-01-04"), or a person's
  // month ("u12/2027-01-04"). Anyone else gets their own calendar.
  if (kind === "attendance" && (role === "COST_CONTROL_MANAGER" || isManager)) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(b ?? "") ? b : null;
    const at = a === "fix" || a === "machine" ? `?tab=${a}` : a === "today" && date ? `?tab=today&day=${date}` : date ? `?tab=month&who=${a}&day=${date}` : "";
    return `${role === "COST_CONTROL_MANAGER" ? "/cost-control" : "/admin"}/attendance${at}`;
  }
  // A person's own day to correct ("my-attendance/2027-01-04"), or their request ("my-attendance/12").
  if ((kind === "attendance" || kind === "my-attendance") && role !== "CLIENT")
    return `${isField ? "/field/attendance" : role === "CSM" ? "/employee/attendance" : "/my-attendance"}${id(a) ? `?focus=att-${a}` : /^\d{4}-\d{2}-\d{2}$/.test(a ?? "") ? `?day=${a}` : ""}`;
  // A fuel refill with low mileage, and its month (2026-12-28).
  if (kind === "fuel") {
    if (isManager) return `/admin/fuel${focus(a)}${id(a) && /^\d{4}-\d{2}$/.test(b ?? "") ? `&month=${b}` : ""}`;
    if (role === "DRIVER") return `/field/fuel${focus(a)}`;
  }
  // A bill the CSM asked for, or a reminder to ask for some (2026-12-24).
  if (kind === "bill-requests") {
    if (role === "CSM") return `/employee/bill-requests${focus(b)}`;
    if (role === "ACCOUNTS") return `/accountant/billing?view=${a === "done" ? "done" : "open"}${focus(b, "&")}`;
  }
  // A client payment a CSM entered, for Accounts to check (2026-12-29).
  if (kind === "payment-claims" && role === "ACCOUNTS") return `/accountant/payments?view=claims${focus(a, "&")}`;
  // Credit notes, targets, and a CSM's own days and leave (owner, 2026-12-30).
  if (kind === "credit-notes") {
    if (role === "ACCOUNTS") return `/accountant/credit-notes${focus(a)}`;
    if (role === "ADMIN") return `/admin/approvals?tab=credit_notes${focus(a, "&")}`;
  }
  if (kind === "targets") {
    const month = /^\d{4}-\d{2}$/.test(a ?? "") ? `?month=${a}` : "";
    if (role === "CSM") return `/employee/targets${month}`;
    if (isAdminView) return `/admin/targets${month}`;
  }
  if (kind === "my-days" && role === "CSM") return `/employee/attendance${id(a) ? `?focus=day-${a}` : ""}`;
  if (kind === "csm-leave") {
    if (role === "CSM") return `/employee/leave${focus(a)}`;
    if (role === "ADMIN") return `/admin/approvals?tab=other${id(a) ? `&focus=leave-${a}` : ""}`;
  }
  // A new client or cash customer, opened at their orders (2026-12-31).
  if (kind === "client-orders" && isAdminView) return `/admin/client-orders${/^[co]\d+$/.test(a ?? "") ? `?who=${a}` : ""}`;
  if (kind === "csm-attendance" && isAdminView) return "/admin/attendance?tab=month";
  if (kind === "csm-attendance" && role === "COST_CONTROL_MANAGER") return "/cost-control/attendance?tab=month";
  // A CSM's ask to borrow a client for one order (2026-12-20).
  if (kind === "client-access") {
    if (role === "CSM") return `/employee/client-access${focus(a)}`;
    if (isAdminView) return `/admin/approvals?tab=client_access${focus(a, "&")}`;
  }
  // An item at its low mark (owner, 2027-01-02).
  if (kind === "stock") {
    if (role === "INVENTORY_EXECUTIVE") return "/inventory/dashboard?show=low";
    if (role === "ADMIN" || role === "COST_CONTROL_MANAGER" || role === "ACCOUNTS") return "/stock?show=low";
  }
  // Payroll (owner, 2026-12-30): the month, one person in it, an advance, or their own pay.
  if (kind === "my-pay" && role !== "CLIENT") return "/my-pay";
  if (role === "ADMIN" || role === "COST_CONTROL_MANAGER" || role === "ACCOUNTS") {
    if (kind === "payroll") return /^\d{4}-\d{2}$/.test(a ?? "") ? `/payroll?month=${a}${id(b) ? `&open=${b}` : ""}` : "/payroll";
    if (kind === "salary-advances") return `/payroll?tab=advances${focus(a, "&")}`;
  }
  // A push alert with nowhere more particular to go opens the person's notifications.
  if (kind === "notifications") return notificationsPath(role);
  return roleHome[role];
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** A page path stored by older notifications: opened when it is in this person's portal. */
function pathFor(role: UserRole, path: string): string {
  const [pathname] = path.split("?");
  if (pathname === "/admin/rate-cards" && (role === "ADMIN" || isOverseer(role)))
    return "/admin/rate-cards?view=waiting";
  if (pathname === "/employee/rate-cards" && role === "CSM")
    return "/employee/rate-cards?view=current";
  const portal = roleHome[role].split("/")[1];
  return path.split("/")[1] === portal ? path : roleHome[role];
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

/** Opened from a push alert: the newest unread notification with that link is read. */
export async function readFromAlert(link: string) {
  const n = (await fetchMyNotifications()).find((x) => !x.read && linkOf(x) === link);
  if (n) await markNotificationRead(n.id);
}

/** The link a notification carries; older ones name only an order, or nothing but a title. */
const linkOf = (n: Pick<Notification, "link" | "order_id"> & { title?: string }) =>
  n.link ??
  (n.order_id
    ? `order/${n.order_id}`
    : (LEGACY_TITLES.find(([re]) => re.test(n.title ?? ""))?.[1] ?? null));

/** Where clicking a notification goes for this person, or null when it leads nowhere. */
export function notificationHref(
  role: UserRole | undefined,
  n: Pick<Notification, "link" | "order_id" | "title">,
): string | null {
  const link = linkOf(n);
  if (!role || !link) return null;
  const href = destinationFor(role, link);
  // A link this role cannot use (an admin's review, say) still opens the order it is about.
  if (href === roleHome[role] && n.order_id && !link.startsWith("order/"))
    return destinationFor(role, `order/${n.order_id}`);
  return href;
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
  if (kind === "lead") return "Open lead →";
  if (kind === "request") return "Open request →";
  if (kind === "complaint") return "Open complaint →";
  if (kind === "payments") return "Open payment requests →";
  if (kind === "job" || kind === "jobs" || kind === "custom-jobs")
    return href.includes("/orders") ? "View order →" : "Open jobs →";
  if (kind === "my-bills") return "Open payments →";
  if (kind === "leave") return "Open leave →";
  if (kind === "stock") return "Open stock →";
  if (kind === "credit-notes") return "Open credit notes →";
  if (kind === "targets") return "Open targets →";
  if (kind === "my-days" || kind === "csm-attendance" || kind === "attendance" || kind === "my-attendance") return "Open attendance →";
  if (kind === "csm-leave") return "Open leave →";
  if (kind === "chat") return "Open chat →";
  if (kind === "chat-groups") return "Review request →";
  if (kind === "overtime") return "Open overtime →";
  if (kind === "library") return href.includes("/new-order") ? "Open New Order →" : "Open requests →";
  if (kind === "client-access") return "Open client access →";
  if (kind === "sent-back") return "Correct it →";
  if (kind === "review")
    return href.includes("change-requests") || href.includes("change_requests") ? "Review request →" : "View order →";
  if (kind === "lump-sum") return "Open lump-sum →";
  if (kind === "holds") return "Open holds →";
  if (kind === "approvals") return "Review request →";
  if (kind === "reviews")
    return href.includes("change_requests") ? "Open requests →" : "View order →";
  if (kind === "rates")
    return href.includes("view=waiting")
      ? "Review rate card →"
      : href.includes("view=changes")
        ? "See rate changes →"
        : "Open rate card →";
  if (kind === "installs") return "Open installation →";
  if (kind === "recces" || href.includes("/recce")) return "Open Recce →";
  if (href.includes("/rate-cards")) return "Open rate card →";
  if (href.includes("/lump-sum")) return "Open lump-sum →";
  if (href.includes("/order-blocks")) return "Open holds →";
  return "Open →";
}

/** Opening a notification: it is marked read, then the page it is about opens. */
export function useOpenNotification() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  return (n: Notification) => {
    if (!n.read) {
      // Reads at once on screen; the page opens without waiting for the server.
      queryClient.setQueryData<Notification[]>(["notifications"], (list) => list?.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
      markNotificationRead(n.id)
        .catch(() => {})
        .finally(() => queryClient.invalidateQueries({ queryKey: ["notifications"] }));
    }
    const href = notificationHref(user?.role, n);
    if (href) navigate({ href });
  };
}
