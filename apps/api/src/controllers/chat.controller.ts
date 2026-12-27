import { Prisma, Role } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { alertMembers, CHAT_KEEP_DAYS, chatCutoff, joinByRole, VOICE_MAX_SECONDS, voiceLabel, voiceType } from "../services/chat";
import { notifyUser } from "../services/notifications.service";
import { prisma } from "../utils/prisma";
import { ROLE_LABEL, withRole } from "../utils/roles";

/**
 * Staff chat (owner, 2026-12-27). The rules kept here:
 * - every member of staff may message anyone and ask for a group; clients have no chat;
 * - a group works only once an Admin approved it; then its owner and the Admins run its members;
 * - only members read messages, and only those sent since they joined. An Admin who is not a member
 *   sees a group's name, owner and members, never its messages.
 */

type Db = Prisma.TransactionClient | typeof prisma;

class Refused extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const handle = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof Refused) return void res.status(err.status).json({ message: err.message });
    next(err);
  }
};

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (!r.success) throw new Refused(400, r.error.issues[0]?.message ?? "Check the details.");
  return r.data;
}

const idSchema = z.coerce.number().int().positive().max(2_147_483_647);
const idOf = (v: unknown) => {
  const r = idSchema.safeParse(v);
  if (!r.success) throw new Refused(404, "Chat not found.");
  return r.data;
};
const isAdmin = (req: Request) => req.user!.role === "ADMIN" && !req.user!.view_only;

const STAFF = { is_active: true, deleted_at: null, role: { not: "CLIENT" as const } };
const personSelect = { id: true, name: true, role: true, extra_roles: true, photo_url: true, is_active: true } as const;
const NO_CHAT = "You are not in this chat.";

/** The chat, for someone who is in it now. */
async function mine(req: Request, roomId: number) {
  const member = await prisma.chatMember.findUnique({
    where: { room_id_user_id: { room_id: roomId, user_id: req.user!.id } },
    include: { room: true },
  });
  if (!member || member.left_at || member.room.status !== "ACTIVE") throw new Refused(403, NO_CHAT);
  return member;
}

/** What this member may read: sent since they joined and in the last 15 days. */
const readable = (member: { room_id: number; joined_at: Date }) => {
  const cutoff = chatCutoff();
  return { room_id: member.room_id, created_at: { gte: member.joined_at > cutoff ? member.joined_at : cutoff } };
};

/** A group this person may run: its owner's, or any for an Admin. */
async function managed(req: Request, active = true) {
  const room = await prisma.chatRoom.findUnique({ where: { id: idOf(req.params.id) } });
  if (!room || room.kind !== "GROUP" || (room.owner_id !== req.user!.id && !isAdmin(req))) throw new Refused(403, "Only the group's owner or the Admin can do this.");
  if (active && room.status !== "ACTIVE") throw new Refused(409, "This group is not approved yet.");
  return room;
}

interface Voice {
  seconds: number;
  mime: string;
  data: Buffer;
}

/**
 * Stores a message. The room's row is changed first, which holds it until this one is saved: so
 * messages appear in the order of their ids, and an open chat asking for "after 41" misses none.
 */
async function store(tx: Prisma.TransactionClient, roomId: number, data: { body: string; sender_id?: number; client_key?: string; system?: boolean; voice?: Voice }) {
  const { voice, ...message } = data;
  const now = new Date();
  await tx.chatRoom.update({ where: { id: roomId }, data: { last_message_at: now } });
  return tx.chatMessage.create({
    data: { room_id: roomId, created_at: now, ...message, ...(voice && { voice_seconds: voice.seconds, voice: { create: { mime: voice.mime, data: voice.data } } }) },
    select: messageSelect,
  });
}

/** A grey line in the group: who was added, removed or left. */
const note = (tx: Prisma.TransactionClient, roomId: number, body: string) => store(tx, roomId, { body, system: true });

const namesOf = (names: string[]) => (names.length > 5 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} others` : names.join(", "));

const messageOut = (m: { id: number; body: string; voice_seconds: number | null; system: boolean; sender_id: number | null; client_key: string | null; created_at: Date; sender: { name: string } | null }, me: number) => ({
  id: m.id,
  body: m.body,
  voice_seconds: m.voice_seconds,
  system: m.system,
  sender_id: m.sender_id,
  sender_name: m.sender?.name ?? null,
  created_at: m.created_at,
  ...(m.sender_id === me && m.client_key ? { key: m.client_key } : {}),
});
const messageSelect = { id: true, body: true, voice_seconds: true, system: true, sender_id: true, client_key: true, created_at: true, sender: { select: { name: true } } } as const;

/* ------------------------------------------------------------------ reading */

export const people = handle(async (req, res) => {
  const rows = await prisma.user.findMany({ where: { ...STAFF, id: { not: req.user!.id } }, select: personSelect, orderBy: { name: "asc" } });
  res.json({ people: rows });
});

interface RoomRow {
  id: number;
  kind: "DIRECT" | "GROUP";
  status: "PENDING" | "ACTIVE" | "REJECTED";
  name: string | null;
  owner_id: number | null;
  reject_reason: string | null;
  last_message_at: Date | null;
  created_at: Date;
  other_id: number | null;
  other_name: string | null;
  other_role: string | null;
  other_photo: string | null;
  other_active: boolean | null;
  members: number;
  last_body: string | null;
  last_system: boolean | null;
  last_sender: string | null;
  last_sender_id: number | null;
  unread: number;
}

// Sent as text, so PostgreSQL does not turn it into its own time zone on the way.
const asTimestamp = (d: Date) => Prisma.sql`CAST(${d.toISOString().replace("T", " ").replace("Z", "")}::text AS timestamp)`;

/** Everything the list on the left shows, in one query however many chats there are. */
export const rooms = handle(async (req, res) => {
  const me = req.user!.id;
  await joinByRole({ user: me });
  const cutoff = asTimestamp(chatCutoff());
  const rows = await prisma.$queryRaw<RoomRow[]>`
    SELECT r.id, r.kind::text AS kind, r.status::text AS status, r.name, r.owner_id, r.reject_reason, r.last_message_at, r.created_at,
           o.id AS other_id, o.name AS other_name, o.role::text AS other_role, o.photo_url AS other_photo, o.is_active AS other_active,
           (SELECT count(*)::int FROM "ChatMember" c JOIN "User" cu ON cu.id = c.user_id AND cu.is_active WHERE c.room_id = r.id AND c.left_at IS NULL) AS members,
           l.body AS last_body, l.system AS last_system, l.sender_id AS last_sender_id, ls.name AS last_sender,
           (SELECT count(*)::int FROM (
              SELECT 1 FROM "ChatMessage" m
               WHERE m.room_id = r.id AND m.id > me.last_read_id AND m.created_at >= GREATEST(me.joined_at, ${cutoff})
                 AND NOT m.system AND m.sender_id IS DISTINCT FROM ${me}::int
               LIMIT 100) x) AS unread
      FROM "ChatMember" me
      JOIN "ChatRoom" r ON r.id = me.room_id
      LEFT JOIN LATERAL (
        SELECT u.* FROM "ChatMember" c JOIN "User" u ON u.id = c.user_id
         WHERE r.kind = 'DIRECT' AND c.room_id = r.id AND c.user_id <> ${me}::int LIMIT 1) o ON true
      LEFT JOIN LATERAL (
        SELECT m.body, m.system, m.sender_id FROM "ChatMessage" m
         WHERE m.room_id = r.id AND m.created_at >= GREATEST(me.joined_at, ${cutoff})
         ORDER BY m.id DESC LIMIT 1) l ON true
      LEFT JOIN "User" ls ON ls.id = l.sender_id
     WHERE me.user_id = ${me}::int AND me.left_at IS NULL
       AND (r.status = 'ACTIVE' OR r.owner_id = ${me}::int)
       AND (r.kind = 'GROUP' OR r.last_message_at IS NOT NULL)
     ORDER BY COALESCE(r.last_message_at, r.created_at) DESC, r.id DESC`;
  res.json({
    keep_days: CHAT_KEEP_DAYS,
    rooms: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      name: r.kind === "GROUP" ? r.name : r.other_name,
      reject_reason: r.reject_reason,
      at: r.last_message_at ?? r.created_at,
      members: r.members,
      mine: r.kind === "GROUP" && r.owner_id === me,
      other: r.kind === "DIRECT" && r.other_id ? { id: r.other_id, name: r.other_name, role: r.other_role, photo_url: r.other_photo, is_active: r.other_active } : null,
      last: r.last_body === null ? null : { body: r.last_body.slice(0, 120), system: r.last_system, mine: r.last_sender_id === me, sender: r.last_sender },
      unread: r.unread,
    })),
  });
});

/** Chats with something unread, for the badge every page shows. Kept light: it is asked often. */
export const unread = handle(async (req, res) => {
  const me = req.user!.id;
  const [row] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n
      FROM "ChatMember" c JOIN "ChatRoom" r ON r.id = c.room_id AND r.status = 'ACTIVE'
     WHERE c.user_id = ${me}::int AND c.left_at IS NULL
       AND EXISTS (SELECT 1 FROM "ChatMessage" m
                    WHERE m.room_id = c.room_id AND m.id > c.last_read_id AND m.created_at >= GREATEST(c.joined_at, ${asTimestamp(chatCutoff())})
                      AND NOT m.system AND m.sender_id IS DISTINCT FROM ${me}::int)`;
  res.json({ chats: row?.n ?? 0 });
});

/** A chat's heading and people. An Admin may open any group this way, without its messages. */
export const room = handle(async (req, res) => {
  const id = idOf(req.params.id);
  const me = req.user!.id;
  await joinByRole({ room: id });
  const r = await prisma.chatRoom.findUnique({
    where: { id },
    include: { owner: { select: { id: true, name: true, is_active: true } }, members: { where: { left_at: null }, select: { user: { select: personSelect } } } },
  });
  const inIt = !!r?.members.some((m) => m.user.id === me);
  if (!r || (!inIt && !(r.kind === "GROUP" && isAdmin(req)))) throw new Refused(403, NO_CHAT);
  const everyone = r.members.map((m) => m.user);
  const other = r.kind === "DIRECT" ? (everyone.find((u) => u.id !== me) ?? null) : null;
  res.json({
    id: r.id,
    kind: r.kind,
    status: r.status,
    name: r.kind === "GROUP" ? r.name : (other?.name ?? "Chat"),
    owner: r.owner,
    auto_roles: r.auto_roles,
    reject_reason: r.reject_reason,
    keep_days: CHAT_KEEP_DAYS,
    other,
    member: inIt,
    can_manage: r.kind === "GROUP" && r.status === "ACTIVE" && (r.owner_id === me || isAdmin(req)),
    members: r.kind === "GROUP" ? everyone.filter((u) => u.is_active).sort((a, b) => Number(b.id === r.owner_id) - Number(a.id === r.owner_id) || a.name.localeCompare(b.name)) : [],
  });
});

const pageSchema = z.object({
  before: idSchema.optional(),
  after: z.coerce.number().int().min(0).max(2_147_483_647).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
});

/** Oldest first. `before` pages back; `after` brings what came since, for an open chat. */
export const messages = handle(async (req, res) => {
  const member = await mine(req, idOf(req.params.id));
  const q = parse(pageSchema, req.query);
  const newer = q.after !== undefined;
  const rows = await prisma.chatMessage.findMany({
    where: { ...readable(member), ...(newer ? { id: { gt: q.after } } : q.before ? { id: { lt: q.before } } : {}) },
    select: messageSelect,
    orderBy: { id: newer ? "asc" : "desc" },
    take: q.limit + 1,
  });
  const more = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  if (!newer) page.reverse();
  res.json({ messages: page.map((m) => messageOut(m, req.user!.id)), more, read_id: member.last_read_id });
});

/** A recording, for whoever may read its message. Never kept by the browser: it must be gone after 15 days. */
export const voice = handle(async (req, res) => {
  const member = await mine(req, idOf(req.params.id));
  const found = await prisma.chatVoice.findFirst({ where: { message: { id: idOf(req.params.messageId), ...readable(member) } } });
  if (!found) throw new Refused(404, "This voice message has been deleted.");
  res.set({ "Content-Type": found.mime, "Cache-Control": "private, no-store" }).send(Buffer.from(found.data));
});

/* ------------------------------------------------------------------ writing */

/** Made by the browser, so a message sent again after a lost reply is stored once. */
const keySchema = z.string().min(8).max(64);
const sendSchema = z.object({
  body: z.string().trim().min(1, "Write a message.").max(2000, "A message can have up to 2,000 characters."),
  key: keySchema,
});
const voiceSchema = z.object({
  seconds: z.coerce.number().int().min(1, "The recording is too short.").max(VOICE_MAX_SECONDS, "A voice message can be up to 3 minutes long."),
  key: keySchema,
});

export const send = handle(async (req, res) => {
  const member = await mine(req, idOf(req.params.id));
  const { body, key } = parse(sendSchema, req.body);
  return deliver(req, res, member, body, key);
});

/** The recording is the request's body; its length and key are in the address. */
export const sendVoice = handle(async (req, res) => {
  const member = await mine(req, idOf(req.params.id));
  const { seconds, key } = parse(voiceSchema, req.query);
  const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const mime = voiceType(data);
  if (!mime) throw new Refused(400, "This recording cannot be used. Please record it again.");
  return deliver(req, res, member, voiceLabel(seconds), key, { seconds, mime, data });
});

async function deliver(req: Request, res: Response, member: Awaited<ReturnType<typeof mine>>, body: string, key: string, voice?: Voice) {
  const me = req.user!;
  const roomId = member.room_id;
  if (member.room.kind === "DIRECT") {
    const other = await prisma.chatMember.findFirst({ where: { room_id: roomId, user_id: { not: me.id } }, select: { user: { select: { is_active: true, role: true } } } });
    if (!other?.user.is_active || other.user.role === "CLIENT") throw new Refused(409, "This person's login is switched off, so they cannot get messages.");
  } else {
    await joinByRole({ room: roomId });
  }
  try {
    const m = await prisma.$transaction((tx) => store(tx, roomId, { sender_id: me.id, body, client_key: key, voice }));
    void alertMembers(member.room, me, body).catch((err) => console.warn("[chat] alert:", (err as Error).message));
    return res.status(201).json(messageOut(m, me.id));
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") throw err;
    const again = await prisma.chatMessage.findUnique({ where: { sender_id_client_key: { sender_id: me.id, client_key: key } }, select: { ...messageSelect, room_id: true } });
    if (again?.room_id !== roomId) throw new Refused(409, "Not sent. Please try again.");
    return res.json(messageOut(again, me.id));
  }
}

export const read = handle(async (req, res) => {
  const { last_id } = parse(z.object({ last_id: idSchema }), req.body);
  const roomId = idOf(req.params.id);
  // Only ever forward, and never past what the chat holds.
  await prisma.$executeRaw`
    UPDATE "ChatMember" SET last_read_id = LEAST(${last_id}::int, COALESCE((SELECT max(id) FROM "ChatMessage" WHERE room_id = ${roomId}::int), 0))
     WHERE room_id = ${roomId}::int AND user_id = ${req.user!.id}::int AND left_at IS NULL AND last_read_id < ${last_id}::int`;
  res.json({ message: "Read" });
});

export const direct = handle(async (req, res) => {
  const me = req.user!.id;
  const { user_id } = parse(z.object({ user_id: idSchema }), req.body);
  if (user_id === me) throw new Refused(400, "Pick someone else to message.");
  if (!(await prisma.user.findFirst({ where: { id: user_id, ...STAFF }, select: { id: true } }))) throw new Refused(404, "This person cannot get messages.");
  const direct_key = [me, user_id].sort((a, b) => a - b).join(":");
  const find = () => prisma.chatRoom.findUnique({ where: { direct_key }, select: { id: true } });
  let found = await find();
  if (!found) {
    try {
      found = await prisma.chatRoom.create({ data: { kind: "DIRECT", direct_key, members: { create: [{ user_id: me }, { user_id }] } }, select: { id: true } });
    } catch (err) {
      // Both people opened it at the same moment.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") throw err;
      found = await find();
    }
  }
  res.json({ id: found!.id });
});

/* ------------------------------------------------------------------ groups */

const staffRole = z.nativeEnum(Role).refine((r) => r !== "CLIENT", "Clients have no chat.");
const nameSchema = z.string().trim().min(2, "Give the group a name.").max(60, "Keep the name under 60 letters.");
const idsSchema = z.array(idSchema).max(1000);
const groupSchema = z.object({ name: nameSchema, member_ids: idsSchema.default([]), auto_roles: z.array(staffRole).default([]) });

const staffAmong = (ids: number[], db: Db = prisma) => db.user.findMany({ where: { id: { in: ids }, ...STAFF }, select: { id: true, name: true } });

/** Every group, for the Admin: the ones waiting first. Names and people, no messages. */
export const allGroups = handle(async (_req, res) => {
  const rows = await prisma.chatRoom.findMany({
    where: { kind: "GROUP", status: { in: ["PENDING", "ACTIVE"] } },
    select: {
      id: true, name: true, status: true, auto_roles: true, created_at: true,
      owner: { select: { id: true, name: true, role: true, is_active: true } },
      members: { where: { left_at: null, user: { is_active: true } }, select: { user: { select: { id: true, name: true, role: true } } } },
    },
    orderBy: [{ status: "asc" }, { name: "asc" }],
  });
  res.json({ groups: rows.map((g) => ({ ...g, members: g.members.map((m) => m.user) })) });
});

export const createGroup = handle(async (req, res) => {
  const me = req.user!;
  const b = parse(groupSchema, req.body);
  const others = (await staffAmong(b.member_ids)).filter((u) => u.id !== me.id);
  if (!others.length && !b.auto_roles.length) throw new Refused(400, "Pick at least one person or role.");
  const approved = isAdmin(req);
  const made = await prisma.chatRoom.create({
    data: {
      kind: "GROUP",
      name: b.name,
      owner_id: me.id,
      auto_roles: [...new Set(b.auto_roles)],
      status: approved ? "ACTIVE" : "PENDING",
      ...(approved ? { decided_by: me.id, decided_at: new Date() } : {}),
      members: { create: [me.id, ...others.map((u) => u.id)].map((user_id) => ({ user_id })) },
    },
  });
  if (approved) {
    await opened(made.id, me.id, me.name);
  } else {
    // Only an Admin decides, so the Operations Head is not told as well.
    const admins = await prisma.user.findMany({ where: { ...withRole("ADMIN"), is_active: true, id: { not: me.id } }, select: { id: true } });
    await prisma.notification.createMany({
      data: admins.map((a) => ({
        user_id: a.id,
        title: `New chat group: ${b.name}`,
        body: `${me.name} (${ROLE_LABEL[me.role] ?? me.role}) asks for a group with ${others.length + 1} ${others.length ? "people" : "person"}${b.auto_roles.length ? `, joined by every ${b.auto_roles.map((r) => ROLE_LABEL[r]).join(", ")}` : ""}. Approve or reject it in Approvals.`,
        kind: "warning",
        link: `chat-groups/${made.id}`,
      })),
    });
  }
  res.status(201).json({ id: made.id, status: made.status });
});

/** A group just came into use: its people are in, and are told. */
async function opened(roomId: number, byId: number, byName: string) {
  await joinByRole({ room: roomId });
  const r = await prisma.chatRoom.findUniqueOrThrow({ where: { id: roomId }, include: { owner: { select: { name: true } }, members: { where: { left_at: null, user: { is_active: true } }, select: { user_id: true } } } });
  await prisma.$transaction((tx) => note(tx, roomId, `${r.owner?.name ?? byName} created this group`));
  await tellAdded(r, r.members.map((m) => m.user_id).filter((id) => id !== byId && id !== r.owner_id), r.owner?.name ?? byName);
}

const tellAdded = (r: { id: number; name: string | null }, ids: number[], by: string) =>
  ids.length
    ? prisma.notification.createMany({ data: ids.map((user_id) => ({ user_id, title: `Added to the group ${r.name}`, body: `${by} added you. Open Chat to read and write in it.`, kind: "info", link: `chat/${r.id}` })) })
    : Promise.resolve();

/** Only one decision counts, however many Admins press at once. */
async function decide(req: Request, data: Prisma.ChatRoomUncheckedUpdateManyInput) {
  const id = idOf(req.params.id);
  const { count } = await prisma.chatRoom.updateMany({ where: { id, kind: "GROUP", status: "PENDING" }, data: { ...data, decided_by: req.user!.id, decided_at: new Date() } });
  if (!count) throw new Refused(409, "This group was already decided.");
  return prisma.chatRoom.findUniqueOrThrow({ where: { id } });
}

export const approve = handle(async (req, res) => {
  const r = await decide(req, { status: "ACTIVE" });
  await opened(r.id, req.user!.id, req.user!.name);
  if (r.owner_id) await notifyUser(r.owner_id, `Group approved: ${r.name}`, "Your group is ready. You can add and remove its members.", "success", null, `chat/${r.id}`);
  res.json({ id: r.id, status: r.status });
});

export const reject = handle(async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3, "Write the reason.").max(300) }), req.body);
  const r = await decide(req, { status: "REJECTED", reject_reason: reason });
  if (r.owner_id) await notifyUser(r.owner_id, `Group rejected: ${r.name}`, `Reason: ${reason}`, "warning", null, `chat/${r.id}`);
  res.json({ id: r.id, status: r.status });
});

export const updateGroup = handle(async (req, res) => {
  const r = await managed(req);
  const b = parse(z.object({ name: nameSchema.optional(), auto_roles: z.array(staffRole).optional() }), req.body);
  await prisma.$transaction(async (tx) => {
    await tx.chatRoom.update({ where: { id: r.id }, data: { ...(b.name ? { name: b.name } : {}), ...(b.auto_roles ? { auto_roles: [...new Set(b.auto_roles)] } : {}) } });
    if (b.name && b.name !== r.name) await note(tx, r.id, `${req.user!.name} renamed the group to ${b.name}`);
  });
  await joinByRole({ room: r.id });
  res.json({ message: "Saved" });
});

/** For good, with its messages. The owner may also take back a request, or clear a refused one. */
export const deleteGroup = handle(async (req, res) => {
  const r = await managed(req, false);
  await prisma.chatRoom.deleteMany({ where: { id: r.id } });
  res.json({ message: "Group deleted" });
});

export const setOwner = handle(async (req, res) => {
  const r = await managed(req);
  const { user_id } = parse(z.object({ user_id: idSchema }), req.body);
  const next = await prisma.chatMember.findFirst({ where: { room_id: r.id, user_id, left_at: null, user: STAFF }, select: { user: { select: { name: true } } } });
  if (!next) throw new Refused(400, "The new owner must be a member of the group.");
  await prisma.$transaction(async (tx) => {
    await tx.chatRoom.update({ where: { id: r.id }, data: { owner_id: user_id } });
    await note(tx, r.id, `${next.user.name} now runs this group`);
  });
  if (user_id !== req.user!.id) await notifyUser(user_id, `You now run the group ${r.name}`, "You can add and remove its members.", "info", null, `chat/${r.id}`);
  res.json({ message: "Saved" });
});

export const addMembers = handle(async (req, res) => {
  const r = await managed(req);
  const { member_ids } = parse(z.object({ member_ids: idsSchema.min(1, "Pick at least one person.") }), req.body);
  const added = await prisma.$transaction(async (tx) => {
    const inIt = new Set((await tx.chatMember.findMany({ where: { room_id: r.id, left_at: null }, select: { user_id: true } })).map((m) => m.user_id));
    const fresh = (await staffAmong(member_ids, tx)).filter((u) => !inIt.has(u.id));
    if (!fresh.length) return [];
    const last = await tx.chatMessage.aggregate({ where: { room_id: r.id }, _max: { id: true } });
    const state = { joined_at: new Date(), last_read_id: last._max.id ?? 0 };
    // Someone who was in it before comes back, and reads from now on only.
    await tx.chatMember.updateMany({ where: { room_id: r.id, user_id: { in: fresh.map((u) => u.id) } }, data: { ...state, left_at: null } });
    await tx.chatMember.createMany({ data: fresh.map((u) => ({ room_id: r.id, user_id: u.id, ...state })), skipDuplicates: true });
    await note(tx, r.id, `${req.user!.name} added ${namesOf(fresh.map((u) => u.name))}`);
    return fresh;
  });
  await tellAdded(r, added.map((u) => u.id).filter((id) => id !== req.user!.id), req.user!.name);
  res.json({ added: added.length });
});

/** Removes someone, or leaves when it is the person themself. */
export const removeMember = handle(async (req, res) => {
  const userId = idOf(req.params.userId);
  const leaving = userId === req.user!.id;
  const r = leaving ? (await mine(req, idOf(req.params.id))).room : await managed(req);
  if (r.kind !== "GROUP") throw new Refused(400, "A personal chat has no members to remove.");
  if (r.owner_id === userId) throw new Refused(409, leaving ? "You run this group. Choose a new owner first, or delete the group." : "Choose a new owner before removing this one.");
  const { count } = await prisma.chatMember.updateMany({ where: { room_id: r.id, user_id: userId, left_at: null }, data: { left_at: new Date() } });
  if (count) {
    const who = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    await prisma.$transaction((tx) => note(tx, r.id, leaving ? `${req.user!.name} left` : `${req.user!.name} removed ${who?.name ?? "someone"}`));
  }
  res.json({ message: leaving ? "You left the group" : "Removed" });
});
