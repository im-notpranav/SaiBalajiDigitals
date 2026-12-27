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
  await prisma.orderSequence.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1, year_code, last_number: 12 },
  });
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
  stores: [
    {
      store_name: "Main",
      location: "Hyderabad",
      items: [{ media: "Flex", width_inches: 120, height_inches: 120, qty: 1, rate }],
    },
  ],
  ...(rate_card_updates ? { rate_card_updates } : {}),
});

const sheet = (rows: unknown[][]) => {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(
    wb,
    xlsx.utils.aoa_to_sheet([["Client", "Line item", "Rate", "Effective from"], ...rows]),
    "Rate Card",
  );
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
};
const upload = (who: { id: number }, file: Buffer, preview = false) =>
  as(who as any)
    .post(`/api/rate-cards/import${preview ? "?preview=1" : ""}`)
    .set("Content-Type", "application/octet-stream")
    .send(file);

describe("rate cards", () => {
  it("an admin's rate goes live; a CSM's first card for a client waits, as one item (2026-12-20)", async () => {
    const client = await freshClient();
    // A client with no card yet: the CSM's rates wait, together, as one card.
    const f = await as(csm)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Flex", rate: 12 });
    expect(f.status).toBe(201);
    expect(f.body.rate.status).toBe("PENDING");
    expect(f.body.live).toBe(false);
    expect(
      (
        await as(csm)
          .post("/api/rate-cards")
          .send({ client_name: client, media: "Vinyl", rate: 40 })
      ).status,
    ).toBe(201);
    // A second rate for the same line item replaces the one waiting: no 409, no pile-up.
    expect(
      (await as(csm).post("/api/rate-cards").send({ client_name: client, media: "Flex", rate: 13 }))
        .status,
    ).toBe(201);
    expect(
      await prisma.rateCard.count({ where: { client: { name: client }, status: "PENDING" } }),
    ).toBe(2);
    // One notice for the admin, not one per rate.
    expect(
      await prisma.notification.count({
        where: { user_id: admin.id, title: `Rate card to approve: ${client}` },
      }),
    ).toBe(1);
    expect(
      (await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`)).body.rates,
    ).toEqual([]);

    const waiting = (await as(admin).get("/api/rate-cards/waiting")).body.cards.find(
      (c: any) => c.client.name === client,
    );
    expect(waiting.rates.map((r: any) => [r.media, r.rate])).toEqual([
      ["Flex", 13],
      ["Vinyl", 40],
    ]);
    expect(waiting.replaces_live).toBe(false);
    const clientId = waiting.client.id;
    const vinyl = waiting.rates.find((r: any) => r.media === "Vinyl").id;
    const flex = waiting.rates.find((r: any) => r.media === "Flex").id;

    expect(
      (await as(csm).post(`/api/rate-cards/clients/${clientId}/approve`).send({})).status,
    ).toBe(403);
    // The admin leaves Vinyl out and changes Flex before approving.
    const ok = await as(admin)
      .post(`/api/rate-cards/clients/${clientId}/approve`)
      .send({ leave_out: [vinyl], rates: [{ id: flex, rate: 11 }] });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ approved: 1, left_out: 1, changed: 1 });
    let look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.map((r: any) => [r.media, r.rate])).toEqual([["Flex", 11]]);
    expect((await prisma.rateCard.findUniqueOrThrow({ where: { id: vinyl } })).status).toBe(
      "REJECTED",
    );
    expect(
      (await as(admin).post(`/api/rate-cards/clients/${clientId}/approve`).send({})).status,
    ).toBe(409);

    // The card is live: the CSM's later changes go live at once, with no approval.
    const later = await as(csm)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Vinyl", rate: 40 });
    expect(later.body.rate.status).toBe("ACTIVE");
    expect(later.body.live).toBe(true);
    look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.find((r: any) => r.media === "Vinyl").rate).toBe(40);
    expect(
      (await as(admin).get("/api/rate-cards/waiting")).body.cards.some(
        (c: any) => c.client.name === client,
      ),
    ).toBe(false);
  });

  it("a CSM's uploaded card for a live client waits; a rate left out keeps its live rate", async () => {
    const client = await freshClient();
    await as(admin)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Flex", rate: 10, effective_from: "2026-01-01" });
    await as(admin)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Vinyl", rate: 20, effective_from: "2026-01-01" });
    const res = await upload(
      csm,
      sheet([
        [client, "Flex", 12, "2026-02-01"],
        [client, "Vinyl", 25, "2026-02-01"],
      ]),
    );
    expect(res.status).toBe(200);
    const card = (await as(admin).get("/api/rate-cards/waiting")).body.cards.find(
      (c: any) => c.client.name === client,
    );
    expect(card).toMatchObject({ replaces_live: true, is_upload: true });
    expect(card.rates.find((r: any) => r.media === "Flex")).toMatchObject({
      rate: 12,
      current: 10,
      change_pct: 20,
    });
    const vinyl = card.rates.find((r: any) => r.media === "Vinyl").id;
    expect(
      (
        await as(admin)
          .post(`/api/rate-cards/clients/${card.client.id}/approve`)
          .send({ leave_out: [vinyl] })
      ).status,
    ).toBe(200);
    const look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.map((r: any) => [r.media, r.rate]).sort()).toEqual([
      ["Flex", 12],
      ["Vinyl", 20],
    ]);
  });

  it("the admin sees a CSM's live changes, can undo one, and gets one summary a day", async () => {
    const client = await freshClient();
    await as(admin)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Flex", rate: 10, effective_from: "2026-01-01" });
    const c = await as(csm)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Flex", rate: 14, effective_from: "2026-02-01" });
    expect(c.body.rate.status).toBe("ACTIVE");

    expect((await as(csm).get("/api/rate-cards/changes")).status).toBe(403);
    const changes = (await as(admin).get("/api/rate-cards/changes")).body.changes.filter(
      (x: any) => x.client.name === client,
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ media: "Flex", rate: 14, was: 10, undone: false });

    const { sendRateCardDigests } = await import("../../src/services/rate-card-digest");
    await sendRateCardDigests();
    const note = await prisma.notification.findFirstOrThrow({
      where: { user_id: admin.id, title: { startsWith: "Rate card changes" } },
      orderBy: { id: "desc" },
    });
    expect(note.body).toContain(client);
    expect(note.link).toBe("rates/changes");
    // Once a day: a second run sends nothing more to this admin.
    await sendRateCardDigests();
    expect(
      await prisma.notification.count({
        where: { user_id: admin.id, title: { startsWith: "Rate card changes" } },
      }),
    ).toBe(1);

    expect((await as(csm).post(`/api/rate-cards/${c.body.rate.id}/undo`).send({})).status).toBe(
      403,
    );
    expect((await as(admin).post(`/api/rate-cards/${c.body.rate.id}/undo`).send({})).status).toBe(
      200,
    );
    const look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.find((r: any) => r.media === "Flex").rate).toBe(10);
    expect((await as(admin).post(`/api/rate-cards/${c.body.rate.id}/undo`).send({})).status).toBe(
      409,
    );
    expect(
      await prisma.notification.count({ where: { user_id: csm.id, title: "Rate change undone" } }),
    ).toBeGreaterThan(0);
  });

  it("a later dated rate does not price today's order", async () => {
    const client = await freshClient();
    await as(admin)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Flex", rate: 10, effective_from: "2026-01-01" });
    await as(admin)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Flex", rate: 15, effective_from: "2099-01-01" });
    const look = await as(csm).get(
      `/api/rate-cards/lookup?client=${encodeURIComponent(client)}&date=2026-11-22`,
    );
    expect(look.body.rates[0].rate).toBe(10);
  });

  it("a CSM's other rate is billed as typed; 'Update rate card' changes a live card at once (D9, 2026-12-20)", async () => {
    const client = await freshClient();
    await as(admin)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Flex", rate: 10, effective_from: "2026-01-01" });
    // "This order only" (the default): billed at 11, the card is not touched.
    const once = await as(csm).post("/api/orders").send(orderBody(client, 11));
    expect(once.status).toBe(201);
    expect(await prisma.rateCard.count({ where: { client: { name: client } } })).toBe(1);

    const res = await as(csm)
      .post("/api/orders")
      .send(orderBody(client, 12, ["Flex"]));
    expect(res.status).toBe(201);
    const line = await prisma.orderItem.findFirstOrThrow({ where: { order_id: res.body.id } });
    expect(Number(line.rate)).toBe(12);
    expect(line.rate_requested).toBeNull();
    expect(Number(line.amount)).toBe(1200);
    expect(await prisma.changeRequest.count({ where: { order_id: res.body.id } })).toBe(0);
    // No approval: the card takes 12 at once, as a change the admin may undo.
    expect(
      await prisma.rateCard.count({ where: { client: { name: client }, status: "PENDING" } }),
    ).toBe(0);
    const look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.find((r: any) => r.media === "Flex").rate).toBe(12);
    const live = await prisma.rateCard.findFirstOrThrow({
      where: { client: { name: client }, rate: 12 },
    });
    expect(live.decided_by).toBeNull();
    expect(live.note).toContain(res.body.order_no);
  });

  it("a new client's first rates from an order wait as one card; once approved, new line items go live (D10, 2026-12-20)", async () => {
    const client = await freshClient();
    await as(admin).post("/api/rate-cards").send({ client_name: client, media: "Flex", rate: 10 });
    await as(csm).post("/api/orders").send(orderBody(client, 10));
    expect(
      await prisma.rateCard.count({ where: { client: { name: client }, status: "PENDING" } }),
    ).toBe(0);

    const other = await freshClient();
    const res = await as(csm).post("/api/orders").send(orderBody(other, 17));
    expect(res.status).toBe(201);
    const card = await prisma.rateCard.findFirstOrThrow({ where: { client: { name: other } } });
    expect(card.status).toBe("PENDING");
    expect(Number(card.rate)).toBe(17);
    expect(
      (await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(other)}`)).body.rates,
    ).toEqual([]);
    const otherId = (await prisma.client.findUniqueOrThrow({ where: { name: other } })).id;
    expect(
      (await as(admin).post(`/api/rate-cards/clients/${otherId}/approve`).send({})).status,
    ).toBe(200);
    // A line item the live card lacks goes live at once.
    const vinyl = {
      ...orderBody(other, 17),
      stores: [
        {
          store_name: "Main",
          location: "Hyderabad",
          items: [{ media: "Vinyl", width_inches: 120, height_inches: 120, qty: 1, rate: 30 }],
        },
      ],
    };
    expect((await as(csm).post("/api/orders").send(vinyl)).status).toBe(201);
    const look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(other)}`);
    expect(look.body.rates.map((r: any) => [r.media, r.rate]).sort()).toEqual([
      ["Flex", 17],
      ["Vinyl", 30],
    ]);

    // A client with no CSM: the CSM may bill it, but its first rate waits for the admin.
    const open = await freshClient(false);
    expect((await as(csm).post("/api/orders").send(orderBody(open, 19))).status).toBe(201);
    expect(
      (await prisma.rateCard.findFirstOrThrow({ where: { client: { name: open } } })).status,
    ).toBe("PENDING");
  });

  it("an admin's 'Update rate card' changes the card at once", async () => {
    const client = await freshClient();
    await as(admin)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Flex", rate: 10, effective_from: "2026-01-01" });
    expect(
      (
        await as(admin)
          .post("/api/orders")
          .send(orderBody(client, 15, ["Flex"]))
      ).status,
    ).toBeLessThan(300);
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

    const picks = (await as(csm).get("/api/rate-cards/clients")).body.clients.map(
      (c: any) => c.name,
    );
    expect(picks).toContain(mine);
    // A house company's card is the admin's (owner, 2026-12-27).
    expect(picks).not.toContain(house);
    expect(picks).not.toContain(notMine);
    expect(
      (await as(admin).get("/api/rate-cards/clients")).body.clients.map((c: any) => c.name),
    ).toContain(notMine);

    expect(
      (await as(csm).get(`/api/rate-cards/export?client=${encodeURIComponent(notMine)}`)).status,
    ).toBe(403);
    expect(
      (await as(csm).get(`/api/rate-cards?client=${encodeURIComponent(notMine)}`)).body.rates,
    ).toEqual([]);
    expect(
      (
        await as(csm)
          .post("/api/rate-cards")
          .send({ client_name: notMine, media: "Vinyl", rate: 5 })
      ).status,
    ).toBe(403);
    const bad = await upload(csm, sheet([[notMine, "Flex", 8, ""]]));
    expect(bad.status).toBe(400);
    expect(bad.body.errors[0].message).toMatch(/managed by its CSM or the admin/);
  });

  it("a CSM reads another CSM's rates only for an order they may price (2026-12-27)", async () => {
    const owner = await makeUser("CSM");
    const theirs = await freshClient(false);
    const { id } = await prisma.client.update({ where: { name: theirs }, data: { csm_user_id: owner.id } });
    await as(admin).post("/api/rate-cards").send({ client_name: theirs, media: "Flex", rate: 9 });
    const look = async (who: typeof csm, extra = "") =>
      (await as(who).get(`/api/rate-cards/lookup?client=${encodeURIComponent(theirs)}${extra}`)).body.rates.length;

    expect(await look(owner)).toBe(1);
    expect(await look(csm)).toBe(0);

    // The backup CSM sees the card; the list counts its rates.
    await prisma.client.update({ where: { id }, data: { backup_csm_user_id: csm.id } });
    expect(await look(csm)).toBe(1);
    const row = (await as(csm).get("/api/rate-cards/clients")).body.clients.find((c: any) => c.id === id);
    expect(row).toMatchObject({ rates: 1, waiting: 0 });

    // Moved away: only the order they raised still prices from it, and only for them.
    const order = await as(csm).post("/api/orders").send(orderBody(theirs, 9));
    expect(order.status).toBe(201);
    await prisma.client.update({ where: { id }, data: { backup_csm_user_id: null } });
    expect(await look(csm)).toBe(0);
    expect(await look(csm, `&order_id=${order.body.id}`)).toBe(1);
    expect(await look(await makeUser("CSM"), `&order_id=${order.body.id}`)).toBe(0);

    // Lent for one order: priced, but the card itself stays out of reach.
    await prisma.clientAccessRequest.create({ data: { client_id: id, requester_id: csm.id, owner_id: owner.id, status: "APPROVED" } });
    expect(await look(csm)).toBe(1);
    expect((await as(csm).get(`/api/rate-cards?client=${encodeURIComponent(theirs)}`)).body.rates).toEqual([]);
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
    await as(admin)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Vinyl", rate: 30, effective_from: "2026-01-01" });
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
    expect(preview.body.clients).toEqual([{ client, rows: 1, replaces: 1, waits: 0 }]);
    // Problems: nothing is applied.
    expect((await upload(admin, file)).status).toBe(400);
    expect(await prisma.rateCard.count({ where: { client: { name: client } } })).toBe(1);

    const good = sheet([[client, "Flex", 11, "2026-04-01"]]);
    const applied = await upload(admin, good);
    expect(applied.body.added).toBe(1);
    expect(applied.body.replaced).toBe(1);
    const look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.map((r: any) => [r.media, r.rate])).toEqual([["Flex", 11]]);
    expect(
      (
        await prisma.rateCard.findFirstOrThrow({
          where: { client: { name: client }, media: { name: "Vinyl" } },
        })
      ).status,
    ).toBe("REPLACED");
    // A repeated row in one sheet is a problem.
    const twice = await upload(
      admin,
      sheet([
        [client, "Flex", 11, ""],
        [client, "Flex", 12, ""],
      ]),
      true,
    );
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
    await as(admin)
      .post("/api/rate-cards")
      .send({ client_name: client, media: "Flex", rate: 10, effective_from: "2026-01-01" });
    const first = await upload(
      csm,
      sheet([
        [client, "Flex", 12, "2026-02-01"],
        [client, "Vinyl", 40, "2026-02-01"],
      ]),
    );
    expect(first.status).toBe(200);
    expect(first.body.waiting).toBe(true);
    let look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.map((r: any) => r.rate)).toEqual([10]);

    // A newer upload takes the place of the one still waiting.
    await upload(
      csm,
      sheet([
        [client, "Flex", 13, "2026-02-01"],
        [client, "Vinyl", 41, "2026-02-01"],
      ]),
    );
    const waiting = await prisma.rateCard.findMany({
      where: { client: { name: client }, status: "PENDING" },
    });
    expect(waiting.map((w) => Number(w.rate)).sort()).toEqual([13, 41]);
    const batch = waiting[0]!.batch!;
    expect(new Set(waiting.map((w) => w.batch)).size).toBe(1);
    // One by one is refused; the batch is decided whole.
    expect(
      (await as(admin).post(`/api/rate-cards/${waiting[0]!.id}/approve`).send({})).status,
    ).toBe(409);
    expect((await as(csm).post(`/api/rate-cards/batches/${batch}/approve`).send({})).status).toBe(
      403,
    );

    const ok = await as(admin).post(`/api/rate-cards/batches/${batch}/approve`).send({});
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ rates: 2, replaced: 1 });
    look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.map((r: any) => [r.media, r.rate]).sort()).toEqual([
      ["Flex", 13],
      ["Vinyl", 41],
    ]);

    await upload(csm, sheet([[client, "Flex", 99, ""]]));
    const next = await prisma.rateCard.findFirstOrThrow({
      where: { client: { name: client }, status: "PENDING" },
    });
    expect(
      (
        await as(admin)
          .post(`/api/rate-cards/batches/${next.batch}/reject`)
          .send({ note: "Too high" })
      ).status,
    ).toBe(200);
    look = await as(csm).get(`/api/rate-cards/lookup?client=${encodeURIComponent(client)}`);
    expect(look.body.rates.find((r: any) => r.media === "Flex").rate).toBe(13);
  });
});
