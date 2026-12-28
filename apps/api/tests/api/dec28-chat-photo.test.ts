import { beforeAll, describe, expect, it } from "vitest";
import { objectStore } from "../../src/utils/object-store";
import { as, makeUser, prisma, uniq } from "./helpers";

/** A chat group's picture, set by its owner or the Admin (2026-12-28). */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, owner: U, member: U, outsider: U;
let id: number;

const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(uniq("group-photo-"))]);
const upload = (u: U, data: Buffer, room = id) => as(u).post(`/api/chat/groups/${room}/photo`).set("Content-Type", "application/octet-stream").send(data);
const keyOf = async () => (await prisma.chatRoom.findUniqueOrThrow({ where: { id } })).photo_key;
const listed = async (u: U) => (await as(u).get("/api/chat/rooms")).body.rooms.find((r: any) => r.id === id);

beforeAll(async () => {
  [admin, owner, member, outsider] = [await makeUser("ADMIN"), await makeUser("CSM"), await makeUser("DRIVER"), await makeUser("PASTER")];
  id = (await as(owner).post("/api/chat/groups").send({ name: uniq("Group "), member_ids: [member.id] })).body.id;
  await as(admin).post(`/api/chat/groups/${id}/approve`).send({});
});

describe("a group's photo", () => {
  it("is set by the owner and seen by the members", async () => {
    const data = jpeg();
    const r = await upload(owner, data);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await listed(member)).photo_url).toBe(r.body.photo_url);
    expect((await as(member).get(`/api/chat/rooms/${id}`)).body.photo_url).toBe(r.body.photo_url);
    const got = await as(member).get(`/api${r.body.photo_url}`);
    expect(got.status).toBe(200);
    expect(got.headers["content-type"]).toBe("image/jpeg");
    expect(got.body.equals(data)).toBe(true);
    expect((await as(admin).get(`/api${r.body.photo_url}`)).status).toBe(200);
    expect((await as(outsider).get(`/api${r.body.photo_url}`)).status).toBe(403);
  });

  it("is not changed by a member or an outsider", async () => {
    const before = await keyOf();
    for (const u of [member, outsider]) {
      expect((await upload(u, jpeg())).status).toBe(403);
      expect((await as(u).delete(`/api/chat/groups/${id}/photo`)).status).toBe(403);
    }
    expect(await keyOf()).toBe(before);
  });

  it("must be a picture", async () => {
    expect((await upload(owner, Buffer.from("%PDF-1.7 not a picture"))).status).toBe(415);
  });

  it("a new one replaces the old file, also from the Admin", async () => {
    const old = (await keyOf())!;
    expect((await upload(admin, jpeg())).status).toBe(200);
    expect(await keyOf()).not.toBe(old);
    expect(await objectStore!.get(old)).toBeNull();
  });

  it("goes when it is removed, and with the group", async () => {
    const first = (await keyOf())!;
    expect((await as(owner).delete(`/api/chat/groups/${id}/photo`)).status).toBe(200);
    expect((await listed(owner)).photo_url).toBeNull();
    expect(await objectStore!.get(first)).toBeNull();
    await upload(owner, jpeg());
    const second = (await keyOf())!;
    expect((await as(owner).delete(`/api/chat/groups/${id}`)).status).toBe(200);
    expect(await objectStore!.get(second)).toBeNull();
  });
});
