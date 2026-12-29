import { expect, it } from "vitest";
import { as, makeUser, prisma } from "./helpers";

/** Profit & Loss and the costs behind it are the Super Admin's alone (owner, 2026-12-29). */

const READS = ["/api/reports/profit", "/api/reports/profit/export", "/api/reports/profit/order/1", "/api/production-costs", "/api/production-costs/template", "/api/production-costs/overheads"];
const ROLES = ["ADMIN", "OPERATIONS_HEAD", "OPERATION_MANAGER", "PRODUCTION_MANAGER", "CSM", "ACCOUNTS", "PASTER"] as const;

it("every other role is refused on every profit and cost address", async () => {
  for (const role of ROLES) {
    const u = await makeUser(role);
    for (const url of READS) expect((await as(u).get(url)).status, `${role} ${url}`).toBe(403);
    for (const url of ["/api/production-costs/1", "/api/production-costs/lines/1"]) expect((await as(u).put(url).send({ rate: 1, per_piece: false })).status, `${role} ${url}`).toBe(403);
  }
});

it("is shut at once when the Super Admin right is taken away", async () => {
  const u = await makeUser("ADMIN", { is_super_admin: true });
  expect((await as(u).get("/api/reports/profit")).status).toBe(200);
  await prisma.user.update({ where: { id: u.id }, data: { is_super_admin: false } });
  expect((await as(u).get("/api/reports/profit")).status).toBe(403);
});
