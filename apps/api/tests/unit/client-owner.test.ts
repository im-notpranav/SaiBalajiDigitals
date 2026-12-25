import { describe, expect, it } from "vitest";
import { matchCsm, ownerProblem } from "../../src/utils/client-owner";
import { activeRelease } from "../../src/utils/order-blocks";

const csms = [
  { id: 1, name: "Shiva Kumar", username: "SHIVA" },
  { id: 2, name: "Teja", username: "TEJA" },
  { id: 3, name: "Ravi Teja", username: "RAVIT" },
  { id: 4, name: "Ravi Kiran", username: "RAVIK" },
];

describe("matchCsm", () => {
  it("matches a name or username, ignoring case and spaces", () => {
    expect(matchCsm("teja", csms)).toBe(2);
    expect(matchCsm("  Shiva   Kumar ", csms)).toBe(1);
    expect(matchCsm("ravik", csms)).toBe(4);
  });
  it("takes the only CSM whose name starts with the word", () => {
    expect(matchCsm("Shiva", csms)).toBe(1);
    expect(matchCsm("Ravi", csms)).toBeUndefined(); // two Ravis
  });
  it("house words and blanks mean an open client", () => {
    for (const w of ["", "Sai Balaji Digitals", "OTHERS", "-", null, undefined]) expect(matchCsm(w, csms)).toBeNull();
  });
  it("an unknown name matches no one", () => {
    expect(matchCsm("Nobody", csms)).toBeUndefined();
  });
});

describe("ownerProblem", () => {
  const owners = { name: "Acme", csm: { id: 1, name: "Shiva" }, backup: { id: 2, name: "Teja" } };
  it("lets the CSM, the backup and an open client through", () => {
    expect(ownerProblem(owners, 1)).toBeNull();
    expect(ownerProblem(owners, 2)).toBeNull();
    expect(ownerProblem({ ...owners, csm: null, backup: null }, 9)).toBeNull();
    expect(ownerProblem(null, 9)).toBeNull();
  });
  it("names the owner for anyone else", () => {
    expect(ownerProblem(owners, 9)).toBe("Acme is Shiva (backup Teja)'s client. Only they or an admin can open its orders.");
    expect(ownerProblem({ ...owners, backup: null }, 9, "Ravi")).toContain("not Ravi's");
  });
});

describe("activeRelease", () => {
  const now = Date.parse("2026-12-11T10:00:00Z");
  const r = (orders: number | null, until: string | null) => ({ hold_release_orders: orders, hold_release_until: until ? new Date(until) : null, hold_release_note: null });
  it("is off with nothing set, a used-up count or a past date", () => {
    expect(activeRelease(r(null, null), now)).toBeNull();
    expect(activeRelease(r(0, null), now)).toBeNull();
    expect(activeRelease(r(null, "2026-12-10T18:29:59Z"), now)).toBeNull();
    expect(activeRelease(r(3, "2026-12-10T18:29:59Z"), now)).toBeNull();
  });
  it("is on with orders left and/or a date ahead", () => {
    expect(activeRelease(r(2, null), now)).toMatchObject({ orders_left: 2, until: null });
    expect(activeRelease(r(null, "2026-12-12T18:29:59Z"), now)).toMatchObject({ orders_left: null });
    expect(activeRelease(r(1, "2026-12-12T18:29:59Z"), now)).toMatchObject({ orders_left: 1 });
  });
});

describe("one client rule for orders and quotations (2026-12-20)", () => {
  it("a CSM may quote the same clients they may open orders for, their own archived ones included", async () => {
    const { clientsOpenTo, clientsShownTo } = await import("../../src/utils/client-owner");
    const { quotableClients } = await import("../../src/utils/quotation");
    expect(quotableClients({ id: 7, role: "CSM" })).toEqual(clientsShownTo(7));
    // Active ones open to them, and archived ones only when they own or back them up (2026-12-25).
    expect(clientsShownTo(7).OR).toEqual([
      { is_active: true, ...clientsOpenTo(7) },
      { is_active: false, OR: [{ csm_user_id: 7 }, { backup_csm_user_id: 7 }] },
    ]);
  });
  it("clients with no CSM (house companies) are open to every CSM", async () => {
    const { clientsOpenTo } = await import("../../src/utils/client-owner");
    expect(clientsOpenTo(7).OR).toContainEqual({ csm_user_id: null });
  });
  it("the admin quotes any active client", async () => {
    const { quotableClients } = await import("../../src/utils/quotation");
    expect(quotableClients({ id: 1, role: "ADMIN" })).toEqual({ is_active: true });
  });
});
