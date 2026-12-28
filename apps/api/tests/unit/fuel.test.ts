import { describe, expect, it } from "vitest";
import { vehicleMileage } from "../../src/utils/fuel";

describe("vehicleMileage (full-tank method)", () => {
  it("gives no mileage for the first fill", () => {
    const r = vehicleMileage([{ id: 1, odometer_km: 12400, litres: 30, full_tank: true }]);
    expect(r.rows[0].kmpl).toBeNull();
    expect(r.average).toBeNull();
  });

  it("divides km since the last full fill by the litres put in now", () => {
    const r = vehicleMileage([
      { id: 1, odometer_km: 12400, litres: 30, full_tank: true },
      { id: 2, odometer_km: 12760, litres: 24, full_tank: true },
    ]);
    expect(r.rows[1]).toMatchObject({ km: 360, litres: 24, kmpl: 15 });
    expect(r.average).toBe(15);
  });

  it("adds part fills to the next full fill", () => {
    const r = vehicleMileage([
      { id: 1, odometer_km: 1000, litres: 40, full_tank: true },
      { id: 2, odometer_km: 1200, litres: 10, full_tank: false },
      { id: 3, odometer_km: 1450, litres: 20, full_tank: true },
    ]);
    expect(r.rows.find((x) => x.id === 2)?.kmpl).toBeNull();
    expect(r.rows.find((x) => x.id === 3)).toMatchObject({ km: 450, litres: 30, kmpl: 15 });
  });

  it("sorts by odometer and flags a fill below 14 km per litre", () => {
    const r = vehicleMileage([
      { id: 4, odometer_km: 1750, litres: 20, full_tank: true },
      { id: 2, odometer_km: 1300, litres: 20, full_tank: true },
      { id: 1, odometer_km: 1000, litres: 40, full_tank: true },
      { id: 3, odometer_km: 1600, litres: 20, full_tank: true },
    ]);
    // 15, 15, 7.5 km/l; average 750 km / 60 l = 12.5; 7.5 is below 14.
    expect(r.average).toBe(12.5);
    expect(r.rows.find((x) => x.id === 4)).toMatchObject({ km: 150, kmpl: 7.5, low: true });
    expect(r.rows.find((x) => x.id === 2)?.low).toBe(false);
  });

  it("takes exactly 14 km per litre as fine and 13.9 as low", () => {
    const r = vehicleMileage([
      { id: 1, odometer_km: 1000, litres: 40, full_tank: true },
      { id: 2, odometer_km: 1140, litres: 10, full_tank: true },
      { id: 3, odometer_km: 1279, litres: 10, full_tank: true },
    ]);
    expect(r.rows.map((x) => x.low)).toEqual([false, false, true]);
  });
});
