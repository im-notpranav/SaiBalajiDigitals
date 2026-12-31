import { useState } from "react";
import { Users } from "lucide-react";
import { photoSrc } from "@/api/users";
import { roleLabel } from "@/lib/constants";
import { cn } from "@/lib/utils";

/** One per message, so a message sent again after a lost reply is stored once. */
export const newKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

/** Under a person's name: their role, or "Client · ABC Jewellers". */
export const whoIs = (p: { role: string; client?: string | null }) =>
  p.role === "CLIENT" ? `Client${p.client ? ` · ${p.client}` : ""}` : roleLabel(p.role);

/** Marks a client, so nobody on the staff writes something meant for the staff alone. */
export const ClientTag = () => (
  <span className="shrink-0 rounded-full bg-warning/20 px-2 py-0.5 text-[11px] font-semibold text-foreground">
    Client
  </span>
);

const TONES = [
  "bg-sky-600",
  "bg-emerald-600",
  "bg-amber-600",
  "bg-rose-600",
  "bg-violet-600",
  "bg-teal-600",
  "bg-orange-600",
  "bg-indigo-600",
];
const toneOf = (id: number) => TONES[id % TONES.length]!;

/** A picture that loads only when it scrolls into view, over the person's initials. */
export function ChatAvatar({
  id,
  name,
  photo,
  group,
  className,
}: {
  id: number;
  name: string;
  photo?: string | null;
  group?: boolean;
  className?: string;
}) {
  // The one that would not load: a new picture is tried afresh.
  const [failed, setFailed] = useState<string>();
  const src = photoSrc(photo);
  return (
    <span
      aria-hidden
      className={cn(
        "relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full text-xs font-bold text-white",
        toneOf(id),
        className,
      )}
    >
      {group ? <Users className="h-[45%] w-[45%]" /> : name.slice(0, 2).toUpperCase()}
      {src && failed !== src && (
        <img
          src={src}
          alt=""
          loading="lazy"
          onError={() => setFailed(src)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </span>
  );
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

/** "Today", "Yesterday" or "Fri, 12 Dec". */
export function dayLabel(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (sameDay(d, now)) return "Today";
  if (sameDay(d, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)))
    return "Yesterday";
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
}
/** For the list of chats: the time today, else the day. */
export const shortWhen = (iso: string) =>
  sameDay(new Date(iso), new Date())
    ? clock(iso)
    : dayLabel(iso) === "Yesterday"
      ? "Yesterday"
      : new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

/** "Muted" for one with no end, else "Muted until 6:30 pm". */
export const mutedText = (until: string) =>
  Date.parse(until) - Date.now() > 365 * 86_400_000 ? "Muted" : `Muted until ${shortDay(until)}`;
const shortDay = (iso: string) =>
  sameDay(new Date(iso), new Date())
    ? clock(iso)
    : `${new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}, ${clock(iso)}`;
