import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { UserRole } from "@/lib/auth-store";
import { apiFetch } from "./client";

/**
 * Staff chat (owner, 2026-12-27), with clients in it since 2026-12-31. Messages are deleted for good
 * after `keep_days`.
 */
export interface ChatPerson {
  id: number;
  name: string;
  role: string;
  extra_roles?: string[];
  photo_url: string | null;
  is_active: boolean;
  /** A client's login: its company. Not sent to a client. */
  client?: string | null;
}
export interface ChatRoomRow {
  id: number;
  kind: "DIRECT" | "GROUP";
  status: "PENDING" | "ACTIVE" | "REJECTED";
  name: string;
  /** Groups only: a person's picture is on `other`. */
  photo_url: string | null;
  reject_reason: string | null;
  at: string;
  members: number;
  mine: boolean;
  other: ChatPerson | null;
  /** A client's login reads along. */
  has_client: boolean;
  /** Someone tagged this person in a message they have not read. */
  tagged: boolean;
  /** Someone added this person to the group and they have not opened it yet. */
  added: boolean;
  muted_until: string | null;
  last: { body: string; system: boolean; mine: boolean; sender: string | null } | null;
  unread: number;
}
export interface ChatRoomInfo {
  id: number;
  kind: "DIRECT" | "GROUP";
  status: ChatRoomRow["status"];
  name: string;
  photo_url: string | null;
  owner: { id: number; name: string } | null;
  auto_roles: string[];
  keep_days: number;
  other: ChatPerson | null;
  has_client: boolean;
  /** Why nobody can write here any more: a client and someone who no longer looks after it. */
  closed: string | null;
  member: boolean;
  muted_until: string | null;
  can_manage: boolean;
  members: ChatPerson[];
}
/** The message another one answers. */
export interface ChatQuote {
  id: number;
  sender_id: number | null;
  sender_name: string | null;
  body: string;
  deleted: boolean;
  created_at: string;
  /** A private reply: the group the message comes from. */
  group: string | null;
}
export interface ChatMessage {
  id: number;
  body: string;
  /** Voice messages only: the length of the recording. */
  voice_seconds?: number | null;
  system: boolean;
  sender_id: number | null;
  sender_name: string | null;
  created_at: string;
  /** The words that tag someone, as written ("@Asha"). */
  tags: string[];
  /** It tags the person reading it. */
  tags_me: boolean;
  forwarded: boolean;
  edited: boolean;
  deleted: boolean;
  reply: ChatQuote | null;
  reactions: { emoji: string; count: number; mine: boolean; names: string[] }[];
  /** Own messages only: the key they were sent with. */
  key?: string;
}
export interface ChatReader extends ChatPerson {
  at: string | null;
}
export interface ChatReceipts {
  read: ChatReader[];
  delivered: ChatReader[];
  waiting: ChatReader[];
}
export interface ChatGroup {
  id: number;
  name: string;
  status: "PENDING" | "ACTIVE";
  auto_roles: string[];
  created_at: string;
  owner: { id: number; name: string; role: string } | null;
  members: { id: number; name: string; role: string; client: string | null }[];
}
interface Page {
  messages: ChatMessage[];
  more: boolean;
  read_id: number;
  /** Goes up when a message already sent changes. */
  rev: number;
  /** How far everyone else in the chat has got: the ticks. */
  seen: { read_id: number; delivered_id: number };
  pinned: { id: number; body: string; sender_name: string | null } | null;
}

export const chatKeys = {
  rooms: ["chat", "rooms"] as const,
  unread: ["chat", "unread"] as const,
  people: ["chat", "people"] as const,
  groups: ["chat", "groups"] as const,
  room: (id: number) => ["chat", "room", id] as const,
  messages: (id: number) => ["chat", "messages", id] as const,
};

const post = <T>(url: string, data: object = {}) =>
  apiFetch<T>(`/chat${url}`, { method: "POST", data });
const put = <T>(url: string, data: object) => apiFetch<T>(`/chat${url}`, { method: "PUT", data });
const del = (url: string) => apiFetch<{ message: string }>(`/chat${url}`, { method: "DELETE" });

export const fetchChatRooms = () =>
  apiFetch<{ keep_days: number; rooms: ChatRoomRow[] }>("/chat/rooms");
export const fetchChatRoom = (id: number) => apiFetch<ChatRoomInfo>(`/chat/rooms/${id}`);
export const fetchChatPeople = async () =>
  (await apiFetch<{ people: ChatPerson[] }>("/chat/people")).people;
export const fetchChatGroups = async () =>
  (await apiFetch<{ groups: ChatGroup[] }>("/chat/groups")).groups;
export const openDirectChat = (user_id: number) => post<{ id: number }>("/direct", { user_id });
export const sendChatMessage = (
  room: number,
  body: string,
  key: string,
  over: { reply_to?: number; mentions?: number[] } = {},
) => post<ChatMessage>(`/rooms/${room}/messages`, { body, key, ...over });
/** Sent as raw bytes; the server reads the kind of recording from them. */
export const sendChatVoice = (
  room: number,
  blob: Blob,
  seconds: number,
  key: string,
  reply_to?: number,
) =>
  apiFetch<ChatMessage>(`/chat/rooms/${room}/voice`, {
    method: "POST",
    params: { seconds, key, reply_to },
    data: blob,
    headers: { "Content-Type": "application/octet-stream" },
  });
export const fetchChatVoice = (room: number, message: number) =>
  apiFetch<Blob>(`/chat/rooms/${room}/messages/${message}/voice`, { responseType: "blob" });
export const markChatRead = (room: number, last_id: number) =>
  post(`/rooms/${room}/read`, { last_id });
const onMessage = (room: number, id: number) => `/rooms/${room}/messages/${id}`;
export const editChatMessage = (room: number, id: number, body: string, mentions: number[]) =>
  post<ChatMessage>(`${onMessage(room, id)}/edit`, { body, mentions });
export const deleteChatMessage = (room: number, id: number) =>
  post(`${onMessage(room, id)}/delete`);
export const reactToChatMessage = (room: number, id: number, emoji: string | null) =>
  post<ChatMessage>(`${onMessage(room, id)}/react`, { emoji });
export const forwardChatMessage = (
  room: number,
  id: number,
  to: { rooms: number[]; people: number[]; key: string },
) => post<{ sent: number; failed: number }>(`${onMessage(room, id)}/forward`, to);
export const fetchChatReceipts = (room: number, id: number) =>
  apiFetch<ChatReceipts>(`/chat${onMessage(room, id)}/info`);
export const pinChatMessage = (room: number, message_id: number | null) =>
  post(`/rooms/${room}/pin`, { message_id });
export type MuteFor = "8h" | "1w" | "always" | "off";
export const muteChat = (room: number, until: MuteFor) => post(`/rooms/${room}/mute`, { until });
export const searchChat = async (room: number, q: string) =>
  (await apiFetch<{ messages: ChatMessage[] }>(`/chat/rooms/${room}/search`, { params: { q } }))
    .messages;
export const findChatOrder = (no: string) => apiFetch<{ id: number }>(`/chat/orders/${no}`);
export const createChatGroup = (d: { name: string; member_ids: number[]; auto_roles: string[]; return_id?: number }) =>
  post<{ id: number; status: string }>("/groups", d);
export const approveChatGroup = (id: number) => post(`/groups/${id}/approve`);
export const rejectChatGroup = (id: number, reason: string, send_back = false) =>
  post(`/groups/${id}/reject`, { reason, send_back });
export const updateChatGroup = (id: number, d: { name?: string; auto_roles?: string[] }) =>
  put(`/groups/${id}`, d);
export const setChatOwner = (id: number, user_id: number) =>
  put(`/groups/${id}/owner`, { user_id });
export const addChatMembers = (id: number, member_ids: number[]) =>
  post<{ added: number }>(`/groups/${id}/members`, { member_ids });
export const removeChatMember = (id: number, user: number) => del(`/groups/${id}/members/${user}`);
/** The group's picture, already shrunk by the browser. */
export const setChatGroupPhoto = (id: number, picture: Blob) =>
  apiFetch<{ photo_url: string }>(`/chat/groups/${id}/photo`, {
    method: "POST",
    data: picture,
    headers: { "Content-Type": "application/octet-stream" },
  });
export const removeChatGroupPhoto = (id: number) => del(`/groups/${id}/photo`);
export const deleteChatGroup = (id: number) => del(`/groups/${id}`);

const page = (room: number, q: string) =>
  apiFetch<Page & { changed: ChatMessage[] }>(`/chat/rooms/${room}/messages?${q}`);

export const KEEP_MS = 15 * 86_400_000;
/** Both lists as one, each message once, oldest first, without those past their 15 days. */
function merge(a: ChatMessage[], b: ChatMessage[]) {
  const from = Date.now() - KEEP_MS;
  const byId = new Map([...a, ...b].map((m) => [m.id, m]));
  return [...byId.values()]
    .filter((m) => Date.parse(m.created_at) >= from)
    .sort((x, y) => x.id - y.id);
}

/**
 * The open chat's messages. The first time brings the newest page; after that only what came
 * since the last one held, and which of those held were edited, deleted or reacted to, so looking
 * every few seconds costs next to nothing.
 */
export async function syncMessages(qc: QueryClient, room: number): Promise<Page> {
  const key = chatKeys.messages(room);
  const held = qc.getQueryData<Page>(key);
  const last = held?.messages.at(-1)?.id;
  if (!last) return page(room, "limit=40");
  let after = last;
  let fresh: ChatMessage[] = [];
  let changed: ChatMessage[] = [];
  let rev = held.rev;
  let got: Page;
  do {
    const next = await page(room, `after=${after}&limit=100&rev=${rev}`);
    got = next;
    rev = next.rev;
    changed = [...changed, ...next.changed];
    fresh = [...fresh, ...next.messages];
    after = fresh.at(-1)?.id ?? after;
  } while (got.more);
  // Read again here: older messages may have been added on top while this was on its way.
  const now = qc.getQueryData<Page>(key) ?? held!;
  // One that is not loaded yet comes as it is by then, when it is scrolled to.
  const have = new Set([...now.messages, ...fresh].map((m) => m.id));
  const newest = [...fresh, ...changed.filter((m) => have.has(m.id))];
  return { ...got, messages: merge(now.messages, newest), more: now.more, rev };
}

/** Puts a message the server just sent back in place of the one on screen. */
export const patchMessage = (qc: QueryClient, room: number, m: ChatMessage) =>
  qc.setQueryData<Page>(
    chatKeys.messages(room),
    (p) => p && { ...p, messages: p.messages.map((x) => (x.id === m.id ? m : x)) },
  );

export async function loadOlderMessages(qc: QueryClient, room: number, limit = 40) {
  const key = chatKeys.messages(room);
  const first = qc.getQueryData<Page>(key)?.messages[0]?.id;
  if (!first) return;
  const older = await page(room, `before=${first}&limit=${limit}`);
  qc.setQueryData<Page>(
    key,
    (p) => p && { ...p, messages: merge(older.messages, p.messages), more: older.more },
  );
}

/** Loads back to one message, to show it. False when it is no longer there. */
export async function loadBackTo(qc: QueryClient, room: number, id: number) {
  const held = () => qc.getQueryData<Page>(chatKeys.messages(room));
  while ((held()?.messages[0]?.id ?? 0) > id && held()?.more)
    await loadOlderMessages(qc, room, 100);
  return !!held()?.messages.some((m) => m.id === id);
}

/** Chats with something unread, and how many of them tag this person, for the badges. */
export function useUnreadChats(role?: UserRole) {
  const { data } = useQuery({
    queryKey: chatKeys.unread,
    queryFn: () => apiFetch<{ chats: number; tagged: number }>("/chat/unread"),
    enabled: !!role,
    refetchInterval: 30_000,
  });
  return { chats: data?.chats ?? 0, tagged: data?.tagged ?? 0 };
}
