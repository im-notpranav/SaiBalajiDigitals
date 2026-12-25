import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { ORDER_TEMPLATE_HEADER } from "../../src/utils/order-template";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

/**
 * "Fix this" (2026-12-25): every upload takes its valid rows, says which cells of the others are
 * wrong, and is not submitted until they are right. An unfinished sheet waits in Drafts.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, csm: U, other: U;
let clean: string, dirty: string, media: string, place: string;

beforeAll(async () => {
  owner = await makeUser("ADMIN", { is_super_admin: true });
  [csm, other] = [await makeUser("CSM"), await makeUser("CSM")];
  await prisma.orderSequence.upsert({ where: { id: 1 }, update: {}, create: { id: 1, year_code: "26", last_number: 12 } });
  [clean, dirty, media, place] = [uniq("Clean Client "), uniq("Dirty Client "), uniq("Fix Media "), uniq("Fix Place ")];
  await addMasters({ clients: [clean, dirty], media: [media], locations: [place] });
  await prisma.client.updateMany({ where: { name: { in: [clean, dirty] } }, data: { csm_user_id: csm.id } });
});

const book = (rows: unknown[][], name = "Sheet1") => {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(rows), name);
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
};
const send = (u: U, url: string, file: Buffer) => as(u).post(url).set("Content-Type", "application/octet-stream").send(file);

describe("uploads with wrong rows", () => {
  const HEAD = [...ORDER_TEMPLATE_HEADER] as string[];
  const line = (client: string, over: Record<string, unknown> = {}) => {
    const v: Record<string, unknown> = {
      Date: "01/12/2026", "Client Name": client, Location: place, "Store Name": "Main", Media: media,
      "Size (W) Inches": 12, "Size (H) Inches": 12, Qty: 2, Rate: 50, ...over,
    };
    return HEAD.map((h) => v[h] ?? "");
  };

  it("bulk orders: only the client with a wrong row is held back, with the cell named", async () => {
    const res = await send(csm, "/api/orders/bulk/preview?partial=1", book([HEAD, line(clean), line(dirty), line(dirty, { Qty: 0 })]));
    expect(res.status).toBe(200);
    expect(res.body.orders.map((o: any) => o.client_name)).toEqual([clean]);
    expect(res.body).toMatchObject({ wrong_rows: 1, blocked_clients: [dirty], blocks_all: false, header_row: 1 });
    expect(res.body.errors[0]).toMatchObject({ row: 4, col: HEAD.indexOf("Qty") });
  });

  it("bulk orders: a blank row between others does not shift the numbers, and a row with no client holds back all", async () => {
    const res = await send(csm, "/api/orders/bulk/preview?partial=1", book([HEAD, line(clean), HEAD.map(() => ""), line("")]));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ orders: [], blocks_all: true, wrong_rows: 1 });
    expect(res.body.errors[0].row).toBe(4);
  });

  it("rate cards: the clean client's rates are saved, the other's are not", async () => {
    const file = book([["Client", "Line item", "Rate"], [clean, media, 55], [dirty, media, 60], [dirty, media, "abc"]]);
    const res = await send(csm, "/api/rate-cards/import?partial=1", file);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ wrong_rows: 1, blocked_clients: [dirty], blocks_all: false });
    expect(res.body.errors[0].row).toBe(4);
    const saved = async (name: string) => prisma.rateCard.count({ where: { client: { name } } });
    expect(await saved(clean)).toBe(1);
    expect(await saved(dirty)).toBe(0);
  });

  it("quotation lines: a sheet with only wrong rows comes back with its cells", async () => {
    const res = await send(csm, "/api/quotations/import-lines", book([
      ["Store Name", "Area Name", "Description", "Size (W) Inches", "Size (H) Inches", "Qty", "Rate"],
      ["Bad row", "Warangal", "Flex", 0, 48, 1, 10],
    ]));
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual([]);
    expect(res.body.errors).toEqual([expect.objectContaining({ row: 2, col: 3 })]);
  });

  it("client logins: checked first, and none is created while one is wrong", async () => {
    const id = (await prisma.client.findUniqueOrThrow({ where: { name: clean } })).id;
    const [good, bad] = [uniq("PORTAL").toUpperCase(), uniq("PORTALB").toUpperCase()];
    const file = book([["Client ID", "Client", "Name", "Username", "Password"], [id, clean, "Ravi", good, "Secret#1234"], [99999999, "", "Teja", bad, "Secret#1234"]]);
    const look = await send(owner, "/api/client-portal/import?preview=1", file);
    expect(look.status).toBe(200);
    expect(look.body).toMatchObject({ count: 1, wrong_rows: 1, errors: [{ row: 3, col: 0 }] });
    expect((await send(owner, "/api/client-portal/import", file)).status).toBe(400);
    expect(await prisma.user.count({ where: { username: { in: [good, bad] } } })).toBe(0);
  });

  it("master library: nothing is saved while a row is wrong", async () => {
    const name = uniq("Master Client ");
    const file = book([["S.No", "Client Official Registered Name", "Short Name"], [1, name, ""], [2, "", "NoName"]], "OMS Clients Data");
    const look = await send(owner, "/api/master-library/import/preview", file);
    const sheet = look.body.sheets.find((s: any) => s.kind === "CLIENT");
    expect(sheet).toMatchObject({ add: 1, error_count: 1, tab: "OMS Clients Data", header_row: 1 });
    expect((await send(owner, "/api/master-library/import", file)).status).toBe(400);
    expect(await prisma.client.count({ where: { name } })).toBe(0);
  });
});

describe("unfinished uploads in Drafts", () => {
  const body = (rows: unknown[][], over = {}) => ({
    kind: "ORDERS", file_name: "a.xlsx", path: "/employee/orders", wrong_count: 1, data: { sheets: [{ name: "Sheet1", rows }] }, ...over,
  });

  it("only its uploader sees, changes or deletes it", async () => {
    const made = await as(csm).post("/api/upload-fixes").send(body([["Client Name"], [dirty]]));
    expect(made.status).toBe(201);
    const url = `/api/upload-fixes/${made.body.fix.id}`;
    expect((await as(other).get("/api/upload-fixes")).body.fixes).toEqual([]);
    expect((await as(other).get(url)).status).toBe(404);
    expect((await as(owner).get(url)).status).toBe(404);
    expect((await as(other).put(url).send({ wrong_count: 0, data: { sheets: [] } })).status).toBe(404);
    await as(other).delete(url);

    expect((await as(csm).put(url).send({ wrong_count: 2, data: { sheets: [{ name: "Sheet1", rows: [["Client Name"], [clean]] }] } })).status).toBe(200);
    const got = await as(csm).get(url);
    expect(got.body.fix).toMatchObject({ wrong_count: 2, data: { sheets: [{ rows: [["Client Name"], [clean]] }] } });
    expect((await as(csm).delete(url)).status).toBe(200);
    expect((await as(csm).get(url)).status).toBe(404);
  });

  it("keeps no passwords, takes no outside page, and is for the CSM and Admin", async () => {
    const made = await as(owner).post("/api/upload-fixes").send(
      body([["User Name", "Password"], ["RAVI", "Secret#123"]], { kind: "STAFF", path: "/admin/users" }),
    );
    expect(made.status).toBe(201);
    const row = await prisma.uploadFix.findUniqueOrThrow({ where: { id: made.body.fix.id } });
    expect(JSON.stringify(row.data)).not.toContain("Secret#123");
    expect(row.data).toMatchObject({ passwords_removed: true });
    expect((await as(csm).post("/api/upload-fixes").send(body([["x"]], { path: "https://example.com" }))).status).toBe(400);
    expect((await as(await makeUser("PRODUCTION")).get("/api/upload-fixes")).status).toBe(403);
  });
});
