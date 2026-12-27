import { beforeEach, describe, expect, it, vi } from "vitest";

/** Staff chat, second round (owner, 2026-12-27): replies, tags, ticks, edit, delete, forward, mute, pin, search. */

const { sendNotification } = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ default: { setVapidDetails: vi.fn(), sendNotification } }));
vi.mock("../../src/utils/config", async (original) => ({ ...(await original<object>()), PUSH_ENABLED: true }));

import { chatCutoff, deleteOldChat, findTags } from "../../src/services/chat";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

type U = Awaited<ReturnType<typeof makeUser>>;
beforeEach(() => void sendNotification.mockReset().mockResolvedValue({}));

const open = async (a: U, b: U) => (await as(a).post("/api/chat/direct").send({ user_id: b.id })).body.id as number;
const say = async (u: U, room: number, body: string, over: object = {}) => {
  const r = await as(u).post(`/api/chat/rooms/${room}/messages`).send({ body, key: uniq("key-long-"), ...over });
  return { ...r.body, status: r.status } as any;
};
const act = (u: U, room: number, id: number, what: string, data: object = {}) => as(u).post(`/api/chat/rooms/${room}/messages/${id}/${what}`).send(data);
const page = async (u: U, room: number, q = "") => (await as(u).get(`/api/chat/rooms/${room}/messages${q}`)).body;
const read = (u: U, room: number, last_id: number) => as(u).post(`/api/chat/rooms/${room}/read`).send({ last_id });
const listed = async (u: U, room: number) => (await as(u).get("/api/chat/rooms")).body.rooms.find((r: any) => r.id === room);
const age = async (id: number, minutes: number) => {
  const m = await prisma.chatMessage.update({ where: { id }, data: { created_at: new Date(Date.now() - minutes * 60_000) } });
  await prisma.chatMember.updateMany({ where: { room_id: m.room_id }, data: { joined_at: new Date(Date.now() - 86_400_000) } });
};
const bell = (u: U) => prisma.notification.findMany({ where: { user_id: u.id, link: { startsWith: "chat/" }, title: { contains: "mentioned" } }, orderBy: { id: "asc" } });

/** A group run by an Admin, so it starts at once. */
const group = async (members: U[]) => {
  const owner = await makeUser("ADMIN");
  const r = await as(owner).post("/api/chat/groups").send({ name: uniq("Team "), member_ids: members.map((m) => m.id) });
  expect(r.status).toBe(201);
  const room = r.body.id as number;
  return { owner, room, name: (await prisma.chatRoom.findUniqueOrThrow({ where: { id: room } })).name! };
};
const three = () => Promise.all([makeUser("CSM"), makeUser("DRIVER"), makeUser("PASTER")]);

const device = (u: U) => prisma.pushSubscription.create({ data: { user_id: u.id, endpoint: `https://fcm.googleapis.com/fcm/send/${uniq("d")}`, p256dh: "k", auth: "a" } });
const alerts = (d: { endpoint: string }) => sendNotification.mock.calls.filter((c) => c[0].endpoint === d.endpoint).map((c) => JSON.parse(c[1]));
const until = (d: { endpoint: string }, n: number) => vi.waitFor(() => expect(alerts(d)).toHaveLength(n), { timeout: 5_000 });

it("finds tags: longest name first, not inside an address, picked settles a shared name", () => {
  const m = [{ id: 1, name: "Ravi" }, { id: 2, name: "Ravi Kumar" }, { id: 3, name: "Asha (CSM)" }, { id: 4, name: "Ravi" }];
  expect(findTags("@Ravi Kumar come", m)).toEqual({ mentions: [2], mention_all: false, tags: ["@Ravi Kumar"] });
  expect(findTags("hi @ravi, ok", m, [4]).mentions).toEqual([4]);
  expect(findTags("@Ravi", m).mentions).toEqual([1, 4]);
  expect(findTags("mail x@Ravi or @Ravindra", m).mentions).toEqual([]);
  expect(findTags("@Asha (CSM) and @Everyone!", m)).toMatchObject({ mentions: [3], mention_all: true });
});

describe("tags and alerts", () => {
  it("a tag alerts by name, is in the bell without its words, and reading the chat reads it", async () => {
    const [a, b, c] = await three();
    const { room, name } = await group([a, b, c]);
    const [pb, pc] = [await device(b), await device(c)];
    const m = await say(a, room, `@${b.name} print the secret banner`, { mentions: [b.id] });
    expect(m).toMatchObject({ status: 201, tags: [`@${b.name}`], tags_me: false });
    await until(pb, 1);
    await until(pc, 1);
    expect(alerts(pb)[0]).toMatchObject({ title: `${a.name} mentioned you in ${name}`, body: `@${b.name} print the secret banner`, url: `/go/chat/${room}/${m.id}?alert=1`, chat: room });
    expect(alerts(pc)[0]).toMatchObject({ title: name, body: `${a.name}: @${b.name} print the secret banner`, tag: `chat${room}` });
    const rows = await bell(b);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("secret");
    expect(rows[0]).toMatchObject({ link: `chat/${room}/${m.id}`, read: false });
    expect(Math.abs(Date.now() - rows[0]!.created_at.getTime())).toBeLessThan(60_000);
    expect(await bell(c)).toHaveLength(0);
    expect(await listed(b, room)).toMatchObject({ tagged: true });
    expect(await listed(c, room)).toMatchObject({ tagged: false });
    expect((await page(b, room)).messages.at(-1).tags_me).toBe(true);
    await read(b, room, m.id);
    expect((await bell(b))[0]!.read).toBe(true);
    expect(await listed(b, room)).toMatchObject({ tagged: false, unread: 0 });
  });

  it("@everyone reaches all but the writer; a second message counts the new ones", async () => {
    const [a, b] = await three();
    const { room, name } = await group([a, b]);
    const pb = await device(b);
    await say(a, room, "one");
    await until(pb, 1);
    await say(a, room, "two");
    await until(pb, 2);
    expect(alerts(pb)[1].title).toBe(`${name} (2 new)`);
    await say(a, room, "@everyone meeting now");
    await until(pb, 3);
    expect(alerts(pb)[2].title).toBe(`${a.name} mentioned everyone in ${name}`);
    expect(await bell(a)).toHaveLength(0);
  });

  it("a muted chat is silent, except for a tag or an answer", async () => {
    const [a, b, c] = await three();
    const { room, name } = await group([a, b, c]);
    const [pb, pc] = [await device(b), await device(c)];
    const mine = await say(b, room, "Who is free?");
    expect((await as(b).post(`/api/chat/rooms/${room}/mute`).send({ until: "8h" })).status).toBe(200);
    expect((await listed(b, room)).muted_until).toBeTruthy();
    await until(pc, 1);
    await say(a, room, "nothing");
    await until(pc, 2);
    expect(alerts(pb)).toHaveLength(0);
    await say(a, room, "I am", { reply_to: mine.id });
    await until(pb, 1);
    expect(alerts(pb)[0]).toMatchObject({ title: `${a.name} replied to you in ${name}`, body: "I am" });
    await say(a, room, `@${b.name} ok?`);
    await until(pb, 2);
    await as(b).post(`/api/chat/rooms/${room}/mute`).send({ until: "off" });
    expect((await listed(b, room)).muted_until).toBeNull();
    expect((await as(b).post(`/api/chat/rooms/${room}/mute`).send({ until: "2d" })).status).toBe(400);
  });
});

describe("replies", () => {
  it("quote the message, in the group and in private to its writer only", async () => {
    const [a, b, c] = await three();
    const { room, name } = await group([a, b, c]);
    const asked = await say(a, room, "Is the flex ready?");
    expect(await say(b, room, "Yes", { reply_to: asked.id })).toMatchObject({ status: 201, reply: { id: asked.id, body: "Is the flex ready?", sender_name: a.name, group: null } });
    const alone = await open(b, a);
    expect(await say(b, alone, "Between us", { reply_to: asked.id })).toMatchObject({ status: 201, reply: { body: "Is the flex ready?", group: name } });
    // Not to a third person, and not from a chat the writer is not in.
    expect((await say(b, await open(b, c), "Look", { reply_to: asked.id })).status).toBe(409);
    const outsider = await makeUser("HELPER");
    expect((await say(outsider, await open(outsider, a), "?", { reply_to: asked.id })).status).toBe(403);
    // Nor a personal message quoted in a group.
    const secret = await say(a, alone, "secret");
    expect((await say(b, room, "x", { reply_to: secret.id })).status).toBe(409);
  });

  it("a quote loses its words when the message goes, everywhere it shows", async () => {
    const [a, b] = await three();
    const { room } = await group([a, b]);
    const m = await say(a, room, "wrong price 500");
    const alone = await open(b, a);
    await say(b, alone, "really?", { reply_to: m.id });
    const held = await page(b, alone);
    expect((await act(a, room, m.id, "delete")).status).toBe(200);
    // Answered after it went: sent all the same, without the quote.
    expect(await say(b, room, "too late", { reply_to: m.id })).toMatchObject({ status: 201, reply: null });
    const now = await page(b, alone, `?after=${held.messages.at(-1).id}&rev=${held.rev}`);
    expect(now.changed).toHaveLength(1);
    expect(now.changed[0].reply).toMatchObject({ deleted: true, body: "" });
    expect(JSON.stringify(now)).not.toContain("500");
    await prisma.chatMessage.update({ where: { id: m.id }, data: { created_at: new Date(chatCutoff().getTime() - 1000) } });
    await deleteOldChat();
    expect((await page(b, alone)).messages[0]).toMatchObject({ body: "really?", reply: null });
  });
});

describe("ticks and Read by", () => {
  it("sent, delivered, read; blue only once everyone read it; the list is the sender's alone", async () => {
    const [a, b, c] = await three();
    const { room, owner } = await group([a, b, c]);
    const m = await say(a, room, "Come at 9");
    const seen = async () => (await page(a, room, `?after=${m.id}`)).seen;
    const info = async () => (await as(a).get(`/api/chat/rooms/${room}/messages/${m.id}/info`)).body;
    expect((await seen()).delivered_id).toBeLessThan(m.id);
    expect((await info()).waiting).toHaveLength(3);
    // One phone says so by itself, one has the app open on another page.
    expect((await as(b).post(`/api/chat/rooms/${room}/delivered`).send({})).status).toBe(200);
    await as(c).get("/api/chat/unread");
    expect((await info()).delivered.map((p: any) => p.id).sort()).toEqual([b.id, c.id].sort());
    expect((await seen()).delivered_id).toBeLessThan(m.id);
    await as(owner).get("/api/chat/rooms");
    expect((await seen()).delivered_id).toBeGreaterThanOrEqual(m.id);
    await read(b, room, m.id);
    const one = await info();
    expect(one.read).toHaveLength(1);
    expect(one.read[0]).toMatchObject({ id: b.id });
    expect(Math.abs(Date.now() - Date.parse(one.read[0].at))).toBeLessThan(60_000);
    expect((await seen()).read_id).toBeLessThan(m.id);
    // Reading on later does not move the time.
    const later = await say(a, room, "Bring tape");
    await read(b, room, later.id);
    expect((await info()).read[0].at).toBe(one.read[0].at);
    for (const u of [c, owner]) await read(u, room, later.id);
    expect((await seen()).read_id).toBeGreaterThanOrEqual(m.id);
    // Someone who joins later is not in the list and does not take the ticks back.
    const late = await makeUser("HELPER");
    await as(owner).post(`/api/chat/groups/${room}/members`).send({ member_ids: [late.id] });
    expect((await seen()).read_id).toBeGreaterThanOrEqual(m.id);
    expect((await info()).read).toHaveLength(3);
    for (const u of [b, owner]) expect((await as(u).get(`/api/chat/rooms/${room}/messages/${m.id}/info`)).status).toBe(403);
  });
});

describe("changing a message", () => {
  it("edit: own words for 15 minutes; open chats get it; a new tag alerts", async () => {
    const [a, b] = await three();
    const { room, name } = await group([a, b]);
    const pb = await device(b);
    const m = await say(a, room, "Come at 9");
    const held = await page(b, room);
    await until(pb, 1);
    expect((await act(b, room, m.id, "edit", { body: "no" })).status).toBe(403);
    expect((await act(a, room, m.id, "edit", { body: `@${b.name} come at 10` })).body).toMatchObject({ edited: true, body: `@${b.name} come at 10` });
    await until(pb, 2);
    expect(alerts(pb)[1].title).toBe(`${a.name} mentioned you in ${name}`);
    const got = await page(b, room, `?after=${m.id}&rev=${held.rev}`);
    expect(got.messages).toEqual([]);
    expect(got.changed).toMatchObject([{ id: m.id, edited: true, tags_me: true }]);
    expect((await page(b, room, `?after=${m.id}&rev=${got.rev}`)).changed).toEqual([]);
    await age(m.id, 16);
    expect((await act(a, room, m.id, "edit", { body: "late" })).status).toBe(409);
  });

  it("delete for everyone: within an hour, words, recording and bell line gone at once", async () => {
    const [a, b] = await three();
    const { room } = await group([a, b]);
    const m = await say(a, room, `@${b.name} hidden words`);
    await vi.waitFor(async () => expect(await bell(b)).toHaveLength(1));
    expect((await act(b, room, m.id, "delete")).status).toBe(403);
    expect((await act(a, room, m.id, "delete")).status).toBe(200);
    expect(await prisma.chatMessage.findUnique({ where: { id: m.id } })).toMatchObject({ body: "", tags: [], mentions: [] });
    expect(await bell(b)).toHaveLength(0);
    expect(await listed(b, room)).toMatchObject({ unread: 0, last: { body: "This message was deleted" } });
    for (const [what, data] of [["edit", { body: "back" }], ["react", { emoji: "👍" }], ["delete", {}]] as const) expect((await act(a, room, m.id, what, data)).status).toBe(404);
    const alone = await open(a, b);
    const spoken = await as(a).post(`/api/chat/rooms/${alone}/voice?seconds=3&key=${uniq("voice-key-")}`).set("Content-Type", "application/octet-stream").send(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(50, 7)]));
    expect((await act(a, alone, spoken.body.id, "edit", { body: "x" })).status).toBe(409);
    expect((await act(a, alone, spoken.body.id, "delete")).status).toBe(200);
    expect(await prisma.chatVoice.count({ where: { message_id: spoken.body.id } })).toBe(0);
    const old = await say(a, room, "old");
    await age(old.id, 61);
    expect((await act(a, room, old.id, "delete")).status).toBe(409);
  });

  it("reactions: one each, changed or taken back, at the same moment too", async () => {
    const [a, b, c] = await three();
    const { room } = await group([a, b, c]);
    const m = await say(a, room, "Done");
    const all = await Promise.all([b, c, b, c].map((u) => act(u, room, m.id, "react", { emoji: "👍" })));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect((await page(b, room)).messages.at(-1).reactions).toMatchObject([{ emoji: "👍", count: 2, mine: true }]);
    await act(b, room, m.id, "react", { emoji: "🙏" });
    await act(c, room, m.id, "react", { emoji: null });
    expect((await page(a, room)).messages.at(-1).reactions).toEqual([{ emoji: "🙏", count: 1, mine: false, names: [b.name] }]);
    expect((await act(b, room, m.id, "react", { emoji: "<b>" })).status).toBe(400);
  });
});

describe("forward, pin, search and order links", () => {
  it("forwards words and recordings to chats and people, tagging nobody", async () => {
    const [a, b, c] = await three();
    const { room } = await group([a, b]);
    const other = await group([a, c]);
    const m = await say(b, room, "@everyone rates changed");
    const key = uniq("forward-");
    const sent = await act(a, room, m.id, "forward", { rooms: [other.room], people: [c.id], key });
    expect(sent.body).toEqual({ sent: 2, failed: 0 });
    await act(a, room, m.id, "forward", { rooms: [other.room], people: [c.id], key }); // Sent again after a lost reply.
    const got = (await page(c, other.room)).messages.filter((x: any) => !x.system);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ body: "@everyone rates changed", forwarded: true, sender_name: a.name, tags: [], tags_me: false });
    expect((await page(c, await open(c, a))).messages).toHaveLength(1);
    const alone = await open(a, b);
    const data = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(50, 7)]);
    const spoken = await as(b).post(`/api/chat/rooms/${alone}/voice?seconds=3&key=${uniq("voice-key-")}`).set("Content-Type", "application/octet-stream").send(data);
    await act(a, alone, spoken.body.id, "forward", { rooms: [other.room], key: uniq("forward-") });
    const copy = (await page(c, other.room)).messages.at(-1);
    expect(copy).toMatchObject({ voice_seconds: 3, forwarded: true });
    expect(Buffer.compare((await as(c).get(`/api/chat/rooms/${other.room}/messages/${copy.id}/voice`).buffer(true)).body, data)).toBe(0);
    // Not into a chat they are not in, nor from one.
    expect((await act(b, room, m.id, "forward", { rooms: [other.room], key: uniq("forward-") })).status).toBe(409);
    expect((await act(c, room, m.id, "forward", { people: [a.id], key: uniq("forward-") })).status).toBe(403);
  });

  it("the owner pins; everyone sees it; it goes with the message", async () => {
    const [a, b] = await three();
    const { room, owner } = await group([a, b]);
    const m = await say(a, room, "Godown code is on the board");
    const pin = (u: U, message_id: number | null) => as(u).post(`/api/chat/rooms/${room}/pin`).send({ message_id });
    expect((await pin(a, m.id)).status).toBe(403);
    expect((await pin(owner, m.id)).status).toBe(200);
    expect((await page(b, room)).pinned).toMatchObject({ id: m.id, sender_name: a.name });
    const late = await makeUser("HELPER");
    await as(owner).post(`/api/chat/groups/${room}/members`).send({ member_ids: [late.id] });
    expect((await page(late, room)).pinned).toBeNull(); // Written before they joined.
    await act(a, room, m.id, "delete");
    expect((await page(b, room)).pinned).toBeNull();
    const foreign = await say(a, await open(a, b), "elsewhere");
    expect((await pin(owner, foreign.id)).status).toBe(404);
  });

  it("search finds this chat's words only, signs taken as they are", async () => {
    const [a, b, c] = await three();
    const { room } = await group([a, b]);
    await say(a, room, "Banner 100% done");
    await say(a, room, "Banner 1000 pieces");
    const find = async (u: U, q: string) => (await as(u).get(`/api/chat/rooms/${room}/search?q=${encodeURIComponent(q)}`)).body.messages?.map((m: any) => m.body);
    expect(await find(b, "banner")).toEqual(["Banner 1000 pieces", "Banner 100% done"]);
    expect(await find(b, "100%")).toEqual(["Banner 100% done"]);
    expect((await as(c).get(`/api/chat/rooms/${room}/search?q=banner`)).status).toBe(403);
    expect((await as(b).get(`/api/chat/rooms/${room}/search?q=b`)).status).toBe(400);
  });

  it("an order number leads to its order", async () => {
    const [a] = await three();
    const { order } = await makeOrder(a);
    expect((await as(a).get(`/api/chat/orders/${order.order_no.toUpperCase()}`)).status).toBe(order.order_no === order.order_no.toUpperCase() ? 200 : 404);
    expect((await as(a).get("/api/chat/orders/ORD000000")).status).toBe(404);
  });

  it("the Operations Head may do all of it", async () => {
    const [a] = await three();
    const head = await makeUser("OPERATIONS_HEAD");
    const room = await open(head, a);
    const m = await say(head, room, "Hello");
    for (const [what, data] of [["react", { emoji: "👍" }], ["edit", { body: "Hello!" }], ["forward", { people: [a.id], key: uniq("forward-") }], ["delete", {}]] as const) expect((await act(head, room, m.id, what, data)).status, what).toBeLessThan(300);
    expect((await as(head).post(`/api/chat/rooms/${room}/mute`).send({ until: "1w" })).status).toBe(200);
  });
});

it("nothing of this is audited, and old reads go with the messages", async () => {
  const [a, b] = await three();
  const room = await open(a, b);
  const m = await say(a, room, "x");
  await read(b, room, m.id);
  await prisma.chatRead.updateMany({ where: { room_id: room }, data: { at: new Date(chatCutoff().getTime() - 1000) } });
  await deleteOldChat();
  expect(await prisma.chatRead.count({ where: { room_id: room } })).toBe(0);
  expect(await prisma.auditLog.count({ where: { table_name: { startsWith: "Chat" } } })).toBe(0);
});
