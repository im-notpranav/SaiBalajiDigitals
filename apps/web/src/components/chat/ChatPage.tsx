import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AtSign,
  BellOff,
  Clock,
  MessageSquarePlus,
  MessagesSquare,
  Search,
  UsersRound,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  chatKeys,
  deleteChatGroup,
  fetchChatRooms,
  openDirectChat,
  sendChatMessage,
  sendChatVoice,
  type ChatQuote,
  type ChatRoomRow,
} from "@/api/chat";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { Conversation, startReply, type Outgoing } from "./Conversation";
import { NewGroupDialog, NewMessageDialog } from "./GroupDialogs";
import { matchesPerson, peopleQuery } from "./PeoplePicker";
import { ChatAvatar, ClientTag, newKey, shortWhen, whoIs } from "./parts";

/** Keeps the page as tall as what a phone's keyboard leaves, so the message box stays in sight. */
function useKeyboardHeight(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const view = window.visualViewport;
    if (!view) return;
    const root = document.documentElement;
    const fit = () => {
      if (view.scale > 1.01) return; // Pinched in, not a keyboard.
      if (window.innerHeight - view.height > 100 || view.offsetTop > 0) {
        root.style.setProperty("--app-h", `${Math.round(view.height)}px`);
        window.scrollTo(0, 0); // iOS pushes the page up instead of making it shorter.
      } else root.style.removeProperty("--app-h");
    };
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
      root.style.removeProperty("--app-h");
    };
  }, [on]);
}

/** Staff chat (owner, 2026-12-27). Side by side on a wide screen; the list, then the chat, on a phone. */
export function ChatPage({
  room,
  msg,
  creating,
  small = false,
  quiet = false,
  tools,
  onOpen,
  onCreate,
}: {
  room?: number;
  /** A message in it to scroll to. */
  msg?: number;
  creating?: "group" | "message";
  /** In the small window beside the work: one thing at a time, as on a phone. */
  small?: boolean;
  /** Do not take the cursor when a chat shows. */
  quiet?: boolean;
  /** Buttons for the page itself, at the top right. */
  tools?: ReactNode;
  onOpen: (room?: number) => void;
  onCreate: (what?: "group" | "message") => void;
}) {
  useKeyboardHeight(!small);
  const qc = useQueryClient();
  const { data, isPending, error, refetch } = useQuery({
    queryKey: chatKeys.rooms,
    queryFn: fetchChatRooms,
    refetchInterval: 8_000,
    staleTime: 0,
  });
  const [q, setQ] = useState("");
  const query = q.trim();
  // A client has a handful of people to write to, so they always show; the staff search theirs.
  const isClient = useAuth().user?.role === "CLIENT";
  const people = useQuery({ ...peopleQuery, enabled: isClient || !!query });
  const rooms = data?.rooms ?? [];
  const current = rooms.find((r) => r.id === room);
  const shown = query
    ? rooms.filter((r) =>
        r.other
          ? matchesPerson(r.other, query)
          : r.name.toLowerCase().includes(query.toLowerCase()),
      )
    : rooms;
  const known = new Set(rooms.map((r) => r.other?.id));
  const others =
    query || isClient
      ? (people.data ?? [])
          .filter((p) => !known.has(p.id) && (!query || matchesPerson(p, query)))
          // Their CSM before the Admins; sorting keeps the names in order.
          .sort((a, b) => (isClient ? Number(b.role === "CSM") - Number(a.role === "CSM") : 0))
          .slice(0, 20)
      : [];
  const start = useMutation({
    mutationFn: openDirectChat,
    onSuccess: (r) => {
      setQ("");
      onOpen(r.id);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });

  /** A group's message answered in private: the personal chat opens with it quoted. */
  const answerPrivately = async (person: number, quote: ChatQuote) => {
    try {
      const r = await openDirectChat(person);
      startReply(r.id, quote);
      onOpen(r.id);
    } catch (e) {
      toast.error(friendlyError(e));
    }
  };

  // Sent one after the other, so quick messages keep their order.
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const post = (o: Outgoing) => {
    const mark = (state: Outgoing["state"]) =>
      setOutgoing((list) => list.map((x) => (x.key === o.key ? { ...x, state } : x)));
    mark("sending");
    queue.current = queue.current.then(async () => {
      try {
        if (o.voice) await sendChatVoice(o.room, o.voice.blob, o.voice.seconds, o.key, o.reply?.id);
        else
          await sendChatMessage(o.room, o.body, o.key, {
            reply_to: o.reply?.id,
            mentions: o.mentions,
          });
        mark("sent");
        void qc.invalidateQueries({ queryKey: chatKeys.rooms });
        await qc.invalidateQueries({ queryKey: chatKeys.messages(o.room) });
      } catch (e) {
        mark("failed");
        toast.error("Message not sent", { description: friendlyError(e) });
      }
    });
  };
  const send = (body: string, over: Pick<Outgoing, "voice" | "reply" | "mentions">) => {
    const o: Outgoing = {
      key: newKey(),
      room: room!,
      body,
      ...over,
      at: new Date().toISOString(),
      state: "sending",
    };
    // Those that arrived are dropped here, or a long day's messages would pile up.
    setOutgoing((list) => [
      ...list.filter((x) => x.state !== "sent" || Date.now() - Date.parse(x.at) < 60_000),
      o,
    ]);
    post(o);
  };

  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 overflow-hidden bg-card",
        !small && "sm:rounded-2xl sm:border sm:shadow-soft",
      )}
    >
      <aside
        aria-label="Chats"
        className={cn(
          "min-h-0 w-full shrink-0 flex-col",
          !small && "md:flex md:w-80 md:border-r xl:w-96",
          room ? "hidden" : "flex",
        )}
      >
        <div className="shrink-0 space-y-3 border-b p-3">
          <div className="flex items-center gap-1">
            <h1 className="flex-1 text-xl font-bold tracking-tight">Chat</h1>
            {!isClient && (
              <Button
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={() => onCreate("group")}
              >
                <UsersRound className="mr-1.5 h-4 w-4" aria-hidden /> New group
              </Button>
            )}
            <Button
              size="icon"
              className="ml-1 h-9 w-9 rounded-full"
              aria-label="New message"
              title="New message"
              onClick={() => onCreate("message")}
            >
              <MessageSquarePlus className="h-4.5 w-4.5" aria-hidden />
            </Button>
          </div>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search chats and people"
              aria-label="Search chats and people"
              className="h-10 w-full rounded-xl border bg-background pl-9 pr-3 text-base outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 md:text-sm"
            />
          </div>
        </div>
        <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {isPending ? (
            <LoadingState bare label="Loading chats…" />
          ) : !data ? (
            <ErrorState bare error={error} onRetry={() => refetch()} />
          ) : (
            <>
              <ul>
                {shown.map((r) => (
                  <li key={r.id}>
                    <RoomRow
                      r={r}
                      tag={!isClient && r.has_client}
                      on={r.id === room}
                      onOpen={() => onOpen(r.id)}
                    />
                  </li>
                ))}
              </ul>
              {others.length > 0 && (
                <>
                  <h2 className="px-4 pb-1 pt-3 text-xs font-semibold text-muted-foreground">
                    Start a chat
                  </h2>
                  <ul>
                    {others.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          disabled={start.isPending}
                          onClick={() => start.mutate(p.id)}
                          className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-muted/60"
                        >
                          <ChatAvatar id={p.id} name={p.name} photo={p.photo_url} />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium">{p.name}</span>
                            <span className="block truncate text-xs text-muted-foreground">
                              {whoIs(p)}
                            </span>
                          </span>
                          {p.role === "CLIENT" && (
                            <span className="ml-auto">
                              <ClientTag />
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {query && !shown.length && !others.length && !people.isLoading && (
                <p className="p-8 text-center text-sm text-muted-foreground">
                  Nobody matches &ldquo;{query}&rdquo;.
                </p>
              )}
              {!query && !rooms.length && !others.length && !(isClient && people.isPending) && (
                <div className="grid justify-items-center gap-3 px-6 py-12 text-center">
                  <MessagesSquare className="h-9 w-9 text-muted-foreground" aria-hidden />
                  <p className="text-sm text-muted-foreground">
                    {isClient
                      ? "There is nobody to write to yet. Please call our office."
                      : "No chats yet. Message anyone on the staff."}
                  </p>
                  {!isClient && <Button onClick={() => onCreate("message")}>New message</Button>}
                </div>
              )}
            </>
          )}
        </div>
      </aside>
      <div
        className={cn(
          "relative min-h-0 min-w-0 flex-1",
          !small && "md:flex",
          room ? "flex" : "hidden",
        )}
      >
        {tools && (!room || (current && current.status !== "ACTIVE")) && (
          <div className="absolute right-3 top-2.5 hidden items-center gap-1 md:flex">{tools}</div>
        )}
        {!room ? (
          <div className="m-auto grid max-w-xs justify-items-center gap-2 p-6 text-center text-sm text-muted-foreground">
            <MessagesSquare className="h-9 w-9" aria-hidden />
            <p>
              Pick a chat to read it. Messages are deleted for good {data?.keep_days ?? 15} days
              after they are sent.
            </p>
          </div>
        ) : current && current.status !== "ACTIVE" ? (
          <NotOpenYet r={current} small={small} onBack={() => onOpen()} />
        ) : (
          <Conversation
            key={room}
            id={room}
            row={current}
            small={small}
            quiet={quiet}
            tools={tools}
            outgoing={outgoing.filter((o) => o.room === room)}
            target={msg}
            onShown={() => onOpen(room)}
            onSend={send}
            onPrivate={(person, quote) => void answerPrivately(person, quote)}
            onRetry={(key) => post(outgoing.find((o) => o.key === key)!)}
            onBack={() => onOpen()}
          />
        )}
      </div>
      {creating === "message" && <NewMessageDialog onClose={() => onCreate()} onOpen={onOpen} />}
      {creating === "group" && !isClient && (
        <NewGroupDialog onClose={() => onCreate()} onMade={onOpen} />
      )}
    </div>
  );
}

function RoomRow({
  r,
  tag,
  on,
  onOpen,
}: {
  r: ChatRoomRow;
  /** A client reads along. */
  tag: boolean;
  on: boolean;
  onOpen: () => void;
}) {
  const line =
    r.status === "PENDING"
      ? "Waiting for the Admin"
      : r.status === "REJECTED"
        ? "Rejected by the Admin"
        : !r.last
          ? "No messages in the last 15 days"
          : r.last.system
            ? r.last.body
            : `${r.last.mine ? "You: " : r.kind === "GROUP" && r.last.sender ? `${r.last.sender}: ` : ""}${r.last.body}`;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={on || undefined}
      className={cn(
        "flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors",
        on ? "bg-primary/10" : "hover:bg-muted/60",
      )}
    >
      <ChatAvatar
        id={r.other?.id ?? r.id}
        name={r.name}
        photo={r.other?.photo_url ?? r.photo_url}
        group={r.kind === "GROUP"}
        className="h-11 w-11"
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-sm",
              r.unread ? "font-bold" : "font-medium",
            )}
          >
            {r.name}
          </span>
          {tag && <ClientTag />}
          <span
            className={cn(
              "shrink-0 text-[11px] tabular-nums",
              r.unread ? "font-semibold text-primary" : "text-muted-foreground",
            )}
          >
            {shortWhen(r.at)}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[13px]",
              r.last &&
                !r.last.system &&
                r.status !== "PENDING" &&
                r.status !== "REJECTED" &&
                "as-typed",
              r.unread ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {line}
          </span>
          {r.muted_until && (
            <BellOff className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Muted" />
          )}
          {r.tagged && (
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <AtSign className="h-3 w-3" aria-hidden />
              <span className="sr-only">You are tagged</span>
            </span>
          )}
          {r.added && !r.unread && (
            <span className="shrink-0 rounded-full bg-primary px-2 text-[11px] font-bold leading-5 text-primary-foreground">
              New
            </span>
          )}
          {r.unread > 0 && (
            <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-foreground">
              {r.unread > 99 ? "99+" : r.unread}
              <span className="sr-only"> unread</span>
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

/** A group the person asked for that the Admin has not approved, or refused. */
function NotOpenYet({ r, small, onBack }: { r: ChatRoomRow; small: boolean; onBack: () => void }) {
  const qc = useQueryClient();
  const waits = r.status === "PENDING";
  const drop = useMutation({
    mutationFn: () => deleteChatGroup(r.id),
    onSuccess: () => {
      onBack();
      void qc.invalidateQueries({ queryKey: ["chat"] });
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const Icon = waits ? Clock : XCircle;
  return (
    <div className="m-auto grid max-w-sm justify-items-center gap-3 p-6 text-center">
      <Icon
        className={cn("h-9 w-9", waits ? "text-muted-foreground" : "text-destructive")}
        aria-hidden
      />
      <h2 className="text-lg font-semibold">{r.name}</h2>
      <p className="text-sm text-muted-foreground">
        {waits
          ? "The Admin has not approved this group yet. You are told as soon as it is ready."
          : `The Admin rejected this group. Reason: ${r.reject_reason ?? "none given"}`}
      </p>
      <div className="flex gap-2">
        <Button variant="outline" className={cn(!small && "md:hidden")} onClick={onBack}>
          Back
        </Button>
        <Button variant="outline" disabled={drop.isPending} onClick={() => drop.mutate()}>
          {waits ? "Take back the request" : "Remove from my list"}
        </Button>
      </div>
    </div>
  );
}
