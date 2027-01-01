import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as xlsx from "xlsx";
import { as, makeUser, prisma, uniq } from "./helpers";

/** The daily absent list and its Excel file, worked out from logins and leave (owner, 2026-12-28). */

type U = Awaited<ReturnType<typeof makeUser>>;
// 5 January 2027 is a Tuesday, the 10th a Sunday.
const DAY = "2027-01-05";
let ccm: U, csm: U, present: U, half: U, absent: U, leave: U, pending: U, gone: U, office: U, later: U;

/** The code is the username without its leading SBD (owner, 2026-12-29). */
const person = async (role: "PASTER" | "HELPER" | "DRIVER", code: string | null, over = {}) => {
  const u = await makeUser(role);
  return prisma.user.update({ where: { id: u.id }, data: { ...(code && { username: `SBD${code.toUpperCase()}` }), created_at: new Date("2026-06-01"), ...over } });
};
const login = (u: U, status: "DONE" | "NO_LOGOUT", day = DAY) =>
  prisma.attendance.create({
    data: {
      user_id: u.id, day: new Date(day), status, in_at: new Date(`${day}T09:00:00+05:30`), in_lat: 17.9, in_lng: 79.5,
      ...(status === "DONE" && { out_at: new Date(`${day}T18:00:00+05:30`), minutes: 540 }),
    },
  });
const daily = async (date = DAY, u = ccm) => (await as(u).get(`/api/attendance/daily?date=${date}`)).body;
const statusOf = (body: any, u: U) => body.rows.find((r: any) => r.user_id === u.id)?.status;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-11T10:00:00+05:30"));
  [ccm, csm] = [await makeUser("COST_CONTROL_MANAGER"), await makeUser("CSM")];
  present = await person("PASTER", "990001");
  half = await person("HELPER", "990002");
  absent = await person("DRIVER", "99003", { name: `A & B <${uniq("x")}>` });
  leave = await person("PASTER", uniq("Z"));
  pending = await person("PASTER", null);
  gone = await person("PASTER", null, { is_active: false });
  later = await person("PASTER", null, { created_at: new Date("2027-01-06T00:00:00+05:30") });
  office = await prisma.user.update({ where: { id: (await makeUser("OPERATION_MANAGER")).id }, data: { extra_roles: ["DRIVER"] } });
  await login(present, "DONE");
  await login(half, "NO_LOGOUT");
  const range = { from_date: new Date("2027-01-04"), to_date: new Date("2027-01-10") };
  await prisma.leaveRecord.createMany({
    data: [
      { user_id: leave.id, ...range, status: "APPROVED" },
      { user_id: pending.id, ...range, status: "PENDING" },
      { user_id: absent.id, ...range, status: "APPROVED", cancelled_at: new Date() },
    ],
  });
});
afterAll(() => void vi.useRealTimers());

describe("the daily absent list", () => {
  it("takes each status from the logins and approved leave", async () => {
    const body = await daily();
    expect(body).toMatchObject({ day: DAY, day_off: null });
    expect([present, half, absent, leave, pending].map((u) => statusOf(body, u))).toEqual(["PRESENT", "HALF_DAY", "ABSENT", "ON_LEAVE", "ABSENT"]);
    // Left, not yet joined, or an office person who did not work that day.
    expect([gone, later, office].map((u) => statusOf(body, u))).toEqual([undefined, undefined, undefined]);
    const order = body.rows.map((r: any) => r.user_id);
    expect(order.indexOf(absent.id)).toBeLessThan(order.indexOf(present.id)); // 99003 before 990001
    expect(order.indexOf(present.id)).toBeLessThan(order.indexOf(pending.id)); // numbers before letters
  });

  it("lists someone who has left, or an office person, on a day they worked", async () => {
    await login(gone, "DONE", "2027-01-07");
    await login(office, "DONE", "2027-01-07");
    const body = await daily("2027-01-07");
    expect(body.rows.find((r: any) => r.user_id === office.id)).toMatchObject({ status: "PRESENT", role: "DRIVER" });
    expect(statusOf(body, gone)).toBe("PRESENT");
  });

  it("makes nobody absent on a Sunday or a public holiday", async () => {
    const sunday = await daily("2027-01-10");
    expect(sunday.day_off).toBe("Sunday");
    expect([absent, leave].map((u) => statusOf(sunday, u))).toEqual(["DAY_OFF", "DAY_OFF"]);
    const holiday = await prisma.publicHoliday.create({ data: { day: new Date("2027-01-08"), name: "Test holiday" } });
    expect(statusOf(await daily("2027-01-08"), absent)).toBe("DAY_OFF");
    await prisma.publicHoliday.delete({ where: { id: holiday.id } });
  });

  it("refuses a wrong or future date, and anyone outside the office", async () => {
    expect((await as(ccm).get("/api/attendance/daily?date=2027-02-31")).status).toBe(400);
    expect((await as(ccm).get("/api/attendance/daily?date=2027-01-12")).status).toBe(400);
    for (const u of [csm, present]) for (const p of ["daily", "daily/excel"]) expect((await as(u).get(`/api/attendance/${p}?date=${DAY}`)).status).toBe(403);
  });

  it("downloads the Absent Detail sheet and the full list", async () => {
    const res = await as(ccm).get(`/api/attendance/daily/excel?date=${DAY}`).buffer(true).parse((r, done) => {
      const parts: Buffer[] = [];
      r.on("data", (c: Buffer) => parts.push(c));
      r.on("end", () => done(null, Buffer.concat(parts)));
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toContain("Absent Detail 05-01-2027.xlsx");
    const wb = xlsx.read(res.body, { type: "buffer" });
    expect(wb.SheetNames).toEqual(["Absent Detail", "All Staff"]);
    const [title, head, ...rows] = xlsx.utils.sheet_to_json<any[]>(wb.Sheets["Absent Detail"], { header: 1 });
    expect(title[0]).toBe("05-01-2027 - Absent Detail");
    expect(head).toEqual(["S.No", "Name Of Emp", "Code", "Status"]);
    expect(rows.map((r) => r[0])).toEqual(rows.map((_, i) => i + 1));
    expect(rows.find((r) => r[1] === absent.name)?.slice(1)).toEqual([absent.name, 99003, "Absent"]);
    expect(rows.find((r) => r[1] === leave.name)?.[3]).toBe("On leave");
    expect(rows.some((r) => r[1] === present.name)).toBe(false);
    const all = xlsx.utils.sheet_to_json<any[]>(wb.Sheets["All Staff"], { header: 1 });
    expect(all.find((r) => r[1] === present.name)?.slice(3)).toEqual(["Paster", "Present", expect.stringMatching(/^9:00/), expect.stringMatching(/^6:00/), expect.any(String), ""]);
  });
});
