# The owner's list of 2 January 2027

Everything here was decided by the owner in the message of 2027-01-02 and in the multiple choice
answers that followed. Each part has one builder. Foundation already in place: the schema, migrations
`20270225000000_jan2_roles` and `20270225000100_jan2_changes`, the three new roles in every role list,
`apps/web/src/lib/share-picture.ts` and `components/common/WhatsAppShare.tsx`.

## Rules for every part

- Text on screen: plain English. CSS gives every word its capital; class `as-typed` on emails, links,
  file names. Colours: bright blue and orange, little black. Every page works by keyboard (`rowOpen`,
  `useRowLink`, `data-actions`) and on a phone at 375 px.
- New Excel files go through the existing writers (`services/books-xlsx.ts`, `report-xlsx.ts`, `writeBook`).
- New lists of money respect `hidesMoney`, `view_only` and the branch rule (`utils/branch-scope.ts`).
- Files are attached as bill papers are (`bill-papers.controller.ts`, `BillPapers.tsx`).
- Whoever approved something is named: "Approved by NAME".
- Comments say why, in plain words, with "(owner, 2027-01-02)" for a rule of this list.

## A. Attendance

- Timing by role, in Settings, changed by the Admin: CSM 09:30 to 19:00, Accountant 10:00 to 20:00,
  every other office and production role 09:30 to 19:00, field staff 10:00 to 21:00. One person may have
  an own timing (`User.shift_in`, `shift_out`), set by the Admin whatever the role. The person's own one wins.
  Days before 2 January 2027 keep the old rules (09:30 to 18:30 with 15 minutes), so that nothing already
  counted changes.
- No grace: one minute after the start is late.
- Office staff, CSMs included: the first 3 late days of an attendance month (21st to 20th) are free. After
  that every 3rd one is an absent day: the 6th, 9th, 12th. A late day and a day left early without
  permission each count as one. Same rule for everyone in the office; the half day for others is gone.
- Late permission and early permission: request kinds `LATE` and `EARLY` (today, a coming day, or a day
  already past), for office staff and CSMs, with a reason. Admin approves. An approved one takes that late
  or early mark out of the count, and the day shows "Late, permitted". An employee may also ask that an
  absent or half day is counted as present, as today; make that easy to find.
- Field staff: a start after 10:00 shows as late for information only. Their 8 and 10 hour rules stay.
- Office staff and CSMs: a first punch at or after 16:00 is a logout; the login punch is missing. The day is
  a half day until corrected, as with a missed logout. Real night work (first punch from the end of the
  day's timing on, with a second punch later) stays overtime.
- "Present" wherever the page says "Came".
- Attendance page (Admin, Cost Control): groups to filter by: All, CSM, Pasters, Helpers, Drivers,
  Operators and Production, Accounts, other office roles, people without a login. Chips with counts:
  Present, Absent, Late, On leave, Login Missing, Logout Missing. Simpler to read: group headings, one line
  per person, what is wrong in words.
- Daily report of a date with five blocks (Present, Absent, Late, Login Missing, Logout Missing), by the
  chosen group or everyone: on screen, as Excel, and with `WhatsAppShare`. Sharing it saves
  `AttendanceShare` for that day. Logout missing in a morning report is about the previous working day.
- Cost Control is reminded at 11:00 and 11:45 on working days while the day's report is not shared.
- The approver's name shows on every approved or refused attendance request and CSM leave.

## B. Petty cash

- Role PETTY_CASH_EXECUTIVE, pages under `/petty`. Admin, Cost Control and Accountant look at the same books
  at `/petty-cash` (pick the executive), and download the reports.
- Every executive has an own box. Cash apart from UPI and bank. Balances at the top: Cash In Counter, UPI And Bank.
- Received: date, from whom (a person here or a typed name), amount, by cash, UPI or bank (reference or
  account), order number if any, note. Opening balance once.
- Spent: date, person, extra people, order number, category (Lunch, Dinner, Tea And Milk, Travel, Porter And
  Courier, Purchase, Medical, Other), details, amount given and how, paid by which admin (shown as
  "Paid By (NSD)"), remarks, bill photo. Then settle it: how much was spent, and what came back, by cash or UPI; or an
  extra amount paid later. "Given 100, spent 80, returned 20 by UPI" is three taps. An entry given in full is
  closed in one tap ("Fully Spent").
- Close the day: counted cash against expected, difference with a note. After that only the Admin changes that day or before.
- Reports in the owner's two Excel formats, with totals, filters by date and person, simple and detailed:
  Payments (S.No, Date, Person Name, Extra, Order Number, Particulars / Details, Amount, NSD, Remarks, and the
  yellow Cash In Counter) and Received (S.No, Date, Payment Received From, Order Number, Amount). Returned money is a
  line of Received, as in the owner's sheet; Amount in Payments is what was given plus extra.
- Pending Tasks: entries not settled; a day not closed.

## C. Inventory, purchases and cost

- Role INVENTORY_EXECUTIVE, pages under `/inventory`. Admin, Cost Control and Accountant look at `/stock`.
- Stock: item, unit (piece, metre, square foot), in stock, low mark. Add and rename items; only the Admin
  sees and changes `cost_rate`. The Inventory Executive is never sent it.
- Inward: a purchase bill with its lines, or material without a bill. Quantity and, for metres and square
  feet, the size of each; total is worked out.
- Outward: give material to an order: pick who is going (today's jobs of pasters and helpers come first, with
  their order), the items and quantity. Never more than is in stock. Return of unused material. Correction
  of a count with a reason; the opening stock is such a count.
- A bill on a real order is that order's expense at once and its lines make no stock moves. On a general
  number (`is_general`) or with no order, its lines go into stock.
- Purchase register in the owner's format: S.No, Date, Supplier Name, In. No, IW No, Order No, Branch, Amount,
  Payment, Remarks, Admin (who bought), Paid By, GST2. Same supplier and bill number twice is marked red,
  not refused. Mark paid: date, mode, reference, paid by. Attach the bill. Filter, totals, Excel, paid and unpaid.
- Outward items are hidden from CSMs (and clients) in every pick-list: order form, quotation, change request,
  recce, rate cards, bulk upload and templates. A line item is outward when its default machine has
  `is_outward`. A CSM's new order with one typed or uploaded is refused in plain words. Lines already on an
  order stay, and such an order can still be edited.
- Expenses on an order and Profit & Loss add: purchase bills on the order, material given less returned (at
  the move's own cost), petty cash spent. A petty or purchase cost is never counted twice.
- A line whose production cost rate comes to exactly 2 costs 70% of its amount. Only those lines.
- Viewers other than the Super Admin see amounts of purchases and petty cash, but no production cost or profit.

## D. Credit notes, order boxes, bill tags

- The Accountant can add a credit note from the order and from a bill number: on chosen line items with an
  amount each, or a lump sum. Files can be attached. Admin approves, then it is issued as today; when the Accountant
  made it with number and date, approval issues it at once. CSM and Admin can use lines and files too.
- Clicking a bill number in credit notes and the bill lists opens the bill with its order details, lines and the
  credit note form.
- Order page boxes (credit notes, papers, billing against the order value, expenses) show the order number
  and client name in their heading, so a screenshot tells what it is about.
- Two tags: "Balance Bill Pending" with the amount when an order is billed in part, and "2nd Copy Pending"
  for a bill whose signed copy is not back. On the order page, accountant's lists and CSM's lists.
- Bill form: optional Promo Name. `made_by` and `made_by_name` are filled in for new bills.
- Approver names where they are missing: rate card, low rate, lump sum, custom job, first approval of a payment.

## E. Reports

- Tax Invoice report: S.No, In. No, Date, Customer Name, Total Value, Payment Details, Accountant, Order No, 2nd
  Invoice, PO Number, GRN No, GRN, Promo Name, Store Name, CSM, and Billed, Received, Pending, Payment Pending days.
- Pending 2nd Invoice and GRN report in the owner's format: per CSM, count and amount for 0 to 15 days and above
  15 days, for 2nd invoices and for GRN, grand total; a press on a name, count or amount lists those bills with ageing.
- Both for Admin, Operations Head, Branch Manager and Accountant; a CSM sees only their own.
- CSM Monthly Review in the format of the owner's file "SBD Pvt Ltd - Admin Review Meeting": its 13 columns in its
  order and wording, combined cells as there, total row, and the Excel with the same headings. "Sai Balaji
  Digitals" last.
- Printing Wastage: simple and detailed view; a press on Reprint (or any reason, machine, media, CSM) shows the lines
  behind it with the original line and who chose it. Loss report: simple and detailed the same way.
- Centred and bold in tables: serial number, order number, branch, width, height, SFT, quantity, invoice number,
  billing status, orders, lines and month. On screen and in Excel, for every report table.
- Open to the Branch Manager: all reports of the branch except Profit & Loss and production cost.

## F. Day sheet

- A table for everyone: S.No, Order Date, Order No, Client, Area, Work Details, Status, Ageing, Remarks. On a phone the
  same facts as cards.
- Only custom jobs are marked completed or removed. Listed orders, bills and payments leave by themselves. Rows
  hidden or ticked before come back. Remarks stay editable.
- Custom jobs: once, daily, weekly, monthly, chosen days; a reminder; no order number needed, and no order date shown.
- The Admin gives jobs to anyone or to a group. The Accountant gives jobs to CSMs, Accountants and Cost Control.
- `WhatsAppShare` on the sheet, opening the person's own group. The Admin sets each person's group (name and
  invite link) in one list, for many people at once. Employees with no group still can share and pick it in WhatsApp.

## G. Shell, notes, chat, recce, fuel

- Back and Refresh buttons on every page, phone and computer. Refresh loads the page's data again and, when a
  new version is out, the app. Back goes to the last page inside the app, or home.
- A new version is noticed within minutes: a small bar "New Version Ready" with a button; it reloads by itself when
  nobody is typing, no window is open and nothing is unsaved, and at the latest at the next page change after an hour.
- Menu search opens with Alt+Q (left hand) beside Ctrl+K. The menu shows it, and so does the shortcut list.
- Chat opens on the list of chats, never on the last one.
- Notes: a third view, Simple: one line per task, tick on the left, trash on the right, from all notes and to-do lists.
- Recce: close one without an order, with a reason (Client Not Interested, Not Required, Done Elsewhere, Other). It
  leaves Pending Tasks and shows as Closed; it can be opened again. From Pending Tasks too.
- Fuel: Bill Number and Voucher Number, both optional. Every photo can be taken or uploaded, both buttons equally clear.

## H. Targets and payments

- CSM target: salary times, typed amount, or number of orders. Orders achieved are those the CSM made in the month, without
  cancelled, free, general and lump-sum-request ones. The slabs still work on billing.
- CSM Targets page of the Admin: filters for CSM, branch, reached or not, basis, decision, and a search.
- Payment requests of Cost Control: approve and pay in one step in one window ("Approve And Pay"), and approve alone as now.
- The QR shows in the window itself, large enough to scan, without a click. Where a person has a QR, it is the chosen way to pay.

## I. Branch Manager

- Sees all of the own branch, reports included, without profit and production cost. Approves nothing. The Branch Overview page is
  the home page and names the branch.
