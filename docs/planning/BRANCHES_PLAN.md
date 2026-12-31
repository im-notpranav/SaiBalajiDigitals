# Branches: Hyderabad, Vijayawada and Bangalore

Plan written 2026-12-29. Phases 1 to 5 are built on the branch `feat/branches`; they are not live yet.
Phase 6, opening Vijayawada, is data to enter and needs no more code.

## The rule everything follows

Every order belongs to one branch, from the day it is made until it closes. The branch does all the
work on it. Head office bills it, collects the money and pays its expenses.

It stays one app, one database, one login page. A branch is a label on people, machines and orders
that decides who sees what. It is not a separate copy of the app.

## Owner's decisions, 2026-12-29

1. A client is shared by all branches: one record, one SBDC number, one ledger. Each branch has its
   own CSM (and backup CSM) for that client.
2. Each branch does all its own work. No line or store is sent to another branch.
3. Head office Cost Control approves and pays every branch's payment requests, from the same banks.
4. Each branch has a Branch Head who approves that branch's requests. Head office is the backup.
5. New clients, new line items and rate cards are approved by head office only, because all branches
   share them.
6. Rates are the same in every branch.
7. All bills go on the one Telangana GSTIN. See "Check with the CA" below.
8. One order number series (ORD260123), with a branch tag beside it.
9. Branch staff see only their own branch. Head office sees all.
10. An unpaid bill or an old open order holds the client's new orders in every branch.
11. Only Hyderabad work is in the app today, so everything existing becomes Hyderabad.

## Who belongs where

| Branch staff: see one branch | Head office: see all branches |
|---|---|
| CSM | Super Admin, Admin |
| Production Manager | Operations Head |
| Production Executive | Accountant |
| Operator | Cost Control Manager |
| Paster, Helper, Driver | Telecaller |
| Designer | |
| Branch Head (new) | |

- Hyderabad is a branch like the other two. Head office is not a branch: it is the staff with no
  branch set, even though they sit in the same building.
- A person has one branch. Moving someone changes what they see from then on. A CSM takes every order
  they made along to the new branch (owner, 2026-12-31).
- The Branch Head is the Operations Head role with a branch set, shown as "Branch Head". It is not a
  new role in the database, so it keeps the Operations Head's view-only rules. Pages about the whole
  company, such as bank balances, are closed to it.
- A client's own login shows its orders from every branch.

## How an order moves

| Step | Who | Where |
|---|---|---|
| Lead comes in, is given to a CSM | Telecaller, Operations Head | Head office |
| Recce, quotation, order | CSM | Branch |
| Printing on the branch's machines | Production Executive, operators | Branch |
| Installation by the branch's field team | Production Manager, field staff | Branch |
| Reprint, less amount, order change approvals | Branch Head | Branch |
| Paster, transport and other payments | Cost Control | Head office |
| **Installed: the order appears in Accounts, as today** | | **Handover** |
| Bill, payment, follow-up, closing | Accountant | Head office |

The handover needs no new button. An order already reaches Accounts when it is installed; it will now
show its branch. Accounts keeps asking the order's own CSM for bill details, as it does today. Orders
of No Bill clients still show in Payments from the day they are made.

## What stays shared and what splits

| Shared by all branches | Separate for each branch |
|---|---|
| Clients, SBDC numbers, credit days, holds | The client's CSM and backup CSM |
| Line items, rate cards, standard rates, production costs | Machines, and which machine makes each line item |
| Order, recce, quotation and lead numbers | Orders, recces, field jobs, day sheets |
| Bills, payments, banks, Cost Control | Staff, attendance, leave, overtime, live map |
| Company details and GSTIN on papers | Vehicles, and which areas count as Base City |

## Database changes

Each phase brings its own migration, so nothing sits in the database before something uses it. Every
existing row gets Hyderabad, except head office staff and the general expense numbers, which get none.

Phase 1 (`20270130000000_branches`) adds `Branch`, and `branch_id` on `User`, `Order`, `WorkJob`,
`Recce`, `Machine` and `Vehicle`. Database triggers fill in a branch that was left out: an order takes
its maker's, a job its order's, and anything else Hyderabad. The rest below comes with the phase that
needs it.

- **`Branch`**: name, short code (HYD, VJA, BLR), address, phone, active or not. The two branch
  addresses are already in the quotation text in `utils/app-settings.ts`.
- **`branch_id`** on `User` (empty means head office), `Order`, `Machine`, `WorkJob`, `Recce`,
  `Vehicle`, `CustomJobRequest`, `LumpSumRequest` and `OverheadCost`. Payment requests, bills and
  approvals take the branch of their order; attendance, leave and overtime that of the person.
  Payments on the 20 general expense numbers take the branch of whoever asked.
- **`ClientBranchCsm`**: client, branch, CSM, backup CSM and the two backup permissions. It replaces
  `Client.csm_user_id`, `backup_csm_user_id`, `backup_finance` and `backup_conversion`. A client with
  no CSM in a branch is open to that branch's CSMs, as house clients are now.
- **`Machine.name`** becomes unique within a branch, so each branch can have its own "Epson".
- **`MediaMachine`** holds the default machine for each line item in each branch, with one marked main.
- **`Area.base_branch_id`** replaces "Base City / Out of Base City" as a fixed fact. Vijayawada city is
  out of base for Hyderabad but base city for the Vijayawada branch. Areas marked Base City now become
  Hyderabad's.

## Three places where a mistake would do harm

1. **Machines.** A database trigger, `order_item_default_machine`, picks the machine for each new line
   from its line item alone. Left as it is, a Bangalore order would land in a Hyderabad operator's
   queue. It and `order_item_media_parts` must look at the order's branch. A line item with no machine
   in that branch gets none, and waits for the Production Executive to pick one.
2. **Seeing another branch's data.** Orders are read in many places, so a check added by hand in each
   would miss some. The branch rule goes in one place, `utils/prisma.ts`, where general expense orders
   are already filtered out of every list. It must also cover opening one record by its number,
   changing it, and records loaded through others. The hand-written SQL (approval history, oversight,
   pending tasks, leads) needs its own condition. A test signs in as each branch role and tries every
   API route against another branch's records.
3. **Remembered replies.** `utils/response-cache.ts` shares some lists between everyone with the same
   role. The branch must be part of the key, or a Bangalore CSM gets Hyderabad's list.

Alerts have the same risk: `notifyRole` and `notifyApprovers` write to everyone who holds a role.
They need the order's branch, and send to that branch's staff plus head office. Accounts and Cost
Control alerts do not change.

### How phase 2 does it

- `utils/branch-scope.ts` holds the rule for every table. `authenticate` runs each request inside the
  person's branch, and `utils/prisma.ts` adds the rule to every query made there. Head office and timers
  have no branch, so nothing is narrowed for them.
- The rule goes by the role a person is acting in. Someone who is both CSM and Accountant sees one
  branch as CSM and every branch as Accountant.
- Three things count every branch on purpose, through `acrossBranches`: a client's hold, the shared
  60 second list of overdue bills, and the next free order number.
- A held client's notice names the old order or bill even when it is another branch's, with that
  branch's name and no link. It is the one place branch staff see another branch's order number.
- Hand-written SQL and Prisma's `upsert` do not pass through the rule. New SQL needs `currentBranch()`.
  An `upsert` needs an ordinary read of the same record first.
- An alert with an order follows the order's branch. One without needs the branch passed to it.
- Chat is not narrowed: its groups go by who is in them.
- `tests/api/branch-leaks.test.ts` reads the list of routes from the app, so a new route is tested by
  itself. A new table with branch data must be added to the rule and to that test.

### How phase 3 does it

- `20270131000000_branch_machines` makes a machine's name unique within its branch and rewrites both
  triggers to look at the order's branch. A line item with no machine there gets none.
- Which branch a default machine is for comes from the machine itself, so `MediaMachine` has no branch
  column. `Media.default_machine_id` stays the main one of its own branch.

### How phase 4 does it

- `20270201000000_client_branch_csm` moves the CSM and backup from `Client` to `ClientBranchCsm`, and
  turns `Area.locality` into `Area.base_branch_id`. Existing clients and Base City areas become
  Hyderabad's. It removes the old columns, so back up the database first.
- Someone moved to another branch is taken off the clients of the branch they left, by a trigger.
- `20270218000100_csm_orders_follow_branch` moves a CSM's orders with them, by a trigger too, and
  moves those of everyone who changed branch before it. A field job still open with a team of the old
  branch stays with that team. Lines not started take the new branch's machines.

### How phase 5 does it

- `20270202000000_overhead_branch` lets a monthly cost be put on a branch.
- The picker sends the branch in an `X-Branch` header. `authenticate` listens to it only for head
  office people, and only for lists and files. One record opened by its number, every change, the
  banks, Master Library, chat and a person's own pages always answer for the whole company.
- The API adds a `branch` beside every `order_no` it sends head office (`utils/branch-tags.ts`), so a
  new page only has to show it: `<BranchTag of={row} />`. Branch staff are never sent it.
- A Branch Head is an Operations Head with a branch. The banks and the audit log are closed to them,
  and new clients, line items and rate cards do not reach their approvals.
- While one branch is open there is no picker, tag, Branch column or "By branch" view.
- `tests/api/branch-head-office.test.ts` takes one order of each branch from order to payment.

## What people will see

- **Head office**: a branch picker in the top bar beside the financial year (All, Hyderabad,
  Vijayawada, Bangalore). It works the way the year picker does, and narrows every page and Excel file.
- **Everyone at head office**: a branch tag on orders, bills, payment requests and approvals, and a
  Branch column in Excel files.
- **Branch staff**: the app as it is today, with the branch name under the logo and no picker.
- **Super Admin**: a Branches page in Master Library, and a Branch box on the user form and staff Excel.
- **Admin making an order**: picks the CSM, as now, and the order takes the CSM's branch. Only CSMs make
  orders in their own name, so there is no separate branch box.
- **Reports**: every register by branch. Profit & Loss by branch stays with the Super Admin. Monthly
  costs may be put on a branch or left as head office costs, which are shown apart and not split.

## Build order

Each phase can go live alone, and Hyderabad works as before after each one.

| Phase | What it gives | Done when |
|---|---|---|
| 1. Foundation | Migration, Branches page, branch on users, everything set to Hyderabad | All tests pass and nobody notices a change |
| 2. Separation | The one branch rule, SQL, cache key, alerts, order branch and tag | The cross-branch test finds nothing leaking |
| 3. Production | Machines and defaults per branch, both triggers, operator queues | The same line item goes to a different machine in each branch |
| 4. Clients and field | CSM per branch, Base City per branch, vehicles, field jobs, attendance | A shared client has a different CSM in each branch |
| 5. Head office | Branch picker, Branch Head, Accounts, Cost Control, reports, Profit & Loss | One order from each branch is made, installed, billed and paid |
| 6. Opening | Vijayawada first, Bangalore once Vijayawada runs smoothly | Each branch's staff, machines and defaults are entered |

No second-branch staff are added before phase 5 is live, and the app refuses to put anyone in a branch
that is not open. The super admin opens a branch on the Branches page, which then lists what it still
needs. A branch with staff or open orders cannot be closed again, and Hyderabad never can.

Before opening a branch, it needs: its Branch Head, Production Manager, Production Executive, at least
one CSM and operator, its machines, a default machine for each line item it makes, its Base City
areas, and its CSM for each client it serves.

Back up the database before phase 1 goes live. Test the financial year backup and restore again after
it, because it follows the links between tables and there will be new ones.

## Check with the CA before the first branch bill

The plan follows the decision: every bill on the Telangana GSTIN (code 36). GST registration goes
state by state, though. Printing and supplying from premises in Andhra Pradesh or Karnataka may need
a GSTIN there, and sending material between states may need its own papers. This is a question for the
CA, not something the app can settle. If the answer changes, `Branch` gets a GSTIN box and the bill
papers use it; the rest of this plan stays.

## Not in this plan

- Sending lines or stores from one branch to another.
- Rates that differ by branch.
- Branch bank accounts, or a Cost Control in a branch.
- Order numbers that carry a branch letter. All branches share 9,979 numbers a year.
