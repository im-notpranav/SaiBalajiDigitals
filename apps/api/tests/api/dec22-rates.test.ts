import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

/**
 * Change list 2026-12-22, rate cards: only a rate below the line item's standard waits for the
 * Admin, a rate that varies by job is never on a card, and an HSN code has eight digits, or six for a service.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, owner: U, csm: U;
let steel: string, wood: string, plain: string, transport: string;

beforeAll(async () => {
  [admin, owner, csm] = [await makeUser("ADMIN"), await makeUser("ADMIN", { is_super_admin: true }), await makeUser("CSM")];
  [steel, wood, plain, transport] = [uniq("Steel "), uniq("Wood "), uniq("Plain "), uniq("Transport ")];
  await addMasters({ media: [steel, wood, plain, transport] });
  await prisma.media.updateMany({ where: { name: { in: [steel, wood] } }, data: { standard_rate: 100 } });
  await prisma.media.update({ where: { name: transport }, data: { rate_varies: true } });
});

async function client() {
  const name = uniq("Std Client ");
  await addMasters({ clients: [name] });
  await prisma.client.update({ where: { name }, data: { csm_user_id: csm.id } });
  return name;
}
const add = (client_name: string, media: string, rate: number, who = csm) => as(who).post("/api/rate-cards").send({ client_name, media, rate });
const live = async (name: string) =>
  Object.fromEntries((await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(name)}`)).body.rates.map((r: any) => [r.media, r.rate]));
const waiting = async (name: string) => (await as(admin).get("/api/rate-cards/waiting")).body.cards.find((c: any) => c.client.name === name);
const upload = (rows: unknown[][], preview = false) => {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["Client", "Line item", "Rate"], ...rows]), "Rate Card");
  return as(csm).post(`/api/rate-cards/import${preview ? "?preview=1" : ""}`).set("Content-Type", "application/octet-stream").send(xlsx.write(wb, { type: "buffer", bookType: "xlsx" }));
};

describe("standard rates", () => {
  it("a new client's rate at or above the standard is live; one below it waits", async () => {
    const c = await client();
    expect((await add(c, steel, 100)).body.live).toBe(true);
    expect((await add(c, wood, 90)).body).toMatchObject({ live: false, standard: null, has_standard: true });
    // With no standard rate, a first card still needs the Admin once.
    expect((await add(c, plain, 40)).body.live).toBe(false);
    expect(await live(c)).toEqual({ [steel]: 100 });
    const card = await waiting(c);
    expect(card.rates.map((r: any) => [r.media, r.standard])).toEqual(expect.arrayContaining([[wood, null], [plain, null]]));

    // A better rate for the same item takes the waiting one's place.
    expect((await add(c, wood, 110)).body.live).toBe(true);
    expect((await waiting(c)).rates.map((r: any) => r.media)).toEqual([plain]);
  });

  it("a live card's rate cannot drop below the standard without approval, but an accepted low rate holds", async () => {
    const c = await client();
    await add(c, steel, 120, admin);
    expect((await add(c, steel, 80)).body.live).toBe(false);
    const id = (await prisma.client.findUniqueOrThrow({ where: { name: c } })).id;
    expect((await as(admin).post(`/api/rate-cards/clients/${id}/approve`).send({})).status).toBe(200);
    expect(await live(c)).toEqual({ [steel]: 80 });
    expect((await add(c, steel, 85)).body.live).toBe(true);
    expect((await add(c, steel, 84)).body.live).toBe(false);
  });

  it("an upload that meets every standard is live; otherwise only the low rates wait", async () => {
    const c = await client();
    await add(c, plain, 30, admin);
    await add(c, steel, 150, admin);
    const look = await upload([[c, steel, 105], [c, wood, 70], [c, transport, 9]], true);
    expect(look.body).toMatchObject({ wait_count: 1, clients: [{ rows: 2, waits: 1 }] });
    expect(look.body.skipped).toHaveLength(1);
    await upload([[c, steel, 105], [c, wood, 70], [c, transport, 9]]);
    expect(await live(c)).toEqual({ [plain]: 30, [steel]: 105 });
    const card = await waiting(c);
    expect(card.rates.map((r: any) => r.media)).toEqual([wood]);
    await as(admin).post(`/api/rate-cards/clients/${card.client.id}/approve`).send({});
    expect(await live(c)).toEqual({ [plain]: 30, [steel]: 105, [wood]: 70 });

    const all = await upload([[c, steel, 101], [c, wood, 100]]);
    expect(all.body).toMatchObject({ waiting: false, added: 2 });
    expect(await live(c)).toEqual({ [plain]: 30, [steel]: 101, [wood]: 100 });
  });
});

describe("rates that vary by job", () => {
  it("never reach a card, and marking an item takes its rates off", async () => {
    const c = await client();
    expect((await add(c, transport, 500, admin)).status).toBe(400);
    await add(c, plain, 30, admin);
    const media = await prisma.media.findUniqueOrThrow({ where: { name: plain } });
    const res = await as(owner).patch(`/api/master-library/media/${media.id}`).send({ rate_varies: true });
    expect(res.status).toBe(200);
    expect(res.body.entry.rate_varies).toBe(true);
    expect(await live(c)).toEqual({});
    await as(owner).patch(`/api/master-library/media/${media.id}`).send({ rate_varies: false });
  });
});

describe("HSN codes", () => {
  it("take eight digits, six for a service, or nothing", async () => {
    const media = await prisma.media.findUniqueOrThrow({ where: { name: steel } });
    const set = (hsn_code: string | null) => as(owner).patch(`/api/master-library/media/${media.id}`).send({ hsn_code });
    for (const bad of ["12345", "1234567", "123456789", "1234567A"]) expect((await set(bad)).status).toBe(400);
    expect((await set("998898")).body.entry.hsn_code).toBe("998898");
    expect((await set("12345678")).body.entry.hsn_code).toBe("12345678");
    expect((await set("")).body.entry.hsn_code).toBeNull();
    // Other columns are left as they were.
    expect(Number((await prisma.media.findUniqueOrThrow({ where: { name: steel } })).standard_rate)).toBe(100);
  });
});
