import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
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

/**
 * A push alert to the others in the chat. It adds nothing to the bell, which is for work. Everyone
 * is sent one: only the device knows if the chat is on its screen (public/sw.js). The server used
 * to guess from who had just read it, and dropped the alert of someone who had locked the phone.
 */
export async function alertMembers(room: { id: number; kind: string; name: string | null }, sender: { id: number; name: string }, body: string) {
  const members = await prisma.chatMember.findMany({
    where: { room_id: room.id, left_at: null, user_id: { not: sender.id }, user: { is_active: true } },
    select: { user_id: true },
  });
  await pushNotifications(
    members.map((m) => ({
      user_id: m.user_id,
      title: room.kind === "GROUP" ? (room.name ?? "Group") : sender.name,
      body: room.kind === "GROUP" ? `${sender.name}: ${body}` : body,
      link: `chat/${room.id}`,
      tag: `chat${room.id}`,
      chat: room.id,
    })),
  );
}
