# Change list of 2026-12-29

Every rule below was decided by the owner. The database change is done: migration
`20270128000000_redo_transport_claims_nav`, client generated. **Nobody edits `schema.prisma` or the migration.**

## Rules for everyone working on it

- All five parts are built at the same time in this one folder. Edit only the files your part owns. A file owned
  by another part may take a small additive edit (an import, a mounted component, a route line): re-read it right before the edit.
- No git commands that change anything: no commit, stash, checkout, reset, branch. No `prisma generate`, `migrate` or `db push`
  against the development database. No dev servers. Never read `.env` files.
- API tests: `TEST_DB_TAG=<your letter> npx vitest run -c vitest.api.config.ts tests/api/<file>` from `apps/api`. It makes its own database.
  Run the files your change can affect, not the whole suite. Add one new test file: `tests/api/dec29-<part>.test.ts`.
- Type checks: `npx tsc --noEmit` in `apps/api` and in `apps/web`. Errors in files you do not own come from work in progress: ignore them.
- Match the code around you. Plain English words on screen. Screen text gets its capitals from CSS. Every page and dialog must work by
  keyboard alone (`useRowLink`, `data-actions`), on phones, and in dark mode. Use `askConfirm`, `friendlyError`, `ClientName`, `inr`.
- The minimum (standard) rate, production cost and profit are for the Super Admin only: never in a reply, notification or export to anyone else.
- Do not mention Claude in code, comments or docs.

## Part A: order lines

Owns: `orders.controller.ts`, `orders.routes.ts`, `change-requests.controller.ts`, `approvals.controller.ts`, `utils/redo.ts`,
`utils/order-*.ts`, `utils/install.ts`, `utils/validators.ts`, `work-jobs.controller.ts`, `production-tracker.controller.ts`, `services/auto-install.ts`,
`services/registers.ts`, web `components/orders/*` (except `OrderBillingPanel.tsx`), `components/change-requests/*`, order pages in `routes/`, `lib/constants.ts`.

1. **Reprint, Urgent Reprint.** Choosing either on a saved line creates a new line at once: a copy of media, size, qty, rate, amount, machines, on
   the same store, with `redo_of_id`, `redo_kind`, `redo_state: PENDING`, reason, who and when. It bills nothing while pending
   (`redoUnbilled` must be honoured by `computeTotals`, `itemBillable` and every other total). Approval: the old line gets the
   confirmed remark Reprint (a loss), the new one becomes APPROVED and billable, so the order value is exactly the same before and
   after. Rejection: the new line is deleted, or, when its printing had begun, kept as REJECTED and shown as wasted. An urgent one is printed
   before approval, a normal one waits. An admin choosing it approves in the same step.
2. **Under Warranty** works the same way, but the old line stays as it is and the new line is the free one (confirmed remark UnderWarranty). It is also
   allowed on a **Completed** order: the order stays closed and its payment, status, closing remark and write-off do not move. The new line still
   goes through printing and installation. Orders show the tag "Warranty Work Open" until it is installed. The new line must never un-install a store,
   reopen a bill or change a derived status. A field team can be booked for it.
   The other remarks (Sample, Free of Cost, Recce, Other) keep today's flow.
3. All of these need admin approval and appear in Change Requests, its compare page and the approvals queue under the kinds REPRINT and UNDER_WARRANTY.
4. **Transportation.** When any store of an order is Out of Base City (`Area.locality = NON_LOCAL`, matched on the store's location), the order must have exactly one
   transportation line (`is_transport`, media = the `Media.is_transport` item, created if missing), on the first such store. The form adds it by itself, asks for up and down
   kilometres (`transport_km`) and the rate, and cannot be saved without a rate above 0; the server refuses too. Amount = km x rate. Same rule when a store is
   added or moved later, and for the order Excel upload (a kilometres and a rate column, reported in the "Fix this" block when missing). No second one can be added. When no store is
   Out of Base City it is not required and can be removed. A note stands at the bottom of the form: "One or more stores are Out of Base City. Work out the
   up and down kilometres for all of them and enter one transportation rate for the whole order." The line is never printed, assigned to a machine or installed, never
   holds a store back from being installed, needs no rate approval, and is billed. Lump-sum and general expense orders are left out. Orders already saved are left
   alone until a store is added or moved.
5. **Recce line.** Picking a line item whose name is a recce sets the line's type (remark) to Recce order by itself, in the form and in uploads. Approval as today.
6. **Force close**: Super Admin only (server and screen), from the order page and from the orders list. Three steps: (1) remark and the money that will be
   written off, (2) a tick that they understand, (3) typing the order number. The server also checks the typed order number (`confirm_order_no`).

## Part B: rates, Master Library, clients

Owns: `master-library.controller.ts`, `rate-cards.controller.ts`, `low-rate.controller.ts`, `production-costs.controller.ts`, `clients.controller.ts`, `utils/low-rate.ts`,
`utils/rate-card*.ts`, `utils/cash-customer.ts`, `utils/master-*.ts`, `utils/validators-master.ts`, `services/profit.ts`, web `components/master-library/*`, `components/rates/*`,
`components/reports/ProductionCosts.tsx`, `CostDialog.tsx`, `ProfitLoss.tsx`, `api/nameRequests.ts`, `api/masterLibrary.ts`, `api/rateCards.ts`.

1. **New line item approval.** The Super Admin must enter a standard rate and may enter a production rate. Others who may approve still can, without seeing either rate.
2. Master Library > line items takes `?missing=standard` and `?missing=production` and shows the active items without that rate, ready to fill in. Items whose rate varies are left out of both.
3. **Cost.** No production rate: the standard rate is the cost, marked "Standard rate used" to the Super Admin. A standard rate of 1 means no fixed rate, so it stays "Cost missing".
   Transportation has no usual cost: its line costs 0 unless a cost is typed on it, because transport is paid through payment requests.
4. **No needless approval.** A rate equal to the standard never waits (cover rounding and per piece / per sq ft). A line item with no standard rate never waits either, on rate cards, uploaded cards and orders.
5. **Rate card line item list** order: first what this client bought before, then what all orders use most, then the rest A to Z. Show the three groups with small headings. A search still searches everything.
6. **Cash customer by a CSM**: no admin approval. Validate the company name, a 10-digit Indian mobile number and the area. Area in the approved list: the customer is created
   at once and belongs to the CSM. Area not in the list: a LOCATION request goes to the admin and a CLIENT request waits with `waits_for_id`; approving the area creates the customer by itself and tells the CSM;
   rejecting it rejects both with the reason. A waiting customer is not counted as an approval of its own.
7. **Delete a client**: Super Admin, only when nothing points at it (orders, bills, quotations, recces, leads, tickets, logins). Rate cards of such a client go with it. Otherwise the reply says what it is used on and offers Archive.
8. **Line item usage**: opening a line item shows how many times it is used (lines and orders) and the list of those orders (number, client, date, status, lines, qty), newest first, paged, each opening the order.

## Part C: billing and client money

Owns: `billing.controller.ts`, `accounts.controller.ts`, `billing.routes.ts`, a new `payment-claims.controller.ts` and routes, `utils/bill-files.ts` (new), web `components/billing/*`,
`components/orders/OrderBillingPanel.tsx`, `routes/_portal.accountant.*`, `routes/_portal.employee.bill-requests.tsx`, `api/billing.ts` and the like.

1. **Request Bill uploads**: four boxes, PO, Work Details, Annexure, Others, each optional and each taking several files: JPG, PNG, WEBP, HEIC, PDF, Word, Excel, PowerPoint, 10 MB each. Check the real type from the
   first bytes. Stored like the other files (object store, else database). The CSM may add or remove files until the bill is made. Seen by the order's CSM, Accounts, Admin, Operations Head; downloads are sent as attachments, never rendered inline except images and PDF.
2. **Client money from the CSM**: on the order page the CSM adds or corrects an advance, a part payment or a payment of one bill: amount, date, method, reference, a photo (must) and remarks (must). It is a
   `ClientPaymentClaim`, PENDING, and changes no figure. The accountant sees it on Payment Update (`/accountant/payments?view=claims`) with the photo and remarks and approves (recorded through the same code as a payment they type, so status and bills follow) or rejects with a reason.
   The CSM may edit or cancel only while it is pending, or correct a rejected one and send it again. A second approval of the same claim must be impossible. Admin can see and decide too. Notify Accounts on a new one, the CSM on the decision.
3. **Tax** fills in as 18% of the amount before tax, wherever a bill is made or edited, and follows that amount until the accountant types their own figure; a "18% GST" button puts it back. An existing bill's tax does not change by opening it.
4. **View Order Details** while making a bill: a button that opens the whole order (stores, lines, sizes, rates, POs, the uploaded papers) in a side sheet without losing what was typed.

## Part D: menu, approvals, pending tasks

Owns: `components/layout/*`, `search.controller.ts`, `dashboard.controller.ts`, new `nav.controller.ts`, `my-requests.controller.ts`, `pending-tasks.controller.ts`, `approvals-history.controller.ts` and their routes, `app.ts`,
`routes/_portal.my-approvals.tsx`, `_portal.admin.approvals.tsx`, new `_portal.pending-tasks.tsx`, the profile page.

1. **Menu search** finds pages, tabs and actions only, never orders or other records.
2. **Menu for every role**: at the top "Favourites" (when any), then up to 5 "Most Used and Recent" pages, then the usual menu. Uses are counted per person and role on the server (`NavUse`), favourites and order in `NavPreference`.
   "Customise Menu" on the Profile page (and a small button in the menu): star favourites, move pages up and down by drag and by keyboard, Reset. The menu must not jump while someone is using it: the top group is worked out once per visit.
3. **Approvals for every employee** (not client logins): one page with "To Approve" (only for those who may approve) and "My Requests": each request they sent, of every kind, with its status, who decided it, when and the note.
4. **Who approved what**: the admin's Approvals page gets a "History" tab over every kind: what, order or client, who asked, who decided, their role, approved or rejected, when, note. Search, kind, person and date filters, paged.
5. **Leave in the admin's Approvals**: a Leave tab that lists it and lets the admin decide as backup, with no count anywhere (tab, menu, dashboard waiting figure).
6. **Pending Tasks** for every employee: `/pending-tasks`, a menu item with the number, a page grouped by kind with the oldest first, each opening the right place. No notifications. Work it out from the data per role:
   CSM: rejected requests to correct, orders installed but no bill requested, bills overdue, recces and leads to act on. Operator: lines on their machines. Production Executive: lines to assign. Production Manager: ready stores with no team, leave, overtime, custom jobs, missed logouts.
   Accounts: bill requests, payment claims (`/accountant/payments?view=claims`), bills to collect. Cost Control: to approve, to pay, to close. Field staff: today's and late jobs, recces, bills to submit. Designer, Telecaller: their open work. Operations Head and Admin: what they may approve.
   Super Admin also: line items with no standard rate and with no production rate (`/admin/master-library?tab=media&missing=standard|production`), each counted as one task that names how many.

## Part E: field staff and operators

Owns: `leave.controller.ts`, `attendance.controller.ts`, `services/attendance*.ts`, `services/field-days.ts`, `overtime.controller.ts`, `field-staff.controller.ts`, `machines.controller.ts`, new `utils/emp-code.ts`, web `components/attendance/*`, `components/production/*`,
`components/allocation/FieldTimeOff.tsx`, `routes/_portal.production.*`, `routes/_portal.admin.leave.tsx`.

1. **Leave**: a field person's request, change or cancellation notifies the Production Manager only (bell, push, WhatsApp). The admin can still decide it as backup and is not notified or counted.
2. **Employee code** = the username without its leading SBD (`SBD300` gives `300`); a username without that prefix is shown whole. One helper, used everywhere a code is shown or exported in attendance, leave, overtime and the reports. The daily attendance table shows "-" today: fix it. The code stays searchable.
3. **Attendance camera**: `capture="user"` is ignored by some phones. Open a live camera inside the dialog (`getUserMedia`, `facingMode: "user"`), front by default, with a Switch Camera button for the back one, and fall back to today's file input when the camera cannot be opened.
   Stop the stream on close. The front preview is mirrored, the saved photo is not. Check that the Android app wrapper (`android/`) grants the camera to the page; if it does not, keep the file input there. For login, logout and overtime.
4. **Operator's My Queue**: no start step anywhere for operators. Work on their machines and work given to them is one list they mark complete directly; whoever presses it is recorded, and two people cannot both complete it. The same Simple and Detailed views as inside an order
   (`SimpleOrder`, `OrderViewToggle`, `useOrderView`), simple by default. Urgent reprints first with an "Urgent" tag, then the oldest line first, with its age shown. Never list a line that `isPrintable` refuses; do list warranty lines of closed orders. Send Back, search and filters stay. No money is shown.
