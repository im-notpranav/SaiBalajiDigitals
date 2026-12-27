import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { UserRole } from "@/lib/auth-store";
import { apiFetch } from "./client";

/** Staff chat (owner, 2026-12-27). Messages are deleted for good after `keep_days`. */
export interface ChatPerson {
  id: number;
  name: string;
  role: string;
  extra_roles?: string[];
  photo_url: string | null;
  is_active: boolean;
}
export interface ChatRoomRow {
  id: number;
  kind: "DIRECT" | "GROUP";
  status: "PENDING" | "ACTIVE" | "REJECTED";
  name: string;
  reject_reason: string | null;
  at: string;
  members: number;
  mine: boolean;
  other: ChatPerson | null;
  last: { body: string; system: boolean; mine: boolean; sender: string | null } | null;
  unread: number;
}
export interface ChatRoomInfo {
  id: number;
  kind: "DIRECT" | "GROUP";
  status: ChatRoomRow["status"];
  name: string;
  owner: { id: number; name: string } | null;
  auto_roles: string[];
  keep_days: number;
  other: ChatPerson | null;
  member: boolean;
  can_manage: boolean;
  members: ChatPerson[];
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
  /** Own messages only: the key they were sent with. */
  key?: string;
}
export interface ChatGroup {
  id: number;
  name: string;
  status: "PENDING" | "ACTIVE";
  auto_roles: string[];
  created_at: string;
  owner: { id: number; name: string; role: string } | null;
  members: { id: number; name: string; role: string }[];
}
interface Page {
  messages: ChatMessage[];
  more: boolean;
  read_id: number;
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
export const sendChatMessage = (room: number, body: string, key: string) =>
  post<ChatMessage>(`/rooms/${room}/messages`, { body, key });
/** Sent as raw bytes; the server reads the kind of recording from them. */
export const sendChatVoice = (room: number, blob: Blob, seconds: number, key: string) =>
  apiFetch<ChatMessage>(`/chat/rooms/${room}/voice`, {
    method: "POST",
    params: { seconds, key },
    data: blob,
    headers: { "Content-Type": "application/octet-stream" },
  });
export const fetchChatVoice = (room: number, message: number) =>
  apiFetch<Blob>(`/chat/rooms/${room}/messages/${message}/voice`, { responseType: "blob" });
export const markChatRead = (room: number, last_id: number) =>
  post(`/rooms/${room}/read`, { last_id });
export const createChatGroup = (d: { name: string; member_ids: number[]; auto_roles: string[] }) =>
  post<{ id: number; status: string }>("/groups", d);
export const approveChatGroup = (id: number) => post(`/groups/${id}/approve`);
export const rejectChatGroup = (id: number, reason: string) =>
  post(`/groups/${id}/reject`, { reason });
export const updateChatGroup = (id: number, d: { name?: string; auto_roles?: string[] }) =>
  put(`/groups/${id}`, d);
export const setChatOwner = (id: number, user_id: number) =>
  put(`/groups/${id}/owner`, { user_id });
export const addChatMembers = (id: number, member_ids: number[]) =>
  post<{ added: number }>(`/groups/${id}/members`, { member_ids });
export const removeChatMember = (id: number, user: number) => del(`/groups/${id}/members/${user}`);
export const deleteChatGroup = (id: number) => del(`/groups/${id}`);

const page = (room: number, q: string) => apiFetch<Page>(`/chat/rooms/${room}/messages?${q}`);

const KEEP_MS = 15 * 86_400_000;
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
 * since the last one held, so looking every few seconds costs next to nothing.
 */
export async function syncMessages(qc: QueryClient, room: number): Promise<Page> {
  const key = chatKeys.messages(room);
  const held = qc.getQueryData<Page>(key);
  const last = held?.messages.at(-1)?.id;
  if (!last) return page(room, "limit=40");
  let after = last;
  let fresh: ChatMessage[] = [];
  let got: Page;
  do {
    got = await page(room, `after=${after}&limit=100`);
    fresh = [...fresh, ...got.messages];
    after = fresh.at(-1)?.id ?? after;
  } while (got.more);
  // Read again here: older messages may have been added on top while this was on its way.
  const now = qc.getQueryData<Page>(key) ?? held!;
  return { messages: merge(now.messages, fresh), more: now.more, read_id: got.read_id };
}

export async function loadOlderMessages(qc: QueryClient, room: number) {
  const key = chatKeys.messages(room);
  const first = qc.getQueryData<Page>(key)?.messages[0]?.id;
  if (!first) return;
  const older = await page(room, `before=${first}&limit=40`);
  qc.setQueryData<Page>(
    key,
    (p) => p && { ...p, messages: merge(older.messages, p.messages), more: older.more },
  );
}

/** Chats with something unread, for the badges. */
export function useUnreadChats(role?: UserRole) {
  const { data } = useQuery({
    queryKey: chatKeys.unread,
    queryFn: () => apiFetch<{ chats: number }>("/chat/unread"),
    enabled: !!role && role !== "CLIENT",
    refetchInterval: 30_000,
  });
  return data?.chats ?? 0;
}
