# Change list 2026-12-20: analysis before build

Nothing is built yet. This file says what the code does today, what is wrong, and what we propose.
Items marked **DECIDE** need the owner's answer before work starts.

Client data problems are listed row by row in `apps/api/prisma/private/client-data-issues-2026-12-20.xlsx` (gitignored: it holds client contacts). The fixed sheet is `apps/api/prisma/private/client-data-fixed-2026-12-20.xlsx`.

## Decisions (owner, 2026-12-20)

- CSM "Sai Balaji Digitals" (18 clients): house clients, any CSM may use them.
- "Naresh N" and "Naresh K" are two CSMs. "Naresh N" is "Naresh Nanumasa" in the portal. Every CSM
  name in the sheet must be matched to a portal CSM login and shown for review before import.
- Rate cards: a CSM needs approval to create a client's rate card, not for each line item change.
- Billing: lines are marked installed one by one; a store bills when all its lines are installed.
  Partial bill (amount only, no lines) covers the rest.
- Install check: the 48-hour auto-install stays; the CSM may reject (send back with a reason) until the
  bill is raised.
- CSM borrowing: approved access covers one order, then ends.
- Cash customer: own invoice series (CASH/26-27/0001), then straight to Payment to collect.
- Short names shared by two companies: made unique ("Samsung - Cheil"); list shown to owner first.

---

## A. Client data (`Client Data.xlsx`, 205 rows)

The sheet has 205 clients (codes SBD003 to SBD365) and a CSM list in columns O-Q (13 names).
123 rows have at least one problem. The import must not run until the High items are fixed.

### High: fix before import

| Problem | Rows | Detail |
|---|---|---|
| CSM is "Sai Balaji Digitals" | 18 | Not a person. Proposal: these become house clients (any CSM may use them). **DECIDE** |
| CSM "Naresh N" not in the CSM list | 12 | The sheet's CSM list has "Naresh K" only. Is Naresh N a separate CSM with a login? **DECIDE** |
| Missing short name | 18 | e.g. SBD198 Voltran Electric, SBD213 Hearwell, SBD232 Celebal, SBD362 Insignia. Short name is now shown everywhere in operations, so every client needs one. |
| Exact duplicate client | 1 pair | SBD264 and SBD303 "Havells India Ltd": same name, GSTIN, address. Keep one. |
| CSM "Others" | 1 | SBD317 (LIC), no CSM email. |

### Medium: confirm

| Problem | Rows | Detail |
|---|---|---|
| Same GSTIN, different names | 16 | Apollo Dialysis SBD011/SBD323; Keertana SBD082/SBD244; Art Advertising SBD214/SBD353 ("KA" but Delhi GSTIN); Sai Balaji Digitals SBD277/SBD282; Reliance Trends TS/TM and AP/AM; V-Dream SBD177/SBD178. Divisions billed separately, or duplicates? |
| Short name used by two different companies | 18 | Samsung (Cheil SBD033, One RX SBD108); Realme (AS Mobiles SBD016, Realme SBD123); Sangeetha Mobiles (SBD138, Wham Infocom SBD186); Hitachi (SBD212, OPC Asset SBD242); Purplle (Manash SBD238, Faces SBD273); Recykal (Retearn SBD290, Rapidue SBD298). Staff see only the short name, so they cannot tell these apart. Proposal: make each short name unique, e.g. "Samsung - Cheil" and "Samsung - One RX". **DECIDE** |
| V-Dream "AP" with Telangana GSTIN | 1 | SBD178 name ends "AP" but GSTIN starts 36 (Telangana). |
| CSM phone / mail differs from the CSM list | 14 | e.g. SBD006, SBD193 and the Vasavi rows. Proposal: ignore these columns; the CSM's phone and mail come from the CSM's login. |
| Status blank | 83 | Active or Inactive? Proposal: blank = Active. **DECIDE** |
| Missing client email | 4 | SBD195, SBD248, SBD298, SBD316. |
| Missing GSTIN | 1 | SBD195 Tesla Diagnostics ("N/A"). |

### Low: import fixes these itself

- 4 short names with extra spaces ("Luminous ", " Borosil", "Pepperfry ", "Vivo Mobiles - Tian "): trimmed.
- 14 cells with several emails: first is the main email, the rest kept as CC. **DECIDE** if CC is wanted.
- 4 addresses without a 6-digit PIN.
- "Group Name" column (57 values, 144 blank): not used by the app today. Proposal: skip it.

### Not checked yet

The sheet must also be compared with clients already in production (names on old orders, quotations,
rate cards). Production DB is on the Oracle server, so the import will first run as a **dry run** that
lists, without writing:

- clients in the sheet that are new,
- clients in production missing from the sheet (they stay, but get flagged),
- name changes (matched by code, then GSTIN, then name),
- CSM names that match no CSM login.

"Cash Customer" is not in the sheet. Is it a client in production today? **DECIDE**

---

## B. Client names: one source for every module

### Today

- Orders store `client_name` as plain text. Quotations, Recce and rate cards link to the Client row.
- Three different rules decide which clients a CSM sees:
  - New order: own clients + backup clients + clients with **no CSM**.
  - Rate card: own + backup + **house clients**.
  - Quotation: own + backup only. **This is why a client shows on New Order but not on New Quotation.**

### Proposal

1. One rule, used by orders, quotations, rate cards and Recce: own + backup + house clients +
   clients borrowed with approval (see C). Clients with no CSM go to the admin to assign.
2. Search matches the code, full name and short name everywhere.
3. Name shown by role:
   - **Short name**: orders, Recce, Production Manager, Production, machines, field staff, Zone Board.
   - **Full name**: accountant, invoices, quotations / estimations, PDFs to the client.
4. A quotation is always created on the full name, whatever the CSM typed in the search.

---

## C. CSM borrowing another CSM's client

CSM 2 asks for access to one client of CSM 1. CSM 1 gets a notification and approves or rejects.
Approved access is for that one client. **DECIDE** how long access lasts:

- one order only, or
- a time limit (e.g. 7 days), or
- until CSM 1 takes it back.

The admin can always approve in CSM 1's place (if CSM 1 is on leave).

---

## D. Rate cards

### Today

- Every single rate a CSM adds is its own approval and its own admin notification.
- "Update rate card" on an order line sends one more approval per line.
- A line priced off-card raises a RATE_CHANGE request per line.
- Notification bug: rate card notifications carry the link `/admin/rate-cards` (leading slash). The
  link reader does not know it, so it falls back to the home page / Master Library.

### Proposal

1. **Card is the unit of approval, not the line.** A CSM edits a client's card freely as a draft.
   They press "Send for approval" once. The admin sees one item: "Sunil - Absolute Barbeque - 14 rates
   changed", with a before / after table (old rate, new rate, % change), and approves or rejects all,
   or unticks single lines.
2. **No approval when the rate goes up** or stays the same. Approval only when a rate drops, or for a
   new client's first card. **DECIDE** (option: approve everything, but per card).
3. Order-line "update rate card" adds to the CSM's draft instead of a new request.
4. Admin approval screen: sticky header with Approve / Reject buttons, no scrolling up.
5. Fix the notification link so it opens that card's approval.

---

## E. Approvals inbox (Master Library and others)

### Today

Approvals are spread over Master Library requests, Rate Cards, Change Requests, Adjustments, Close
Requests, Lump Sum and Location reviews. Each has its own page.

### Proposal

One **Approvals** page for the admin with tabs by type and a count on each:

| Tab | What |
|---|---|
| Rate cards | one row per card sent for approval |
| New names | client / line item / location requests |
| Order changes | change requests, rate changes, line remarks |
| Money | extra / less amounts, close short, lump sum, partial bills |
| Access | CSM borrowing requests |

Each row says who asked, for what, when, and the action, in one line. Approve / reject inline.
Locations: approved in bulk ("approve all 12 from Sunil") with district and state prefilled.

---

## F. Notifications

### Today

- Sorted newest first only; read and unread mixed.
- Marked read only when clicked.
- Several notifications carry a wrong or missing link (rate cards, see D).
- Push alerts: Web Push works on the Android app and Chrome; the VAPID keys on production were never
  confirmed working. Laptop alerts need the browser's permission and the site open or installed.

### Proposal

1. Unread first, then read, each newest first. Unread rows bold with a dot.
2. Opening the notifications list marks what is on screen as seen. **DECIDE**: or mark read only on click.
3. Group by day (Today, Yesterday, Earlier) and show a type icon (rate card, order, payment, job).
4. Every notification links to the exact item (that request, that order, that card).
5. Check every notification sender for a correct link.
6. Push: verify VAPID keys on the server, add an "Enable desktop alerts" button on laptops, and a
   "Send test alert" button in Profile.

---

## G. Installation and billing

### Today

- Installation is per **store**, not per line. The CSM confirms it; the system auto-installs 48 hours
  after the field job (CSM can undo).
- Billing is per store: a store bills once produced and installed. A store with nothing assigned to
  production bills directly.
- The Production Manager cannot book a field team until production is finished (direct-install stores
  excepted).

### Proposal

1. **Line-level install**: CSM or Production Manager may mark a single line installed. A store counts as
   installed when all its lines are.
2. **Billing only after install**: remove the "nothing assigned bills directly" exception, so every line
   must be installed before it can bill. **DECIDE** (supply-only orders would then need an install tick).
3. **Bill per line or per store?** Today an invoice covers whole stores. Billing single lines changes
   the invoice model. **DECIDE**
4. **CSM check**: after the Production Manager marks installed, the CSM confirms or rejects (sends back
   with a reason). Only confirmed work reaches billing. **DECIDE** whether this replaces the 48-hour
   auto-install.
5. **Allocation before production ends**: the Production Manager may book a field team while production
   is still running. The app warns ("3 lines still printing") but does not block.
6. **Stores per order**: limit raised from 50 to 250 (API check, Excel upload, forms). Large orders get a
   store search and paging in the order page.

---

## H. Accountant portal

### Proposal: two modules

1. **Request Bill**: orders not yet billed. Each row: order no, client full name, CSM name, installed
   value, days waiting. Action: raise bill.
2. **Requested Bills**: orders with bills raised. Status: billed, part-paid, paid, overdue. Payment entry here.

Reports and Overdue stay as tabs inside these two. Dashboard cards become the counts on top.

**Partial bill**: on Request Bill, enter an amount without picking lines. It is taken off the order's
remaining total. The order stays in Request Bill until the remaining total is 0.

**CSM name only**: the CSM tag shows the code instead of the name when the name is longer than 14
characters (`CsmTag` compact mode). Change: always the name.

---

## I. Cash customer

**Proposal: pay at install.**

1. An order for a cash customer is marked "Cash" at creation.
2. When it is marked installed, it skips Request Bill and goes straight to **Payment to collect**,
   with a cash invoice number made automatically.
3. Field staff or CSM records the payment (cash / UPI, amount, photo of receipt) on the spot.
4. Accountant sees cash collected per day and marks it deposited.
5. Unpaid cash orders older than 2 days show in red on the CSM's and accountant's dashboard.

**DECIDE**: separate cash invoice series (e.g. CASH/26-27/0001), or the normal series.

---

## J. Field staff: Paster, Helper, Driver

### Today

All three use the same field portal. Only the paster has Recce (button, to-do list, tab).

### Proposal

1. Helper gets everything the paster has (Recce included). Same screens, only the role name differs.
2. Driver: same dashboard as paster and helper, plus a **Fuel log**.
3. Export (Excel of jobs, leave, payments) the same for all three.

### Fuel log and mileage

The driver enters, at each fill: vehicle number, odometer reading (km), litres, amount, photo of bill.

Mileage uses the **full-tank method**:

- Driver fills the tank full.
- Mileage = (km now - km at last full fill) / litres filled now.
- Example: last fill at 12,400 km, now 12,760 km, 24 litres: 360 / 24 = 15.0 km/l.

Each fill has a "Full tank" tick. Part fills are added to the next full fill. The admin sees km/l per
vehicle per month and a flag on any fill 25% below that vehicle's average.

---

## K. Admin sidebar

44 admin links today. Proposal:

1. **Search box** at the top of the sidebar and **Ctrl+K** anywhere: type "rate" and press Enter.
2. Group into 6 folding sections: Orders, Production, Field, Money, Approvals, Setup.
3. **Pinned**: the admin pins up to 6 pages on top.
4. Pages used rarely (Import, FY archive, Audit, WhatsApp) go under Setup.

---

## Build order (after decisions)

1. Client data import (dry run first) + one client rule + short / full name by role.
2. Notifications fix (links, unread first, read state) + push check.
3. Rate card rework + Approvals inbox.
4. Install per line, CSM check, billing gate, 250 stores, allocation before production ends.
5. Accountant two modules + partial bill + CSM names + cash customer.
6. CSM borrowing.
7. Field staff parity + driver fuel log.
8. Sidebar search and groups.

Each step: own commit, migrations listed, tested locally before push.

---

## Deploy (one release for all of the above)

Everything after commit 519d285 goes out together. Five migrations are waiting on production:

| Migration | What it does |
|---|---|
| 20261223000000_client_cc_emails | Client.cc_emails (needed by the client import) |
| 20261224000000_line_install | Install per line; marks lines of already-installed stores installed; send-back reason on a store |
| 20261225000000_cash_bills | Client.is_cash (set for "Cash Customer"), Invoice.is_cash, CASH bill counter per FY |
| 20261226000000_client_access | CSM asks to borrow another CSM's client for one order |
| 20261227000000_fuel_log | Driver fuel fills |

Steps on the server, in this order:

1. Back up the database: `sudo -u postgres pg_dump -Fc sbd_oms > /tmp/sbd-before-release.dump`.
2. Push main, then run `sudo bash /opt/sbd/app/deploy/oracle/deploy.sh` (applies the migrations, builds the web).
3. Check, signed in as the admin: Approvals page, an order's "Mark installed" per line, Request Bill and
   Requested Bills (as the accountant), Client Access (as a CSM), Fuel Log (as a driver), the menu search.
4. Client import: copy the fixed sheet to /tmp, run `npm run import:clients -- <sheet> --out /tmp/check.xlsx`
   (check only), read the report, then run it again with `--apply`.

Notes for after the release:

- Cash Customer orders installed before this release have no bill. They show in Request Bill so the
  accountant can bill them by hand; new ones are billed on the CASH series by themselves.
- A cash payment is still recorded by the accountant (Record payment), not by the CSM on the spot.
- A borrowed client works for New Order only; lump-sum, bulk import and recce tasks still need the
  client's own CSM.
- Not built from K: pinned pages in the menu.
