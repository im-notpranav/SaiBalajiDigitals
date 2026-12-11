# Role-by-role review and change requests — 2026-12-11

Status: discussion draft. Nothing built yet. Each item ends with the questions that block it.
Read from the code on `main` (2a35c58). Screens were not opened in a browser for this pass.

## 1. Roles today and the rename

| Enum key (unchanged) | Label today | New label | Portal |
|---|---|---|---|
| ADMIN | Administrator | Administrator | /admin |
| OPERATION_MANAGER | Operation Manager | **Production Manager** | /admin (shared) |
| PRODUCTION_MANAGER | Production Manager | **Production Executive** | /prod-manager |
| PRODUCTION | Operator | Operator | /production |
| CSM | Client Service Manager | same | /employee |
| ACCOUNTS | Accountant | same | /accountant |
| COST_CONTROL_MANAGER | Cost Control Manager | same | /cost-control |
| PASTER / HELPER / DRIVER | Field staff | same | /field |

Plan: change labels only (Sidebar `roleLabels`, `ROLES` in `lib/constants.ts`, WhatsApp and
notification text, user guide). Keep the enum keys: renaming them needs a DB migration, breaks
live sessions and gains nothing visible. Code keeps saying OPERATION_MANAGER; a comment maps it
to the new name.

## 2. Dashboard / nav assessment per role

### Administrator — dashboard + 3 modules, ~26 nav items
- Dashboard: Total Orders, Open Orders, Active Users, Avg cycle time, Late client payments,
  Invoiced last 7 days, Top performers, amount/qty toggle.
- Proposal: top of the dashboard becomes a "Waiting on you" strip: change requests, rate-card
  requests, order-block exceptions, lump-sum order approvals, payment requests at ADMIN_REVIEW.
  Then money (overdue total, billed vs collected) and the pipeline. Active Users and Top
  performers move to Reports.
- Nav: Automated System has 14 items. Candidates to fold: Loss Report into Reports; Day Sheets,
  Machines, WhatsApp, Settings under one "Setup" group.

### Production Manager (ex Operation Manager) — today sees the whole admin portal read-only
- Today: Dashboard, Orders, Rate Cards, Overdue, Loss Report, Reports, Audit Logs, all 9 Work
  Allocation items, Day Sheets.
- Owner's ask: see orders only from production start to installation, and oversee them.
- Proposal: own portal with
  1. Production Tracker: every order in production / ready / out for install / installed and
     awaiting the CSM, by stage, with age and who holds it.
  2. Work Allocation (Weekly Grid, Daily Board, Zone Board, Field Jobs, Leave, Overtime, Field
     Staff, Allocation Masters), if they still assign pasters.
  3. Notifications, Profile.
- Remove: Rate Cards, Overdue, Loss Report, financial Reports, Audit Logs, billing figures.

### Production Executive (ex Production Manager)
- Dashboard: Active Orders, Items Pending, Pending SFT, Completed SFT, pending items list,
  operator workload. Assign Work, Machines, Reports, GS-WAS.
- Fine as is. Candidate cut: GS-WAS.

### Operator
- Dashboard (Items To Do, SFT To Do, On Hold, Finished, My orders), Queue, My Report, GS-WAS.
- Candidate cut: GS-WAS. Dashboard and Queue overlap; could merge into one "My Work" page.

### CSM — 13 nav items
- Dashboard (Total / Open Orders, Field Jobs, Payment Requests), New Order, Bulk Upload, My Orders,
  Rate Cards, Day Sheet, Work Allocation x4, Payment Requests.
- Candidate cut: Work Allocation down to Field Jobs + Daily Board (Weekly Grid and GS-WAS show
  the same data).

### Accountant
- Dashboard (Billing Queue, Open, Awaiting Payment, Overdue, Collected), Billing Queue, All Orders,
  Financial Reports, GS-WAS.
- Problems found: see 3.6. No Overdue page of its own (admin has /admin/overdue).
- Candidate cut: GS-WAS.

### Cost Control Manager
- Dashboard is the shared `PaymentDashboard` (Waiting on you, To be paid, Overdue, Paid this
  month), Reports, GS-WAS. Owner says it does not match the other portals and feels complicated;
  needs a side-by-side look to agree what "match" means.

### Field staff (Paster / Helper / Driver)
- My Work (Today, Coming up, Last two weeks), Weekly Grid, GS-WAS, Leave & Overtime, Payments,
  Day Sheet. Phone-first, five-tab bar. No cuts proposed.

## 3. Feature requests — what exists, proposal, open questions

### 3.1 Client owned by one CSM (top priority)
- Today: `Client.csm_name` is text, "information only". Any CSM can raise an order for any client.
- Sheet received ("OMS Clients Template.xlsx"): 362 clients (SBD001 onward), 15 CSM names.
  Swathi 53, Sunil 51, Sai Charan 32, "Sai Balaji Digitals" 30, Shiva M 29, Sandeep 27,
  Naresh K 27, Naresh N 27, Ravi Kishore 23, Vasavi 22, Shravan 21, Nagesh 6, Rajesh 4,
  Nagaraj 1, "Others" 1, blank 8.
- Proposal: `Client.csm_user_id` (FK to User). Import the sheet, matching CSM name to a user. A
  CSM's New Order and Bulk Upload client lists show only their clients; the API refuses others.
  Admin can raise for any client and can reassign a client.
- Questions: who owns the 30 "Sai Balaji Digitals", 1 "Others" and 8 blank clients? Are Nagesh,
  Rajesh, Nagaraj and Vasavi users today? Can a client ever have two CSMs? When a CSM is on
  leave, does admin raise for them or reassign?

### 3.2 Rate cards from the order form
- Today: a CSM typing a rate other than the card stores `rate_requested`, and the line is billed
  at the card rate until an admin approves. That is the opposite of the owner's rule.
- Proposal: the line takes the typed rate at once. A small prompt ("Rate card is ₹60. Ask admin
  to update it to ₹70?") files a PENDING rate card (client + item, from today). A line item with
  no card files a new PENDING card the same way. Admin approves, and the card is live for later
  orders.
- Questions: if admin rejects, does the order line stay at ₹70 or drop to ₹60? Does a new line
  item with no card go live at once or wait for approval?

### 3.3 Master Library filters
- Proposal: sort (newest, oldest, A–Z, Z–A); active / archived; clients by CSM, on hold, missing
  contact or code; line items by machine, has rate card; added-date range; search.

### 3.4 Payment requests: bills outstanding
- Today: a request raised "with bill" can be paid before the bill arrives and cannot close
  without it. Nothing stops new requests.
- Proposal: a requester cannot raise a new request while (a) 3 of their requests wait on bills,
  or (b) any one has waited over 21 days. The form lists the requests that need bills.
- Questions: count from the request date or the paid date? Only requests marked "bill details
  required"? Can the admin lift the block for one request?

### 3.5 Client payment hold (exists in part)
- Today, per client: `block_orders` on/off, open-order block at 90 days, unpaid-invoice block at
  120 days (both editable per client). A CSM can ask for a one-off exception; admin approves;
  valid 7 days. Existing orders stay editable. Admins are never blocked.
- Missing: admin "pause hold until a date" and "allow N new orders". Proposal: on the client, an
  admin sets "Release: N orders" or "Release until <date>". Each new order uses one; the hold
  returns when the count or the date runs out.
- Question: keep the open-order (90-day) block, or block only on unpaid payment?

### 3.6 Accounts: bills and closing (root cause of "accounts not working")
- Today: an invoice must cover whole stores, and a store can sit on only one invoice. So one
  store cannot take 4 bills of ₹500. A bill cannot exceed the covered stores' value. Only an
  admin can close an order.
- Proposal: bills belong to the order (store pick optional). Any number of bills. The order shows
  "Billed ₹1,500 of ₹2,000 — ₹500 left". The order can close only when billed = value.
- Admin override options: (a) force close with a reason, short amount written off (force-close
  exists today); (b) approve an accountant's "close short" request; (c) edit the order value.
- Questions: who closes when it matches: automatic, the accountant, or the admin? Must payment
  also be received before close? Which override(s)?

### 3.7 Overdue in the billing portal
- Proposal: Accountant → Overdue page: every unpaid bill past due, with order, client, CSM,
  bill no., amount, days overdue; total overdue at the top; grouped by client.
- Question: due after how many days: one credit period for all (e.g. 30), or per client?

### 3.8 "Recce" in Not billed
- Add `Recce` to the Not billed group of line remarks (billed ₹0, counted in the Loss Report).
  Needs one enum migration.

### 3.9 One user, more than one role
- Viable. Recommended shape: a main role plus extra roles; a role switcher in the header opens
  each portal as it is today. The API checks "any of the user's roles".
- Note: an admin can already raise orders for any client. If the need is "an admin who also owns
  clients", 3.1 covers it without combined roles.
- Questions: which combinations (only CSM + Admin, or others)? Switcher, or one merged menu?

### 3.10 Lump-sum ("already built") order
- Proposal: order type "Lump sum": one line, amount only, no size or rate, skips production,
  goes to billing after admin approval.
- Questions: approve before the order number is given, or before it reaches billing? Does it
  still need installation marked?

### 3.11 Auto-install after 48 hours
- Proposal: field job marked complete; CSM has not marked its stores installed within 48 hours;
  the system marks them installed, notes "auto", tells the CSM and accounts. The CSM can still
  send the team back.
- Questions: can the CSM undo an auto-install, and until when (before billing)? Jobs with no
  linked order are skipped: fine?

### 3.12 Assign many orders to one team at once
- Today: one job = one order; a second job for the same people needs "Allow 2nd job".
- Proposal: "Plan a day": pick date + paster (+ driver, helper, vehicle), add several orders
  (each with area and work details), save once. Makes one job per order, no clash warnings
  between them, one phone card per order in visit order.
- Questions: one day only, or multi-day? Does visit order matter?

### 3.13 Template: 1,000 rows
- `MAX_ROWS` 500 to 1,000 in `apps/api/src/utils/order-template.ts`.

### 3.14 Template type-ahead
- Proposal: the downloaded template carries a hidden "Lists" sheet (line items, materials,
  locations, the CSM's own clients) and Excel drop-down validation on those columns. Excel 365
  suggests matches while typing ("ECO" shows "Eco Solvent ..."). Built fresh at each download,
  so new names appear. SheetJS cannot write validation; needs `exceljs` or a small XML step.
- Questions: refuse values not in the list, or warn and allow (goes to name approval)? Which
  columns?

### 3.15 BC / OBC instead of Local / Non-local
- Labels only: LOCAL shows "BC (Base City)", NON_LOCAL shows "OBC (Out of Base City)". No
  migration.

### 3.16 Notifications check
- 53 call sites; push fires from a global hook. `notifyRole` takes no COST_CONTROL_MANAGER or
  field roles (payments use their own path). A full run-through per event needs a test DB;
  planned after decisions.

## 4. Decisions (owner, 2026-12-11)

- D1 Rename labels only: Operation Manager becomes Production Manager; Production Manager becomes
  Production Executive. Operator unchanged. Enum keys unchanged.
- D2 Production Manager sees: Production Tracker (production start to installation) + all Work
  Allocation. No rate cards, overdue, loss report, financial reports, audit, money figures.
- D3 GS-WAS removed from Operator and Accountant menus only (stays for CCM and Production Executive).
- D4 Admin dashboard: "Waiting on you" approvals first, then money and pipeline; Active Users and
  Top performers move to Reports.
- D5 Accountant dashboard shows all four: Ready to bill, Short-billed orders, Overdue, Today's
  collections.
- D6 Cost Control dashboard: owner flags all four issues (layout, too many cards/tabs, confusing
  flow steps, colours/fonts). Rebuild in the shared portal style.
- D7 Clients marked "Sai Balaji Digitals", "Others" or blank: any CSM may raise orders.
- D8 Each client: one main CSM plus an optional backup CSM; both may raise orders.
- D9 Rate rejected: order line stays at the typed rate; the card stays as it was.
- D10 New line item with no card: the typed rate goes live on the rate card at once (no approval).
- D11 Payment bill block: 3 requests waiting on bills, or one over 21 days from the paid date.
  Admin can allow one more request at a time.
- D12 Client hold: keep both blocks (open order and unpaid bill, days per client), plus admin
  release for N orders or until a date.
- D13 Order closes automatically when bills = order value and all payment is received.
- D14 Short close: all three admin overrides (force close + write-off; approve accountant's
  close-short request; edit order value).
- D15 Overdue: per-client credit days (default 30) set in Master Library.
- D16 Combined roles: main role + role switcher; admin may tick any combination.
- D17 Lump-sum order: admin approves before the order number is given; skips production and
  install; goes straight to billing.
- D18 Auto-install after 48 hours; CSM can undo until the first bill.
- D19 "Route Plan" (was "Plan a day"): one date, one team, several orders, visit order kept.
  Picking the first order suggests other open orders in the same area / district (owner's
  idea for OBC trips).
- D20 Template: suggestions on Client (own + backup clients), Line item, Location, Remarks. Values
  not in the list warn, upload still allowed, new names go to approval. 1,000 rows.
- D21 Zone Board: owner reports it is not working. Investigate as a bug first.
- D22 BC / OBC labels; Recce added to Not billed.
