import { describe, expect, it } from "vitest";
import { lineSft, sizeForSft } from "../../../web/src/lib/custom-sft";
import { lineMoney } from "../../src/utils/line-money";

describe("custom SFT", () => {
  it("keeps the shape and gives the typed SFT, by the server's own rule", () => {
    for (const [width, height] of [[48, 36], [120, 36], [37.5, 91.25], [240, 120], [6, 4]]) {
      for (const qty of [1, 2, 3, 7]) {
        for (const total of [5, 12.5, 15, 33.33, 100, 250]) {
          const size = sizeForSft(total, qty, { width, height })!;
          expect(lineMoney({ ...size, qty, rate: 10 }).total_sft).toBe(total);
          expect(Math.abs(size.width / size.height / (width / height) - 1)).toBeLessThan(0.03);
        }
      }
    }
  });

  it("makes a square when no size is typed", () => {
    expect(sizeForSft(4, 1, { width: 0, height: 0 })).toEqual({ width: 24, height: 24 });
    expect(sizeForSft(4, 1, { width: 48, height: 0 })).toEqual({ width: 24, height: 24 });
  });

  it("leaves the size alone when it already comes to the figure", () => {
    expect(sizeForSft(24, 2, { width: 48, height: 36 })).toEqual({ width: 48, height: 36 });
  });

  it("gives the closest size when no two-decimal size is exact", () => {
    const size = sizeForSft(50000, 5000, { width: 48, height: 36 })!;
    expect(Math.abs(lineSft(size.width, size.height, 5000) - 50000)).toBeLessThan(1);
  });

  it("gives nothing without an SFT or a qty", () => {
    expect(sizeForSft(0, 1, { width: 48, height: 36 })).toBeNull();
    expect(sizeForSft(10, 0, { width: 48, height: 36 })).toBeNull();
  });
});
