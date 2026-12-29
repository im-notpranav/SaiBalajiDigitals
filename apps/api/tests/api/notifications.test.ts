import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

/** Notifications (owner, 2026-12-20): unread first, read when seen, read kept 30 days, exact links. */

let me: Awaited<ReturnType<typeof makeUser>>;
let someoneElse: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  me = await makeUser("CSM");
  someoneElse = await makeUser("CSM");
  await addMasters({ media: ["Flex"] });
});

const DAY = 24 * 60 * 60 * 1000;
const note = (user_id: number, title: string, read: boolean, ageDays: number) =>
  prisma.notification.create({
    data: { user_id, title, body: "-", read, created_at: new Date(Date.now() - ageDays * DAY) },
  });

describe("GET /api/notifications", () => {
  it("lists unread first, then read, newest first; read ones older than 30 days drop off", async () => {
    await note(me.id, "old unread", false, 40);
    await note(me.id, "new unread", false, 1);
    await note(me.id, "fresh read", true, 0);
    await note(me.id, "stale read", true, 31);
    const res = await as(me).get("/api/notifications");
    expect(res.status).toBe(200);
    expect(res.body.notifications.map((n: { title: string }) => n.title)).toEqual([
      "new unread",
      "old unread",
      "fresh read",
    ]);
  });
});

describe("PUT /api/notifications/read", () => {
  it("marks only the caller's own notifications as read", async () => {
    const mine = await note(me.id, uniq("mine "), false, 0);
    const theirs = await note(someoneElse.id, uniq("theirs "), false, 0);
    expect(
      (
        await as(me)
          .put("/api/notifications/read")
          .send({ ids: [mine.id, theirs.id] })
      ).status,
    ).toBe(200);
    expect((await prisma.notification.findUnique({ where: { id: mine.id } }))?.read).toBe(true);
    expect((await prisma.notification.findUnique({ where: { id: theirs.id } }))?.read).toBe(false);
  });

  it("refuses a body without ids", async () => {
    expect((await as(me).put("/api/notifications/read").send({ ids: [] })).status).toBe(400);
  });
});

describe("links to the exact item", () => {
  it("a CSM's rate card ask tells the admin with a link to that client's waiting rates", async () => {
    const admin = await makeUser("ADMIN");
    const client = uniq("Linked Rate Client ");
    await addMasters({ clients: [client] });
    await prisma.client.update({ where: { name: client }, data: { csm_user_id: me.id } });
    // Only a rate below the standard waits (owner, 2026-12-29).
    const media = uniq("Linked Rate Item ");
    await prisma.media.create({ data: { name: media, standard_rate: 50 } });
    expect(
      (await as(me).post("/api/rate-cards").send({ client_name: client, media, rate: 30 }))
        .status,
    ).toBe(201);
    const sent = await prisma.notification.findFirst({
      where: { user_id: admin.id, title: `Rate card to approve: ${client}` },
      orderBy: { id: "desc" },
    });
    expect(sent?.link).toBe(`rates/waiting/${encodeURIComponent(client)}`);
  });
});

describe("POST /api/notifications/push/test", () => {
  it("says what is missing when alerts cannot be sent", async () => {
    const res = await as(me).post("/api/notifications/push/test");
    // No VAPID keys in tests (503), or no device signed up (400): never a silent success.
    expect([400, 503]).toContain(res.status);
    expect(res.body.message).toBeTruthy();
  });
});
