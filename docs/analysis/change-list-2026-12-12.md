# Change list — 2026-12-12

Status: decided with the owner, nothing built yet. Labels follow the 2026-12-11 role review:
enum `OPERATION_MANAGER` is shown as **Production Manager**, `PRODUCTION_MANAGER` as
**Production Executive**.

## A. Production Manager: assign shortcuts and order location

- A1 Quick "Assign team" button on each order row. It opens the job form with the order, its
  stores and the area already filled in. Pages: Production Tracker (`/admin/tracker`), Daily
  Board, Weekly Grid.
- A2 No new grouping feature. The existing Route Plan stays as is.
- A3 The order dropdown (`OrderPicker` in `components/allocation/JobDialog.tsx`, used by Route
  Plan and the job form) shows area + district + BC/OBC on each row, e.g. `Kothrud, Pune · BC`.
  Today the second line shows only `N stores · status · creator`. This helps most for OBC jobs.
  Area comes from the same store-location rule Route Plan already uses (`areaOf`); the API
  `/work-jobs/order-options` should return it so the list does not need the area table.

## B. Financial year switch

- B1 The top bar badge (`TopHeader.tsx`, hardcoded `FY 2026-27` today) becomes a picker. It
  defaults to the current FY (1 April to 31 March).
- B2 Switching changes everything: orders, dashboards, reports, bills, payments, field jobs.
- B3 An order belongs to the FY of its order number: ORD25xxxx is FY 2025-26, ORD26xxxx is
  FY 2026-27. Bills, payments and jobs go by their own date.
- B4 Open orders from an old FY also show in the current FY lists, tagged e.g. `FY 25-26`,
  until they are closed. They still show in their own year.
- B5 Old years follow normal permissions. Staff can keep working on old orders. New orders
  always get the current year's number.
- B6 All office roles see the picker. Field staff (PASTER, HELPER, DRIVER) do not.

## C. New role: Operations Head (overseer)

- C1 New enum key (not `OPERATION_MANAGER`, which is the Production Manager). Label
  "Operations Head". Needs a DB migration for the enum value.
- C2 View only. No approve, reject, assign, edit or delete anywhere. Enforce on the API, not
  only by hiding buttons.
- C3 Sees all money, as Admin does.
- C4 Own overview dashboard with: order pipeline by stage plus stuck/late orders; money
  (billed vs collected, overdue, pending payment requests and payouts); field work today
  (teams out, jobs started/done/on hold, leave, overtime); approvals waiting with Admin, CCM and
  Accounts, with age. Each tile links into a read-only page.
- C5 May also: export and download (reports, Excel, bills, photos); add remarks on orders and
  jobs (no status change); receive copies of key alerts; view Audit Logs.
- C6 Setup pages: sees the user list and roles only. Settings, Masters and WhatsApp stay hidden.

### C as built

- Role key `OPERATIONS_HEAD`, migration `20261216000000_operations_head` (apply by hand on prod).
  Home page `/admin/overview`; shares the admin portal.
- API: `authenticate` sends every Operations Head request through `opsHeadGate`
  (auth.middleware.ts). Reads act as the Admin, so every list, dashboard and money figure opens
  as the Admin's. Writes are refused with "Operations Head access is view-only", except sign-out
  and role switch, their profile, notifications and phone alerts, order notes, and emailing an
  export. Super-admin pages stay refused. Payment requests come with no actions for them.
- Alerts: every `notifyRole("ADMIN", …)` also reaches Operations Heads.
- Overview (`GET /api/dashboard/ops-head`): order pipeline by status for the picked FY; billed,
  collected and overdue; field jobs today by status, people out and on leave; queues waiting on
  Admin, Cost Control, Accounts and Production Manager, each with its oldest item's age.
- Pages blocked for them (C6): Settings, Bulk Import, Master Library, Machines, WhatsApp,
  Allocation Masters, and the order editor.
- Buttons hidden: order actions, Assign team / Ready to assign / New job / Assign workers,
  job status menus, lump-sum approve and new.
- Follow-up (same day): also hidden on Leave (record, approve, reject, edit, cancel), Overtime
  (log, edit, delete), Order Blocks (allow/refuse, release, client settings locked), Field Jobs
  (new, edit), Zone Board (set area), the Day Sheet add form, and the job detail Edit button.
  The job form opens read-only ("Job on ...", Close only). Route Plan shows a note pointing to
  the Daily Board and Weekly Grid instead of the form. Users, Field Staff, Rate Cards and
  Change Requests already hid their actions for anyone but the Admin or super admin. The API
  still refuses any write that slips through.
- Not built: remarks on field jobs (no job-notes feature exists); "stuck/late orders" on the
  overview (the Overdue Orders page holds them).

## Follow-up D (same day): PM shortcuts, no team before printing, FY archive

Owner's answers: Ready stage only; the current tracker plus a shortcut bar and ready list;
old FY data deleted after the mail; mail goes by itself on 1 April, the super admin confirms
the delete.

### D1 Production Tracker shortcuts (commit 547fd30)

- Top of the PM's home page: Assign work (opens the job form), Bulk assign (Route Plan),
  Daily board, Weekly grid. Then "Ready, no team yet" with Assign team buttons. The table is
  headed "Order tracking" and offers Assign/Add team only from Ready for install onwards;
  before that the row says "After printing". The Operations Head sees none of these.

### D2 No field team before printing is done (commit 547fd30)

- A job may cover only printed stores: at least one line given to an operator and every line
  given out finished (the tracker's own test, `isProduced`). No stores picked means the whole
  order, so every store still to install must be printed. Lump-sum orders pass.
- Checked on new jobs, every route plan stop, an edit that moves a job to other stores or
  another order, and a CSM linking a job to an order. Older jobs keep their stores.
- The order picker marks stores Printing / Installed and part-printed orders; unprinted stores
  cannot be ticked; a part-printed order starts with its printed stores. Route suggestions list
  only printed stores.

### D3 Financial-year archive

- The software keeps the current FY and the previous one. Every older FY (from FY 2024-25) is
  built into one Excel workbook: Summary, Orders, Line items, Stores, Bills, Field jobs, Payment
  requests, Leave, Overtime, Day sheets.
- In April (India time) the server mails each such year to `ADMIN_EMAIL` through Brevo, checking
  every six hours until it goes. The first mails go on 1 April 2027: FY 2024-25 and FY 2025-26.
  A file over 9 MB is not mailed; the card says to download it.
- Settings → Financial year archive (super admin only): each year's mail state, Download Excel,
  Mail now, and Remove from software. Remove needs the file mailed or downloaded first and the
  year's name typed ("FY 2025-26").
- Remove deletes, in one transaction: the year's closed orders (Payment received / Completed)
  with no payment request still moving, with their stores, lines, bills, adjustments, notes,
  change/close requests, field jobs and payment requests; field jobs with no order, leave,
  overtime and day sheets up to 31 March; notifications and sent WhatsApp messages before
  1 April after it. Open orders stay. The audit log keeps one "FinancialYear ARCHIVE_REMOVE"
  row; migration `20261217000000_fy_archive_audit_skip` lets the trigger skip the row copies.
- The FY picker stops offering a removed year. State lives in AppSetting `fy_archive`.
- Before removing on prod, run `sudo systemctl start sbd-backup`: the Excel file and that
  backup are the only copies.
