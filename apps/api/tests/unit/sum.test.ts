import { describe, expect, it } from "vitest";
import { isSum, plainFigure, sumOf, sumText } from "../../../web/src/lib/sum";

/** The sums a rate box takes (owner, 2026-12-29). */
describe("a sum in a rate box", () => {
  it.each([
    ["12*1.18", 14.16], ["12x1.18", 14.16], ["12 × 2", 24], ["100÷8", 12.5], ["10+5*2", 20], ["(10+5)*2", 30], ["(40+25)/2", 32.5],
    ["20-5-3", 12], ["100/3", 33.33], ["1.005*1", 1.01], ["100+18%", 118], ["200-10%", 180], ["200*18%", 36], [".5*4", 2], ["5-5", 0], ["(50)", 50],
  ])("%s", (text, answer) => expect(sumOf(sumText(text))).toBe(answer));

  it.each(["12*", "*2", "(3+4", "3+4)", "5/0", "3-5", "1..2+1", "2 3", "", "()", "+"])("gives nothing for %s", (text) => expect(sumOf(sumText(text))).toBeNull());

  it("keeps a plain figure as typed, with two decimals", () => {
    expect([isSum("12.5"), isSum("12+5")]).toEqual([false, true]);
    expect([plainFigure("12."), plainFigure("₹1,234.567"), plainFigure("")]).toEqual(["12.", "1234.56", ""]);
    expect(sumText("alert(1)")).toBe("(1)");
  });
});
