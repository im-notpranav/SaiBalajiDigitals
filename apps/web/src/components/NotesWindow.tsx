import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { GripHorizontal, Maximize2, Minimize2, Minus, StickyNote, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const EDGE = 10;
type Box = { left: number; top: number; width: number; height: number };
type Action = "move" | "resize";
type Props = {
  children: ReactNode;
  title: string;
  editing: boolean;
  minimised: boolean;
  toggle: () => void;
  close: () => void;
  back: () => void;
};

function viewport(): Box {
  const v = window.visualViewport;
  return {
    left: v?.offsetLeft ?? 0,
    top: v?.offsetTop ?? 0,
    width: v?.width ?? window.innerWidth,
    height: v?.height ?? window.innerHeight,
  };
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Keep the whole frame reachable when rotating a phone or opening its keyboard. */
function fit(view: Box, preferred: Partial<Box>): Box {
  const width = clamp(preferred.width ?? 600, 320, view.width - EDGE * 2);
  const height = clamp(preferred.height ?? 680, 320, view.height - EDGE * 2);
  return {
    width,
    height,
    left: clamp(
      preferred.left ?? view.left + (view.width - width) / 2,
      view.left + EDGE,
      view.left + view.width - width - EDGE,
    ),
    top: clamp(
      preferred.top ?? view.top + (view.height - height) / 2,
      view.top + EDGE,
      view.top + view.height - height - EDGE,
    ),
  };
}

const control =
  "size-9 rounded-lg text-white hover:bg-white/15 hover:text-white focus-visible:ring-white";

export function NotesWindow({ children, title, editing, minimised, toggle, close, back }: Props) {
  const [view, setView] = useState(viewport);
  const [full, setFull] = useState(false);
  const [list, setList] = useState<Partial<Box>>({});
  const [editor, setEditor] = useState<Partial<Box>>({});
  const frame = useRef<HTMLElement>(null);
  const restore = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ x: number; y: number; box: Box; action: Action } | null>(null);
  const box = full ? view : fit(view, editing ? editor : list);

  useLayoutEffect(() => {
    const sync = () => setView(viewport());
    const v = window.visualViewport;
    window.addEventListener("resize", sync);
    v?.addEventListener("resize", sync);
    v?.addEventListener("scroll", sync);
    return () => {
      window.removeEventListener("resize", sync);
      v?.removeEventListener("resize", sync);
      v?.removeEventListener("scroll", sync);
    };
  }, []);

  useLayoutEffect(() => {
    // The list keeps its position. Each note starts in the centre.
    if (editing) setEditor({});
  }, [editing]);

  useLayoutEffect(() => {
    if (minimised) restore.current?.focus({ preventScroll: true });
    else if (!frame.current?.contains(document.activeElement))
      frame.current?.focus({ preventScroll: true });
  }, [minimised, editing]);

  function change(action: Action, from: Box, dx: number, dy: number) {
    const next =
      action === "move"
        ? { ...from, left: from.left + dx, top: from.top + dy }
        : {
            ...from,
            width: Math.min(from.width + dx, view.left + view.width - from.left - EDGE),
            height: Math.min(from.height + dy, view.top + view.height - from.top - EDGE),
          };
    (editing ? setEditor : setList)(fit(view, next));
  }

  function handles(action: Action) {
    return {
      onPointerDown(e: PointerEvent<HTMLElement>) {
        if (full || !e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, box, action };
      },
      onPointerMove(e: PointerEvent<HTMLElement>) {
        const from = drag.current;
        if (!from || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        change(from.action, from.box, e.clientX - from.x, e.clientY - from.y);
      },
      onLostPointerCapture() {
        drag.current = null;
      },
      onKeyDown(e: KeyboardEvent<HTMLElement>) {
        if (full || !["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"].includes(e.key)) return;
        e.preventDefault();
        const step = e.shiftKey ? 32 : 8;
        change(
          action,
          box,
          e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0,
          e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0,
        );
      },
    };
  }

  return createPortal(
    <>
      {minimised && (
        <div className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-4 z-[45] flex items-center rounded-xl bg-primary-deep pr-1 text-white shadow-xl md:bottom-5">
          <button
            ref={restore}
            className="flex h-11 items-center gap-2 px-4 text-sm font-semibold"
            onClick={toggle}
            aria-label="Restore Notes"
          >
            <StickyNote size={16} /> {title}
          </button>
          <Button
            size="icon"
            variant="ghost"
            className={control}
            onClick={close}
            aria-label="Close Notes"
          >
            <X />
          </Button>
        </div>
      )}
      <section
        ref={frame}
        role="dialog"
        aria-label="Notes window"
        aria-modal="false"
        data-notes-window=""
        tabIndex={-1}
        style={box}
        className={cn(
          "fixed z-[45] flex flex-col overflow-hidden border bg-background shadow-2xl ring-1 ring-black/10 outline-none",
          full ? "pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]" : "rounded-2xl",
          minimised && "hidden",
        )}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing) {
            if (
              e.target instanceof HTMLInputElement &&
              e.target.type === "search" &&
              e.target.value
            )
              return;
            e.preventDefault();
            if (full) setFull(false);
            else if (editing) back();
            else close();
          }
        }}
      >
        <header className="relative flex h-12 shrink-0 select-none items-center bg-primary-deep pl-4 pr-1.5 text-white">
          <div
            {...handles("move")}
            tabIndex={full ? -1 : 0}
            className={cn(
              "flex h-full min-w-0 flex-1 touch-none items-center gap-2 text-sm font-semibold",
              !full && "cursor-grab active:cursor-grabbing",
            )}
            title={full ? title : "Drag or use arrow keys to move"}
            data-notes-move=""
          >
            <StickyNote size={17} className="shrink-0" />
            <span className="truncate">{title}</span>
            {!full && (
              <GripHorizontal className="absolute left-1/2 -translate-x-1/2 opacity-60" size={18} />
            )}
          </div>
          <Button
            size="icon"
            variant="ghost"
            className={control}
            aria-label="Minimise Notes"
            title="Minimise"
            onClick={toggle}
          >
            <Minus />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className={control}
            aria-label={full ? "Restore size" : "Full screen"}
            title={full ? "Restore size" : "Full screen"}
            onClick={() => setFull(!full)}
          >
            {full ? <Minimize2 /> : <Maximize2 />}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className={control}
            aria-label="Close Notes"
            title="Close"
            onClick={close}
          >
            <X />
          </Button>
        </header>
        {children}
        {!full && (
          <div
            {...handles("resize")}
            tabIndex={0}
            data-notes-resize=""
            title="Drag or use arrow keys to resize"
            className="absolute bottom-0 right-0 flex size-5 cursor-nwse-resize touch-none items-end justify-end p-1 text-muted-foreground"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
              <path
                d="M2 10 10 2M6 10 10 6"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </div>
        )}
      </section>
    </>,
    document.body,
  );
}
