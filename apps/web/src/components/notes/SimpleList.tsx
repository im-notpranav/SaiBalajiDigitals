import { useState } from "react";
import { ChevronRight, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { itemAt, plainTick, tasksOf, type Task } from "@/lib/note-tasks";
import { cn } from "@/lib/utils";
import { BODY_LENGTH, TITLE_LENGTH, trashLabel, useNoteActions, type Note } from "./note";

/** The line goes away under the finger or the key, so the focus moves to the same button of the next. */
function focusNext(from: HTMLElement, selector: string) {
  const row = from.closest("li");
  const near = row?.nextElementSibling ?? row?.previousElementSibling;
  const to =
    near?.querySelector<HTMLElement>(selector) ?? from.closest<HTMLElement>("[data-simple-list]");
  to?.focus({ preventScroll: true });
}

/**
 * Every note and to-do list as one list of tasks (owner, 2027-01-02): tick on the left, trash on the
 * right. Finished ones are folded away at the bottom.
 */
export function SimpleList({ notes, open }: { notes: Note[]; open: (n: Note) => void }) {
  const act = useNoteActions();
  const [folded, setFolded] = useState(true);
  const tasks = tasksOf([...notes.filter((n) => n.pinned), ...notes.filter((n) => !n.pinned)]);
  const todo = tasks.filter((t) => !t.done);
  const done = tasks.filter((t) => t.done);

  function tick({ note, at, text, done: was }: Task<Note>) {
    if (at < 0) {
      const next = plainTick(note, !was);
      if (next.title.length > TITLE_LENGTH || next.body.length > BODY_LENGTH)
        return void toast.error("This note is too long to tick. Make it shorter first.");
      return act.change(note.id!, (n) => plainTick(n, !was));
    }
    act.change(note.id!, (n) => {
      const i = itemAt(n.items, at, text);
      return i < 0
        ? null
        : { ...n, items: n.items.map((v, k) => (k === i ? { ...v, done: !was } : v)) };
    });
  }

  /** An item leaves its list. The last one takes the note along, when nothing else is in it. */
  function trash({ note, at, text, done: was }: Task<Note>): boolean {
    if (at < 0 || (note.items.length === 1 && !note.body.trim())) return act.trash(note);
    act.change(
      note.id!,
      (n) => {
        const i = itemAt(n.items, at, text);
        // Two quick taps on the last two: a note needs something in it, so this one stays.
        if (i < 0 || (n.items.length === 1 && !n.title.trim() && !n.body.trim())) return null;
        return { ...n, items: n.items.filter((_, k) => k !== i) };
      },
      () =>
        toast.success("Removed from the list", {
          duration: 8000,
          action: {
            label: "Undo",
            onClick: () =>
              act.change(note.id!, (n) => ({
                ...n,
                items: [...n.items.slice(0, at), { text, done: was }, ...n.items.slice(at)],
              })),
          },
        }),
    );
    return true;
  }

  const lines = (rows: Task<Note>[]) => (
    <ul className="divide-y rounded-xl border bg-card">
      {rows.map((t) => {
        const gone = t.at < 0 ? trashLabel(t.note) : "Remove from the list";
        return (
          <li key={t.key} className="flex min-h-11 items-center">
            <label className="grid size-11 shrink-0 cursor-pointer place-items-center has-disabled:cursor-default">
              <input
                type="checkbox"
                className="size-5 accent-primary"
                aria-label={`${t.text}: done`}
                checked={t.done}
                disabled={!t.note.edit}
                onChange={(e) => {
                  focusNext(e.currentTarget, "input:enabled");
                  tick(t);
                }}
              />
            </label>
            <button
              type="button"
              aria-label={`Open ${t.text}${t.from && `, in ${t.from}`}`}
              onClick={() => open(t.note)}
              className="as-typed flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded text-left text-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  t.done && "text-muted-foreground line-through",
                )}
              >
                {t.text}
              </span>
              {t.from && (
                <span className="max-w-[35%] shrink-0 truncate text-xs text-muted-foreground">
                  {t.from}
                </span>
              )}
            </button>
            <Button
              variant="ghost"
              size="icon"
              className="size-11 shrink-0 text-muted-foreground hover:text-destructive"
              aria-label={`${gone}: ${t.text}`}
              title={gone}
              // Of a list one may only read, nothing can be taken out.
              disabled={t.at >= 0 && !t.note.edit}
              onClick={(e) => {
                const button = e.currentTarget;
                if (trash(t)) focusNext(button, "button:last-child:enabled");
              }}
            >
              <Trash2 aria-hidden />
            </Button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div data-simple-list="" tabIndex={-1} className="space-y-4 outline-none">
      {todo.length ? (
        lines(todo)
      ) : (
        <p className="py-4 text-center text-sm text-muted-foreground">Everything is done.</p>
      )}
      {done.length > 0 && (
        <section aria-label="Done">
          <button
            type="button"
            aria-expanded={!folded}
            onClick={() => setFolded(!folded)}
            className="mb-2 flex min-h-11 items-center gap-1.5 rounded px-2 text-sm font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight
              size={16}
              className={cn("transition-transform", !folded && "rotate-90")}
              aria-hidden
            />
            Done ({done.length})
          </button>
          {!folded && lines(done)}
        </section>
      )}
    </div>
  );
}
