import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

/**
 * Change list 2026-12-27, rate card upload: a client is picked first, its template lists every line
 * item with the current rate and the most used on top, and an upload changes only what it lists.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, csm: U;
let busy: string, common: string, quiet: string, varies: string;

beforeAll(async () => {
  [admin, csm] = [await makeUser("ADMIN"), await makeUser("CSM")];
  [busy, common, quiet, varies] = [uniq("Busy "), uniq("Common "), uniq("Quiet "), uniq("Varies ")];
  await addMasters({ media: [busy, common, quiet, varies], locations: ["Hyderabad"] });
  await prisma.media.update({ where: { name: varies }, data: { rate_varies: true } });
  const year_code = String(new Date().getFullYear() % 100).padStart(2, "0");
  await prisma.orderSequence.upsert({ where: { id: 1 }, update: {}, create: { id: 1, year_code, last_number: 12 } });
});

async function client(mine = true) {
  const name = uniq("Upload Client ");
  await addMasters({ clients: [name] });
  if (mine) await prisma.client.update({ where: { name }, data: { csm_user_id: csm.id } });
  return name;
}
const day = (offset: number) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);
const add = (client_name: string, media: string, rate: number, effective_from = "2026-01-01") =>
  as(admin).post("/api/rate-cards").send({ client_name, media, rate, effective_from });
const look = async (name: string, on = day(0)) =>
  Object.fromEntries((await as(admin).get(`/api/rate-cards/lookup?client=${encodeURIComponent(name)}&date=${on}`)).body.rates.map((r: any) => [r.media, r.rate]));
const template = (who: U, name?: string) =>
  as(who)
    .get(`/api/rate-cards/template${name ? `?client=${encodeURIComponent(name)}` : ""}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    });
const HEAD = ["Client", "Line item", "Current rate", "New rate", "Effective from"];
const upload = (who: U, rows: unknown[][], q = "", head = HEAD) => {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([head, ...rows]), "Rate Card");
  return as(who).post(`/api/rate-cards/import${q}`).set("Content-Type", "application/octet-stream").send(xlsx.write(wb, { type: "buffer", bookType: "xlsx" }));
};
const order = (client_name: string, medias: string[]) =>
  as(admin).post("/api/orders").send({
    client_name,
    date: day(0),
    stores: [{ store_name: "Main", location: "Hyderabad", items: medias.map((media) => ({ media, width_inches: 12, height_inches: 12, qty: 1, rate: 5 })) }],
  });

describe("the client's template", () => {
  it("lists every line item with today's rate, most used by the client first, then by everyone", async () => {
    const [c, other] = [await client(), await client()];
    expect((await order(c, [busy])).status).toBeLessThan(300);
    expect((await order(other, [common, common, common])).status).toBeLessThan(300);
    await add(c, quiet, 42);
    const res = await template(csm, c);
    expect(res.status).toBe(200);
    const sheet = xlsx.read(res.body, { type: "buffer" }).Sheets["Rate Card"]!;
    expect(sheet["!autofilter"]).toBeTruthy();
    const rows = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: "" }) as unknown[][];
    expect(rows[0]).toEqual(["Client", "Line Item", "Current Rate", "New Rate", "Effective From"]);
    const items = rows.slice(1).map((r) => r[1]);
    expect(items[0]).toBe(busy);
    expect(items.indexOf(common)).toBeLessThan(items.indexOf(quiet));
    expect(items).not.toContain(varies);
    expect(rows.slice(1).every((r) => r[0] === c && r[3] === "")).toBe(true);
    expect(rows.find((r) => r[1] === quiet)![2]).toBe(42);
  });

  it("is refused for a client the CSM does not manage", async () => {
    expect((await template(csm, await client(false))).status).toBe(403);
  });
});

describe("the bulk template", () => {
  it("has drop-downs of the CSM's own clients and the line items", async () => {
    const [mine, notMine] = [await client(), await client(false)];
    const res = await template(csm);
    expect(res.status).toBe(200);
    const wb = xlsx.read(res.body, { type: "buffer" });
    expect(wb.SheetNames).toEqual(["Rate Card", "Lists"]);
    expect(wb.Workbook?.Sheets?.[1]?.Hidden).toBe(1);
    const rows = xlsx.utils.sheet_to_json(wb.Sheets.Lists!, { header: 1, defval: "" }) as string[][];
    const [clients, items] = [0, 1].map((i) => rows.slice(1).map((r) => r[i]).filter(Boolean));
    expect(clients).toContain(mine);
    expect(clients).not.toContain(notMine);
    expect(items).toContain(quiet);
    expect(items).not.toContain(varies);
    const zip = xlsx.CFB.read(res.body, { type: "buffer" });
    const xml = Buffer.from(zip.FileIndex[zip.FullPaths.findIndex((p: string) => p.endsWith("/xl/worksheets/sheet1.xml"))]!.content as Uint8Array).toString("utf8");
    expect(xml).toContain(`sqref="A2:A5001"><formula1>Lists!$A$2:$A$${clients!.length + 1}</formula1>`);
    expect(xml).toContain(`sqref="B2:B5001"><formula1>Lists!$B$2:$B$${items!.length + 1}</formula1>`);
  });
});

describe("the upload", () => {
  it("skips blank and unchanged rates and keeps the rest of the card", async () => {
    const c = await client();
    await add(c, busy, 10);
    await add(c, common, 20);
    await add(c, quiet, 30);
    const res = await upload(admin, [[c, busy, 10, 12, ""], [c, common, 20, "", ""], [c, quiet, 30, 30, ""]], `?client=${encodeURIComponent(c)}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ added: 1, replaced: 1, unchanged: 1, error_count: 0 });
    expect(await look(c)).toEqual({ [busy]: 12, [common]: 20, [quiet]: 30 });
    // An order dated before the change keeps the rate of its day.
    expect((await look(c, day(-1)))[busy]).toBe(10);
  });

  it("a later date leaves today's rate in force, and an earlier one beats a newer rate", async () => {
    const c = await client();
    await add(c, busy, 10, day(-5));
    await upload(admin, [[c, busy, 10, 15, day(5)]]);
    expect([(await look(c))[busy], (await look(c, day(5)))[busy]]).toEqual([10, 15]);
    await upload(admin, [[c, busy, 10, 11, day(-9)]]);
    expect([(await look(c))[busy], (await look(c, day(5)))[busy]]).toEqual([11, 15]);
  });

  it("with a client picked, refuses a sheet of another; bulk takes several", async () => {
    const [a, b] = [await client(), await client()];
    const rows = [[a, busy, 10], [b, busy, 11]];
    const head = ["Client", "Line item", "Rate"];
    const no = await upload(admin, rows, `?client=${encodeURIComponent(a)}`, head);
    expect(no.status).toBe(400);
    expect(no.body.message).toContain(b);
    expect((await upload(admin, rows, "", head)).body.added).toBe(2);
    expect([await look(a), await look(b)]).toEqual([{ [busy]: 10 }, { [busy]: 11 }]);
  });

  it("a CSM's second upload keeps the first one's other rates waiting; approving keeps the card", async () => {
    // Only a rate below the standard waits (owner, 2026-12-29).
    const standard = (standard_rate: number | null) => prisma.media.updateMany({ where: { name: { in: [busy, common] } }, data: { standard_rate } });
    await standard(100);
    const c = await client();
    await add(c, quiet, 30);
    await upload(csm, [[c, busy, "", 10, ""], [c, common, "", 20, ""]]);
    await upload(csm, [[c, busy, "", 12, ""]]);
    const card = (await as(admin).get("/api/rate-cards/waiting")).body.cards.find((x: any) => x.client.name === c);
    expect(card.rates.map((r: any) => [r.media, r.rate])).toEqual([[busy, 12], [common, 20]]);
    expect((await as(admin).post(`/api/rate-cards/clients/${card.client.id}/approve`).send({})).status).toBe(200);
    expect(await look(c)).toEqual({ [busy]: 12, [common]: 20, [quiet]: 30 });
    await standard(null);
  });
});
