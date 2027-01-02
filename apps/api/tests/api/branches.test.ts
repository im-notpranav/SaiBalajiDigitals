import * as xlsx from "xlsx";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** Branches, phase 1 (owner, 2026-12-29): everyone and everything carries a branch; nothing else changes. */

type U = Awaited<ReturnType<typeof makeUser>>;
let superAdmin: U, admin: U, head: U, csm: U;
let hyd: number, vja: number;

const inBranch = async (role: Parameters<typeof makeUser>[0], branch_id: number) => {
  const u = await makeUser(role);
  return prisma.user.update({ where: { id: u.id }, data: { branch_id } });
};
const details = () => ({ name: "Branch Person", phone: "9876543210", email: "branch@example.com" });
const newUser = (over: object) => ({ ...details(), username: uniq("BR").toUpperCase(), password: "Secret#123", ...over });
const sheet = (rows: unknown[][]) => {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(rows), "OMS User Template");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
};
const upload = (rows: unknown[][]) => as(superAdmin).post("/api/users/import").set("Content-Type", "application/octet-stream").send(sheet(rows));

beforeAll(async () => {
  superAdmin = await makeUser("ADMIN", { is_super_admin: true });
  admin = await makeUser("ADMIN");
  head = await makeUser("OPERATIONS_HEAD");
  csm = await makeUser("CSM");
  hyd = (await prisma.branch.findUniqueOrThrow({ where: { code: "HYD" } })).id;
  vja = (await prisma.branch.findUniqueOrThrow({ where: { code: "VJA" } })).id;
});
afterAll(() => prisma.branch.update({ where: { id: vja }, data: { is_active: false } }));

describe("which branch a record takes", () => {
  it("puts branch roles in Hyderabad and leaves head office without one", async () => {
    expect(csm.branch_id).toBe(hyd);
    expect((await makeUser("PASTER")).branch_id).toBe(hyd);
    for (const role of ["ACCOUNTS", "COST_CONTROL_MANAGER", "TELECALLER", "OPERATIONS_HEAD"] as const) expect((await makeUser(role)).branch_id).toBeNull();
    expect(admin.branch_id).toBeNull();
  });

  it("follows the order's maker, and head office's orders go to Hyderabad", async () => {
    const there = await inBranch("CSM", vja);
    expect((await makeOrder(there)).order.branch_id).toBe(vja);
    expect((await makeOrder(csm)).order.branch_id).toBe(hyd);
    expect((await makeOrder(admin)).order.branch_id).toBe(hyd);
  });

  it("leaves general expense numbers without a branch", async () => {
    const o = await prisma.order.create({ data: { order_no: uniq("G"), client_name: "Office", creator_name: "x", is_general: true } });
    expect(o.branch_id).toBeNull();
  });

  it("moves an order when its CSM moves (owner, 2026-12-31)", async () => {
    const mover = await inBranch("CSM", vja);
    const { order } = await makeOrder(mover);
    await prisma.user.update({ where: { id: mover.id }, data: { branch_id: hyd } });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).branch_id).toBe(hyd);
  });

  it("gives a job its order's branch, also when it is linked later", async () => {
    const { order } = await makeOrder(await inBranch("CSM", vja));
    const day = new Date("2026-12-30T00:00:00Z");
    const linked = await prisma.workJob.create({ data: { order_id: order.id, csm_user_id: csm.id, start_date: day, end_date: day } });
    expect(linked.branch_id).toBe(vja);
    const later = await prisma.workJob.create({ data: { csm_user_id: csm.id, start_date: day, end_date: day } });
    expect(later.branch_id).toBe(hyd);
    expect((await prisma.workJob.update({ where: { id: later.id }, data: { order_id: order.id } })).branch_id).toBe(vja);
  });

  it("gives recces, machines and vehicles a branch", async () => {
    const paster = await inBranch("PASTER", vja);
    expect((await prisma.recce.create({ data: { created_by: paster.id } })).branch_id).toBe(vja);
    expect((await prisma.machine.create({ data: { name: uniq("Machine ") } })).branch_id).toBe(hyd);
    expect((await prisma.vehicle.create({ data: { reg_no: uniq("TS"), type: "Van" } })).branch_id).toBe(hyd);
  });
});

describe("a person's branch", () => {
  it("is set on the form, and only an open branch may be picked", async () => {
    const shut = await as(superAdmin).post("/api/users").send(newUser({ role: "HELPER", branch_id: vja }));
    expect(shut.status).toBe(400);
    expect(shut.body.message).toBe("Vijayawada is not open yet.");

    await prisma.branch.update({ where: { id: vja }, data: { is_active: true } });
    const made = await as(superAdmin).post("/api/users").send(newUser({ role: "HELPER", branch_id: vja }));
    expect(made.status).toBe(201);
    expect(made.body.branch_id).toBe(vja);
    await prisma.branch.update({ where: { id: vja }, data: { is_active: false } });

    // They may stay in a branch that is not open, and a save that leaves it out keeps it.
    const save = (over: object) => as(superAdmin).put(`/api/users/${made.body.id}`).send({ ...details(), username: made.body.username, role: "HELPER", ...over });
    expect((await save({ branch_id: vja })).status).toBe(200);
    expect((await save({})).body.branch_id).toBe(vja);
    expect((await save({ branch_id: null })).status).toBe(400);
    expect((await save({ branch_id: 999999 })).status).toBe(400);
    expect((await save({ branch_id: hyd })).body.branch_id).toBe(hyd);
    expect(await prisma.auditLog.count({ where: { table_name: "User", record_id: made.body.id, changed_by: superAdmin.id } })).toBeGreaterThan(0);

    const listed = await as(superAdmin).get("/api/users");
    expect(listed.body.users.find((u: { id: number }) => u.id === made.body.id).branch).toEqual({ id: hyd, name: "Hyderabad" });

    // Moving to head office takes the branch away.
    expect((await save({ role: "ACCOUNTS", branch_id: hyd })).status).toBe(400);
    expect((await save({ role: "ACCOUNTS" })).body.branch_id).toBeNull();
  });

  it("is read from the staff sheet by name or code", async () => {
    const name = uniq("SHEET").toUpperCase();
    const heads = ["Employee Name", "User Name", "Role Name", "Password", "Branch"];
    const bad = await upload([heads, ["A", name, "Helper", "Secret#123", "Chennai"]]);
    expect(bad.status).toBe(400);
    expect((await upload([heads, ["A", name, "Helper", "Secret#123", "Vijayawada"]])).status).toBe(400);
    expect((await upload([heads, ["A", name, "Accountant", "Secret#123", "Hyderabad"]])).status).toBe(400);
    expect((await upload([heads, ["A", name, "Helper", "Secret#123", "hyd"]])).status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { username: name } })).branch_id).toBe(hyd);
  });
});

describe("the Branches page", () => {
  it("lists the three branches to admins alone", async () => {
    const res = await as(admin).get("/api/branches");
    expect(res.status).toBe(200);
    // Another file may have made a branch of its own in the shared database.
    const ours = res.body.branches.filter((b: { code: string }) => ["HYD", "VJA", "BLR"].includes(b.code));
    expect(ours.map((b: { name: string; is_active: boolean }) => [b.name, b.is_active])).toEqual([["Hyderabad", true], ["Vijayawada", false], ["Bangalore", false]]);
    expect(res.body.branches[0].staff).toBeGreaterThan(0);
    for (const u of [csm, head]) expect((await as(u).get("/api/branches")).status).toBe(403);
  });

  it("lets the super admin correct details, and not whether it is open", async () => {
    expect((await as(admin).patch(`/api/branches/${vja}`).send({ phone: "1" })).status).toBe(403);
    const res = await as(superAdmin).patch(`/api/branches/${vja}`).send({ phone: " 0866 123456 " });
    expect(res.status).toBe(200);
    expect(res.body.branch.phone).toBe("0866 123456");
    expect((await as(superAdmin).patch(`/api/branches/${vja}`).send({ is_active: true })).status).toBe(400);
    expect((await as(superAdmin).patch(`/api/branches/${vja}`).send({ name: "Hyderabad" })).status).toBe(409);
    expect((await as(superAdmin).patch("/api/branches/999999").send({ phone: "1" })).status).toBe(404);
  });
});
