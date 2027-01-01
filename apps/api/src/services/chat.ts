import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { ringChat } from "./live.service";
import { pushNotifications } from "./push.service";

/**
 * Staff chat (owner, 2026-12-27): personal messages, and groups the Admin approves. Every message
 * is deleted for good 15 days after it was sent. Only a chat's members can read it, the Admin too.
 */
export const CHAT_KEEP_DAYS = 15;
const DAY = 86_400_000;

/** Messages from before this moment are gone, also in the hour before the clean-up removes them. */
export const chatCutoff = (now = new Date()) => new Date(now.getTime() - CHAT_KEEP_DAYS * DAY);

/** Voice messages: at most 3 minutes, and room for a phone that records at a high quality. */
export const VOICE_MAX_SECONDS = 180;
export const VOICE_MAX_BYTES = 4 * 1024 * 1024;

/** The recording's real type, from its first bytes: what Android, computers and iPhones record. */
export function voiceType(b: Buffer): "audio/webm" | "audio/mp4" | "audio/ogg" | null {
  if (b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x1a45dfa3) return "audio/webm";
  if (b.toString("latin1", 4, 8) === "ftyp") return "audio/mp4";
  if (b.toString("latin1", 0, 4) === "OggS") return "audio/ogg";
  return null;
}

/** What the list of chats and the alert show for a voice message. */
export const voiceLabel = (seconds: number) => `🎤 Voice message (${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")})`;

/** Deletes messages for good; a voice message's recording goes with its row (ON DELETE CASCADE). */
export async function deleteOldChat(now = new Date()): Promise<number> {
  const { count } = await prisma.chatMessage.deleteMany({ where: { created_at: { lt: chatCutoff(now) } } });
  // A read from before then is only about messages that are gone.
  await prisma.chatRead.deleteMany({ where: { at: { lt: chatCutoff(now) } } });
  return count;
}

let timer: NodeJS.Timeout | null = null;

export function startChatCleanup() {
  if (timer) return;
  const tick = () => void deleteOldChat().catch((err) => console.error("[chat] cleanup:", err));
  timer = setInterval(tick, 3_600_000);
  timer.unref();
  setTimeout(tick, 60_000).unref();
}

/**
 * Puts people into the groups their role joins by itself. Someone who left or was removed keeps
 * their row, so they are not brought back.
 */
export async function joinByRole(only: { user?: number; room?: number }, db: Prisma.TransactionClient | typeof prisma = prisma) {
  await db.$executeRaw`
    INSERT INTO "ChatMember" ("room_id", "user_id", "joined_at", "last_read_id")
    SELECT r.id, u.id, now() AT TIME ZONE 'UTC', COALESCE((SELECT max(m.id) FROM "ChatMessage" m WHERE m.room_id = r.id), 0)
      FROM "ChatRoom" r
      JOIN "User" u ON u.is_active AND u.deleted_at IS NULL AND u.role <> 'CLIENT'
       AND (u.role = ANY(r.auto_roles) OR u.extra_roles && r.auto_roles)
     WHERE r.kind = 'GROUP' AND r.status = 'ACTIVE' AND cardinality(r.auto_roles) > 0
       AND (${only.user ?? null}::int IS NULL OR u.id = ${only.user ?? null}::int)
       AND (${only.room ?? null}::int IS NULL OR r.id = ${only.room ?? null}::int)
       AND NOT EXISTS (SELECT 1 FROM "ChatMember" x WHERE x.room_id = r.id AND x.user_id = u.id)
    ON CONFLICT DO NOTHING`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Who a message tags: "@Asha" for a member, "@everyone" for all. `picked` are the people chosen
 * from the list while typing, which settles two members with the same name. A full name goes
 * before a shorter one inside it ("@Ravi Kumar" does not tag Ravi).
 */
export function findTags(body: string, members: { id: number; name: string }[], picked: number[] = []) {
  const byName = new Map<string, number[]>();
  for (const m of members) {
    const name = m.name.trim().toLowerCase();
    if (name) byName.set(name, [...(byName.get(name) ?? []), m.id]);
  }
  const names = [...byName.keys(), "everyone"].sort((a, b) => b.length - a.length).map(escapeRe);
  const mentions = new Set<number>();
  const tags = new Set<string>();
  let mention_all = false;
  for (const [text, name] of body.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])@(${names.join("|")})(?![\\p{L}\\p{N}])`, "giu"))) {
    const ids = byName.get(name!.toLowerCase());
    if (ids) {
      const chosen = ids.filter((id) => picked.includes(id));
      for (const id of chosen.length ? chosen : ids) mentions.add(id);
    } else mention_all = true;
    tags.add(text);
  }
  return { mentions: [...mentions], mention_all, tags: [...tags] };
}

export interface Alerted {
  id: number;
  body: string;
  mentions: number[];
  mention_all: boolean;
  /** Who wrote the message this one answers. */
  answers?: number | null;
}

/**
 * Push alerts to the others in the chat, saying who wrote, where and what. Everyone is sent one:
 * only the device knows if the chat is on its screen (public/sw.js). Someone tagged or answered
 * gets an alert of its own that a later message does not replace, also from a muted chat. Chat is
 * never listed in the bell (owner, 2027-01-01): the count on the Chat button and this one alert
 * are all a message gives.
 */
export async function alertMembers(room: { id: number; kind: string; name: string | null }, sender: { id: number; name: string }, m: Alerted, only?: number[]) {
  const members = await prisma.$queryRaw<{ user_id: number; muted: boolean; unread: number }[]>`
    SELECT c.user_id, COALESCE(c.muted_until > now() AT TIME ZONE 'UTC', false) AS muted,
           (SELECT count(*)::int FROM (
              SELECT 1 FROM "ChatMessage" x
               WHERE x.room_id = c.room_id AND x.id > c.last_read_id AND x.created_at >= c.joined_at
                 AND NOT x.system AND x.deleted_at IS NULL AND x.sender_id IS DISTINCT FROM c.user_id
               LIMIT 100) n) AS unread
      FROM "ChatMember" c JOIN "User" u ON u.id = c.user_id AND u.is_active
     WHERE c.room_id = ${room.id}::int AND c.left_at IS NULL AND c.user_id <> ${sender.id}::int`;
  const group = room.kind === "GROUP";
  const name = room.name ?? "the group";
  const people = only ? members.filter((x) => only.includes(x.user_id)) : members;
  const tagged = (id: number) => m.mention_all || m.mentions.includes(id);

  const link = `chat/${room.id}/${m.id}`;
  const title = (id: number) => (m.mentions.includes(id) ? `${sender.name} mentioned you in ${name}` : `${sender.name} mentioned everyone in ${name}`);
  ringChat(people.map((x) => x.user_id));

  await pushNotifications(
    people.flatMap((x) => {
      const mine = tagged(x.user_id) ? title(x.user_id) : m.answers === x.user_id ? `${sender.name} replied to you${group ? ` in ${name}` : ""}` : null;
      if (mine) return [{ user_id: x.user_id, title: mine, body: m.body, link, tag: `chat${room.id}-${m.id}`, chat: room.id }];
      if (x.muted) return [];
      const count = x.unread > 1 ? ` (${x.unread > 99 ? "99+" : x.unread} new)` : "";
      return [
        {
          user_id: x.user_id,
          title: `${group ? name : sender.name}${count}`,
          body: group ? `${sender.name}: ${m.body}` : m.body,
          link: `chat/${room.id}`,
          tag: `chat${room.id}`,
          chat: room.id,
        },
      ];
    }),
  );
}

/** Tells people they were added to a group: the Chat button and one alert, not the bell. */
export async function alertAdded(room: { id: number; name: string | null }, ids: number[], by: string) {
  if (!ids.length) return;
  ringChat(ids);
  await pushNotifications(
    ids.map((user_id) => ({
      user_id,
      title: `Added to the group ${room.name}`,
      body: `${by} added you. Open Chat to read and write in it.`,
      link: `chat/${room.id}`,
      tag: `chat${room.id}`,
      chat: room.id,
    })),
  );
}

/**
 * Tags and "Added to the group" were listed in the bell until 2027-01-01. Those rows are left as
 * they are and not shown any more. A group that was approved or refused is a decision: that stays.
 */
export const NOT_CHAT_NEWS: Prisma.NotificationWhereInput = {
  // Named apart, as a comparison with an empty link is neither true nor false in SQL.
  OR: [
    { link: null },
    { NOT: { link: { startsWith: "chat/" } } },
    {
      NOT: {
        OR: [
          { title: { startsWith: "Added to the group " } },
          { title: { contains: " mentioned you in " } },
          { title: { contains: " mentioned everyone in " } },
        ],
      },
    },
  ],
};
