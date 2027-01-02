import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type TouchEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowLeft,
  Ban,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  ChevronDown,
  Forward,
  Info,
  Loader2,
  Pin,
  Reply,
  Search,
  Timer,
  UserRoundCheck,
} from "lucide-react";
import { toast } from "sonner";
import {
  chatKeys,
  editChatMessage,
  fetchChatRoom,
  KEEP_MS,
  loadBackTo,
  loadOlderMessages,
  markChatRead,
  muteChat,
  patchMessage,
  pinChatMessage,
  reactToChatMessage,
  syncMessages,
  type ChatMessage,
  type ChatQuote,
  type ChatRoomRow,
  type MuteFor,
} from "@/api/chat";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/lib/auth-store";
import { markOutgoing, type Outgoing } from "@/lib/chat-unsent";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { Composer } from "./Composer";
import { GroupDialog } from "./GroupDialogs";
import {
  DeleteDialog,
  ForwardDialog,
  MessageMenu,
  ReceiptsDialog,
  type MenuAt,
} from "./MessageActions";
import { peopleQuery } from "./PeoplePicker";
import { ChatAvatar, clock, dayLabel, mutedText, whoIs } from "./parts";
import { RichText } from "./RichText";
import { SearchPanel } from "./SearchPanel";
import { VoicePlayer, type VoiceClip } from "./Voice";

/** The message being answered, by chat: a private reply is started in another chat. */
const replies = new Map<number, ChatQuote>();
export const startReply = (room: number, quote: ChatQuote) => void replies.set(room, quote);

/** WhatsApp's ticks: one when sent, two when it reached everyone, blue when everyone read it. */
type Tick = "sent" | "delivered" | "read";
const TICK_WORDS = { sent: "Sent", delivered: "Delivered", read: "Read" };
function Ticks({ state }: { state: Tick }) {
  const Icon = state === "sent" ? Check : CheckCheck;
  return (
    <>
      <Icon
        aria-hidden
        className={cn(
          "ml-1 inline h-[18px] w-[18px] align-[-4px]",
          state === "read"
            ? "text-[var(--chat-read)] [stroke-width:3]"
            : "text-[var(--chat-tick)]",
        )}
      />
      <span className="sr-only">{TICK_WORDS[state]}</span>
    </>
  );
}

/** The message another one answers, inside its bubble. Its words are gone after 15 days. */
function Quote({
  q,
  mine,
  me,
  onJump,
}: {
  q: ChatQuote;
  mine: boolean;
  me?: number;
  onJump?: (id: number) => void;
}) {
  if (Date.now() - Date.parse(q.created_at) > KEEP_MS) return null;
  const box = cn(
    "mb-1 block w-full rounded-lg border-l-4 px-2 py-1 text-left text-xs",
    "border-primary",
    mine ? "bg-foreground/[0.07]" : "bg-muted",
  );
  const words = (
    <>
      <span className="block truncate font-semibold text-primary-deep dark:text-primary">
        {q.sender_id === me ? "You" : (q.sender_name ?? "Deleted user")}
        {q.group && ` · ${q.group}`}
      </span>
      <span className="as-typed line-clamp-2 [overflow-wrap:anywhere]">
        {q.deleted ? "This Message Was Deleted" : q.body}
      </span>
    </>
  );
  return onJump && !q.group && !q.deleted ? (
    <button type="button" className={box} onClick={() => onJump(q.id)}>
      {words}
    </button>
  ) : (
    <span className={box}>{words}</span>
  );
}

/** How far a message is slid, in pixels, before letting go answers it, and how far it goes at most. */
const SWIPE_REPLY = 56;
const SWIPE_MAX = 80;

/** Sliding a message to the right answers it, as in WhatsApp. Moved by hand, so the chat is not drawn again. */
function useSwipe(onSwipe?: () => void) {
  const row = useRef<HTMLDivElement>(null);
  const icon = useRef<HTMLSpanElement>(null);
  const from = useRef<{ x: number; y: number; by: number; sliding: boolean } | null>(null);
  const show = (by: number, back = false) => {
    if (row.current) {
      row.current.style.transition = back ? "transform 150ms ease-out" : "none";
      row.current.style.transform = by ? `translateX(${by}px)` : "";
    }
    if (icon.current) icon.current.style.opacity = String(Math.min(by / SWIPE_REPLY, 1));
  };
  const end = (answer: boolean) => {
    const at = from.current;
    from.current = null;
    if (!at?.sliding) return;
    show(0, true);
    if (answer && at.by >= SWIPE_REPLY) onSwipe?.();
  };
  const handlers = onSwipe && {
    onTouchStart: (e: TouchEvent) => {
      if (e.touches.length > 1) return end(false);
      const { clientX: x, clientY: y } = e.touches[0];
      // The edge of the screen belongs to the phone's own Back gesture.
      from.current = x < 24 ? null : { x, y, by: 0, sliding: false };
    },
    onTouchMove: (e: TouchEvent) => {
      const at = from.current;
      if (!at) return;
      const x = e.touches[0].clientX - at.x;
      const y = Math.abs(e.touches[0].clientY - at.y);
      if (!at.sliding) {
        if (Math.max(Math.abs(x), y) < 10) return;
        // Up, down or to the left is not a reply.
        if (x < y * 1.5) return void (from.current = null);
        at.sliding = true;
      }
      const by = Math.min(Math.max(x - 10, 0), SWIPE_MAX);
      // A short buzz where letting go will answer. iPhones have none.
      if (by >= SWIPE_REPLY && at.by < SWIPE_REPLY) navigator.vibrate?.(10);
      at.by = by;
      show(by);
    },
    onTouchEnd: () => end(true),
    onTouchCancel: () => end(false),
  };
  return { row, icon, handlers };
}

function Bubble({
  mine,
  sender,
  first,
  foot,
  tagged,
  flash,
  onMenu,
  onSwipe,
  below,
  children,
}: {
  mine: boolean;
  sender: string | null;
  first: boolean;
  foot: ReactNode;
  /** It tags the person reading it. */
  tagged?: boolean;
  /** Just scrolled to. */
  flash?: boolean;
  onMenu?: (x: number, y: number) => void;
  /** Slid to the right. */
  onSwipe?: () => void;
  /** The reactions. */
  below?: ReactNode;
  children: ReactNode;
}) {
  const swipe = useSwipe(onSwipe);
  return (
    <div
      {...swipe.handlers}
      className={cn(
        "relative flex flex-col",
        // Sideways is ours; up and down stays the browser's.
        onSwipe && "[touch-action:pan-y_pinch-zoom]",
        mine ? "items-end" : "items-start",
        first ? "mt-2.5" : "mt-0.5",
      )}
    >
      {onSwipe && (
        <span
          ref={swipe.icon}
          aria-hidden
          className="pointer-events-none absolute left-0 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-primary/15 text-primary opacity-0"
        >
          <Reply className="h-4 w-4" />
        </span>
      )}
      <div
        ref={swipe.row}
        className={cn(
          "group flex w-full items-center gap-0.5",
          mine ? "flex-row-reverse" : "flex-row",
        )}
      >
        <div
          onContextMenu={
            onMenu &&
            ((e) => {
              // A link keeps the browser's own menu, as does picked-out text.
              if ((e.target as Element).closest("a") || window.getSelection()?.toString()) return;
              e.preventDefault();
              onMenu(e.clientX, e.clientY);
            })
          }
          className={cn(
            "min-w-0 max-w-[82%] rounded-2xl px-3.5 py-2 text-[15px] leading-normal shadow-[0_1px_4px_rgb(5_35_80/0.22)] transition-shadow sm:max-w-[70%]",
            mine ? "chat-own" : "border bg-card",
            tagged &&
              "border-warning bg-[color-mix(in_oklab,var(--color-warning)_15%,var(--color-card))]",
            first && (mine ? "rounded-tr-md" : "rounded-tl-md"),
            flash && "ring-4 ring-warning/60",
          )}
        >
          {first && sender && (
            <div className="mb-0.5 text-xs font-semibold text-primary">{sender}</div>
          )}
          {children}
          <span
            className="float-right ml-2 mt-1 text-[11px] tabular-nums text-muted-foreground"
          >
            {foot}
          </span>
        </div>
        {onMenu && (
          <button
            type="button"
            aria-label="Message options"
            aria-haspopup="menu"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              onMenu(r.left + r.width / 2, r.bottom - 8);
            }}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-card/80 text-foreground/80 opacity-0 hover:bg-card focus-visible:opacity-100 group-hover:opacity-100 [@media(pointer:coarse)]:opacity-70"
          >
            <ChevronDown className="h-4 w-4" aria-hidden />
          </button>
        )}
      </div>
      {below}
    </div>
  );
}

const Pill = ({ children, line }: { children: ReactNode; line?: boolean }) => (
  <div
    className={cn(
      "my-3 flex items-center justify-center gap-3 text-center text-xs",
      line ? "font-semibold text-primary" : "text-muted-foreground",
    )}
  >
    {line && <span className="h-px flex-1 bg-primary/30" />}
    <span
      className={cn(
        "max-w-[85%] rounded-full bg-card px-3 py-1 [overflow-wrap:anywhere]",
        !line && "shadow-sm",
      )}
    >
      {children}
    </span>
    {line && <span className="h-px flex-1 bg-primary/30" />}
  </div>
);

const FIVE_MIN = 5 * 60_000;

/** One chat: its people on top, the 15-day notice, the messages and the box to write in. */
export function Conversation({
  id,
  row,
  small,
  quiet,
  tools,
  outgoing,
  target,
  onShown,
  onSend,
  onRetry,
  onBack,
  onPrivate,
}: {
  id: number;
  row?: ChatRoomRow;
  /** In the small window: the way back to the list always shows. */
  small?: boolean;
  /** Do not take the cursor when it opens. */
  quiet?: boolean;
  tools?: ReactNode;
  outgoing: Outgoing[];
  /** A message to scroll to: from a tag's alert. */
  target?: number;
  onShown: () => void;
  onSend: (
    body: string,
    over: { voice?: VoiceClip; reply?: ChatQuote | null; mentions?: number[] },
  ) => void;
  onRetry: (key: string) => void;
  onBack: () => void;
  /** Answer a group's message in private. */
  onPrivate: (person: number, quote: ChatQuote) => void;
}) {
  const qc = useQueryClient();
  const user = useAuth().user;
  const me = user?.id;
  const [info, setInfo] = useState(false);
  const [searching, setSearching] = useState(false);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [asking, setAsking] = useState<{
    what: "receipts" | "forward" | "delete";
    m: ChatMessage;
  } | null>(null);
  const [reply, setReplyNow] = useState<ChatQuote | null>(() => replies.get(id) ?? null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const setReply = useCallback(
    (q: ChatQuote | null) => {
      if (q) replies.set(id, q);
      else replies.delete(id);
      setReplyNow(q);
      setEditing(null);
    },
    [id],
  );
  const answer = useCallback((m: ChatMessage) => setReply(quoteOf(m, null)), [setReply]);
  const { data: room } = useQuery({
    queryKey: chatKeys.room(id),
    queryFn: () => fetchChatRoom(id),
    refetchInterval: 60_000,
  });
  const { data, error, isPending, isFetchedAfterMount, refetch } = useQuery({
    queryKey: chatKeys.messages(id),
    queryFn: () => syncMessages(qc, id),
    refetchInterval: 3_000,
    staleTime: 0,
  });

  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const heightBefore = useRef<number | null>(null);
  const loading = useRef(false);
  const [away, setAway] = useState(false);
  const [older, setOlder] = useState(false);
  const messages = data?.messages ?? [];
  const lastId = messages.at(-1)?.id ?? 0;
  // The server gives back the key of an own message, so its waiting copy can go.
  const arrived = new Set(messages.map((m) => m.key).filter(Boolean));
  const waiting = outgoing.filter((o) => !arrived.has(o.key));
  // One whose answer was lost on a bad signal did arrive: nothing is left to send.
  const landed = outgoing.filter((o) => o.state === "failed" && arrived.has(o.key)).map((o) => o.key).join();
  useEffect(() => {
    if (landed) markOutgoing(landed.split(","), "sent");
  }, [landed]);

  // Where "New messages" goes: the first one unread when the chat was opened. What arrives while
  // it is open needs no line, and answering takes the line away (null). With more unread than
  // was loaded, the line waits until its place is loaded too.
  const [unread, setUnread] = useState<{ after: number; to: number } | null>();
  useEffect(() => {
    if (unread === undefined && isFetchedAfterMount && data)
      setUnread({ after: data.read_id, to: data.messages.at(-1)?.id ?? 0 });
  }, [unread, isFetchedAfterMount, data]);
  const placed = !!unread && (!data?.more || (messages[0]?.id ?? 0) <= unread.after);
  const firstNew = placed
    ? messages.find(
        (m) => m.id > unread.after && m.id <= unread.to && !m.system && m.sender_id !== me,
      )?.id
    : undefined;

  const toEnd = useCallback(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, []);

  // Older messages on top must not move what is being read; new ones scroll in only at the end.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (heightBefore.current !== null) {
      el.scrollTop += el.scrollHeight - heightBefore.current;
      heightBefore.current = null;
    } else if (atEnd.current) toEnd();
  }, [messages.length, lastId, waiting.length, firstNew, toEnd]);
  // Coming back to the page, the router puts the old scroll position back; a chat opens at its end.
  const moved = useRef(false);
  useEffect(() => {
    if (isFetchedAfterMount && !moved.current) toEnd();
  }, [isFetchedAfterMount, toEnd]);
  // The box shrinks when the keyboard opens or the text grows: stay at the end.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const seen = new ResizeObserver(() => atEnd.current && toEnd());
    seen.observe(el);
    return () => seen.disconnect();
  }, [isPending, toEnd]);

  // Read once it was really on screen: this tab in front, and scrolled to the end.
  const marked = useRef(0);
  const mark = useCallback(() => {
    if (
      !lastId ||
      lastId <= marked.current ||
      !atEnd.current ||
      document.visibilityState !== "visible"
    )
      return;
    marked.current = lastId;
    markChatRead(id, lastId)
      .then(() => {
        void qc.invalidateQueries({ queryKey: chatKeys.unread });
        void qc.invalidateQueries({ queryKey: chatKeys.rooms });
      })
      .catch(() => {
        marked.current = 0;
      });
  }, [id, lastId, qc]);
  useEffect(() => {
    if (isFetchedAfterMount) mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [isFetchedAfterMount, mark]);

  const onScroll = () => {
    const el = box.current!;
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    setAway(!atEnd.current);
    if (atEnd.current) mark();
    if (el.scrollTop < 200 && data?.more && !loading.current) {
      loading.current = true;
      setOlder(true);
      // Measured when they land on top, not when a new message lands below in the meantime.
      const top = messages[0]?.id ?? 0;
      const unsubscribe = qc.getQueryCache().subscribe((e) => {
        if (
          e.type !== "updated" ||
          e.action.type !== "success" ||
          e.query.queryKey[1] !== "messages" ||
          e.query.queryKey[2] !== id
        )
          return;
        const now =
          (e.query.state.data as { messages: ChatMessage[] } | undefined)?.messages[0]?.id ?? top;
        if (now < top) heightBefore.current = box.current?.scrollHeight ?? null;
      });
      loadOlderMessages(qc, id)
        .catch(() => {})
        .finally(() => {
          unsubscribe();
          loading.current = false;
          setOlder(false);
        });
    }
  };

  /* Scrolling to one message: a quote, a search result, the pinned one or a tag. */
  const [jump, setJump] = useState<number | null>(null);
  const [flash, setFlash] = useState<number | null>(null);
  const jumpTo = useCallback(
    async (to: number) => {
      moved.current = true;
      atEnd.current = false;
      setOlder(true);
      try {
        if (await loadBackTo(qc, id, to)) setJump(to);
        else toast.info("That message is no longer there.");
      } catch (e) {
        toast.error(friendlyError(e));
      } finally {
        setOlder(false);
      }
    },
    [qc, id],
  );
  useLayoutEffect(() => {
    if (!jump) return;
    const list = box.current;
    const el = list?.querySelector(`[data-message="${jump}"]`);
    if (!list || !el) return;
    atEnd.current = false;
    heightBefore.current = null;
    // Only the list moves: scrollIntoView would move the page around it too.
    const row = el.getBoundingClientRect();
    const view = list.getBoundingClientRect();
    list.scrollTop += row.top - view.top - (view.height - row.height) / 2;
    setFlash(jump);
    setJump(null);
  }, [jump, messages.length]);
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 1_800);
    return () => clearTimeout(timer);
  }, [flash]);
  useEffect(() => {
    if (!target || !isFetchedAfterMount) return;
    void jumpTo(target);
    onShown();
    // onShown is a new function each time; the target is what counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, isFetchedAfterMount, jumpTo]);

  const failed = (e: unknown) => toast.error(friendlyError(e));
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: chatKeys.messages(id) });
    void qc.invalidateQueries({ queryKey: chatKeys.rooms });
    void qc.invalidateQueries({ queryKey: chatKeys.room(id) });
  };
  const react = useCallback(
    (m: ChatMessage, emoji: string) => {
      const mine = m.reactions.find((r) => r.mine)?.emoji;
      reactToChatMessage(id, m.id, mine === emoji ? null : emoji)
        .then((now) => patchMessage(qc, id, now))
        .catch(failed);
    },
    [qc, id],
  );
  const save = useMutation({
    mutationFn: (v: { m: ChatMessage; body: string; mentions: number[] }) =>
      editChatMessage(id, v.m.id, v.body, v.mentions),
    onSuccess: (now) => {
      patchMessage(qc, id, now);
      setEditing(null);
      void qc.invalidateQueries({ queryKey: chatKeys.rooms });
    },
    onError: failed,
  });
  const mute = useMutation({
    mutationFn: (until: MuteFor) => muteChat(id, until),
    onSuccess: (_r, until) => {
      toast.success(until === "off" ? "Alerts are on for this chat" : "Chat muted", {
        description: until === "off" ? undefined : "A tag or a reply to you still alerts.",
      });
      refresh();
    },
    onError: failed,
  });
  const pin = useMutation({
    mutationFn: (message: number | null) => pinChatMessage(id, message),
    onSuccess: refresh,
    onError: failed,
  });
  const openMenu = useCallback((m: ChatMessage, x: number, y: number) => setMenu({ m, x, y }), []);

  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  const name = room?.name ?? row?.name ?? "Chat";
  const other = room?.other ?? row?.other;
  const group = (room?.kind ?? row?.kind) === "GROUP";
  const off = other && !other.is_active;
  const under = group
    ? `${room?.members.length ?? row?.members ?? 0} members${room?.owner ? ` · run by ${room.owner.id === me ? "you" : room.owner.name}` : ""}`
    : other
      ? whoIs(other)
      : "";
  const days = room?.keep_days ?? 15;
  const muted = room?.muted_until ?? row?.muted_until;
  const others = group ? (room?.members ?? []).filter((p) => p.id !== me) : [];
  const asClient = user?.role === "CLIENT";
  const withClient = !asClient && group && !!(room?.has_client ?? row?.has_client);
  const closed = off
    ? "This person's login is switched off, so they cannot get messages."
    : room?.closed;
  // With a client in the group not everyone in it may write to everyone else in private.
  const { data: people } = useQuery({ ...peopleQuery, enabled: group });
  const mayAsk = new Set(people?.map((p) => p.id));
  const mayPin = group && !!room?.member && !!room.can_manage;
  const quoteOf = (m: ChatMessage, from: string | null): ChatQuote => ({
    id: m.id,
    sender_id: m.sender_id,
    sender_name: m.sender_name,
    body: m.body,
    deleted: false,
    created_at: m.created_at,
    group: from,
  });
  const seen = data?.seen;
  const tickOf = (m: ChatMessage): Tick | undefined =>
    m.sender_id !== me || !seen
      ? undefined
      : m.id <= seen.read_id
        ? "read"
        : m.id <= seen.delivered_id
          ? "delivered"
          : "sent";

  const head = (
    <span className="min-w-0 flex-1 text-left">
      <h2 className="truncate text-base font-semibold leading-tight">{name}</h2>
      <span className="block truncate text-xs text-muted-foreground">{under}</span>
    </span>
  );

  return (
    <section aria-label={`Chat: ${name}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-2 sm:px-3">
        <Button
          variant="ghost"
          size="icon"
          className={cn("rounded-full", !small && "md:hidden")}
          onClick={onBack}
          aria-label="Back to all chats"
        >
          <ArrowLeft className="h-5 w-5" aria-hidden />
        </Button>
        <ChatAvatar
          id={other?.id ?? id}
          name={name}
          photo={other?.photo_url ?? room?.photo_url ?? row?.photo_url}
          group={group}
          className="h-9 w-9"
        />
        {group ? (
          <button
            type="button"
            onClick={() => setInfo(true)}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1 py-1 hover:bg-muted/60"
            aria-label={`${name}: members`}
          >
            {head}
            <Info className="h-4.5 w-4.5 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        ) : (
          head
        )}
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 rounded-full"
          aria-label="Search in this chat"
          aria-pressed={searching}
          onClick={() => setSearching((s) => !s)}
        >
          <Search className="h-4.5 w-4.5" aria-hidden />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 rounded-full"
              aria-label={muted ? `Alerts: ${mutedText(muted)}` : "Alerts from this chat"}
            >
              {muted ? (
                <BellOff className="h-4.5 w-4.5 text-muted-foreground" aria-hidden />
              ) : (
                <Bell className="h-4.5 w-4.5" aria-hidden />
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuLabel>{muted ? mutedText(muted) : "Mute this chat"}</DropdownMenuLabel>
            <p className="px-2 pb-1.5 text-xs text-muted-foreground">
              A tag or a reply to you still alerts.
            </p>
            {muted && (
              <DropdownMenuItem className="min-h-10" onSelect={() => mute.mutate("off")}>
                Turn alerts on
              </DropdownMenuItem>
            )}
            <DropdownMenuItem className="min-h-10" onSelect={() => mute.mutate("8h")}>
              For 8 hours
            </DropdownMenuItem>
            <DropdownMenuItem className="min-h-10" onSelect={() => mute.mutate("1w")}>
              For 1 week
            </DropdownMenuItem>
            <DropdownMenuItem className="min-h-10" onSelect={() => mute.mutate("always")}>
              Always
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {tools && <div className="hidden items-center gap-1 border-l pl-2 md:flex">{tools}</div>}
      </header>
      <p className="flex shrink-0 items-center justify-center gap-1.5 border-b bg-warning/15 px-3 py-1.5 text-center text-xs font-medium text-foreground">
        <Timer className="h-3.5 w-3.5 shrink-0" aria-hidden /> Messages are deleted {days} days
        after they are sent.
      </p>
      {withClient && (
        <p className="flex shrink-0 items-center justify-center gap-1.5 border-b bg-primary/10 px-3 py-1.5 text-center text-xs font-medium text-foreground">
          <UserRoundCheck className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden /> A client is
          in this group and reads every message.
        </p>
      )}
      {data?.pinned && !searching && (
        <button
          type="button"
          onClick={() => void jumpTo(data.pinned!.id)}
          className="flex min-h-11 shrink-0 items-center gap-2.5 border-b bg-card px-3 py-1.5 text-left text-xs hover:bg-muted/60 sm:px-5"
        >
          <Pin className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0">
            <span className="block truncate font-semibold text-primary">
              Pinned · {data.pinned.sender_name ?? "Deleted user"}
            </span>
            <span className="as-typed block truncate">{data.pinned.body}</span>
          </span>
        </button>
      )}
      {status === 403 ? (
        <div className="flex flex-1 items-center justify-center">
          <ErrorState bare title="This chat is closed to you" error={error} />
        </div>
      ) : isPending ? (
        <div className="flex flex-1 items-center justify-center">
          <LoadingState bare label="Loading messages…" />
        </div>
      ) : !data ? (
        <div className="flex flex-1 items-center justify-center">
          <ErrorState bare error={error} onRetry={() => refetch()} />
        </div>
      ) : (
        <>
          <div className="relative min-h-0 flex-1">
            <div aria-hidden className="chat-wallpaper absolute inset-0" />
            {searching && (
              <SearchPanel
                room={id}
                me={me}
                onClose={() => setSearching(false)}
                onPick={(m) => {
                  setSearching(false);
                  void jumpTo(m);
                }}
              />
            )}
            {/* Over the messages, not among them: it must not move what is being read. */}
            {older && (
              <span
                role="status"
                className="absolute left-1/2 top-2 z-10 -translate-x-1/2 rounded-full border bg-card p-1.5 shadow-md"
              >
                <Loader2
                  className="h-4 w-4 animate-spin text-muted-foreground"
                  aria-label="Loading older messages"
                />
              </span>
            )}
            <div
              ref={box}
              onScroll={onScroll}
              role="log"
              aria-label="Messages"
              onPointerDown={() => (moved.current = true)}
              onWheel={() => (moved.current = true)}
              onKeyDown={() => (moved.current = true)}
              tabIndex={0}
              // `relative` holds the hidden words for screen readers, which would stretch the page.
              className="chat-solid-cards relative h-full overflow-y-auto overflow-x-hidden overscroll-contain px-3 pb-3 outline-none [overflow-anchor:none] sm:px-5"
            >
              {/* Few messages sit at the bottom, by the box they were written in. */}
              <div className="flex min-h-full flex-col justify-end">
                {!messages.length && !waiting.length && (
                  <p className="mx-auto my-auto rounded-full bg-card px-4 py-2 text-center text-sm text-muted-foreground shadow-sm">
                    No messages yet. Say hello 👋
                  </p>
                )}
                {messages.map((m, i) => (
                  <Row
                    key={m.id}
                    m={m}
                    room={id}
                    before={messages[i - 1]}
                    mine={m.sender_id === me}
                    group={group}
                    isNew={m.id === firstNew}
                    me={me}
                    tick={tickOf(m)}
                    flash={m.id === flash}
                    onMenu={openMenu}
                    onReply={answer}
                    onJump={jumpTo}
                    onReact={react}
                  />
                ))}
                {waiting.map((o) => (
                  <Bubble
                    key={o.key}
                    mine
                    sender={null}
                    first
                    foot={
                      o.state === "failed" ? (
                        <button
                          type="button"
                          onClick={() => onRetry(o.key)}
                          className="font-semibold text-destructive underline dark:text-red-200"
                        >
                          Not sent. Try again
                        </button>
                      ) : o.state === "sent" ? (
                        <>
                          {clock(o.at)}
                          <Ticks state="sent" />
                        </>
                      ) : (
                        "Sending…"
                      )
                    }
                  >
                    {o.reply && <Quote q={o.reply} mine me={me} />}
                    {o.voice ? (
                      <VoicePlayer clip={o.voice.blob} seconds={o.voice.seconds} mine />
                    ) : (
                      <RichText text={o.body} mine />
                    )}
                  </Bubble>
                ))}
              </div>
            </div>
            {away && (
              <Button
                size="icon"
                variant="outline"
                className="absolute bottom-3 right-4 rounded-full bg-background shadow-md"
                aria-label={
                  row?.unread ? `${row.unread} new, go to the newest` : "Go to the newest message"
                }
                onClick={toEnd}
              >
                <ArrowDown className="h-4 w-4" aria-hidden />
                {!!row?.unread && (
                  <span className="absolute -right-1 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold text-primary-foreground">
                    {row.unread}
                  </span>
                )}
              </Button>
            )}
          </div>
          {closed ? (
            <p className="shrink-0 border-t p-4 text-center text-sm text-muted-foreground">
              {closed}
            </p>
          ) : (
            <Composer
              id={id}
              quiet={quiet}
              members={others}
              reply={reply}
              onDropReply={() => setReply(null)}
              editing={editing}
              onDropEdit={() => setEditing(null)}
              onEdit={(body, mentions) =>
                body === editing!.body
                  ? setEditing(null)
                  : save.mutate({ m: editing!, body, mentions })
              }
              onSend={(body, over) => {
                atEnd.current = true;
                setUnread(null);
                onSend(body, { ...over, reply });
                setReply(null);
              }}
            />
          )}
        </>
      )}
      {info && <GroupDialog id={id} onClose={() => setInfo(false)} onGone={onBack} />}
      <MessageMenu
        at={menu}
        me={me}
        group={group}
        mayPin={mayPin}
        pinned={data?.pinned?.id}
        others={others.filter((p) => mayAsk.has(p.id))}
        mayForward={!asClient}
        onClose={() => setMenu(null)}
        onReact={react}
        onReply={answer}
        onPrivate={(m) => onPrivate(m.sender_id!, quoteOf(m, name))}
        onEdit={(m) => {
          setReply(null);
          setEditing(m);
        }}
        onPin={(m) => pin.mutate(m)}
        onAsk={(what, m) => setAsking({ what, m })}
      />
      {asking?.what === "receipts" && (
        <ReceiptsDialog room={id} m={asking.m} onClose={() => setAsking(null)} />
      )}
      {asking?.what === "forward" && (
        <ForwardDialog room={id} m={asking.m} onClose={() => setAsking(null)} />
      )}
      {asking?.what === "delete" && (
        <DeleteDialog room={id} m={asking.m} onClose={() => setAsking(null)} onDone={refresh} />
      )}
    </section>
  );
}

const Row = memo(function Row({
  m,
  room,
  before,
  mine,
  group,
  isNew,
  me,
  tick,
  flash,
  onMenu,
  onReply,
  onJump,
  onReact,
}: {
  m: ChatMessage;
  room: number;
  before?: ChatMessage;
  mine: boolean;
  group: boolean;
  isNew: boolean;
  me?: number;
  tick?: Tick;
  flash: boolean;
  onMenu: (m: ChatMessage, x: number, y: number) => void;
  onReply: (m: ChatMessage) => void;
  onJump: (id: number) => void;
  onReact: (m: ChatMessage, emoji: string) => void;
}) {
  const newDay =
    !before || new Date(before.created_at).toDateString() !== new Date(m.created_at).toDateString();
  const first =
    newDay ||
    isNew ||
    before!.system ||
    before!.sender_id !== m.sender_id ||
    Date.parse(m.created_at) - Date.parse(before!.created_at) > FIVE_MIN;
  return (
    <>
      {newDay && <Pill>{dayLabel(m.created_at)}</Pill>}
      {isNew && <Pill line>New messages</Pill>}
      {m.system ? (
        <Pill>{m.body}</Pill>
      ) : (
        <div data-message={m.id}>
          <Bubble
            mine={mine}
            sender={group && !mine ? (m.sender_name ?? "Deleted user") : null}
            first={first}
            tagged={m.tags_me}
            flash={flash}
            onMenu={m.deleted ? undefined : (x, y) => onMenu(m, x, y)}
            onSwipe={m.deleted ? undefined : () => onReply(m)}
            foot={
              <>
                {m.edited && !m.deleted && "edited "}
                {clock(m.created_at)}
                {tick && !m.deleted && <Ticks state={tick} />}
              </>
            }
            below={
              m.reactions.length > 0 && (
                <div className={cn("-mt-1 flex flex-wrap gap-1", mine ? "mr-2" : "ml-2")}>
                  {m.reactions.map((r) => (
                    <button
                      key={r.emoji}
                      type="button"
                      onClick={() => onReact(m, r.emoji)}
                      aria-pressed={r.mine}
                      aria-label={`${r.emoji} from ${r.names.join(", ")}`}
                      title={r.names.join(", ")}
                      className={cn(
                        "inline-flex h-7 items-center gap-1 rounded-full border bg-card px-2 text-sm shadow-sm",
                        r.mine &&
                          "border-primary bg-[color-mix(in_oklab,var(--color-primary)_10%,var(--color-card))]",
                      )}
                    >
                      {r.emoji}
                      {r.count > 1 && (
                        <span className="text-xs font-semibold tabular-nums">{r.count}</span>
                      )}
                    </button>
                  ))}
                </div>
              )
            }
          >
            {m.deleted ? (
              <span className="italic opacity-80">
                <Ban className="mr-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden />
                This message was deleted
              </span>
            ) : (
              <>
                {m.forwarded && (
                  <span className="mb-0.5 flex items-center gap-1 text-xs italic opacity-80">
                    <Forward className="h-3.5 w-3.5" aria-hidden /> Forwarded
                  </span>
                )}
                {m.reply && <Quote q={m.reply} mine={mine} me={me} onJump={onJump} />}
                {m.voice_seconds ? (
                  <VoicePlayer room={room} message={m.id} seconds={m.voice_seconds} mine={mine} />
                ) : (
                  <RichText text={m.body} tags={m.tags} mine={mine} />
                )}
              </>
            )}
          </Bubble>
        </div>
      )}
    </>
  );
});
