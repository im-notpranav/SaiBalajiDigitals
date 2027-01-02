import type { UserRole } from "@/lib/auth-store";

/**
 * What the menu's search box finds inside pages (owner, 2026-12-27): tabs, cards and "add" forms,
 * never orders or other records (owner, 2026-12-29).
 * An entry shows only to someone whose menu has its `page`, so a new page needs its own lines here
 * and nothing about roles, unless some of the people with that page cannot use the entry.
 */
export interface Feature {
  /** The menu item it is part of. */
  page: string;
  label: string;
  /** Added to the page's address, or a whole address when it starts with "/". */
  go: string;
  /** Other words people may type. */
  words?: string;
  superOnly?: boolean;
  /** Left out: everyone who has the page. */
  roles?: UserRole[];
}

const on = (page: string, rows: [label: string, go: string, words?: string, limit?: Pick<Feature, "superOnly" | "roles">][]): Feature[] =>
  rows.map(([label, go, words, limit]) => ({ page, label, go, words, ...limit }));

const SUPER = { superOnly: true };

const REPORTS: Record<string, [label: string, words?: string]> = {
  orders: ["Orders summary report"],
  pending: ["Pending orders (older) report", "not billed open"],
  outstanding: ["Outstanding (older) report", "unpaid bills ageing due"],
  money: ["Billing and collection report", "money billing invoice"],
  turnover: ["Turnover report", "sales revenue"],
  csm: ["Orders by CSM report", "csms"],
  production: ["Production work report"],
  printing: ["Printing line by line report", "operator sft"],
  wastage: ["Printing wastage report", "reprint sample"],
  loss: ["Loss (older) report"],
  delay: ["Delay report", "late stage"],
  allocation: ["Field work report", "allocation vehicle paster"],
  payments: ["Payment requests report", "expenses"],
  masters: ["Master Library usage report"],
  system: ["System report"],
};
const reports = (page: string, tabs: string[]) => on(page, tabs.map((t) => [REPORTS[t]![0], `?tab=${t}`, REPORTS[t]![1]]));

const rateCards = (page: string) =>
  on(page, [
    ["Current rates", "?view=current", "price"],
    ["Rate cards waiting", "?view=waiting", "approve approval", { roles: ["ADMIN", "CSM"] }],
    ["Rate changes", "?view=changes"],
    ["Rate history", "?view=history", "old"],
  ]);

const FEATURES: Feature[] = [
  ...on("/admin/master-library", [
    ["Clients", "?tab=clients", "customer company"],
    ["Media", "?tab=media", "line item material hsn sac minimum rate per piece unit correct wrong"],
    ["Client rate cards", "?tab=rate-cards", "price agreed rate per client"],
    ["Locations", "?tab=locations", "area base city store place"],
    ["Name requests", "?tab=requests", "approve"],
    ["Duplicate names", "?tab=duplicates", "merge"],
    ["Permission", "?tab=permission", "approver rights access"],
    ["Users", "?tab=users", "staff employee login password role account"],
    ["Client logins", "?tab=client-logins", "customer portal password account"],
    ["Field staff", "?tab=field-staff", "paster helper driver employee"],
    ["CSM codes", "?tab=csm-codes"],
    ["CSM target setup", "?tab=csm-targets", "salary target incentive multiplier import earlier months excel", SUPER],
    ["Vehicles", "?tab=vehicles", "driver van car auto registration number plate"],
    ["Credit cards", "?tab=cards", "fuel petrol diesel bank card"],
    ["Machines", "?tab=machines", "printer operator"],
    ["Banks", "?tab=banks", "account balance ifsc"],
    ["Holiday List", "?tab=holidays", "public day off leave festival sunday add upload excel"],
    ["Bulk import", "?tab=import", "upload excel sheet orders", SUPER],
    ["Add client", "?tab=clients&add=client", "new create", SUPER],
    ["Add line item", "?tab=media&add=media", "new create media material", SUPER],
    ["Add location", "?tab=locations&add=location", "new create area", SUPER],
    ["Add user", "?tab=users&add=user", "new create staff employee login", SUPER],
    ["Add client login", "?tab=client-logins&add=client-login", "new create customer portal"],
    ["Add field staff", "?tab=field-staff&add=field-staff", "new create paster helper driver", SUPER],
    ["Add CSM code", "?tab=csm-codes&add=csm-code", "new create"],
    ["Add vehicle", "?tab=vehicles&add=vehicle", "new create driver van"],
    ["Add credit card", "?tab=cards&add=fuel-card", "new create fuel bank"],
    ["Add bank", "?tab=banks&add=bank", "new create account"],
  ]),
  ...on("/admin/masters", [
    ["CSM codes", "?tab=csm-codes"],
    ["Areas", "?tab=areas", "location base city"],
    ["Vehicles", "?tab=vehicles", "driver van car auto registration number plate credit card fuel"],
    ["Add CSM code", "?tab=csm-codes&add=csm-code", "new create"],
    ["Add vehicle", "?tab=vehicles&add=vehicle", "new create driver van"],
  ]),
  ...on("/admin/approvals", [
    ["Change requests to approve", "?tab=change_requests", "edit amount remark"],
    ["Order blocks to approve", "?tab=order_blocks", "hold"],
    ["Client access to approve", "?tab=client_access", "borrow"],
    ["Rate cards to approve", "?tab=rate_cards", "price"],
    ["Names to approve", "?tab=names", "client media location"],
    ["Locations to confirm", "?tab=locations", "base city"],
    ["Orders to close short", "?tab=close_short", "closing"],
    ["Lump-sum orders to approve", "?tab=lump_sums"],
    ["Payments to approve", "?tab=payments", "expense"],
    ["Credit notes to approve", "?tab=credit_notes", "bill lower rebill"],
    ["Other approvals", "?tab=other", "csm leave visit no uniform dress"],
    ["Low rates to approve", "?tab=low_rates", "below allowed price"],
    ["Chat groups to approve", "?tab=chat_groups"],
    ["Client payments to approve", "?tab=client_payments", "csm entered money received claim"],
    ["Leave to approve", "?tab=leave", "holiday absent field staff"],
    ["My Requests", "?view=requests", "sent asked status"],
  ]).map((f) => ({ ...f, roles: ["ADMIN" as const] })),
  // The Operations Head has the list to read, not to decide.
  ...on("/admin/approvals", [["Change requests", "/admin/change-requests", "edit amount remark", { roles: ["OPERATIONS_HEAD"] }]]),
  ...on("/admin/approvals", [["Approval history", "?view=history", "who approved rejected decided old"]]),
  ...on("/my-approvals", [["My Requests", "?view=requests", "sent asked status approved rejected"]]),
  ...on("/profile", [["Customise Menu", "?menu=1", "favourite star order arrange move reset"]]),
  ...on("/admin/reports", [
    ["Order Register", "?report=orders", "all orders report status completed free of cost warranty", { roles: ["ADMIN", "OPERATIONS_HEAD", "BRANCH_MANAGER"] }],
    ["Pending Orders", "?report=unbilled", "unbilled work not billed ready to bill report ageing csm", { roles: ["ADMIN", "OPERATIONS_HEAD", "BRANCH_MANAGER"] }],
    ["Outstanding", "?report=receivables", "receivables dashboard overdue unpaid due collect ageing report", { roles: ["ADMIN", "OPERATIONS_HEAD", "BRANCH_MANAGER"] }],
    ["Tax Invoice report", "?report=taxinvoices", "bills invoice register po grn 2nd copy payment accountant", { roles: ["ADMIN", "OPERATIONS_HEAD", "BRANCH_MANAGER"] }],
    ["Pending 2nd Invoice & GRN", "?report=papers", "signed copy goods receipt note ageing 15 days csm", { roles: ["ADMIN", "OPERATIONS_HEAD", "BRANCH_MANAGER"] }],
    ["Closed Orders", "?report=closed", "closed register completed orders report reprint free", { roles: ["ADMIN", "OPERATIONS_HEAD", "BRANCH_MANAGER"] }],
    ["Loss Orders", "?report=loss", "free of cost foc reprint warranty sample report", { roles: ["ADMIN", "OPERATIONS_HEAD", "BRANCH_MANAGER"] }],
    ["Expenses", "?report=expenses", "payments paid audit bank balance report", { roles: ["ADMIN", "OPERATIONS_HEAD", "BRANCH_MANAGER"] }],
    ["Printing", "?report=printing", "printed sft operator machine media report", { roles: ["ADMIN", "OPERATIONS_HEAD", "BRANCH_MANAGER"] }],
    ["CSM Targets report", "?report=targets", "incentive achieved reached quarter top 10 clients", { roles: ["ADMIN", "OPERATIONS_HEAD", "BRANCH_MANAGER"] }],
    ["CSM Monthly Review", "?report=review", "meeting outstanding wastage 2nd copy grn active inactive clients", { roles: ["ADMIN", "OPERATIONS_HEAD", "BRANCH_MANAGER"] }],
    ["Attendance Register", "?report=attendance", "present absent leave month report", { roles: ["ADMIN", "BRANCH_MANAGER"] }],
    ["Profit & Loss", "?report=profit", "margin income expenses p&l", SUPER],
    ["Production costs", "?report=costs", "making cost rate salary rent monthly", SUPER],
  ]),
  ...reports("/admin/reports", ["orders", "pending", "outstanding", "money", "turnover", "csm", "production", "printing", "wastage", "loss", "delay", "allocation", "payments", "masters"]),
  // About the whole company, so not for a Branch Manager.
  ...reports("/admin/reports", ["system"]).map((f) => ({ ...f, roles: ["ADMIN" as const, "OPERATIONS_HEAD" as const, "OPERATION_MANAGER" as const] })),
  ...reports("/accountant/reports", ["money", "turnover", "payments"]),
  ...on("/accountant/reports", [
    ["Tax Invoice report", "?report=taxinvoices", "bills invoice register po grn 2nd copy payment"],
    ["Pending 2nd Invoice & GRN", "?report=papers", "signed copy goods receipt note ageing 15 days csm"],
  ]),
  ...reports("/prod-manager/reports", ["printing", "production"]),
  ...reports("/cost-control/reports", ["payments"]),
  ...reports("/production/report", ["printing"]),
  ...rateCards("/admin/rate-cards"),
  ...rateCards("/employee/rate-cards"),
  ...on("/admin/quotations", [["New quotation", "/admin/quotations/new", "add create estimate", { roles: ["ADMIN"] }]]),
  ...on("/employee/quotations", [["New quotation", "/employee/quotations/new", "add create estimate"]]),
  ...on("/admin/leads", [["Add lead", "?add=lead", "new create enquiry", { roles: ["ADMIN"] }]]),
  ...on("/telecaller/leads", [["Add lead", "?add=lead", "new create enquiry"]]),
  ...on("/admin/lump-sum", [["New lump-sum order", "?add=lump-sum", "add create", { roles: ["ADMIN"] }]]),
  ...on("/employee/lump-sum", [["Ask for a lump-sum order", "?add=lump-sum", "new add create"]]),
  ...on("/admin/jobs", [["New field job", "?add=job", "add create assign work custom", { roles: ["ADMIN", "OPERATION_MANAGER"] }]]),
  ...on("/admin/leave", [["Record leave", "?add=leave", "new add holiday absent", { roles: ["ADMIN", "OPERATION_MANAGER"] }]]),
  ...on("/admin/attendance", [["Attendance today", "?tab=today", "daily absent list present leave excel download day report late"], ["Attendance month", "?tab=month", "monthly report register csm overtime ot hours half day absent excel"], ["Attendance to fix", "?tab=fix", "missing punch missed logout correction request unknown number"], ["Office machines", "?tab=machine", "biomax biometric face finger punch match employees setup"], ["Phone logins", "?tab=phone", "field staff login logout photo place"]]),
  ...on("/cost-control/attendance", [["Attendance today", "?tab=today", "daily absent list present leave excel download day report late"], ["Attendance month", "?tab=month", "monthly report register csm overtime ot hours half day absent excel"], ["Attendance to fix", "?tab=fix", "missing punch missed logout correction request unknown number"], ["Office machines", "?tab=machine", "biomax biometric face finger punch match employees setup"], ["Phone logins", "?tab=phone", "field staff login logout photo place"], ["Approved overtime", "?tab=overtime", "ot hours extra"]]),
  ...on("/my-attendance", [["Ask for leave", "", "holiday absent correction punch time full day"]]),
  ...on("/employee/payments", [["New payment request", "?add=payment", "add create expense money"]]),
  ...on("/field/payments", [["New payment request", "?add=payment", "add create expense money"]]),
  ...on("/admin/whatsapp", [
    ["WhatsApp delivery log", "?tab=log", "messages sent failed"],
    ["WhatsApp templates", "?tab=templates", "message text"],
    ["WhatsApp people", "?tab=people", "numbers phone"],
  ]),
  ...on("/admin/emails", [["Email log", "", "mail sent failed delivery invoice quotation client"]]),
  ...on("/admin/settings", [
    ["Approval alerts", "?focus=approval-alerts", "notification email"],
    ["Order number sequence", "?focus=order-numbers", "series next number lock"],
    ["Payment request overdue limit", "?focus=payment-overdue", "days"],
    ["Admin review limit for payments", "?focus=payment-review", "threshold amount"],
    ["Attendance timing", "?focus=attendance-timing", "office hours late shift own timing login logout"],
    ["Live location time", "?focus=tracking", "tracking minutes gps interval"],
    ["CSM incentive slabs", "?focus=incentive-slabs", "target rate percent"],
    ["Stage delay limits", "?focus=delay-limits", "days late"],
    ["GS-WAS sheet link", "?focus=sheet-link", "google sheets"],
    ["Recce copy email", "?focus=recce-email"],
    ["Recce contacts", "?focus=recce-contacts", "social phone address"],
    ["Recce for house clients", "?focus=recce-house"],
    ["Quotation text", "?focus=quotation-text", "terms validity"],
    ["Client request and complaint limits", "?focus=ticket-limits", "repair service late hours"],
    ["Lead settings", "?focus=lead-settings", "enquiry follow up"],
    ["Financial year archive", "?focus=fy-archive", "backup restore delete old zip", SUPER],
  ]),
  ...on("/employee/targets", [["My monthly review", "?view=review", "outstanding wastage 2nd copy grn"], ["My tax invoices", "?view=taxinvoices", "bills invoice report po payment"], ["My pending 2nd invoices & GRN", "?view=papers", "signed copy goods receipt note ageing"]]),
  ...on("/accountant/billing", [
    ["Bills requested", "?view=open", "invoice"],
    ["Bills not requested", "?view=unasked", "invoice remind csm"],
    ["Bills done", "?view=done", "invoice"],
  ]),
  ...on("/accountant/bills", [
    ["Bills to collect", "?view=collect", "unpaid invoice"],
    ["Overdue bills", "?view=overdue", "late invoice"],
    ["Paid bills", "?view=paid", "invoice"],
    ["All bills", "?view=all", "invoice"],
  ]),
  ...on("/accountant/payments", [
    ["Not paid orders", "?state=none"],
    ["Part paid orders", "?state=part"],
    ["Advance held", "?state=advance"],
    ["Orders paid in full", "?state=paid"],
  ]),
  ...on("/employee/bill-requests", [
    ["Bills to request", "?view=ask", "invoice"],
    ["Bills with Accounts", "?view=open", "invoice waiting"],
    ["Bills done", "?view=done", "invoice"],
  ]),
  ...on("/petty/dashboard", [
    ["Give Petty Cash", "?add=give", "spent expense lunch travel porter"],
    ["Receive Petty Cash", "?add=receive", "money in counter"],
    ["Petty Cash Payments", "?tab=payments", "report excel spent"],
    ["Petty Cash Received", "?tab=received", "report excel returned"],
    ["Petty Cash Days", "?tab=days", "close day count cash"],
  ]),
  ...on("/petty-cash", [
    ["Petty Cash To Settle", "", "not settled expense"],
    ["Petty Cash Payments", "?tab=payments", "report excel spent lunch travel"],
    ["Petty Cash Received", "?tab=received", "report excel returned"],
    ["Petty Cash Days", "?tab=days", "closed count cash difference"],
  ]),
  ...on("/inventory/dashboard", [
    ["Add Stock Item", "?add=item", "new material led pipe smps"],
    ["Low Stock", "?show=low", "finished less running out reorder"],
    ["Stock In And Out", "?tab=moves", "history given returned inward outward"],
  ]),
  ...on("/inventory/give", [["Take Back Material", "?add=return", "return unused outward"]]),
  ...on("/inventory/purchases", [
    ["Add Purchase Bill", "?add=bill", "new supplier inward invoice"],
    ["Purchase Bills Not Paid", "?paid=unpaid", "supplier due pending"],
  ]),
  ...on("/stock", [
    ["Low Stock", "?show=low", "finished less running out inventory"],
    ["Stock Items With No Cost", "?show=uncosted", "cost rate price inventory", { roles: ["ADMIN"] }],
    ["Stock In And Out", "?tab=moves", "history given returned inward outward"],
    ["Purchase Register", "?tab=purchases", "supplier bill gst2 inward paid"],
    ["Purchase Bills Not Paid", "?tab=purchases&paid=unpaid", "supplier due pending"],
  ]),
  ...on("/payroll", [
    ["Employees and salaries", "?tab=people", "set salary joining date machine number overtime rate"],
    ["Salary advances", "?tab=advances", "approve pay request"],
    ["Loans", "?tab=people", "owed amount cut borrow"],
    ["Payslips", "?tab=month", "download pdf month salary sheet"],
    ["Payroll settings", "?tab=settings", "overtime rate casual leave loan cut"],
  ]),
  ...on("/my-pay", [["Ask for an advance", "?add=advance", "salary early money"], ["My payslips", "", "salary download pdf"]]),
  ...on("/chat", [["New chat group", "?new=group", "add create message team"], ["New message", "?new=message", "chat person"]]),
  ...on("/cost-control/cards", [["Add credit card", "?add=fuel-card", "new create fuel bank petrol diesel vehicle"]]),
  ...on("/cost-control/banks", [["Request a bank", "?add=bank", "new add account"]]),
];

export interface NavMatch {
  key: string;
  label: string;
  /** Said under the label: the page it is in. */
  under: string;
  href: string;
}

const termsOf = (q: string) => q.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** Tabs and actions that match, best first: a label starting with what was typed, then the rest. */
export function matchFeatures(q: string, pages: ReadonlyMap<string, string>, role: UserRole, isSuper: boolean): NavMatch[] {
  const terms = termsOf(q);
  if (!terms.length) return [];
  const typed = terms.join(" ");
  const rank = (label: string) => (label.startsWith(typed) ? 0 : terms.every((t) => label.includes(t)) ? 1 : 2);
  return FEATURES.filter((f) => {
    const page = pages.get(f.page);
    if (page === undefined || (f.superOnly && !isSuper) || (f.roles && !f.roles.includes(role))) return false;
    const own = `${f.label} ${f.words ?? ""}`.toLowerCase();
    const all = `${own} ${page.toLowerCase()}`;
    // The page's name alone finds the page, not everything inside it.
    return terms.every((t) => all.includes(t)) && terms.some((t) => own.includes(t));
  })
    .map((f) => ({ f, r: rank(f.label.toLowerCase()) }))
    .sort((a, b) => a.r - b.r)
    .slice(0, 10)
    .map(({ f }) => ({ key: `${f.page} ${f.label}`, label: f.label, under: pages.get(f.page)!, href: f.go.startsWith("/") ? f.go : f.page + f.go }));
}
