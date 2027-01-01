import { beforeEach, expect, it, vi } from "vitest";

/** Chat has its own count and one alert on the phone or browser, and is never in the bell (owner, 2027-01-01). */

const { sendNotification } = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ default: { setVapidDetails: vi.fn(), sendNotification } }));
vi.mock("../../src/utils/config", async (original) => ({ ...(await original<object>()), PUSH_ENABLED: true }));

import { installPushHook } from "../../src/services/push.service";
import { as, makeUser, prisma, uniq } from "./helpers";

type U = Awaited<ReturnType<typeof makeUser>>;
installPushHook(); // As on the server: every bell row sends a push too, so a second one would show here.
beforeEach(() => void sendNotification.mockReset().mockResolvedValue({}));

const device = (u: U) => prisma.pushSubscription.create({ data: { user_id: u.id, endpoint: `https://fcm.googleapis.com/fcm/send/${uniq("d")}`, p256dh: "k", auth: "a" } });
const alerts = (d: { endpoint: string }) => sendNotification.mock.calls.filter((c) => c[0].endpoint === d.endpoint).map((c) => JSON.parse(c[1]));
const settle = () => new Promise((r) => setTimeout(r, 600));
/** Exactly one alert, also a moment later. */
const one = async (d: { endpoint: string }) => {
  await vi.waitFor(() => expect(alerts(d)).toHaveLength(1), { timeout: 5_000 });
  await settle();
  expect(alerts(d)).toHaveLength(1);
  const [a] = alerts(d);
  sendNotification.mockClear();
  return a;
};
const bell = async (u: U) => (await as(u).get("/api/notifications")).body.notifications as { title: string }[];
const count = async (u: U) => (await as(u).get("/api/chat/unread")).body;
const say = (u: U, room: number, body: string, over: object = {}) => as(u).post(`/api/chat/rooms/${room}/messages`).send({ body, key: uniq("key-long-"), ...over });
const listed = async (u: U, room: number) => (await as(u).get("/api/chat/rooms")).body.rooms.find((r: { id: number }) => r.id === room);
const read = (u: U, room: number, last_id: number) => as(u).post(`/api/chat/rooms/${room}/read`).send({ last_id });

it("added, message, tag and answer: one alert each, on the Chat count, never in the bell", async () => {
  const [admin, a, b] = [await makeUser("ADMIN"), await makeUser("CSM"), await makeUser("DRIVER")];
  const phone = await device(b);
  const room = (await as(admin).post("/api/chat/groups").send({ name: uniq("Team "), member_ids: [a.id, b.id] })).body.id as number;
  expect(await one(phone)).toMatchObject({ title: expect.stringMatching(/^Added to the group /), chat: room, tag: `chat${room}` });
  expect(await count(b)).toEqual({ chats: 1, tagged: 0 });
  expect(await listed(b, room)).toMatchObject({ added: true, unread: 0 });
  // Not for the one who made it.
  expect(await count(admin)).toEqual({ chats: 0, tagged: 0 });
  expect(await listed(admin, room)).toMatchObject({ added: false });

  const grey = (await as(b).get(`/api/chat/rooms/${room}/messages`)).body.messages.at(-1).id;
  await read(b, room, grey);
  expect(await count(b)).toEqual({ chats: 0, tagged: 0 });
  const asked = (await say(b, room, "Who is free?")).body.id;

  await say(a, room, "Good morning");
  expect(await one(phone)).toMatchObject({ body: `${a.name}: Good morning` });
  expect(await count(b)).toEqual({ chats: 1, tagged: 0 });
  await say(a, room, "I am", { reply_to: asked });
  expect((await one(phone)).title).toMatch(/ replied to you in /);
  const tag = (await say(a, room, `@${b.name} come`, { mentions: [b.id], reply_to: asked })).body.id;
  expect((await one(phone)).title).toMatch(/ mentioned you in /);
  expect(await count(b)).toEqual({ chats: 1, tagged: 1 });
  expect(await listed(b, room)).toMatchObject({ tagged: true });
  await read(b, room, tag);
  expect(await count(b)).toEqual({ chats: 0, tagged: 0 });

  expect(await bell(b)).toEqual([]);
  expect(await prisma.notification.count({ where: { user_id: b.id } })).toBe(0);
});

it("someone added later is told the same way; a later grey line does not count", async () => {
  const [admin, a, b] = [await makeUser("ADMIN"), await makeUser("CSM"), await makeUser("DRIVER")];
  const room = (await as(admin).post("/api/chat/groups").send({ name: uniq("Team "), member_ids: [a.id] })).body.id as number;
  const phone = await device(b);
  await as(admin).post(`/api/chat/groups/${room}/members`).send({ member_ids: [b.id] });
  expect((await one(phone)).title).toMatch(/^Added to the group /);
  expect(await count(b)).toEqual({ chats: 1, tagged: 0 });
  const last = (await as(b).get(`/api/chat/rooms/${room}/messages`)).body.messages.at(-1).id;
  await read(b, room, last);
  await prisma.chatMember.updateMany({ where: { room_id: room }, data: { joined_at: new Date(Date.now() - 3_600_000) } });
  await as(admin).put(`/api/chat/groups/${room}`).send({ name: uniq("Renamed ") });
  expect(await count(b)).toEqual({ chats: 0, tagged: 0 });
  expect(await bell(b)).toEqual([]);
});

it("asking for a group and the decision are approvals: those stay in the bell", async () => {
  const [admin, csm, b] = [await makeUser("ADMIN"), await makeUser("CSM"), await makeUser("DRIVER")];
  const ask = async () => (await as(csm).post("/api/chat/groups").send({ name: uniq("Asked "), member_ids: [b.id] })).body.id as number;
  const [yes, no] = [await ask(), await ask()];
  expect((await bell(admin)).filter((n) => n.title.startsWith("New chat group"))).toHaveLength(2);
  const phone = await device(b);
  await as(admin).post(`/api/chat/groups/${yes}/approve`).send({});
  await as(admin).post(`/api/chat/groups/${no}/reject`).send({ reason: "Use the old group" });
  expect((await one(phone)).title).toMatch(/^Added to the group /);
  expect(await count(b)).toEqual({ chats: 1, tagged: 0 });
  // Two answers, whatever a refusal is called.
  expect(await bell(csm)).toHaveLength(2);
  expect(await bell(b)).toEqual([]);
});

it("chat rows from before are not shown or counted in the bell; everything else is", async () => {
  const u = await makeUser("CSM");
  const note = (title: string, link: string | null) => ({ user_id: u.id, title, body: "-", link });
  await prisma.notification.createMany({
    data: [
      note("Asha mentioned you in Team", "chat/7/120"),
      note("Asha mentioned everyone in Team", "chat/7/121"),
      note("Added to the group Team", "chat/7"),
      note("Group approved: Team", "chat/7"),
      note("No link", null),
      note("Order news", "order/5"),
    ],
  });
  expect((await bell(u)).map((n) => n.title).sort()).toEqual(["Group approved: Team", "No link", "Order news"]);
  await prisma.notification.updateMany({ where: { user_id: u.id }, data: { read: true } });
  expect(await bell(u)).toHaveLength(3);
});
