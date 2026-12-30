import { beforeAll, describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import * as xlsx from "xlsx";
import app from "../../src/app";
import { notifyRole } from "../../src/services/notifications.service";
import { addMasters, as, makeUser, prisma, uniq, clientData } from "./helpers";

/**
 * Role review phase 6 (2026-12-11): combined roles with a switcher (D16), the template's
 * pick-lists and Remark column (D20), Master Library filter fields (3.3) and role notifications
 * reaching people who hold the role as an extra one (3.16).
 */

let admin: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  admin = await makeUser("ADMIN", { is_super_admin: true });
  csm = await makeUser("CSM");
  const year_code = String(new Date().getFullYear() % 100).padStart(2, "0");
  await prisma.orderSequence.upsert({ where: { id: 1 }, update: {}, create: { id: 1, year_code, last_number: 12 } });
});

/** Requests carrying exactly this cookie, as the browser would after a switch. */
const withCookie = (cookie: string) => ({
  get: (url: string) => request(app).get(url).set("Cookie", cookie),
  post: (url: string) => request(app).post(url).set("Cookie", cookie),
});
const tokenOf = (res: request.Response) => {
  const raw = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith("token="));
  return raw ? raw.split(";")[0]! : "";
};

describe("combined roles (D16)", () => {
  it("the admin gives a CSM an extra role; the switcher moves the session between portals", async () => {
    const username = uniq("COMBO").toUpperCase();
    const made = await as(admin)
      .post("/api/users")
      .send({ name: "Combo Person", username, password: "long-enough-1", role: "CSM", extra_roles: ["ACCOUNTS", "CSM"], phone: "9876543210", email: `${username.toLowerCase()}@example.com`, csm_code: uniq("C").toUpperCase().slice(0, 12) });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    // The main role is never repeated among the extras.
    expect(made.body.extra_roles).toEqual(["ACCOUNTS"]);
    const person = await prisma.user.findUniqueOrThrow({ where: { id: made.body.id } });

    const me = await as(person).get("/api/auth/me");
    expect(me.body.user).toMatchObject({ role: "CSM", main_role: "CSM", roles: ["CSM", "ACCOUNTS"] });
    // As a CSM, Accounts pages are closed.
    expect((await as(person).get("/api/billing/overdue")).status).toBe(403);

    const switched = await as(person).post("/api/auth/switch-role").send({ role: "ACCOUNTS" });
    expect(switched.status).toBe(200);
    expect(switched.body.user).toMatchObject({ role: "ACCOUNTS", main_role: "CSM" });
    expect(await prisma.auditLog.findFirst({
      where: { table_name: "UserSession", action: "SWITCH_ROLE", changed_by: person.id },
      orderBy: { id: "desc" },
    })).toMatchObject({
      record_id: person.id,
      old_data: { active_role: "CSM" },
      new_data: { active_role: "ACCOUNTS" },
    });
    const accounts = withCookie(tokenOf(switched));
    expect((await accounts.get("/api/auth/me")).body.user.role).toBe("ACCOUNTS");
    expect((await accounts.get("/api/billing/overdue")).status).toBe(200);

    // A role the person does not hold is refused.
    expect((await accounts.post("/api/auth/switch-role").send({ role: "ADMIN" })).status).toBe(403);

    // Taking the extra role away drops the session back to the main role at once.
    await prisma.user.update({ where: { id: person.id }, data: { extra_roles: [] } });
    expect((await accounts.get("/api/auth/me")).body.user.role).toBe("CSM");
    expect((await accounts.get("/api/billing/overdue")).status).toBe(403);
  });

  it("a forged active role in the token is ignored", async () => {
    const cookie = `token=${jwt.sign({ id: csm.id, username: csm.username, name: csm.name, role: "CSM", active_role: "ADMIN" }, process.env.JWT_SECRET!)}`;
    const me = await withCookie(cookie).get("/api/auth/me");
    expect(me.body.user.role).toBe("CSM");
    expect((await withCookie(cookie).get("/api/admin/audit-log")).status).toBe(403);
  });

  it("someone holding CSM as an extra role is a CSM for pick-lists and order owner checks", async () => {
    const extraCsm = await prisma.user.create({
      data: { name: uniq("Extra CSM "), username: uniq("XCSM").toUpperCase(), password: "x", role: "ACCOUNTS", extra_roles: ["CSM"] },
    });
    const options = await as(admin).get("/api/work-jobs/csm-options");
    expect(options.status).toBe(200);
    expect(JSON.stringify(options.body)).toContain(extraCsm.name);
  });
});

describe("role notifications reach extra-role holders (3.16)", () => {
  it("notifyRole tells main and extra holders, and only active ones", async () => {
    const main = await makeUser("ACCOUNTS");
    const extra = await prisma.user.create({ data: { name: uniq("N "), username: uniq("NX").toUpperCase(), password: "x", role: "CSM", extra_roles: ["ACCOUNTS"] } });
    const off = await prisma.user.create({ data: { name: uniq("N "), username: uniq("NO").toUpperCase(), password: "x", role: "CSM", extra_roles: ["ACCOUNTS"], is_active: false } });
    const title = uniq("Role check ");
    await notifyRole("ACCOUNTS", title, "body");
    const got = await prisma.notification.findMany({ where: { title }, select: { user_id: true } });
    const ids = got.map((n) => n.user_id);
    expect(ids).toContain(main.id);
    expect(ids).toContain(extra.id);
    expect(ids).not.toContain(off.id);
  });

  it("the Cost Control Manager can be told by role", async () => {
    const ccm = await makeUser("COST_CONTROL_MANAGER");
    const title = uniq("CCM check ");
    await notifyRole("COST_CONTROL_MANAGER", title, "body");
    expect(await prisma.notification.findFirst({ where: { title, user_id: ccm.id } })).not.toBeNull();
  });
});

describe("order template pick-lists and remarks (D20)", () => {
  it("a CSM's template lists their own, backed-up and open clients only", async () => {
    const other = await makeUser("CSM");
    const [mine, backed, open, theirs] = [uniq("Mine "), uniq("Backed "), uniq("Open "), uniq("Theirs ")];
    for (const d of [
        { name: mine, csm_user_id: csm.id },
        { name: backed, csm_user_id: other.id, backup_csm_user_id: csm.id },
        { name: open },
        { name: theirs, csm_user_id: other.id },
      ])
      await prisma.client.create({ data: clientData(d) });
    const res = await as(csm).get("/api/orders/template").buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    const wb = xlsx.read(res.body as Buffer, { type: "buffer" });
    expect(wb.SheetNames).toContain("Lists");
    const clients = xlsx.utils.sheet_to_json<string[]>(wb.Sheets.Lists!, { header: 1 }).slice(1).map((r) => r[0]).filter(Boolean);
    expect(clients).toEqual(expect.arrayContaining([mine, backed, open]));
    expect(clients).not.toContain(theirs);
  });

  it("a CSM's uploaded remark is saved unconfirmed and the admin is told; the admin's stands", async () => {
    const client = uniq("Remark client ");
    await addMasters({ clients: [client], media: ["Eco Solvent"], locations: ["Hyderabad"] });
    const body = (remarks: string, reason?: string) => ({
      orders: [{
        client_name: client,
        date: "2026-12-01",
        csm_user_id: csm.id,
        stores: [{ store_name: uniq("Shop "), location: "Hyderabad", items: [
          { media: "Eco Solvent", width_inches: 10, height_inches: 10, qty: 1, rate: 50, remarks, ...(reason ? { remarks_other_text: reason } : {}) },
          { media: "Eco Solvent", width_inches: 20, height_inches: 10, qty: 1, rate: 50 },
        ] }],
      }],
    });

    expect((await as(csm).post("/api/orders/bulk").send(body("Other"))).status).toBe(400);
    const res = await as(csm).post("/api/orders/bulk").send(body("Other", "Torn on the way"));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const items = await prisma.orderItem.findMany({ where: { order_id: res.body.orders[0].id }, orderBy: { s_no: "asc" } });
    expect(items[0]).toMatchObject({ remarks: "Other", remarks_other_text: "Torn on the way", remarks_confirmed: false, remarks_set_by: csm.id });
    expect(items[1]!.remarks).toBeNull();
    expect(await prisma.notification.findFirst({ where: { user_id: admin.id, order_id: res.body.orders[0].id, title: { contains: "Loss remark proposed" } } })).not.toBeNull();

    const byAdmin = await as(admin).post("/api/orders/bulk").send(body("Recce"));
    expect(byAdmin.status, JSON.stringify(byAdmin.body)).toBe(201);
    const recce = await prisma.orderItem.findFirstOrThrow({ where: { order_id: byAdmin.body.orders[0].id, remarks: "Recce" } });
    expect(recce.remarks_confirmed).toBe(true);
  });
});

describe("Master Library filter fields (3.3)", () => {
  it("clients carry created_at and on_hold; media carry their rate card count", async () => {
    const held = uniq("Held client ");
    const fine = uniq("Fine client ");
    await prisma.client.createMany({ data: [{ name: held, pending_block_days: 10 }, { name: fine }] });
    await prisma.order.create({
      data: { order_no: uniq("H"), client_name: held, creator_name: csm.name, created_by: csm.id, date: new Date(Date.now() - 40 * 86_400_000) },
    });
    const clients = await as(admin).get("/api/master-library/clients");
    expect(clients.status).toBe(200);
    const byName = new Map((clients.body.entries as { name: string; on_hold: boolean; created_at: string }[]).map((e) => [e.name, e]));
    expect(byName.get(held)?.on_hold).toBe(true);
    expect(byName.get(fine)?.on_hold).toBe(false);
    expect(byName.get(fine)?.created_at).toBeTruthy();

    const mediaName = uniq("Card media ");
    const media = await prisma.media.create({ data: { name: mediaName } });
    const cardClient = await prisma.client.findFirstOrThrow({ where: { name: fine } });
    await prisma.rateCard.create({ data: { client_id: cardClient.id, media_id: media.id, rate: 40, effective_from: new Date() } });
    const list = await as(admin).get("/api/master-library/media");
    const entry = (list.body.entries as { id: number; rate_cards: number }[]).find((e) => e.id === media.id);
    expect(entry?.rate_cards).toBe(1);
  });
});
