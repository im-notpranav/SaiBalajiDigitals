import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

let admin: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  admin = await makeUser("ADMIN");
  csm = await makeUser("CSM");
  await addMasters({ media: ["Flex", "Vinyl"], locations: ["Hyderabad"] });
  const year_code = String(new Date().getFullYear() % 100).padStart(2, "0");
  await prisma.orderSequence.upsert({ where: { id: 1 }, update: {}, create: { id: 1, year_code, last_number: 12 } });
});

/**
 * A client of its own per test, so rate cards never cross between tests. The test CSM owns it
 * unless `owned` is false (a client with no CSM: its rate card is the admin's).
 */
async function freshClient(owned = true) {
  const name = uniq("Rate Client ");
  await addMasters({ clients: [name] });
  if (owned) await prisma.client.update({ where: { name }, data: { csm_user_id: csm.id } });
  return name;
}

const orderBody = (client: string, rate: number, rate_card_updates?: string[]) => ({
  client_name: client,
  date: new Date().toISOString().slice(0, 10),
  stores: [{ store_name: "Main", location: "Hyderabad", items: [{ media: "Flex", width_inches: 120, height_inches: 120, qty: 1, rate }] }],
  ...(rate_card_updates ? { rate_card_updates } : {}),
});

const sheet = (rows: unknown[][]) => {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["Client", "Line item", "Rate", "Effective from"], ...rows]), "Rate Card");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
};
const upload = (who: { id: number }, file: Buffer, preview = false) =>
  as(who as any).post(`/api/rate-cards/import${preview ? "?preview=1" : ""}`).set("Content-Type", "application/octet-stream").send(file);

describe("rate cards", () => {
  it("an admin's rate goes live; a CSM's waits for approval", async () => {
    const client = await freshClient();
    const a = await as(admin).post("/api/rate-cards").send({ client_name: client, media: "Flex", rate: 12 });
    expect(a.status).toBe(201);
    expect(a.body.rate.status).toBe("ACTIVE");

    const c = await as(csm).post("/api/rate-cards").send({ client_name: client, media: "Vinyl", rate: 40 });
    expect(c.status).toBe(201);
    expect(c.body.rate.status).toBe("PENDING");
    expect((await as(csm).post("/api/rate-cards").send({ client_name: client, media: "Vinyl", rate: 41 })).status).toBe(409);

    let look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.map((r: any) => r.media)).toEqual(["Flex"]);

    expect((await as(csm).post(`/api/rate-cards/${c.body.rate.id}/approve`).send({})).status).toBe(403);
    const ok = await as(admin).post(`/api/rate-cards/${c.body.rate.id}/approve`).send({ rate: 38 });
    expect(ok.status).toBe(200);
    look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.find((r: any) => r.media === "Vinyl").rate).toBe(38);
  });

  it("a later dated rate does not price today's order", async () => {
    const client = await freshClient();
    await as(admin).post("/api/rate-cards").send({ client_name: client, media: "Flex", rate: 10, effective_from: "2026-01-01" });
    await as(admin).post("/api/rate-cards").send({ client_name: client, media: "Flex", rate: 15, effective_from: "2099-01-01" });
    const look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}&date=2026-11-22`);
    expect(look.body.rates[0].rate).toBe(10);
  });

  it("a CSM's other rate is billed as typed; 'Update rate card' files a pending card for the admin (D9)", async () => {
    const client = await freshClient();
    await as(admin).post("/api/rate-cards").send({ client_name: client, media: "Flex", rate: 10 });
    // "This order only" (the default): billed at 11, the card is not touched.
    const once = await as(csm).post("/api/orders").send(orderBody(client, 11));
    expect(once.status).toBe(201);
    expect(await prisma.rateCard.count({ where: { client: { name: client }, status: "PENDING" } })).toBe(0);

    const res = await as(csm).post("/api/orders").send(orderBody(client, 12, ["Flex"]));
    expect(res.status).toBe(201);
    const line = await prisma.orderItem.findFirstOrThrow({ where: { order_id: res.body.id } });
    expect(Number(line.rate)).toBe(12);
    expect(line.rate_requested).toBeNull();
    expect(Number(line.amount)).toBe(1200);
    expect(await prisma.changeRequest.count({ where: { order_id: res.body.id } })).toBe(0);

    const pending = await prisma.rateCard.findFirstOrThrow({ where: { client: { name: client }, status: "PENDING" } });
    expect(Number(pending.rate)).toBe(12);
    expect(pending.note).toContain(res.body.order_no);
    // A second order at another rate does not pile up a second pending card.
    await as(csm).post("/api/orders").send(orderBody(client, 13, ["Flex"]));
    expect(await prisma.rateCard.count({ where: { client: { name: client }, status: "PENDING" } })).toBe(1);

    // Rejected: the card stays at 10 and the order line keeps 12.
    expect((await as(admin).post(`/api/rate-cards/${pending.id}/reject`).send({ note: "Card stands" })).status).toBe(200);
    const look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.find((r: any) => r.media === "Flex").rate).toBe(10);
    expect(Number((await prisma.orderItem.findUniqueOrThrow({ where: { id: line.id } })).rate)).toBe(12);
  });

  it("the card rate files nothing; a line item with no card gets one at once (D10)", async () => {
    const client = await freshClient();
    await as(admin).post("/api/rate-cards").send({ client_name: client, media: "Flex", rate: 10 });
    await as(csm).post("/api/orders").send(orderBody(client, 10));
    expect(await prisma.rateCard.count({ where: { client: { name: client }, status: "PENDING" } })).toBe(0);

    const other = await freshClient();
    const res = await as(csm).post("/api/orders").send(orderBody(other, 17));
    expect(res.status).toBe(201);
    const card = await prisma.rateCard.findFirstOrThrow({ where: { client: { name: other } } });
    expect(card.status).toBe("ACTIVE");
    expect(Number(card.rate)).toBe(17);
    const look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(other)}`);
    expect(look.body.rates.find((r: any) => r.media === "Flex").rate).toBe(17);

    // A client with no CSM: the CSM may bill it, but its first rate waits for the admin.
    const open = await freshClient(false);
    expect((await as(csm).post("/api/orders").send(orderBody(open, 19))).status).toBe(201);
    expect((await prisma.rateCard.findFirstOrThrow({ where: { client: { name: open } } })).status).toBe("PENDING");
  });

  it("an admin's 'Update rate card' changes the card at once", async () => {
    const client = await freshClient();
    await as(admin).post("/api/rate-cards").send({ client_name: client, media: "Flex", rate: 10, effective_from: "2026-01-01" });
    expect((await as(admin).post("/api/orders").send(orderBody(client, 15, ["Flex"]))).status).toBeLessThan(300);
    const look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.find((r: any) => r.media === "Flex").rate).toBe(15);
  });

  it("a CSM sees, picks and downloads only the clients they manage", async () => {
    const mine = await freshClient();
    const notMine = await freshClient(false);
    const house = uniq("Sai Balaji Digitals Test ");
    await addMasters({ clients: [house] });
    await prisma.client.update({ where: { name: house }, data: { is_house: true } });
    await as(admin).post("/api/rate-cards").send({ client_name: notMine, media: "Flex", rate: 9 });

    const picks = (await as(csm).get("/api/rate-cards/clients")).body.clients.map((c: any) => c.name);
    expect(picks).toContain(mine);
    expect(picks).toContain(house);
    expect(picks).not.toContain(notMine);
    expect((await as(admin).get("/api/rate-cards/clients")).body.clients.map((c: any) => c.name)).toContain(notMine);

    expect((await as(csm).get(`/api/rate-cards/export?client=${encodeURIComponent(notMine)}`)).status).toBe(403);
    expect((await as(csm).get(`/api/rate-cards?client=${encodeURIComponent(notMine)}`)).body.rates).toEqual([]);
    expect((await as(csm).post("/api/rate-cards").send({ client_name: notMine, media: "Vinyl", rate: 5 })).status).toBe(403);
    const bad = await upload(csm, sheet([[notMine, "Flex", 8, ""]]));
    expect(bad.status).toBe(400);
    expect(bad.body.errors[0].message).toMatch(/managed by its CSM or the admin/);
  });

  it("an admin's order keeps the typed rate", async () => {
    const client = await freshClient();
    await as(admin).post("/api/rate-cards").send({ client_name: client, media: "Flex", rate: 10 });
    const res = await as(admin).post("/api/orders").send(orderBody(client, 14));
    expect(res.status).toBeLessThan(300);
    const line = await prisma.orderItem.findFirstOrThrow({ where: { order_id: res.body.id } });
    expect(Number(line.rate)).toBe(14);
  });

  it("an admin's upload replaces the client's whole card at once; old rows are kept as REPLACED", async () => {
    const client = await freshClient();
    await as(admin).post("/api/rate-cards").send({ client_name: client, media: "Vinyl", rate: 30, effective_from: "2026-01-01" });
    const file = sheet([
      ["Example: Client name", "Line item name", 1, "2026-01-01"],
      [client, "Flex", 11, "2026-04-01"],
      [client, "Nope media", 5, ""],
      [client, "Vinyl", "abc", ""],
    ]);
    const preview = await upload(admin, file, true);
    expect(preview.status).toBe(200);
    expect(preview.body.row_count).toBe(1);
    expect(preview.body.error_count).toBe(2);
    expect(preview.body.clients).toEqual([{ client, rows: 1, replaces: 1 }]);
    // Problems: nothing is applied.
    expect((await upload(admin, file)).status).toBe(400);
    expect(await prisma.rateCard.count({ where: { client: { name: client } } })).toBe(1);

    const good = sheet([[client, "Flex", 11, "2026-04-01"]]);
    const applied = await upload(admin, good);
    expect(applied.body.added).toBe(1);
    expect(applied.body.replaced).toBe(1);
    const look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.map((r: any) => [r.media, r.rate])).toEqual([["Flex", 11]]);
    expect((await prisma.rateCard.findFirstOrThrow({ where: { client: { name: client }, media: { name: "Vinyl" } } })).status).toBe("REPLACED");
    // A repeated row in one sheet is a problem.
    const twice = await upload(admin, sheet([[client, "Flex", 11, ""], [client, "Flex", 12, ""]]), true);
    expect(twice.body.errors[0].message).toMatch(/already on row 2/);

    const exported = await as(csm)
      .get(`/api/rate-cards/export?client=${encodeURIComponent(client)}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    const back = xlsx.read(exported.body, { type: "buffer" });
    const rows = xlsx.utils.sheet_to_json(back.Sheets["Rate Card"]!, { header: 1 }) as unknown[][];
    expect(rows[1]).toEqual([client, "Flex", 11, "2026-04-01"]);
  });

  it("a CSM's upload waits as one batch; approving it replaces the card, rejecting keeps the old one", async () => {
    const client = await freshClient();
    await as(admin).post("/api/rate-cards").send({ client_name: client, media: "Flex", rate: 10, effective_from: "2026-01-01" });
    const first = await upload(csm, sheet([[client, "Flex", 12, "2026-02-01"], [client, "Vinyl", 40, "2026-02-01"]]));
    expect(first.status).toBe(200);
    expect(first.body.waiting).toBe(true);
    let look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.map((r: any) => r.rate)).toEqual([10]);

    // A newer upload takes the place of the one still waiting.
    await upload(csm, sheet([[client, "Flex", 13, "2026-02-01"], [client, "Vinyl", 41, "2026-02-01"]]));
    const waiting = await prisma.rateCard.findMany({ where: { client: { name: client }, status: "PENDING" } });
    expect(waiting.map((w) => Number(w.rate)).sort()).toEqual([13, 41]);
    const batch = waiting[0]!.batch!;
    expect(new Set(waiting.map((w) => w.batch)).size).toBe(1);
    // One by one is refused; the batch is decided whole.
    expect((await as(admin).post(`/api/rate-cards/${waiting[0]!.id}/approve`).send({})).status).toBe(409);
    expect((await as(csm).post(`/api/rate-cards/batches/${batch}/approve`).send({})).status).toBe(403);

    const ok = await as(admin).post(`/api/rate-cards/batches/${batch}/approve`).send({});
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ rates: 2, replaced: 1 });
    look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.map((r: any) => [r.media, r.rate]).sort()).toEqual([["Flex", 13], ["Vinyl", 41]]);

    await upload(csm, sheet([[client, "Flex", 99, ""]]));
    const next = await prisma.rateCard.findFirstOrThrow({ where: { client: { name: client }, status: "PENDING" } });
    expect((await as(admin).post(`/api/rate-cards/batches/${next.batch}/reject`).send({ note: "Too high" })).status).toBe(200);
    look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.find((r: any) => r.media === "Flex").rate).toBe(13);
  });
});
