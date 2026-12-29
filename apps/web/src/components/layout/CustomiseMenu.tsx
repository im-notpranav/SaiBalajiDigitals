import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Reorder, motion, useDragControls } from "framer-motion";
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, Loader2, RotateCcw, Star, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { saveNav, type NavPrefs } from "@/api/nav";
import type { UserRole } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { arrange, entriesOf, moved, type Entry } from "./nav-order";

interface Page {
  to: string;
  label: string;
  icon: LucideIcon;
  group?: string;
}

/**
 * The person's own menu (owner, 2026-12-29): star the pages to keep on top, and put the rest in
 * any order. A module moves as one, and its pages move inside it. Dragged by the handle, or moved
 * with the arrow buttons or Alt with the Up and Down keys.
 */
export function CustomiseMenuDialog({ role, pages, prefs, open, onClose }: { role: UserRole; pages: Page[]; prefs: NavPrefs | undefined; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[90dvh] flex-col gap-3 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Customise Menu</DialogTitle>
          <DialogDescription>Star a page to keep it at the top. Drag a line by its handle, or use its arrows, to move it.</DialogDescription>
        </DialogHeader>
        {prefs && <Editor role={role} pages={pages} prefs={prefs} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function Editor({ role, pages, prefs, onClose }: { role: UserRole; pages: Page[]; prefs: NavPrefs; onClose: () => void }) {
  const [entries, setEntries] = useState<Entry<Page>[]>(() => entriesOf(arrange(pages, prefs.ordered)));
  const [stars, setStars] = useState<ReadonlySet<string>>(() => new Set(prefs.favourites));
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState("");

  // React moves the line in the page, which drops the focus: give it back to the same button.
  const list = useRef<HTMLDivElement>(null);
  const refocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const wanted = refocus.current;
    if (!wanted) return;
    refocus.current = null;
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-move]") ?? [])];
    const [key, way] = [wanted.slice(0, wanted.lastIndexOf(" ")), wanted.slice(wanted.lastIndexOf(" ") + 1)];
    const find = (w: string) => buttons.find((b) => b.dataset.move === `${key} ${w}` && !b.disabled);
    (find(way) ?? find(way === "up" ? "down" : "up"))?.focus();
  }, [entries]);

  const save = useMutation({
    mutationFn: (next: { favourites: string[]; ordered: string[] }) => saveNav(role, next),
    onSuccess: () => {
      toast.success("Menu saved");
      onClose();
    },
    onError: (e) => toast.error("Menu not saved", { description: friendlyError(e) }),
  });

  const submit = () => {
    const ordered = entries.flatMap((e) => e.items.map((i) => i.to));
    const usual = entriesOf(pages).flatMap((e) => e.items.map((i) => i.to));
    save.mutate({
      // In the menu's own order, and only pages still in it.
      favourites: ordered.filter((to) => stars.has(to)),
      ordered: ordered.join() === usual.join() ? [] : ordered,
    });
  };
  const reset = () => {
    if (askConfirm("Put the menu back to its usual order and remove your favourites?")) save.mutate({ favourites: [], ordered: [] });
  };

  const move = (key: string, name: string, at: number, by: -1 | 1, inside?: string) => {
    const size = inside ? entries.find((e) => e.key === inside)!.items.length : entries.length;
    if (at + by < 0 || at + by >= size) return;
    refocus.current = `${key} ${by < 0 ? "up" : "down"}`;
    setSaid(`${name}, place ${at + by + 1} of ${size}`);
    setEntries((all) => (inside ? all.map((e) => (e.key === inside ? { ...e, items: moved(e.items, at, by) } : e)) : moved(all, at, by)));
  };
  const star = (to: string) =>
    setStars((s) => {
      const next = new Set(s);
      if (!next.delete(to)) next.add(to);
      return next;
    });
  const byKey = <T,>(items: T[], keyOf: (i: T) => string, keys: string[]) => keys.flatMap((k) => items.find((i) => keyOf(i) === k) ?? []);

  const pageLine = (p: Page, at: number, size: number, inside?: string) => (
    <Line
      key={p.to}
      id={p.to}
      name={p.label}
      first={at === 0}
      last={at === size - 1}
      onMove={(by) => move(p.to, p.label, at, by, inside)}
      before={
        <button
          type="button"
          onClick={() => star(p.to)}
          aria-pressed={stars.has(p.to)}
          aria-label={`Keep ${p.label} in favourites`}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Star className={cn("h-4 w-4", stars.has(p.to) && "fill-amber-400 text-amber-500")} aria-hidden />
        </button>
      }
    >
      <p.icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="truncate">{p.label}</span>
    </Line>
  );

  return (
    <>
      <motion.div ref={list} layoutScroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-xl border p-1">
        <Reorder.Group axis="y" values={entries.map((e) => e.key)} onReorder={(keys: string[]) => setEntries((all) => byKey(all, (e) => e.key, keys))} aria-label="Menu pages">
          {entries.map((e, i) => {
            if (!e.group) return pageLine(e.items[0]!, i, entries.length);
            const shown = open.has(e.key);
            const id = `customise-${e.group.replace(/\s+/g, "-").toLowerCase()}`;
            return (
              <Line
                key={e.key}
                id={e.key}
                name={e.group}
                first={i === 0}
                last={i === entries.length - 1}
                onMove={(by) => move(e.key, e.group!, i, by)}
                before={
                  <button
                    type="button"
                    onClick={() => setOpen((s) => { const next = new Set(s); if (!next.delete(e.key)) next.add(e.key); return next; })}
                    aria-expanded={shown}
                    aria-controls={id}
                    aria-label={`Pages in ${e.group}`}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronDown className={cn("h-4 w-4 transition-transform motion-reduce:transition-none", !shown && "-rotate-90")} aria-hidden />
                  </button>
                }
                below={
                  shown && (
                    <Reorder.Group
                      id={id}
                      axis="y"
                      values={e.items.map((p) => p.to)}
                      onReorder={(keys: string[]) => setEntries((all) => all.map((x) => (x.key === e.key ? { ...x, items: byKey(x.items, (p) => p.to, keys) } : x)))}
                      aria-label={`Pages in ${e.group}`}
                      className="ml-4 border-l pl-1"
                    >
                      {e.items.map((p, at) => pageLine(p, at, e.items.length, e.key))}
                    </Reorder.Group>
                  )
                }
              >
                <span className="truncate font-semibold">{e.group}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{e.items.length} pages</span>
              </Line>
            );
          })}
        </Reorder.Group>
      </motion.div>
      <p className="sr-only" role="status">{said}</p>
      <DialogFooter className="gap-2 sm:gap-0">
        <Button type="button" variant="ghost" className="sm:mr-auto" disabled={save.isPending} onClick={reset}>
          <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden /> Reset
        </Button>
        <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={save.isPending} onClick={submit}>
          {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />} Save
        </Button>
      </DialogFooter>
    </>
  );
}

function Line({ id, name, first, last, onMove, before, below, children }: {
  id: string;
  name: string;
  first: boolean;
  last: boolean;
  onMove: (by: -1 | 1) => void;
  before: ReactNode;
  below?: ReactNode;
  children: ReactNode;
}) {
  const controls = useDragControls();
  const onKeyDown = (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    // A page inside a module moves in it; the module itself stays.
    e.stopPropagation();
    onMove(e.key === "ArrowUp" ? -1 : 1);
  };
  const arrow = (way: "up" | "down", off: boolean) => (
    <button
      type="button"
      data-move={`${id} ${way}`}
      disabled={off}
      onClick={() => onMove(way === "up" ? -1 : 1)}
      aria-label={`Move ${name} ${way}`}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30"
    >
      {way === "up" ? <ArrowUp className="h-4 w-4" aria-hidden /> : <ArrowDown className="h-4 w-4" aria-hidden />}
    </button>
  );
  return (
    <Reorder.Item value={id} dragListener={false} dragControls={controls} className="relative rounded-lg bg-background" onKeyDown={onKeyDown}>
      <div className="flex min-h-11 items-center gap-1 text-sm">
        <span
          onPointerDown={(e) => {
            e.preventDefault();
            controls.start(e);
          }}
          className="flex h-9 w-7 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground active:cursor-grabbing"
          aria-hidden
        >
          <GripVertical className="h-4 w-4" />
        </span>
        {before}
        <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
        {arrow("up", first)}
        {arrow("down", last)}
      </div>
      {below}
    </Reorder.Item>
  );
}
