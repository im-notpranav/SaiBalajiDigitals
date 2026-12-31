import { beforeAll, describe, expect, it } from "vitest";
import { todayIst } from "../../src/utils/report-range";
import { as, makeUser, prisma, setCsm, uniq } from "./helpers";

/** Clients in the chat (owner, 2026-12-31): private with their CSMs and the Admins, and in the groups they are added to. */

type U = Awaited<ReturnType<typeof makeUser>>;
type Msg = { id: number; body: string; system: boolean };
let admin: U, csm: U, backup: U, otherCsm: U, paster: U, designer: U, head: U;
let client: U, sameCompany: U, otherClient: U;
let company: string, companyId: number;

const makeClient = async (own: U | null, second: U | null = null) => {
  const c = await prisma.client.create({ data: { name: uniq("Company ") } });
  await setCsm({ id: c.id }, { csm_user_id: own?.id ?? null, backup_csm_user_id: second?.id ?? null });
  return c;
};
const loginOf = async (client_id: number) => {
  const u = await makeUser("CLIENT");
  return prisma.user.update({ where: { id: u.id }, data: { client_id } });
};

beforeAll(async () => {
  admin = await makeUser("ADMIN");
  [csm, backup, otherCsm] = [await makeUser("CSM"), await makeUser("CSM"), await makeUser("CSM")];
  [paster, designer, head] = [await makeUser("PASTER"), await makeUser("DESIGNER"), await makeUser("OPERATIONS_HEAD")];
  const c = await makeClient(csm, backup);
  [company, companyId] = [c.name, c.id];
  [client, sameCompany] = [await loginOf(c.id), await loginOf(c.id)];
  otherClient = await loginOf((await makeClient(otherCsm)).id);
});

const direct = (a: U, b: U) => as(a).post("/api/chat/direct").send({ user_id: b.id });
const open = async (a: U, b: U) => {
  const r = await direct(a, b);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.id as number;
};
const say = (u: U, room: number, body: string) => as(u).post(`/api/chat/rooms/${room}/messages`).send({ body, key: uniq("key-long-") });
const read = async (u: U, room: number) => ((await as(u).get(`/api/chat/rooms/${room}/messages`)).body.messages ?? []) as Msg[];
const texts = async (u: U, room: number) => (await read(u, room)).filter((m) => !m.system).map((m) => m.body);
const listed = async (u: U, room: number) => (await as(u).get("/api/chat/rooms")).body.rooms.find((r: { id: number }) => r.id === room);
const people = async (u: U) => (await as(u).get("/api/chat/people")).body.people as { id: number; role: string; client?: string | null; extra_roles?: string[] }[];
const group = async (owner: U, members: U[]) => {
  const r = await as(owner).post("/api/chat/groups").send({ name: uniq("Group "), member_ids: members.map((m) => m.id) });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  if (r.body.status === "PENDING") expect((await as(admin).post(`/api/chat/groups/${r.body.id}/approve`).send({})).status).toBe(200);
  return r.body.id as number;
};
const add = (by: U, room: number, ...who: U[]) => as(by).post(`/api/chat/groups/${room}/members`).send({ member_ids: who.map((u) => u.id) });
const remove = (by: U, room: number, who: U) => as(by).delete(`/api/chat/groups/${room}/members/${who.id}`);

describe("private chat", () => {
  it("a client writes to its CSM, the backup and the Admins, and they to it", async () => {
    for (const staff of [csm, backup, admin]) {
      const room = await open(client, staff);
      expect(await open(staff, client)).toBe(room);
      expect((await say(client, room, "When is the work?")).status).toBe(201);
      expect(await listed(staff, room)).toMatchObject({ unread: 1, has_client: true, other: { id: client.id, client: company } });
      expect((await say(staff, room, "Tomorrow")).status).toBe(201);
      expect(await texts(client, room)).toEqual(["When is the work?", "Tomorrow"]);
    }
    expect((await as(client).get("/api/chat/unread")).body.chats).toBe(3);
  });

  it("nobody else, on either side", async () => {
    for (const u of [otherCsm, paster, designer, head, otherClient, sameCompany]) {
      expect((await direct(client, u)).status).toBe(404);
      expect((await direct(u, client)).status).toBe(404);
    }
    const room = await open(client, csm);
    for (const u of [otherCsm, admin, backup, otherClient, sameCompany]) {
      expect((await as(u).get(`/api/chat/rooms/${room}/messages`)).status).toBe(403);
      expect((await say(u, room, "hi")).status).toBe(403);
    }
  });

  it("each person is offered exactly those they may write to", async () => {
    const mine = await people(client);
    const ids = mine.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining([csm.id, backup.id, admin.id]));
    for (const u of [client, sameCompany, otherClient, otherCsm, paster, head]) expect(ids).not.toContain(u.id);
    expect(mine.every((p) => p.extra_roles === undefined && p.client === undefined)).toBe(true);
    const clients = async (u: U) => (await people(u)).filter((p) => p.role === "CLIENT").map((p) => p.id);
    expect((await clients(csm)).sort()).toEqual([client.id, sameCompany.id].sort());
    expect((await clients(backup)).sort()).toEqual([client.id, sameCompany.id].sort());
    expect(await clients(otherCsm)).toEqual([otherClient.id]);
    expect(await clients(paster)).toEqual([]);
    expect(await clients(head)).toEqual([]);
    expect(await clients(admin)).toEqual(expect.arrayContaining([client.id, sameCompany.id, otherClient.id]));
    expect((await people(csm)).find((p) => p.id === client.id)?.client).toBe(company);
  });

  it("follows the client to a new CSM; the old chat can be read but not written in", async () => {
    const [before, after] = [await makeUser("CSM"), await makeUser("CSM")];
    const c = await makeClient(before);
    const login = await loginOf(c.id);
    const room = await open(login, before);
    await say(before, room, "Hello");
    expect((await as(login).get(`/api/chat/rooms/${room}`)).body.closed).toBeNull();
    await setCsm({ id: c.id }, { csm_user_id: after.id });
    for (const u of [login, before]) {
      expect((await say(u, room, "Still there?")).status).toBe(409);
      expect((await as(u).get(`/api/chat/rooms/${room}`)).body.closed).toMatch(/no longer/);
      expect(await texts(u, room)).toEqual(["Hello"]);
    }
    expect((await direct(before, login)).status).toBe(404);
    expect((await say(login, await open(login, after), "Hello")).status).toBe(201);
  });

  it("whoever covers the CSM's leave is in on those days only", async () => {
    const cover = await makeUser("CSM");
    expect((await direct(client, cover)).status).toBe(404);
    const day = new Date(`${todayIst()}T00:00:00Z`);
    const next = new Date(day.getTime() + 86_400_000);
    const leave = await prisma.csmLeave.create({ data: { user_id: csm.id, cover_id: cover.id, from_date: next, to_date: next, reason: "x", status: "APPROVED" } });
    expect((await direct(client, cover)).status).toBe(404);
    await prisma.csmLeave.update({ where: { id: leave.id }, data: { from_date: day, to_date: day } });
    const room = await open(cover, client);
    expect((await say(client, room, "Hi")).status).toBe(201);
    expect((await people(cover)).map((p) => p.id)).toContain(client.id);
    await prisma.csmLeave.delete({ where: { id: leave.id } });
    expect((await say(client, room, "Hi again")).status).toBe(409);
  });

  it("a client reaches its CSM in every branch, and each of them the client", async () => {
    const vja = await prisma.branch.findUniqueOrThrow({ where: { code: "VJA" } });
    const there = await prisma.user.update({ where: { id: (await makeUser("CSM")).id }, data: { branch_id: vja.id } });
    const c = await makeClient(csm);
    await setCsm({ id: c.id }, { csm_user_id: there.id }, vja.id);
    const login = await loginOf(c.id);
    expect((await people(login)).map((p) => p.id)).toEqual(expect.arrayContaining([csm.id, there.id]));
    expect((await people(there)).map((p) => p.id)).toContain(login.id);
    const room = await open(there, login);
    expect((await say(there, room, "From Vijayawada")).status).toBe(201);
    expect((await say(login, room, "Hello")).status).toBe(201);
  });

  it("a client with no CSM still reaches the Admins", async () => {
    const login = await loginOf((await makeClient(null)).id);
    const ids = (await people(login)).map((p) => p.id);
    expect(ids).toContain(admin.id);
    expect(ids).not.toContain(csm.id);
    expect((await direct(csm, login)).status).toBe(404);
  });
});

describe("groups", () => {
  it("a CSM adds their client to a group someone else runs, but no staff and no other client", async () => {
    const room = await group(paster, [csm, designer]);
    await say(paster, room, "internal words");
    expect((await add(designer, room, client)).status).toBe(403);
    expect((await add(otherCsm, room, otherClient)).status).toBe(403); // Not in the group.
    expect((await add(csm, room, otherClient)).status).toBe(403);
    expect((await add(csm, room, backup)).status).toBe(403);
    expect((await add(csm, room, client, backup)).status).toBe(403);
    expect((await listed(paster, room)).has_client).toBe(false);
    expect((await add(csm, room, client)).body.added).toBe(1);
    expect((await listed(paster, room)).has_client).toBe(true);
    // Only what is sent from now on, and everyone is told that a client reads along.
    expect(await texts(client, room)).toEqual([]);
    expect((await read(paster, room)).map((m) => m.body)).toContain(`${csm.name} added ${client.name} (Client)`);
    expect((await say(client, room, "Hello all")).status).toBe(201);
    expect((await say(designer, room, "Welcome")).status).toBe(201);
    expect(await texts(client, room)).toEqual(["Hello all", "Welcome"]);
    expect(await prisma.notification.count({ where: { user_id: client.id, link: `chat/${room}` } })).toBe(1);
    // Together in a group is not a way into a private chat.
    expect((await direct(client, designer)).status).toBe(404);
    expect((await direct(designer, client)).status).toBe(404);
  });

  it("the CSM takes the client out again, and the client may leave", async () => {
    const room = await group(paster, [csm, designer]);
    await add(csm, room, client);
    expect((await remove(designer, room, client)).status).toBe(403);
    expect((await remove(client, room, designer)).status).toBe(403);
    expect((await remove(csm, room, designer)).status).toBe(403);
    expect((await remove(csm, room, client)).status).toBe(200);
    expect((await as(client).get(`/api/chat/rooms/${room}/messages`)).status).toBe(403);
    await add(csm, room, client);
    expect((await remove(client, room, client)).status).toBe(200);
    expect(await listed(client, room)).toBeUndefined();
  });

  it("two clients may share a group; neither learns the other's company", async () => {
    const room = await group(csm, [client, designer]);
    expect((await add(admin, room, otherClient)).body.added).toBe(1);
    const seen = (await as(client).get(`/api/chat/rooms/${room}`)).body;
    expect(seen.members.map((m: { id: number }) => m.id)).toEqual(expect.arrayContaining([otherClient.id, designer.id]));
    expect(seen).toMatchObject({ can_manage: false, has_client: true });
    const theirs = (await prisma.client.findFirstOrThrow({ where: { id: otherClient.client_id! } })).name;
    const everything = JSON.stringify([seen, await read(client, room), (await as(client).get("/api/chat/rooms")).body, await people(client)]);
    expect(everything).not.toContain(theirs);
    expect(everything).not.toContain("extra_roles");
    expect(JSON.stringify((await as(csm).get(`/api/chat/rooms/${room}`)).body)).toContain(theirs);
  });

  it("a new group with a client says so to the Admin who approves it", async () => {
    const r = await as(csm).post("/api/chat/groups").send({ name: uniq("With client "), member_ids: [client.id, designer.id, otherClient.id] });
    const waiting = (await as(admin).get("/api/chat/groups")).body.groups.find((g: { id: number }) => g.id === r.body.id);
    expect(waiting.members.map((m: { id: number }) => m.id).sort()).toEqual([csm.id, client.id, designer.id].sort()); // Not another CSM's client.
    expect(waiting.members.find((m: { id: number }) => m.id === client.id).client).toBe(company);
    expect((await prisma.notification.findFirstOrThrow({ where: { user_id: admin.id, link: `chat-groups/${r.body.id}` } })).body).toContain("1 of them from a client");
  });

  it("a client runs nothing and forwards nothing", async () => {
    const room = await group(csm, [client]);
    const m = (await say(csm, room, "Plan")).body.id;
    const c = as(client);
    expect((await c.post("/api/chat/groups").send({ name: "Mine", member_ids: [csm.id] })).status).toBe(403);
    expect((await c.get("/api/chat/groups")).status).toBe(403);
    expect((await c.put(`/api/chat/groups/${room}`).send({ name: "Mine" })).status).toBe(403);
    expect((await c.put(`/api/chat/groups/${room}/owner`).send({ user_id: client.id })).status).toBe(403);
    expect((await c.delete(`/api/chat/groups/${room}`)).status).toBe(403);
    expect((await add(client, room, sameCompany)).status).toBe(403);
    expect((await c.post(`/api/chat/groups/${room}/photo`).set("Content-Type", "application/octet-stream").send(Buffer.from("x"))).status).toBe(403);
    expect((await c.post(`/api/chat/rooms/${room}/pin`).send({ message_id: m })).status).toBe(403);
    expect((await c.post(`/api/chat/rooms/${room}/messages/${m}/forward`).send({ people: [csm.id], rooms: [], key: uniq("forward-") })).status).toBe(403);
    expect((await as(csm).put(`/api/chat/groups/${room}/owner`).send({ user_id: client.id })).status).toBe(400);
  });
});

it("a client replies, reacts, tags, edits and deletes its own, and sends a voice message", async () => {
  const room = await group(csm, [client, designer]);
  const m = (await say(csm, room, "Which size?")).body.id;
  const at = `/api/chat/rooms/${room}/messages`;
  expect((await as(client).post(`${at}/${m}/react`).send({ emoji: "👍" })).status).toBe(200);
  const sent = await as(client).post(at).send({ body: `10x4 @${designer.name}`, key: uniq("key-long-"), reply_to: m });
  expect(sent.body).toMatchObject({ reply: { id: m }, tags: [`@${designer.name}`] });
  // The alert goes out after the answer to the sender.
  await expect.poll(() => prisma.notification.count({ where: { user_id: designer.id, link: `chat/${room}/${sent.body.id}` } })).toBe(1);
  expect((await as(client).post(`${at}/${sent.body.id}/edit`).send({ body: "12x4" })).body.edited).toBe(true);
  expect((await as(client).get(`${at}/${sent.body.id}/info`)).status).toBe(200);
  expect((await as(client).post(`${at}/${m}/edit`).send({ body: "mine now" })).status).toBe(403);
  expect((await as(client).post(`${at}/${sent.body.id}/delete`).send({})).status).toBe(200);
  const recording = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(100, 7)]);
  const voice = await as(client).post(`/api/chat/rooms/${room}/voice?seconds=5&key=${uniq("voice-key-")}`).set("Content-Type", "application/octet-stream").send(recording);
  expect(voice.status).toBe(201);
  expect((await as(csm).get(`${at}/${voice.body.id}/voice`)).status).toBe(200);
});

it("an order number opens only the client's own order", async () => {
  const make = (client_id: number | null) => prisma.order.create({ data: { order_no: uniq("ORD").toUpperCase(), client_name: "x", creator_name: csm.name, created_by: csm.id, client_id } });
  const [own, theirs, nobody] = [await make(companyId), await make(otherClient.client_id), await make(null)];
  const look = async (u: U, no: string) => (await as(u).get(`/api/chat/orders/${no}`)).status;
  expect([await look(client, own.order_no), await look(client, theirs.order_no), await look(client, nobody.order_no)]).toEqual([200, 404, 404]);
  expect(await look(csm, theirs.order_no)).toBe(200);
});

it("the rest of the staff side stays closed to a client", async () => {
  for (const url of ["/api/users", `/api/users/${csm.id}`, "/api/orders", "/api/clients", "/api/holidays"]) expect((await as(client).get(url)).status, url).toBe(403);
  expect((await as(client).post(`/api/users/${csm.id}/photo`).send({})).status).toBe(403);
});
