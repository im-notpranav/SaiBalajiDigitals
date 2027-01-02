/**
 * Notes as tasks, for the Simple view (owner, 2027-01-02). A to-do list is a task per item. A plain
 * note is one task, and has no place of its own for "done": it gets the mark a finished item has
 * when its list is turned into a note.
 */

/** In front of a finished item once the list is a note, so it is still finished when it is a list again. */
export const TICK = "✓ ";

interface Words {
  title: string;
  body: string;
}
interface Item {
  text: string;
  done: boolean;
}

const marked = (line: string) => line.trimStart().startsWith(TICK);
const filled = (line: string) => !!line.trim();
const mark = (line: string, done: boolean) => {
  if (!filled(line) || marked(line) === done) return line;
  return done ? TICK + line : line.trimStart().slice(TICK.length);
};

/** Its title says so. Without a title every line does: a list turned into a note may be half done. */
export function plainDone(n: Words): boolean {
  if (filled(n.title)) return marked(n.title);
  const lines = n.body.split("\n").filter(filled);
  return lines.length > 0 && lines.every(marked);
}

export function plainTick<N extends Words>(n: N, done: boolean): N {
  if (filled(n.title)) return { ...n, title: mark(n.title, done) };
  return { ...n, body: n.body.split("\n").map((l) => mark(l, done)).join("\n") };
}

/**
 * Where an item is now. Another tap, or someone the note is shared with, may have moved it since the
 * screen was drawn. -1 when it is gone.
 */
export function itemAt(items: Item[], at: number, text: string): number {
  return items[at]?.text === text ? at : items.findIndex((i) => i.text === text);
}

export interface Task<N> {
  key: string;
  note: N;
  /** Its place in the list, or -1 for a plain note. */
  at: number;
  text: string;
  /** The note it is in, small beside it. Empty when the line already says it all. */
  from: string;
  done: boolean;
}

const firstLine = (body: string) => body.split("\n").find(filled)?.trim() ?? "";
const clean = (line: string) => mark(line.trim(), false);

export function tasksOf<N extends Words & { id?: number; items: Item[] }>(notes: N[]): Task<N>[] {
  return notes.flatMap((note): Task<N>[] => {
    const name = clean(note.title) || clean(firstLine(note.body));
    if (note.items.length)
      return note.items.map((i, at) => ({
        key: `${note.id}:${at}`,
        note,
        at,
        text: i.text,
        from: name || "To-do list",
        done: i.done,
      }));
    return [{ key: `${note.id}`, note, at: -1, text: name, from: "", done: plainDone(note) }];
  });
}
