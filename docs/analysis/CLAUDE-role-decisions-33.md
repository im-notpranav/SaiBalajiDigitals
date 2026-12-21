# SBD CRM | Role review handoff for Claude

The review branch is `codex/role-decisions-33`. Its starting point was `f4e4d67` on `feat/recce-module`, the version reviewed with the user. Compare against this commit to isolate the role changes. Main was behind this baseline. No merge, remote push or deployment is part of this work.

## Decisions and implementation

The user selected A except for **12 B**, **23 C** and **27 B**. The numbers below follow the decision conversation. In the source, Production Manager uses `OPERATION_MANAGER` and Production Executive uses `PRODUCTION_MANAGER`.

| # | Approved behavior | Where to look |
|---|---|---|
|1|Separate employee and client workbooks. Staff exports include additional roles and status. Staff imports cannot overwrite client logins.|User import controller, client portal, Admin Users|
|2|Check the final roster under a transaction lock. A replacement can be in the same batch. Include primary and additional Admin and Cost Control assignments. A role already vacant at setup does not block unrelated work.|roster.ts, users, user import, field staff|
|3|Require a different employee to decide client access or short close. Keep requests pending and alert Admin when there is no reviewer.|Client access and billing controllers, ClientAccess, OrderBillingPanel|
|4|Keep direct Admin lump sums and value changes. Require a reason and expose actor and figures to the Operations Head.|Lump sum, orders, oversight|
|5|Limit Head staff lookup to names and roles. Block configuration, master data, machine setup and WhatsApp administration.|Auth middleware and users|
|6|Let the Head export visible Recce records as PDF, PowerPoint or Excel.|Head route exceptions and Recce UI|
|7|Keep operational reports, dashboards and exports available to Production Managers without commercial figures.|Reports, dashboard, orders, order template|
|8|Omit short-close history, amounts and reasons from production views. Keep ordinary status.|money-visibility.ts|
|9|Limit Production Executive data to operational and scheduling information.|Orders, day sheets, production views|
|10|Allow CSM help with PO, store and location details. Restrict financials to the CSM who raised the order, the client's own CSM or an explicitly authorised backup.|client-owner.ts, orders, Master Library|
|11|Limit conversion to Admin, the client's CSM, the order's owner or a conversion-enabled backup. A backup without the tick cannot convert, even on an order they raised. Require the same client ID and claim each quotation line once.|Quotations, backup settings|
|12 B|An Admin records a reason and advance limit. A different employee can invoice above installed value within that allowance and the overall order value. Concurrent writes lock the order.|finance-guard.ts, finance-controls.controller.ts, FinanceDecision|
|13|Protect collected amounts. Record an approved correction, credit or refund with reference and reason before reducing the invoice further.|Billing and accountant billing detail|
|14|Protect invoice-linked stores. Reversing another installation must leave sufficient installed value plus approved advances.|Finance guard, orders, auto-install|
|15|Requesters cannot approve, pay or close their own payments even after switching roles. Escalate missing coverage.|Payment workflow, controller and request sheet|
|16|Target active independent primary and extra-role reviewers once per enabled channel. Keep the missing-reviewer warning visible to Admin.|Payment requests and reminders|
|17|Show a person once, choose an eligible field role per assignment and share availability, leave and overtime.|roles.ts, work jobs, allocation, leave, overtime|
|18|Keep login company immutable. Retire the old login and sessions, then onboard separately.|Client portal and authentication|
|19|Use the list year and filters across pages for downloads and emailed workbooks, including visible carry-forward rows.|Orders, order template, EmailExportDialog|
|20|Apply elevated rights only while acting as Admin. Record employee and active role for protected actions.|Auth middleware, auth controller|
|21|Admins can onboard and deactivate client logins. Restrict resets and imports to designated Admins or Super Admin.|Client portal and Admin Users|
|22|Provide Head job remarks and a read-only approval inbox with waiting times, history and exceptions.|JobDetailDialog, work jobs, oversight|
|23 C|Retain full staff directory access for Production Managers. Hide fuel costs and payment settings.|Staff, fuel and Admin routes|
|24|Include active additional Operators in assignments, suggestions, counts and reports once. Preserve historical work.|Machines, dashboard, reports|
|25|Show personal Operator workload. Record actual worker, confirmer and reason for supervisor completion.|Orders, ProductionCompleteDialog|
|26|Use a borrowed approval once for a standard order, including an Admin start for the CSM. Filter unsupported selectors.|Client owner, orders, autocomplete|
|27 B|When there is no active Cost Control Manager, one independent Admin can cover both stages with a reason and Head notice. The requester stays excluded.|Payment requests, payment workflow|
|28|A Driver must also hold Paster or Helper and switch into that role for Recce.|Existing Recce role checks|
|29|Default fuel entry to the assigned vehicle. Require a reason to substitute another active vehicle.|Fuel controller and FuelLog|
|30|Link orders by client ID. Only unique trimmed, case-insensitive historical names auto-link. Keep unresolved orders out of the portal until reviewed.|Migration, client portal, Admin Client Logins|
|31|Display line progress, store completion after all lines, full totals and paginated history.|Client portal controller and customer UI|
|32|Record role switches. Read current permissions on requests and invalidate credentials on reset or account revocation.|Auth middleware, cookies, users, response cache|
|33|Release holds separately for lump sums. Route previously billed installed cash orders to Accounts for reconciliation and avoid a duplicate bill.|Lump sums, cash-bill.ts, accountant billing|

## Test environment and rollout

1. Use a disposable PostgreSQL database. Point both DATABASE_URL and TEST_DATABASE_URL at it. The API test harness resets data. Keep email and WhatsApp delivery disabled.
2. For an existing test database, check migration history first. Apply `apps/api/prisma/migrations/20261228000000_role_decisions/migration.sql` through the normal Prisma migration workflow. Generate the client against `apps/api/prisma/schema.prisma` before starting the API. Deploy matching API and web versions together. For rollback, retain a pre-migration backup.
3. Review unresolved orders under Admin Client Logins before enabling client access. Verify company identity independently. Review pending cash reconciliations with Accounts. Backup finance, backup conversion and delegated client login management start disabled.
4. Check the three exception choices with separate test identities. Try an advance invoice from the approver and another employee, compare staff and fuel visibility as Production Manager, and exercise the independent Admin fallback on a test roster with no active Cost Control. Temporary absence alone does not disable an active account.
5. Smoke-test browser downloads, email and WhatsApp delivery in a controlled staging environment. Automated checks do not demonstrate live delivery or usability on physical devices.

## Staging acceptance checks

Use synthetic records and two different people for decisions. An employee switching roles still counts as one person.

| Scenario | Expected result |
|---|---|
|Export staff, then try a client username in the employee workbook. Replace the last reviewer in one batch.|No client row changes. The replacement batch succeeds and removing the final reviewer alone fails.|
|Open a second session and remove its extra role. Reset the password, then retry an old session.|Removed permissions stop working on the next request. The old credentials no longer authorise the session. Look for UserSession / SWITCH_ROLE entries in AuditLog.|
|Price an order at 1,000 with 400 installed. Approve a 200 advance.|Another employee can bill up to 600. A bill of 601 fails. The approver cannot issue the advance invoice. Reversing an installation cannot create a shortfall.|
|Collect 300 and attempt to reduce the invoice to 299.|The edit is refused until Accounts has an approved correction covering the excess. Check the reason and reference.|
|Switch the requester into an approval role. Try client access, short close and a payment decision.|No self-decision succeeds. Verify another eligible person receives the work and check missing-reviewer notifications.|
|Compare orders with and without CSM backup permissions.|PO assistance stays available. Finance visibility and quotation conversion can be granted separately. A second conversion of the same line fails.|
|Sign in as Operations Head, Production Manager and Production Executive.|Check Head setup denials, allowed Recce exports and time waiting. Compare on-screen operational totals with the actual downloaded workbook and check for financial columns.|
|Give a Driver a second role. Assign overlapping work and change vehicle.|Verify one employee calendar, Recce only after switching role and a recorded vehicle substitution reason.|
|Open a client with several pages of orders, one partly installed store and ambiguous historical names.|History totals span all pages. The store stays incomplete until its final line is installed. Unlinked rows appear only after review.|
|Complete installation on a cash order with an existing manual bill.|Accounts receives a reconciliation task. There is no second automatic bill.|

## Verification

The final clean run passed **421 API integration tests in 41 files** on disposable PostgreSQL 18 and **160 unit tests in 16 files**. Both TypeScript checks and the web production build passed. The 33 focused access checks are a subset of the API suite. An earlier full run timed out in a rate-card test during a long pause and a running suite loaded an earlier version of the role-switch handler. Both cases passed on the fresh run with the original timeout. No production data, live message delivery or browser acceptance checks were used for sign-off.

From the repository root, with the disposable database variables set, run the following.

```powershell
npm.cmd run test:unit --workspace @sb-oms/api
npm.cmd run test:api --workspace @sb-oms/api
npm.cmd run typecheck --workspace @sb-oms/api
& ./node_modules/.bin/tsc.cmd --noEmit -p ./apps/web/tsconfig.json
npm.cmd run build --workspace @sb-oms/web
```

Regression coverage includes `advance.test.ts`, `role-decisions.test.ts`, payments, permissions, client ownership, portal, quotations, jobs, bulk assignment, fuel and Operations Head. The migration was also replayed against the previous Prisma schema with synthetic unique, ambiguous and missing names. Only the unique match linked. Prisma reported no schema difference.

## Review fixes, 2026-12-21

| Fix | Test |
|---|---|
|Merging duplicate clients moves their orders, quotations, Recces, client logins and access requests to the kept client. It failed once orders were linked by client ID.|`master-merge.test.ts`|
|A client's own CSM sees the money on orders other CSMs raised for it, archived clients included.|`role-decisions.test.ts`|
|A backup without the conversion tick is refused on their own orders too, and Make order is hidden for them.|`quotations.test.ts`|
|Head oversight names orders and payment requests by order number.|`role-decisions.test.ts`|
|Bulk completion counts flagged and unassigned items separately.|`bulk-assign.test.ts`|
|A bill raised before installation can have its number or date corrected, or be lowered. Raising it still needs installed work or an advance.|`advance.test.ts`|
|The Head can open their own photo. Other staff photos stay closed (decision 5).|`role-decisions.test.ts`|
|The missing-reviewer alert names the order and the role in plain words.|`payments.test.ts`|
|The Head is told again, to watch only, when a client access request waits on an inactive CSM.|`client-access.test.ts`|

Unrelated existing checkout changes were left alone, including .gitignore, the stray file beginning with 1, local Recce PNG assets and sample folders v1 and v2.
