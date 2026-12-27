import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, Info, Loader2, SendHorizontal, Smile, Timer } from "lucide-react";
import {
  chatKeys,
  fetchChatRoom,
  loadOlderMessages,
  markChatRead,
  syncMessages,
  type ChatMessage,
  type ChatRoomRow,
} from "@/api/chat";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAuth } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { GroupDialog } from "./GroupDialogs";
import { ChatAvatar, clock, dayLabel } from "./parts";
import {
  canRecord,
  MicButton,
  RecordingBar,
  useVoiceRecorder,
  VoicePlayer,
  type VoiceClip,
} from "./Voice";

/** A message on its way, or one that could not be sent. */
export interface Outgoing {
  key: string;
  room: number;
  body: string;
  voice?: VoiceClip;
  at: string;
  state: "sending" | "sent" | "failed";
}

const EMOJIS =
  "👍 👌 🙏 👏 💪 🤝 ✅ ❌ 😀 😄 😂 😊 😍 😎 🤔 😅 😢 😡 😴 🥳 ❤️ 🔥 ⭐ 🎉 💯 ⚠️ ⏰ 📍 📞 📷 📦 🖨️ 🎨 🧾 💰 🚚 🚗 ⛽ 🛠️ 🏪 ☀️ 🌧️ ☕ 🍽️ 🏠 🏁 👀 🙌".split(
    " ",
  );
/** What was typed and not sent, by chat, until the page is loaded again. */
const drafts = new Map<number, string>();

const LINK = /(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]}'])/g;
const withLinks = (text: string): ReactNode =>
  text.split(LINK).map((part, i) =>
    i % 2 ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2"
      >
        {part}
      </a>
    ) : (
      part
    ),
  );

const Bubble = memo(function Bubble({
  body,
  mine,
  sender,
  first,
  foot,
  voice,
}: {
  body: string;
  mine: boolean;
  sender: string | null;
  first: boolean;
  foot: ReactNode;
  /** The player of a voice message, shown in place of its text. */
  voice?: ReactNode;
}) {
  return (
    <div
      className={cn("flex", mine ? "justify-end" : "justify-start", first ? "mt-2.5" : "mt-0.5")}
    >
      <div
        className={cn(
          "max-w-[82%] rounded-2xl px-3 py-1.5 text-[15px] leading-snug sm:max-w-[70%] sm:text-sm",
          mine ? "bg-primary-deep text-white" : "border bg-card",
          first && (mine ? "rounded-tr-md" : "rounded-tl-md"),
        )}
      >
        {first && sender && (
          <div className="mb-0.5 text-xs font-semibold text-primary">{sender}</div>
        )}
        {voice ?? (
          <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{withLinks(body)}</span>
        )}
        <span
          className={cn(
            "float-right ml-2 mt-1 text-[11px] tabular-nums",
            mine ? "text-white/80" : "text-muted-foreground",
          )}
        >
          {foot}
        </span>
      </div>
    </div>
  );
});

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
        "max-w-[85%] rounded-full px-3 py-1 [overflow-wrap:anywhere]",
        !line && "bg-muted",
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
  outgoing,
  onSend,
  onRetry,
  onBack,
}: {
  id: number;
  row?: ChatRoomRow;
  outgoing: Outgoing[];
  onSend: (body: string, voice?: VoiceClip) => void;
  onRetry: (key: string) => void;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const me = useAuth().user?.id;
  const [info, setInfo] = useState(false);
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

  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  const name = room?.name ?? row?.name ?? "Chat";
  const other = room?.other ?? row?.other;
  const group = (room?.kind ?? row?.kind) === "GROUP";
  const off = other && !other.is_active;
  const under = group
    ? `${room?.members.length ?? row?.members ?? 0} members${room?.owner ? ` · run by ${room.owner.id === me ? "you" : room.owner.name}` : ""}`
    : other
      ? roleLabel(other.role)
      : "";
  const days = room?.keep_days ?? 15;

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
          className="rounded-full md:hidden"
          onClick={onBack}
          aria-label="Back to all chats"
        >
          <ArrowLeft className="h-5 w-5" aria-hidden />
        </Button>
        <ChatAvatar
          id={other?.id ?? id}
          name={name}
          photo={other?.photo_url}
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
      </header>
      <p className="flex shrink-0 items-center justify-center gap-1.5 border-b bg-warning/15 px-3 py-1.5 text-center text-xs font-medium text-foreground">
        <Timer className="h-3.5 w-3.5 shrink-0" aria-hidden /> Messages are deleted {days} days
        after they are sent.
      </p>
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
              tabIndex={0}
              className="h-full overflow-y-auto overscroll-contain bg-muted/30 px-3 pb-3 outline-none [overflow-anchor:none] sm:px-5"
            >
              {/* Few messages sit at the bottom, by the box they were written in. */}
              <div className="flex min-h-full flex-col justify-end">
                {!messages.length && !waiting.length && (
                  <p className="my-auto py-10 text-center text-sm text-muted-foreground">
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
                  />
                ))}
                {waiting.map((o) => (
                  <Bubble
                    key={o.key}
                    body={o.body}
                    voice={
                      o.voice && <VoicePlayer clip={o.voice.blob} seconds={o.voice.seconds} mine />
                    }
                    mine
                    sender={null}
                    first
                    foot={
                      o.state === "failed" ? (
                        <button
                          type="button"
                          onClick={() => onRetry(o.key)}
                          className="font-semibold text-white underline"
                        >
                          Not sent. Try again
                        </button>
                      ) : o.state === "sent" ? (
                        clock(o.at)
                      ) : (
                        "Sending…"
                      )
                    }
                  />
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
          {off ? (
            <p className="shrink-0 border-t p-4 text-center text-sm text-muted-foreground">
              This person's login is switched off, so they cannot get messages.
            </p>
          ) : (
            <Composer
              id={id}
              onSend={(body, voice) => {
                atEnd.current = true;
                setUnread(null);
                onSend(body, voice);
              }}
            />
          )}
        </>
      )}
      {info && <GroupDialog id={id} onClose={() => setInfo(false)} onGone={onBack} />}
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
}: {
  m: ChatMessage;
  room: number;
  before?: ChatMessage;
  mine: boolean;
  group: boolean;
  isNew: boolean;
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
        <Bubble
          body={m.body}
          voice={
            m.voice_seconds ? (
              <VoicePlayer room={room} message={m.id} seconds={m.voice_seconds} mine={mine} />
            ) : undefined
          }
          mine={mine}
          sender={group && !mine ? (m.sender_name ?? "Deleted user") : null}
          first={first}
          foot={clock(m.created_at)}
        />
      )}
    </>
  );
});

function Composer({
  id,
  onSend,
}: {
  id: number;
  onSend: (body: string, voice?: VoiceClip) => void;
}) {
  const recorder = useVoiceRecorder((clip) => onSend("Voice message", clip));
  const [text, setText] = useState(() => drafts.get(id) ?? "");
  const [emojis, setEmojis] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const touch = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
  const change = (v: string) => {
    setText(v);
    if (v) drafts.set(id, v);
    else drafts.delete(id);
  };
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 140)}px`;
  }, [text]);
  // On a phone this would open the keyboard over the messages.
  useEffect(() => {
    if (!touch) area.current?.focus();
  }, [touch]);

  const submit = () => {
    const body = text.trim();
    if (!body) return;
    onSend(body);
    change("");
    area.current?.focus();
  };
  const put = (emoji: string) => {
    const el = area.current!;
    const at = el.selectionStart ?? text.length;
    const next = (text.slice(0, at) + emoji + text.slice(el.selectionEnd ?? at)).slice(0, 2000);
    change(next);
    setEmojis(false);
    // Back in the box at once, so Enter sends and does not press the emoji again.
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at + emoji.length, at + emoji.length);
    });
  };

  if (recorder.state === "recording" || recorder.state === "ready")
    return (
      <RecordingBar
        recording={recorder.state === "recording"}
        seconds={recorder.seconds}
        onSend={recorder.send}
        onDrop={recorder.drop}
      />
    );
  return (
    <form
      className="flex shrink-0 items-end gap-1.5 border-t bg-card p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Popover open={emojis} onOpenChange={setEmojis}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-11 w-11 shrink-0 rounded-full"
            aria-label="Add an emoji"
          >
            <Smile className="h-5 w-5" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="top"
          className="w-[min(21rem,calc(100vw-1rem))] p-2"
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <div className="grid grid-cols-8">
            {EMOJIS.map((x) => (
              <button
                key={x}
                type="button"
                onClick={() => put(x)}
                className="flex h-10 items-center justify-center rounded-lg text-xl hover:bg-muted"
                aria-label={`Emoji ${x}`}
              >
                {x}
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <textarea
        ref={area}
        rows={1}
        value={text}
        maxLength={2000}
        aria-label="Message"
        placeholder="Write a message"
        enterKeyHint={touch ? "enter" : "send"}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !touch && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
        className="min-h-11 min-w-0 flex-1 resize-none rounded-3xl border bg-background px-4 py-2.5 text-base leading-snug outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 md:text-sm"
      />
      {!text.trim() && canRecord() ? (
        <MicButton busy={recorder.state === "asking"} onClick={() => void recorder.start()} />
      ) : (
        // onMouseDown keeps the focus in the box, so a phone's keyboard stays open.
        <Button
          type="submit"
          size="icon"
          className="h-11 w-11 shrink-0 rounded-full"
          disabled={!text.trim()}
          aria-label="Send"
          onMouseDown={(e) => e.preventDefault()}
        >
          <SendHorizontal className="h-5 w-5" aria-hidden />
        </Button>
      )}
    </form>
  );
}
