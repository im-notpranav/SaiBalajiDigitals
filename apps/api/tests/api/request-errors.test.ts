import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import app from "../../src/app";
import { as, makeUser, prisma } from "./helpers";

/** One failed query must cost one request its answer, not everyone the API or their sign-in. */
let csm: Awaited<ReturnType<typeof makeUser>>;
let admin: typeof csm;
const TOO_BIG = 99999999999;

beforeAll(async () => {
  csm = await makeUser("CSM");
  admin = await makeUser("ADMIN");
});
afterEach(() => vi.restoreAllMocks());

const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});
const down = () => Promise.reject(new Error("Can't reach database server")) as any;

describe("an id no row could have", () => {
  it("is refused, not sent to the database", async () => {
    expect((await as(csm).delete(`/api/day-sheets/${TOO_BIG}`)).status).toBe(400);
    expect((await as(csm).delete(`/api/order-blocks/exceptions/${TOO_BIG}`)).status).toBe(400);
  });

  it("still answers 404 for an ordinary id with no row", async () => {
    expect((await as(csm).delete("/api/day-sheets/2147483647")).status).toBe(404);
    expect((await as(csm).delete("/api/order-blocks/exceptions/2147483647")).status).toBe(404);
  });
});

describe("a query that fails", () => {
  it("answers 500 without the details", async () => {
    const log = quiet();
    const answers = [];
    vi.spyOn(prisma.daySheetEntry, "deleteMany").mockImplementation(down);
    answers.push(await as(csm).delete("/api/day-sheets/1"));
    vi.spyOn(prisma.orderBlockException, "deleteMany").mockImplementation(down);
    answers.push(await as(csm).delete("/api/order-blocks/exceptions/1"));
    vi.spyOn(prisma.orderBlockException, "count").mockImplementation(down);
    answers.push(await as(admin).get("/api/order-blocks/exceptions/count"));
    vi.spyOn(prisma.client, "findMany").mockImplementation(down);
    answers.push(await as(admin).get("/api/order-blocks/clients"));
    for (const r of answers) {
      expect(r.status).toBe(500);
      expect(r.body).toEqual({ message: "Internal server error" });
    }
    expect(log).toHaveBeenCalled();
  });

  it("does not sign anyone out", async () => {
    quiet();
    vi.spyOn(prisma.user, "findUnique").mockImplementation(down);
    const r = await as(csm).get("/api/auth/me");
    expect(r.status).toBe(503);
    expect(r.headers["set-cookie"]).toBeUndefined();
  });
});

describe("what is still refused as before", () => {
  it("a forged token is a 401", async () => {
    expect((await request(app).get("/api/day-sheets").set("Cookie", "token=forged")).status).toBe(401);
  });

  it("a body that cannot be read is a 400, and one too large a 413, both in JSON", async () => {
    const send = (body: string) => request(app).post("/api/auth/login").set("Content-Type", "application/json").send(body);
    const broken = await send("{");
    expect(broken.status).toBe(400);
    expect(broken.body.message).toMatch(/could not be read/);
    const large = await send(JSON.stringify({ username: "x".repeat(1_100_000) }));
    expect(large.status).toBe(413);
    expect(large.body.message).toMatch(/too large/);
  });
});
