import { beforeAll, describe, expect, it } from "vitest";
import { addDays, todayIST } from "../../src/utils/work-allocation";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

/** Custom jobs: no order, a store name and an area; field staff ask, a manager approves (2026-12-27). */

type U = Awaited<ReturnType<typeof makeUser>>;
let pm: U, admin: U, driver: U, paster: U, csm: U, area: string;
const today = todayIST();

beforeAll(async () => {
  [pm, admin, driver, paster, csm] = [await makeUser("OPERATION_MANAGER"), await makeUser("ADMIN"), await makeUser("DRIVER"), await makeUser("PASTER"), await makeUser("CSM")];
  area = uniq("Area");
  await addMasters({ locations: [area] });
});

describe("made by the manager", () => {
  const make = (b: object) => as(pm).post("/api/work-jobs").send({ start_date: today, custom_name: "Big C Kurnool", area_name: area, ...b });

  it("needs a name and a listed area only", async () => {
    const r = await make({});
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ custom_name: "Big C Kurnool", order: null, csm: null, label: "Big C Kurnool", area: { name: area }, members: [] });
    expect((await make({ area_name: null, locality: "LOCAL" })).status).toBe(400);
    expect((await make({ area_name: "Nowhere at all" })).status).toBe(400);
    // Without a name it is a normal job, which still needs its CSM.
    expect((await make({ custom_name: null })).body.message).toMatch(/CSM/);
    const order = await prisma.order.create({ data: { order_no: uniq("T"), client_name: "C", creator_name: "x" } });
    expect((await make({ order_id: order.id })).status).toBe(400);
  });

  it("can be edited, found, and shows on the grid", async () => {
    const { body } = await make({ custom_name: "Odd Shop", member_ids: [paster.id] });
    const edit = await as(pm).put(`/api/work-jobs/${body.id}`).send({ start_date: today, custom_name: "Odd Shop 2", area_name: area, member_ids: [paster.id] });
    expect(edit.body.custom_name).toBe("Odd Shop 2");
    expect((await as(pm).get("/api/work-jobs?q=odd shop")).body.jobs.map((j: any) => j.id)).toContain(body.id);
    const grid = await as(pm).get(`/api/work-jobs/grid?from=${today}&days=1`);
    expect(grid.body.jobs[body.id].custom_name).toBe("Odd Shop 2");
    expect((await prisma.notification.findFirstOrThrow({ where: { user_id: paster.id }, orderBy: { id: "asc" } })).title).toBe("New job at Odd Shop");
  });
});

describe("asked for by field staff", () => {
  const ask = (u: U, b: object = {}) => as(u).post("/api/my/custom-jobs").send({ name: "Reliance Smart", area_name: area, work_date: today, ...b });

  it("needs a name and area, and is for field staff", async () => {
    expect((await ask(driver, { name: "" })).status).toBe(400);
    expect((await ask(driver, { area_name: "" })).status).toBe(400);
    expect((await ask(driver, { area_name: "Nowhere at all" })).status).toBe(400);
    expect((await ask(driver, { work_date: addDays(today, -1) })).status).toBe(400);
    expect((await ask(csm)).status).toBe(403);
    expect((await as(driver).get("/api/my/areas")).body.areas).toContain(area);
  });

  it("becomes a job with the person on it only when approved, once", async () => {
    const r = await ask(driver);
    expect(r.body).toMatchObject({ status: "PENDING", name: "Reliance Smart", work_details: null });
    expect((await as(driver).get("/api/my/work-jobs")).body.jobs).toHaveLength(0);
    expect(await prisma.notification.count({ where: { user_id: pm.id, link: `custom-jobs/${r.body.id}` } })).toBe(1);
    expect((await as(pm).get("/api/custom-jobs")).body.waiting.map((x: any) => x.id)).toContain(r.body.id);
    const approve = (u: U) => as(u).post(`/api/custom-jobs/${r.body.id}/approve`).send({});
    expect((await approve(driver)).status).toBe(403);
    expect((await Promise.all([approve(pm), approve(admin)])).map((x) => x.status).sort()).toEqual([201, 409]);
    const mine = (await as(driver).get("/api/my/work-jobs")).body.jobs;
    expect(mine).toMatchObject([{ custom_name: "Reliance Smart", status: "ASSIGNED" }]);
    expect((await as(driver).put(`/api/my/work-jobs/${mine[0].id}/status`).send({ status: "STARTED" })).status).toBe(200);
  });

  it("the approver may change it and add people", async () => {
    const { body } = await ask(paster, { work_date: addDays(today, 5) });
    const r = await as(admin)
      .post(`/api/custom-jobs/${body.id}/approve`)
      .send({ custom_name: "Reliance Digital", area_name: area, start_date: addDays(today, 6), member_ids: [paster.id, driver.id] });
    expect(r.status).toBe(201);
    expect(r.body.members).toHaveLength(2);
    expect(await prisma.customJobRequest.findUnique({ where: { id: body.id } })).toMatchObject({ status: "APPROVED", decided_by: admin.id, work_job_id: r.body.id });
  });

  it("a clash leaves the request waiting", async () => {
    const { body } = await ask(paster, { work_date: addDays(today, 6) });
    expect((await as(pm).post(`/api/custom-jobs/${body.id}/approve`).send({})).status).toBe(409);
    expect((await prisma.customJobRequest.findUniqueOrThrow({ where: { id: body.id } })).status).toBe("PENDING");
    expect((await as(pm).post(`/api/custom-jobs/${body.id}/reject`).send({})).status).toBe(400);
    expect((await as(pm).post(`/api/custom-jobs/${body.id}/reject`).send({ reason: "Already booked" })).status).toBe(200);
    expect((await as(paster).get("/api/my/custom-jobs")).body.requests[0]).toMatchObject({ status: "REJECTED", reject_reason: "Already booked" });
  });
});
