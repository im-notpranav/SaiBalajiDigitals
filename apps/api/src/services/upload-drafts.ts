import type { Prisma, UploadDraft, UploadDraftKind, UploadDraftStatus } from "@prisma/client";
import type { Request, Response } from "express";
import * as xlsx from "xlsx";
import { prisma } from "../utils/prisma";
import { rolesOf } from "../utils/roles";
import { checkMasterNames, namesOfOrder, type MasterKind, type MasterName, type OrderNames } from "../utils/lookups";
import { nameKey as looseKey } from "../utils/master-names";
import { createBulkOrders } from "../controllers/import.controller";
import { createOrder } from "../controllers/orders.controller";
import { importRateCards } from "../controllers/rate-cards.controller";
import { notifyUser } from "./notifications.service";

/**
 * Drafts (owner, 2026-12-22): an order or a rate card that names a client, location or line item
 * still waiting for the admin is kept, so nobody uploads the sheet again. One client's whole order
 * is one draft. Every decision in the Master Library calls `refreshDrafts`:
 *  - an approved name is put in, with the admin's spelling;
 *  - a rejected one stays with its reason until the CSM picks another;
 *  - with nothing left in the way the draft is created by itself, or waits for the CSM's press.
 */

export type DraftPayload =
  /** One client's order from the sheet, as the bulk upload posts it. */
  | { source: "sheet"; order: OrderNames & Record<string, unknown> }
  /** The New Order form, as it posts it. */
  | { source: "form"; order: OrderNames & Record<string, unknown> }
  /** One client's rows of a rate card sheet, under its headings. */
  | { source: "rates"; client_col: number; media_col: number; rows: unknown[][] };

export interface Gap extends MasterName {
  /** NEW: nobody asked the admin yet. ASKED: waits for the admin. REJECTED: another name is needed. */
  state: "NEW" | "ASKED" | "REJECTED";
  reason?: string | null;
}

const OPEN: UploadDraftStatus[] = ["WAITING", "NEEDS_FIX", "READY"];
const LINK = "drafts";
const same = (a: unknown, b: string) => String(a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

export function namesIn(p: DraftPayload): MasterName[] {
  if (p.source !== "rates") return namesOfOrder(p.order);
  return p.rows.slice(1).flatMap((r) => [
    { kind: "CLIENT" as const, name: String(r[p.client_col] ?? "").trim() },
    { kind: "MEDIA" as const, name: String(r[p.media_col] ?? "").trim() },
  ]);
}

/** The payload with one name put in place of another, everywhere it stands. */
export function withName(p: DraftPayload, kind: MasterKind, from: string, to: string): DraftPayload {
  if (p.source === "rates") {
    const col = kind === "CLIENT" ? p.client_col : kind === "MEDIA" ? p.media_col : -1;
    return { ...p, rows: p.rows.map((r, i) => (i === 0 || col < 0 ? r : r.map((v, c) => (c === col && same(v, from) ? to : v)))) };
  }
  const o = p.order;
  return {
    ...p,
    order: {
      ...o,
      client_name: kind === "CLIENT" && same(o.client_name, from) ? to : o.client_name,
      stores: o.stores.map((s) => ({
        ...s,
        location: kind === "LOCATION" && same(s.location, from) ? to : s.location,
        items: s.items.map((i) => (kind === "MEDIA" && same(i.media, from) ? { ...i, media: to } : i)),
      })),
    },
  };
}

const activeNames = (kind: MasterKind): Promise<{ name: string }[]> => {
  const q = { where: { is_active: true }, select: { name: true } };
  return kind === "CLIENT" ? prisma.client.findMany(q) : kind === "MEDIA" ? prisma.media.findMany(q) : prisma.area.findMany(q);
};

/** Puts in every name decided since, and says what is still in the way. */
export async function sizeUp(payload: DraftPayload): Promise<{ payload: DraftPayload; gaps: Gap[] }> {
  const { missing } = await checkMasterNames(prisma, namesIn(payload));
  if (!missing.length) return { payload, gaps: [] };
  const kinds = [...new Set(missing.map((m) => m.kind))];
  const [lists, requests] = await Promise.all([
    Promise.all(kinds.map(async (k) => [k, await activeNames(k)] as const)),
    prisma.masterNameRequest.findMany({
      where: { kind: { in: kinds } },
      select: { kind: true, name: true, status: true, final_name: true, reject_reason: true },
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
    }),
  ]);
  const active = new Map(lists.map(([k, rows]) => [k, rows.map((r) => r.name)]));
  const gaps: Gap[] = [];
  for (const m of missing) {
    const key = looseKey(m.name);
    const names = active.get(m.kind)!;
    const asked = key ? requests.find((r) => r.kind === m.kind && looseKey(r.name) === key) : undefined;
    // The same name but for spaces and points, or the admin's spelling of the one asked for.
    const found =
      (asked?.status === "APPROVED" && asked.final_name && names.find((n) => same(n, asked.final_name!))) || (key && names.find((n) => looseKey(n) === key));
    if (found) payload = withName(payload, m.kind, m.name, found);
    else if (asked?.status === "PENDING") gaps.push({ ...m, state: "ASKED" });
    else if (asked?.status === "REJECTED") gaps.push({ ...m, state: "REJECTED", reason: asked.reject_reason });
    else gaps.push({ ...m, state: "NEW" });
  }
  return { payload, gaps };
}

const statusOf = (gaps: Gap[]): UploadDraftStatus => (!gaps.length ? "READY" : gaps.some((g) => g.state === "REJECTED") ? "NEEDS_FIX" : "WAITING");
const titleOf = (p: DraftPayload) => (p.source === "rates" ? String(p.rows[1]?.[p.client_col] ?? "") : p.order.client_name).trim().slice(0, 200);
const asJson = (v: unknown) => v as Prisma.InputJsonValue;
const whatOf = (kind: UploadDraftKind) => (kind === "ORDER" ? "order" : "rate card");

export async function addDraft(d: { kind: UploadDraftKind; payload: DraftPayload; owner_id: number; owner_role: string; auto_create: boolean; file_name?: string | null }): Promise<UploadDraft> {
  // The same sheet sent twice keeps one draft, so it cannot become two orders.
  const twin = await prisma.uploadDraft.findFirst({ where: { owner_id: d.owner_id, kind: d.kind, status: { in: OPEN }, original: { equals: asJson(d.payload) } } });
  if (twin) return prisma.uploadDraft.update({ where: { id: twin.id }, data: { auto_create: d.auto_create } });
  const { payload, gaps } = await sizeUp(d.payload);
  const row = await prisma.uploadDraft.create({
    data: {
      kind: d.kind,
      status: statusOf(gaps),
      title: titleOf(payload),
      payload: asJson(payload),
      original: asJson(d.payload),
      missing: asJson(gaps),
      auto_create: d.auto_create,
      owner_id: d.owner_id,
      owner_role: d.owner_role,
      file_name: d.file_name?.slice(0, 200) ?? null,
    },
  });
  // The last name may have been approved while the sheet was being checked.
  if (row.status === "READY" && row.auto_create) await createFromDraft(row.id);
  return prisma.uploadDraft.findUniqueOrThrow({ where: { id: row.id } });
}

/** Runs a save exactly as the page would, with every check it makes, and hands back its answer. */
function send(handler: (req: Request, res: Response) => Promise<unknown>, user: Request["user"], body: unknown): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const res = {
      status(code: number) {
        status = code;
        return res;
      },
      json(out: unknown) {
        resolve({ status, body: out });
        return res;
      },
    };
    handler({ user, body, query: {}, params: {}, headers: {} } as unknown as Request, res as unknown as Response).catch(reject);
  });
}

/** After this long a create that never answered (the server stopped) may be tried again. */
const CLAIM_MS = 5 * 60_000;

/**
 * Creates the draft's order or rate card as its owner. Refusals (the client is on hold, it is
 * another CSM's) stay on the draft as its problem, for the CSM to press Create again later.
 */
export async function createFromDraft(id: number, lowRateReason?: string, transport?: { km: number; rate: number }): Promise<{ status: number; body: any }> {
  const claimed = await prisma.uploadDraft.updateMany({
    where: { id, status: "READY", OR: [{ creating_at: null }, { creating_at: { lt: new Date(Date.now() - CLAIM_MS) } }] },
    data: { creating_at: new Date() },
  });
  if (!claimed.count) return { status: 409, body: { message: "This draft is not ready, or it was already created." } };
  const draft = await prisma.uploadDraft.findUniqueOrThrow({ where: { id }, include: { owner: true } });
  const { owner } = draft;
  const p = draft.payload as unknown as DraftPayload;
  let result: { status: number; body: any };
  try {
    if (!owner.is_active) result = { status: 409, body: { message: `${owner.name} is no longer active.` } };
    else {
      const role = draft.owner_role;
      const roles = rolesOf(owner);
      const user = { id: owner.id, username: owner.username, name: owner.name, role: roles.includes(role as never) ? role : owner.role, main_role: owner.role, roles, is_super_admin: owner.is_super_admin } as Request["user"];
      if (p.source === "sheet") result = await send(createBulkOrders, user, { orders: [p.order], low_rate_reason: lowRateReason, transport });
      else if (p.source === "form") result = await send(createOrder, user, { ...p.order, ...(lowRateReason && { low_rate_reason: lowRateReason }), ...(transport && { transport }) });
      else {
        const book = xlsx.utils.book_new();
        xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(p.rows as any[][]), "Rates");
        result = await send(importRateCards, user, xlsx.write(book, { type: "buffer", bookType: "xlsx" }));
      }
    }
  } catch (err) {
    console.error("createFromDraft", err);
    result = { status: 500, body: { message: "Could not create it. Try again." } };
  }
  if (result.status >= 300) {
    const why = [result.body?.message, result.body?.errors?.[0]?.message].filter(Boolean).join(" ");
    await prisma.uploadDraft.update({ where: { id }, data: { creating_at: null, problem: (why || "Could not create it.").slice(0, 500) } });
    return result;
  }
  const orderId: number | null = p.source === "rates" ? null : (result.body?.orders?.[0]?.id ?? result.body?.id ?? result.body?.order?.id ?? null);
  await prisma.uploadDraft.update({ where: { id }, data: { status: "CREATED", creating_at: null, problem: null, order_id: orderId } });
  return result;
}

/** Looks at one open draft again after a decision; tells its CSM when something changed for them. */
async function refreshOne(draft: UploadDraft) {
  const { payload, gaps } = await sizeUp(draft.payload as unknown as DraftPayload);
  const status = statusOf(gaps);
  const before = draft.missing as unknown as Gap[];
  const rejectedNow = gaps.filter((g) => g.state === "REJECTED" && !before.some((b) => b.kind === g.kind && same(b.name, g.name) && b.state === "REJECTED"));
  const { count } = await prisma.uploadDraft.updateMany({
    // Left alone if the CSM changed it meanwhile: their change looks at it again itself.
    where: { id: draft.id, status: draft.status, updated_at: draft.updated_at },
    data: { status, title: titleOf(payload), payload: asJson(payload), missing: asJson(gaps) },
  });
  if (!count) return;
  const what = whatOf(draft.kind);
  const tell = (title: string, body: string, kind: string, orderId?: number | null) => notifyUser(draft.owner_id, title, body, kind, orderId ?? null, orderId ? null : `${LINK}/${draft.id}`).catch(() => {});
  if (rejectedNow.length) {
    await tell(`Draft ${what} needs a change`, `${titleOf(payload)}: ${rejectedNow.map((g) => `"${g.name}" was not added${g.reason ? ` (${g.reason})` : ""}`).join(", ")}. Pick another name in the draft.`, "warning");
  }
  if (status !== "READY" || draft.status === "READY") return;
  if (!draft.auto_create) return void (await tell(`Draft ${what} is ready`, `${titleOf(payload)}: every name is approved. Open the draft and press Create.`, "success"));
  const made = await createFromDraft(draft.id);
  if (made.status >= 300) return void (await tell(`Draft ${what} could not be created`, `${titleOf(payload)}: ${made.body?.message ?? "Open the draft and press Create."}`, "warning"));
  const now = await prisma.uploadDraft.findUniqueOrThrow({ where: { id: draft.id }, include: { order: { select: { order_no: true } } } });
  if (now.order) await tell(`Order ${now.order.order_no} created from your draft`, `Client: ${titleOf(payload)}. Every name was approved.`, "success", now.order_id);
  else await tell("Rate card created from your draft", `${titleOf(payload)}: every name was approved.`, "success");
}

let chain: Promise<unknown> = Promise.resolve();

/** Looks at every open draft again, one after another. Never throws: the decision itself stands. */
export function refreshDrafts(where: Prisma.UploadDraftWhereInput = {}): Promise<void> {
  const run = chain.then(async () => {
    const drafts = await prisma.uploadDraft.findMany({ where: { AND: [where, { status: { in: ["WAITING", "NEEDS_FIX"] } }] }, orderBy: { id: "asc" } });
    for (const d of drafts) await refreshOne(d).catch((err) => console.error(`refreshDrafts ${d.id}`, err));
  });
  chain = run.catch((err) => console.error("refreshDrafts", err));
  return chain as Promise<void>;
}
