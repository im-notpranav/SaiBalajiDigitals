import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import { as, CLIENT_DETAILS, makeUser, prisma, uniq } from "./helpers";

/** A client's state from the list, and small words in names (owner, 2026-12-30). */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, csm: U;
const { state: _state, ...NO_STATE } = CLIENT_DETAILS;
const { gstin: _gstin, ...NO_BILL } = { ...NO_STATE, no_bill: true };
const add = (body: object) => as(admin).post("/api/master-library/clients").send({ name: uniq("Client "), ...body });

beforeAll(async () => {
  [admin, csm] = [await makeUser("ADMIN", { is_super_admin: true }), await makeUser("CSM")];
});

describe("client state", () => {
  it("is kept as picked, and must be in the list", async () => {
    expect((await add({ ...CLIENT_DETAILS, state: "karnataka" })).body.entry.state).toBe("Karnataka");
    expect((await add({ ...CLIENT_DETAILS, state: "Hyderabad" })).status).toBe(400);
  });

  it("comes from the GSTIN when none is picked; a No Bill client must pick one", async () => {
    expect((await add({ ...NO_STATE, gstin: "29ABCDE1234F1Z5" })).body.entry.state).toBe("Karnataka");
    const none = await add(NO_BILL);
    expect(none.status).toBe(400);
    expect(none.body.message).toContain("state");
    expect((await add({ ...NO_BILL, state: "Goa" })).body.entry.state).toBe("Goa");
  });

  it("an older client without one can still be edited", async () => {
    const old = await prisma.client.create({ data: { name: uniq("Old ") } });
    const patch = (body: object) => as(admin).patch(`/api/master-library/clients/${old.id}`).send(body);
    expect((await patch({ short_name: "OLD", state: null })).status).toBe(200);
    expect((await patch({ state: "Kerala" })).body.entry.state).toBe("Kerala");
  });

  it("goes with a CSM's request to the saved client", async () => {
    const name = uniq("Asked ");
    const ask = (details: object) => as(csm).post("/api/master-library/requests").send({ kind: "CLIENT", name, details });
    expect((await ask(NO_BILL)).status).toBe(400);
    const asked = await ask({ ...NO_BILL, state: "Odisha" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    expect((await as(admin).post(`/api/master-library/requests/${asked.body.request.id}/approve`).send({})).status).toBe(200);
    expect((await prisma.client.findUniqueOrThrow({ where: { name } })).state).toBe("Odisha");
  });

  it("can be taken from a request about a client already in the list", async () => {
    const client = await prisma.client.create({ data: { name: uniq("Same ") } });
    const asked = await as(csm).post("/api/master-library/requests").send({ kind: "CLIENT", name: client.name, compare: true, details: { ...CLIENT_DETAILS, state: "Bihar" } });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const done = await as(admin).post(`/api/master-library/requests/${asked.body.request.id}/approve`).send({ same_as_id: client.id, take: ["state"] });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await prisma.client.findUniqueOrThrow({ where: { id: client.id } })).toMatchObject({ state: "Bihar", address: null });
  });

  it("is read from the Excel sheet, or from its GSTIN", async () => {
    const [typed, blank, wrong] = [uniq("Typed "), uniq("Blank "), uniq("Wrong ")];
    const file = (rows: unknown[][]) => {
      const wb = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["Name", "State", "GSTIN"], ...rows]), "Clients");
      return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    };
    const send = (rows: unknown[][]) => as(admin).post("/api/master-library/import").set("Content-Type", "application/octet-stream").send(file(rows));
    expect((await send([[wrong, "Hyderabad", ""]])).status).toBe(400);
    const res = await send([[typed, "tamilnadu", "36ABCDE1234F1Z5"], [blank, "", "27ABCDE1234F1Z5"]]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const stateOf = async (name: string) => (await prisma.client.findUniqueOrThrow({ where: { name } })).state;
    expect(await stateOf(typed)).toBe("Tamil Nadu");
    expect(await stateOf(blank)).toBe("Maharashtra");
  });
});

describe("small words in names", () => {
  it("a new client and line item keep them small", async () => {
    const tag = uniq("Zq");
    expect((await add({ ...CLIENT_DETAILS, name: `bank of ${tag}` })).body.entry.name).toBe(`Bank of ${tag}`);
    const media = await as(admin).post("/api/master-library/media").send({ name: `${tag} Board With Frame`, standard_rate: 10 });
    expect(media.body.entry.name).toBe(`${tag} Board with Frame`);
  });
});
