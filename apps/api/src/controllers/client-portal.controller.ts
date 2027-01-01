import { isWarrantyRedo, redoSelect, STORE_LINE, storeLines } from "../utils/redo";
import { withoutLeaveNote } from "../services/day-sheet";
import { NOT_CANCELLED, OPEN_STATUSES } from "../utils/order-status";
import { todayIst } from "../utils/report-range";
import { writeBook } from "../utils/title-book";
import type { RowProblem } from "../utils/upload-problems";
import * as xlsx from "xlsx";
import type { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { PASSWORD_HASH_ROUNDS } from "../utils/passwords";
import { isFinished, readPhoto } from "../services/client-order";
import { orderStatus } from "../services/client-order-status";
import { notifyRole, notifyUser } from "../services/notifications.service";
import { leadOverseers } from "../utils/leads";
import { readShot } from "../utils/recce";
import { clientOf, csmFor, moneySummary } from "./client-billing.controller";
import { sendJpeg } from "./job-photos.controller";

/**
 * The client dashboard (owner, 2026-12-16). A CLIENT login is linked to one client and sees only
 * that client's orders: stores, lines and where each line is, and from 2026-12-31 the order's value.
 * No rates, line amounts or staff names; their own bills are in client-billing.controller.ts.
 * auth.middleware.ts refuses a CLIENT every other route, so nothing else can leak.
 *
 * The Admin makes and manages the logins here too (the /logins routes).
 */

const fail = (res: Response, status: number, message: string) => res.status(status).json({ message });
const serverError = (res: Response, where: string, err: unknown) => {
  console.error(`[client-portal] ${where}:`, err);
  return fail(res, 500, "Something went wrong. Please try again.");
};


/** Where a line is, in the client's words. */
function lineStage(i: { started_at: Date | null; production_completed: boolean }, installedAt: Date | null) {
  if (installedAt) return "Installed";
  if (i.production_completed) return "Printed, to be fitted";
  if (i.started_at) return "Printing";
  return "Received";
}

export function orderStage({ status, cancelled_at, stores }: { status: string; cancelled_at: Date | null; stores: { installed_at: Date | null }[] }) {
  if (cancelled_at) return "Cancelled";
  if (status !== "Active" && status !== "Pending") return status === "Installed" ? "Installed" : "Completed";
  const done = stores.filter((s) => s.installed_at).length;
  if (stores.length && done === stores.length) return "Installed";
  return done ? `In progress (${done} of ${stores.length} stores fitted)` : "In progress";
}

const ORDER = {
  id: true,
  order_no: true,
  date: true,
  po_number: true,
  status: true,
  cancelled_at: true,
  work_details: true,
  // Our news and their rating (owner, 2026-12-30). No staff name goes with either.
  clientUpdates: { orderBy: { id: "desc" as const }, select: { id: true, body: true, created_at: true } },
  feedback: { select: { rating: true, comment: true, updated_at: true, reply: true, replied_at: true } },
  // Photos only once the CSM has shown them.
  jobPhotos: { where: { state: "SHOWN" as const }, orderBy: { id: "asc" as const }, select: { id: true, order_store_id: true, kind: true } },
  recces: { where: { client_shown_at: { not: null }, purged_at: null }, orderBy: { id: "asc" as const }, select: { id: true, store_name: true, shots: { orderBy: { id: "asc" as const }, select: { id: true, kind: true } } } },
  stores: {
    orderBy: { s_no: "asc" as const },
    select: {
      id: true,
      s_no: true,
      store_name: true,
      location: true,
      po_number: true,
      installed_at: true,
      items: {
        orderBy: { s_no: "asc" as const },
        select: { ...redoSelect, s_no: true, media: true, po_number: true, width_inches: true, height_inches: true, qty: true, total_sft: true, started_at: true, installed_at: true, production_completed: true },
      },
    },
  },
};

const loadOrders = (clientId: number, where: Prisma.OrderWhereInput = {}, skip = 0) =>
  prisma.order.findMany({ where: { AND: [{client_id:clientId, merged_into_id:null},where] }, orderBy: [{ date: "desc" },{id:"desc"}], skip, take: 25, select: ORDER });
type Loaded = Awaited<ReturnType<typeof loadOrders>>[number];

/** The client sees their work once: not a reprint still being decided, the line it replaced, or transportation. */
const shown = (items: Loaded["stores"][number]["items"]) => {
  const own = new Set(storeLines(items).map((i) => i.id));
  return items.filter((i) => own.has(i.id) || (isWarrantyRedo(i) && i.redo_state === "APPROVED"));
};

function view(o: Loaded) {
  const lines = o.stores.flatMap((s) => shown(s.items));
  return {
    id: o.id,
    order_no: o.order_no,
    date: o.date,
    po_number: o.po_number,
    // The CSM's own words, as they are (owner, 2026-12-30).
    work_details: withoutLeaveNote(o.work_details),
    stage: orderStage(o),
    store_count: o.stores.length,
    stores_installed: o.stores.filter((s) => s.installed_at).length,
    line_count: lines.length,
    updates: o.clientUpdates,
    feedback: o.feedback,
    can_rate: isFinished(o) && !o.feedback?.reply,
    recce_photos: o.recces.filter((r) => r.shots.length).map((r) => ({ id: r.id, store_name: r.store_name, photos: r.shots.map((s) => ({ id: s.id, kind: s.kind === "AFTER" ? "AFTER" : "BEFORE" })) })),
    total_sft: storeLines(lines).reduce((t, i) => t + Number(i.total_sft), 0),
    stores: o.stores.map((s) => ({
      id: s.id,
      s_no: s.s_no,
      store_name: s.store_name,
      location: s.location,
      po_number: s.po_number,
      installed_at: s.installed_at,
      photos: o.jobPhotos.filter((p) => p.order_store_id === s.id).map((p) => ({ id: p.id, kind: p.kind })),
      items: shown(s.items).map((i) => ({
        id: i.id,
        s_no: i.s_no,
        media: i.media,
        po_number: i.po_number,
        width_in: Number(i.width_inches),
        height_in: Number(i.height_inches),
        qty: Number(i.qty),
        total_sft: Number(i.total_sft),
        stage: lineStage(i, i.installed_at),
      })),
    })),
  };
}

export async function myOrders(req: Request, res: Response) {
  try {
    const client = await clientOf(req);
    if (!client) return res.json({ client: null, orders: [], summary: { orders: 0, in_progress: 0, installed: 0, stores: 0, billing: 0, payments: 0, due: 0 } });
    const page = Number(req.query.page ?? 1);
    if (!Number.isInteger(page) || page < 1 || page > 1000000) return fail(res,400,"Invalid page.");
    const base = {client_id: client.id, merged_into_id:null};
    const done: Prisma.OrderWhereInput = { OR: [
      { status: {notIn:["Active","Pending"]} },
      { stores: { some:{}, every:{installed_at:{not:null}} } }
    ]};
    const filter: Prisma.OrderWhereInput = req.query.show === "done" ? {...done} : req.query.show === "open" ? {NOT:done} : {};
    const q = String(req.query.q ?? "").trim().slice(0,150);
    const match = {contains:q,mode:"insensitive" as const};
    if (q) filter.AND = [{OR:[{order_no:match},{po_number:match},{work_details:match},{items:{some:{po_number:match}}},{stores:{some:{OR:[{store_name:match},{location:match}]}}}]}];
    const [rows,total,installed,stores,matched,money] = await Promise.all([
      loadOrders(client.id,filter,(page-1)*25),
      // A cancelled order is listed, but is no work of ours to count.
      prisma.order.count({where:{...base,...NOT_CANCELLED}}),
      prisma.order.count({where:{...base,...NOT_CANCELLED,...done}}),
      prisma.orderStore.count({where:{order:{...base,...NOT_CANCELLED}}}),
      prisma.order.count({where:{AND:[base,filter]}}),
      moneySummary(client),
    ]);
    res.json({client:{id:client.id,name:client.name}, orders:rows.map(view),page,pages:Math.max(1, Math.ceil(matched/25)),summary:{orders:total, in_progress:total-installed, installed, stores, ...money}});
  } catch (err) {
    serverError(res, "orders", err);
  }
}

/** At most this many rows of "Happening now". */
const NOW_LIMIT = 100;

/**
 * GET /api/client-portal/orders/now: the stores being worked on today (owner, 2026-12-30). A store
 * is here while a line of it is printing, or while a field team is booked on it for today.
 */
export async function happeningNow(req: Request, res: Response) {
  try {
    const client = await clientOf(req);
    if (!client) return res.json({ stores: [] });
    const order: Prisma.OrderWhereInput = { client_id: client.id, merged_into_id: null, status: { in: OPEN_STATUSES } };
    const today = new Date(`${todayIst()}T00:00:00Z`);
    const store = { id: true, s_no: true, store_name: true, location: true, order: { select: { id: true, order_no: true } } } as const;
    const [jobs, printing] = await Promise.all([
      prisma.workJob.findMany({
        where: { status: { in: ["ASSIGNED", "STARTED"] }, start_date: { lte: today }, end_date: { gte: today }, order },
        select: { status: true, order_id: true, stores: { select: { order_store_id: true } } },
        take: NOW_LIMIT,
      }),
      prisma.orderStore.findMany({
        where: { order, installed_at: null, items: { some: { AND: [STORE_LINE, { started_at: { not: null }, production_completed: false, installed_at: null }] } } },
        select: store,
        orderBy: { id: "desc" },
        take: NOW_LIMIT,
      }),
    ]);
    // A job with no store picked is for the whole order.
    const named = jobs.flatMap((j) => j.stores.map((s) => s.order_store_id));
    const whole = jobs.filter((j) => !j.stores.length).map((j) => j.order_id!);
    const fitting = jobs.length
      ? await prisma.orderStore.findMany({ where: { order, installed_at: null, OR: [{ id: { in: named } }, { order_id: { in: whole } }] }, select: store, orderBy: { id: "desc" }, take: NOW_LIMIT })
      : [];
    const started = (s: { id: number; order: { id: number } }) =>
      jobs.some((j) => j.status === "STARTED" && (j.stores.length ? j.stores.some((x) => x.order_store_id === s.id) : j.order_id === s.order.id));
    const row = (s: (typeof printing)[number], work: string) => ({ id: s.id, s_no: s.s_no, store_name: s.store_name, location: s.location, order_id: s.order.id, order_no: s.order.order_no, work });
    // A store fitted today says so, even while another line of it is printing.
    const atStore = new Set(fitting.map((s) => s.id));
    return res.json({
      stores: [
        ...fitting.filter(started).map((s) => row(s, "Fitting now")),
        ...fitting.filter((s) => !started(s)).map((s) => row(s, "Fitting today")),
        ...printing.filter((s) => !atStore.has(s.id)).map((s) => row(s, "Printing now")),
      ].slice(0, NOW_LIMIT),
    });
  } catch (err) {
    return serverError(res, "happening now", err);
  }
}

export async function myOrder(req: Request, res: Response) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, "Invalid order.");
  try {
    const client = await clientOf(req);
    if (!client) return fail(res, 404, "Order not found.");
    const [[o], status] = await Promise.all([loadOrders(client.id, { id }), orderStatus(client.id, id)]);
    if (!o || !status) return fail(res, 404, "Order not found.");
    res.json({ ...view(o), ...status });
  } catch (err) {
    serverError(res, "order", err);
  }
}

const ratingBody = z.object({
  rating: z.number().int().min(1, "Pick 1 to 5 stars.").max(5, "Pick 1 to 5 stars."),
  comment: z.string().trim().max(1000, "Keep the comment under 1000 characters.").nullish(),
});
const LOW_RATING = 2;

/** POST /api/client-portal/orders/:id/feedback: the client rates finished work, and may change it until we reply. */
export async function rateOrder(req: Request, res: Response) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, "Invalid order.");
  const parsed = ratingBody.safeParse(req.body ?? {});
  if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Invalid rating.");
  const { rating } = parsed.data;
  const comment = parsed.data.comment || null;
  try {
    const client = await clientOf(req);
    const o = client && (await prisma.order.findFirst({ where: { id, client_id: client.id, merged_into_id: null }, select: { id: true, order_no: true, status: true, cancelled_at: true, created_by: true, client_id: true, branch_id: true, stores: { select: { installed_at: true } }, feedback: true } }));
    if (!client || !o) return fail(res, 404, "Order not found.");
    if (!isFinished(o)) return fail(res, 409, "You can rate the work once every store is installed.");
    const same = o.feedback?.rating === rating && o.feedback.comment === comment;
    if (!same) {
      const mine = { rating, comment, given_by: req.user!.id, given_name: req.user!.name };
      // The reply is checked in the same statement, so a rating never changes under an answer.
      const changed = (await prisma.orderFeedback.updateMany({ where: { order_id: id, replied_at: null }, data: mine })).count;
      const added = changed ? 0 : (await prisma.orderFeedback.createMany({ data: [{ order_id: id, ...mine }], skipDuplicates: true })).count;
      if (!changed && !added) return fail(res, 409, "We have replied to your rating, so it can no longer be changed.");
      const low = rating <= LOW_RATING;
      const title = `${low ? "Low rating" : "New rating"}: ${rating} of 5 on ${o.order_no}`;
      const body = `${client.name}${comment ? `: ${comment.length > 160 ? `${comment.slice(0, 157)}…` : comment}` : " left no comment."}`;
      const tell = [title, body, low ? "warning" : "success", o.id, `order/${o.id}`] as const;
      const csm = await csmFor(o);
      const who = new Set([...(csm ? [csm] : []), ...(low ? await leadOverseers() : [])]);
      await Promise.all([...who].map((u) => notifyUser(u, ...tell).catch(() => undefined)));
      if (!who.size) await notifyRole("ADMIN", ...tell).catch(() => undefined);
    }
    const [saved] = await loadOrders(client.id, { id });
    return res.json(view(saved!));
  } catch (err) {
    return serverError(res, "rating", err);
  }
}

/** A photo of their own order that the CSM has shown them; `recce` for one of a Recce on it. */
export const myOrderPhoto = (recce: boolean) => async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const photo = Number(req.params.photoId);
  if (![id, photo].every((n) => Number.isInteger(n) && n > 0)) return fail(res, 400, "Invalid photo.");
  try {
    const client = await clientOf(req);
    if (!client) return fail(res, 404, "Photo not found.");
    const order = { id, client_id: client.id, merged_into_id: null };
    let data: Buffer | null;
    if (recce) {
      const shot = await prisma.recceShot.findFirst({ where: { id: photo, recce: { client_shown_at: { not: null }, purged_at: null, order } } });
      data = shot && (await readShot(shot));
    } else data = await readPhoto({ id: photo, state: "SHOWN", order });
    return data ? sendJpeg(res, data) : fail(res, 404, "Photo not found.");
  } catch (err) {
    return serverError(res, "photo", err);
  }
};

/* ------------------------------------------------------------------ Admin: the logins */

export async function listLogins(_req: Request, res: Response) {
  try {
    const rows = await prisma.user.findMany({
      where: { role: "CLIENT", deleted_at: null },
      orderBy: { name: "asc" },
      select: { id: true, name: true, username: true, phone: true, email: true, is_active: true, last_login_at: true, client: { select: { id: true, name: true, code: true } } },
    });
    res.json({ logins: rows, privileged: await privileged(_req) });
  } catch (err) {
    serverError(res, "logins", err);
  }
}

const username = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(
    z
      .string()
      .regex(/^[A-Z0-9_]{3,50}$/, "Username: 3 to 50 letters, numbers or underscores")
      .refine((v) => !v.startsWith("DELETED_"), "Pick another username"),
  );

const loginBody = z.object({
  client_id: z.number().int().positive(),
  name: z.string().trim().min(1, "Enter the person's name").max(100),
  username,
  password: z.string().min(8, "The password needs at least 8 characters").optional(),
  phone: z.string().trim().max(20).optional().nullable(),
  email: z.union([z.literal(""), z.string().trim().email("Enter a valid email").max(200)]).optional().nullable(),
  is_active: z.boolean().optional(),
});

export async function saveLogin(req: Request, res: Response) {
  const id = req.params.id ? Number(req.params.id) : null;
  if (id !== null && (!Number.isInteger(id) || id < 1)) return fail(res, 400, "Invalid login.");
  const parsed = loginBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Invalid details.");
  const b = parsed.data;
  if (!id && !b.password) return fail(res, 400, "Set a password for the new login.");
  try {
    if (id && b.password && !(await privileged(req))) return fail(res,403,"Only a designated admin can reset a client password.");
    const client = await prisma.client.findUnique({ where: { id: b.client_id }, select: { id: true, is_cash: true } });
    if (!client) return fail(res, 400, "Pick a client from the list.");
    if (!id && client.is_cash) return fail(res, 400, "A cash customer does not get a login.");
    const taken = await prisma.user.findFirst({ where: { username: b.username, ...(id ? { NOT: { id } } : {}) }, select: { id: true } });
    if (taken) return fail(res, 409, "That username is taken.");
    const hashed = b.password ? await bcrypt.hash(b.password, PASSWORD_HASH_ROUNDS) : null;
    const data = {
      name: b.name,
      username: b.username,
      client_id: b.client_id,
      phone: b.phone || null,
      email: b.email || null,
      ...(b.is_active === undefined ? {} : { is_active: b.is_active }),
      ...(hashed ? { password: hashed, password_changed_at: new Date() } : {}),
    };
    if (id) {
      const old = await prisma.user.findFirst({ where: { id, role: "CLIENT", deleted_at: null }, select: { id: true, client_id:true } });
      if (!old) return fail(res, 404, "Login not found.");
      if (old.client_id !== b.client_id) return fail(res,409,"A login cannot change company. Retire it and create a new login.");
      await prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(req.user!.id)}, true)`;
        await tx.user.update({ where: { id, role:"CLIENT", client_id:b.client_id,deleted_at:null }, data: {...data,...(b.is_active===false && {password_changed_at:new Date()})} });
      });
    } else {
      await prisma.user.create({ data: { ...data, role: "CLIENT", password: hashed! } });
    }
    res.status(id ? 200 : 201).json({ ok: true });
  } catch (err) {
    serverError(res, "save login", err);
  }
}


async function privileged(req: Request) {
  return req.user!.is_super_admin || !!(await prisma.user.findUnique({
    where:{id:req.user!.id},select:{can_manage_client_logins:true}
  }))?.can_manage_client_logins;
}

export async function exportLogins(_req:Request,res:Response) {
  try {
    const logins = await prisma.user.findMany({where:{role:"CLIENT",deleted_at:null},select:{client_id:true,client:{select:{name:true}},name:true,username:true,email:true,phone:true,is_active:true}});
    const book=xlsx.utils.book_new();
    const rows = [["Client ID","Client","Name","Username","Phone","Email","Active","Password"],...logins.map(l=>[l.client_id,l.client?.name,l.name,l.username,l.phone,l.email,l.is_active?"Yes":"No",""])];
    xlsx.utils.book_append_sheet(book,xlsx.utils.aoa_to_sheet(rows),"Client logins");
    const clients=await prisma.client.findMany({where:{is_active:true,is_cash:false},select:{id:true,name:true,code:true},orderBy:{name:"asc"}});
    xlsx.utils.book_append_sheet(book,xlsx.utils.json_to_sheet(clients),"Company IDs");
    res.attachment("client-logins.xlsx").send(writeBook(book));
  } catch(err){serverError(res,"export logins",err);}
}

// Creation only. Existing credentials, staff and company assignments are never overwritten.
// ?preview=1 checks every row and saves nothing; no login is created while one row is wrong.
export async function importLogins(req:Request,res:Response) {
  try {
    if (!await privileged(req)) return fail(res,403,"Only a designated admin can import client logins.");
    if (!Buffer.isBuffer(req.body)) return fail(res,400,"Upload the client workbook.");
    let rows:Record<string,unknown>[]; let heads:string[]=[];
    try {
      const book=xlsx.read(req.body,{type:"buffer",sheetRows:1002});
      const sheet=book.Sheets[book.SheetNames[0]];
      // Rows left blank between others are not logins; each row keeps its own number.
      rows=xlsx.utils.sheet_to_json<Record<string,unknown>>(sheet,{raw:false}).filter(r=>Object.values(r).some(v=>String(v??"").trim()));
      heads=((xlsx.utils.sheet_to_json(sheet,{header:1,raw:false})[0]??[]) as unknown[]).map(h=>String(h??""));
    } catch {return fail(res,400,"Invalid workbook.");}
    if (!rows.length || rows.length>500) return fail(res,400,"Use 1 to 500 rows.");
    const clients=new Map((await prisma.client.findMany({where:{is_active:true,is_cash:false},select:{id:true,name:true}})).map(c=>[c.id,c.name]));
    const preview=req.query.preview==="1";
    const errors:RowProblem[]=[];
    const good:{b:z.infer<typeof loginBody>;active:boolean}[]=[];
    const names=rows.map(r=>String(r.Username??"").trim().toUpperCase());
    const taken=new Set((await prisma.user.findMany({where:{username:{in:names.filter(Boolean)}},select:{username:true}})).map(u=>u.username));
    const FIELD_HEAD:Record<string,string>={client_id:"Client ID",name:"Name",username:"Username",email:"Email",phone:"Phone",password:"Password"};
    for (const [i,r] of rows.entries()) {
      const row=Number((r as {__rowNum__?:number}).__rowNum__??i+1)+1;
      const before=errors.length;
      const wrong=(message:string,head:string)=>{const col=heads.indexOf(head); errors.push({row,message,...(col>=0?{col}:{})});};
      const b=loginBody.safeParse({client_id:Number(r["Client ID"]),name:r.Name,username:r.Username,email:r.Email||null,phone:r.Phone||null,password:r.Password});
      const said=new Set<string>();
      if (!b.success) for (const issue of b.error.issues) {
        const f=String(issue.path[0]);
        if (said.has(f)) continue;
        said.add(f);
        wrong(f==="client_id"?"Client ID must be a number from the Company IDs sheet.":f==="password"&&!r.Password?"Set a password.":f==="name"?"Enter the person's name.":f==="username"&&!r.Username?"Enter a username.":issue.message,FIELD_HEAD[f]??"Name");
      }
      const id=Number(r["Client ID"]);
      if (!said.has("client_id") && !clients.has(id)) wrong("No active client has this Client ID.","Client ID");
      else if (clients.has(id) && r.Client && r.Client!==clients.get(id)) wrong(`Client ID ${id} is ${clients.get(id)}. Correct the ID or the name.`,"Client");
      if (!said.has("password") && !r.Password) wrong("Set a password.","Password");
      if (String(r.Password??"").length>72) wrong("The password can have up to 72 characters.","Password");
      const u=names[i]!;
      if (u && names.indexOf(u)<i) wrong("Same username is on an earlier row.","Username");
      else if (u && taken.has(u)) wrong("That username is taken.","Username");
      if (b.success && errors.length===before) good.push({b:b.data,active:String(r.Active??"Yes").trim().toLowerCase()==="yes"});
    }
    if (preview) return void res.json({count:good.length,errors:errors.slice(0,200),wrong_rows:new Set(errors.map(e=>e.row)).size,header_row:1});
    if (errors.length) return void res.status(400).json({message:"Fix the rows with problems first. No logins were created.",errors:errors.slice(0,200)});
    const inputs: Prisma.UserCreateManyInput[]=[];
    for (const {b,active} of good) inputs.push({...b,role:"CLIENT" as const,is_active:active,password:await bcrypt.hash(b.password!,PASSWORD_HASH_ROUNDS)});
    const count=await prisma.$transaction(async tx=>{
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(req.user!.id)}, true)`;
      return (await tx.user.createMany({data:inputs})).count;
    });
    res.status(201).json({count});
  }catch(err:any){
    if(err?.code==="P2002") return fail(res,409,"Duplicate or existing username. No accounts created.");
    serverError(res,"import logins",err);
  }
}

export async function unresolved(_req:Request,res:Response) {
  try {
    const orders=await prisma.order.findMany({where:{client_id:null,merged_into_id:null},take:50,orderBy:{id:"asc"},select:{id:true,order_no:true,client_name:true}});
    res.json({orders});
  }catch(err){serverError(res,"unlinked orders",err);}
}

export async function confirmLink(req:Request,res:Response) {
  const id=Number(req.params.id),clientId=Number(req.body?.client_id);
  if(!Number.isSafeInteger(id)||!Number.isSafeInteger(clientId)) return fail(res,400,"Invalid selection.");
  try {
    const linked=await prisma.$transaction(async tx=>{
      const company=await tx.client.findFirst({where:{id:clientId,is_active:true}});
      if(!company) return false;
      const result=await tx.order.updateMany({where:{id,client_id:null,merged_into_id:null,client_name:String(req.body.client_name)},data:{client_id:company.id}});
      if(!result.count) return false;
      await tx.orderChangeLog.create({data:{order_id:id,changed_by:req.user!.id,field_changed:"Client portal company",old_value:req.body.client_name,new_value:company.id+" "+company.name}});
      return true;
    });
    if(!linked) return fail(res,409,"Order or company changed. Refresh and review again.");
    res.json({ok:true});
  }catch(err){serverError(res,"link order",err);}
}
