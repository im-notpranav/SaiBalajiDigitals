import type { MouseEvent, ReactNode } from "react";
import { Bell, Package, Pin, Trash2, Undo2, Users, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { itemAt } from "@/lib/note-tasks";
import { cn } from "@/lib/utils";
import { colours, reminderTime, trashLabel, useNoteActions, type Note } from "./note";

const ITEMS_SHOWN = 5;

/** The card goes away with the button that was pressed, so the focus moves to the one beside it. */
function focusBeside(button: HTMLElement) {
  const card = button.closest("[data-note-card]");
  const near = card?.nextElementSibling ?? card?.previousElementSibling;
  const to =
    near?.querySelector<HTMLElement>("[data-note-open]") ??
    button.closest<HTMLElement>("[data-notes-window]");
  to?.focus({ preventScroll: true });
}

function Act({
  icon: Icon,
  label,
  on,
  danger,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  on?: boolean;
  danger?: boolean;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "pointer-events-auto relative text-foreground/70 hover:bg-black/10 hover:text-foreground dark:hover:bg-white/15",
        on && "text-primary",
        danger && "hover:text-destructive",
      )}
    >
      <Icon className={cn(on && "fill-current")} aria-hidden />
    </Button>
  );
}

/**
 * What the note says, its open items to tick, and under it only what is special about it: a reminder,
 * an order, sharing. The trash is on every card, always in sight (owner, 2027-01-01).
 */
export function NoteCard({ note: n, open }: { note: Note; open: () => void }) {
  const act = useNoteActions();
  const lines = n.body.trim().split("\n");
  const title = n.title || lines[0] || "To-do list";
  const text = (n.title ? n.body : lines.slice(1).join("\n")).trim();
  const todo = n.items.map((item, at) => ({ ...item, at })).filter((i) => !i.done);
  const done = n.items.length - todo.length;
  const due = !!n.reminder && Date.parse(n.reminder) <= Date.now();
  const may = n.edit && !n.trashed;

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
    <article
      data-note-card=""
      className={cn(
        colours[n.colour],
        "as-typed relative flex min-h-24 min-w-0 flex-col rounded-xl border border-black/10 transition-shadow hover:shadow-md dark:border-white/15",
      )}
    >
      {/* The whole card opens the note; the buttons and ticks lie above it. */}
      <button
        type="button"
        data-note-open=""
        aria-label={`Open ${title}`}
        onClick={open}
        className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div className="pointer-events-none flex flex-1 flex-col gap-1.5 py-2 pl-4 pr-2">
        <div className="flex items-center">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</span>
          {n.trashed ? (
            <>
              <Act
                icon={Undo2}
                label="Restore note"
                onClick={(e) => {
                  focusBeside(e.currentTarget);
                  void act.restore(n.id!);
                }}
              />
              <Act
                icon={Trash2}
                label="Delete for good"
                danger
                onClick={(e) => {
                  const button = e.currentTarget;
                  if (act.destroy(n)) focusBeside(button);
                }}
              />
            </>
          ) : (
            <>
              <Act
                icon={Pin}
                label={n.pinned ? "Unpin" : "Pin"}
                on={n.pinned}
                onClick={() => act.change(n.id!, (now) => ({ ...now, pinned: !n.pinned }))}
              />
              <Act
                icon={Trash2}
                label={trashLabel(n)}
                danger
                onClick={(e) => {
                  const button = e.currentTarget;
                  if (act.trash(n)) focusBeside(button);
                }}
              />
            </>
          )}
        </div>
        {text && (
          <p className="line-clamp-4 whitespace-pre-wrap break-words pr-2 text-sm">{text}</p>
        )}
        {n.items.length > 0 && (
          <div className="grid gap-0.5 pr-2 text-sm">
            {todo.slice(0, ITEMS_SHOWN).map((i) => (
              <label
                key={i.at}
                className={cn(
                  "flex min-h-7 min-w-0 items-center gap-2.5",
                  may && "pointer-events-auto relative cursor-pointer",
                )}
              >
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-primary"
                  checked={false}
                  disabled={!may}
                  onChange={() =>
                    act.change(n.id!, (now) => {
                      const at = itemAt(now.items, i.at, i.text);
                      return {
                        ...now,
                        items: now.items.map((v, k) => (k === at ? { ...v, done: true } : v)),
                      };
                    })
                  }
                />
                <span className="truncate">{i.text}</span>
              </label>
            ))}
            {todo.length > ITEMS_SHOWN && (
              <span className="text-xs">and {todo.length - ITEMS_SHOWN} more to do</span>
            )}
            <span className="mt-1 flex items-center gap-2 text-xs tabular-nums">
              <span
                className="h-1.5 w-16 overflow-hidden rounded-full bg-black/10 dark:bg-white/20"
                aria-hidden
              >
                <span
                  className="block h-full rounded-full bg-primary"
                  style={{ width: `${(done / n.items.length) * 100}%` }}
                />
              </span>
              {done} of {n.items.length} done
            </span>
          </div>
        )}
        {extras.length > 0 && (
          <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pb-1 pr-2 pt-1 text-xs">
            {extras}
          </div>
        )}
      </div>
    </article>
  );
}

export function NoteGrid({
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

/** Pinned notes first, then the rest. With nothing pinned there is one list and no heading. */
export function NoteSections(props: { notes: Note[]; open: (n: Note) => void; className: string }) {
  const pinned = props.notes.filter((n) => n.pinned);
  const rest = props.notes.filter((n) => !n.pinned);
  return (
    <div className="space-y-5">
      {[
        { label: "Pinned", rows: pinned },
        { label: "Other notes", rows: rest },
      ].map(({ label, rows }) =>
        !rows.length ? null : (
          <section key={label} aria-label={label}>
            {pinned.length > 0 && <h2 className="mb-2 text-sm font-semibold">{label}</h2>}
            <NoteGrid {...props} notes={rows} />
          </section>
        ),
      )}
    </div>
  );
}
