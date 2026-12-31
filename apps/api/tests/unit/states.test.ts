import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { STATES, stateOf, stateOfGstin } from "../../src/utils/states";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../../../..", p), "utf8").replace(/\r/g, "");

describe("states", () => {
  it("lists every state and union territory once, A to Z", () => {
    expect(STATES).toHaveLength(36);
    expect(new Set(STATES).size).toBe(36);
    expect(STATES[0]).toBe("Andaman and Nicobar Islands");
  });

  it("reads the state from a GSTIN", () => {
    expect(stateOfGstin("36ABCDE1234F1Z5")).toBe("Telangana");
    expect(stateOfGstin("37")).toBe("Andhra Pradesh");
    expect(stateOfGstin("28ABCDE1234F1Z5")).toBe("Andhra Pradesh");
    expect(stateOfGstin("3")).toBeNull();
    expect(stateOfGstin("99ABCDE1234F1Z5")).toBeNull();
    expect(stateOfGstin(null)).toBeNull();
  });

  it("knows a state however it is typed", () => {
    expect(stateOf(" telangana ")).toBe("Telangana");
    expect(stateOf("TAMILNADU")).toBe("Tamil Nadu");
    expect(stateOf("Jammu & Kashmir")).toBe("Jammu and Kashmir");
    expect(stateOf("Hyderabad")).toBeNull();
    expect(stateOf("")).toBeNull();
  });
});

describe("copies kept by the web app", () => {
  it("has the same states", () => {
    const rest = (p: string) => read(p).split("\n").slice(1);
    expect(rest("apps/web/src/lib/states.ts")).toEqual(rest("apps/api/src/utils/states.ts"));
  });

  it("spells names the same way", () => {
    const rules = (p: string) => [...read(p).matchAll(/^(?:const S\w+ = new Set.*|export (?:const smallWords|function properName)[\s\S]*?^(?:  \);|\}))$/gm)].map((m) => m[0].replace("raw: string", "raw: unknown"));
    expect(rules("apps/web/src/lib/proper-name.ts")).toHaveLength(5);
    expect(rules("apps/web/src/lib/proper-name.ts")).toEqual(rules("apps/api/src/utils/master-names.ts"));
  });
});
