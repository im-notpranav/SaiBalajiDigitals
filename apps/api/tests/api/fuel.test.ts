import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { as, makeUser, prisma, uniq } from "./helpers";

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

describe("fuel log", () => {
  it("requires and persists a reason when changing vehicle", async () => {
    const v = await prisma.vehicle.create({ data: { reg_no: uniq("ALT"), type: "Van" } });
    const data = { vehicle_id: v.id, filled_on: today(), odometer_km: 500, litres: 12, amount: 1000 };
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

    const first = await as(driver).post("/api/fuel").send({ vehicle_id: vehicleId, filled_on: today(), odometer_km: 12400, litres: 30, amount: 3000 });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.kmpl).toBeNull();

    const back = await as(driver).post("/api/fuel").send({ vehicle_id: vehicleId, filled_on: today(), odometer_km: 12300, litres: 20, amount: 2000 });
    expect(back.status).toBe(400);
    expect(back.body.message).toMatch(/12,400 km/);

    const second = await as(driver).post("/api/fuel").send({ vehicle_id: vehicleId, filled_on: today(), odometer_km: 12760, litres: 24, amount: 2400 });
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
    expect((await as(driver).post("/api/fuel").send({ vehicle_id: vehicleId, filled_on: "2099-01-01", odometer_km: 13000, litres: 5, amount: 500 })).status).toBe(400);
    expect((await as(driver).delete(`/api/fuel/${fill.id}`)).status).toBe(200);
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
    expect(fuel.at(-1)).toMatchObject({ "Meter km": 12760, "km per litre": "" });
    const helper = await makeUser("HELPER");
    expect((await book(helper)).SheetNames).toEqual(["Jobs", "Leave", "Overtime", "Payments"]);
    expect((await book(paster)).SheetNames).toEqual(["Jobs", "Leave", "Overtime", "Payments"]);
  });
});
