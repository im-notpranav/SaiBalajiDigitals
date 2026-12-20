import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Bell,
  CalendarOff,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Info,
  Library,
  Package,
  Tags,
  Truck,
  Wallet,
} from "lucide-react";
import { isToday, isYesterday } from "date-fns";
import type { Notification } from "@sb-oms/shared-types";
import { fetchMyNotifications, markNotificationsSeen } from "@/api/notifications";

/**
 * Notifications as the owner asked (2026-12-20): unread ones on top, marked read once seen in the
 * list, read ones kept 30 days, an icon by what each is about, and grouped by day.
 */

/** Everyone's bell and list; checks every minute so a laptop without push alerts still updates. */
export function useNotifications() {
  return useQuery({
    queryKey: ["notifications"],
    queryFn: fetchMyNotifications,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

/**
 * Marks what is shown as read, but keeps it looking new (and on top) while it is on screen, so the
 * list does not jump under the reader. `active` is false while the bell is closed.
 */
export function useSeenWhileShown(shown: Notification[], active = true) {
  const queryClient = useQueryClient();
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  const sent = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!active) {
      // Keep the same Set when already empty: a new one each run would render forever.
      setFresh((prev) => (prev.size ? new Set() : prev));
      return;
    }
    const unseen = shown.filter((n) => !n.read && !sent.current.has(String(n.id)));
    if (!unseen.length) return;
    for (const n of unseen) sent.current.add(String(n.id));
    setFresh((prev) => new Set([...prev, ...unseen.map((n) => String(n.id))]));
    markNotificationsSeen(unseen.map((n) => n.id))
      .then(() => queryClient.invalidateQueries({ queryKey: ["notifications"] }))
      .catch(() => {
        /* Stays unread; it is marked next time it is shown. */
        for (const n of unseen) sent.current.delete(String(n.id));
      });
  }, [shown, active, queryClient]);

  return (n: Notification) => !n.read || fresh.has(String(n.id));
}

/** New ones first, then the rest, each newest first. */
export function newFirst(list: Notification[], isNew: (n: Notification) => boolean) {
  return [...list].sort(
    (a, b) => Number(isNew(b)) - Number(isNew(a)) || b.created_at.localeCompare(a.created_at),
  );
}

/** "New", "Today", "Yesterday" or "Earlier". */
export function groupOf(n: Notification, isNew: boolean): string {
  if (isNew) return "New";
  const d = new Date(n.created_at);
  if (isToday(d)) return "Today";
  if (isYesterday(d)) return "Yesterday";
  return "Earlier";
}

/** An icon for what the notification is about, coloured by how it went. */
export function NotificationIcon({
  n,
  className = "h-4 w-4",
}: {
  n: Notification;
  className?: string;
}) {
  const kind = (n.link ?? (n.order_id ? "order" : "")).replace(/^\//, "").split(/[/?]/)[0] ?? "";
  const path = n.link ?? "";
  const tone =
    n.kind === "success" ? "text-success" : n.kind === "warning" ? "text-warning" : "text-info";
  const cls = `${className} ${tone}`;
  if (kind === "rates" || path.includes("rate-cards")) return <Tags className={cls} />;
  if (kind === "review" || kind === "reviews") return <ClipboardCheck className={cls} />;
  if (kind === "pr" || kind === "payments") return <Wallet className={cls} />;
  if (kind === "job" || kind === "jobs") return <Truck className={cls} />;
  if (kind === "leave") return <CalendarOff className={cls} />;
  if (kind === "overtime") return <Clock className={cls} />;
  if (kind === "library") return <Library className={cls} />;
  if (kind === "recces" || path.includes("recce")) return <Camera className={cls} />;
  if (kind === "order" || n.order_id) return <Package className={cls} />;
  if (kind === "notifications") return <Bell className={cls} />;
  if (n.kind === "success") return <CheckCircle2 className={cls} />;
  if (n.kind === "warning") return <AlertTriangle className={cls} />;
  return <Info className={cls} />;
}
