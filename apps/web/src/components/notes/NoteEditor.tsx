import { useImperativeHandle, useState, type Ref } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Bell,
  Check,
  Lock,
  Package,
  Palette,
  Pin,
  Trash2,
  Undo2,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { fetchOrders } from "@/api/orders";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { useHoldPage } from "@/lib/keep-page";
import { askConfirm } from "@/lib/title-case";
import { orderPage } from "@/lib/use-order-nav";
import { cn } from "@/lib/utils";
import { KindSwitch } from "./KindSwitch";
import { ListItems } from "./ListItems";
import {
  BODY_LENGTH,
  colours,
  itemsOf,
  MAX_ITEMS,
  reminderTime,
  rowsOf,
  saveNote,
  textOf,
  trashLabel,
  useNoteActions,
  type Note,
  type Person,
} from "./note";

function localInput(value: string) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/** The extras of a note. Each opens under the row of buttons, one at a time. */
type Extra = "reminder" | "order" | "share" | "colour";

export function NoteEditor({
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
  const [own, set] = useState(initial);
  const patch = (changes: Partial<Note>) => set((prev) => ({ ...prev, ...changes }));
  const [list, setList] = useState(initial.items.length > 0);
  const [started] = useState(() => rowsOf(initial.items.filter((i) => i.text)));
  const [rows, setRows] = useState(started);
  const [pending, setPending] = useState("");
  /** Notes from before 2027-01-01 may hold text above their list. */
  const [both, setBoth] = useState(initial.items.length > 0 && !!initial.body.trim());
  /** The note as it is saved: blank items left out, and what is typed in the last box added. */
  const n: Note = {
    ...own,
    items: list
      ? [
          ...rows.map(({ text, done }) => ({ text: text.trim(), done })),
          ...itemsOf(pending),
        ].filter((i) => i.text)
      : [],
  };
  const act = useNoteActions();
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
    mutationFn: saveNote,
    onSuccess: (_, value) => {
      void client.invalidateQueries({ queryKey: ["notes", user.id] });
      if (value.trashed) act.trashed(value.id!);
      else
        toast.success(
          value.archived !== initial.archived
            ? value.archived
              ? "Moved to archive"
              : "Back in your notes"
            : value.items.length
              ? "To-do list saved"
              : "Note saved",
        );
      close();
    },
    onError: (e) => toast.error(friendlyError(e, "Could not save note.")),
  });
  const valid = !!(n.title.trim() || n.body.trim() || n.items.length);
  // One brought here from the top of the window is not saved yet either.
  const changed = own !== initial || rows !== started || !!pending.trim() || (!initial.id && valid);
  useHoldPage(changed);
  const allowed = () => !save.isPending && (!changed || askConfirm("Discard unsaved changes?"));
  useImperativeHandle(canLeave, () => allowed);
  const dismiss = () => {
    if (allowed()) close();
  };
  const orderId = n.orderRef.split(":")[0];
  const href = /^[1-9]\d*$/.test(orderId) ? orderPage(user.role, orderId) : null;
  const submit = () => {
    if (n.trashed || !valid || save.isPending) return;
    if (n.items.length > MAX_ITEMS)
      return void toast.error(`A list holds ${MAX_ITEMS} items at most.`);
    save.mutate(n);
  };
  /** A note into a list and back: every line becomes an item, and every item a line. */
  function change(to: boolean) {
    if (to === list) return;
    if (to) {
      const items = itemsOf(n.body);
      if (items.length > MAX_ITEMS)
        return void toast.error(`This note is too long for a list: ${MAX_ITEMS} lines at most.`);
      setRows(rowsOf(items));
      patch({ body: "" });
    } else {
      const body = textOf(n.body, n.items);
      if (body.length > BODY_LENGTH) return void toast.error("This list is too long for one note.");
      setRows([]);
      setPending("");
      patch({ body });
    }
    setBoth(false);
    setList(to);
  }
  /** With changes in it, they are saved on the way, so Undo brings them back too. */
  function trash() {
    if (n.mine && changed && valid) save.mutate({ ...n, trashed: true });
    else if (act.trash(n)) close();
  }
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
              <DialogTitle>
                {n.id ? (list ? "To-do list" : "Note") : list ? "New to-do list" : "New note"}
              </DialogTitle>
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
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label={n.archived ? "Take out of archive" : "Move to archive"}
                title={n.archived ? "Take out of archive" : "Move to archive"}
                disabled={!valid || save.isPending}
                onClick={() => save.mutate({ ...n, archived: !n.archived })}
              >
                {n.archived ? <Undo2 aria-hidden /> : <Archive aria-hidden />}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="hover:text-destructive"
                aria-label={trashLabel(n)}
                title={trashLabel(n)}
                disabled={save.isPending}
                onClick={trash}
              >
                <Trash2 aria-hidden />
              </Button>
            </>
          )}
        </div>
        {n.edit && !n.trashed && <KindSwitch list={list} onChange={change} />}
        <fieldset
          disabled={!n.edit || n.trashed}
          className={colours[n.colour] + " min-w-0 space-y-2 rounded-xl border p-4"}
        >
          <input
            className="as-typed block w-full bg-transparent text-lg font-semibold outline-none"
            aria-label="Title"
            autoFocus={!n.id}
            placeholder={list ? "List name" : "Title"}
            maxLength={180}
            value={n.title}
            onChange={(e) => patch({ title: e.target.value })}
          />
          {(!list || both) && (
            <textarea
              className={cn(
                "as-typed block w-full resize-y bg-transparent text-base leading-6 outline-none md:text-sm",
                both ? "min-h-16" : "min-h-40",
              )}
              aria-label="Note"
              placeholder="Write a note…"
              maxLength={BODY_LENGTH}
              value={n.body}
              onChange={(e) => patch({ body: e.target.value })}
            />
          )}
          {list && (
            <ListItems
              rows={rows}
              setRows={setRows}
              pending={pending}
              setPending={setPending}
              readOnly={!n.edit || n.trashed}
            />
          )}
        </fieldset>
        {!n.trashed && (
          <>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Add to this note">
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
                  <Icon aria-hidden />{" "}
                  <span className={cn("truncate", on && "as-typed")}>{label}</span>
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
            variant="destructive"
            className="mr-auto"
            onClick={() => {
              if (act.destroy(n)) close();
            }}
          >
            <Trash2 aria-hidden /> Delete for good
          </Button>
        )}
        {n.id && n.mine && n.trashed && (
          <Button
            onClick={() => {
              void act.restore(n.id!);
              close();
            }}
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
