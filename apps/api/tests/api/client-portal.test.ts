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
  await prisma.area.upsert({ where: { name: "Warangal" }, update: { is_active: true }, create: { name: "Warangal", base_branch_id: null } });
});

describe("client dashboard", () => {
  it("lists the client's own orders without rates or amounts", async () => {
    const { order } = await makeOrder(csm);
    const company = await prisma.client.findUniqueOrThrow({ where: { name: "Test client" } });
    await prisma.order.update({ where: { id: order.id }, data: { client_id: company.id, client_name: "Historical spelling" } });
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
    await prisma.order.update({ where: { id: order.id }, data: { client_id: null, client_name: "Test client" } });
    expect((await as(clientLogin).get(`/api/client-portal/orders/${order.id}`)).status).toBe(404);
  });

  it("locks the company and restricts password reset, including staff endpoints", async () => {
    const company = await prisma.client.create({data:{name:uniq("Other")}});
    const payload = {name:clientLogin.name, username:clientLogin.username, client_id:company.id};
    const path = "/api/client-portal/logins/" + clientLogin.id;
    expect((await as(admin).put(path).send(payload)).status).toBe(409);
    expect((await as(admin).put(path).send({...payload,password:"a-new-secret"})).status).toBe(403);
    const elevated = await makeUser("ADMIN",{is_super_admin:true});
    expect((await as(elevated).put("/api/users/"+clientLogin.id+"/password").send({new_password:"a-new-secret"})).status).toBe(404);
  });

  it("shows true line progress and counts paged history by permanent company",async()=>{
    const company=await prisma.client.create({data:{name:uniq("Paged ")}});
    const account=await makeUser("CLIENT");
    await prisma.user.update({where:{id:account.id},data:{client_id:company.id}});
    const {order}=await makeOrder(csm);
    await prisma.order.update({where:{id:order.id},data:{client_id:company.id}});
    await prisma.orderItem.updateMany({where:{order_id:order.id},data:{installed_at:new Date()}});
    const detail=await as(account).get("/api/client-portal/orders/"+order.id);
    expect(detail.body.stores[0].items[0].stage).toBe("Installed");
    await prisma.order.createMany({data:Array.from({length:500},()=>({creator_name:csm.name,client_name:company.name,client_id:company.id,order_no:uniq("T")}))});
    const page=await as(account).get("/api/client-portal/orders?page=21");
    expect(page.body.summary.orders).toBe(501);
    expect(page.body.orders).toHaveLength(1);
  });

  it("rejects a prior session after retirement even if the account is reactivated", async()=>{
    const company=await prisma.client.create({data:{name:uniq("Creds ")}});
    const account=await makeUser("CLIENT");
    await prisma.user.update({where:{id:account.id},data:{client_id:company.id}});
    const payload={client_id:company.id,username:account.username,name:account.name};
    const session=as(account);
    const path="/api/client-portal/logins/"+account.id;
    for(const is_active of [false,true]) expect((await as(admin).put(path).send({...payload,is_active})).status).toBe(200);
    expect((await session.get("/api/client-portal/orders")).status).toBe(401);
  });

  it("shows the work narration, and the stores being worked on today", async () => {
    const company = await prisma.client.create({ data: { name: uniq("Now ") } });
    const account = await makeUser("CLIENT");
    await prisma.user.update({ where: { id: account.id }, data: { client_id: company.id } });
    const make = async () => {
      const { order } = await makeOrder(csm);
      await prisma.order.update({ where: { id: order.id }, data: { client_id: company.id } });
      return { id: order.id, store: order.stores[0]!.id };
    };
    const [printing, fitting, booked, later, idle, other] = [await make(), await make(), await make(), await make(), await make(), (await makeOrder(csm)).order];
    const day = (n: number) => new Date(`${new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10)}T00:00:00Z`);
    const job = (order_id: number, status: "ASSIGNED" | "STARTED", n: number, store?: number) =>
      prisma.workJob.create({ data: { order_id, status, start_date: day(n), end_date: day(n), ...(store ? { stores: { create: [{ order_store_id: store }] } } : {}) } });
    await prisma.orderItem.updateMany({ where: { order_id: { in: [printing.id, other.id] } }, data: { started_at: new Date() } });
    await job(fitting.id, "STARTED", 0, fitting.store);
    await job(booked.id, "ASSIGNED", 0);
    await job(later.id, "ASSIGNED", 1);

    const now = await as(account).get("/api/client-portal/orders/now");
    expect(now.status, JSON.stringify(now.body)).toBe(200);
    expect(now.body.stores.map((s: { order_id: number; work: string }) => [s.order_id, s.work])).toEqual([
      [fitting.id, "Fitting now"],
      [booked.id, "Fitting today"],
      [printing.id, "Printing now"],
    ]);

    // A covering CSM's sheet shows a leave note before the work; saving it back never reaches the client.
    const saved = await as(csm).put(`/api/day-sheets/orders/${idle.id}/work`).send({ work_details: "For Ravi, on leave. Glow sign at the entrance" });
    expect(saved.body.work_details).toBe("Glow sign at the entrance");
    expect((await as(account).get(`/api/client-portal/orders/${idle.id}`)).body.work_details).toBe("Glow sign at the entrance");
    const found = await as(account).get("/api/client-portal/orders").query({ q: "glow sign" });
    expect(found.body.orders.map((o: { id: number }) => o.id)).toEqual([idle.id]);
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
  const HEAD = ["S.No", "Store Name", "Area Name", "Manager Name", "Contact Number", "Location Details", "Paster Name", "Remarks"];
  const sheet = (rows: unknown[][]) => {
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([HEAD, ...rows]), "T");
    return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  };
  let clientId: number;
  beforeAll(async () => {
    clientId = (await prisma.client.findFirstOrThrow({ where: { name: { equals: "Test client", mode: "insensitive" } } })).id;
  });
  const preview = (u: U, buf: Buffer) => as(u).post(`/api/recces/tasks/preview?client_id=${clientId}`).set("Content-Type", "application/octet-stream").send(buf);
  const assign = (u: U, rows: unknown[]) => as(u).post("/api/recces/tasks/assign").send({ client_id: clientId, rows });

  it("reads the sheet back with what it could not match, and makes nothing", async () => {
    const before = await prisma.recce.count();
    const place = uniq("Nowhere ");
    const res = await preview(admin, sheet([
      [1, "Store A", "warangal", "Ravi", "98765 43210", "Main Road", paster.name.toLowerCase(), "Front board"],
      [2, "", place, "", "", "", "Nobody Here", ""],
      [3],
    ]));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.rows).toHaveLength(2);
    expect(res.body.rows[0]).toMatchObject({ row: 2, store_name: "Store A", area_name: "Warangal", manager_name: "Ravi", manager_phone: "9876543210", address: "Main Road", paster_id: paster.id, notes: "Front board" });
    expect(res.body.rows[1]).toMatchObject({ row: 3, store_name: "", area_name: place, paster: "Nobody Here", paster_id: null });
    expect(await prisma.recce.count()).toBe(before);
  });

  it("assigns nothing while a row is wrong, then gives the corrected rows to the paster", async () => {
    const store = uniq("Store ");
    const good = { store_name: store, area_name: "Warangal", address: "Main Road", manager_name: "Ravi", manager_phone: "9876543210", paster_id: paster.id, notes: "Front board" };
    const refused = await assign(admin, [good, { ...good, store_name: "", area_name: uniq("Nowhere "), paster_id: null }]);
    expect(refused.status).toBe(400);
    expect(refused.body.problems.map((p: { row: number; field: string }) => [p.row, p.field])).toEqual([[1, "store_name"], [1, "area_name"], [1, "paster_id"]]);
    expect(await prisma.recce.count({ where: { store_name: store } })).toBe(0);

    const res = await assign(admin, [good]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.created).toBe(1);
    const list = await as(paster).get("/api/recces").query({ status: "DRAFT" });
    const row = list.body.recces.find((r: { store_name: string }) => r.store_name === store);
    expect(row).toMatchObject({ area_name: "Warangal", manager_name: "Ravi", manager_phone: "9876543210", address: "Main Road", notes: "Front board" });
    // Whoever gave it out can follow it until it is submitted; another CSM cannot.
    const given = async (u: U) => (await as(u).get("/api/recces").query({ assigned: "1" })).body.recces.map((r: { id: number }) => r.id);
    expect(await given(admin)).toContain(row.id);
    expect(await given(await makeUser("CSM"))).not.toContain(row.id);
    const open = await as(paster).get(`/api/recces/${row.id}`);
    expect(open.body).toMatchObject({ assigned_by: admin.name, manager_phone: "9876543210", can_edit: true });
  });

  it("is refused to a Paster", async () => {
    expect((await preview(paster, sheet([]))).status).toBe(403);
    expect((await assign(paster, [])).status).toBe(403);
  });
});
