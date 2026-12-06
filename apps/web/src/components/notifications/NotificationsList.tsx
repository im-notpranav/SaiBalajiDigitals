import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Info, AlertTriangle, BellOff, Loader2 } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatDistanceToNow } from "date-fns";
import { fetchMyNotifications, markAllNotificationsRead } from "@/api/notifications";
import { useAuth } from "@/lib/auth-store";
import { PushBanner } from "./PushAlerts";
import { notificationHref, notificationLinkLabel, useOpenNotification } from "@/lib/use-order-nav";

function iconFor(kind: string) {
  if (kind === "success") return <CheckCircle2 className="h-4 w-4 text-success" />;
  if (kind === "warning") return <AlertTriangle className="h-4 w-4 text-warning" />;
  return <Info className="h-4 w-4 text-info" />;
}

interface NotificationsListProps {
  title?: string;
  crumbs?: { label: string }[];
}

export function NotificationsList({ title = "Notifications", crumbs = [{ label: "Notifications" }] }: NotificationsListProps) {
  const queryClient = useQueryClient();
  const openNotification = useOpenNotification();
  const { user } = useAuth();

  const { data: notifications = [], isLoading, isError, error, refetch } = useQuery({
    queryKey: ["notifications"],
    queryFn: fetchMyNotifications,
  });


  const markReadMutation = useMutation({
    mutationFn: markAllNotificationsRead,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
  });

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <>
      <PageHeader
        title={title}
        crumbs={crumbs}
        actions={
          <Button
            variant="outline"
            className="rounded-xl"
            disabled={unreadCount === 0 || markReadMutation.isPending}
            onClick={() => markReadMutation.mutate()}
          >
            {markReadMutation.isPending ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <BellOff className="mr-2 h-4 w-4" />
            )}
            Mark all read
          </Button>
        }
      />

      <PushBanner placement="page" />

      <div className="surface-panel divide-y min-h-[50vh]">
        {isLoading ? (
          <LoadingState bare label="Loading notifications…" />
        ) : isError && notifications.length === 0 ? (
          <ErrorState bare title="Couldn't load notifications" error={error} onRetry={() => refetch()} />
        ) : notifications.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-12 text-muted-foreground">
            <CheckCircle2 className="mb-2 h-12 w-12 text-muted-foreground/30" />
            <p>You're all caught up!</p>
          </div>
        ) : (
          notifications.map((n) => {
            const href = notificationHref(user?.role, n);
            const clickable = !!href || !n.read;
            return (
            <div
              key={n.id}
              role={clickable ? "button" : undefined}
              tabIndex={clickable ? 0 : undefined}
              onClick={() => openNotification(n)}
              onKeyDown={(e) => { if (clickable && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openNotification(n); } }}
              className={cn(
                "flex items-start gap-3 p-4 transition",
                !n.read && "bg-primary/5",
                clickable && "cursor-pointer hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              )}
            >
              <div className="mt-0.5 rounded-lg border bg-card p-2">{iconFor(n.kind)}</div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <div className="truncate font-semibold">{n.title}</div>
                  {!n.read && (
                    <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary">
                      New
                    </span>
                  )}
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}
                  </span>
                </div>
                <p className="mt-0.5 text-sm text-muted-foreground">{n.body}</p>
                {href ? (
                  <p className="mt-1 text-xs font-medium text-primary">{notificationLinkLabel(n, href, user?.role)}</p>
                ) : !n.read ? (
                  <p className="mt-1 text-xs text-muted-foreground">Click to mark as read</p>
                ) : null}
              </div>
            </div>
            );
          })
        )}
      </div>
    </>
  );
}
