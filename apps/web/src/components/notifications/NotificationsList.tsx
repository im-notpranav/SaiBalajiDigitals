import { titleCase } from "@/lib/title-case";
import { Fragment, useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, BellOff, Loader2 } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { format, formatDistanceToNow, isToday } from "date-fns";
import { markAllNotificationsRead } from "@/api/notifications";
import type { Notification } from "@sb-oms/shared-types";
import { useAuth } from "@/lib/auth-store";
import { PushBanner } from "./PushAlerts";
import { notificationHref, notificationLinkLabel, useOpenNotification } from "@/lib/use-order-nav";
import { NotificationIcon, groupOf, newFirst, useNotifications } from "./notification-ui";

const isNew = (n: Notification) => !n.read;

interface NotificationsListProps {
  title?: string;
  crumbs?: { label: string }[];
}

/**
 * Every notification this person has: new ones on top, then Today, Yesterday and Earlier. One is
 * read only when it is opened, or by Mark All Read (owner, 2026-12-23). Read ones are kept 30 days.
 */
export function NotificationsList({ title = "Notifications", crumbs = [{ label: "Notifications" }] }: NotificationsListProps) {
  const queryClient = useQueryClient();
  const openNotification = useOpenNotification();
  const { user } = useAuth();

  const { data: notifications = [], isLoading, isError, error, refetch } = useNotifications();
  const sorted = useMemo(() => newFirst(notifications, isNew), [notifications]);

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
        description="New ones are on top. Opening one marks it read; read ones are kept for 30 days and still open."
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
            Mark All Read
          </Button>
        }
      />

      <PushBanner placement="page" />

      <div className="surface-panel min-h-[50vh] overflow-hidden">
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
          sorted.map((n, i) => {
            const fresh = isNew(n);
            const group = groupOf(n, fresh);
            const startsGroup = i === 0 || groupOf(sorted[i - 1]!, isNew(sorted[i - 1]!)) !== group;
            const href = notificationHref(user?.role, n);
            const when = new Date(n.created_at);
            return (
              <Fragment key={n.id}>
                {startsGroup && (
                  <div
                    className={cn(
                      "sticky top-0 z-10 border-b bg-muted/70 px-4 py-1.5 text-xs font-semibold uppercase tracking-wide backdrop-blur",
                      group === "New" ? "text-primary" : "text-muted-foreground",
                    )}
                  >
                    {group}
                  </div>
                )}
                <div
                  role="button"
                  tabIndex={0}
                  data-row-open=""
                  onClick={() => openNotification(n)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openNotification(n);
                    }
                  }}
                  className={cn(
                    "flex items-start gap-3 border-b p-4 transition last:border-b-0",
                    fresh ? "bg-blue-100/70 dark:bg-blue-500/15" : "opacity-80",
                    "cursor-pointer hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  )}
                >
                  <div className="relative mt-0.5 rounded-lg border bg-card p-2">
                    <NotificationIcon n={n} />
                    {fresh && <span aria-hidden className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-primary ring-2 ring-card" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <div className={cn("as-typed truncate", fresh ? "font-semibold" : "font-medium")}>{titleCase(n.title)}</div>
                      {fresh && (
                        <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary">New</span>
                      )}
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground" title={format(when, "d MMM yyyy, h:mm a")}>
                        {isToday(when) ? formatDistanceToNow(when, { addSuffix: true }) : format(when, "d MMM, h:mm a")}
                      </span>
                    </div>
                    <p className="as-typed mt-0.5 text-sm text-muted-foreground">{titleCase(n.body)}</p>
                    {href && <p className="mt-1 text-xs font-medium text-primary">{notificationLinkLabel(n, href, user?.role)}</p>}
                  </div>
                </div>
              </Fragment>
            );
          })
        )}
      </div>
    </>
  );
}
