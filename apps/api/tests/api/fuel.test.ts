import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { as, makeUser, prisma, uniq } from "./helpers";
import { objectStore } from "../../src/utils/object-store";

/** Change list 2026-12-20 J: the driver's fuel log and mileage. */

let driver: Awaited<ReturnType<typeof makeUser>>;
let other: Awaited<ReturnType<typeof makeUser>>;
let pm: Awaited<ReturnType<typeof makeUser>>;
let paster: Awaited<ReturnType<typeof makeUser>>;
let vehicleId: number;

const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

beforeAll(async () => {
  driver = await makeUser("DRIVER");
  other = await makeUser("DRIVER");
  pm = await makeUser("OPERATION_MANAGER");
  paster = await makeUser("PASTER");
  const v = await prisma.vehicle.create({ data: { reg_no: uniq("TS09"), type: "Tata Ace", usual_driver_id: driver.id } });
  vehicleId = v.id;
});

/** A tiny JPEG, different for each kind. */
const jpeg = (text: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`fuel photo ${text}`)]);
const photos = { METER: jpeg("METER").toString("base64"), PUMP_ZERO: jpeg("PUMP_ZERO").toString("base64"), PUMP_FULL: jpeg("PUMP_FULL").toString("base64"), BILL: jpeg("BILL").toString("base64") };

describe("fuel log", () => {
  it("requires and persists a reason when changing vehicle", async () => {
    const v = await prisma.vehicle.create({ data: { reg_no: uniq("ALT"), type: "Van" } });
    const data = { vehicle_id: v.id, filled_on: today(), odometer_km: 500, litres: 12, amount: 1000, photos };
    expect((await as(driver).post("/api/fuel").send(data)).status).toBe(400);
    const saved = await as(driver).post("/api/fuel").send({ ...data, substitution_reason: "Tyre repair" });
    expect(saved.status).toBe(201);
    expect((await prisma.fuelFill.findFirstOrThrow({ where: { vehicle_id: v.id } })).substitution_reason).toBe("Tyre repair");
    await prisma.fuelFill.deleteMany({ where: { vehicle_id: v.id } });
  });
  it("records fills and works out km per litre", async () => {
    const vehicles = await as(driver).get("/api/fuel/vehicles");
    expect(vehicles.status).toBe(200);
    expect(vehicles.body[0]).toMatchObject({ id: vehicleId, mine: true, last_km: null });

    const first = await as(driver).post("/api/fuel").send({ vehicle_id: vehicleId, filled_on: today(), odometer_km: 12400, litres: 30, amount: 3000, photos });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.kmpl).toBeNull();

    const back = await as(driver).post("/api/fuel").send({ vehicle_id: vehicleId, filled_on: today(), odometer_km: 12300, litres: 20, amount: 2000, photos });
    expect(back.status).toBe(400);
    expect(back.body.message).toMatch(/12,400 km/);

    const second = await as(driver).post("/api/fuel").send({ vehicle_id: vehicleId, filled_on: today(), odometer_km: 12760, litres: 24, amount: 2400, photos });
    expect(second.status).toBe(201);
    expect(second.body).toMatchObject({ km: 360, kmpl: 15 });

    const mine = await as(driver).get("/api/fuel");
    expect(mine.body.fills).toHaveLength(2);
    expect(mine.body.fills[0]).toMatchObject({ odometer_km: 12760, kmpl: 15, can_delete: true });

    const office = await as(pm).get(`/api/fuel?month=${today().slice(0, 7)}&vehicle_id=${vehicleId}`);
    expect(office.status).toBe(200);
    expect(office.body.vehicles[0]).toMatchObject({ id: vehicleId, fills: 2, km: 360, kmpl: 15 });
    expect(office.body.vehicles[0]).not.toHaveProperty("amount");
    expect(office.body.vehicles[0]).not.toHaveProperty("per_km");
    expect(office.body.fills[0]).not.toHaveProperty("amount");
  });

  it("keeps drivers to their own entries and refuses other roles", async () => {
    const mine = await as(other).get("/api/fuel");
    expect(mine.body.fills).toHaveLength(0);
    const fill = await prisma.fuelFill.findFirstOrThrow({ where: { vehicle_id: vehicleId }, orderBy: { id: "asc" } });
    expect((await as(other).delete(`/api/fuel/${fill.id}`)).status).toBe(403);
    expect((await as(paster).get("/api/fuel")).status).toBe(403);
    expect((await as(driver).post("/api/fuel").send({ vehicle_id: vehicleId, filled_on: "2099-01-01", odometer_km: 13000, litres: 5, amount: 500, photos })).status).toBe(400);
    expect((await as(driver).delete(`/api/fuel/${fill.id}`)).status).toBe(200);
  });
});

describe("fuel refill photos and the least mileage (2026-12-28)", () => {
  let van: number;
  const send = (odometer_km: number, litres: number, over: object = {}) =>
    as(driver).post("/api/fuel").send({ vehicle_id: van, filled_on: today(), odometer_km, litres, amount: 1000, substitution_reason: "Own van in repair", photos, ...over });
  beforeAll(async () => {
    van = (await prisma.vehicle.create({ data: { reg_no: uniq("LOW"), type: "Van" } })).id;
  });

  it("needs all four photos from a driver, and real ones", async () => {
    const { BILL, ...three } = photos;
    const none = await send(1000, 30, { photos: three });
    expect(none.status).toBe(400);
    expect(none.body.message).toMatch(/photo of the bill/);
    const text = await send(1000, 30, { photos: { ...photos, METER: Buffer.from("not a photo at all").toString("base64") } });
    expect(text.status).toBe(400);
    expect(await prisma.fuelFill.count({ where: { vehicle_id: van } })).toBe(0);
  });

  it("tells the Admin below 14 km per litre, and not at 14", async () => {
    const admin = await makeUser("ADMIN");
    const alerts = () => prisma.notification.findMany({ where: { user_id: admin.id, link: { startsWith: "fuel/" } } });
    expect((await send(1000, 30)).status).toBe(201);
    const fine = await send(1140, 10);
    expect(fine.body).toMatchObject({ kmpl: 14, low: false });
    expect(await alerts()).toHaveLength(0);
    const low = await send(1270, 10);
    expect(low.body).toMatchObject({ kmpl: 13, low: true, min_kmpl: 14 });
    const told = await alerts();
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ kind: "warning", link: `fuel/${low.body.id}/${today().slice(0, 7)}` });
    expect(told[0].body).toContain("13 km per litre");
    const month = await as(admin).get(`/api/fuel?month=${today().slice(0, 7)}&vehicle_id=${van}`);
    expect(month.body.fills.map((f: { low: boolean }) => f.low)).toEqual([true, false, false]);
  });

  it("shows the photos to the driver and the Admin, without the amounts to the Production Manager", async () => {
    const admin = await makeUser("ADMIN");
    const fill = await prisma.fuelFill.findFirstOrThrow({ where: { vehicle_id: van }, orderBy: { id: "asc" } });
    const url = (kind: string) => `/api/fuel/${fill.id}/photo/${kind}`;
    const bill = await as(admin).get(url("BILL"));
    expect(bill.status).toBe(200);
    expect(bill.headers["content-type"]).toBe("image/jpeg");
    expect(Buffer.from(bill.body).equals(jpeg("BILL"))).toBe(true);
    expect((await as(driver).get(url("METER"))).status).toBe(200);
    expect((await as(other).get(url("METER"))).status).toBe(404);
    expect((await as(paster).get(url("METER"))).status).toBe(403);
    expect((await as(pm).get(url("METER"))).status).toBe(200);
    expect((await as(pm).get(url("BILL"))).status).toBe(404);
    expect((await as(pm).get(url("PUMP_FULL"))).status).toBe(404);
    const list = await as(pm).get(`/api/fuel?month=${today().slice(0, 7)}&vehicle_id=${van}`);
    expect(list.body.fills[0].photos).toEqual(["METER", "PUMP_ZERO"]);
  });

  it("removes the stored photos with the fill, and saves a double tap once", async () => {
    const both = await Promise.all([send(1500, 10), send(1500, 10)]);
    expect(both.map((r) => r.status).filter((x) => x === 201)).toHaveLength(1);
    const fill = await prisma.fuelFill.findFirstOrThrow({ where: { vehicle_id: van, odometer_km: 1500 }, include: { photos: true } });
    const key = fill.photos[0].storage_key!;
    expect(await objectStore!.get(key)).not.toBeNull();
    expect((await as(driver).delete(`/api/fuel/${fill.id}`)).status).toBe(200);
    expect(await objectStore!.get(key)).toBeNull();
    await prisma.fuelFill.deleteMany({ where: { vehicle_id: van } });
  });
});

describe("my month in Excel", () => {
  const book = async (u: Awaited<ReturnType<typeof makeUser>>) => {
    const res = await as(u).get(`/api/my/export?month=${today().slice(0, 7)}`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    return xlsx.read(res.body as Buffer, { type: "buffer" });
  };

  it("gives a driver their fuel fills with mileage, and a helper the same sheets as a paster", async () => {
    const d = await book(driver);
    expect(d.SheetNames).toEqual(["Jobs", "Leave", "Overtime", "Payments", "Fuel"]);
    const fuel = xlsx.utils.sheet_to_json<Record<string, unknown>>(d.Sheets.Fuel);
    expect(fuel.at(-1)).toMatchObject({ "Meter Km": 12760, "Km Per Litre": "" });
    const helper = await makeUser("HELPER");
    expect((await book(helper)).SheetNames).toEqual(["Jobs", "Leave", "Overtime", "Payments"]);
    expect((await book(paster)).SheetNames).toEqual(["Jobs", "Leave", "Overtime", "Payments"]);
  });
});
