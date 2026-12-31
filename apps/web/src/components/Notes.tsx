import { useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArrowLeft,
  Bell,
  Check,
  CheckSquare,
  Clock3,
  ExternalLink,
  Lock,
  MoreHorizontal,
  Package,
  Palette,
  Pin,
  Plus,
  Search,
  StickyNote,
  Trash2,
  Undo2,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { NotesWindow } from "./NotesWindow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PageTabs } from "@/components/common/PageTabs";
import { PageHeader } from "@/components/layout/PageHeader";
import { cn } from "@/lib/utils";
import { apiFetch } from "@/api/client";
import { fetchOrders } from "@/api/orders";
import { useAuth } from "@/lib/auth-store";
import { orderPage } from "@/lib/use-order-nav";
import { friendlyError } from "@/lib/friendly-error";

const colours = {
  Ivory: "bg-card",
  Honey: "bg-amber-100 dark:bg-amber-950",
  Mint: "bg-emerald-100 dark:bg-emerald-950",
  Sky: "bg-sky-100 dark:bg-sky-950",
  Rose: "bg-rose-100 dark:bg-rose-950",
  Lilac: "bg-violet-100 dark:bg-violet-950",
};
type Note = {
  id?: number;
  version?: number;
  ownerName?: string;
  mine: boolean;
  edit: boolean;
  title: string;
  body: string;
  colour: keyof typeof colours;
  items: { text: string; done: boolean }[];
  shares: { userId: number; edit: boolean }[];
  orderRef: string;
  pinned: boolean;
  archived: boolean;
  trashed: boolean;
  reminder: string | null;
};
const blank: Note = {
  mine: true,
  edit: true,
  title: "",
  body: "",
  colour: "Honey",
  items: [],
  shares: [],
  orderRef: "",
  pinned: false,
  archived: false,
  trashed: false,
  reminder: null,
};
type Person = { id: number; name: string; role: string };
function useNotes(enabled = true) {
  const user = useAuth().user;
  return useQuery({
    queryKey: ["notes", user?.id, "all"],
    enabled: enabled && !!user && user.role !== "CLIENT",
    queryFn: () => apiFetch<{ notes: Note[]; people: Person[] }>("/notes"),
    refetchInterval: 60000,
    gcTime: 0,
  });
}
const reminderTime = (value: string) =>
  new Date(value).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
function localInput(value: string) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function matches(n: Note, search: string) {
  const term = search.trim().toLowerCase();
  return (
    !term ||
    [n.title, n.body, n.orderRef, ...n.items.map((i) => i.text)].some((text) =>
      text.toLowerCase().includes(term),
    )
  );
}

export function QuickNote() {
  const user = useAuth().user!;
  const [mode, setMode] = useState<"closed" | "open" | "minimised">("closed");
  const [active, setActive] = useState<Note>();
  const [search, setSearch] = useState("");
  const canLeave = useRef<() => boolean>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const toggle = () => setMode(mode === "open" ? "minimised" : "open");
  const close = () => {
    if (canLeave.current && !canLeave.current()) return;
    setActive(undefined);
    setMode("closed");
    setSearch("");
    trigger.current?.focus({ preventScroll: true });
  };
  const { data } = useQuery({
    queryKey: ["notes", user.id, "due"],
    queryFn: () => apiFetch<{ due: number }>("/notes?due=1"),
    refetchInterval: 30000,
  });
  const notes = useNotes(mode === "open");
  const visible = (notes.data?.notes ?? []).filter(
    (n) => !n.trashed && !n.archived && matches(n, search),
  );
  const due = data?.due ?? 0;
  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        size="icon"
        className="relative rounded-full"
        aria-label="Notes"
        aria-expanded={mode === "open"}
        title="Notes"
        onClick={toggle}
      >
        <StickyNote size={18} />
        {!!data?.due && (
          <span className="absolute right-0 top-0 rounded-full bg-destructive px-1 text-xs text-white">
            {data.due}
          </span>
        )}
      </Button>
      {mode !== "closed" && (
        <NotesWindow
          title={active ? (active.id ? "Note" : "New Note") : "Notes"}
          editing={!!active}
          minimised={mode === "minimised"}
          toggle={toggle}
          close={close}
          back={() => {
            if (canLeave.current?.()) setActive(undefined);
          }}
        >
          {active ? (
            <Editor
              initial={active}
              people={notes.data?.people}
              close={() => setActive(undefined)}
              canLeave={canLeave}
            />
          ) : (
            <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col" data-no-save="">
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]">
                <div className="sticky top-0 z-10 flex items-center gap-2 bg-background p-4 pb-3">
                  <div className="relative min-w-0 flex-1">
                    <Search className="absolute left-3 top-2.5 text-muted-foreground" size={16} />
                    <Input
                      type="search"
                      placeholder="Search notes"
                      aria-label="Search window notes"
                      className="bg-card pl-9"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  </div>
                  <Button className="shrink-0 px-3" onClick={() => setActive(blank)} data-key="new">
                    <Plus />
                    New Note
                  </Button>
                </div>
                <div className="space-y-5 px-4 pb-4">
                  {notes.isError ? (
                    <Button variant="outline" onClick={() => notes.refetch()}>
                      Retry loading notes
                    </Button>
                  ) : notes.isPending ? (
                    <p>Loading notes…</p>
                  ) : !visible.length ? (
                    <p className="py-10 text-center text-sm text-muted-foreground">
                      {search ? "No matching notes" : "Create a note to get started."}
                    </p>
                  ) : (
                    <NoteSections
                      notes={visible}
                      open={setActive}
                      className="grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))]"
                    />
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center justify-between gap-1 border-t bg-card px-4 py-2 text-sm">
                <Link
                  to="/notes"
                  hash="reminders"
                  onClick={close}
                  className="flex h-8 items-center gap-2 hover:underline"
                >
                  <Bell size={15} />
                  Reminders
                  {due > 0 && (
                    <span className="rounded-full bg-destructive px-1.5 text-xs text-white">
                      {due}
                    </span>
                  )}
                </Link>
                <Link
                  to="/notes"
                  onClick={close}
                  className="flex h-8 items-center gap-1 font-medium text-primary hover:underline"
                >
                  All Notes
                  <ExternalLink size={14} />
                </Link>
              </div>
            </div>
          )}
        </NotesWindow>
      )}
    </>
  );
}

/** Pinned notes first, then the rest. With nothing pinned there is one list and no heading. */
function NoteSections({
  notes,
  open,
  className,
}: {
  notes: Note[];
  open: (n: Note) => void;
  className: string;
}) {
  const pinned = notes.filter((n) => n.pinned);
  const rest = notes.filter((n) => !n.pinned);
  return (
    <div className="space-y-5">
      {[
        { label: "Pinned", icon: Pin, rows: pinned },
        { label: "Other Notes", icon: Clock3, rows: rest },
      ].map(({ label, icon: Icon, rows }) =>
        !rows.length ? null : (
          <section key={label} aria-label={label}>
            {pinned.length > 0 && (
              <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
                <Icon size={15} className="text-primary" aria-hidden />
                {label}
              </h2>
            )}
            <NoteGrid notes={rows} open={open} className={className} />
          </section>
        ),
      )}
    </div>
  );
}

function NoteGrid({
  notes,
  open,
  className,
}: {
  notes: Note[];
  open: (n: Note) => void;
  className: string;
}) {
  return (
    <div className={cn("grid gap-3", className)}>
      {notes.map((n) => (
        <NoteCard key={n.id} note={n} open={() => open(n)} />
      ))}
    </div>
  );
}

/** What the note says, and under it only what is special about it: a reminder, an order, sharing. */
function NoteCard({ note: n, open }: { note: Note; open: () => void }) {
  const lines = n.body.split("\n");
  const text = (n.title ? n.body : lines.slice(1).join("\n")).trim();
  const left = n.items.filter((i) => !i.done);
  const due = !!n.reminder && Date.parse(n.reminder) <= Date.now();
  const extras: ReactNode[] = [];
  if (n.reminder)
    extras.push(
      <span
        key="reminder"
        className={cn(
          "flex items-center gap-1",
          due && "font-semibold text-[#b84500] dark:text-[#ffb870]",
        )}
      >
        <Bell size={13} aria-hidden />
        {due ? "Due · " : ""}
        {reminderTime(n.reminder)}
      </span>,
    );
  if (n.orderRef)
    extras.push(
      <span key="order" className="flex min-w-0 items-center gap-1">
        <Package size={13} className="shrink-0" aria-hidden />
        <span className="truncate">{n.orderRef.split(":").slice(1).join(":")}</span>
      </span>,
    );
  if (!n.mine || n.shares.length)
    extras.push(
      <span key="shared" className="flex min-w-0 items-center gap-1">
        <Users size={13} className="shrink-0" aria-hidden />
        <span className="truncate">
          {n.mine ? `Shared with ${n.shares.length}` : `From ${n.ownerName}`}
        </span>
      </span>,
    );
  return (
    <button
      type="button"
      onClick={open}
      className={cn(
        colours[n.colour],
        "as-typed flex min-h-24 min-w-0 flex-col gap-1.5 rounded-xl border border-black/10 p-4 text-left transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/15",
      )}
    >
      <span className="w-full truncate text-sm font-semibold">
        {n.title || lines[0] || "Checklist"}
      </span>
      {text && (
        <span className="line-clamp-3 w-full whitespace-pre-wrap break-words text-sm">{text}</span>
      )}
      {n.items.length > 0 && (
        <span className="grid w-full gap-1 text-sm">
          {left.slice(0, 3).map((i, k) => (
            <span key={k} className="flex min-w-0 items-center gap-2">
              <span className="size-3.5 shrink-0 rounded-sm border border-current opacity-60" />
              <span className="truncate">{i.text}</span>
            </span>
          ))}
          <span className="text-xs tabular-nums">
            {n.items.length - left.length} of {n.items.length} done
          </span>
        </span>
      )}
      {extras.length > 0 && (
        <span className="mt-auto flex w-full flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs">
          {extras}
        </span>
      )}
    </button>
  );
}

export function Notes() {
  const user = useAuth().user;
  const hash = useLocation().hash;
  return user && user.role !== "CLIENT" ? (
    <Board key={user.id + hash} reminders={hash === "reminders"} />
  ) : null;
}
type View = "notes" | "reminders" | "shared" | "archive" | "trash";
/** What each list says while it is empty. */
const EMPTY: Record<View, string> = {
  notes: "Write down a call, a visit or a task. Only you see it.",
  reminders: "No reminders. Open a note and press Reminder to set one.",
  shared: "Nothing shared yet. Open a note and press Share.",
  archive: "Nothing in the archive.",
  trash: "The trash is empty.",
};
const BOARD_GRID = "sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4";

function Board({ reminders }: { reminders: boolean }) {
  const { data, isPending, isError, refetch } = useNotes();
  const [view, setView] = useState<View>(reminders ? "reminders" : "notes");
  const [search, setSearch] = useState("");
  const [active, setActive] = useState<Note>();
  const all = data?.notes ?? [];
  const inView = (n: Note) => {
    if (n.trashed) return view === "trash";
    if (view === "reminders") return !!n.reminder;
    if (n.archived) return view === "archive";
    return view === "notes" || (view === "shared" && (!n.mine || n.shares.length > 0));
  };
  const rows = all.filter((n) => inView(n) && matches(n, search));
  if (view === "reminders") rows.sort((a, b) => Date.parse(a.reminder!) - Date.parse(b.reminder!));
  const due = all.filter(
    (n) => !n.trashed && n.reminder && Date.parse(n.reminder) <= Date.now(),
  ).length;
  const away = view === "archive" || view === "trash";
  return (
    <>
      <PageHeader
        title="Notes"
        description="Only you see your notes, until you share one."
        actions={
          <>
            <div className="relative min-w-0 flex-1 sm:w-64 sm:flex-none">
              <Search
                className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                size={16}
                aria-hidden
              />
              <Input
                type="search"
                className="pl-9"
                placeholder="Search notes"
                aria-label="Search notes"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Button onClick={() => setActive(blank)} data-key="new">
              <Plus size={16} /> New Note
            </Button>
          </>
        }
      />
      {away ? (
        <div className="mb-5 flex min-h-11 items-center gap-3 border-b">
          <Button variant="ghost" size="sm" onClick={() => setView("notes")}>
            <ArrowLeft aria-hidden /> Back to notes
          </Button>
          <h2 className="text-sm font-semibold">{view === "trash" ? "Trash" : "Archive"}</h2>
        </div>
      ) : (
        <PageTabs
          label="Notes"
          className="flex-row items-end justify-between"
          tabs={[
            { key: "notes", label: "Notes" },
            { key: "reminders", label: "Reminders", count: due },
            { key: "shared", label: "Shared" },
          ]}
          value={view}
          onChange={(v: View) => setView(v)}
          aside={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm">
                  <MoreHorizontal aria-hidden /> More
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setView("archive")}>
                  <Archive aria-hidden /> Archive
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setView("trash")}>
                  <Trash2 aria-hidden /> Trash
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          }
        />
      )}
      {isError ? (
        <Button onClick={() => refetch()}>Retry loading notes</Button>
      ) : isPending ? (
        <p>Loading notes…</p>
      ) : !rows.length ? (
        <div className="py-16 text-center text-muted-foreground">
          <StickyNote className="mx-auto mb-3" size={32} aria-hidden />
          {search ? "No matching notes" : EMPTY[view]}
        </div>
      ) : view === "notes" ? (
        <NoteSections notes={rows} open={setActive} className={BOARD_GRID} />
      ) : (
        <NoteGrid notes={rows} open={setActive} className={BOARD_GRID} />
      )}
      {active && (
        <Editor initial={active} people={data?.people} close={() => setActive(undefined)} />
      )}
    </>
  );
}

/** The extras of a note. Each opens under the row of buttons, one at a time. */
type Extra = "reminder" | "order" | "share" | "colour";

function Editor({
  initial,
  people,
  close,
  canLeave,
}: {
  initial: Note;
  people?: Person[];
  close: () => void;
  canLeave?: Ref<() => boolean>;
}) {
  const [n, set] = useState(initial);
  const patch = (changes: Partial<Note>) => set((prev) => ({ ...prev, ...changes }));
  const user = useAuth().user!;
  const client = useQueryClient();
  const [panel, setPanel] = useState<Extra | null>(null);
  const [order, setOrder] = useState("");
  const [query, setQuery] = useState("");
  const orders = useQuery({
    queryKey: ["note-orders", user.id, user.role, query],
    enabled: !!query,
    queryFn: () => fetchOrders({ q: query, section: "all", limit: 10 }),
    gcTime: 0,
  });
  const save = useMutation({
    mutationFn: (value: Note) =>
      apiFetch("/notes", {
        method: "POST",
        data: { ...value, items: value.items.filter((i) => i.text.trim()) },
      }),
    onSuccess: (_, value) => {
      void client.invalidateQueries({ queryKey: ["notes", user.id] });
      toast.success(
        value.trashed !== initial.trashed
          ? value.trashed
            ? "Moved to trash"
            : "Note restored"
          : value.archived !== initial.archived
            ? value.archived
              ? "Moved to archive"
              : "Back in your notes"
            : "Note saved",
      );
      close();
    },
    onError: (e) => toast.error(friendlyError(e, "Could not save note.")),
  });
  const valid = !!(n.title.trim() || n.body.trim() || n.items.some((i) => i.text.trim()));
  const allowed = () =>
    !save.isPending && (n === initial || window.confirm("Discard unsaved changes?"));
  useImperativeHandle(canLeave, () => allowed);
  const dismiss = () => {
    if (allowed()) close();
  };
  const orderId = n.orderRef.split(":")[0];
  const href = /^[1-9]\d*$/.test(orderId) ? orderPage(user.role, orderId) : null;
  const submit = () => {
    if (!n.trashed && valid && !save.isPending) save.mutate(n);
  };
  const description = n.mine
    ? n.shares.length
      ? "Shared with " + n.shares.length + (n.shares.length === 1 ? " employee" : " employees")
      : "Private to you"
    : n.ownerName + (n.edit ? " · Can edit" : " · View only");
  const orderNo = n.orderRef.split(":").slice(1).join(":");
  // A view-only note still takes the person's own reminder; the order shows when there is one.
  const extras: { key: Extra; label: string; icon: LucideIcon; on: boolean }[] = [
    {
      key: "reminder",
      label: n.reminder ? reminderTime(n.reminder) : "Reminder",
      icon: Bell,
      on: !!n.reminder,
    },
  ];
  if (n.edit || n.orderRef)
    extras.push({ key: "order", label: orderNo || "Order", icon: Package, on: !!n.orderRef });
  if (n.mine)
    extras.push({
      key: "share",
      label: n.shares.length ? `Shared with ${n.shares.length}` : "Share",
      icon: Users,
      on: n.shares.length > 0,
    });
  if (n.edit) extras.push({ key: "colour", label: "Colour", icon: Palette, on: false });
  const content = (
    <div
      className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          submit();
        }
      }}
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 text-sm [scrollbar-width:thin]">
        <div className={cn("flex items-start gap-1", !canLeave && "pr-8")}>
          {canLeave ? (
            <p className="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-muted-foreground">
              {n.mine && !n.shares.length ? <Lock size={15} /> : <Users size={15} />}
              {description}
            </p>
          ) : (
            <div className="min-w-0 flex-1 space-y-1">
              <DialogTitle>{n.id ? "Note" : "New Note"}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </div>
          )}
          {!n.trashed && (
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={n.pinned}
              className={cn(n.pinned && "bg-primary/10 text-primary")}
              onClick={() => patch({ pinned: !n.pinned })}
            >
              <Pin className={cn(n.pinned && "fill-current")} aria-hidden />
              {n.pinned ? "Pinned" : "Pin"}
            </Button>
          )}
          {n.id && !n.trashed && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-9"
                  aria-label="More"
                  title="More"
                >
                  <MoreHorizontal aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={!valid || save.isPending}
                  onSelect={() => save.mutate({ ...n, archived: !n.archived })}
                >
                  {n.archived ? <Undo2 aria-hidden /> : <Archive aria-hidden />}
                  {n.archived ? "Take out of archive" : "Move to archive"}
                </DropdownMenuItem>
                {n.mine && (
                  <DropdownMenuItem
                    disabled={save.isPending}
                    onSelect={() => save.mutate({ ...n, trashed: true })}
                  >
                    <Trash2 aria-hidden /> Move to trash
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        <fieldset
          disabled={!n.edit || n.trashed}
          className={colours[n.colour] + " min-w-0 space-y-2 rounded-xl border p-4"}
        >
          <input
            className="block w-full bg-transparent text-lg font-semibold outline-none"
            aria-label="Title"
            autoFocus
            placeholder="Title"
            maxLength={180}
            value={n.title}
            onChange={(e) => patch({ title: e.target.value })}
          />
          <textarea
            className="block min-h-24 w-full resize-y bg-transparent text-base leading-6 md:text-sm"
            aria-label="Note"
            placeholder="Write a note…"
            maxLength={30000}
            value={n.body}
            onChange={(e) => patch({ body: e.target.value })}
          />
          {n.items.map((item, i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                type="checkbox"
                aria-label={"Complete item " + (i + 1)}
                checked={item.done}
                onChange={() =>
                  patch({ items: n.items.map((v, j) => (j === i ? { ...v, done: !v.done } : v)) })
                }
              />
              <input
                className={"min-w-0 flex-1 bg-transparent " + (item.done ? "line-through" : "")}
                aria-label={"Item " + (i + 1)}
                placeholder="Checklist item"
                maxLength={500}
                value={item.text}
                onChange={(e) =>
                  patch({
                    items: n.items.map((v, j) => (j === i ? { ...v, text: e.target.value } : v)),
                  })
                }
              />
              {n.edit && (
                <button
                  type="button"
                  className="grid size-8 place-items-center rounded-md hover:bg-black/5"
                  aria-label="Remove item"
                  onClick={() => patch({ items: n.items.filter((_, j) => j !== i) })}
                >
                  <X size={16} />
                </button>
              )}
            </div>
          ))}
          {n.edit && n.items.length > 0 && (
            <Button
              variant="ghost"
              className="px-0 hover:bg-transparent hover:underline"
              size="sm"
              disabled={n.items.length >= 200}
              onClick={() => patch({ items: [...n.items, { text: "", done: false }] })}
            >
              <Plus size={15} />
              Add Item
            </Button>
          )}
        </fieldset>
        {!n.trashed && (
          <>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Add to this note">
              {n.edit && n.items.length === 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => patch({ items: [{ text: "", done: false }] })}
                >
                  <CheckSquare aria-hidden /> Checklist
                </Button>
              )}
              {extras.map(({ key, label, icon: Icon, on }) => (
                <Button
                  key={key}
                  variant="outline"
                  size="sm"
                  aria-expanded={panel === key}
                  className={cn(
                    "max-w-full",
                    on && "border-primary/40 text-primary",
                    panel === key && "border-primary bg-primary/10 text-primary",
                  )}
                  onClick={() => setPanel(panel === key ? null : key)}
                >
                  <Icon aria-hidden /> <span className={cn("truncate", on && "as-typed")}>{label}</span>
                </Button>
              ))}
            </div>
            {panel === "colour" && n.edit && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border p-3">
                {(Object.keys(colours) as Note["colour"][]).map((c) => (
                  <button
                    key={c}
                    type="button"
                    title={c}
                    aria-label={c}
                    aria-pressed={n.colour === c}
                    className={colours[c] + " grid size-9 place-items-center rounded-full border"}
                    onClick={() => patch({ colour: c })}
                  >
                    {c === n.colour && <Check size={16} />}
                  </button>
                ))}
              </div>
            )}
            {panel === "reminder" && (
              <div className="grid min-w-0 gap-2 rounded-xl border p-3">
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  Remind me at
                  <span className="text-xs font-normal text-muted-foreground">Only you get it</span>
                  {n.reminder && (
                    <button
                      className="ml-auto text-xs text-primary underline"
                      onClick={() => patch({ reminder: null })}
                    >
                      Clear Reminder
                    </button>
                  )}
                </div>
                <Input
                  className="min-w-0 bg-card"
                  aria-label="My reminder"
                  type="datetime-local"
                  value={n.reminder ? localInput(n.reminder) : ""}
                  onChange={(e) =>
                    patch({
                      reminder: e.target.value ? new Date(e.target.value).toISOString() : null,
                    })
                  }
                />
              </div>
            )}
            {panel === "order" &&
              (n.orderRef ? (
                <div className="flex items-center justify-between gap-2 break-all rounded-xl border p-3">
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer" className="underline">
                      Open order {orderNo}
                    </a>
                  ) : (
                    orderNo
                  )}
                  {n.edit && (
                    <Button variant="ghost" onClick={() => patch({ orderRef: "" })}>
                      Unlink
                    </Button>
                  )}
                </div>
              ) : (
                n.edit && (
                  <div className="rounded-xl border p-3">
                    <p className="font-medium">Link an order</p>
                    {!orderPage(user.role, "1") ? (
                      <div className="mt-3 flex gap-2">
                        <Input
                          aria-label="Order reference"
                          placeholder="Order reference"
                          maxLength={90}
                          value={order}
                          onChange={(e) => setOrder(e.target.value)}
                        />
                        <Button
                          disabled={!order.trim()}
                          onClick={() => patch({ orderRef: "ref:" + order.trim() })}
                        >
                          Attach
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div className="mt-3 flex gap-2">
                          <Input
                            aria-label="Order number"
                            maxLength={90}
                            placeholder="Order number"
                            value={order}
                            onChange={(e) => setOrder(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") setQuery(order.trim());
                            }}
                          />
                          <Button variant="outline" onClick={() => setQuery(order.trim())}>
                            Find
                          </Button>
                        </div>
                        {orders.isError
                          ? "Order search unavailable for this account."
                          : orders.isFetching
                            ? "Searching…"
                            : orders.data?.orders.length === 0
                              ? "No matching orders"
                              : orders.data?.orders.map((o: { id: number; order_no: string }) => (
                                  <Button
                                    key={o.id}
                                    variant="ghost"
                                    onClick={() => patch({ orderRef: o.id + ":" + o.order_no })}
                                  >
                                    {o.order_no}
                                  </Button>
                                ))}
                      </>
                    )}
                  </div>
                )
              ))}
            {panel === "share" && n.mine && (
              <div className="rounded-xl border p-3">
                <p className="font-medium">Share with employees</p>
                <p className="my-2 text-xs text-muted-foreground">
                  They see the whole note and its order number. It does not let them open the order.
                </p>
                {people ? (
                  <select
                    className="h-10 w-full rounded-md border bg-background px-2"
                    aria-label="Add employee"
                    value=""
                    onChange={(e) =>
                      patch({
                        shares: [...n.shares, { userId: Number(e.target.value), edit: false }],
                      })
                    }
                  >
                    <option value="" disabled>
                      Choose employee
                    </option>
                    {people
                      .filter((p) => !n.shares.some((s) => s.userId === p.id))
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.role}
                        </option>
                      ))}
                  </select>
                ) : (
                  "Employee list unavailable"
                )}
                {n.shares.map((s) => (
                  <div key={s.userId} className="mt-2 flex items-center gap-2">
                    <span className="min-w-0 flex-1 break-words">
                      {people?.find((p) => p.id === s.userId)?.name ?? "Unavailable employee"}
                    </span>
                    <select
                      aria-label="Permission"
                      className="h-9 rounded-md border bg-card px-2"
                      value={s.edit ? "edit" : "view"}
                      onChange={(e) =>
                        patch({
                          shares: n.shares.map((v) =>
                            v === s ? { ...v, edit: e.target.value === "edit" } : v,
                          ),
                        })
                      }
                    >
                      <option value="view">View</option>
                      <option value="edit">Edit</option>
                    </select>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Remove access"
                      onClick={() => patch({ shares: n.shares.filter((v) => v !== s) })}
                    >
                      <X size={16} />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      <div
        className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-card px-4 py-3"
        data-dialog-footer=""
      >
        {n.id && n.mine && n.trashed && (
          <Button
            className="mr-auto"
            disabled={save.isPending}
            onClick={() => save.mutate({ ...n, trashed: false })}
          >
            <Undo2 aria-hidden /> Restore
          </Button>
        )}
        <Button variant="outline" className="px-3" onClick={dismiss}>
          {canLeave ? "Back" : "Close"}
        </Button>
        {!n.trashed && (
          <Button data-key="save" disabled={!valid || save.isPending} onClick={submit}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        )}
      </div>
    </div>
  );
  if (canLeave) return content;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogContent className="flex max-h-[calc(100dvh-1.25rem)] w-[calc(100%-1.25rem)] max-w-[600px] flex-col overflow-hidden rounded-2xl p-0 sm:p-0">
        {content}
      </DialogContent>
    </Dialog>
  );
}
