import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeOrder, makeUser, prisma, uniq } from "./helpers";
import { todayIST } from "../../src/utils/work-allocation";

/**
 * Owner's change list of 2026-12-29, part D: each person's own menu, "My Requests", who approved
 * what, and the pending tasks of every role.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
type Row = { source: string; id: number; kind: string; title: string; status: string; amount: number | null; note: string | null; detail: string | null; asked_by: { id: number } | null; decided_by: { id: number; name: string; role: string } | null };
type Group = { key: string; label: string; todo: string; to: string; count: number; tasks: { title: string; since: string | null; link?: string; to?: string }[] };

let admin: U, superAdmin: U, head: U, csm: U, otherCsm: U, pm: U, executive: U, operator: U, accounts: U, cc: U, paster: U, driver: U, designer: U, telecaller: U, client: U;

beforeAll(async () => {
  [admin, superAdmin, head, csm, otherCsm, pm, executive, operator, accounts, cc, paster, driver, designer, telecaller, client] = await Promise.all([
    makeUser("ADMIN"), makeUser("ADMIN", { is_super_admin: true }), makeUser("OPERATIONS_HEAD"), makeUser("CSM"), makeUser("CSM"), makeUser("OPERATION_MANAGER"),
    makeUser("PRODUCTION_MANAGER"), makeUser("PRODUCTION"), makeUser("ACCOUNTS"), makeUser("COST_CONTROL_MANAGER"), makeUser("PASTER"), makeUser("DRIVER"),
    makeUser("DESIGNER"), makeUser("TELECALLER"), makeUser("CLIENT"),
  ]);
});

const ok = async (u: U, url: string) => {
  const res = await as(u).get(url);
  expect(res.status, `${url}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body;
};
const mine = async (u: U, q = ""): Promise<Row[]> => (await ok(u, `/api/my-requests${q}`)).rows;
const history = async (u: U, q = ""): Promise<Row[]> => (await ok(u, `/api/approvals-history${q}`)).rows;
const tasks = async (u: U): Promise<Group[]> => {
  const body = await ok(u, "/api/pending-tasks");
  // The number in the menu is the page's own total.
  expect((await ok(u, "/api/pending-tasks/count")).count).toBe(body.total);
  expect(body.total).toBe((body.groups as Group[]).reduce((n, g) => n + g.count, 0));
  return body.groups;
};
const group = async (u: U, key: string) => (await tasks(u)).find((g) => g.key === key);
/** Every kind is listed, also those with nothing in them; these are the ones with tasks. */
const withTasks = async (u: U) => (await tasks(u)).filter((g) => g.count > 0);

describe("each person's menu", () => {
  it("keeps favourites and order, and puts them back on Reset", async () => {
    expect(await ok(csm, "/api/nav")).toEqual({ favourites: [], ordered: [], used: [] });
    const body = { favourites: ["/employee/orders", "/employee/leads", "/employee/orders"], ordered: ["/employee/payments", "/employee/orders"] };
    const saved = await as(csm).put("/api/nav").send(body);
    expect(saved.status).toBe(200);
    expect(await ok(csm, "/api/nav")).toMatchObject({ favourites: ["/employee/orders", "/employee/leads"], ordered: body.ordered });
    expect(await ok(otherCsm, "/api/nav")).toMatchObject({ favourites: [], ordered: [] });
    await as(csm).put("/api/nav").send({ favourites: [], ordered: [] });
    expect(await ok(csm, "/api/nav")).toMatchObject({ favourites: [], ordered: [] });
  });

  it("puts the pages used most, and lately, first", async () => {
    const open = (path: string) => as(csm).post("/api/nav/use").send({ path });
    for (const p of ["/employee/leads", "/employee/orders", "/employee/orders", "/employee/recces"]) expect((await open(p)).status).toBe(204);
    expect((await ok(csm, "/api/nav")).used[0]).toBe("/employee/orders");
    // Thirty openings two months ago count for less than two today.
    await prisma.navUse.create({ data: { user_id: csm.id, role: "CSM", path: "/employee/drafts", uses: 30, last_at: new Date(Date.now() - 60 * 86_400_000) } });
    const used = (await ok(csm, "/api/nav")).used as string[];
    expect(used.indexOf("/employee/drafts")).toBeGreaterThan(used.indexOf("/employee/orders"));
  });

  it("is kept per role for someone with two", async () => {
    const both = await prisma.user.update({ where: { id: (await makeUser("CSM")).id }, data: { extra_roles: ["DESIGNER"] } });
    await as(both).put("/api/nav").send({ favourites: ["/employee/orders"], ordered: [] });
    await prisma.navPreference.create({ data: { user_id: both.id, role: "DESIGNER", favourites: ["/designer/orders"] } });
    expect((await ok(both, "/api/nav")).favourites).toEqual(["/employee/orders"]);
  });

  it("refuses what is not a page, and too many of them", async () => {
    for (const path of ["https://evil.example", "//evil.example", "/admin/orders?x=1", "/a/b/c/d/e", "orders", "/" + "a".repeat(100), 5, null])
      expect((await as(csm).post("/api/nav/use").send({ path })).status, String(path)).toBe(400);
    expect((await as(csm).put("/api/nav").send({ favourites: ["javascript:alert(1)"], ordered: [] })).status).toBe(400);
    expect((await as(csm).put("/api/nav").send({ favourites: [], ordered: Array.from({ length: 81 }, (_, i) => `/p/${i}`) })).status).toBe(400);
  });

  it("keeps at most eighty pages a person, dropping the oldest", async () => {
    const u = await makeUser("CSM");
    await prisma.navUse.createMany({ data: Array.from({ length: 80 }, (_, i) => ({ user_id: u.id, role: "CSM" as const, path: `/p/${i}`, last_at: new Date(Date.now() - (100 - i) * 60_000) })) });
    await as(u).post("/api/nav/use").send({ path: "/employee/orders" });
    const left = (await prisma.navUse.findMany({ where: { user_id: u.id } })).map((r) => r.path);
    expect(left).toHaveLength(80);
    expect(left).toContain("/employee/orders");
    expect(left).not.toContain("/p/0");
  });

  it("works for the Operations Head, in their own role, and for a client's login", async () => {
    for (const u of [head, client]) {
      expect((await as(u).post("/api/nav/use").send({ path: "/admin/orders" })).status).toBe(204);
      expect((await as(u).put("/api/nav").send({ favourites: ["/profile"], ordered: [] })).status).toBe(200);
      expect((await prisma.navUse.findFirstOrThrow({ where: { user_id: u.id } })).role).toBe(u.role);
    }
  });
});

describe("My Requests", () => {
  it("shows every kind the person asked, with its answer, and nobody else's", async () => {
    const u = await makeUser("CSM");
    const { order, store } = await makeOrder(u);
    await addMasters({ clients: ["Test client"], media: ["Flex"] });
    const c = await prisma.client.findUniqueOrThrow({ where: { name: "Test client" } });
    const media = await prisma.media.findUniqueOrThrow({ where: { name: "Flex" } });
    const before = new Date(Date.now() - 3_600_000);
    const said = { requested_by: u.id, created_at: before };
    const no = { decided_by: admin.id, decided_at: new Date(), decision_note: "Not this time" };
    await prisma.changeRequest.create({ data: { order_id: order.id, kind: "OTHER", reason: "Please", summary: "A change", status: "REJECTED", ...said, ...no } });
    await prisma.orderAdjustment.create({ data: { order_id: order.id, order_store_id: store.id, type: "LessAmount", amount: 50, reason: "Damage", ...said } });
    await prisma.closeRequest.create({ data: { order_id: order.id, reason: "Client will not pay", short_amount: 10, status: "Approved", ...said, ...no } });
    await prisma.rateCard.createMany({ data: [12, 13].map((rate) => ({ client_id: c.id, media_id: media.id, rate, effective_from: new Date("2026-12-01"), status: "PENDING" as const, created_by: u.id, created_at: before })) });
    await prisma.masterNameRequest.create({ data: { kind: "MEDIA", name: uniq("Vinyl "), ...said } });
    await prisma.leaveRecord.create({ data: { user_id: u.id, created_by: u.id, from_date: new Date("2027-01-05"), to_date: new Date("2027-01-06"), status: "PENDING" } });
    await prisma.clientPaymentClaim.create({ data: { order_id: order.id, kind: "ADVANCE", amount: 500, paid_on: new Date(), remarks: "Paid by UPI", photo_name: "p.jpg", photo_mime: "image/jpeg", photo_size: 1, submitted_by: u.id } });
    // Recorded by an admin for them: not something they asked for.
    await prisma.leaveRecord.create({ data: { user_id: u.id, created_by: admin.id, from_date: new Date("2027-02-05"), to_date: new Date("2027-02-05"), status: "APPROVED", decided_by: admin.id, decided_at: new Date() } });

    const rows = await mine(u);
    const by = (kind: string) => rows.filter((r) => r.kind === kind);
    expect(rows.map((r) => r.kind).sort()).toEqual(["CLOSE_SHORT", "LEAVE", "LESS_AMOUNT", "LINE_ITEM", "OTHER_REQUEST", "PAYMENT_CLAIM", "RATE_CARD"]);
    expect(by("OTHER_REQUEST")[0]).toMatchObject({ status: "REJECTED", note: "Not this time", title: order.order_no, decided_by: { id: admin.id, name: admin.name, role: "ADMIN" } });
    expect(by("LESS_AMOUNT")[0]).toMatchObject({ status: "WAITING", amount: 50, decided_by: null });
    // Rates of one client asked together are one request.
    expect(by("RATE_CARD")[0]).toMatchObject({ status: "WAITING", detail: "2 rates", title: "Test client" });
    expect((await mine(u, "?status=WAITING")).every((r) => r.status === "WAITING")).toBe(true);
    expect((await mine(u, "?kind=LEAVE")).map((r) => r.kind)).toEqual(["LEAVE"]);
    expect(await mine(otherCsm)).toEqual([]);
    // Asking for another person's changes nothing.
    expect(await mine(otherCsm, `?person=${u.id}&user_id=${u.id}`)).toEqual([]);
  });

  it("keeps a line's remark the admin refused, with the note, and one withdrawn", async () => {
    const u = await makeUser("CSM");
    const { order } = await makeOrder(u);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    await prisma.orderItem.update({ where: { id: item.id }, data: { remarks: "Sample", remarks_other_text: "For the client", remarks_set_by: u.id, remarks_set_at: new Date(Date.now() - 60_000) } });
    expect((await mine(u))[0]).toMatchObject({ kind: "SAMPLE", status: "WAITING" });
    const res = await as(admin).put(`/api/orders/${order.id}/items/${item.id}/remark`).send({ remarks: null, decision_note: "Bill it" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = await mine(u);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "SAMPLE", status: "REJECTED", note: "Bill it", title: order.order_no, decided_by: { id: admin.id } });
    expect((await history(admin, `?person=${u.id}`))[0]).toMatchObject({ kind: "SAMPLE", status: "REJECTED", asked_by: { id: u.id } });
  });

  it("follows a reprint: waiting, approved, or deleted when refused", async () => {
    const u = await makeUser("CSM");
    const { order, store } = await makeOrder(u);
    const old = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    const redo = (s_no: number, kind: "REPRINT" | "WARRANTY") =>
      prisma.orderItem.create({
        data: { order_id: order.id, order_store_id: store.id, s_no, media: "Flex", width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 10, amount: 10, redo_of_id: old.id, redo_kind: kind, redo_state: "PENDING", redo_reason: "Torn", redo_by: u.id, redo_at: new Date(Date.now() - 60_000) },
      });
    const [a, b] = [await redo(2, "REPRINT"), await redo(3, "WARRANTY")];
    expect((await mine(u)).map((r) => [r.kind, r.status]).sort()).toEqual([["REPRINT", "WAITING"], ["UNDER_WARRANTY", "WAITING"]]);
    await prisma.orderItem.update({ where: { id: a.id }, data: { redo_state: "APPROVED", redo_decided_by: admin.id, redo_decided_at: new Date() } });
    // The old line takes the remark with it; it is not a second request.
    await prisma.orderItem.update({ where: { id: old.id }, data: { remarks: "Reprint", remarks_confirmed: true, remarks_set_by: u.id, remarks_set_at: new Date(Date.now() - 60_000), remarks_confirmed_by: admin.id, remarks_confirmed_at: new Date() } });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(admin.id)}, true)`;
      await tx.orderItem.delete({ where: { id: b.id } });
    });
    expect((await mine(u)).map((r) => [r.kind, r.status]).sort()).toEqual([["REPRINT", "APPROVED"], ["UNDER_WARRANTY", "REJECTED"]]);
  });

  it("shows no amounts to a role that sees no money, and nothing to a client", async () => {
    const { order } = await makeOrder(csm);
    await prisma.paymentRequest.create({ data: { order_id: order.id, requested_by: paster.id, amount: 321, purpose: "Travel", bill_details_required: true, route: "CCM_ONLY", status: "CCM_REVIEW", upi_id: "test@upi", idempotency_key: uniq("k") } });
    const [row] = await mine(paster);
    expect(row).toMatchObject({ kind: "PAYMENT", status: "WAITING", amount: null });
    expect((await as(client).get("/api/my-requests")).status).toBe(403);
  });

  it("never carries the minimum rate, not even for a low rate", async () => {
    const u = await makeUser("CSM");
    const { order } = await makeOrder(u);
    await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { low_rate_state: "PENDING", low_rate_asked: 7, low_rate_standard: 98765, low_rate_by: u.id, low_rate_at: new Date(), low_rate_reason: "Big order" } });
    const body = JSON.stringify(await ok(u, "/api/my-requests"));
    expect(body).toContain("LOW_RATE");
    for (const text of [body, JSON.stringify(await ok(admin, "/api/approvals-history")), JSON.stringify(await ok(admin, "/api/pending-tasks")), JSON.stringify(await ok(head, "/api/pending-tasks"))]) expect(text).not.toContain("98765");
  });
});

describe("the approvals history", () => {
  it("says who decided what in which role, and filters by kind, person, date and words", async () => {
    const u = await makeUser("CSM");
    const { order } = await makeOrder(u);
    const decided = new Date("2026-11-10T20:00:00Z"); // 11 November in India
    const base = { order_id: order.id, requested_by: u.id, created_at: new Date("2026-11-09T05:00:00Z"), decided_at: decided };
    await prisma.changeRequest.create({ data: { ...base, kind: "REOPEN", reason: "Open it", summary: "", status: "APPROVED", decided_by: head.id } });
    await prisma.changeRequest.create({ data: { ...base, kind: "OTHER", reason: "Zanzibar", summary: "", status: "REJECTED", decided_by: admin.id, decision_note: "No" } });
    const pr = await prisma.paymentRequest.create({ data: { order_id: order.id, requested_by: u.id, amount: 200, purpose: "Glue", bill_details_required: false, route: "ADMIN_THEN_CCM", status: "PAYMENT_PENDING", upi_id: "test@upi", idempotency_key: uniq("k") } });
    await prisma.paymentRequestEvent.createMany({ data: [
      { request_id: pr.id, action: "APPROVE", from_status: "ADMIN_REVIEW", to_status: "CCM_REVIEW", actor_id: head.id, actor_role: "OPERATIONS_HEAD" },
      { request_id: pr.id, action: "APPROVE", from_status: "CCM_REVIEW", to_status: "PAYMENT_PENDING", actor_id: cc.id, actor_role: "COST_CONTROL_MANAGER" },
    ] });
    const own = (q = "") => history(admin, `?person=${u.id}${q}`);
    expect((await own()).map((r) => [r.kind, r.status, r.decided_by?.role]).sort()).toEqual([
      ["OTHER_REQUEST", "REJECTED", "ADMIN"],
      ["PAYMENT", "APPROVED", "COST_CONTROL_MANAGER"],
      ["PAYMENT", "APPROVED", "OPERATIONS_HEAD"],
      ["REOPEN_ORDER", "APPROVED", "OPERATIONS_HEAD"],
    ]);
    expect((await own("&kind=PAYMENT"))).toHaveLength(2);
    expect((await own("&status=REJECTED")).map((r) => r.note)).toEqual(["No"]);
    expect(await own("&from=2026-11-11&to=2026-11-11")).toHaveLength(2);
    expect(await own("&from=2026-11-10&to=2026-11-10")).toHaveLength(0);
    expect((await history(admin, "?q=zanzibar")).map((r) => r.kind)).toEqual(["OTHER_REQUEST"]);
    expect(await history(admin, `?q=${order.order_no}`)).toHaveLength(4);
    expect((await history(head, `?person=${u.id}`))).toHaveLength(4);
    // One still waiting is not history.
    await prisma.changeRequest.create({ data: { order_id: order.id, kind: "OTHER", reason: "x", summary: "", requested_by: u.id } });
    expect(await own()).toHaveLength(4);
  });

  it("comes a page at a time without missing or repeating one", async () => {
    const u = await makeUser("CSM");
    const { order } = await makeOrder(u);
    const at = new Date("2026-10-01T05:00:00Z");
    await prisma.changeRequest.createMany({ data: Array.from({ length: 70 }, () => ({ order_id: order.id, kind: "OTHER" as const, reason: "x", summary: "", status: "APPROVED" as const, requested_by: u.id, decided_by: admin.id, created_at: at, decided_at: new Date("2026-10-02T05:00:00Z") })) });
    const one = await ok(admin, `/api/approvals-history?person=${u.id}`);
    const two = await ok(admin, `/api/approvals-history?person=${u.id}&page=2`);
    expect([one.rows.length, one.more, two.rows.length, two.more]).toEqual([50, true, 20, false]);
    expect(new Set([...one.rows, ...two.rows].map((r: Row) => r.id)).size).toBe(70);
  });

  it("is for the Admin and the Operations Head only", async () => {
    for (const u of [csm, pm, executive, operator, accounts, cc, paster, designer, telecaller, client]) {
      expect((await as(u).get("/api/approvals-history")).status, u.role).toBe(403);
      expect((await as(u).get("/api/approvals-history/filters")).status, u.role).toBe(403);
    }
    expect((await ok(head, "/api/approvals-history/filters")).kinds.length).toBeGreaterThan(20);
  });
});

describe("leave in the Admin's Approvals", () => {
  it("can be decided by the Admin, and is counted nowhere for them", async () => {
    const waiting = async () => ((await ok(admin, "/api/dashboard/admin-waiting")).waiting as { key: string; count: number }[]);
    const before = await waiting();
    const count = (await ok(admin, "/api/pending-tasks/count")).count;
    const leave = await prisma.leaveRecord.create({ data: { user_id: driver.id, created_by: driver.id, from_date: new Date("2027-03-01"), to_date: new Date("2027-03-02"), status: "PENDING" } });
    expect(await waiting()).toEqual(before);
    expect(before.some((w) => w.key.includes("leave"))).toBe(false);
    expect((await ok(admin, "/api/pending-tasks/count")).count).toBe(count);
    expect(await group(admin, "leave")).toBeUndefined();
    expect((await group(pm, "leave"))!.count).toBeGreaterThan(0);
    expect(JSON.stringify((await ok(admin, "/api/dashboard/ops-head")).queues)).not.toContain("Leave requests");
    expect(JSON.stringify((await ok(head, "/api/dashboard/ops-head")).queues)).toContain("Leave requests");
    const res = await as(admin).put(`/api/leave/${leave.id}/decision`).send({ status: "APPROVED" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await history(admin, `?person=${driver.id}&kind=LEAVE`))[0]).toMatchObject({ status: "APPROVED", decided_by: { id: admin.id } });
  });

  it("leaves out a cash customer's name that waits for its area", async () => {
    const names = async () => (await ok(admin, "/api/dashboard/admin-waiting")).waiting.find((w: { key: string }) => w.key === "names").count;
    const before = await names();
    const area = await prisma.masterNameRequest.create({ data: { kind: "LOCATION", name: uniq("Area "), requested_by: csm.id } });
    await prisma.masterNameRequest.create({ data: { kind: "CLIENT", name: uniq("Cash "), requested_by: csm.id, waits_for_id: area.id } });
    expect(await names()).toBe(before + 1);
    // The CSM still sees the customer among their requests, and what it waits for.
    const customer = (await mine(csm, "?kind=NEW_CLIENT")).find((r) => r.title.startsWith("Cash "));
    expect(customer).toMatchObject({ status: "WAITING", detail: `Waiting for its area to be approved: ${area.name}` });
  });
});

describe("pending tasks", () => {
  it("CSM: requests to complete, bills to ask for and leads, of their own only, and nothing that was refused", async () => {
    const u = await makeUser("CSM");
    const { order } = await makeOrder(u, { installed: true });
    await prisma.paymentRequest.create({ data: { order_id: order.id, requested_by: u.id, amount: 5, purpose: "Tape", bill_details_required: true, route: "CCM_ONLY", status: "INFO_REQUESTED", upi_id: "test@upi", idempotency_key: uniq("k") } });
    await prisma.changeRequest.create({ data: { order_id: order.id, kind: "LINE_EDIT", reason: "x", summary: "", status: "REJECTED", requested_by: u.id, decided_by: admin.id, decided_at: new Date() } });
    await prisma.clientPaymentClaim.create({ data: { order_id: order.id, kind: "ADVANCE", amount: 500, paid_on: new Date(), remarks: "Paid", photo_name: "p.jpg", photo_mime: "image/jpeg", photo_size: 1, submitted_by: u.id, status: "REJECTED", decided_by: accounts.id, decided_at: new Date(), decision_note: "Not received" } });
    const inv = await makeOrder(u);
    await prisma.invoice.create({ data: { order_id: inv.order.id, invoice_no: uniq("INV"), bill_amount: 100, billing_date: new Date(Date.now() - 200 * 86_400_000) } });
    await prisma.lead.create({ data: { lead_no: uniq("L"), company_name: "New Co", contact_name: "A", mobile: "9000000000", area_name: "X", source: "Call", requirements: "Boards", created_by: telecaller.id, csm_user_id: u.id, status: "ASSIGNED", assigned_at: new Date() } });
    const keys = Object.fromEntries((await withTasks(u)).map((g) => [g.key, g.count]));
    expect(keys).toEqual({ payments_back: 1, bill_to_ask: 1, bills_overdue: 1, leads: 1 });
    // A refusal is an answer: it stays under My Requests.
    expect((await mine(u, "?status=REJECTED")).map((r) => r.kind).sort()).toEqual(["ORDER_CHANGE", "PAYMENT_CLAIM"]);
    // Each kind says what to do.
    expect((await tasks(u)).every((g) => g.todo.length > 10)).toBe(true);
    expect(await withTasks(await makeUser("CSM"))).toEqual([]);
  });

  it("Operator and Production Executive: a line goes from one to the other when given a machine", async () => {
    const { order } = await makeOrder(csm);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    const before = (await group(executive, "to_assign"))!.count;
    expect(await withTasks(operator)).toEqual([]);
    const machine = await prisma.machine.create({ data: { name: uniq("M ") } });
    await prisma.operatorMachine.create({ data: { user_id: operator.id, machine_id: machine.id } });
    await prisma.orderItem.update({ where: { id: item.id }, data: { machine_id: machine.id, machine_assigned_at: new Date() } });
    expect((await group(executive, "to_assign"))?.count ?? 0).toBe(before - 1);
    expect(await withTasks(operator)).toMatchObject([{ key: "my_lines", count: 1, tasks: [{ title: order.order_no }] }]);
  });

  it("Production Manager: a store ready with no team, until one is booked", async () => {
    const { store } = await makeOrder(csm, { produced: true });
    const before = (await group(pm, "ready_stores"))!.count;
    const job = await prisma.workJob.create({ data: { order_id: store.order_id, start_date: new Date(todayIST()), end_date: new Date(todayIST()), stores: { create: { order_store_id: store.id } }, members: { create: { user_id: paster.id, slot_role: "PASTER", start_date: new Date(todayIST()), end_date: new Date(todayIST()) } } } });
    expect((await group(pm, "ready_stores"))?.count ?? 0).toBe(before - 1);
    // And it is the team's job for today.
    expect(await group(paster, "jobs")).toMatchObject({ count: 1, tasks: [{ link: `job/${job.id}` }] });
    await prisma.attendance.create({ data: { user_id: paster.id, day: new Date("2026-12-20"), status: "NO_LOGOUT", in_lat: 17, in_lng: 78 } });
    expect((await group(pm, "missed_logouts"))!.count).toBeGreaterThan(0);
  });

  it("Accounts, Cost Control, field staff, Designer and Telecaller each have their own", async () => {
    const { order } = await makeOrder(csm);
    const pay = (status: "CCM_REVIEW" | "PAYMENT_PENDING" | "PAID", requested_by: number) =>
      prisma.paymentRequest.create({ data: { order_id: order.id, requested_by, amount: 5, purpose: "Tape", bill_details_required: true, route: "CCM_ONLY", status, upi_id: "test@upi", idempotency_key: uniq("k"), ...(status === "PAID" ? { paid_at: new Date(), paid_amount: 5, payment_reference: "REF1" } : {}) } });
    await Promise.all([pay("CCM_REVIEW", csm.id), pay("PAYMENT_PENDING", csm.id), pay("PAID", driver.id)]);
    await prisma.billRequest.create({ data: { order_id: order.id, asked_by: csm.id } });
    await prisma.clientPaymentClaim.create({ data: { order_id: order.id, kind: "ADVANCE", amount: 500, paid_on: new Date(), remarks: "Paid", photo_name: "p.jpg", photo_mime: "image/jpeg", photo_size: 1, submitted_by: csm.id } });
    await prisma.lead.create({ data: { lead_no: uniq("L"), company_name: "Co", contact_name: "A", mobile: "9000000000", area_name: "X", source: "Call", requirements: "Boards", created_by: telecaller.id } });
    const keys = async (u: U) => (await withTasks(u)).map((g) => g.key);
    expect(await keys(accounts)).toEqual(expect.arrayContaining(["bill_requests", "payment_claims", "to_collect"]));
    expect((await group(accounts, "payment_claims"))!.to).toBe("/accountant/payments?view=claims");
    expect(await keys(cc)).toEqual(["to_approve", "to_pay", "to_close"]);
    expect(await group(driver, "bills")).toMatchObject({ count: 1 });
    expect(await keys(designer)).toEqual(["designs"]);
    expect(await group(telecaller, "leads")).toMatchObject({ count: 1 });
    expect(await tasks(admin)).not.toEqual([]);
  });

  it("shows every kind of the role, also with no tasks (owner, 2027-01-01)", async () => {
    const fresh = async (role: Parameters<typeof makeUser>[0]) => tasks(await makeUser(role));
    const csmKinds = await fresh("CSM");
    expect(csmKinds.map((g) => g.key)).toEqual([
      "sent_back", "payments_back", "photos", "bill_to_ask", "bills_overdue", "recces", "leave_cover", "leave_refused", "leads", "client_requests", "client_access",
    ]);
    for (const g of csmKinds) expect(g, g.key).toMatchObject({ count: 0, tasks: [], label: expect.stringMatching(/./), todo: expect.stringMatching(/./), to: expect.stringMatching(/^\//) });
    expect((await fresh("PRODUCTION")).map((g) => g.key)).toEqual(["sent_back", "my_lines"]);
    expect((await fresh("DRIVER")).map((g) => g.key)).toEqual(["sent_back", "jobs", "bills", "payments_back"]);
    // An approver sees each kind they may approve, whether or not one waits.
    const allowed = (await ok(head, "/api/approvals/mine")).kinds.map((k: { key: string }) => `approve_${k.key}`);
    expect(allowed.length).toBeGreaterThan(0);
    expect((await tasks(head)).map((g) => g.key)).toEqual([...allowed, "sent_back"]);
  });

  it("lists the oldest first", async () => {
    for (const g of [...(await tasks(accounts)), ...(await tasks(admin)), ...(await tasks(executive))]) {
      const at = g.tasks.flatMap((t) => (t.since ? [new Date(t.since).getTime()] : []));
      expect(at, g.key).toEqual([...at].sort((a, b) => a - b));
    }
  });

  it("the Operations Head has what they may approve", async () => {
    const { order } = await makeOrder(csm);
    await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { remarks: "Sample", remarks_set_by: csm.id, remarks_set_at: new Date() } });
    expect((await group(head, "approve_SAMPLE"))!.count).toBeGreaterThan(0);
    expect((await withTasks(head)).every((g) => g.key.startsWith("approve_"))).toBe(true);
  });

  it("line items with no rate are the Super Admin's alone, one task each", async () => {
    await prisma.media.create({ data: { name: uniq("Unpriced ") } });
    expect(await group(superAdmin, "missing_standard")).toMatchObject({ count: 1, to: "/admin/master-library?tab=media&missing=standard" });
    expect((await group(superAdmin, "missing_production"))!.tasks[0]!.title).toMatch(/^\d+ line items? ha(s|ve) no production rate$/);
    for (const u of [admin, head, csm, pm, executive, accounts, cc]) expect(JSON.stringify(await tasks(u)), u.role).not.toMatch(/standard|production rate|missing_/i);
  });

  it("a client's login has none", async () => {
    expect((await as(client).get("/api/pending-tasks")).status).toBe(403);
  });
});
