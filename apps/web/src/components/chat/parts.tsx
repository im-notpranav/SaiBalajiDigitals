import { useState } from "react";
import { Users } from "lucide-react";
import { photoSrc } from "@/api/users";
import { cn } from "@/lib/utils";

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
  const [failed, setFailed] = useState(false);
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
      {src && !failed && (
        <img
          src={src}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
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
