import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/**
 * 2026-12-16: a client's own login sees only that client's orders, without money, and nothing
 * else in the API; the office uploads Recce tasks that land on the Pasters' lists.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U;
let csm: U;
let clientLogin: U;
let paster: U;

beforeAll(async () => {
  [admin, csm, clientLogin, paster] = await Promise.all([makeUser("ADMIN"), makeUser("CSM"), makeUser("CLIENT"), makeUser("PASTER")]);
  // makeOrder uses the client name "Test client".
  const client = await prisma.client.upsert({ where: { name: "Test client" }, update: {}, create: { name: "Test client" } });
  await prisma.user.update({ where: { id: clientLogin.id }, data: { client_id: client.id } });
  await prisma.area.upsert({ where: { name: "Warangal" }, update: { is_active: true }, create: { name: "Warangal", locality: "NON_LOCAL" } });
});

describe("client dashboard", () => {
  it("lists the client's own orders without rates or amounts", async () => {
    const { order } = await makeOrder(csm);
    const res = await as(clientLogin).get("/api/client-portal/orders");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const mine = res.body.orders.find((o: { id: number }) => o.id === order.id);
    expect(mine).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toMatch(/"(rate|amount)"/);
    expect(mine.stores[0].items[0].stage).toBe("Received");
    expect((await as(clientLogin).get(`/api/client-portal/orders/${order.id}`)).status).toBe(200);
  });

  it("does not show another client's order", async () => {
    const { order } = await makeOrder(csm);
    await prisma.order.update({ where: { id: order.id }, data: { client_name: uniq("Other ") } });
    expect((await as(clientLogin).get(`/api/client-portal/orders/${order.id}`)).status).toBe(404);
  });

  it("is refused every other route", async () => {
    const { order } = await makeOrder(csm);
    for (const url of ["/api/orders", `/api/orders/${order.id}`, "/api/users", "/api/dashboard/admin", "/api/quotations", "/api/recces", "/api/client-portal/logins"]) {
      expect((await as(clientLogin).get(url)).status, url).toBe(403);
    }
    expect((await as(clientLogin).post("/api/orders").send({})).status).toBe(403);
    expect((await as(clientLogin).get("/api/auth/me")).status).toBe(200);
  });

  it("is made by the Admin only, and hidden from the staff list", async () => {
    const client = await prisma.client.findUniqueOrThrow({ where: { name: "Test client" } });
    const body = { client_id: client.id, name: "Ravi", username: uniq("cl_"), password: "longpassword1" };
    expect((await as(csm).post("/api/client-portal/logins").send(body)).status).toBe(403);
    expect((await as(admin).post("/api/client-portal/logins").send(body)).status).toBe(201);
    const list = await as(admin).get("/api/client-portal/logins");
    expect(list.body.logins.some((l: { username: string }) => l.username === body.username.toUpperCase())).toBe(true);
    const staff = await as(admin).get("/api/users");
    const rows = staff.body.users ?? staff.body;
    expect(rows.some((u: { role: string }) => u.role === "CLIENT")).toBe(false);
  });
});

describe("Recce tasks from Excel", () => {
  const sheet = (rows: unknown[][]) => {
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["Client", "Store Name", "Area", "Address", "Manager Name", "Manager Phone", "Paster", "Notes"], ...rows]), "T");
    return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  };
  const upload = (u: U, buf: Buffer) => as(u).post("/api/recces/import-tasks").set("Content-Type", "application/octet-stream").send(buf);

  it("refuses the whole sheet when a row is wrong", async () => {
    const res = await upload(admin, sheet([
      ["Test client", "Store A", "Warangal", "", "", "", paster.username, ""],
      ["Test client", "Store B", uniq("Nowhere "), "", "", "", paster.username, ""],
    ]));
    expect(res.status).toBe(400);
    expect(res.body.problems.join(" ")).toMatch(/Row 3/);
  });

  it("makes a draft Recce on the Paster's list for each row", async () => {
    const store = uniq("Store ");
    const res = await upload(admin, sheet([["test CLIENT", store, "warangal", "Main Road", "Ravi", "98765 43210", paster.username.toLowerCase(), "Front board"]]));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.created).toBe(1);
    const list = await as(paster).get("/api/recces").query({ status: "DRAFT" });
    const row = list.body.recces.find((r: { store_name: string }) => r.store_name === store);
    expect(row).toMatchObject({ area_name: "Warangal", client_name: "Test client" });
  });

  it("is refused to a Paster", async () => {
    expect((await upload(paster, sheet([]))).status).toBe(403);
  });
});
