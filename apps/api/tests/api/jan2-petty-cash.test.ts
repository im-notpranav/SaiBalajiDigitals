import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { ensureGeneralOrders } from "../../src/utils/general-expenses";
import { objectStore } from "../../src/utils/object-store";
import { addDays, todayIST } from "../../src/utils/work-allocation";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** Petty cash (owner, 2027-01-02; docs/planning/JAN2_CHANGES.md part B). */

type User = Awaited<ReturnType<typeof makeUser>>;
const url = (path: string) => `/api/petty-cash${path}`;
const today = todayIST();
const ago = (n: number) => addDays(today, -n);
const dmy = (day: string) => day.split("-").reverse().join("-");

let admin: User, accountant: User, control: User, csm: User;
beforeAll(async () => {
  admin = await makeUser("ADMIN");
  accountant = await makeUser("ACCOUNTS");
  control = await makeUser("COST_CONTROL_MANAGER");
  csm = await makeUser("CSM");
});

/** A new executive, with this much in the box from a while ago. */
async function keeper(cash = 1000, bank = 0, day = ago(20)) {
  const u = await makeUser("PETTY_CASH_EXECUTIVE");
  const r = await as(u).post(url("/opening")).send({ day, cash, bank });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return u;
}
const entry = (over: object = {}) => ({ day: today, person_name: "Ravi Kumar", category: "Lunch", details: uniq("lunch "), amount: 100, mode: "CASH", ...over });
const give = async (u: User, over: object = {}) => {
  const r = await as(u).post(url("/entries")).send(entry(over));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
const box = async (u: User, who = u) => (await as(u).get(url(`/box?user_id=${who.id}`))).body;
const book = async (u: User, from = ago(60), to = today, more = "") => (await as(u).get(url(`/book?user_id=${u.id}&from=${from}&to=${to}${more}`))).body;

describe("who may do what", () => {
  it("is closed to the other roles", async () => {
    for (const role of ["CSM", "PRODUCTION", "OPERATION_MANAGER", "DESIGNER", "INVENTORY_EXECUTIVE", "CLIENT"] as const) {
      const u = await makeUser(role);
      expect((await as(u).get(url("/box"))).status, role).toBe(403);
      expect((await as(u).post(url("/entries")).send(entry())).status, role).toBe(403);
    }
    const u = await makeUser("PETTY_CASH_EXECUTIVE");
    expect((await as(u).get(url("/boxes"))).status).toBe(403);
  });

  it("shows an executive their own box only", async () => {
    const mine = await keeper(500);
    const other = await keeper(900);
    const theirs = await give(other);
    expect((await as(mine).get(url(`/box?user_id=${other.id}`))).body).toMatchObject({ box: { id: mine.id }, balances: { cash: 500 } });
    expect((await as(mine).get(url(`/book?user_id=${other.id}&from=${ago(60)}&to=${today}`))).body.payments).toEqual([]);
    for (const r of [
      await as(mine).get(url(`/entries/${theirs.id}`)),
      await as(mine).put(url(`/entries/${theirs.id}`)).send(entry()),
      await as(mine).post(url(`/entries/${theirs.id}/settle`)).send({ fully_spent: true }),
      await as(mine).delete(url(`/entries/${theirs.id}`)),
    ])
      expect(r.status).toBe(404);
    expect(await prisma.pettyEntry.count({ where: { id: theirs.id, closed_at: null } })).toBe(1);
  });

  it("lets Cost Control and the Accountant read every box and change nothing", async () => {
    const u = await keeper(700, 50);
    const e = await give(u);
    for (const viewer of [control, accountant]) {
      const list = await as(viewer).get(url("/boxes"));
      expect(list.body.boxes.find((b: { id: number }) => b.id === u.id)).toMatchObject({ name: u.name, balances: { cash: 600, bank: 50 } });
      expect(await box(viewer, u)).toMatchObject({ box: { id: u.id }, can_write: false, is_admin: false });
      expect((await as(viewer).get(url(`/entries/${e.id}`))).body).toMatchObject({ given: 100, can_edit: false, can_settle: false });
      expect((await as(viewer).get(url("/box"))).status).toBe(400);
      for (const r of [
        await as(viewer).post(url(`/entries?user_id=${u.id}`)).send(entry()),
        await as(viewer).post(url(`/entries/${e.id}/settle`)).send({ fully_spent: true }),
        await as(viewer).delete(url(`/entries/${e.id}`)),
        await as(viewer).post(url(`/receipts?user_id=${u.id}`)).send({ day: today, from_name: "Owner", amount: 5, mode: "CASH" }),
        await as(viewer).post(url(`/closes?user_id=${u.id}`)).send({ day: today, cash_counted: 600 }),
      ])
        expect(r.status).toBe(403);
    }
  });

  it("gives the Operations Head the books to read, and a Branch Manager only boxes of the branch", async () => {
    const u = await keeper(300);
    const head = await makeUser("OPERATIONS_HEAD");
    expect(await box(head, u)).toMatchObject({ can_write: false, balances: { cash: 300 } });
    const manager = await makeUser("BRANCH_MANAGER");
    expect((await as(manager).get(url(`/box?user_id=${u.id}`))).status).toBe(404);
    await prisma.user.update({ where: { id: u.id }, data: { branch_id: 1 } });
    expect((await as(manager).get(url(`/box?user_id=${u.id}`))).body.balances.cash).toBe(300);
  });
});

describe("money in the box", () => {
  it("takes the opening balance once, and money by cash, UPI and bank", async () => {
    const u = await keeper(1000, 200);
    expect((await as(u).post(url("/opening")).send({ day: ago(20), cash: 5 })).status).toBe(409);
    const { order } = await makeOrder(csm);
    const got = (over: object) => as(u).post(url("/receipts")).send({ day: today, from_name: "x", amount: 100, mode: "CASH", ...over });
    expect((await got({ from_name: "Owner", amount: 500.5, order_id: order.id })).status).toBe(201);
    expect((await got({ from_user_id: admin.id, from_name: "typed wrong", mode: "UPI", reference: "UTR1" })).status).toBe(201);
    expect((await got({ from_name: "Owner", mode: "BANK", reference: "HDFC" })).status).toBe(201);
    expect((await box(u)).balances).toEqual({ cash: 1500.5, bank: 400 });
    const rows = (await book(u)).received;
    expect(rows.map((r: { from: string; amount: number }) => [r.from, r.amount])).toEqual([["Opening balance", 1000], ["Opening balance", 200], ["Owner", 500.5], [admin.name, 100], ["Owner", 100]]);
    expect(rows[2].order.order_no).toBe(order.order_no);
    // Put right, then taken out.
    expect((await as(u).put(url(`/receipts/${rows[2].id}`)).send({ day: today, from_name: "Owner", amount: 400, mode: "CASH" })).status).toBe(200);
    expect((await box(u)).balances.cash).toBe(1400);
    expect((await as(u).delete(url(`/moves/${rows[2].id}`))).status).toBe(200);
    expect((await box(u)).balances.cash).toBe(1000);
  });

  it("refuses to give more than the purse holds, per mode", async () => {
    const u = await keeper(80, 500);
    const r = await as(u).post(url("/entries")).send(entry());
    expect(r.status).toBe(409);
    expect(r.body.message).toBe("The box has only ₹80 in cash, so ₹100 cannot be given. Enter the money received first, or give less.");
    await give(u, { mode: "UPI" });
    expect((await as(u).post(url("/entries")).send(entry({ amount: 401, mode: "BANK" }))).body.message).toMatch(/only ₹400 in UPI and bank/);
    expect((await box(u)).balances).toEqual({ cash: 80, bank: 400 });
  });

  it("refuses it on a past day too, when the money came later", async () => {
    const u = await keeper(50, 0, ago(5));
    await as(u).post(url("/receipts")).send({ day: today, from_name: "Owner", amount: 1000, mode: "CASH" });
    const r = await as(u).post(url("/entries")).send(entry({ day: ago(3) }));
    expect(r.status).toBe(409);
    expect(r.body.message).toContain(`only ₹50 in cash on ${dmy(ago(3))}`);
  });

  it("does not take back received money that is spent already", async () => {
    const u = await keeper(0);
    const { body } = await as(u).post(url("/receipts")).send({ day: today, from_name: "Owner", amount: 100, mode: "CASH" });
    await give(u);
    const r = await as(u).delete(url(`/moves/${body.id}`));
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/cash of the box ₹100 short/);
  });

  it("cannot be overdrawn by two taps at once, nor saved twice", async () => {
    const u = await keeper(100);
    const both = await Promise.all([as(u).post(url("/entries")).send(entry({ details: "a" })), as(u).post(url("/entries")).send(entry({ details: "b" }))]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await box(u)).balances.cash).toBe(0);
    const rich = await keeper(1000);
    const same = entry();
    const twice = await Promise.all([as(rich).post(url("/entries")).send(same), as(rich).post(url("/entries")).send(same)]);
    expect(twice.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await box(rich)).balances.cash).toBe(900);
  });

  it("says in plain words what is missing", async () => {
    const u = await keeper();
    for (const [over, message] of [
      [{ amount: 0 }, /above zero/],
      [{ person_name: "" }, /person's name/],
      [{ day: addDays(today, 1) }, /after today/],
      [{ category: "Party" }, /what it is for/],
      [{ category: "Other", details: "" }, /Write what it is for/],
      [{ order_id: 99999999 }, /order was not found/],
      [{ paid_by_id: csm.id }, /name of an Admin/],
      [{ mode: "CARD" }, /cash, UPI or bank/],
    ] as const) {
      const r = await as(u).post(url("/entries")).send(entry(over));
      expect(r.status, JSON.stringify(over)).toBe(400);
      expect(r.body.message).toMatch(message);
    }
  });
});

describe("an expense from giving to settling", () => {
  it("100 given, 80 spent, 20 back by UPI", async () => {
    const u = await keeper(1000);
    const { order } = await makeOrder(csm);
    const e = await give(u, { extra_people: 2, order_id: order.id, paid_by_id: admin.id, remarks: "Site work" });
    expect(e).toMatchObject({ given: 100, net: 100, settled: false, extra_people: 2, order: { order_no: order.order_no }, paid_by: { name: admin.name } });
    expect(await box(u)).toMatchObject({ balances: { cash: 900, bank: 0 }, with_people: 100 });
    const s = await as(u).post(url(`/entries/${e.id}/settle`)).send({ spent: 80, mode: "UPI" });
    expect(s.body).toMatchObject({ settled: true, given: 100, returned: 20, net: 80 });
    expect(await box(u)).toMatchObject({ balances: { cash: 900, bank: 20 }, open: [], with_people: 0 });
    expect((await as(u).post(url(`/entries/${e.id}/settle`)).send({ spent: 10 })).status).toBe(409);
    const b = await book(u);
    expect(b.payments).toHaveLength(1);
    expect(b.payments[0]).toMatchObject({ amount: 100, spent: 80, returned: 20, paid_by: admin.name, extra_people: 2 });
    expect(b.received.at(-1)).toMatchObject({ from: "Ravi Kumar (returned)", amount: 20, mode: "UPI", order: { order_no: order.order_no } });
  });

  it("closes one spent in full, later or at once", async () => {
    const u = await keeper();
    const e = await give(u);
    expect((await as(u).post(url(`/entries/${e.id}/settle`)).send({ fully_spent: true })).body).toMatchObject({ settled: true, net: 100, returned: 0 });
    expect(await give(u, { fully_spent: true })).toMatchObject({ settled: true, net: 100 });
    expect((await box(u)).balances.cash).toBe(800);
  });

  it("pays an extra amount, on settling or afterwards", async () => {
    const u = await keeper(200);
    const e = await give(u);
    expect((await as(u).post(url(`/entries/${e.id}/settle`)).send({ spent: 350 })).body.message).toMatch(/only ₹100 in cash, so ₹250 cannot/);
    expect((await as(u).post(url(`/entries/${e.id}/settle`)).send({ spent: 130 })).body).toMatchObject({ settled: true, extra: 30, paid: 130, net: 130 });
    const more = await as(u).post(url(`/entries/${e.id}/moves`)).send({ kind: "EXTRA", amount: 20, mode: "CASH", day: today });
    expect(more.body).toMatchObject({ settled: true, extra: 50, net: 150 });
    expect((await box(u)).balances.cash).toBe(50);
    expect((await book(u)).payments[0]).toMatchObject({ amount: 150, given: 100, extra: 50, spent: 150 });
  });

  it("takes a part back, never more than they have, and waits again when it is removed", async () => {
    const u = await keeper();
    const e = await give(u);
    const back = (amount: number, mode = "CASH") => as(u).post(url(`/entries/${e.id}/moves`)).send({ kind: "RETURNED", amount, mode, day: today });
    expect((await back(101)).body.message).toMatch(/Only ₹100 is with Ravi Kumar/);
    expect((await back(10)).body).toMatchObject({ settled: false, net: 90 });
    const done = (await as(u).post(url(`/entries/${e.id}/settle`)).send({ spent: 70, mode: "UPI" })).body;
    expect(done).toMatchObject({ settled: true, returned: 30, net: 70 });
    expect((await box(u)).balances).toEqual({ cash: 910, bank: 20 });
    expect((await as(u).delete(url(`/moves/${done.moves.at(-1).id}`))).status).toBe(200);
    expect((await as(u).get(url(`/entries/${e.id}`))).body).toMatchObject({ settled: false, net: 90 });
    expect((await as(u).delete(url(`/moves/${done.moves[0].id}`))).status).toBe(409);
  });

  it("can be changed and deleted, with its amounts", async () => {
    const u = await keeper();
    const e = await give(u);
    await as(u).post(url(`/entries/${e.id}/settle`)).send({ spent: 60 });
    const put = (over: object) => as(u).put(url(`/entries/${e.id}`)).send(entry(over));
    expect((await put({ amount: 30 })).body.message).toMatch(/More came back/);
    expect((await put({ amount: 5000 })).body.message).toMatch(/only ₹1,040 in cash/);
    expect((await put({ amount: 90, day: ago(2), category: "Travel", details: "Auto" })).body).toMatchObject({ given: 90, net: 50, day: ago(2), category: "Travel" });
    expect((await box(u)).balances.cash).toBe(950);
    expect((await as(u).delete(url(`/entries/${e.id}`))).status).toBe(200);
    expect((await box(u)).balances.cash).toBe(1000);
    expect(await prisma.pettyMove.count({ where: { entry_id: e.id } })).toBe(0);
    // Who changed it is in the audit log.
    const log = await prisma.auditLog.findFirst({ where: { table_name: "PettyEntry", record_id: e.id, action: "DELETE" } });
    expect(log?.changed_by).toBe(u.id);
  });
});

describe("corrections keep what was spent true", () => {
  it("does not take away an extra amount that came back already", async () => {
    const u = await keeper();
    const e = await give(u);
    const move = (kind: string, amount: number) => as(u).post(url(`/entries/${e.id}/moves`)).send({ kind, amount, mode: "CASH", day: today });
    expect((await move("EXTRA", 50)).status).toBe(201);
    expect((await move("RETURNED", 120)).status).toBe(201);
    const extra = await prisma.pettyMove.findFirstOrThrow({ where: { entry_id: e.id, kind: "EXTRA" } });
    const no = await as(u).delete(url(`/moves/${extra.id}`));
    expect([no.status, no.body.message]).toEqual([409, expect.stringMatching(/More came back/)]);
    expect((await as(u).get(url(`/entries/${e.id}`))).body.net).toBe(30);
  });

  it("asks again what was spent when the amount given changes after money came back", async () => {
    const u = await keeper();
    const e = await give(u);
    await as(u).post(url(`/entries/${e.id}/settle`)).send({ spent: 80 });
    const open = async () => (await prisma.pettyEntry.findUniqueOrThrow({ where: { id: e.id } })).closed_at === null;
    await as(u).put(url(`/entries/${e.id}`)).send(entry({ remarks: "Same amount" }));
    expect(await open()).toBe(false);
    await as(u).put(url(`/entries/${e.id}`)).send(entry({ amount: 200 }));
    expect(await open()).toBe(true);
  });

  it("takes the opening cash again once it was deleted, and the bank's stays", async () => {
    const u = await keeper(1000, 500);
    const cash = await prisma.pettyMove.findFirstOrThrow({ where: { user_id: u.id, is_opening: true, mode: "CASH" } });
    expect((await as(u).delete(url(`/moves/${cash.id}`))).status).toBe(200);
    const again = (over: object) => as(u).post(url("/opening")).send({ day: ago(20), cash: 1200, ...over });
    expect((await again({ bank: 500 })).status).toBe(409);
    expect((await again({})).status).toBe(201);
    expect((await box(u)).balances).toMatchObject({ cash: 1200, bank: 500 });
    expect((await again({})).status).toBe(409);
  });
});

describe("closing a day", () => {
  it("counts the cash, and asks why when it differs", async () => {
    const u = await keeper(1000, 40);
    await give(u, { day: ago(1) });
    expect((await as(u).get(url(`/day?day=${ago(1)}`))).body).toMatchObject({ cash_expected: 900, bank_expected: 40, unsettled: 1 });
    const close = (over: object = {}) => as(u).post(url("/closes")).send({ day: ago(1), cash_counted: 880, ...over });
    expect((await close()).body.message).toMatch(/books say ₹900, so the cash is ₹20 short. Write why/);
    expect((await close({ note: "Coins missing" })).status).toBe(201);
    expect((await close({ cash_counted: 900 })).status).toBe(409);
    expect((await box(u)).closes[0]).toMatchObject({ day: ago(1), cash_expected: 900, cash_counted: 880, difference: -20, bank_expected: 40, note: "Coins missing", closed_by: u.name });
  });

  it("locks that day and all before it, but not a return of later", async () => {
    const u = await keeper(1000);
    const e = await give(u, { day: ago(3) });
    const got = (await as(u).post(url("/receipts")).send({ day: ago(4), from_name: "Owner", amount: 10, mode: "CASH" })).body;
    expect((await as(u).post(url("/closes")).send({ day: ago(2), cash_counted: 910 })).status).toBe(201);
    for (const r of [
      await as(u).post(url("/entries")).send(entry({ day: ago(2) })),
      await as(u).post(url("/entries")).send(entry({ day: ago(9) })),
      await as(u).put(url(`/entries/${e.id}`)).send(entry({ day: today })),
      await as(u).delete(url(`/entries/${e.id}`)),
      await as(u).post(url("/receipts")).send({ day: ago(3), from_name: "Owner", amount: 5, mode: "CASH" }),
      await as(u).put(url(`/receipts/${got.id}`)).send({ day: today, from_name: "Owner", amount: 5, mode: "CASH" }),
      await as(u).delete(url(`/moves/${got.id}`)),
      await as(u).post(url(`/entries/${e.id}/settle`)).send({ spent: 80, day: ago(2) }),
    ]) {
      expect(r.status).toBe(409);
      expect(r.body.message).toMatch(/is closed. Only the Admin can change it now./);
    }
    // The money of a closed day comes back today, and is booked today.
    const s = await as(u).post(url(`/entries/${e.id}/settle`)).send({ spent: 80 });
    expect(s.body).toMatchObject({ settled: true, net: 80, can_edit: false });
    expect(s.body.moves.at(-1)).toMatchObject({ kind: "RETURNED", day: today, can_remove: true });
    expect((await as(u).get(url(`/day?day=${ago(2)}`))).body.cash_expected).toBe(910);
    expect((await box(u)).balances.cash).toBe(930);
  });

  it("lets the Admin put a closed day right, and the expected cash follows", async () => {
    const u = await keeper(1000);
    const e = await give(u, { day: ago(3) });
    await as(u).post(url("/closes")).send({ day: ago(2), cash_counted: 850, note: "50 short" });
    const added = await as(admin).post(url(`/entries?user_id=${u.id}`)).send(entry({ day: ago(2), amount: 50, details: "Forgotten tea", fully_spent: true }));
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const now = await box(u);
    expect(now.closes[0]).toMatchObject({ cash_expected: 850, cash_counted: 850, difference: 0 });
    expect((await as(admin).put(url(`/entries/${e.id}`)).send(entry({ day: ago(3), amount: 120 }))).status).toBe(200);
    expect((await box(u)).closes[0]).toMatchObject({ cash_expected: 830, difference: 20 });
    expect((await as(u).put(url(`/closes/${now.closes[0].id}`)).send({ cash_counted: 830 })).status).toBe(403);
    expect((await as(admin).put(url(`/closes/${now.closes[0].id}`)).send({ cash_counted: 830 })).status).toBe(200);
    expect((await as(admin).delete(url(`/entries/${e.id}`))).status).toBe(200);
    expect((await box(u)).closes[0]).toMatchObject({ cash_expected: 950, cash_counted: 830, difference: -120 });
  });
});

describe("order search", () => {
  it("finds orders and general expense numbers, without figures", async () => {
    const u = await keeper();
    const { order } = await makeOrder(csm);
    const yy = await ensureGeneralOrders();
    const found = (await as(u).get(url(`/orders?q=${order.order_no}`))).body.orders;
    expect(found).toEqual([{ id: order.id, order_no: order.order_no, client_name: "Test client", is_general: false }]);
    const general = (await as(u).get(url(`/orders?q=ORD${yy}0001`))).body.orders;
    expect(general[0]).toMatchObject({ order_no: `ORD${yy}0001`, is_general: true });
    expect((await give(u, { order_id: general[0].id })).order.is_general).toBe(true);
  });
});

describe("branches", () => {
  it("writes the executive's branch, or the default one, and keeps the whole book when they move", async () => {
    const u = await keeper(500);
    const other = await prisma.branch.create({ data: { name: uniq("Branch "), code: uniq("B").slice(-6).toUpperCase(), is_active: true } as never });
    const e = await give(u);
    expect((await prisma.pettyEntry.findUniqueOrThrow({ where: { id: e.id } })).branch_id).toBe(1);
    await prisma.user.update({ where: { id: u.id }, data: { branch_id: other.id } });
    expect(await box(u)).toMatchObject({ balances: { cash: 400 }, open: [{ id: e.id }] });
    expect((await as(u).post(url(`/entries/${e.id}/settle`)).send({ spent: 90 })).status).toBe(200);
    const next = await give(u);
    expect((await prisma.pettyEntry.findUniqueOrThrow({ where: { id: next.id } })).branch_id).toBe(other.id);
    await prisma.user.update({ where: { id: u.id }, data: { branch_id: null } });
    await prisma.branch.update({ where: { id: other.id }, data: { is_active: false } });
  });
});

describe("reports", () => {
  let u: User;
  const from = ago(10), mid = ago(5);
  beforeAll(async () => {
    u = await keeper(1000, 100, ago(15));
    await give(u, { day: from, amount: 300, person_name: "Suresh", details: "Auto", category: "Travel", fully_spent: true });
    const e = await give(u, { day: ago(6), amount: 100, details: "Team", extra_people: 3 });
    await as(u).post(url(`/entries/${e.id}/moves`)).send({ kind: "EXTRA", amount: 25, mode: "CASH", day: ago(2) });
    await as(u).post(url(`/entries/${e.id}/settle`)).send({ spent: 110, mode: "UPI", day: ago(1) });
    await as(u).post(url("/receipts")).send({ day: ago(4), from_name: "Owner", amount: 500, mode: "CASH" });
  });

  it("adds up, and opening with received less payments is the closing balance", async () => {
    const b = await book(u, from, today);
    expect(b).toMatchObject({ opening: { cash: 1000, bank: 100 }, closing: { cash: 1075, bank: 115 } });
    expect(b.totals).toEqual({ payments: 425, received: 515, given: 400, extra: 25, returned: 15, spent: 410 });
    expect(b.people).toEqual(["Owner", "Ravi Kumar", "Suresh"]);
  });

  it("puts every rupee in one of two reports that follow each other", async () => {
    const first = await book(u, from, mid);
    const second = await book(u, ago(4), today);
    expect(first.payments.map((p: { amount: number }) => p.amount)).toEqual([300, 100]);
    expect(second.payments).toHaveLength(1);
    expect(second.payments[0]).toMatchObject({ later: true, amount: 25, day: ago(2), person_name: "Ravi Kumar", spent: null });
    expect(second.opening).toEqual(first.closing);
    expect(first.totals.payments + second.totals.payments).toBe(425);
  });

  it("filters by person", async () => {
    const b = await book(u, from, today, "&person=ravi%20kumar");
    expect(b.totals).toMatchObject({ payments: 125, received: 15 });
    expect(b.closing.cash).toBe(1075);
    expect((await as(u).get(url(`/book?from=${today}&to=${from}`))).status).toBe(400);
  });

  const file = async (who: User, more: string) => {
    const r = await as(who).get(url(`/export?user_id=${u.id}&from=${from}&to=${today}${more}`)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(r.status).toBe(200);
    return xlsx.read(r.body, { cellStyles: true });
  };
  const rows = (wb: xlsx.WorkBook, sheet: string) => xlsx.utils.sheet_to_json<(string | number)[]>(wb.Sheets[sheet]!, { header: 1, defval: "" });

  it("downloads in the owner's two formats", async () => {
    const wb = await file(accountant, "&kind=both");
    expect(wb.SheetNames).toEqual(["Payments", "Received"]);
    const pay = rows(wb, "Payments");
    expect(pay[1]).toEqual(["S.No", "Date", "Person Name", "Extra", "Order Number", "Particulars / Details", "Amount", "NSD", "Remarks"]);
    expect(pay[3]).toMatchObject([2, expect.anything(), "Ravi Kumar", 3, "", "Lunch: Team", 125, "", ""]);
    expect(pay[4]).toEqual(["", "Total", "", "", "", "", 425, "", ""]);
    expect(pay[5]![0]).toBe("Cash In Counter");
    expect(pay[5]![6]).toBe(1075);
    const got = rows(wb, "Received");
    expect(got[1]).toEqual(["S.No", "Date", "Payment Received From", "Order Number", "Amount"]);
    expect(got.slice(2).map((r) => [r[2], r[4]])).toEqual([["Owner", 500], ["Ravi Kumar (Returned)", 15], ["", 515]]);
    const fill = (ref: string) => (wb.Sheets.Payments![ref] as { s?: { fgColor?: { rgb?: string } } }).s?.fgColor?.rgb;
    expect(fill("A2")).toBe("0066FF");
    expect(fill("G6")).toBe("FFFF00");
  });

  it("adds columns in the detailed one, and gives one sheet when asked", async () => {
    const wb = await file(control, "&kind=payments&view=detailed");
    expect(wb.SheetNames).toEqual(["Payments"]);
    const pay = rows(wb, "Payments");
    expect(pay[1]!.slice(9)).toEqual(["Client", "Paid In", "Given", "Extra Paid", "Returned", "Spent", "Status"]);
    expect(pay[3]!.slice(11)).toEqual([100, 25, 15, 110, "Settled"]);
  });
});

describe("bill photos", () => {
  const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("petty bill")]);
  it("are kept with the entry, and only for those who see the box", async () => {
    const u = await keeper();
    const e = await give(u, { day: ago(1) });
    const put = () => as(u).post(url(`/entries/${e.id}/files?name=bill.jpg`)).set("Content-Type", "image/jpeg").send(photo);
    const up = await put();
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const at = url(`/entries/${e.id}/files/${up.body.files[0].id}`);
    expect(Buffer.from((await as(accountant).get(at)).body).equals(photo)).toBe(true);
    expect((await as(await keeper()).get(at)).status).toBe(404);
    expect((await as(u).post(url(`/entries/${e.id}/files?name=x.exe`)).set("Content-Type", "image/jpeg").send(Buffer.from("MZ not a photo"))).status).toBe(415);
    // A bill may come after the day is closed; then it stays.
    await as(u).post(url("/closes")).send({ day: ago(1), cash_counted: 900 });
    expect((await put()).status).toBe(201);
    expect((await as(u).delete(at)).status).toBe(409);
    const key = (await prisma.pettyFile.findFirstOrThrow({ where: { entry_id: e.id } })).storage_key!;
    expect((await as(admin).delete(url(`/entries/${e.id}`))).status).toBe(200);
    expect(await objectStore!.get(key)).toBeNull();
  });
});

describe("Pending Tasks", () => {
  it("lists what is not settled and the days not closed, without amounts", async () => {
    const u = await keeper(1000, 0, ago(2));
    const e = await give(u, { day: ago(1), details: "Team lunch" });
    await give(u, { fully_spent: true });
    const all = (await as(u).get("/api/pending-tasks")).body;
    const of = (key: string) => all.groups.find((g: { key: string }) => g.key === key);
    expect(of("petty_open")).toMatchObject({ count: 1, tasks: [{ title: "Ravi Kumar", detail: "Lunch · Team lunch", to: `/petty/dashboard?entry=${e.id}` }] });
    expect(of("petty_days").tasks.map((t: { title: string }) => t.title)).toEqual([ago(2), ago(1)].map((d) => d.split("-").reverse().join("/")));
    await as(u).post(url(`/entries/${e.id}/settle`)).send({ fully_spent: true });
    await as(u).post(url("/closes")).send({ day: ago(1), cash_counted: 900 });
    expect((await as(u).get("/api/pending-tasks/count")).body.count).toBe(0);
  });
});
