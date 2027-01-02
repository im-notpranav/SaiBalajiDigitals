import { useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "@/api/client";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { TICK } from "@/lib/note-tasks";
import { askConfirm } from "@/lib/title-case";

export const colours = {
  Ivory: "bg-card",
  Honey: "bg-amber-100 dark:bg-amber-950",
  Mint: "bg-emerald-100 dark:bg-emerald-950",
  Sky: "bg-sky-100 dark:bg-sky-950",
  Rose: "bg-rose-100 dark:bg-rose-950",
  Lilac: "bg-violet-100 dark:bg-violet-950",
};
export type NoteItem = { text: string; done: boolean };
export type Note = {
  id?: number;
  version?: number;
  ownerName?: string;
  mine: boolean;
  edit: boolean;
  title: string;
  body: string;
  colour: keyof typeof colours;
  /** A note with items is a to-do list. */
  items: NoteItem[];
  shares: { userId: number; edit: boolean }[];
  orderRef: string;
  pinned: boolean;
  archived: boolean;
  trashed: boolean;
  reminder: string | null;
};
export type Person = { id: number; name: string; role: string };

export const blank: Note = {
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

/** What is being typed at the top of the window. Kept while the window is closed. */
export type Draft = { list: boolean; title: string; text: string; items: string[] };
export const emptyDraft: Draft = { list: false, title: "", text: "", items: [] };

/** An item with a key of its own, so the box being typed in stays itself when the list moves. */
export type Row = NoteItem & { k: number };
let last = 0;
export const rowsOf = (items: NoteItem[]): Row[] =>
  items.map((i) => ({ text: i.text, done: i.done, k: ++last }));

/**
 * A draft whose save failed, back in the box, above what was typed since. In the form the box has now.
 */
export function bringBack(old: Draft, now: Draft): Draft {
  if (!now.title.trim() && !now.text.trim() && !now.items.length) return old;
  const was = [...old.items, ...itemsOf(old.text).map((i) => i.text)];
  if (now.list)
    return old.list
      ? { ...now, title: now.title || old.title, items: [...was, ...now.items] }
      : { ...now, items: [...was, ...now.items] };
  const text = old.list ? [old.title.trim(), ...was].filter(Boolean).join("\n") : old.text;
  return { ...now, text: `${text}\n${now.text}` };
}

/* What the server takes (apps/api/src/routes/notes.routes.ts). */
export const MAX_ITEMS = 200;
export const ITEM_LENGTH = 500;
export const BODY_LENGTH = 30000;
export const TITLE_LENGTH = 180;

/** The note's lines as items of a list; a very long line becomes several, cut between words. */
export const itemsOf = (text: string): NoteItem[] =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const done = line.startsWith(TICK);
      const rest = done ? line.slice(TICK.length).trim() : line;
      const parts = rest.match(
        new RegExp(`\\S.{0,${ITEM_LENGTH - 1}}(?=\\s|$)|\\S{1,${ITEM_LENGTH}}`, "g"),
      );
      return (parts ?? []).map((t) => ({ text: t.trim(), done }));
    });

/** The list as lines of a note, under what was already written. */
export const textOf = (body: string, items: NoteItem[]) =>
  [body.trim(), ...items.map((i) => (i.done ? TICK : "") + i.text.trim())]
    .filter(Boolean)
    .join("\n");

export const reminderTime = (value: string) =>
  new Date(value).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

export function matches(n: Note, search: string) {
  const term = search.trim().toLowerCase();
  return (
    !term ||
    [n.title, n.body, n.orderRef, ...n.items.map((i) => i.text)].some((text) =>
      text.toLowerCase().includes(term),
    )
  );
}

type NotesData = { notes: Note[]; people: Person[] };

export function useNotes(enabled = true) {
  const user = useAuth().user;
  return useQuery({
    queryKey: ["notes", user?.id, "all"],
    enabled: enabled && !!user && user.role !== "CLIENT",
    queryFn: () => apiFetch<NotesData>("/notes"),
    refetchInterval: 60000,
    gcTime: 0,
  });
}

/** The last changed come first when the list opens. After that each keeps its place, so a tick does not move it away. */
export function useSteadyOrder(notes: Note[]): Note[] {
  const order = useRef<number[]>([]);
  if (!notes.length) order.current = [];
  const fresh = notes.map((n) => n.id!).filter((id) => !order.current.includes(id));
  if (fresh.length) order.current = [...fresh, ...order.current];
  const place = new Map(order.current.map((id, i) => [id, i]));
  return [...notes].sort((a, b) => place.get(a.id!)! - place.get(b.id!)!);
}

export const saveNote = (n: Note) => apiFetch("/notes", { method: "POST", data: n });

/** Changes go out one after the other: each needs the version the one before it made. */
let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;

/** What can be done to a note without opening it. It shows at once, and is put back when refused. */
export function useNoteActions() {
  const user = useAuth().user!;
  const qc = useQueryClient();
  const all = ["notes", user.id, "all"];

  async function run(id: number, after: (n: Note) => Note | null, call: () => Promise<unknown>) {
    waiting++;
    await qc.cancelQueries({ queryKey: all });
    qc.setQueryData<NotesData>(
      all,
      (d) => d && { ...d, notes: d.notes.flatMap((n) => (n.id === id ? (after(n) ?? []) : n)) },
    );
    const sent = queue.then(call);
    queue = sent.catch(() => {});
    try {
      await sent;
      return true;
    } catch (e) {
      toast.error(friendlyError(e, "Could not change the note."));
      return false;
    } finally {
      if (!--waiting) void qc.invalidateQueries({ queryKey: ["notes", user.id] });
    }
  }

  const setTrashed = (id: number, trashed: boolean) =>
    run(
      id,
      (n) => ({ ...n, trashed, version: n.version! + 1 }),
      () => apiFetch(`/notes/${id}/trash`, { method: "POST", data: { trashed } }),
    );
  const restore = async (id: number) => {
    if (await setTrashed(id, false)) toast.success("Note restored");
  };
  const trashed = (id: number) =>
    toast.success("Moved to trash", {
      duration: 8000,
      action: { label: "Undo", onClick: () => void restore(id) },
    });

  return {
    restore,
    /** Says so, with an Undo. */
    trashed,
    /**
     * The trash button of any note. The writer's goes to the trash. Someone else's only leaves this
     * person's list. False when they said no.
     */
    trash(n: Note): boolean {
      const id = n.id!;
      if (n.mine) {
        void setTrashed(id, true).then((ok) => ok && trashed(id));
        return true;
      }
      if (
        !askConfirm(
          `Remove this note from your list? ${n.ownerName} keeps it, and can share it with you again.`,
        )
      )
        return false;
      void run(
        id,
        () => null,
        () => apiFetch(`/notes/${id}/leave`, { method: "POST", data: {} }),
      ).then((ok) => ok && toast.success("Removed from your notes"));
      return true;
    },
    destroy(n: Note): boolean {
      const id = n.id!;
      if (!askConfirm("Delete this note for good? It cannot be brought back.")) return false;
      void run(
        id,
        () => null,
        () => apiFetch(`/notes/${id}`, { method: "DELETE" }),
      ).then((ok) => ok && toast.success("Deleted for good"));
      return true;
    },
    /**
     * A pin or a tick, straight from the card. `edit` gets the note as it is by then, with the tap
     * before this one in it, so two quick taps both stay. It gives null when there is nothing to do.
     */
    change(id: number, edit: (n: Note) => Note | null, saved?: () => void) {
      let next: Note | null = null;
      void run(
        id,
        (n) => {
          next = edit(n);
          // Pinning a note one may only read changes nothing for the others, so it keeps its version.
          return next ? { ...next, version: n.version! + (n.edit ? 1 : 0) } : n;
        },
        async () => {
          if (!next) return;
          await saveNote(next);
          saved?.();
        },
      );
    },
  };
}

export const trashLabel = (n: Note) => (n.mine ? "Move to trash" : "Remove from my notes");
