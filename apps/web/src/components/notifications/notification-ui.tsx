import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  AtSign,
  Bell,
  CalendarOff,
  Camera,
  Hammer,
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
import { fetchMyNotifications } from "@/api/notifications";

/**
 * Notifications as the owner asked (2026-12-20): unread ones on top, read ones kept 30 days, an
 * icon by what each is about, and grouped by day. One is read only when it is opened, or by Mark
 * All Read (2026-12-23).
 */

/** Everyone's bell and list. New ones arrive at once (lib/live-bell.ts); the look every minute is
 * for when that line is down. */
export function useNotifications() {
  return useQuery({
    queryKey: ["notifications"],
    queryFn: fetchMyNotifications,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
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
  if (kind === "job" || kind === "jobs" || kind === "custom-jobs") return <Truck className={cls} />;
  if (kind === "leave") return <CalendarOff className={cls} />;
  if (kind === "overtime") return <Clock className={cls} />;
  if (kind === "chat") return <AtSign className={cls} />;
  if (kind === "library") return <Library className={cls} />;
  if (kind === "installs") return <Hammer className={cls} />;
  if (kind === "recces" || path.includes("recce")) return <Camera className={cls} />;
  if (kind === "order" || n.order_id) return <Package className={cls} />;
  if (kind === "notifications") return <Bell className={cls} />;
  if (n.kind === "success") return <CheckCircle2 className={cls} />;
  if (n.kind === "warning") return <AlertTriangle className={cls} />;
  return <Info className={cls} />;
}
