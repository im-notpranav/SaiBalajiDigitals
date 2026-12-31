import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  Check,
  CheckSquare,
  Clock3,
  ExternalLink,
  Lock,
  Pin,
  Plus,
  Search,
  StickyNote,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { NotesWindow } from "./NotesWindow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
                    [true, false].map((pinned) => {
                      const rows = visible.filter((n) => n.pinned === pinned);
                      if (!rows.length) return null;
                      const Icon = pinned ? Pin : Clock3;
                      return (
                        <section key={String(pinned)}>
                          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
                            <Icon size={15} className="text-primary" />
                            {pinned ? "Pinned" : "Recent"}
                            <span className="text-xs font-normal tabular-nums text-muted-foreground">
                              {rows.length}
                            </span>
                          </h2>
                          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-3">
                            {rows.map((note) => (
                              <WindowCard key={note.id} note={note} open={() => setActive(note)} />
                            ))}
                          </div>
                        </section>
                      );
                    })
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

function WindowCard({ note: n, open }: { note: Note; open: () => void }) {
  const shared = !n.mine || n.shares.length > 0;
  const Privacy = shared ? Users : Lock;
  const preview = n.items.length
    ? n.items.find((item) => !item.done)?.text || "Checklist complete"
    : n.title
      ? n.body
      : n.body.split("\n").slice(1).join("\n");
  return (
    <button
      onClick={open}
      className={
        colours[n.colour] +
        " as-typed flex min-h-28 min-w-0 flex-col gap-1.5 rounded-xl border border-black/10 p-3.5 text-left shadow-sm transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-inset dark:border-white/15"
      }
    >
      <span className="w-full truncate text-sm font-semibold">
        {n.title || n.body.split("\n")[0] || "Checklist"}
      </span>
      <span className="line-clamp-2 w-full break-words text-[13px] leading-5">{preview}</span>
      <span className="mt-auto flex w-full flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-xs">
        <span className="flex min-w-0 items-center gap-1">
          <Privacy size={12} className="shrink-0" />
          <span className="truncate">{n.mine ? (shared ? "Shared" : "Private") : n.ownerName}</span>
        </span>
        {!!n.items.length && (
          <span className="flex items-center gap-1">
            <CheckSquare size={12} />
            {n.items.filter((i) => i.done).length}/{n.items.length}
          </span>
        )}
        {n.reminder ? (
          <span className="flex items-center gap-1">
            <Bell size={12} />
            {Date.parse(n.reminder) <= Date.now() ? "Due · " : ""}
            {reminderTime(n.reminder)}
          </span>
        ) : (
          n.orderRef && <span className="truncate">{n.orderRef.split(":")[1]}</span>
        )}
      </span>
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
function Board({ reminders }: { reminders: boolean }) {
  const { data, isPending, isError, refetch } = useNotes();
  const [filter, setFilter] = useState(reminders ? "Reminders" : "All");
  const [search, setSearch] = useState("");
  const [active, setActive] = useState<Note>();
  const rows = (data?.notes ?? [])
    .filter((n) => {
      if (!matches(n, search)) return false;
      if (n.trashed) return filter === "Trash";
      if (filter === "Reminders") return !!n.reminder;
      if (n.archived) return filter === "Archive";
      return (
        filter === "All" ||
        (filter === "Pinned" && n.pinned) ||
        (filter === "Shared" && (!n.mine || n.shares.length > 0))
      );
    })
    .sort((a, b) =>
      filter === "Reminders"
        ? Date.parse(a.reminder!) - Date.parse(b.reminder!)
        : Number(b.pinned) - Number(a.pinned),
    );
  return (
    <section className="space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Notes</h1>
        <Button onClick={() => setActive(blank)}>
          <Plus size={16} /> New Note
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 grow">
          <Search className="absolute left-3 top-2.5 text-muted-foreground" size={16} />
          <Input
            type="search"
            className="pl-9"
            placeholder="Search notes, checklists or orders"
            aria-label="Search notes"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex max-w-full gap-1 overflow-x-auto [scrollbar-width:none]">
          {["All", "Pinned", "Reminders", "Shared", "Archive", "Trash"].map((f) => (
            <Button
              key={f}
              size="sm"
              aria-pressed={filter === f}
              variant={filter === f ? "secondary" : "ghost"}
              onClick={() => setFilter(f)}
            >
              {f}
            </Button>
          ))}
        </div>
      </div>
      {isError ? (
        <Button onClick={() => refetch()}>Retry loading notes</Button>
      ) : isPending ? (
        <p>Loading notes…</p>
      ) : !rows.length ? (
        <div className="py-16 text-center text-muted-foreground">
          <StickyNote className="mx-auto mb-3" size={32} />
          {search
            ? "No matching notes"
            : filter === "All"
              ? "Start a note for your next call, visit or task."
              : "No notes here"}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {rows.map((n) => (
            <button
              key={n.id}
              onClick={() => setActive(n)}
              className={
                colours[n.colour] +
                " as-typed flex min-h-44 min-w-0 flex-col gap-3 rounded-2xl border border-black/10 p-5 text-left shadow-sm transition-shadow hover:shadow-md focus-visible:ring-2 dark:border-white/15"
              }
            >
              <span className="flex w-full items-start justify-between gap-2 font-semibold">
                <span className="truncate">{n.title || n.body.split("\n")[0] || "Checklist"}</span>
                {n.pinned && <Pin size={16} className="shrink-0" />}
              </span>
              {n.body && (
                <span className="line-clamp-4 whitespace-pre-wrap break-words text-sm">
                  {n.title ? n.body : n.body.split("\n").slice(1).join("\n")}
                </span>
              )}
              {n.items.length > 0 && (
                <span className="grid w-full gap-1 text-sm">
                  {n.items.slice(0, 3).map((i, k) => (
                    <span
                      key={k}
                      className={"truncate " + (i.done ? "line-through opacity-70" : "")}
                    >
                      {i.done ? "☑" : "☐"} {i.text}
                    </span>
                  ))}
                  <span className="text-xs">
                    {n.items.filter((i) => i.done).length} of {n.items.length} done
                  </span>
                </span>
              )}
              <span className="mt-auto flex w-full flex-wrap items-center gap-2 text-xs">
                {n.mine && !n.shares.length ? (
                  <>
                    <Lock size={13} />
                    Private
                  </>
                ) : (
                  <>
                    <Users size={13} />
                    {n.mine ? "Shared" : n.ownerName}
                  </>
                )}
                {n.orderRef && <span> · {n.orderRef.split(":")[1]}</span>}
              </span>
              {n.reminder && (
                <span className="flex items-center gap-1 rounded-lg bg-background/60 px-2 py-1 text-xs">
                  <Bell size={13} />
                  {Date.parse(n.reminder) <= Date.now() ? "Due · " : ""}
                  {reminderTime(n.reminder)}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {active && (
        <Editor initial={active} people={data?.people} close={() => setActive(undefined)} />
      )}
    </section>
  );
}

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
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["notes", user.id] });
      toast.success("Note saved");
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
        {canLeave ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            {n.mine && !n.shares.length ? <Lock size={15} /> : <Users size={15} />}
            {description}
          </div>
        ) : (
          <div className="space-y-1 pr-6">
            <DialogTitle>{n.id ? "Note" : "New Note"}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </div>
        )}
        <fieldset
          disabled={!n.edit || n.trashed}
          className={colours[n.colour] + " min-w-0 space-y-2 rounded-xl border p-4"}
        >
          <input
            className="block w-full bg-transparent text-lg font-semibold"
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
                  aria-label="Remove item"
                  onClick={() => patch({ items: n.items.filter((_, j) => j !== i) })}
                >
                  <X size={16} />
                </button>
              )}
            </div>
          ))}
          {n.edit && (
            <Button
              variant="ghost"
              className="px-0 hover:bg-transparent hover:underline"
              size="sm"
              disabled={n.items.length >= 200}
              onClick={() => patch({ items: [...n.items, { text: "", done: false }] })}
            >
              <CheckSquare size={15} />
              Add Item
            </Button>
          )}
        </fieldset>
        {!n.trashed && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              {n.edit && (
                <div className="flex flex-wrap items-center gap-2">
                  {(Object.keys(colours) as Note["colour"][]).map((c) => (
                    <button
                      key={c}
                      title={c}
                      aria-label={c}
                      aria-pressed={n.colour === c}
                      className={colours[c] + " grid size-8 place-items-center rounded-full border"}
                      onClick={() => patch({ colour: c })}
                    >
                      {c === n.colour && <Check size={16} />}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-4">
                {(["pinned", "archived"] as const).map((k) => (
                  <label key={k} className="flex items-center gap-2">
                    <input
                      className="size-4 accent-primary"
                      type="checkbox"
                      checked={n[k]}
                      onChange={() => patch({ [k]: !n[k] })}
                    />
                    {k === "pinned" ? "Pin" : "Archive"}
                  </label>
                ))}
              </div>
            </div>
            <div className="grid min-w-0 gap-2">
              <div className="flex flex-wrap items-center gap-2 font-medium">
                <Bell size={15} /> My Reminder
                <span className="text-xs font-normal text-muted-foreground">Only you</span>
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
            {n.orderRef ? (
              <div className="flex items-center justify-between gap-2 break-all border-t pt-3">
                {href ? (
                  <a href={href} target="_blank" rel="noreferrer" className="underline">
                    Order {n.orderRef.split(":")[1]}
                  </a>
                ) : (
                  n.orderRef.split(":")[1]
                )}
                {n.edit && (
                  <Button variant="ghost" onClick={() => patch({ orderRef: "" })}>
                    Unlink
                  </Button>
                )}
              </div>
            ) : (
              n.edit && (
                <details className="border-t pt-3">
                  <summary className="cursor-pointer font-medium">Link Order</summary>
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
                </details>
              )
            )}
            {n.mine && (
              <details className="border-t pt-3">
                <summary className="cursor-pointer font-medium">
                  Share with Employees ({n.shares.length})
                </summary>
                <p className="my-2 text-xs text-muted-foreground">
                  Sharing includes the linked order number. Order permissions stay unchanged.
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
              </details>
            )}
          </>
        )}
      </div>
      <div
        className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-card px-4 py-3"
        data-dialog-footer=""
      >
        {n.id && n.mine && (
          <Button
            className="mr-auto px-1 text-xs"
            disabled={save.isPending}
            variant="ghost"
            onClick={() => save.mutate({ ...n, trashed: !n.trashed })}
          >
            {n.trashed ? "Restore" : "Move to Trash"}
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
