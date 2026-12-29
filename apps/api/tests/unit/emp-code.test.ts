import { describe, expect, it } from "vitest";
import { empCode, withEmpCode } from "../../src/utils/emp-code";

describe("the employee code", () => {
  it("is the username without its leading SBD", () => {
    expect(empCode("SBD300")).toBe("300");
    expect(empCode("SBD007")).toBe("007");
    expect(empCode("sbd12")).toBe("12");
  });
  it("shows any other username whole", () => {
    expect(empCode("RAMESH")).toBe("RAMESH");
    expect(empCode("300SBD")).toBe("300SBD");
    expect(empCode("SBD")).toBe("SBD");
  });
  it("replaces the username in a reply", () => {
    expect(withEmpCode({ id: 1, username: "SBD300" })).toEqual({ id: 1, emp_code: "300" });
  });
});
