import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";
import { DAY_MS, dayWindow, istDay, sendDaySheetReminders } from "../../src/services/day-sheet";

/** Day sheets: only custom jobs are completed or deleted, who gives jobs, and the WhatsApp groups (owner, 2027-01-02). */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, om: U, head: U, csm: U, accounts: U, control: U, paster: U;

beforeAll(async () => {
  [admin, om, head, csm, accounts, control, paster] = await Promise.all(
    (["ADMIN", "OPERATION_MANAGER", "OPERATIONS_HEAD", "CSM", "ACCOUNTS", "COST_CONTROL_MANAGER", "PASTER"] as const).map((r) => makeUser(r)),
  );
});

const today = istDay(new Date());
const shift = (day: string, n: number) => istDay(new Date(dayWindow(day).start.getTime() + n * DAY_MS + DAY_MS / 2));
const sheet = async (u: U, query = "") => (await as(u).get(`/api/day-sheets${query}`).expect(200)).body;
const add = async (u: U, body: object) => (await as(u).post("/api/day-sheets").send({ note: uniq("Job "), ...body }).expect(201)).body.entry;
const give = (u: U, body: object) => as(u).post("/api/day-sheets/given").send({ note: uniq("Given "), day: today, ...body });
const branch = async () => (await prisma.branch.findFirstOrThrow({ where: { code: "VJA" } })).id;
const inBranch = async (role: Parameters<typeof makeUser>[0]) => prisma.user.update({ where: { id: (await makeUser(role)).id }, data: { branch_id: await branch() } });

describe("work the system lists", () => {
  it("comes back where it was once ticked or hidden, keeps its remark, and cannot be ticked any more", async () => {
    const { order } = await makeOrder(csm);
    await prisma.order.update({ where: { id: order.id }, data: { date: new Date("2026-12-20T06:00:00Z") } });
    const key = { user_id: csm.id, kind: "order", ref_id: order.id };
    const later = new Date(Date.now() + DAY_MS);
    await prisma.daySheetRemark.create({ data: { ...key, remark: "Called", done_at: later, hidden_at: later } });
    const row = async () => (await sheet(csm)).rows.find((r: any) => r.kind === "order" && r.ref_id === order.id);
    expect(await row()).toMatchObject({ done_at: null, remark: "Called", order_date: "2026-12-20T06:00:00.000Z" });
    expect((await as(csm).put("/api/day-sheets/mark").send({ kind: "order", ref_id: order.id, hidden: true })).status).not.toBe(200);

    // The remark stays editable, and the old marks stay in the table unread.
    await as(csm).put("/api/day-sheets/remark").send({ kind: "order", ref_id: order.id, remark: "Called twice" }).expect(200);
    expect(await row()).toMatchObject({ remark: "Called twice" });
    await as(csm).put("/api/day-sheets/remark").send({ kind: "order", ref_id: order.id, remark: "" }).expect(200);
    expect(await prisma.daySheetRemark.count({ where: key })).toBe(1);
  });

  it("leaves by itself once the order is closed", async () => {
    const { order } = await makeOrder(csm);
    const at = new Date(Date.now() - DAY_MS);
    await prisma.order.update({ where: { id: order.id }, data: { status: "Completed", closed_at: at, created_at: new Date(Date.now() - 5 * DAY_MS) } });
    const on = async (day: string) => (await sheet(csm, `?day=${day}`)).rows.find((r: any) => r.ref_id === order.id);
    expect(await on(today)).toBeUndefined();
    expect((await on(shift(today, -1))).done_at).toBeTruthy();
  });

  it("is nothing for the Petty Cash and Inventory Executives, who have custom jobs alone", async () => {
    await makeOrder(csm);
    for (const role of ["PETTY_CASH_EXECUTIVE", "INVENTORY_EXECUTIVE"] as const) {
      const u = await makeUser(role);
      await add(u, { note: "Count the box" });
      const s = await sheet(u);
      expect(s.rows).toEqual([]);
      expect(s.entries.map((e: any) => e.note)).toEqual(["Count the box"]);
    }
  });
});

describe("one's own custom job", () => {
  it("is deleted and put back whole, with its reminder", async () => {
    const remind_at = new Date(Date.now() + 3_600_000);
    const e = await add(csm, { client_name: "Big C", area: "Ameerpet", remarks: "Mine", remind_at: remind_at.toISOString() });
    const has = async () => (await sheet(csm)).entries.find((x: any) => x.id === e.id);
    const { gone } = (await as(csm).delete(`/api/day-sheets/${e.id}`).expect(200)).body;
    expect(gone).toEqual({ entries: [e.id], repeating: null });
    expect(await has()).toBeUndefined();
    expect((await sheet(csm)).deleted.map((x: any) => x.id)).toContain(e.id);
    await sendDaySheetReminders(new Date(remind_at.getTime() + 1000));
    const told = () => prisma.notification.count({ where: { user_id: csm.id, body: { contains: e.note } } });
    expect(await told()).toBe(0);

    await as(paster).put("/api/day-sheets/put-back").send(gone).expect(200);
    expect(await has()).toBeUndefined();
    await as(csm).put("/api/day-sheets/put-back").send(gone).expect(200);
    expect(await has()).toMatchObject({ client_name: "Big C", area: "Ameerpet", remarks: "Mine", completed_at: null });
    await sendDaySheetReminders(new Date(remind_at.getTime() + 1000));
    expect(await told()).toBe(1);
    await as(csm).put("/api/day-sheets/put-back").send({ entries: [] }).expect(400);
  });

  it("is not counted beside the person's name once deleted", async () => {
    const u = await makeUser("HELPER");
    const [a] = [await add(u, {}), await add(u, {})];
    await as(u).delete(`/api/day-sheets/${a.id}`).expect(200);
    const people = (await as(admin).get("/api/day-sheets/people").expect(200)).body.people;
    expect(people.find((p: any) => p.id === u.id).entries).toBe(1);
  });

  it("may be for a chosen date ahead, and waits under Coming Up until then", async () => {
    const day = shift(today, 5);
    const e = await add(csm, { day });
    const ids = (list: any[]) => list.map((x) => x.id);
    const now = await sheet(csm);
    expect(ids(now.entries)).not.toContain(e.id);
    expect(ids(now.coming)).toContain(e.id);
    const then = await sheet(csm, `?day=${day}`);
    expect(ids(then.entries)).toContain(e.id);
    expect(then.coming).toEqual([]);
    await as(csm).post("/api/day-sheets").send({ note: "x", day: shift(today, 400) }).expect(400);
  });
});

describe("who gives jobs", () => {
  it("the Accountant, to CSMs, Accountants and Cost Control alone", async () => {
    const { batch } = (await give(accounts, { user_ids: [csm.id, control.id, accounts.id] }).expect(201)).body;
    expect((await sheet(csm)).entries.find((e: any) => e.batch === batch)).toMatchObject({ given_by_name: accounts.name });
    for (const to of [{ user_ids: [paster.id] }, { user_ids: [csm.id, admin.id] }, { roles: ["PASTER"] }, { roles: ["CSM", "ADMIN"] }]) {
      const r = await give(accounts, to);
      expect([r.status, r.body.message]).toEqual([403, "You can give jobs to CSMs, Accountants and Cost Control only."]);
    }
    const group = (await give(accounts, { roles: ["COST_CONTROL_MANAGER"], repeat: "WEEKLY", weekdays: [1, 4] }).expect(201)).body;
    expect(group.people).toBeGreaterThan(0);
    const may = (await as(accounts).get("/api/day-sheets/receivers").expect(200)).body.people;
    expect(may.map((p: any) => p.id)).toEqual(expect.arrayContaining([csm.id, accounts.id, control.id]));
    for (const p of may) expect(p.roles.some((r: string) => ["CSM", "ACCOUNTS", "COST_CONTROL_MANAGER"].includes(r))).toBe(true);
    for (const u of [om, csm, control, paster]) {
      await give(u, { user_ids: [csm.id] }).expect(403);
      await as(u).get("/api/day-sheets/receivers").expect(403);
    }
    // Giving a job opens nobody's sheet.
    await as(accounts).get(`/api/day-sheets?user=${csm.id}`).expect(403);
    await as(accounts).get("/api/day-sheets/people").expect(403);
  });

  it("each Accountant sees and takes back their own; the Admin all of them", async () => {
    const other = await makeUser("ACCOUNTS");
    const batch = async (u: U) => (await give(u, { user_ids: [csm.id] }).expect(201)).body.batch as string;
    const [byAdmin, byMe, byOther] = [await batch(admin), await batch(accounts), await batch(other)];
    const seen = async (u: U) => (await as(u).get("/api/day-sheets/given").expect(200)).body.batches.map((b: any) => b.batch);
    const mine = await seen(accounts);
    expect(mine).toContain(byMe);
    expect(mine).not.toContain(byAdmin);
    expect(mine).not.toContain(byOther);
    expect(await seen(admin)).toEqual(expect.arrayContaining([byAdmin, byMe, byOther]));
    for (const b of [byAdmin, byOther]) await as(accounts).delete(`/api/day-sheets/given/${b}`).expect(404);
    expect(await prisma.daySheetEntry.count({ where: { batch: { in: [byAdmin, byOther] } } })).toBe(2);
    await as(accounts).delete(`/api/day-sheets/given/${byMe}`).expect(200);
    await as(admin).delete(`/api/day-sheets/given/${byOther}`).expect(200);
  });
});

describe("a Branch Manager", () => {
  it("opens the sheets of the people who work in the branch, and changes nothing", async () => {
    const [manager, there, here] = [await inBranch("BRANCH_MANAGER"), await inBranch("CSM"), await makeUser("HELPER")];
    expect(await sheet(manager, `?user=${there.id}`)).toMatchObject({ person: { id: there.id }, can_edit: false, can_share: false, group: null });
    for (const u of [here, accounts, admin]) await as(manager).get(`/api/day-sheets?user=${u.id}`).expect(404);
    const people = (await as(manager).get("/api/day-sheets/people").expect(200)).body.people.map((p: any) => p.id);
    expect(people).toContain(there.id);
    for (const u of [here, accounts, admin, manager]) expect(people).not.toContain(u.id);
    await as(manager).post("/api/day-sheets").send({ note: "x" }).expect(403);
    await give(manager, { user_ids: [there.id] }).expect(403);
  });
});

describe("the WhatsApp group of a day sheet", () => {
  const LINK = "https://chat.whatsapp.com/AbCdEf123456789";
  const set = (u: U, body: object) => as(u).put("/api/day-sheets/groups").send(body);

  it("is set by the Admin for many people at once, and goes with the sheet to its owner and the Admin", async () => {
    await set(admin, { user_ids: [csm.id, paster.id], name: "HYD Day Sheets", link: LINK }).expect(200);
    const group = { name: "HYD Day Sheets", link: LINK };
    expect(await sheet(csm)).toMatchObject({ can_share: true, group });
    expect(await sheet(paster)).toMatchObject({ can_share: true, group });
    expect(await sheet(admin, `?user=${paster.id}`)).toMatchObject({ can_edit: false, can_share: true, group });
    expect(await sheet(accounts)).toMatchObject({ can_share: true, group: { name: null, link: null } });
    // Someone who only looks is not handed the way into the group.
    for (const u of [om, head]) {
      const s = await sheet(u, `?user=${csm.id}`);
      expect(s).toMatchObject({ can_share: false, group: null });
      expect(JSON.stringify(s)).not.toContain("chat.whatsapp.com");
    }
    const listed = (await as(admin).get("/api/day-sheets/groups").expect(200)).body.people;
    expect(listed.find((p: any) => p.id === paster.id)).toMatchObject({ group: "HYD Day Sheets", link: LINK });
    expect(listed.find((p: any) => p.id === control.id)).toMatchObject({ group: null, link: null });
    await set(admin, { user_ids: [paster.id], name: "", link: null }).expect(200);
    expect((await sheet(paster)).group).toEqual({ name: null, link: null });
  });

  it("is refused from anyone else, and with a link that is not a group's", async () => {
    for (const u of [om, head, csm, accounts]) {
      await set(u, { user_ids: [csm.id], name: "x", link: LINK }).expect(403);
      await as(u).get("/api/day-sheets/groups").expect(403);
    }
    for (const link of ["https://wa.me/919999999999", "http://chat.whatsapp.com/AbCdEf123456789", "https://chat.whatsapp.com.evil.in/AbCdEf123456789", "javascript:alert(1)//https://chat.whatsapp.com/AbCdEf123456789"])
      await set(admin, { user_ids: [csm.id], name: "x", link }).expect(400);
    await set(admin, { user_ids: [csm.id], name: "", link: LINK }).expect(400);
    await set(admin, { user_ids: [csm.id], name: "x", link: "" }).expect(400);
    await set(admin, { user_ids: [], name: "x", link: LINK }).expect(400);
    await set(admin, { user_ids: [head.id], name: "x", link: LINK }).expect(400);
    expect((await sheet(csm)).group).toMatchObject({ name: "HYD Day Sheets" });
  });
});
