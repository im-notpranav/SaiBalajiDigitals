import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ITEM_LENGTH, itemsOf, MAX_ITEMS, rowsOf, type Row } from "./note";

/**
 * A to-do list: Enter adds the next item, a tick sends an item down to the finished ones, which fold
 * away, and the arrows (or Alt with Up and Down) move it.
 */
export function ListItems({
  rows,
  setRows,
  pending,
  setPending,
  readOnly,
}: {
  rows: Row[];
  setRows: (rows: Row[]) => void;
  /** What is typed in the last box and not added yet. It is saved all the same. */
  pending: string;
  setPending: (text: string) => void;
  readOnly: boolean;
}) {
  const [folded, setFolded] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  /** Where the focus goes once the change is on screen: an item's text or tick, or the last box. */
  const next = useRef<string | null>(null);
  useEffect(() => {
    if (!next.current) return;
    list.current?.querySelector<HTMLElement>(`[data-at="${next.current}"]`)?.focus();
    next.current = null;
  }, [rows]);

  const todo = rows.filter((r) => !r.done);
  const done = rows.filter((r) => r.done);
  const room = MAX_ITEMS - rows.length;

  function add() {
    const fresh = rowsOf(itemsOf(pending).slice(0, Math.max(0, room)));
    if (!fresh.length) return;
    setPending("");
    setRows([...rows, ...fresh]);
  }
  const patch = (r: Row, text: string) =>
    setRows(rows.map((x) => (x.k === r.k ? { ...x, text } : x)));
  function tick(r: Row) {
    const group = r.done ? done : todo;
    const at = group.indexOf(r);
    const near = group[at + 1] ?? group[at - 1];
    next.current = near ? `tick${near.k}` : r.done ? "add" : "fold";
    setRows(rows.map((x) => (x.k === r.k ? { ...x, done: !x.done } : x)));
  }
  function remove(r: Row) {
    const group = r.done ? done : todo;
    const at = group.indexOf(r);
    const near = group[at - 1] ?? group[at + 1];
    next.current = near ? `text${near.k}` : "add";
    setRows(rows.filter((x) => x.k !== r.k));
  }
  /** Past its neighbour among the open ones, or among the finished ones. */
  function move(r: Row, by: 1 | -1, focus: string) {
    const group = r.done ? done : todo;
    const other = group[group.indexOf(r) + by];
    if (!other) return;
    next.current = focus;
    setRows(rows.map((x) => (x.k === r.k ? other : x.k === other.k ? r : x)));
  }

  function onItemKey(e: KeyboardEvent, r: Row) {
    if (e.nativeEvent.isComposing) return;
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      move(r, e.key === "ArrowUp" ? -1 : 1, `text${r.k}`);
    } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (!r.text.trim() || room <= 0)
        return list.current?.querySelector<HTMLElement>("[data-at=add]")?.focus();
      const [fresh] = rowsOf([{ text: "", done: r.done }]);
      next.current = `text${fresh!.k}`;
      setRows(rows.flatMap((x) => (x.k === r.k ? [x, fresh!] : x)));
    } else if (e.key === "Backspace" && !r.text) {
      e.preventDefault();
      remove(r);
    }
  }

  const item = (r: Row, group: Row[], i: number) => (
    <li key={r.k} className="group/item flex items-start">
      <label className="grid size-9 shrink-0 cursor-pointer place-items-center">
        <input
          type="checkbox"
          data-at={`tick${r.k}`}
          className="size-[18px] accent-primary"
          aria-label={`${r.text || "Empty item"}: done`}
          checked={r.done}
          onChange={() => tick(r)}
        />
      </label>
      <textarea
        rows={1}
        data-at={`text${r.k}`}
        readOnly={readOnly}
        className={cn(
          "as-typed min-w-0 flex-1 resize-none bg-transparent py-1.5 text-base leading-6 outline-none [field-sizing:content] md:text-sm md:leading-6",
          r.done && "text-muted-foreground line-through",
        )}
        aria-label={`Item ${i + 1}`}
        placeholder="To do"
        maxLength={ITEM_LENGTH}
        value={r.text}
        onChange={(e) => patch(r, e.target.value.replace(/\n+/g, " "))}
        onKeyDown={(e) => onItemKey(e, r)}
      />
      {!readOnly && (
        <span className="flex shrink-0">
          {/* Beside the item one is in, or points at, so a narrow screen keeps its room for the words. */}
          <span className="hidden group-focus-within/item:flex group-hover/item:flex">
            <Button
              variant="ghost"
              size="icon"
              className="size-8"
              aria-label="Move up"
              title="Move up (Alt + Up)"
              data-at={`up${r.k}`}
              disabled={i === 0}
              onClick={() => move(r, -1, i === 1 ? `text${r.k}` : `up${r.k}`)}
            >
              <ArrowUp aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-8"
              aria-label="Move down"
              title="Move down (Alt + Down)"
              data-at={`down${r.k}`}
              disabled={i === group.length - 1}
              onClick={() => move(r, 1, i === group.length - 2 ? `text${r.k}` : `down${r.k}`)}
            >
              <ArrowDown aria-hidden />
            </Button>
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="Remove item"
            title="Remove item"
            onClick={() => remove(r)}
          >
            <X aria-hidden />
          </Button>
        </span>
      )}
    </li>
  );

  return (
    <div ref={list} className="space-y-1">
      {rows.length > 0 && (
        <p className="text-xs tabular-nums text-muted-foreground" aria-live="polite">
          {done.length} of {rows.length} done
        </p>
      )}
      <ul aria-label="To do">{todo.map((r, i) => item(r, todo, i))}</ul>
      {!readOnly && (
        <div className="flex items-start">
          <span className="grid size-9 shrink-0 place-items-center text-muted-foreground">
            <Plus size={18} aria-hidden />
          </span>
          <textarea
            rows={1}
            data-at="add"
            className="as-typed min-w-0 flex-1 resize-none bg-transparent py-1.5 text-base leading-6 outline-none [field-sizing:content] md:text-sm md:leading-6"
            aria-label="New item"
            placeholder={
              room > 0 ? "Add an item, then press Enter" : `A list holds ${MAX_ITEMS} items at most`
            }
            disabled={room <= 0 && !pending}
            value={pending}
            onChange={(e) => setPending(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key !== "Enter" ||
                e.ctrlKey ||
                e.metaKey ||
                e.nativeEvent.isComposing ||
                !pending.trim()
              )
                return;
              e.preventDefault();
              add();
            }}
          />
          {pending.trim() && (
            <Button
              variant="outline"
              size="sm"
              disabled={room <= 0}
              onClick={() => {
                next.current = "add";
                add();
              }}
            >
              Add
            </Button>
          )}
        </div>
      )}
      {done.length > 0 && (
        <div className="border-t border-black/10 pt-1 dark:border-white/15">
          <button
            type="button"
            data-at="fold"
            aria-expanded={!folded}
            className="flex h-8 items-center gap-1 rounded-md pr-2 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setFolded(!folded)}
          >
            <ChevronRight
              size={16}
              className={cn("transition-transform", !folded && "rotate-90")}
              aria-hidden
            />
            {done.length} done
          </button>
          {!folded && <ul aria-label="Done">{done.map((r, i) => item(r, done, i))}</ul>}
        </div>
      )}
    </div>
  );
}
