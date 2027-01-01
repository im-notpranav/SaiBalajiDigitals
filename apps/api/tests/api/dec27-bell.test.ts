import http from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import app from "../../src/app";
import { installPushHook } from "../../src/services/push.service";
import { as, makeUser, prisma } from "./helpers";

/** The bell on an open page is told at once, whether alerts are on or not (owner, 2026-12-27). */

type U = Awaited<ReturnType<typeof makeUser>>;
let server: http.Server;
const open: http.ClientRequest[] = [];

beforeAll(async () => {
  installPushHook();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
});
afterAll(() => {
  open.forEach((r) => r.destroy());
  server.close();
});

/** Opens the line as a browser does, and counts the bells heard on it. */
function line(u: U) {
  const heard = { bells: 0, chats: 0, headers: {} as http.IncomingHttpHeaders };
  const token = jwt.sign({ id: u.id, username: u.username, name: u.name, role: u.role }, process.env.JWT_SECRET!);
  return new Promise<typeof heard>((ready) => {
    const req = http.get(
      { port: (server.address() as AddressInfo).port, path: "/api/notifications/live", headers: { Cookie: `token=${token}`, "Accept-Encoding": "gzip, br" } },
      (res) => {
        heard.headers = res.headers;
        res.on("error", () => {});
        res.on("data", (d) => {
          heard.bells += String(d).split("event: bell").length - 1;
          heard.chats += String(d).split("event: chat").length - 1;
          ready(heard);
        });
      },
    );
    req.on("error", () => {});
    open.push(req);
  });
}
const note = (user_id: number, title: string) => ({ user_id, title, body: "-" });
const settle = (ms = 500) => new Promise((r) => setTimeout(r, ms));

it("rings for the person it is for, on every page they have open, and for nobody else", async () => {
  const [a, b] = [await makeUser("CSM"), await makeUser("CSM")];
  const [one, two, other] = [await line(a), await line(a), await line(b)];
  expect(one.headers["content-type"]).toContain("text/event-stream");
  expect(one.headers["content-encoding"]).toBeUndefined();
  await prisma.notification.create({ data: note(a.id, "New work") });
  await vi.waitFor(() => expect([one.bells, two.bells]).toEqual([1, 1]), { timeout: 1_000 });
  await settle();
  expect(other.bells).toBe(0);
});

it("rings only after a transaction is saved, and not when it is undone", async () => {
  const a = await makeUser("CSM");
  const page = await line(a);
  await prisma.$transaction(async (tx) => {
    await tx.notification.createMany({ data: [note(a.id, "Slow one"), note(a.id, "Slow two")] });
    await settle(900);
    expect(page.bells).toBe(0);
  });
  await vi.waitFor(() => expect(page.bells).toBe(1), { timeout: 3_000 });
  await prisma
    .$transaction(async (tx) => {
      await tx.notification.create({ data: note(a.id, "Undone") });
      throw new Error("undo");
    })
    .catch(() => {});
  await settle(1_000);
  expect(page.bells).toBe(1);
});

it("a chat message, also a tag, rings the chat and not the bell (owner, 2027-01-01); refuses who is not signed in", async () => {
  const [a, b] = [await makeUser("CSM"), await makeUser("DRIVER")];
  const admin = await makeUser("ADMIN");
  const g = (await as(admin).post("/api/chat/groups").send({ name: "Bell group", member_ids: [a.id, b.id] })).body.id;
  await settle(); // Being added rings the chat too.
  const page = await line(b);
  expect((await as(a).post(`/api/chat/rooms/${g}/messages`).send({ body: `@${b.name} come`, key: "bell-key-1234" })).status).toBe(201);
  await vi.waitFor(() => expect(page.chats).toBe(1), { timeout: 2_000 });
  await settle();
  expect(page).toMatchObject({ bells: 0, chats: 1 });
  const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}/api/notifications/live`);
  expect(res.status).toBe(401);
});
