import { beforeAll, describe, expect, it } from "vitest";
import { chatCutoff, deleteOldChat } from "../../src/services/chat";
import { as, makeUser, prisma, uniq } from "./helpers";

/** Staff chat: personal messages, Admin-approved groups, messages gone after 15 days (2026-12-27). */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, csm: U, driver: U, paster: U, head: U, client: U;

beforeAll(async () => {
  [admin, csm, driver, paster, head, client] = [
    await makeUser("ADMIN"),
    await makeUser("CSM"),
    await makeUser("DRIVER"),
    await makeUser("PASTER"),
    await makeUser("OPERATIONS_HEAD"),
    await makeUser("CLIENT"),
  ];
});

const open = async (a: U, b: U) => (await as(a).post("/api/chat/direct").send({ user_id: b.id })).body.id as number;
const say = (u: U, room: number, body: string, key = uniq("key-long-")) => as(u).post(`/api/chat/rooms/${room}/messages`).send({ body, key });
const texts = async (u: U, room: number, q = "") => (await as(u).get(`/api/chat/rooms/${room}/messages${q}`)).body.messages?.filter((m: any) => !m.system).map((m: any) => m.body);
const listed = async (u: U, room: number) => (await as(u).get("/api/chat/rooms")).body.rooms.find((r: any) => r.id === room);
const group = async (owner: U, members: U[], over: object = {}) => {
  const r = await as(owner).post("/api/chat/groups").send({ name: uniq("Group "), member_ids: members.map((m) => m.id), ...over });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: number; status: string };
};
const approved = async (owner: U, members: U[], over: object = {}) => {
  const g = await group(owner, members, over);
  expect((await as(admin).post(`/api/chat/groups/${g.id}/approve`).send({})).status).toBe(200);
  return g.id;
};

describe("personal messages", () => {
  it("one chat per pair, whoever opens it, even at the same moment", async () => {
    const ids = await Promise.all([open(csm, driver), open(driver, csm), open(csm, driver)]);
    expect(new Set(ids).size).toBe(1);
  });

  it("arrive unread, are read, and keep emojis", async () => {
    const room = await open(csm, paster);
    expect(await listed(paster, room)).toBeUndefined(); // Nothing written yet.
    const sent = await say(csm, room, "  Site ready 👍🏽  ");
    expect(sent.status).toBe(201);
    expect(await listed(paster, room)).toMatchObject({ kind: "DIRECT", name: csm.name, unread: 1, last: { body: "Site ready 👍🏽", mine: false } });
    expect((await as(paster).get("/api/chat/unread")).body.chats).toBe(1);
    expect((await listed(csm, room)).unread).toBe(0);
    await as(paster).post(`/api/chat/rooms/${room}/read`).send({ last_id: sent.body.id });
    expect((await listed(paster, room)).unread).toBe(0);
    expect((await as(paster).get("/api/chat/unread")).body.chats).toBe(0);
    // Reading ahead must not hide what comes next.
    await as(paster).post(`/api/chat/rooms/${room}/read`).send({ last_id: 2_000_000_000 });
    await say(csm, room, "Next");
    expect((await listed(paster, room)).unread).toBe(1);
  });

  it("a message sent again after a lost reply is stored once", async () => {
    const room = await open(csm, driver);
    const key = uniq("same-key-");
    const [a, b] = [await say(csm, room, "Once", key), await say(csm, room, "Once", key)];
    expect(b.body.id).toBe(a.body.id);
    expect((await texts(driver, room)).filter((t: string) => t === "Once")).toHaveLength(1);
  });

  it("pages back and brings only what is new", async () => {
    const [a, b] = [await makeUser("CSM"), await makeUser("DRIVER")];
    const room = await open(a, b);
    for (let i = 1; i <= 5; i++) await say(a, room, `m${i}`);
    const last = (await as(b).get(`/api/chat/rooms/${room}/messages?limit=2`)).body;
    expect(last.messages.map((m: any) => m.body)).toEqual(["m4", "m5"]);
    expect(last.more).toBe(true);
    expect(await texts(b, room, `?limit=2&before=${last.messages[0].id}`)).toEqual(["m2", "m3"]);
    expect(await texts(b, room, `?after=${last.messages[0].id}`)).toEqual(["m5"]);
  });

  it("nobody else reads them, the Admin included", async () => {
    const room = await open(csm, driver);
    for (const u of [admin, paster, head]) {
      expect((await as(u).get(`/api/chat/rooms/${room}/messages`)).status).toBe(403);
      expect((await as(u).get(`/api/chat/rooms/${room}`)).status).toBe(403);
      expect((await say(u, room, "hi")).status).toBe(403);
    }
  });

  it("clients have no chat and are not in the list; the Operations Head writes as anyone", async () => {
    expect((await as(client).get("/api/chat/rooms")).status).toBe(403);
    expect((await as(csm).post("/api/chat/direct").send({ user_id: client.id })).status).toBe(404);
    const people = (await as(csm).get("/api/chat/people")).body.people.map((p: any) => p.id);
    expect(people).toContain(driver.id);
    expect(people).not.toContain(client.id);
    expect(people).not.toContain(csm.id);
    const room = await open(head, csm);
    expect((await say(head, room, "Hello")).status).toBe(201);
    expect((await as(csm).post("/api/chat/direct").send({ user_id: csm.id })).status).toBe(400);
  });

  it("refuses empty and too long messages, and a person whose login is off", async () => {
    const gone = await makeUser("HELPER");
    const room = await open(csm, gone);
    expect((await say(csm, room, "   ")).status).toBe(400);
    expect((await say(csm, room, "x".repeat(2001))).status).toBe(400);
    await prisma.user.update({ where: { id: gone.id }, data: { is_active: false } });
    expect((await say(csm, room, "hi")).status).toBe(409);
  });
});

describe("groups", () => {
  it("cannot be used before the Admin approves, and only one decision counts", async () => {
    const g = await group(driver, [paster]);
    expect(g.status).toBe("PENDING");
    expect(await prisma.notification.count({ where: { user_id: admin.id, link: `chat-groups/${g.id}` } })).toBe(1);
    expect((await say(driver, g.id, "early")).status).toBe(403);
    expect(await listed(driver, g.id)).toMatchObject({ status: "PENDING" });
    expect(await listed(paster, g.id)).toBeUndefined();
    for (const u of [driver, csm, head]) expect((await as(u).post(`/api/chat/groups/${g.id}/approve`).send({})).status).toBe(403);
    const both = await Promise.all([1, 2].map(() => as(admin).post(`/api/chat/groups/${g.id}/approve`).send({})));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await say(driver, g.id, "now")).status).toBe(201);
    expect(await listed(paster, g.id)).toMatchObject({ unread: 1, members: 2 });
  });

  it("rejection needs a reason, which the person sees; the Admin's own group starts at once", async () => {
    const g = await group(csm, [driver]);
    expect((await as(admin).post(`/api/chat/groups/${g.id}/reject`).send({})).status).toBe(400);
    expect((await as(admin).post(`/api/chat/groups/${g.id}/reject`).send({ reason: "Use the old group" })).status).toBe(200);
    expect(await listed(csm, g.id)).toMatchObject({ status: "REJECTED", reject_reason: "Use the old group" });
    expect((await as(csm).delete(`/api/chat/groups/${g.id}`)).status).toBe(200);
    expect((await group(admin, [csm])).status).toBe("ACTIVE");
  });

  it("the owner and the Admin run the members; others do not", async () => {
    const id = await approved(csm, [driver]);
    await say(csm, id, "before");
    const add = (u: U, who: U) => as(u).post(`/api/chat/groups/${id}/members`).send({ member_ids: [who.id] });
    expect((await add(driver, paster)).status).toBe(403);
    expect((await add(csm, client)).body.added).toBe(0);
    expect((await add(csm, paster)).body.added).toBe(1);
    expect(await texts(paster, id)).toEqual([]); // Nothing from before they joined.
    await say(csm, id, "after");
    expect(await texts(paster, id)).toEqual(["after"]);
    expect((await as(driver).delete(`/api/chat/groups/${id}/members/${paster.id}`)).status).toBe(403);
    expect((await as(admin).delete(`/api/chat/groups/${id}/members/${paster.id}`)).status).toBe(200);
    expect((await as(paster).get(`/api/chat/rooms/${id}/messages`)).status).toBe(403);
    expect(await listed(paster, id)).toBeUndefined();
    // The Admin sees its people, not its messages.
    expect((await as(admin).get(`/api/chat/rooms/${id}`)).body).toMatchObject({ member: false, can_manage: true });
    expect((await as(admin).get(`/api/chat/rooms/${id}/messages`)).status).toBe(403);
    expect(JSON.stringify((await as(admin).get("/api/chat/groups")).body)).not.toContain("after");
  });

  it("members leave; the owner hands over first", async () => {
    const id = await approved(csm, [driver, paster]);
    expect((await as(paster).delete(`/api/chat/groups/${id}/members/${paster.id}`)).status).toBe(200);
    expect((await as(csm).delete(`/api/chat/groups/${id}/members/${csm.id}`)).status).toBe(409);
    expect((await as(csm).put(`/api/chat/groups/${id}/owner`).send({ user_id: paster.id })).status).toBe(400);
    expect((await as(csm).put(`/api/chat/groups/${id}/owner`).send({ user_id: driver.id })).status).toBe(200);
    expect((await as(csm).delete(`/api/chat/groups/${id}/members/${csm.id}`)).status).toBe(200);
    expect((await as(driver).put(`/api/chat/groups/${id}`).send({ name: "Renamed" })).status).toBe(200);
  });

  it("a role joins by itself, new people too, and a removed person stays out", async () => {
    const id = await approved(csm, [], { auto_roles: ["TELECALLER"] });
    const late = await makeUser("TELECALLER");
    expect(await listed(late, id)).toMatchObject({ unread: 0 });
    await say(csm, id, "Welcome");
    expect((await listed(late, id)).unread).toBe(1);
    await as(csm).delete(`/api/chat/groups/${id}/members/${late.id}`);
    expect(await listed(late, id)).toBeUndefined();
    await as(csm).post(`/api/chat/groups/${id}/members`).send({ member_ids: [late.id] });
    expect(await listed(late, id)).toMatchObject({ unread: 0 });
    expect((await as(csm).post("/api/chat/groups").send({ name: "Bad", auto_roles: ["CLIENT"] })).status).toBe(400);
    expect((await as(csm).post("/api/chat/groups").send({ name: "Nobody" })).status).toBe(400);
  });
});

it("a message is hidden at 15 days, then deleted for good; newer ones and the chat stay", async () => {
  const [a, b] = [await makeUser("CSM"), await makeUser("PASTER")];
  const room = await open(a, b);
  const old = (await say(a, room, "old words")).body.id;
  await say(a, room, "fresh");
  await prisma.chatMessage.update({ where: { id: old }, data: { created_at: new Date(chatCutoff().getTime() - 1000) } });
  expect(await texts(b, room)).toEqual(["fresh"]);
  expect((await listed(b, room)).unread).toBe(1);
  expect(await deleteOldChat()).toBeGreaterThanOrEqual(1);
  expect(await prisma.chatMessage.findUnique({ where: { id: old } })).toBeNull();
  expect(await prisma.auditLog.count({ where: { table_name: { startsWith: "Chat" } } })).toBe(0);
  expect(await texts(b, room)).toEqual(["fresh"]);
});

describe("holiday list", () => {
  it("the Admin edits and uploads; everyone on the staff reads", async () => {
    const add = (day: string, name: string) => as(admin).post("/api/holidays").send({ day, name });
    const one = (await add("2031-01-14", "Sankranti")).body;
    await add("2031-01-26", "Republic Day");
    expect((await as(admin).put(`/api/holidays/${one.id}`).send({ day: "2031-01-26", name: "Clash" })).status).toBe(409);
    expect((await as(admin).put(`/api/holidays/${one.id}`).send({ day: "2031-01-15", name: "Pongal" })).status).toBe(200);
    expect((await as(driver).put(`/api/holidays/${one.id}`).send({ day: "2031-01-16", name: "No" })).status).toBe(403);
    const rows = [{ day: "2031-01-15", name: "Same date" }, { day: "2031-08-15", name: "Independence Day" }];
    expect((await as(csm).post("/api/holidays/import").send({ rows })).status).toBe(403);
    expect((await as(admin).post("/api/holidays/import").send({ rows })).body).toEqual({ added: 1, skipped: 1 });
    expect((await as(admin).post("/api/holidays/import").send({ rows: [{ day: "2031-02-30", name: "Not a day" }] })).status).toBe(400);
    const seen = (await as(driver).get("/api/holidays")).body.holidays.map((h: any) => `${h.day} ${h.name}`);
    expect(seen).toEqual(expect.arrayContaining(["2031-01-15 Pongal", "2031-08-15 Independence Day"]));
  });
});

describe("voice messages", () => {
  const recording = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(500, 7)]);
  const speak = (u: U, room: number, data: Buffer = recording, seconds: number | string = 12, key = uniq("voice-key-")) =>
    as(u).post(`/api/chat/rooms/${room}/voice?seconds=${seconds}&key=${key}`).set("Content-Type", "application/octet-stream").send(data);
  const hear = (u: U, room: number, id: number) => as(u).get(`/api/chat/rooms/${room}/messages/${id}/voice`).buffer(true);

  it("arrives unread, plays for the chat's members only, and is stored once", async () => {
    const [a, b] = [await makeUser("CSM"), await makeUser("DRIVER")];
    const room = await open(a, b);
    const key = uniq("same-voice-");
    const sent = await speak(a, room, recording, 12, key);
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body).toMatchObject({ voice_seconds: 12, body: "🎤 Voice message (0:12)" });
    expect((await speak(a, room, recording, 12, key)).body.id).toBe(sent.body.id);
    expect(await prisma.chatVoice.count({ where: { message: { room_id: room } } })).toBe(1);
    expect(await listed(b, room)).toMatchObject({ unread: 1, last: { body: "🎤 Voice message (0:12)" } });
    const heard = await hear(b, room, sent.body.id);
    expect(heard.status).toBe(200);
    expect(heard.headers["content-type"]).toBe("audio/webm");
    expect(heard.headers["cache-control"]).toContain("no-store");
    expect(Buffer.compare(heard.body, recording)).toBe(0);
    for (const u of [admin, paster]) {
      expect((await hear(u, room, sent.body.id)).status).toBe(403);
      expect((await speak(u, room)).status).toBe(403);
    }
    // Not through another chat the listener is in.
    expect((await hear(paster, await open(paster, a), sent.body.id)).status).toBe(404);
  });

  it("refuses what is not a recording, one that is too long or too big", async () => {
    const room = await open(csm, driver);
    expect((await speak(csm, room, Buffer.from("<html>not a recording</html>"))).status).toBe(400);
    expect((await speak(csm, room, recording, 0)).status).toBe(400);
    expect((await speak(csm, room, recording, 181)).status).toBe(400);
    expect((await speak(csm, room, Buffer.concat([recording, Buffer.alloc(4 * 1024 * 1024)]))).status).toBe(413);
  });

  it("the recording cannot be played after 15 days and is then deleted for good; so is a deleted group's", async () => {
    const room = await open(csm, driver);
    const old = (await speak(csm, room)).body.id;
    const fresh = (await speak(csm, room)).body.id;
    await prisma.chatMessage.update({ where: { id: old }, data: { created_at: new Date(chatCutoff().getTime() - 1000) } });
    expect((await hear(driver, room, old)).status).toBe(404);
    await deleteOldChat();
    expect(await prisma.chatVoice.findUnique({ where: { message_id: old } })).toBeNull();
    expect((await hear(driver, room, fresh)).status).toBe(200);
    const g = await approved(csm, [driver]);
    const said = (await speak(csm, g)).body.id;
    expect((await as(csm).delete(`/api/chat/groups/${g}`)).status).toBe(200);
    expect(await prisma.chatVoice.findUnique({ where: { message_id: said } })).toBeNull();
    expect(await prisma.auditLog.count({ where: { table_name: { startsWith: "Chat" } } })).toBe(0);
  });
});
