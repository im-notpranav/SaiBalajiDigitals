import { expect, it } from "vitest";
import { as, makeUser, prisma } from "./helpers";

/** A trash button on every note: to the trash and back, out of one's own list, and for good (owner, 2027-01-01). */

type U = Awaited<ReturnType<typeof makeUser>>;
const url = "/api/notes";
const blank = { title: "Visit", body: "", items: [{ text: "Call", done: false }], colour: "Honey", orderRef: "", pinned: false, archived: false, trashed: false, reminder: null, shares: [] as object[] };
const list = async (u: U) => (await as(u).get(url).expect(200)).body.notes as { id: number; version: number; trashed: boolean; title: string }[];
const make = async (u: U, over: object = {}) => {
  await as(u).post(url).send({ ...blank, ...over }).expect(201);
  return (await list(u))[0]!;
};
const trash = (u: U, id: number, trashed = true) => as(u).post(`${url}/${id}/trash`).send({ trashed });
const leave = (u: U, id: number) => as(u).post(`${url}/${id}/leave`).send({});
const drop = (u: U, id: number) => as(u).delete(`${url}/${id}`);

it("the writer moves it to the trash, takes it back, and deletes it for good only from there", async () => {
  const u = await makeUser("PASTER");
  const n = await make(u);
  expect((await drop(u, n.id)).status).toBe(409);
  expect((await trash(u, n.id)).status).toBe(200);
  const [gone] = await list(u);
  expect(gone).toMatchObject({ trashed: true, version: n.version + 1 });
  // Twice is the same as once.
  await trash(u, n.id).expect(200);
  expect((await list(u))[0]!.version).toBe(n.version + 1);
  // An open copy from before does not save over it.
  await as(u).post(url).send(n).expect(409);
  await trash(u, n.id, false).expect(200);
  expect((await list(u))[0]).toMatchObject({ trashed: false, title: "Visit" });
  await trash(u, n.id).expect(200);
  await drop(u, n.id).expect(200);
  expect(await list(u)).toEqual([]);
  expect(await prisma.workNote.count({ where: { id: n.id } })).toBe(0);
  await drop(u, n.id).expect(404);
});

it("someone it is shared with cannot trash or delete it, but can take it out of their own list", async () => {
  const [writer, viewer, editor, stranger] = [await makeUser("CSM"), await makeUser("DRIVER"), await makeUser("DESIGNER"), await makeUser("ADMIN", { is_super_admin: true })];
  const n = await make(writer, { shares: [{ userId: viewer.id, edit: false }, { userId: editor.id, edit: true }] });
  for (const u of [viewer, editor]) {
    const no = await trash(u, n.id);
    expect(no.status).toBe(403);
    expect(no.body.message).toContain(writer.name);
    expect((await drop(u, n.id)).status).toBe(403);
  }
  for (const r of [await trash(stranger, n.id), await leave(stranger, n.id), await drop(stranger, n.id)]) expect(r.status).toBe(404);
  await leave(viewer, n.id).expect(200);
  expect(await list(viewer)).toEqual([]);
  for (const u of [writer, editor]) expect(await list(u)).toMatchObject([{ id: n.id, trashed: false }]);
  // A copy the writer had open from before still lists them, and does not bring it back.
  await as(writer).post(url).send(n).expect(409);
  expect(await list(viewer)).toEqual([]);
  expect((await leave(viewer, n.id)).status).toBe(404);
  expect((await leave(writer, n.id)).status).toBe(409);
  // In the trash it is nobody's but the writer's.
  await trash(writer, n.id).expect(200);
  expect(await list(editor)).toEqual([]);
  for (const r of [await trash(editor, n.id, false), await leave(editor, n.id), await drop(editor, n.id)]) expect(r.status).toBe(404);
  await trash(writer, n.id, false).expect(200);
  expect(await list(editor)).toHaveLength(1);
});

it("the Operations Head, who changes nothing else, looks after their own notes; a client has none", async () => {
  const [head, client] = [await makeUser("OPERATIONS_HEAD"), await makeUser("CLIENT")];
  const n = await make(head);
  await trash(head, n.id).expect(200);
  await drop(head, n.id).expect(200);
  for (const r of [await as(client).get(url), await trash(client, n.id), await drop(client, n.id)]) expect(r.status).toBe(403);
  for (const id of ["0x1", "abc", "99999999999999"]) expect((await as(head).post(`${url}/${id}/trash`).send({ trashed: true })).status).toBeGreaterThanOrEqual(400);
  expect((await as(head).post(`${url}/1/trash`).send({})).status).toBe(400);
});
