import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCheck,
  Clock,
  Copy,
  Forward,
  Loader2,
  MessageSquareReply,
  Pencil,
  Pin,
  PinOff,
  Reply,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  chatKeys,
  deleteChatMessage,
  fetchChatReceipts,
  fetchChatRooms,
  forwardChatMessage,
  type ChatMessage,
  type ChatPerson,
  type ChatReader,
} from "@/api/chat";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { matchesPerson, peopleQuery } from "./PeoplePicker";
import { ChatAvatar, ClientTag, clock, newKey, shortWhen, whoIs } from "./parts";

/** The same ones as the server takes (controllers/chat.controller.ts). */
const REACTIONS = ["👍", "🙏", "✅", "❤️", "😂", "😮", "👏", "❌"];
const EDIT_MS = 15 * 60_000;
const DELETE_MS = 60 * 60_000;

export interface MenuAt {
  m: ChatMessage;
  x: number;
  y: number;
}

/** What can be done with one message. One menu for the whole chat, opened where it was asked for. */
export function MessageMenu({
  at,
  me,
  group,
  mayPin,
  pinned,
  others,
  mayForward,
  onClose,
  onReact,
  onReply,
  onPrivate,
  onEdit,
  onPin,
  onAsk,
}: {
  at: MenuAt | null;
  me?: number;
  group: boolean;
  mayPin: boolean;
  pinned?: number;
  /** The others in the group now whom this person may also write to in private. */
  others: ChatPerson[];
  /** The staff alone: a client forwards nothing. */
  mayForward: boolean;
  onClose: () => void;
  onReact: (m: ChatMessage, emoji: string) => void;
  onReply: (m: ChatMessage) => void;
  onPrivate: (m: ChatMessage) => void;
  onEdit: (m: ChatMessage) => void;
  onPin: (message: number | null) => void;
  onAsk: (what: "receipts" | "forward" | "delete", m: ChatMessage) => void;
}) {
  // Kept while the menu fades out.
  const last = useRef<MenuAt | null>(null);
  if (at) last.current = at;
  const shown = at ?? last.current;
  if (!shown) return null;
  const { m, x, y } = shown;
  const mine = m.sender_id === me;
  const age = Date.now() - Date.parse(m.created_at);
  const item = "min-h-10 gap-2.5";
  const copy = () =>
    navigator.clipboard.writeText(m.body).then(
      () => toast.success("Copied"),
      () => toast.error("Could not copy. Select the text instead."),
    );
  return (
    <DropdownMenu open={!!at} onOpenChange={(o) => !o && onClose()}>
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none fixed h-0 w-0"
          style={{ left: x, top: y }}
        />
      </DropdownMenuTrigger>
      {/* Away from the finger, or lifting it after a long press would pick an item. */}
      <DropdownMenuContent
        sideOffset={12}
        collisionPadding={8}
        className="w-64"
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <div className="grid grid-cols-8" role="group" aria-label="React">
          {REACTIONS.map((emoji) => (
            <DropdownMenuItem
              key={emoji}
              onSelect={() => onReact(m, emoji)}
              aria-label={`React ${emoji}`}
              className={cn(
                "flex h-10 items-center justify-center p-0 text-lg",
                m.reactions.some((r) => r.mine && r.emoji === emoji) && "bg-primary/15",
              )}
            >
              {emoji}
            </DropdownMenuItem>
          ))}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem className={item} onSelect={() => onReply(m)}>
          <Reply aria-hidden /> Reply
        </DropdownMenuItem>
        {group && !mine && others.some((p) => p.id === m.sender_id) && (
          <DropdownMenuItem className={item} onSelect={() => onPrivate(m)}>
            <MessageSquareReply aria-hidden /> Reply in private
          </DropdownMenuItem>
        )}
        {mayForward && (
          <DropdownMenuItem className={item} onSelect={() => onAsk("forward", m)}>
            <Forward aria-hidden /> Forward
          </DropdownMenuItem>
        )}
        {!m.voice_seconds && (
          <DropdownMenuItem className={item} onSelect={() => void copy()}>
            <Copy aria-hidden /> Copy text
          </DropdownMenuItem>
        )}
        {mayPin && (
          <DropdownMenuItem className={item} onSelect={() => onPin(pinned === m.id ? null : m.id)}>
            {pinned === m.id ? <PinOff aria-hidden /> : <Pin aria-hidden />}
            {pinned === m.id ? "Unpin" : "Pin at the top"}
          </DropdownMenuItem>
        )}
        {mine && (
          <>
            <DropdownMenuItem className={item} onSelect={() => onAsk("receipts", m)}>
              <CheckCheck aria-hidden /> Read by
            </DropdownMenuItem>
            {!m.voice_seconds && !m.forwarded && age < EDIT_MS && (
              <DropdownMenuItem className={item} onSelect={() => onEdit(m)}>
                <Pencil aria-hidden /> Edit
              </DropdownMenuItem>
            )}
            {age < DELETE_MS && (
              <DropdownMenuItem
                className={cn(item, "text-destructive focus:text-destructive")}
                onSelect={() => onAsk("delete", m)}
              >
                <Trash2 aria-hidden /> Delete for everyone
              </DropdownMenuItem>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Who read a message and when, and who has not yet. Its sender alone sees this. */
export function ReceiptsDialog({
  room,
  m,
  onClose,
}: {
  room: number;
  m: ChatMessage;
  onClose: () => void;
}) {
  const { data, error, refetch } = useQuery({
    queryKey: ["chat", "receipts", m.id],
    queryFn: () => fetchChatReceipts(room, m.id),
    refetchInterval: 5_000,
    staleTime: 0,
  });
  const part = (title: string, icon: React.ReactNode, people: ChatReader[], none?: string) =>
    (people.length > 0 || none) && (
      <section aria-label={title}>
        <h3 className="flex items-center gap-1.5 px-3 pb-1 pt-3 text-xs font-semibold text-muted-foreground">
          {icon} {title} {people.length > 0 && `(${people.length})`}
        </h3>
        {people.length ? (
          <ul>
            {people.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-3 py-2">
                <ChatAvatar id={p.id} name={p.name} photo={p.photo_url} className="h-9 w-9" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{p.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{whoIs(p)}</span>
                </span>
                {p.at && (
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {shortWhen(p.at) === clock(p.at)
                      ? clock(p.at)
                      : `${shortWhen(p.at)}, ${clock(p.at)}`}
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-3 pb-2 text-sm text-muted-foreground">{none}</p>
        )}
      </section>
    );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Read by</DialogTitle>
          <DialogDescription className="as-typed line-clamp-2 [overflow-wrap:anywhere]">
            {m.body}
          </DialogDescription>
        </DialogHeader>
        {!data ? (
          error ? (
            <ErrorState bare error={error} onRetry={() => refetch()} />
          ) : (
            <LoadingState bare />
          )
        ) : (
          <div className="max-h-[55dvh] overflow-y-auto overscroll-contain rounded-xl border pb-1">
            {part(
              "Read",
              <CheckCheck className="h-4 w-4 text-sky-500" aria-hidden />,
              data.read,
              "Nobody yet.",
            )}
            {part(
              "Delivered, not read",
              <CheckCheck className="h-4 w-4" aria-hidden />,
              data.delivered,
            )}
            {part("Not delivered yet", <Clock className="h-4 w-4" aria-hidden />, data.waiting)}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function DeleteDialog({
  room,
  m,
  onClose,
  onDone,
}: {
  room: number;
  m: ChatMessage;
  onClose: () => void;
  onDone: () => void;
}) {
  const remove = useMutation({
    mutationFn: () => deleteChatMessage(room, m.id),
    onSuccess: () => {
      onDone();
      onClose();
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete this message for everyone?</DialogTitle>
          <DialogDescription>
            It cannot be brought back. The chat shows &ldquo;This message was deleted&rdquo;. An
            alert already on someone&rsquo;s phone may still show it.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>
            Keep
          </Button>
          <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
            Delete for everyone
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const MAX_TARGETS = 10;

/** Sends a copy to other chats and people. */
export function ForwardDialog({
  room,
  m,
  onClose,
}: {
  room: number;
  m: ChatMessage;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  /** "r12" is a chat, "p45" a person there is no chat with yet. */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const key = useRef(newKey());
  const rooms = useQuery({ queryKey: chatKeys.rooms, queryFn: fetchChatRooms });
  const people = useQuery(peopleQuery);
  const all = useMemo(() => {
    const open = (rooms.data?.rooms ?? []).filter(
      (r) => r.status === "ACTIVE" && r.id !== room && (!r.other || r.other.is_active),
    );
    const known = new Set((rooms.data?.rooms ?? []).map((r) => r.other?.id));
    return [
      ...open.map((r) => ({
        key: `r${r.id}`,
        id: r.other?.id ?? r.id,
        name: r.name,
        under: r.other ? whoIs(r.other) : `Group · ${r.members} members`,
        client: r.has_client,
        photo: r.other?.photo_url ?? r.photo_url,
        group: r.kind === "GROUP",
        fits: (t: string) =>
          r.other ? matchesPerson(r.other, t) : r.name.toLowerCase().includes(t.toLowerCase()),
      })),
      ...(people.data ?? [])
        .filter((p) => !known.has(p.id))
        .map((p) => ({
          key: `p${p.id}`,
          id: p.id,
          name: p.name,
          under: whoIs(p),
          client: p.role === "CLIENT",
          photo: p.photo_url,
          group: false,
          fits: (t: string) => matchesPerson(p, t),
        })),
    ];
  }, [rooms.data, people.data, room]);
  const shown = q.trim() ? all.filter((t) => t.fits(q.trim())) : all;
  const ids = (kind: "r" | "p") =>
    [...picked].filter((k) => k[0] === kind).map((k) => Number(k.slice(1)));
  const send = useMutation({
    mutationFn: () =>
      forwardChatMessage(room, m.id, { rooms: ids("r"), people: ids("p"), key: key.current }),
    onSuccess: (r) => {
      if (r.failed) toast.warning(`Forwarded to ${r.sent}. ${r.failed} could not get it.`);
      else toast.success(r.sent === 1 ? "Forwarded" : `Forwarded to ${r.sent}`);
      void qc.invalidateQueries({ queryKey: ["chat"] });
      onClose();
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Forward to</DialogTitle>
          <DialogDescription className="as-typed line-clamp-2 [overflow-wrap:anywhere]">
            {m.body}
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search chats and people"
            aria-label="Search chats and people"
            className="pl-9"
          />
        </div>
        {rooms.isPending || people.isPending ? (
          <LoadingState bare />
        ) : (
          <ul className="max-h-[40dvh] overflow-y-auto overscroll-contain rounded-xl border">
            {shown.map((t) => (
              <li key={t.key} className="border-b last:border-b-0">
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/60">
                  <ChatAvatar
                    id={t.id}
                    name={t.name}
                    photo={t.photo}
                    group={t.group}
                    className="h-9 w-9"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{t.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{t.under}</span>
                  </span>
                  {t.client && <ClientTag />}
                  <Checkbox
                    className="h-5 w-5"
                    aria-label={t.name}
                    checked={picked.has(t.key)}
                    disabled={!picked.has(t.key) && picked.size >= MAX_TARGETS}
                    onCheckedChange={() =>
                      setPicked((was) => {
                        const next = new Set(was);
                        if (!next.delete(t.key)) next.add(t.key);
                        return next;
                      })
                    }
                  />
                </label>
              </li>
            ))}
            {!shown.length && (
              <li className="px-3 py-6 text-center text-sm text-muted-foreground">
                Nobody matches.
              </li>
            )}
          </ul>
        )}
        <DialogFooter className="items-center gap-2">
          <span className="text-sm text-muted-foreground sm:mr-auto" role="status">
            {picked.size} of {MAX_TARGETS} picked
          </span>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!picked.size || send.isPending} onClick={() => send.mutate()}>
            {send.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
            Forward
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
