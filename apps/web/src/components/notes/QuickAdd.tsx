import { useRef, type Dispatch, type KeyboardEvent, type SetStateAction } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, SlidersHorizontal, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { KindSwitch } from "./KindSwitch";
import {
  blank,
  bringBack,
  emptyDraft,
  BODY_LENGTH,
  ITEM_LENGTH,
  itemsOf,
  MAX_ITEMS,
  saveNote,
  textOf,
  type Draft,
  type Note,
} from "./note";

const open = (texts: string[]) => texts.map((text) => ({ text, done: false }));
const lines = (text: string) => itemsOf(text).map((i) => i.text);

function noteOf(d: Draft): Note {
  if (!d.list) return { ...blank, body: d.text.trim() };
  return { ...blank, title: d.title.trim(), items: open([...d.items, ...lines(d.text)]) };
}

/** A new note or to-do list without opening anything (owner, 2027-01-01). */
export function QuickAdd({
  draft: d,
  setDraft,
  openFull,
}: {
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft>>;
  /** With all its settings: colour, reminder, order, sharing. */
  openFull: (n: Note) => void;
}) {
  const user = useAuth().user!;
  const qc = useQueryClient();
  const box = useRef<HTMLTextAreaElement>(null);
  const note = noteOf(d);
  const filled = !!(note.title || note.body || note.items.length);
  const save = useMutation({
    mutationFn: (sent: Draft) => saveNote(noteOf(sent)),
    // The box is empty at once, so the next one can be typed while this one is saved.
    onMutate: (sent) => setDraft({ ...emptyDraft, list: sent.list }),
    onSuccess: (_, sent) => {
      toast.success(sent.list ? "To-do list added" : "Note added");
      void qc.invalidateQueries({ queryKey: ["notes", user.id] });
    },
    onError: (e, sent) => {
      setDraft((now) => bringBack(sent, now));
      toast.error(friendlyError(e, "Could not save note."));
    },
  });

  /** What was typed stays, in the other form. */
  function change(list: boolean) {
    if (list !== d.list)
      setDraft(
        list
          ? { list, title: "", text: "", items: lines(d.text) }
          : { ...emptyDraft, text: textOf(d.title, open([...d.items, ...lines(d.text)])) },
      );
    box.current?.focus();
  }
  function submit() {
    if (!filled || save.isPending) return;
    if (note.items.length > MAX_ITEMS)
      return void toast.error(`A list holds ${MAX_ITEMS} items at most.`);
    save.mutate(d);
    box.current?.focus();
  }
  const addItem = () => setDraft({ ...d, text: "", items: [...d.items, ...lines(d.text)] });

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      return submit();
    }
    if (e.shiftKey) return;
    if (d.list) {
      e.preventDefault();
      // Enter on an empty line finishes the list.
      if (d.text.trim()) addItem();
      else submit();
    } else if (!window.matchMedia("(pointer: coarse)").matches) {
      // A phone has no Shift+Enter, so there Enter stays a new line.
      e.preventDefault();
      submit();
    }
  }

  return (
    <section aria-label="Add a note" className="space-y-2 rounded-xl border bg-card p-3 shadow-sm">
      <KindSwitch list={d.list} onChange={change} newKey />
      {d.list && (
        <input
          className="as-typed block w-full bg-transparent px-1 text-base font-semibold outline-none md:text-sm"
          aria-label="List name"
          placeholder="List name (if you like)"
          maxLength={180}
          value={d.title}
          onChange={(e) => setDraft({ ...d, title: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            box.current?.focus();
          }}
        />
      )}
      {d.list && d.items.length > 0 && (
        <ul className="max-h-44 overflow-y-auto">
          {d.items.map((text, i) => (
            <li key={i} className="flex items-center gap-2.5 pl-1 text-sm">
              <span className="size-4 shrink-0 rounded border border-primary" aria-hidden />
              <span className="as-typed min-w-0 flex-1 break-words">{text}</span>
              <Button
                variant="ghost"
                size="icon"
                className="size-8 shrink-0"
                aria-label={`Remove ${text}`}
                onClick={() => {
                  setDraft({ ...d, items: d.items.filter((_, k) => k !== i) });
                  box.current?.focus();
                }}
              >
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={box}
        // Ready to type in, except on a phone, where its keyboard would cover the notes.
        autoFocus={!window.matchMedia("(pointer: coarse)").matches}
        rows={d.list ? 1 : 2}
        className="as-typed block max-h-40 w-full resize-none rounded-md bg-muted/50 px-2 py-1.5 text-base outline-none [field-sizing:content] focus-visible:ring-2 focus-visible:ring-ring md:text-sm"
        aria-label={d.list ? "New item" : "New note"}
        placeholder={d.list ? "Type an item, then press Enter" : "Write a note…"}
        maxLength={d.list ? ITEM_LENGTH * 20 : BODY_LENGTH}
        value={d.text}
        onChange={(e) => setDraft({ ...d, text: e.target.value })}
        onKeyDown={onKeyDown}
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {d.list && d.text.trim() && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              addItem();
              box.current?.focus();
            }}
          >
            <Plus aria-hidden /> Add item
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          title="Colour, reminder, order and sharing"
          onClick={() => {
            openFull(
              d.list && !note.items.length ? { ...note, items: [{ text: "", done: false }] } : note,
            );
            setDraft({ ...emptyDraft, list: d.list });
          }}
        >
          <SlidersHorizontal aria-hidden /> More options
        </Button>
        <Button size="sm" disabled={!filled || save.isPending} onClick={submit}>
          {save.isPending ? "Saving…" : d.list ? "Save list" : "Save note"}
        </Button>
      </div>
    </section>
  );
}
