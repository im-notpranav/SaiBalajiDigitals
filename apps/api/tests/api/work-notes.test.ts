import { it, expect } from "vitest";
import { as, makeUser } from "./helpers";
const url = "/api/notes";
it("protects private notes, permissions, versions and personal reminders", async () => {
  const writer = await makeUser("CSM"),
    reader = await makeUser("OPERATIONS_HEAD"),
    admin = await makeUser("ADMIN");
  const list = async (u: typeof writer) => (await as(u).get(url).expect(200)).body.notes;
  const save = (u: typeof writer, data: object) => as(u).post(url).send(data);
  const note = {
    title: "Visit",
    body: "",
    items: [{ text: "Call", done: false }],
    colour: "Mint",
    orderRef: "",
    pinned: false,
    archived: false,
    trashed: false,
    reminder: null,
    shares: [],
  };
  await save(writer, note).expect(201);
  expect(await list(admin)).toHaveLength(0);
  const [first] = await list(writer);
  await save(admin, first).expect(404);
  await save(writer, { ...first, shares: [{ userId: reader.id, edit: false }] }).expect(200);
  const [shared] = await list(reader);
  await save(reader, { ...shared, title: "Denied" }).expect(403);
  await save(reader, { ...shared, reminder: new Date(0).toISOString() }).expect(200);
  expect((await as(reader).get(url + "?due=1")).body.due).toBe(1);
  const [own] = await list(writer);
  expect(own.reminder).toBeNull();
  await save(writer, { ...own, shares: [{ userId: reader.id, edit: true }] }).expect(200);
  const [editable] = await list(reader);
  expect(editable.reminder).toBeTruthy();
  await save(reader, { ...editable, title: "Updated" }).expect(200);
  await save(reader, editable).expect(409);
  await save(writer, { ...(await list(writer))[0], trashed: true }).expect(200);
  expect(await list(reader)).toHaveLength(0);
  await save(writer, { ...(await list(writer))[0], trashed: false, shares: [] }).expect(200);
  expect(await list(reader)).toHaveLength(0);
});
