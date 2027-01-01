import { beforeAll, describe, expect, it } from "vitest";
import { recomputeOrderStatus } from "../../src/utils/order-derive";
import { addDays, parseDay, todayIST } from "../../src/utils/work-allocation";
import { addMasters, as, CLIENT_DETAILS, makeOrder, makeUser, onlyActiveCcm, prisma, reprintOf, setCsm, uniq } from "./helpers";

/**
 * Owner, 2027-01-01: "the admin can send the approvals back to make the proper changes and send it
 * again", for every request. Payments keep their own send back.
 */
type U = Awaited<ReturnType<typeof makeUser>>;
type Answer = { status: number; body: any };
let admin: U, head: U, csm: U, csm2: U, accounts: U, ccm: U, pm: U, paster: U;
const today = todayIST();
const NOTE = "Use the agreed figure";
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from("JFIF\0"), Buffer.alloc(64)]);

beforeAll(async () => {
  [admin, head, csm, csm2, accounts, ccm, pm, paster] = await Promise.all([
    makeUser("ADMIN"), makeUser("OPERATIONS_HEAD"), makeUser("CSM"), makeUser("CSM"), makeUser("ACCOUNTS"), makeUser("COST_CONTROL_MANAGER"), makeUser("OPERATION_MANAGER"), makeUser("PASTER"),
  ]);
  await onlyActiveCcm(ccm);
  await addMasters({ media: ["Flex"], locations: ["Hyderabad"] });
});

const ok = (r: Answer, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const returns = async (u: U) => ok(await as(u).get("/api/my-requests/returns")).returns as any[];
const backOf = (source: string, ref_id: number) => prisma.approvalReturn.findUnique({ where: { source_ref_id: { source, ref_id } } });
const firstLine = (order_id: number) => prisma.orderItem.findFirstOrThrow({ where: { order_id }, orderBy: { id: "asc" } });

/** The one sent back to `u` for this request, checked the same way for every kind. */
async function checkBack(u: U, source: string, refId: number, note = NOTE) {
  const row = await backOf(source, refId);
  expect(row, source).toMatchObject({ user_id: u.id, note, resolved_at: null, new_ref_id: null });
  const shown = (await returns(u)).find((r) => r.id === row!.id);
  expect(shown, source).toMatchObject({ source, note });
  expect(shown.ask, `${source} can be filled in again`).not.toBeNull();
  const bell = await prisma.notification.findMany({ where: { user_id: u.id, link: `sent-back/${row!.id}` } });
  expect(bell.map((n) => n.title).join(), source).toMatch(/^Sent back: /);
  expect(bell[0]!.body).toContain(note);
  expect(await prisma.notification.count({ where: { user_id: u.id, title: { contains: "rejected" } } }), source).toBe(0);
  const tasks = ok(await as(u).get("/api/pending-tasks"));
  expect(JSON.stringify(tasks)).toContain(`sent-back/${row!.id}`);
  return shown as { id: number; ask: any; asked: string };
}
/** The corrected one took its place, once. */
async function checkResolved(u: U, source: string, refId: number, newId: number) {
  expect(await backOf(source, refId), source).toMatchObject({ new_ref_id: newId, resolved_at: expect.any(Date) });
  expect((await returns(u)).some((r) => r.source === source && r.ref_id === refId)).toBe(false);
}

/** Each kind: ask, send back, ask again. `again` gets the send back's id and prefill. */
interface Case {
  source: string;
  by: () => U;
  ask: (extra: object) => Promise<{ id: number; res: Answer }>;
  sendBack: (id: number, body: object) => Promise<Answer>;
  /** What the note is called in the reject's body. */
  noteKey?: string;
  closed: (id: number) => Promise<string>;
  /** A list of this kind, which says sent back and not only rejected. */
  listed?: [who: U, path: string];
}
/** The row with this id marked sent back, wherever the list puts it. */
const marked = (body: any, id: number): boolean =>
  !!body && typeof body === "object" && ((body.id === id && body.sent_back === true) || Object.values(body).some((v) => marked(v, id)));
const person = () => makeUser("CSM");
const cases: Record<string, () => Promise<Case>> = {
  "an order change": async () => {
    const { order } = await makeOrder(csm);
    return {
      source: "change", by: () => csm,
      ask: async (extra) => { const res = await as(csm).post(`/api/orders/${order.id}/change-requests`).send({ kind: "OTHER", reason: "Move the board to the left wall", ...extra }); return { id: res.body.request?.id, res }; },
      sendBack: (id, b) => as(admin).post(`/api/change-requests/${id}/reject`).send(b),
      closed: async (id) => (await prisma.changeRequest.findUniqueOrThrow({ where: { id } })).status,
    };
  },
  "a new name": async () => ({
    source: "name", by: () => csm, listed: [csm, "/api/master-library/requests"],
    ask: async (extra) => { const res = await as(csm).post("/api/master-library/requests").send({ kind: "LOCATION", name: uniq("Area "), details: { locality: "LOCAL", district: "Hyderabad", state: "Telangana" }, ...extra }); return { id: res.body.request?.id, res }; },
    sendBack: (id, b) => as(admin).post(`/api/master-library/requests/${id}/reject`).send(b),
    noteKey: "reason",
    closed: async (id) => (await prisma.masterNameRequest.findUniqueOrThrow({ where: { id } })).status,
  }),
  "borrowing a client": async () => {
    const name = uniq("Lent ");
    await addMasters({ clients: [name] });
    const client = await setCsm({ name }, { csm_user_id: csm2.id });
    return {
      source: "client_access", by: () => csm, listed: [csm, "/api/client-access"],
      ask: async (extra) => { const res = await as(csm).post("/api/client-access").send({ client_id: client.id, reason: "Owner on leave", ...extra }); return { id: res.body.id, res }; },
      sendBack: (id, b) => as(csm2).post(`/api/client-access/${id}/reject`).send(b),
      closed: async (id) => (await prisma.clientAccessRequest.findUniqueOrThrow({ where: { id } })).status,
    };
  },
  "an order for a client on hold": async () => {
    const name = uniq("Held ");
    await addMasters({ clients: [name] });
    await prisma.order.create({ data: { order_no: uniq("OLD"), client_name: name, date: new Date(Date.now() - 95 * 86400_000), creator_name: "x", status: "Active" } });
    return {
      source: "order_block", by: () => csm, listed: [csm, "/api/order-blocks/exceptions"],
      ask: async (extra) => { const res = await as(csm).post("/api/order-blocks/exceptions").send({ client_name: name, reason: "Urgent launch", ...extra }); return { id: res.body.exception?.id, res }; },
      sendBack: (id, b) => as(admin).post(`/api/order-blocks/exceptions/${id}/reject`).send(b),
      closed: async (id) => (await prisma.orderBlockException.findUniqueOrThrow({ where: { id } })).status,
    };
  },
  "a lump-sum order": async () => {
    const name = uniq("Lump ");
    await addMasters({ clients: [name] });
    await setCsm({ name }, { csm_user_id: csm.id });
    return {
      source: "lump_sum", by: () => csm, listed: [csm, "/api/lump-sum"],
      ask: async (extra) => { const res = await as(csm).post("/api/lump-sum").send({ client_name: name, store_name: "Main", location: "Hyderabad", description: "Full shop branding", amount: 50000, ...extra }); return { id: res.body.request?.id ?? res.body.id, res }; },
      sendBack: (id, b) => as(admin).post(`/api/lump-sum/${id}/reject`).send(b),
      closed: async (id) => (await prisma.lumpSumRequest.findUniqueOrThrow({ where: { id } })).status,
    };
  },
  "a credit note": async () => {
    const { order, store } = await makeOrder(csm, { installed: true, produced: true });
    const inv = ok(await as(accounts).post(`/api/orders/${order.id}/invoices`).send({ invoice_no: uniq("B"), bill_amount: 1000, billing_date: today, store_ids: [store.id] }), 201);
    return {
      source: "credit_note", by: () => csm, listed: [csm, `/api/billing/orders/${order.id}/credit-notes`],
      ask: async (extra) => { const res = await as(csm).post("/api/billing/credit-notes").send({ invoice_id: inv.id, kind: "REDUCE", amount: 100, reason: "Wrong size printed", ...extra }); return { id: res.body.id, res }; },
      sendBack: (id, b) => as(admin).post(`/api/billing/credit-notes/${id}/reject`).send(b),
      noteKey: "reason",
      closed: async (id) => (await prisma.creditNote.findUniqueOrThrow({ where: { id } })).status,
    };
  },
  "a visit": async () => {
    const u = await person();
    return {
      source: "csm_day", by: () => u, listed: [u, "/api/csm-requests/days"],
      ask: async (extra) => { const res = await as(u).post("/api/csm-requests/days").send({ kind: "VISIT", day: today, reason: "Measure the site", client_name: "Big C", area: "Kurnool", ...extra }); return { id: res.body.request?.id, res }; },
      sendBack: (id, b) => as(admin).post(`/api/csm-requests/days/${id}/reject`).send(b),
      closed: async (id) => (await prisma.csmDayRequest.findUniqueOrThrow({ where: { id } })).status,
    };
  },
  "a CSM's leave": async () => {
    const [u, cover] = [await person(), await person()];
    return {
      source: "csm_leave", by: () => u, listed: [u, "/api/csm-requests/leaves"],
      ask: async (extra) => {
        const day = addDays(today, 10);
        const res = await as(u).post("/api/csm-requests/leaves").send({ from: day, to: day, reason: "Family function", cover_id: cover.id, ...extra });
        const id = res.body.request?.id ?? res.body.leave?.id;
        if (res.status === 201) ok(await as(cover).post(`/api/csm-requests/leaves/${id}/accept`).send({}));
        return { id, res };
      },
      sendBack: (id, b) => as(admin).post(`/api/csm-requests/leaves/${id}/reject`).send(b),
      closed: async (id) => (await prisma.csmLeave.findUniqueOrThrow({ where: { id } })).status,
    };
  },
  "a field team member's leave": async () => {
    const u = await makeUser("PASTER");
    return {
      source: "leave", by: () => u, listed: [u, "/api/my/leave"],
      ask: async (extra) => { const res = await as(u).post("/api/my/leave").send({ from_date: addDays(today, 5), reason: "Going home", ...extra }); return { id: res.body.id ?? res.body.leave?.id, res }; },
      sendBack: (id, b) => as(pm).put(`/api/leave/${id}/decision`).send({ status: "REJECTED", ...b }),
      noteKey: "reason",
      closed: async (id) => (await prisma.leaveRecord.findUniqueOrThrow({ where: { id } })).status,
    };
  },
  "a custom job": async () => ({
    source: "custom_job", by: () => paster, listed: [paster, "/api/my/custom-jobs"],
    ask: async (extra) => { const res = await as(paster).post("/api/my/custom-jobs").send({ name: "Reliance Smart", area_name: "Hyderabad", work_date: today, ...extra }); return { id: res.body.id, res }; },
    sendBack: (id, b) => as(pm).post(`/api/custom-jobs/${id}/reject`).send(b),
    noteKey: "reason",
    closed: async (id) => (await prisma.customJobRequest.findUniqueOrThrow({ where: { id } })).status,
  }),
  "a chat group": async () => ({
    source: "chat_group", by: () => csm,
    ask: async (extra) => { const res = await as(csm).post("/api/chat/groups").send({ name: uniq("Group "), member_ids: [csm2.id], ...extra }); return { id: res.body.id, res }; },
    sendBack: (id, b) => as(admin).post(`/api/chat/groups/${id}/reject`).send(b),
    noteKey: "reason",
    closed: async (id) => (await prisma.chatRoom.findUniqueOrThrow({ where: { id } })).status,
  }),
  "a bank": async () => ({
    source: "bank", by: () => ccm, listed: [admin, "/api/banks"],
    ask: async (extra) => { const res = await as(ccm).post("/api/banks").send({ account_name: "Test Account", account_number: "000000000001", bank_name: "Test Bank", ifsc: "TEST0000001", short_name: uniq("Bank "), ...extra }); return { id: res.body.bank?.id, res }; },
    sendBack: (id, b) => as(admin).post(`/api/banks/${id}/reject`).send(b),
    noteKey: "reason",
    closed: async (id) => (await prisma.bankAccount.findUniqueOrThrow({ where: { id } })).status,
  }),
};

describe("Sent back, corrected and sent again", () => {
  it.each(Object.keys(cases))("%s", async (name) => {
    const c = await cases[name]!();
    const u = c.by();
    const key = c.noteKey ?? "note";
    const first = await c.ask({});
    ok(first.res, 201);
    expect((await c.sendBack(first.id, { [key]: "a", send_back: true })).status, "the note is needed").toBe(400);
    expect(await backOf(c.source, first.id)).toBeNull();
    ok(await c.sendBack(first.id, { [key]: NOTE, send_back: true }));
    expect(await c.closed(first.id)).toMatch(/REJECTED/i);
    if (c.listed) expect(marked(ok(await as(c.listed[0]).get(c.listed[1])), first.id), "the list says sent back").toBe(true);
    const shown = await checkBack(u, c.source, first.id);
    expect((await c.sendBack(first.id, { [key]: NOTE, send_back: true })).status, "only once").toBeGreaterThanOrEqual(400);

    // Another person's, another kind's or an unknown send back is refused, and nothing is saved by it.
    const other = await prisma.approvalReturn.create({ data: { source: c.source, ref_id: 9_000_000 + shown.id, note: "Someone else's", user_id: admin.id } });
    expect((await c.ask({ return_id: other.id })).res.status).toBe(409);
    const again = await c.ask({ return_id: shown.id });
    ok(again.res, 201);
    await checkResolved(u, c.source, first.id, again.id);
  });

  it("an amount and a close short, through the approver's own button too", async () => {
    const { order, store } = await makeOrder(csm);
    const ask = { order_store_id: store.id, type: "ExtraAmount", amount: 200, reason: "Agreed with the client" };
    const a = ok(await as(csm).post(`/api/orders/${order.id}/adjustments`).send(ask), 201);
    expect((await as(csm2).post(`/api/approvals/adjustment/${a.id}/reject`).send({ note: NOTE, send_back: true })).status).toBeGreaterThanOrEqual(403);
    expect((await as(head).post(`/api/change-requests/adjustment/${a.id}/send-back`).send({ note: NOTE })).status).toBe(403);
    expect((await as(head).post(`/api/approvals/adjustment/${a.id}/reject`).send({ send_back: true })).body.message).toBe("Write what they must correct.");
    ok(await as(head).post(`/api/approvals/adjustment/${a.id}/reject`).send({ note: NOTE, send_back: true }));
    const shown = await checkBack(csm, "adjustment", a.id);
    expect(shown.ask).toMatchObject({ order_id: order.id, type: "ExtraAmount", amount: 200, order_store_id: store.id });
    // Another CSM cannot send it again or drop it.
    for (const what of ["again", "drop"]) expect((await as(csm2).post(`/api/my-requests/returns/${shown.id}/${what}`).send({ ...ask, amount: 150 })).status).toBe(404);
    expect((await as(csm).post(`/api/my-requests/returns/${shown.id}/again`).send({ ...ask, amount: -4 })).status).toBe(400);
    expect((await backOf("adjustment", a.id))!.resolved_at).toBeNull();
    const again = ok(await as(csm).post(`/api/my-requests/returns/${shown.id}/again`).send({ ...ask, amount: 150 }), 201);
    await checkResolved(csm, "adjustment", a.id, again.id);
    expect((await as(csm).post(`/api/my-requests/returns/${shown.id}/again`).send(ask)).status).toBe(409);

    const { order: built } = await makeOrder(csm, { installed: true, produced: true });
    ok(await as(accounts).post(`/api/orders/${built.id}/invoices`).send({ invoice_no: uniq("S"), bill_amount: 500, billing_date: today, store_ids: [] }), 201);
    const c = ok(await as(accounts).post(`/api/orders/${built.id}/close-requests`).send({ reason: "Client will not pay the rest" }), 201).request;
    ok(await as(admin).post(`/api/change-requests/close_short/${c.id}/send-back`).send({ note: NOTE }));
    const short = await checkBack(accounts, "close_short", c.id);
    const r = ok(await as(accounts).post(`/api/my-requests/returns/${short.id}/again`).send({ reason: "Client signed for it, paper attached in chat" }), 201);
    await checkResolved(accounts, "close_short", c.id, r.request.id);
  });

  it("a line's remark and a reprint, with what was asked filled in", async () => {
    const { order } = await makeOrder(csm);
    const item = await firstLine(order.id);
    const url = `/api/orders/${order.id}/items/${item.id}/adjustment-request`;
    ok(await as(csm).post(url).send({ type: "FreeOfCost", reason: "First board is free" }));
    ok(await as(admin).post(`/api/change-requests/line_remark/${item.id}/send-back`).send({ note: NOTE }));
    expect(await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ remarks: null, remarks_confirmed: false });
    const plain = await checkBack(csm, "line_remark", item.id);
    expect(plain.ask).toMatchObject({ order_id: order.id, item_id: item.id, type: "FreeOfCost", reason: "First board is free", reprint_item: null });
    ok(await as(csm).post(`/api/my-requests/returns/${plain.id}/again`).send({ type: "FreeOfCost", reason: "Approved by the owner on call" }));
    await checkResolved(csm, "line_remark", item.id, item.id);

    const { order: o2 } = await makeOrder(csm);
    const old = await firstLine(o2.id);
    const line = await reprintOf(old.id, { qty: 2 });
    const redo = ok(await as(csm).post(`/api/orders/${o2.id}/items/${old.id}/adjustment-request`).send({ type: "Reprint", reason: "Colour is wrong", reprint_item: line }));
    ok(await as(head).post(`/api/approvals/line_remark/${redo.id}/reject`).send({ note: NOTE, send_back: true }));
    const back = await checkBack(csm, "line_remark", redo.id);
    expect(back.ask).toMatchObject({ order_id: o2.id, item_id: old.id, type: "Reprint", reason: "Colour is wrong", urgent: false, reprint_item: { media: "Flex", qty: 2, rate: 10 } });
    const again = ok(await as(csm).post(`/api/my-requests/returns/${back.id}/again`).send({ type: "Reprint", reason: "Colour is wrong, photo in chat", reprint_item: { ...line, qty: 1 } }));
    expect(again.redo_state).toBe("PENDING");
    await checkResolved(csm, "line_remark", redo.id, again.id);
  });

  it("a client's payment is corrected in place", async () => {
    const u = await makeUser("CSM");
    const { order, store } = await makeOrder(u, { installed: true, produced: true });
    ok(await as(accounts).post(`/api/orders/${order.id}/invoices`).send({ invoice_no: uniq("P"), bill_amount: 1000, billing_date: today, store_ids: [store.id] }), 201);
    const body = { order_id: order.id, kind: "PARTIAL", amount: 300, paid_on: today, method: "UPI", reference: uniq("utr"), remarks: "Paid by the store manager", photo: { name: "slip.jpg", data: Buffer.concat([JPG, Buffer.from(uniq("p"))]).toString("base64") } };
    const made = ok(await as(u).post("/api/billing/claims").send(body), 201);
    const c = made.claim ?? made;
    ok(await as(accounts).post(`/api/billing/claims/${c.id}/reject`).send({ seen_at: c.updated_at, reason: NOTE, send_back: true }));
    const shown = await checkBack(u, "payment_claim", c.id);
    expect(shown.ask).toEqual({ claim_id: c.id, order_id: order.id });
    ok(await as(u).put(`/api/billing/claims/${c.id}`).send({ ...body, amount: 250 }));
    await checkResolved(u, "payment_claim", c.id, c.id);

    // Sent back again, dropped, corrected later after all, and this time rejected for good.
    const row = () => prisma.clientPaymentClaim.findUniqueOrThrow({ where: { id: c.id } });
    const list = async () => ok(await as(accounts).get(`/api/billing/orders/${order.id}/claims`)).claims.find((x: any) => x.id === c.id);
    ok(await as(accounts).post(`/api/billing/claims/${c.id}/reject`).send({ seen_at: (await row()).updated_at, reason: NOTE, send_back: true }));
    expect((await list()).sent_back).toBe(true);
    ok(await as(u).post(`/api/my-requests/returns/${shown.id}/drop`).send({}));
    expect((await list()).sent_back, "dropped, it was still sent back").toBe(true);
    await prisma.approvalReturn.update({ where: { id: shown.id }, data: { returned_at: new Date(Date.now() - 3600_000) } });
    ok(await as(u).put(`/api/billing/claims/${c.id}`).send({ ...body, amount: 260 }));
    ok(await as(accounts).post(`/api/billing/claims/${c.id}/reject`).send({ seen_at: (await row()).updated_at, reason: "Never received" }));
    expect(await list()).toMatchObject({ status: "REJECTED" });
    expect((await list()).sent_back).toBeUndefined();
  });

  it("overtime waits again with new remarks", async () => {
    const e = await prisma.overtimeEntry.create({ data: { user_id: paster.id, work_date: parseDay(today), start_time: "19:00", end_time: "20:00", minutes: 60, start_minute: 29_000_000, remarks: "Work" } });
    ok(await as(admin).put("/api/overtime/decision").send({ ids: [e.id], status: "REJECTED", reason: NOTE, send_back: true }));
    const shown = await checkBack(paster, "overtime", e.id);
    expect((await as(paster).post(`/api/my-requests/returns/${shown.id}/again`).send({ remarks: "" })).status).toBe(400);
    ok(await as(paster).post(`/api/my-requests/returns/${shown.id}/again`).send({ remarks: "Fixed the Kurnool board till 8" }), 201);
    expect(await prisma.overtimeEntry.findUniqueOrThrow({ where: { id: e.id } })).toMatchObject({ status: "PENDING", remarks: "Fixed the Kurnool board till 8", decided_by: null, reject_reason: null });
    await checkResolved(paster, "overtime", e.id, e.id);
  });

  it("rates on a client's card go back and come again together", async () => {
    const [client, a, b] = [uniq("Rated "), uniq("Vinyl "), uniq("Board ")];
    await addMasters({ clients: [client], media: [a, b] });
    await prisma.media.updateMany({ where: { name: { in: [a, b] } }, data: { standard_rate: 100 } });
    await setCsm({ name: client }, { csm_user_id: csm.id });
    const clientId = (await prisma.client.findUniqueOrThrow({ where: { name: client } })).id;
    for (const [media, rate] of [[a, 40], [b, 60]] as const) ok(await as(csm).post("/api/rate-cards").send({ client_name: client, media, rate }), 201);
    ok(await as(admin).post(`/api/rate-cards/clients/${clientId}/reject`).send({ note: NOTE, send_back: true }));
    const cards = await prisma.rateCard.findMany({ where: { client_id: clientId }, orderBy: { id: "asc" } });
    expect(cards.map((c) => c.status)).toEqual(["REJECTED", "REJECTED"]);
    const shown = await checkBack(csm, "rate_card", cards[0]!.id);
    expect(shown.ask.rates.map((r: any) => [r.media, r.rate])).toEqual([[a, 40], [b, 60]]);
    expect((await as(csm).post(`/api/my-requests/returns/${shown.id}/again`).send({ rates: [{ media: a, rate: 45 }, { media: a, rate: 46 }] })).status).toBe(400);
    ok(await as(csm).post(`/api/my-requests/returns/${shown.id}/again`).send({ rates: [{ media: a, rate: 45 }, { media: b, rate: 65 }] }), 201);
    const now = await prisma.rateCard.findMany({ where: { client_id: clientId, status: "PENDING" }, orderBy: { id: "asc" } });
    expect(now.map((c) => Number(c.rate))).toEqual([45, 65]);
    await checkResolved(csm, "rate_card", cards[0]!.id, now[0]!.id);
  });

  it("a rate below the allowed one takes the allowed rate meanwhile, and the corrected one after", async () => {
    const [client, media] = [uniq("Low "), uniq("Star ")];
    await addMasters({ clients: [client], media: [media] });
    await setCsm({ name: client }, { csm_user_id: csm.id });
    await prisma.media.update({ where: { name: media }, data: { standard_rate: 100 } });
    ok(await as(csm).post("/api/orders").send({ client_name: client, date: today, low_rate_reason: "Agreed with the client", stores: [{ store_name: "Main", location: "Hyderabad", items: [{ media, width_inches: 120, height_inches: 12, qty: 1, rate: 50 }] }] }), 201);
    const order = await prisma.order.findFirstOrThrow({ where: { client_name: client } });
    const line = await firstLine(order.id);
    expect(line.low_rate_state).toBe("PENDING");
    ok(await as(admin).post(`/api/rate-cards/low-rates/${order.id}/reject`).send({ note: NOTE, send_back: true }));
    expect(Number((await firstLine(order.id)).rate)).toBe(100);
    const shown = await checkBack(csm, "low_rate", line.id);
    expect(shown.ask).toMatchObject({ reason: "Agreed with the client", lines: [{ id: line.id, asked: 50, rate: 100 }] });
    const r = ok(await as(csm).post(`/api/my-requests/returns/${shown.id}/again`).send({ reason: "Owner agreed on call", rates: [{ id: line.id, rate: 80 }] }), 201);
    expect(r.waiting).toBe(1);
    const now = await firstLine(order.id);
    expect([Number(now.rate), Number(now.amount), now.low_rate_state, Number(now.low_rate_asked), now.low_rate_reason]).toEqual([80, 800, "PENDING", 80, "Owner agreed on call"]);
    await checkResolved(csm, "low_rate", line.id, line.id);

    // Sent back once more: only the order's CSM may ask, never above the allowed rate, and the allowed rate itself settles it.
    ok(await as(admin).post(`/api/rate-cards/low-rates/${order.id}/reject`).send({ note: NOTE, send_back: true }));
    const back = (await backOf("low_rate", line.id))!;
    const again = (rate: number) => as(csm).post(`/api/my-requests/returns/${back.id}/again`).send({ reason: "Owner agreed on call", rates: [{ id: line.id, rate }] });
    await prisma.order.update({ where: { id: order.id }, data: { created_by: csm2.id } });
    expect((await again(80)).status).toBe(403);
    await prisma.order.update({ where: { id: order.id }, data: { created_by: csm.id } });
    const above = await again(130);
    expect([above.status, above.body.message]).toEqual([400, expect.stringContaining("edit the line on the order")]);
    expect(Number((await firstLine(order.id)).rate)).toBe(100);
    expect((await backOf("low_rate", line.id))!.resolved_at).toBeNull();
    expect(ok(await again(100), 201).waiting).toBe(0);
    expect(await firstLine(order.id)).toMatchObject({ low_rate_state: "CHANGED" });
    await checkResolved(csm, "low_rate", line.id, line.id);
  });

  it("the customers waiting for an area sent back go on waiting, for the corrected one", async () => {
    const ask = (extra: object = {}) => as(csm).post("/api/master-library/requests").send({ kind: "LOCATION", name: uniq("Nagar "), details: { locality: "LOCAL", district: "Hyderabad", state: "Telangana" }, ...extra });
    const waiting = (area: number) => prisma.masterNameRequest.create({ data: { kind: "CLIENT", name: uniq("Ravi "), requested_by: csm2.id, waits_for_id: area, details: { is_cash: true, contact_number: "9000000000" } } });
    const now = (id: number) => prisma.masterNameRequest.findUniqueOrThrow({ where: { id } });
    const sendBack = async (id: number) => { ok(await as(admin).post(`/api/master-library/requests/${id}/reject`).send({ reason: NOTE, send_back: true })); return (await backOf("name", id))!; };
    const area = ok(await ask(), 201).request.id as number;
    const customer = await waiting(area);
    const back = await sendBack(area);
    expect(await now(customer.id)).toMatchObject({ status: "PENDING", waits_for_id: area });
    const again = ok(await ask({ return_id: back.id }), 201).request.id as number;
    expect(await now(customer.id)).toMatchObject({ status: "PENDING", waits_for_id: again });
    // Dropped instead, they are turned down, and whoever asked hears of it.
    const second = await sendBack(again);
    ok(await as(csm).post(`/api/my-requests/returns/${second.id}/drop`).send({}));
    expect(await now(customer.id)).toMatchObject({ status: "REJECTED", reject_reason: "Its area is no longer asked for." });
    expect(await prisma.notification.count({ where: { user_id: csm2.id, title: { contains: customer.name } } })).toBe(1);
    // A plain reject turns them down with the area, as before.
    const third = ok(await ask(), 201).request.id as number;
    const other = await waiting(third);
    ok(await as(admin).post(`/api/master-library/requests/${third}/reject`).send({ reason: "Not a place" }));
    expect(await now(other.id)).toMatchObject({ status: "REJECTED", reject_reason: "Not a place" });
  });
});

describe("What a send back does and does not do", () => {
  const askOther = async (orderId: number, extra: object = {}) => ok(await as(csm).post(`/api/orders/${orderId}/change-requests`).send({ kind: "OTHER", reason: "Move the board", ...extra }), 201).request.id as number;

  it("reads as sent back, never as rejected, in both lists and the logs", async () => {
    const { order } = await makeOrder(csm);
    const id = await askOther(order.id);
    ok(await as(admin).post(`/api/change-requests/${id}/reject`).send({ note: NOTE, send_back: true }));
    const back = (await backOf("change", id))!;
    const mine = ok(await as(csm).get("/api/my-requests")).rows.find((e: any) => e.source === "change" && e.id === id);
    expect(mine).toMatchObject({ status: "RETURNED", note: NOTE, link: `sent-back/${back.id}` });
    const log = ok(await as(admin).get(`/api/approvals-history?q=${order.order_no}`)).rows.find((e: any) => e.source === "change" && e.id === id);
    expect(log.status).toBe("RETURNED");
    expect(log.link).not.toContain("sent-back");
    const decided = ok(await as(admin).get(`/api/change-requests?status=decided`)).requests.find((r: any) => r.source === "change" && r.id === id);
    expect(decided.status).toBe("RETURNED");
    expect(ok(await as(csm).get(`/api/orders/${order.id}/change-requests`)).requests[0].status).toBe("RETURNED");
    // A plain reject stays a reject, and is no pending task.
    const no = await askOther(order.id);
    ok(await as(admin).post(`/api/change-requests/${no}/reject`).send({ note: "Not possible" }));
    expect(await backOf("change", no)).toBeNull();
    expect(ok(await as(csm).get("/api/my-requests")).rows.find((e: any) => e.source === "change" && e.id === no).status).toBe("REJECTED");
  });

  it("opens read only for the Operations Head, who may not send it back without the permission", async () => {
    const { order } = await makeOrder(csm);
    const id = await askOther(order.id);
    expect(ok(await as(head).get(`/api/change-requests/view/change/${id}`)).request).toMatchObject({ id, status: "PENDING" });
    expect((await as(head).post(`/api/change-requests/${id}/reject`).send({ note: NOTE, send_back: true })).status).toBe(403);
    expect((await as(head).post(`/api/approvals/change/${id}/reject`).send({ note: NOTE, send_back: true })).status).toBe(404);
    expect(await backOf("change", id)).toBeNull();
  });

  it("counts for the menu until it is sent again or dropped", async () => {
    const u = await makeUser("CSM");
    const { order } = await makeOrder(u);
    const made = ok(await as(u).post(`/api/orders/${order.id}/change-requests`).send({ kind: "OTHER", reason: "Move the board" }), 201).request.id;
    const count = async () => {
      const { groups, total } = ok(await as(u).get("/api/pending-tasks"));
      return { total, back: groups.find((k: any) => k.key === "sent_back")?.count ?? 0 };
    };
    const before = await count();
    ok(await as(admin).post(`/api/change-requests/${made}/reject`).send({ note: NOTE, send_back: true }));
    const during = await count();
    expect([during.back, during.total - before.total]).toEqual([1, 1]);
    const [back] = await returns(u);
    ok(await as(u).post(`/api/my-requests/returns/${back.id}/drop`).send({}));
    expect(await count()).toEqual(before);
    expect((await as(u).post(`/api/my-requests/returns/${back.id}/drop`).send({})).status).toBe(409);
    expect((await as(u).post(`/api/orders/${order.id}/change-requests`).send({ kind: "OTHER", reason: "Move it", return_id: back.id })).status).toBe(409);
  });

  /** An order of one Free of Cost line, not fitted yet, with a request on it. */
  const free = async () => {
    const { order } = await makeOrder(csm);
    await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { remarks: "FreeOfCost", remarks_confirmed: true, production_completed: true } });
    return { order, id: await askOther(order.id) };
  };
  const status = async (id: number) => (await prisma.order.findUniqueOrThrow({ where: { id } })).status;
  const fit = async (id: number) => {
    await prisma.orderStore.updateMany({ where: { order_id: id }, data: { installed_at: new Date() } });
    await prisma.orderItem.updateMany({ where: { order_id: id }, data: { installed_at: new Date() } });
    await prisma.$transaction((tx) => recomputeOrderStatus(tx, id));
  };

  it("keeps a free order open for the correction, even when it is fitted meanwhile", async () => {
    const a = await free();
    ok(await as(admin).post(`/api/change-requests/${a.id}/reject`).send({ note: NOTE, send_back: true }));
    await prisma.$transaction((tx) => recomputeOrderStatus(tx, a.order.id));
    await fit(a.order.id);
    expect(await status(a.order.id)).toBe("Installed");
    const again = await askOther(a.order.id, { return_id: (await backOf("change", a.id))!.id });
    expect(await status(a.order.id)).toBe("Installed");
    ok(await as(admin).post(`/api/change-requests/${again}/reject`).send({ note: "Not possible" }));
    expect(await status(a.order.id), "nothing more is to come").toBe("Completed");

    const b = await free();
    ok(await as(admin).post(`/api/change-requests/${b.id}/reject`).send({ note: NOTE, send_back: true }));
    await fit(b.order.id);
    ok(await as(csm).post(`/api/my-requests/returns/${(await backOf("change", b.id))!.id}/drop`).send({}));
    expect(await status(b.order.id), "dropped").toBe("Completed");
  });

  it("does not close an order the Admin reopened when its send back is dropped", async () => {
    const a = await free();
    ok(await as(admin).post(`/api/change-requests/${a.id}/reject`).send({ note: "Not possible" }));
    await fit(a.order.id);
    expect(await status(a.order.id)).toBe("Completed");
    await prisma.order.update({ where: { id: a.order.id }, data: { status: "Installed", closed_at: null, closed_auto: false, hold_auto_close: true } });
    const id = await askOther(a.order.id);
    ok(await as(admin).post(`/api/change-requests/${id}/reject`).send({ note: NOTE, send_back: true }));
    ok(await as(csm).post(`/api/my-requests/returns/${(await backOf("change", id))!.id}/drop`).send({}));
    expect(await prisma.order.findUniqueOrThrow({ where: { id: a.order.id } })).toMatchObject({ status: "Installed", hold_auto_close: true });
  });

  it("waits for an approval that has begun: no reject, send back or withdrawal lands in its middle", async () => {
    const { order } = await makeOrder(csm);
    const id = await askOther(order.id);
    await prisma.changeRequest.update({ where: { id }, data: { decided_by: admin.id, decided_at: new Date() } });
    for (const extra of [{}, { send_back: true }]) expect((await as(admin).post(`/api/change-requests/${id}/reject`).send({ note: NOTE, ...extra })).status).toBe(409);
    expect((await as(csm).post(`/api/change-requests/${id}/cancel`).send({})).status).toBe(409);
    expect((await prisma.changeRequest.findUniqueOrThrow({ where: { id } })).status).toBe("PENDING");
    expect(await backOf("change", id)).toBeNull();
  });

  it("a line sent back long ago can still be asked for again", async () => {
    const { order } = await makeOrder(csm);
    const item = await firstLine(order.id);
    ok(await as(csm).post(`/api/orders/${order.id}/items/${item.id}/adjustment-request`).send({ type: "FreeOfCost", reason: "First board is free" }));
    ok(await as(admin).post(`/api/change-requests/line_remark/${item.id}/send-back`).send({ note: NOTE }));
    const back = (await backOf("line_remark", item.id))!;
    // A month and 120,000 changes later.
    await prisma.$executeRaw`UPDATE "AuditLog" SET changed_at = changed_at - interval '30 days'`;
    await prisma.$executeRaw`UPDATE "ApprovalReturn" SET returned_at = returned_at - interval '30 days' WHERE id = ${back.id}`;
    await prisma.$executeRaw`INSERT INTO "AuditLog" (table_name, record_id, action, changed_at) SELECT 'Filler', g, 'UPDATE', (SELECT max(changed_at) FROM "AuditLog") + g * interval '20 seconds' FROM generate_series(1, 120000) g`;
    try {
      const at = Date.now();
      const shown = (await returns(csm)).find((r) => r.id === back.id);
      expect(shown.ask).toMatchObject({ item_id: item.id, type: "FreeOfCost", reason: "First board is free" });
      expect(Date.now() - at, "no slow scan").toBeLessThan(2_000);
    } finally {
      await prisma.$executeRaw`DELETE FROM "AuditLog" WHERE table_name = 'Filler'`;
    }
  });

  it("is refused for an urgent reprint already being printed, and when the asker has left", async () => {
    const { order } = await makeOrder(csm);
    const item = await firstLine(order.id);
    const redo = ok(await as(csm).post(`/api/orders/${order.id}/items/${item.id}/adjustment-request`).send({ type: "Reprint", urgent: true, reason: "Shop opens tomorrow", reprint_item: await reprintOf(item.id) }));
    await prisma.orderItem.update({ where: { id: redo.id }, data: { production_completed: true } });
    const no = await as(admin).post(`/api/change-requests/line_remark/${redo.id}/send-back`).send({ note: NOTE });
    expect([no.status, no.body.message]).toEqual([409, "Its printing has begun, so it cannot be sent back. Approve or reject it."]);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: redo.id } })).redo_state).toBe("PENDING");

    const gone = await makeUser("CSM");
    const { order: theirs } = await makeOrder(gone);
    const id = ok(await as(gone).post(`/api/orders/${theirs.id}/change-requests`).send({ kind: "OTHER", reason: "Move the board" }), 201).request.id;
    await prisma.user.update({ where: { id: gone.id }, data: { is_active: false } });
    expect((await as(admin).post(`/api/change-requests/${id}/reject`).send({ note: NOTE, send_back: true })).status).toBe(409);
    expect((await prisma.changeRequest.findUniqueOrThrow({ where: { id } })).status).toBe("PENDING");
  });

  it("is answered once when two Admins press at the same moment, and once when it is sent again twice", async () => {
    const { order, store } = await makeOrder(csm);
    const id = await askOther(order.id);
    const two = await Promise.all([1, 2].map(() => as(admin).post(`/api/change-requests/${id}/reject`).send({ note: NOTE, send_back: true })));
    expect(two.map((r) => r.status).sort()).toEqual([200, 409]);

    const ask = { order_store_id: store.id, type: "ExtraAmount", amount: 200, reason: "Agreed with the client" };
    const a = ok(await as(csm).post(`/api/orders/${order.id}/adjustments`).send(ask), 201);
    ok(await as(admin).post(`/api/change-requests/adjustment/${a.id}/send-back`).send({ note: NOTE }));
    const back = (await backOf("adjustment", a.id))!;
    const again = await Promise.all([1, 2].map(() => as(csm).post(`/api/my-requests/returns/${back.id}/again`).send(ask)));
    expect(again.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.orderAdjustment.count({ where: { order_id: order.id, status: "Requested" } })).toBe(1);
  });
});
