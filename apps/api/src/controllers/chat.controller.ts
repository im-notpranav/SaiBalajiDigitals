import { createHash } from "node:crypto";
import { Prisma, Role } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { clientsOf, contactsOf, mayWrite, mayWriteIds } from "../services/chat-clients";
import { alertAdded, alertMembers, CHAT_KEEP_DAYS, chatCutoff, findTags, joinByRole, VOICE_MAX_SECONDS, voiceLabel, voiceType } from "../services/chat";
import { notifyUser } from "../services/notifications.service";
import { recordReturn, resolveReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";
import { objectStore } from "../utils/object-store";
import { detectFileType } from "../utils/payment-files";
import { prisma } from "../utils/prisma";
import { ROLE_LABEL, withRole } from "../utils/roles";

/**
 * Staff chat (owner, 2026-12-27). The rules kept here:
 * - every member of staff may message anyone on the staff and ask for a group;
 * - a client writes to its CSMs and the Admins, and in the groups they add it to (owner,
 *   2026-12-31; services/chat-clients.ts). It makes no groups and forwards nothing;
 * - a group works only once an Admin approved it; then its owner and the Admins run its members;
 * - only members read messages, and only those sent since they joined. An Admin who is not a member
 *   sees a group's name, owner and members, never its messages;
 * - only a message's sender sees who read it.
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
    if (returnFailed(res, err)) return;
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
const personSelect = { id: true, name: true, role: true, extra_roles: true, photo_url: true, is_active: true, client: { select: { name: true } } } as const;
type Person = Prisma.UserGetPayload<{ select: typeof personSelect }>;
const isClient = (req: Request) => req.user!.role === "CLIENT";
/**
 * Someone in the chat. The staff see which company a client's login is of. A client sees a name, a
 * picture and the main role: not a person's other roles, nor another client's company.
 */
const personOut = (req: Request, { client, extra_roles, ...p }: Person) => (isClient(req) ? p : { ...p, extra_roles, client: client?.name ?? null });
const NO_CHAT = "You are not in this chat.";
/** A client's private chat with someone who no longer looks after it. What was written stays until its 15 days are over. */
const closedText = (toClient: boolean) =>
  toClient ? "This person no longer looks after your account. Please write to your Client Service Manager." : "You no longer look after this client, so you cannot write here.";

/** The chat, for someone who is in it now. */
async function mine(req: Request, roomId: number) {
  const member = await prisma.chatMember.findUnique({
    where: { room_id_user_id: { room_id: roomId, user_id: req.user!.id } },
    include: { room: { include: { pinned: { select: { id: true, body: true, created_at: true, sender: { select: { name: true } } } } } } },
  });
  if (!member || member.left_at || member.room.status !== "ACTIVE") throw new Refused(403, NO_CHAT);
  return member;
}

type Seat = Awaited<ReturnType<typeof mine>>;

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

type NewMessage = Pick<Prisma.ChatMessageUncheckedCreateInput, "body" | "sender_id" | "client_key" | "system" | "reply_to_id" | "mentions" | "mention_all" | "tags" | "forwarded">;

/**
 * Stores a message. The room's row is changed first, which holds it until this one is saved: so
 * messages appear in the order of their ids, and an open chat asking for "after 41" misses none.
 */
async function store(tx: Prisma.TransactionClient, roomId: number, data: NewMessage & { voice?: Voice }) {
  const { voice, ...message } = data;
  const now = new Date();
  await tx.chatRoom.update({ where: { id: roomId }, data: { last_message_at: now } });
  return tx.chatMessage.create({
    data: { room_id: roomId, created_at: now, ...message, ...(voice && { voice_seconds: voice.seconds, voice: { create: { mime: voice.mime, data: voice.data } } }) },
    select: messageSelect,
  });
}

/**
 * Marks a message as changed, so open chats fetch it again. `quoted`: also the answers that show
 * its words, in other chats too. Holds the rooms' rows, lowest first, until the change is saved.
 */
async function changed(tx: Prisma.TransactionClient, m: { id: number; room_id: number }, quoted: boolean) {
  const answers = quoted ? await tx.chatMessage.findMany({ where: { reply_to_id: m.id }, select: { room_id: true }, distinct: ["room_id"] }) : [];
  for (const room_id of [...new Set([m.room_id, ...answers.map((a) => a.room_id)])].sort((a, b) => a - b)) {
    const { rev } = await tx.chatRoom.update({ where: { id: room_id }, data: { rev: { increment: 1 } }, select: { rev: true } });
    await tx.chatMessage.updateMany({ where: { room_id, OR: [{ id: m.id }, ...(quoted ? [{ reply_to_id: m.id }] : [])] }, data: { rev } });
  }
}

/** A grey line in the group: who was added, removed or left. */
const note = (tx: Prisma.TransactionClient, roomId: number, body: string) => store(tx, roomId, { body, system: true });

const namesOf = (names: string[]) => (names.length > 5 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} others` : names.join(", "));

const messageSelect = {
  id: true, room_id: true, body: true, voice_seconds: true, system: true, sender_id: true, client_key: true, created_at: true,
  mentions: true, mention_all: true, tags: true, forwarded: true, edited_at: true, deleted_at: true,
  sender: { select: { name: true } },
  reply_to: { select: { id: true, room_id: true, body: true, sender_id: true, created_at: true, deleted_at: true, sender: { select: { name: true } }, room: { select: { name: true } } } },
  reactions: { select: { emoji: true, user_id: true, user: { select: { name: true } } } },
} as const satisfies Prisma.ChatMessageSelect;
type Stored = Prisma.ChatMessageGetPayload<{ select: typeof messageSelect }>;

const messageOut = (m: Stored, me: number) => ({
  id: m.id,
  body: m.body,
  voice_seconds: m.voice_seconds,
  system: m.system,
  sender_id: m.sender_id,
  sender_name: m.sender?.name ?? null,
  created_at: m.created_at,
  tags: m.tags,
  tags_me: m.sender_id !== me && (m.mention_all || m.mentions.includes(me)),
  forwarded: m.forwarded,
  edited: !!m.edited_at,
  deleted: !!m.deleted_at,
  reply: m.reply_to && {
    id: m.reply_to.id,
    sender_id: m.reply_to.sender_id,
    sender_name: m.reply_to.sender?.name ?? null,
    body: m.reply_to.body.slice(0, 200),
    deleted: !!m.reply_to.deleted_at,
    created_at: m.reply_to.created_at,
    /** A private reply: the group it comes from. */
    group: m.reply_to.room_id === m.room_id ? null : m.reply_to.room.name,
  },
  reactions: [...new Set(m.reactions.map((r) => r.emoji))].map((emoji) => {
    const by = m.reactions.filter((r) => r.emoji === emoji);
    return { emoji, count: by.length, mine: by.some((r) => r.user_id === me), names: by.map((r) => r.user.name) };
  }),
  ...(m.sender_id === me && m.client_key ? { key: m.client_key } : {}),
});

/** This person's app or phone has every message sent so far: the second tick. */
const delivered = (userId: number, roomId?: number) => prisma.$executeRaw`
  UPDATE "ChatMember" c SET last_delivered_id = l.id
    FROM (SELECT c2.id AS seat, (SELECT max(m.id) FROM "ChatMessage" m WHERE m.room_id = c2.room_id) AS id
            FROM "ChatMember" c2
           WHERE c2.user_id = ${userId}::int AND c2.left_at IS NULL AND (${roomId ?? null}::int IS NULL OR c2.room_id = ${roomId ?? null}::int)) l
   WHERE c.id = l.seat AND l.id > c.last_delivered_id`;

const mutedNow = (until: Date | null) => (until && until > new Date() ? until : null);

/* ------------------------------------------------------------------ reading */

const companyOf = async (login: number) => (await prisma.user.findUnique({ where: { id: login }, select: { client_id: true } }))?.client_id ?? null;

/** Everyone this person may write to in private: the staff, and a CSM's or Admin's clients. For a client, its contacts. */
export const people = handle(async (req, res) => {
  const me = req.user!;
  const who: Prisma.UserWhereInput = isClient(req) ? await contactsOf(await companyOf(me.id)) : { OR: [STAFF, await clientsOf(me)] };
  const rows = await prisma.user.findMany({ where: { AND: [who, { id: { not: me.id } }] }, select: personSelect, orderBy: { name: "asc" } });
  res.json({ people: rows.map((p) => personOut(req, p)) });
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
  photo_url: string | null;
  other_active: boolean | null;
  other_client: string | null;
  has_client: boolean;
  members: number;
  last_body: string | null;
  last_system: boolean | null;
  last_sender: string | null;
  last_sender_id: number | null;
  unread: number;
  tagged: boolean;
  added: boolean;
  muted_until: Date | null;
}

// Sent as text, so PostgreSQL does not turn it into its own time zone on the way.
const asTimestamp = (d: Date) => Prisma.sql`CAST(${d.toISOString().replace("T", " ").replace("Z", "")}::text AS timestamp)`;

/**
 * Someone else put this person in the group and they have not opened it: the grey line that says so
 * is unread. Later grey lines do not count. `c` is their seat and `r` the chat.
 */
const justAdded = (me: number, c: Prisma.Sql) => Prisma.sql`(r.owner_id IS DISTINCT FROM ${me}::int AND EXISTS (
  SELECT 1 FROM "ChatMessage" n
   WHERE n.room_id = r.id AND n.system AND n.id > ${c}.last_read_id AND n.created_at >= ${c}.joined_at AND n.created_at < ${c}.joined_at + interval '1 minute'))`;

/** Everything the list on the left shows, in one query however many chats there are. */
export const rooms = handle(async (req, res) => {
  const me = req.user!.id;
  await joinByRole({ user: me });
  await delivered(me);
  const cutoff = asTimestamp(chatCutoff());
  const rows = await prisma.$queryRaw<RoomRow[]>`
    SELECT r.id, r.kind::text AS kind, r.status::text AS status, r.name, r.photo_url, r.owner_id, r.reject_reason, r.last_message_at, r.created_at,
           o.id AS other_id, o.name AS other_name, o.role::text AS other_role, o.photo_url AS other_photo, o.is_active AS other_active, oc.name AS other_client,
           EXISTS (SELECT 1 FROM "ChatMember" c JOIN "User" cu ON cu.id = c.user_id AND cu.is_active AND cu.role = 'CLIENT' WHERE c.room_id = r.id AND c.left_at IS NULL) AS has_client,
           (SELECT count(*)::int FROM "ChatMember" c JOIN "User" cu ON cu.id = c.user_id AND cu.is_active WHERE c.room_id = r.id AND c.left_at IS NULL) AS members,
           CASE WHEN l.deleted_at IS NULL THEN l.body ELSE 'This message was deleted' END AS last_body, l.system AS last_system, l.sender_id AS last_sender_id, ls.name AS last_sender,
           (SELECT count(*)::int FROM (
              SELECT 1 FROM "ChatMessage" m
               WHERE m.room_id = r.id AND m.id > me.last_read_id AND m.created_at >= GREATEST(me.joined_at, ${cutoff})
                 AND NOT m.system AND m.deleted_at IS NULL AND m.sender_id IS DISTINCT FROM ${me}::int
               LIMIT 100) x) AS unread,
           EXISTS (SELECT 1 FROM "ChatMessage" m
                    WHERE m.room_id = r.id AND m.id > me.last_read_id AND m.created_at >= GREATEST(me.joined_at, ${cutoff})
                      AND m.deleted_at IS NULL AND m.sender_id IS DISTINCT FROM ${me}::int
                      AND (m.mention_all OR ${me}::int = ANY(m.mentions))) AS tagged,
           ${justAdded(me, Prisma.sql`me`)} AS added,
           me.muted_until
      FROM "ChatMember" me
      JOIN "ChatRoom" r ON r.id = me.room_id
      LEFT JOIN LATERAL (
        SELECT u.* FROM "ChatMember" c JOIN "User" u ON u.id = c.user_id
         WHERE r.kind = 'DIRECT' AND c.room_id = r.id AND c.user_id <> ${me}::int LIMIT 1) o ON true
      LEFT JOIN "Client" oc ON oc.id = o.client_id
      LEFT JOIN LATERAL (
        SELECT m.body, m.system, m.sender_id, m.deleted_at FROM "ChatMessage" m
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
      photo_url: r.photo_url,
      reject_reason: r.reject_reason,
      at: r.last_message_at ?? r.created_at,
      members: r.members,
      mine: r.kind === "GROUP" && r.owner_id === me,
      other: r.kind === "DIRECT" && r.other_id ? { id: r.other_id, name: r.other_name, role: r.other_role, photo_url: r.other_photo, is_active: r.other_active, ...(isClient(req) ? {} : { client: r.other_client }) } : null,
      has_client: r.has_client,
      tagged: r.tagged,
      added: r.added,
      muted_until: mutedNow(r.muted_until),
      last: r.last_body === null ? null : { body: r.last_body.slice(0, 120), system: r.last_system, mine: r.last_sender_id === me, sender: r.last_sender },
      unread: r.unread,
    })),
  });
});

/**
 * Chats with something unread, and those of them that tag this person, for the badge every page
 * shows. Kept light: it is asked often.
 */
export const unread = handle(async (req, res) => {
  const me = req.user!.id;
  await delivered(me); // Every open page asks this, so it also says the app is there.
  const waiting = Prisma.sql`m.room_id = c.room_id AND m.id > c.last_read_id AND m.created_at >= GREATEST(c.joined_at, ${asTimestamp(chatCutoff())})
                      AND NOT m.system AND m.deleted_at IS NULL AND m.sender_id IS DISTINCT FROM ${me}::int`;
  const [row] = await prisma.$queryRaw<{ n: number; tagged: number }[]>`
    SELECT count(*)::int AS n,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "ChatMessage" m WHERE ${waiting} AND (m.mention_all OR ${me}::int = ANY(m.mentions))))::int AS tagged
      FROM "ChatMember" c JOIN "ChatRoom" r ON r.id = c.room_id AND r.status = 'ACTIVE'
     WHERE c.user_id = ${me}::int AND c.left_at IS NULL
       AND (EXISTS (SELECT 1 FROM "ChatMessage" m WHERE ${waiting}) OR ${justAdded(me, Prisma.sql`c`)})`;
  res.json({ chats: row?.n ?? 0, tagged: row?.tagged ?? 0 });
});

/** A chat's heading and people. An Admin may open any group this way, without its messages. */
export const room = handle(async (req, res) => {
  const id = idOf(req.params.id);
  const me = req.user!.id;
  await joinByRole({ room: id });
  const r = await prisma.chatRoom.findUnique({
    where: { id },
    include: { owner: { select: { id: true, name: true, is_active: true } }, members: { where: { left_at: null }, select: { muted_until: true, user: { select: personSelect } } } },
  });
  const seat = r?.members.find((m) => m.user.id === me);
  const inIt = !!seat;
  if (!r || (!inIt && !(r.kind === "GROUP" && isAdmin(req)))) throw new Refused(403, NO_CHAT);
  const everyone = r.members.map((m) => personOut(req, m.user));
  const other = r.kind === "DIRECT" ? (everyone.find((u) => u.id !== me) ?? null) : null;
  res.json({
    id: r.id,
    kind: r.kind,
    status: r.status,
    name: r.kind === "GROUP" ? r.name : (other?.name ?? "Chat"),
    photo_url: r.photo_url,
    owner: r.owner,
    // How the group was set up is the staff's business.
    auto_roles: isClient(req) ? [] : r.auto_roles,
    reject_reason: r.reject_reason,
    keep_days: CHAT_KEEP_DAYS,
    other,
    has_client: r.members.some((m) => m.user.role === "CLIENT" && m.user.is_active),
    /** Why nobody can write here any more, or null. */
    closed: other && other.is_active && !(await mayWriteIds(me, other.id)) ? closedText(isClient(req)) : null,
    member: inIt,
    muted_until: mutedNow(seat?.muted_until ?? null),
    can_manage: r.kind === "GROUP" && r.status === "ACTIVE" && (r.owner_id === me || isAdmin(req)),
    members: r.kind === "GROUP" ? everyone.filter((u) => u.is_active).sort((a, b) => Number(b.id === r.owner_id) - Number(a.id === r.owner_id) || a.name.localeCompare(b.name)) : [],
  });
});

const pageSchema = z.object({
  before: idSchema.optional(),
  after: z.coerce.number().int().min(0).max(2_147_483_647).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
  rev: z.coerce.number().int().min(0).max(2_147_483_647).optional(),
});
const MAX_CHANGED = 200;

/**
 * Oldest first. `before` pages back; `after` brings what came since, for an open chat, and with
 * `rev` also the older messages changed since then. `seen` says how far everyone else has got.
 */
export const messages = handle(async (req, res) => {
  // The room's rev is read before its messages, so a change made in between is only sent twice.
  const member = await mine(req, idOf(req.params.id));
  const me = req.user!.id;
  const q = parse(pageSchema, req.query);
  const newer = q.after !== undefined;
  const mayRead = readable(member);
  const [rows, edits, [seen]] = await Promise.all([
    prisma.chatMessage.findMany({
      where: { ...mayRead, ...(newer ? { id: { gt: q.after } } : q.before ? { id: { lt: q.before } } : {}) },
      select: messageSelect,
      orderBy: { id: newer ? "asc" : "desc" },
      take: q.limit + 1,
    }),
    newer && q.rev !== undefined && q.rev < member.room.rev
      ? prisma.chatMessage.findMany({ where: { ...mayRead, id: { lte: q.after }, rev: { gt: q.rev } }, select: { ...messageSelect, rev: true }, orderBy: { rev: "asc" }, take: MAX_CHANGED })
      : [],
    prisma.$queryRaw<{ read_id: number | null; delivered_id: number | null }[]>`
      SELECT min(c.last_read_id) AS read_id, min(GREATEST(c.last_read_id, c.last_delivered_id)) AS delivered_id
        FROM "ChatMember" c JOIN "User" u ON u.id = c.user_id AND u.is_active
       WHERE c.room_id = ${member.room_id}::int AND c.left_at IS NULL AND c.user_id <> ${me}::int`,
  ]);
  const more = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  if (!newer) page.reverse();
  const pinned = member.room.pinned;
  res.json({
    messages: page.map((m) => messageOut(m, me)),
    changed: edits.map((m) => messageOut(m, me)),
    rev: edits.length === MAX_CHANGED ? edits.at(-1)!.rev : member.room.rev,
    more,
    read_id: member.last_read_id,
    seen: { read_id: seen?.read_id ?? 0, delivered_id: seen?.delivered_id ?? 0 },
    pinned: pinned && pinned.created_at >= mayRead.created_at.gte ? { id: pinned.id, body: pinned.body.slice(0, 200), sender_name: pinned.sender?.name ?? null } : null,
  });
});

/** The words in this chat's last 15 days, newest first. */
export const search = handle(async (req, res) => {
  const member = await mine(req, idOf(req.params.id));
  const { q } = parse(z.object({ q: z.string().trim().min(2, "Write at least 2 letters.").max(100) }), req.query);
  const rows = await prisma.chatMessage.findMany({
    where: { ...readable(member), system: false, deleted_at: null, voice_seconds: null, body: { contains: q.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" } },
    select: messageSelect,
    orderBy: { id: "desc" },
    take: 50,
  });
  res.json({ messages: rows.map((m) => messageOut(m, req.user!.id)) });
});

/** A message in this chat that this member may read and that is still there. */
async function messageIn(req: Request, member: Seat, id: number) {
  const m = await prisma.chatMessage.findFirst({ where: { ...readable(member), id, system: false, deleted_at: null }, select: { ...messageSelect, voice: { select: { mime: true } } } });
  if (!m) throw new Refused(404, "This message is no longer there.");
  return m;
}

/** Who got a message and who read it, for its sender only (owner, 2026-12-27). */
export const info = handle(async (req, res) => {
  const member = await mine(req, idOf(req.params.id));
  const m = await messageIn(req, member, idOf(req.params.messageId));
  if (m.sender_id !== req.user!.id) throw new Refused(403, "Only the sender sees who read a message.");
  const [people, reads] = await Promise.all([
    prisma.chatMember.findMany({
      // Those who joined later never got it.
      where: { room_id: member.room_id, left_at: null, joined_at: { lte: m.created_at }, user_id: { not: m.sender_id! }, user: { is_active: true } },
      select: { last_read_id: true, last_delivered_id: true, user: { select: personSelect } },
      orderBy: { user: { name: "asc" } },
    }),
    prisma.chatRead.groupBy({ by: ["user_id"], where: { room_id: member.room_id, up_to_id: { gte: m.id } }, _min: { at: true } }),
  ]);
  const at = new Map(reads.map((r) => [r.user_id, r._min.at]));
  const did = (test: (p: (typeof people)[number]) => boolean) => people.filter(test).map((p) => ({ ...personOut(req, p.user), at: p.last_read_id >= m.id ? (at.get(p.user.id) ?? null) : null }));
  res.json({
    read: did((p) => p.last_read_id >= m.id).sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0)),
    delivered: did((p) => p.last_read_id < m.id && p.last_delivered_id >= m.id),
    waiting: did((p) => p.last_read_id < m.id && p.last_delivered_id < m.id),
  });
});

/** An order number written in a chat, as a link. The order's own page checks who may open it. */
export const order = handle(async (req, res) => {
  const found = await prisma.order.findUnique({ where: { order_no: String(req.params.no).toUpperCase() }, select: { id: true, client_id: true } });
  // A client learns of no order but its own.
  if (!found || (isClient(req) && (found.client_id === null || found.client_id !== (await companyOf(req.user!.id))))) throw new Refused(404, "There is no order with this number.");
  res.json({ id: found.id });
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
  reply_to: idSchema.optional(),
  mentions: z.array(idSchema).max(1000).default([]),
});
const voiceSchema = z.object({
  seconds: z.coerce.number().int().min(1, "The recording is too short.").max(VOICE_MAX_SECONDS, "A voice message can be up to 3 minutes long."),
  key: keySchema,
  reply_to: idSchema.optional(),
});

export const send = handle(async (req, res) => {
  const member = await mine(req, idOf(req.params.id));
  const { body, key, reply_to, mentions } = parse(sendSchema, req.body);
  const { status, message } = await deliver(req, member, { body, key, reply_to, picked: mentions });
  res.status(status).json(message);
});

/** The recording is the request's body; its length and key are in the address. */
export const sendVoice = handle(async (req, res) => {
  const member = await mine(req, idOf(req.params.id));
  const { seconds, key, reply_to } = parse(voiceSchema, req.query);
  const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const mime = voiceType(data);
  if (!mime) throw new Refused(400, "This recording cannot be used. Please record it again.");
  const { status, message } = await deliver(req, member, { body: voiceLabel(seconds), key, reply_to, voice: { seconds, mime, data } });
  res.status(status).json(message);
});

interface Draft {
  body: string;
  key: string;
  voice?: Voice;
  reply_to?: number;
  picked?: number[];
  forwarded?: boolean;
}

/**
 * The message being answered. In a personal chat it may be one the other person wrote in a group
 * both are in: a private reply. Anything else would show words to someone who could not read them.
 * Null when it has gone in the meantime: the answer is then sent without it.
 */
async function answered(req: Request, member: Seat, id: number, otherId?: number) {
  const m = await prisma.chatMessage.findFirst({ where: { id, system: false, deleted_at: null }, select: { id: true, room_id: true, sender_id: true, created_at: true, room: { select: { kind: true } } } });
  if (!m) return null;
  if (m.room_id !== member.room_id && (member.room.kind !== "DIRECT" || m.room.kind !== "GROUP" || m.sender_id !== otherId)) throw new Refused(409, "This message cannot be answered here.");
  const seat = m.room_id === member.room_id ? member : await mine(req, m.room_id);
  return m.created_at < readable(seat).created_at.gte ? null : m;
}

const taggable = (roomId: number) =>
  prisma.chatMember
    .findMany({ where: { room_id: roomId, left_at: null, user: { is_active: true } }, select: { user: { select: { id: true, name: true } } } })
    .then((rows) => rows.map((r) => r.user));

const noTags = () => ({ mentions: [] as number[], mention_all: false, tags: [] as string[] });

async function deliver(req: Request, member: Seat, draft: Draft) {
  const me = req.user!;
  const roomId = member.room_id;
  const { body, key, voice } = draft;
  const group = member.room.kind === "GROUP";
  let otherId: number | undefined;
  if (group) {
    await joinByRole({ room: roomId });
  } else {
    const other = await prisma.chatMember.findFirst({ where: { room_id: roomId, user_id: { not: me.id } }, select: { user: { select: { id: true, is_active: true, role: true } } } });
    if (!other?.user.is_active) throw new Refused(409, "This person's login is switched off, so they cannot get messages.");
    otherId = other.user.id;
    if ((isClient(req) || other.user.role === "CLIENT") && !(await mayWriteIds(me.id, otherId))) throw new Refused(409, closedText(isClient(req)));
  }
  const original = draft.reply_to ? await answered(req, member, draft.reply_to, otherId) : null;
  // A forwarded message tags nobody: it was written for others.
  const tags = group && !voice && !draft.forwarded && body.includes("@") ? findTags(body, await taggable(roomId), draft.picked) : noTags();
  tags.mentions = tags.mentions.filter((id) => id !== me.id);
  try {
    const m = await prisma.$transaction((tx) => store(tx, roomId, { sender_id: me.id, body, client_key: key, voice, reply_to_id: original?.id, forwarded: !!draft.forwarded, ...tags }));
    void alertMembers(member.room, me, { ...m, answers: original?.sender_id }).catch((err) => console.warn("[chat] alert:", (err as Error).message));
    return { status: 201, message: messageOut(m, me.id) };
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") throw err;
    const again = await prisma.chatMessage.findUnique({ where: { sender_id_client_key: { sender_id: me.id, client_key: key } }, select: messageSelect });
    if (again?.room_id !== roomId) throw new Refused(409, "Not sent. Please try again.");
    return { status: 200, message: messageOut(again, me.id) };
  }
}

const EDIT_MINUTES = 15;
const DELETE_MINUTES = 60;
const REACTIONS = ["👍", "🙏", "✅", "❤️", "😂", "😮", "👏", "❌"] as const;

/** An own message, still within the time it may be changed. */
async function ownMessage(req: Request, minutes: number, late: string) {
  const member = await mine(req, idOf(req.params.id));
  const m = await messageIn(req, member, idOf(req.params.messageId));
  if (m.sender_id !== req.user!.id) throw new Refused(403, "You can only change your own messages.");
  if (Date.now() - m.created_at.getTime() > minutes * 60_000) throw new Refused(409, late);
  return { member, m };
}

export const edit = handle(async (req, res) => {
  const { body, mentions } = parse(sendSchema.pick({ body: true, mentions: true }), req.body);
  const { member, m } = await ownMessage(req, EDIT_MINUTES, "A message can be edited for 15 minutes after it is sent.");
  if (m.voice || m.forwarded) throw new Refused(409, "Only a message you wrote yourself can be edited.");
  const me = req.user!;
  const tags = member.room.kind === "GROUP" ? findTags(body, await taggable(member.room_id), [...mentions, ...m.mentions]) : noTags();
  tags.mentions = tags.mentions.filter((id) => id !== me.id);
  const saved = await prisma.$transaction(async (tx) => {
    await changed(tx, m, true);
    const { count } = await tx.chatMessage.updateMany({ where: { id: m.id, deleted_at: null }, data: { body, edited_at: new Date(), ...tags } });
    if (!count) throw new Refused(404, "This message is no longer there.");
    return tx.chatMessage.findUniqueOrThrow({ where: { id: m.id }, select: messageSelect });
  });
  // Only people the edit tags for the first time are told.
  if ((tags.mentions.length || tags.mention_all) && !m.mention_all) {
    const others = (await taggable(member.room_id)).map((u) => u.id).filter((id) => !m.mentions.includes(id) && (tags.mention_all || tags.mentions.includes(id)));
    if (others.length) void alertMembers(member.room, me, saved, others).catch((err) => console.warn("[chat] alert:", (err as Error).message));
  }
  res.json(messageOut(saved, me.id));
});

/** For everyone: the words, the recording and the reactions go at once; "This message was deleted" stays. */
export const removeMessage = handle(async (req, res) => {
  const { m } = await ownMessage(req, DELETE_MINUTES, "A message can be deleted for everyone for 1 hour after it is sent.");
  await prisma.$transaction(async (tx) => {
    await changed(tx, m, true);
    await tx.chatVoice.deleteMany({ where: { message_id: m.id } });
    await tx.chatReaction.deleteMany({ where: { message_id: m.id } });
    await tx.chatRoom.updateMany({ where: { id: m.room_id, pinned_id: m.id }, data: { pinned_id: null } });
    await tx.chatMessage.update({ where: { id: m.id }, data: { body: "", voice_seconds: null, deleted_at: new Date(), ...noTags() } });
  });
  res.json({ message: "Deleted for everyone" });
});

/** One emoji per person; null takes it away. */
export const react = handle(async (req, res) => {
  const { emoji } = parse(z.object({ emoji: z.enum(REACTIONS).nullable() }), req.body);
  const m = await messageIn(req, await mine(req, idOf(req.params.id)), idOf(req.params.messageId));
  const key = { message_id: m.id, user_id: req.user!.id };
  const saved = await prisma.$transaction(async (tx) => {
    await changed(tx, m, false);
    await tx.chatReaction.deleteMany({ where: key });
    // Checked again now that the room is held: it may have been deleted in the meantime.
    if (emoji && (await tx.chatMessage.count({ where: { id: m.id, deleted_at: null } }))) await tx.chatReaction.create({ data: { ...key, emoji } });
    return tx.chatMessage.findUniqueOrThrow({ where: { id: m.id }, select: messageSelect });
  });
  res.json(messageOut(saved, req.user!.id));
});

/** Sends a copy to other chats and people. The copy is a new message, with 15 days of its own. */
export const forward = handle(async (req, res) => {
  const b = parse(
    z.object({ rooms: z.array(idSchema).max(10).default([]), people: z.array(idSchema).max(10).default([]), key: z.string().min(8).max(40) }).refine((x) => x.rooms.length + x.people.length > 0, "Pick someone to send it to.").refine((x) => x.rooms.length + x.people.length <= 10, "Forward to at most 10 at a time."),
    req.body,
  );
  const m = await messageIn(req, await mine(req, idOf(req.params.id)), idOf(req.params.messageId));
  const recording = m.voice ? await prisma.chatVoice.findUnique({ where: { message_id: m.id } }) : null;
  const voice = recording ? { seconds: m.voice_seconds!, mime: recording.mime, data: Buffer.from(recording.data) } : undefined;
  const targets = new Set(b.rooms);
  for (const id of new Set(b.people)) targets.add(await directRoom(req.user!.id, id));
  let sent = 0;
  let problem = "";
  for (const roomId of targets) {
    try {
      await deliver(req, await mine(req, roomId), { body: m.body, key: `${b.key}-${roomId}`, voice, forwarded: true });
      sent++;
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      problem = err.message;
    }
  }
  if (!sent) throw new Refused(409, problem || "Not sent. Please try again.");
  res.status(201).json({ sent, failed: targets.size - sent });
});

/** The group's owner, or an Admin in the group, keeps one message at the top; null takes it away. */
export const pin = handle(async (req, res) => {
  const member = await mine(req, idOf(req.params.id));
  const { message_id } = parse(z.object({ message_id: idSchema.nullable() }), req.body);
  if (member.room.kind !== "GROUP" || (member.room.owner_id !== req.user!.id && !isAdmin(req))) throw new Refused(403, "Only the group's owner or the Admin can pin a message.");
  if (message_id) await messageIn(req, member, message_id);
  await prisma.$transaction(async (tx) => {
    await tx.chatRoom.update({ where: { id: member.room_id }, data: { pinned_id: message_id } });
    if (message_id && message_id !== member.room.pinned_id) await note(tx, member.room_id, `${req.user!.name} pinned a message`);
  });
  res.json({ message: message_id ? "Pinned" : "Unpinned" });
});

const MUTE_HOURS = { "8h": 8, "1w": 7 * 24, always: 100 * 365 * 24 } as const;

export const mute = handle(async (req, res) => {
  const member = await mine(req, idOf(req.params.id));
  const { until } = parse(z.object({ until: z.enum(["8h", "1w", "always", "off"]) }), req.body);
  await prisma.chatMember.update({ where: { id: member.id }, data: { muted_until: until === "off" ? null : new Date(Date.now() + MUTE_HOURS[until] * 3_600_000) } });
  res.json({ message: until === "off" ? "Alerts are on" : "Muted" });
});

/** A phone that got the alert says so, with the app closed (public/sw.js). */
export const reached = handle(async (req, res) => {
  await delivered(req.user!.id, idOf(req.params.id));
  res.json({ message: "Delivered" });
});

export const read = handle(async (req, res) => {
  const { last_id } = parse(z.object({ last_id: idSchema }), req.body);
  const roomId = idOf(req.params.id);
  const me = req.user!.id;
  // Only ever forward, and never past what the chat holds. The time is kept for "Read by".
  await prisma.$executeRaw`
    WITH moved AS (
      UPDATE "ChatMember" SET last_read_id = LEAST(${last_id}::int, COALESCE((SELECT max(id) FROM "ChatMessage" WHERE room_id = ${roomId}::int), 0))
       WHERE room_id = ${roomId}::int AND user_id = ${me}::int AND left_at IS NULL AND last_read_id < ${last_id}::int
      RETURNING room_id, user_id, last_read_id)
    INSERT INTO "ChatRead" (room_id, user_id, up_to_id, at) SELECT room_id, user_id, last_read_id, now() AT TIME ZONE 'UTC' FROM moved`;
  res.json({ message: "Read" });
});

/** The one chat of these two people, made the first time. */
async function directRoom(me: number, user_id: number) {
  if (user_id === me) throw new Refused(400, "Pick someone else to message.");
  const party = { id: true, role: true, client_id: true } as const;
  const [mine, other] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: me }, select: party }),
    prisma.user.findFirst({ where: { id: user_id, is_active: true, deleted_at: null }, select: party }),
  ]);
  // The same words for a client and someone who does not exist: it tells nobody who our clients or staff are.
  if (!other || !(await mayWrite(mine, other))) throw new Refused(404, "This person cannot get messages.");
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
  return found!.id;
}

export const direct = handle(async (req, res) => {
  const { user_id } = parse(z.object({ user_id: idSchema }), req.body);
  res.json({ id: await directRoom(req.user!.id, user_id) });
});

/* ------------------------------------------------------------------ groups */

const staffRole = z.nativeEnum(Role).refine((r) => r !== "CLIENT", "A client is added by name, never by role.");
const nameSchema = z.string().trim().min(2, "Give the group a name.").max(60, "Keep the name under 60 letters.");
const idsSchema = z.array(idSchema).max(1000);
const groupSchema = z.object({ name: nameSchema, member_ids: idsSchema.default([]), auto_roles: z.array(staffRole).default([]) });

/** Those of `ids` this person may put in a group: anyone on the staff, unless `clientsOnly`, and the clients they look after. */
const addable = async (req: Request, ids: number[], clientsOnly = false, db: Db = prisma) => {
  const theirs = await clientsOf(req.user!);
  return db.user.findMany({ where: { AND: [{ id: { in: ids } }, clientsOnly ? theirs : { OR: [STAFF, theirs] }] }, select: { id: true, name: true, role: true } });
};
/** In the grey lines of a group a client is named as one, without its company: another client may read it. */
const named = (u: { name: string; role: string }) => (u.role === "CLIENT" ? `${u.name} (Client)` : u.name);

/** Every group, for the Admin: the ones waiting first. Names and people, no messages. */
export const allGroups = handle(async (_req, res) => {
  const rows = await prisma.chatRoom.findMany({
    where: { kind: "GROUP", status: { in: ["PENDING", "ACTIVE"] } },
    select: {
      id: true, name: true, status: true, auto_roles: true, created_at: true,
      owner: { select: { id: true, name: true, role: true, is_active: true } },
      members: { where: { left_at: null, user: { is_active: true } }, select: { user: { select: { id: true, name: true, role: true, client: { select: { name: true } } } } } },
    },
    orderBy: [{ status: "asc" }, { name: "asc" }],
  });
  res.json({ groups: rows.map((g) => ({ ...g, members: g.members.map(({ user: { client, ...u } }) => ({ ...u, client: client?.name ?? null })) })) });
});

export const createGroup = handle(async (req, res) => {
  const me = req.user!;
  const b = parse(groupSchema, req.body);
  const others = (await addable(req, b.member_ids)).filter((u) => u.id !== me.id);
  const clients = others.filter((u) => u.role === "CLIENT").length;
  if (!others.length && !b.auto_roles.length) throw new Refused(400, "Pick at least one person or role.");
  const approved = isAdmin(req);
  const made = await prisma.$transaction(async (tx) => {
    const room = await tx.chatRoom.create({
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
    await resolveReturn(tx, req, "chat_group", room.id);
    return room;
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
        body: `${me.name} (${ROLE_LABEL[me.role] ?? me.role}) asks for a group with ${others.length + 1} ${others.length ? "people" : "person"}${clients ? `, ${clients} of them from a client` : ""}${b.auto_roles.length ? `, joined by every ${b.auto_roles.map((r) => ROLE_LABEL[r]).join(", ")}` : ""}. Approve or reject it in Approvals.`,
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
  // They are in it from now, not from when it was asked for.
  await prisma.chatMember.updateMany({ where: { room_id: roomId, left_at: null }, data: { joined_at: new Date() } });
  const r = await prisma.chatRoom.findUniqueOrThrow({ where: { id: roomId }, include: { owner: { select: { name: true } }, members: { where: { left_at: null, user: { is_active: true } }, select: { user_id: true } } } });
  await prisma.$transaction((tx) => note(tx, roomId, `${r.owner?.name ?? byName} created this group`));
  tellAdded(r, r.members.map((m) => m.user_id).filter((id) => id !== byId && id !== r.owner_id), r.owner?.name ?? byName);
}

/** Sent after the answer, so a slow phone service holds up nobody. */
const tellAdded = (r: { id: number; name: string | null }, ids: number[], by: string) =>
  void alertAdded(r, ids, by).catch((err) => console.warn("[chat] alert:", (err as Error).message));

/** Only one decision counts, however many Admins press at once. */
async function decide(req: Request, data: Prisma.ChatRoomUncheckedUpdateManyInput, db: Db = prisma) {
  const id = idOf(req.params.id);
  const { count } = await db.chatRoom.updateMany({ where: { id, kind: "GROUP", status: "PENDING" }, data: { ...data, decided_by: req.user!.id, decided_at: new Date() } });
  if (!count) throw new Refused(409, "This group was already decided.");
  return db.chatRoom.findUniqueOrThrow({ where: { id } });
}

export const approve = handle(async (req, res) => {
  const r = await decide(req, { status: "ACTIVE" });
  await opened(r.id, req.user!.id, req.user!.name);
  if (r.owner_id) await notifyUser(r.owner_id, `Group approved: ${r.name}`, "Your group is ready. You can add and remove its members.", "success", null, `chat/${r.id}`);
  res.json({ id: r.id, status: r.status });
});

export const reject = handle(async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3, "Write the reason.").max(300) }), req.body);
  const { r, back } = await prisma.$transaction(async (tx) => {
    const r = await decide(req, { status: "REJECTED", reject_reason: reason }, tx);
    const back = sendsBack(req) ? await recordReturn(tx, { source: "chat_group", ref_id: r.id, note: reason, returned_by: req.user!.id, user_id: r.owner_id }) : null;
    return { r, back };
  });
  if (back) await tellSentBack(back, req.user!, `chat group ${r.name}`);
  else if (r.owner_id) await notifyUser(r.owner_id, `Group rejected: ${r.name}`, `Reason: ${reason}`, "warning", null, `chat/${r.id}`);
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
  await dropPhoto(r.photo_key);
  res.json({ message: "Group deleted" });
});

const dropPhoto = async (key: string | null) => {
  if (key) await objectStore?.remove(key).catch((err) => console.error("Could not remove a group's old photo", err));
};

/** The group's picture: the browser has already shrunk it, and its type is read from its bytes. */
export const setGroupPhoto = handle(async (req, res) => {
  const r = await managed(req);
  if (!objectStore) throw new Refused(503, "Photo uploads are not set up yet. Ask the admin.");
  const data = Buffer.isBuffer(req.body) ? req.body : null;
  if (!data?.length) throw new Refused(400, "Choose a picture.");
  const mime = detectFileType(data);
  if (mime !== "image/jpeg" && mime !== "image/png" && mime !== "image/webp") throw new Refused(415, "Use a JPG, PNG or WEBP picture.");
  // A new key and URL for each picture, so browsers can keep one for good and still see a new one at once.
  const version = createHash("sha256").update(data).digest("hex").slice(0, 12);
  const photo_key = `chat-groups/${r.id}-${version}`;
  const photo_url = `/chat/groups/${r.id}/photo?v=${version}`;
  if (photo_key !== r.photo_key) {
    await objectStore.put(photo_key, data, mime);
    await prisma.$transaction(async (tx) => {
      await tx.chatRoom.update({ where: { id: r.id }, data: { photo_key, photo_url } });
      await note(tx, r.id, `${req.user!.name} changed the group photo`);
    });
    await dropPhoto(r.photo_key);
  }
  res.json({ photo_url });
});

export const removeGroupPhoto = handle(async (req, res) => {
  const r = await managed(req);
  if (r.photo_key) {
    await prisma.$transaction(async (tx) => {
      await tx.chatRoom.update({ where: { id: r.id }, data: { photo_key: null, photo_url: null } });
      await note(tx, r.id, `${req.user!.name} removed the group photo`);
    });
    await dropPhoto(r.photo_key);
  }
  res.json({ photo_url: null });
});

/** For the group's members, and the Admin, who may see any group's heading. */
export const groupPhoto = handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!isAdmin(req)) await mine(req, id);
  const r = await prisma.chatRoom.findUnique({ where: { id }, select: { photo_key: true } });
  const data = r?.photo_key && objectStore ? await objectStore.get(r.photo_key) : null;
  if (!data) throw new Refused(404, "No picture");
  res
    .set({ "Content-Type": detectFileType(data) ?? "application/octet-stream", "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" })
    .end(data);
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

/**
 * The group's owner and the Admin add anyone on the staff. Whoever looks after a client adds it to
 * any group they are in themselves, whoever runs it (owner, 2026-12-31).
 */
export const addMembers = handle(async (req, res) => {
  const seat = await prisma.chatMember.findFirst({ where: { room_id: idOf(req.params.id), user_id: req.user!.id, left_at: null, room: { kind: "GROUP", status: "ACTIVE" } }, include: { room: true } });
  const runs = isAdmin(req) || seat?.room.owner_id === req.user!.id;
  const r = runs || !seat ? await managed(req) : seat.room;
  const { member_ids } = parse(z.object({ member_ids: idsSchema.min(1, "Pick at least one person.") }), req.body);
  const allowed = await addable(req, member_ids, !runs);
  if (!runs && allowed.length < new Set(member_ids).size) throw new Refused(403, "Only the group's owner or the Admin can add staff. You can add your own clients.");
  const added = await prisma.$transaction(async (tx) => {
    const inIt = new Set((await tx.chatMember.findMany({ where: { room_id: r.id, left_at: null }, select: { user_id: true } })).map((m) => m.user_id));
    const fresh = allowed.filter((u) => !inIt.has(u.id));
    if (!fresh.length) return [];
    const last = await tx.chatMessage.aggregate({ where: { room_id: r.id }, _max: { id: true } });
    const state = { joined_at: new Date(), last_read_id: last._max.id ?? 0 };
    // Someone who was in it before comes back, and reads from now on only.
    await tx.chatMember.updateMany({ where: { room_id: r.id, user_id: { in: fresh.map((u) => u.id) } }, data: { ...state, left_at: null } });
    await tx.chatMember.createMany({ data: fresh.map((u) => ({ room_id: r.id, user_id: u.id, ...state })), skipDuplicates: true });
    await note(tx, r.id, `${req.user!.name} added ${namesOf(fresh.map(named))}`);
    return fresh;
  });
  tellAdded(r, added.map((u) => u.id).filter((id) => id !== req.user!.id), req.user!.name);
  res.json({ added: added.length });
});

/** Removes someone, or leaves when it is the person themself. Whoever may add a client may take it out again. */
export const removeMember = handle(async (req, res) => {
  const userId = idOf(req.params.userId);
  const leaving = userId === req.user!.id;
  const ownClient = !leaving && (await addable(req, [userId], true)).length > 0 && (await prisma.chatMember.count({ where: { room_id: idOf(req.params.id), user_id: req.user!.id, left_at: null } })) > 0;
  const r = leaving || ownClient ? (await mine(req, idOf(req.params.id))).room : await managed(req);
  if (r.kind !== "GROUP") throw new Refused(400, "A personal chat has no members to remove.");
  if (r.owner_id === userId) throw new Refused(409, leaving ? "You run this group. Choose a new owner first, or delete the group." : "Choose a new owner before removing this one.");
  const { count } = await prisma.chatMember.updateMany({ where: { room_id: r.id, user_id: userId, left_at: null }, data: { left_at: new Date() } });
  if (count) {
    const who = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    await prisma.$transaction((tx) => note(tx, r.id, leaving ? `${req.user!.name} left` : `${req.user!.name} removed ${who?.name ?? "someone"}`));
  }
  res.json({ message: leaving ? "You left the group" : "Removed" });
});
