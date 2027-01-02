import { QuickNote } from "@/components/Notes";
import { titleCase } from "@/lib/title-case";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { Bell, Keyboard, LogOut, MessagesSquare, Search, User, Sun, Moon, ChevronDown, Repeat } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { FIELD_ROLES, isOverseer, roleHome, useAuth, type UserRole } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { markAllNotificationsRead } from "@/api/notifications";
import { useUnreadChats } from "@/api/chat";
import type { Notification } from "@sb-oms/shared-types";
import {
  NotificationIcon,
  newFirst,
  useNotifications,
} from "@/components/notifications/notification-ui";
import { photoSrc } from "@/api/users";
import { openChatDock, setChatDock, useChatDock, useRoomForDock } from "@/lib/chat-dock";
import {
  notificationHref,
  notificationLinkLabel,
  notificationsPath,
  useOpenNotification,
} from "@/lib/use-order-nav";
import { formatDistanceToNow } from "date-fns";
import { cn } from "@/lib/utils";
import { openKeyboardHelp } from "@/hooks/useShortcuts";
import { roleLabel } from "@/lib/constants";
import { isDarkTheme, setDarkTheme } from "@/lib/theme";
import { MobileNav } from "@/components/layout/Sidebar";
import { BrandLockup, Logo } from "@/components/brand/Logo";
import { useInstallApp } from "@/components/layout/InstallApp";
import { PushMenuItem } from "@/components/notifications/PushAlerts";
import { BackRefresh } from "@/components/layout/BackRefresh";
import { BranchPicker } from "@/components/layout/BranchPicker";
import { FyPicker } from "@/components/layout/FyPicker";

export function TopHeader() {
  const { user, logout, switchRole } = useAuth();
  // Combined roles (D16): the other portals this person may open.
  const otherRoles = (user?.roles ?? []).filter((r) => r !== user?.role);
  const handleSwitch = async (role: UserRole) => {
    try {
      await switchRole(role);
      navigate({ to: roleHome[role] });
      toast.success(`Now working as ${roleLabel(role)}`);
    } catch (err) {
      toast.error(friendlyError(err, "Could not switch role."));
    }
  };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [dark, setDark] = useState(isDarkTheme);
  const openNotification = useOpenNotification();
  const install = useInstallApp();
  const { data: notifications = [] } = useNotifications();
  const unread = notifications.filter((n) => !n.read).length;
  const { chats: unreadChats, tagged: taggedChats } = useUnreadChats(user?.role);
  const dock = useChatDock(user?.id);
  const roomForDock = useRoomForDock();
  const onChatPage = useLocation().pathname === "/chat";
  // The bell shows the newest unread first. One is read only when it is clicked, or by
  // Mark All Read (owner, 2026-12-23). Each keeps its place until the bell closes.
  const [bellOpen, setBellOpen] = useState(false);
  const [bellIds, setBellIds] = useState<string[]>([]);
  const bellList = useMemo(() => {
    const byId = new Map(notifications.map((n) => [String(n.id), n]));
    return bellIds.map((id) => byId.get(id)).filter((n): n is Notification => !!n);
  }, [notifications, bellIds]);
  const onBellOpen = (open: boolean) => {
    if (open)
      setBellIds(
        newFirst(notifications, (n) => !n.read)
          .slice(0, 6)
          .map((n) => String(n.id)),
      );
    setBellOpen(open);
  };

  const markAllRead = useMutation({
    mutationFn: markAllNotificationsRead,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["notifications"] }),
  });

  const toggleTheme = (e: React.MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    // From the theme last asked for, not this render's state: a quick second press lands
    // before React has re-rendered.
    const next = !isDarkTheme();
    // The icon swaps in the same frame as the page, so it is part of the reveal instead of
    // flipping a frame before it.
    setDarkTheme(next, { x: box.left + box.width / 2, y: box.top + box.height / 2 }, () =>
      flushSync(() => setDark(next)),
    );
  };

  const handleLogout = async () => {
    try {
      await logout();
      navigate({ to: "/login" });
    } catch {
      // On a bad signal the server never hears it, and this phone would stay signed in unnoticed.
      toast.error("Could not sign out", { description: "Check the connection and try again." });
    }
  };

  const handleSearch = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      const q = e.currentTarget.value;
      if (
        user?.role === "ADMIN" ||
        user?.role === "OPERATION_MANAGER" ||
        isOverseer(user?.role)
      ) {
        navigate({ to: "/admin/orders", search: { q } as any });
      } else if (user?.role === "ACCOUNTS") {
        navigate({ to: "/accountant/orders", search: { q } as any });
      } else if (user?.role === "CSM") {
        navigate({ to: "/employee/orders", search: { q } as any });
      } else if (user?.role === "DESIGNER") {
        navigate({ to: "/designer/orders", search: { q } as any });
      }
    }
  };

  const compactTheme = user?.role !== "CLIENT" || (user?.branches?.length ?? 0) > 1;
  // Head office with several branches: the one header with no room to spare on a phone.
  const tight = (user?.branches?.length ?? 0) > 1;

  return (
    <header className="liquid-bar sticky top-0 z-30 flex h-[calc(4rem+env(safe-area-inset-top))] items-center gap-1 border-b bg-card/80 px-2 pt-[env(safe-area-inset-top)] backdrop-blur-xl sm:gap-3 sm:px-6">
      {/* The top inset is 0 except where the page runs under a status bar (viewport-fit=cover). */}
      {/* Below `lg` the sidebar rail is hidden, so this is the only way to navigate. */}
      {user && <MobileNav role={user.role} />}
      {user && <BackRefresh role={user.role} tight={tight} />}
      {/* The mark alone on a phone — the wordmark costs ~140px the action buttons need. From
          `md` to `lg` (a tablet) the order search shows, so the mark alone again. */}
      <Link to="/" className="hidden shrink-0 min-[430px]:block lg:hidden" aria-label="Home">
        <Logo size={30} className="sm:hidden md:block" />
        <BrandLockup compact logoSize={30} className="hidden sm:flex md:hidden" />
      </Link>

      {/* Order search: only roles whose portal has an orders list to land on. */}
      {(user?.role === "ADMIN" ||
        user?.role === "OPERATION_MANAGER" ||
        isOverseer(user?.role) ||
        user?.role === "ACCOUNTS" ||
        user?.role === "DESIGNER" ||
        user?.role === "CSM") && (
        <div className="relative hidden max-w-md flex-1 md:block">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            aria-label="Search orders, clients and stores"
            placeholder="Search orders, clients, stores…    ↵"
            className="h-10 w-full rounded-xl border bg-background pl-9 pr-3 text-sm outline-none ring-primary/40 transition focus:ring-2 dark:bg-white/[0.06]"
            onKeyDown={handleSearch}
          />
        </div>
      )}
      <div className="flex-1 md:hidden" />
      <div
        className={cn(
          "ml-auto flex shrink-0 items-center gap-0 sm:gap-2",
          // Narrower buttons, and the two pickers without their arrows, so all of it fits on a phone.
          tight && "max-sm:[&>.px-3]:px-2 max-sm:[&>.px-3>svg]:hidden max-sm:[&>.w-9]:w-8",
        )}
      >
        <BranchPicker />
        {/* Field staff work in today only, so they get no year picker (B6). */}
        {user && !FIELD_ROLES.includes(user.role) && user.role !== "CLIENT" && <FyPicker />}

        <Button
          variant="ghost"
          size="icon"
          onClick={toggleTheme}
          // On a phone the branch picker needs the room, and the switch is in the account menu.
          className={cn("rounded-full", compactTheme && "hidden sm:inline-flex")}
          aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
        >
          {dark ? <Sun className="h-4.5 w-4.5" /> : <Moon className="h-4.5 w-4.5" />}
        </Button>

        {user && user.role !== "CLIENT" && <QuickNote key={user.id} />}
        {user && (
          <Button asChild variant="ghost" size="icon" className="relative rounded-full">
            {/* With room beside the work it opens the small window; on a phone, the page. */}
            <Link
              to="/chat"
              aria-label={unreadChats ? `Chat, ${unreadChats} unread${taggedChats ? `, you are tagged in ${taggedChats}` : ""}` : "Chat"}
              title="Chat"
              data-key="chat"
              onClick={(e) => {
                if (!roomForDock || onChatPage || e.ctrlKey || e.metaKey || e.shiftKey) return;
                e.preventDefault();
                if (dock.open) setChatDock({ open: false });
                else openChatDock(user.id);
              }}
            >
              <MessagesSquare className="h-4.5 w-4.5" />
              {unreadChats > 0 && (
                <span
                  aria-hidden
                  className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground"
                >
                  {/* A tag is not in the bell any more, so it shows here. */}
                  {taggedChats > 0 && "@"}
                  {unreadChats > 99 ? "99+" : unreadChats}
                </span>
              )}
            </Link>
          </Button>
        )}

        <DropdownMenu open={bellOpen} onOpenChange={onBellOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="relative rounded-full"
              data-key="bell"
              aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
            >
              <Bell className="h-4.5 w-4.5" />
              {unread > 0 && (
                <span
                  aria-hidden
                  className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground"
                >
                  {unread > 99 ? "99+" : unread}
                </span>
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            collisionPadding={8}
            className="w-[min(20rem,calc(100vw-1rem))]"
          >
            <DropdownMenuLabel className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                Notifications
                <Badge variant="secondary">{unread} new</Badge>
              </span>
              {unread > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    // Stays open: the list turns read in place.
                    e.preventDefault();
                    markAllRead.mutate();
                  }}
                  disabled={markAllRead.isPending}
                  className="rounded-md px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  Mark All Read
                </button>
              )}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {notifications.length === 0 && (
              <div className="px-2 py-6 text-center text-xs text-muted-foreground">
                You're all caught up!
              </div>
            )}
            {bellList.map((n) => {
              const href = notificationHref(user?.role, n);
              const fresh = !n.read;
              return (
                <DropdownMenuItem
                  key={n.id}
                  onSelect={() => openNotification(n)}
                  className={cn(
                    "flex-col items-start gap-1 py-3",
                    "cursor-pointer",
                    fresh ? "bg-primary/5" : "opacity-75",
                  )}
                >
                  <div className="flex w-full items-center gap-2">
                    <NotificationIcon n={n} className="h-3.5 w-3.5 shrink-0" />
                    <span className={cn("as-typed line-clamp-1", fresh ? "font-semibold" : "font-medium")}>
                      {titleCase(n.title)}
                    </span>
                    {fresh && (
                      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-primary" />
                    )}
                    <span className="ml-auto text-[10px] text-muted-foreground">
                      {formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}
                    </span>
                  </div>
                  <span className="as-typed line-clamp-2 text-xs text-muted-foreground">{titleCase(n.body)}</span>
                  {href ? (
                    <span className="text-[11px] font-medium text-primary">
                      {notificationLinkLabel(n, href, user?.role)}
                    </span>
                  ) : null}
                </DropdownMenuItem>
              );
            })}
            {user && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => navigate({ to: notificationsPath(user.role) })}
                  className="justify-center text-xs font-medium text-primary"
                >
                  See all notifications
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-key="account"
              aria-label={`Account menu for ${user?.name ?? "you"}`}
              className="flex shrink-0 items-center gap-2 rounded-full border bg-background py-1 pl-1 pr-1 transition hover:bg-accent sm:ml-1 sm:pr-3 dark:bg-white/[0.06] dark:hover:bg-white/10"
            >
              <Avatar className="h-8 w-8">
                {/* The admin's picture of them; initials until it loads, or when there is none. */}
                {user?.photo_url && (
                  <AvatarImage src={photoSrc(user.photo_url)} alt="" className="object-cover" />
                )}
                <AvatarFallback className="bg-gradient-to-br from-primary to-primary-deep text-xs font-bold text-primary-foreground">
                  {user?.name?.slice(0, 2).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div className="hidden text-left leading-tight sm:block">
                <div className="text-xs font-semibold">{user?.name}</div>
                <div className="text-[10px] text-muted-foreground">{roleLabel(user?.role)}</div>
              </div>
              <ChevronDown className="hidden h-3.5 w-3.5 text-muted-foreground sm:block" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>
              <div className="font-semibold">{user?.name}</div>
              <div className="text-xs font-normal text-muted-foreground">@{user?.username}</div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {otherRoles.length > 0 && (
              <>
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                  Switch role
                </DropdownMenuLabel>
                {otherRoles.map((r) => (
                  <DropdownMenuItem key={r} onClick={() => handleSwitch(r)}>
                    <Repeat className="mr-2 h-4 w-4" /> {roleLabel(r)}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem onClick={() => navigate({ to: "/profile" })}>
              <User className="mr-2 h-4 w-4" /> Profile
            </DropdownMenuItem>
            {compactTheme && (
              <DropdownMenuItem onClick={toggleTheme} className="sm:hidden">
                {dark ? <Sun className="mr-2 h-4 w-4" /> : <Moon className="mr-2 h-4 w-4" />} {dark ? "Light theme" : "Dark theme"}
              </DropdownMenuItem>
            )}
            {install.menuItem}
            <PushMenuItem />
            <DropdownMenuItem onSelect={() => setTimeout(openKeyboardHelp)} className="hidden lg:flex">
              <Keyboard className="mr-2 h-4 w-4" /> Keyboard shortcuts
              <kbd className="ml-auto rounded border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground">Alt H</kbd>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={handleLogout}
              className="text-destructive focus:text-destructive"
            >
              <LogOut className="mr-2 h-4 w-4" /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {install.dialog}
    </header>
  );
}
