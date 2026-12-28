import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  Check,
  Circle,
  Eraser,
  Hand,
  Minus,
  Pencil,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  MARK_COLORS,
  TEXT_SIZE,
  drawMarks,
  markBounds,
  markWidth,
  tagShare,
  type Mark,
  type MarkKind,
} from "@/lib/recce-photo";

/**
 * Marking the board on a work photo (owner, 2026-12-12, round 2): full screen, so there is room
 * to draw; box, circle, line, arrow, free pen and text; four colours; and a Move tool to drag a
 * drawn shape or pull its corner to resize it. The marks are drawn into the photo when saved.
 * Since 2026-12-13 (owner) no tool switch is needed: a shape stays picked after it is drawn, and in
 * any tool it can be dragged to move it or pulled by any of its four corner dots to resize it.
 */

type Tool = MarkKind | "move";

const TOOLS: { tool: Tool; label: string; icon: typeof Square }[] = [
  { tool: "box", label: "Box", icon: Square },
  { tool: "circle", label: "Circle", icon: Circle },
  { tool: "line", label: "Line", icon: Minus },
  { tool: "arrow", label: "Arrow", icon: ArrowUpRight },
  { tool: "pen", label: "Pen", icon: Pencil },
  { tool: "text", label: "Text", icon: Type },
  { tool: "move", label: "Move", icon: Hand },
];
const COLOR_NAMES: Record<string, string> = {
  "#FFD400": "Yellow",
  "#FF3B30": "Red",
  "#FFFFFF": "White",
  "#0A84FF": "Blue",
};

type Pt = [number, number];
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Radius of the resize dot, in screen pixels. */
const HANDLE_R = 11;

/**
 * The four resize dots of a mark (photo-relative): just outside its corners, top-left, top-right,
 * bottom-right, bottom-left, but always on the photo, so a mark at the edge can still be resized.
 */
function handlesOf(m: Mark, w: number, h: number): Pt[] {
  const b = markBounds(m, w, h);
  const px = (markWidth(w, h) * 2) / Math.max(w, 1);
  const py = (markWidth(w, h) * 2) / Math.max(h, 1);
  const rx = (HANDLE_R + 2) / Math.max(w, 1);
  const ry = (HANDLE_R + 2) / Math.max(h, 1);
  const cx = (v: number) => Math.min(1 - rx, Math.max(rx, v));
  const cy = (v: number) => Math.min(1 - ry, Math.max(ry, v));
  return [
    [cx(b.x1 - px), cy(b.y1 - py)],
    [cx(b.x2 + px), cy(b.y1 - py)],
    [cx(b.x2 + px), cy(b.y2 + py)],
    [cx(b.x1 - px), cy(b.y2 + py)],
  ];
}

/** How a drag changes the picked mark; a resize keeps the opposite corner (anchor) still. */
type Drag = { kind: "move" | "resize"; index: number; start: Pt; orig: Mark; anchor?: Pt };

export function MarkupEditor({
  bitmap,
  onDone,
  onCancel,
}: {
  bitmap: ImageBitmap;
  onDone: (marks: Mark[]) => void;
  onCancel: () => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [tool, setTool] = useState<Tool>("box");
  const [color, setColor] = useState<string>(MARK_COLORS[0]);
  const [picked, setPicked] = useState<number | null>(null);
  const [textAt, setTextAt] = useState<Pt | null>(null);
  const [textValue, setTextValue] = useState("");
  const [size, setSize] = useState({ w: 0, h: 0 });
  const drawing = useRef<Mark | null>(null);
  const drag = useRef<Drag | null>(null);

  // Fit the photo to the space between the toolbars, keeping its shape.
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const fitNow = () => {
      const r = el.getBoundingClientRect();
      const s = Math.min(r.width / bitmap.width, r.height / bitmap.height);
      setSize({ w: Math.floor(bitmap.width * s), h: Math.floor(bitmap.height * s) });
    };
    fitNow();
    const ro = new ResizeObserver(fitNow);
    ro.observe(el);
    return () => ro.disconnect();
  }, [bitmap]);

  // The keyboard starts on the photo, and comes back to it after a text is typed or dropped.
  const typing = textAt !== null;
  useEffect(() => {
    if (!typing) canvas.current?.focus({ preventScroll: true });
  }, [typing]);

  // No page scrolling underneath while drawing.
  useEffect(() => {
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = old;
    };
  }, []);

  const paint = (extra?: Mark | null) => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx || !size.w) return;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(size.w * dpr);
    const H = Math.round(size.h * dpr);
    if (c.width !== W) c.width = W;
    if (c.height !== H) c.height = H;
    ctx.drawImage(bitmap, 0, 0, W, H);
    // The location tag is drawn over the bottom of the saved photo: shade it, so marks go above.
    const tagH = Math.round(tagShare(bitmap.width, bitmap.height) * H);
    ctx.save();
    ctx.fillStyle = "rgba(20, 24, 62, 0.55)";
    ctx.fillRect(0, H - tagH, W, tagH);
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.font = `600 ${Math.round(11 * dpr)}px system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.fillText("Location tag goes here", 8 * dpr, H - tagH / 2);
    ctx.restore();
    // Widths and text sizes are shares of the photo's size, so the screen shows what is saved.
    drawMarks(ctx, extra ? [...marks, extra] : marks, W, H);
    if (picked !== null && marks[picked]) {
      const b = markBounds(marks[picked], W, H);
      const pad = markWidth(W, H) * 2;
      ctx.save();
      ctx.setLineDash([8 * dpr, 6 * dpr]);
      ctx.lineWidth = 2 * dpr;
      ctx.strokeStyle = "#ffffff";
      ctx.shadowColor = "rgba(0,0,0,0.6)";
      ctx.shadowBlur = 3 * dpr;
      ctx.strokeRect(
        b.x1 * W - pad,
        b.y1 * H - pad,
        (b.x2 - b.x1) * W + pad * 2,
        (b.y2 - b.y1) * H + pad * 2,
      );
      ctx.setLineDash([]);
      ctx.fillStyle = "#0A84FF";
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2 * dpr;
      for (const [hx, hy] of handlesOf(marks[picked], size.w, size.h)) {
        ctx.beginPath();
        ctx.arc(hx * W, hy * H, HANDLE_R * dpr, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => paint(), [marks, size, picked, tool]);

  const at = (e: ReactPointerEvent<HTMLCanvasElement>): Pt => {
    const r = e.currentTarget.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)];
  };

  /** Whether the point is on mark i, with some slack for thin lines. */
  const on = (p: Pt, i: number, outlineOnly = false) => {
    const sx = 24 / Math.max(size.w, 1);
    const sy = 24 / Math.max(size.h, 1);
    const b = markBounds(marks[i], size.w, size.h);
    const inside = p[0] >= b.x1 - sx && p[0] <= b.x2 + sx && p[1] >= b.y1 - sy && p[1] <= b.y2 + sy;
    if (!inside) return false;
    // While drawing, the middle of a box or circle stays free for a new shape inside it.
    const k = marks[i].kind;
    if (!outlineOnly || (k !== "box" && k !== "circle")) return true;
    return !(p[0] > b.x1 + sx && p[0] < b.x2 - sx && p[1] > b.y1 + sy && p[1] < b.y2 - sy);
  };
  /** The topmost mark under the point. */
  const hit = (p: Pt, outlineOnly = false): number | null => {
    for (let i = marks.length - 1; i >= 0; i--) if (on(p, i, outlineOnly)) return i;
    return null;
  };
  /** Which corner dot of mark i is under the point (0..3), or -1. */
  const onHandle = (p: Pt, i: number) =>
    handlesOf(marks[i], size.w, size.h).findIndex(
      ([hx, hy]) => Math.hypot((p[0] - hx) * size.w, (p[1] - hy) * size.h) < 26,
    );

  const down = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const p = at(e);
    if (tool === "text") {
      setTextAt(p);
      setTextValue("");
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    // In every tool: a corner dot of the picked shape resizes it, and a drawn shape moves.
    if (picked !== null && marks[picked]) {
      const h = onHandle(p, picked);
      if (h >= 0) {
        const b = markBounds(marks[picked], size.w, size.h);
        const corners: Pt[] = [
          [b.x1, b.y1],
          [b.x2, b.y1],
          [b.x2, b.y2],
          [b.x1, b.y2],
        ];
        drag.current = {
          kind: "resize",
          index: picked,
          start: p,
          orig: marks[picked],
          anchor: corners[(h + 2) % 4],
        };
        return;
      }
    }
    const i =
      tool === "move"
        ? hit(p)
        : picked !== null && marks[picked] && on(p, picked)
          ? picked
          : hit(p, true);
    setPicked(i);
    if (i !== null) {
      drag.current = { kind: "move", index: i, start: p, orig: marks[i] };
      return;
    }
    if (tool === "move") return;
    drawing.current = { kind: tool, points: [p], color };
  };

  const move = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const p = at(e);
    const d = drag.current;
    if (d) {
      const o = d.orig;
      let next: Mark;
      if (d.kind === "move") {
        // The whole mark moves and stops at the photo's edge, keeping its shape.
        const b = markBounds(o, size.w, size.h);
        const dx = Math.min(1 - b.x2, Math.max(-b.x1, p[0] - d.start[0]));
        const dy = Math.min(1 - b.y2, Math.max(-b.y1, p[1] - d.start[1]));
        next = { ...o, points: o.points.map(([x, y]) => [x + dx, y + dy] as Pt) };
      } else {
        // Stretch from the opposite corner of the mark's box, which stays still.
        const [ax, ay] = d.anchor ?? [0, 0];
        const ratio = (now: number, was: number, a: number) =>
          Math.abs(was - a) < 0.005 ? 1 : Math.max(0.1, (now - a) / (was - a));
        const sx = ratio(p[0], d.start[0], ax);
        const sy = ratio(p[1], d.start[1], ay);
        next =
          o.kind === "text"
            ? { ...o, size: Math.min(0.25, Math.max(0.02, (o.size ?? TEXT_SIZE) * sy)) }
            : {
                ...o,
                points: o.points.map(
                  ([x, y]) => [clamp(ax + (x - ax) * sx), clamp(ay + (y - ay) * sy)] as Pt,
                ),
              };
      }
      setMarks((ms) => ms.map((m, i) => (i === d.index ? next : m)));
      return;
    }
    const m = drawing.current;
    if (!m) return;
    if (m.kind === "pen") m.points.push(p);
    else m.points = [m.points[0], p];
    paint(m);
  };

  const up = () => {
    drag.current = null;
    const m = drawing.current;
    drawing.current = null;
    if (!m || m.points.length < 2) return paint();
    const b = markBounds(m);
    if (b.x2 - b.x1 < 0.01 && b.y2 - b.y1 < 0.01) return paint();
    // The new shape stays picked, so it can be moved or resized straight away.
    setPicked(marks.length);
    setMarks((p) => [...p, m]);
  };

  const addText = () => {
    const t = textValue.trim();
    if (textAt && t)
      setMarks((p) => [
        ...p,
        { kind: "text", points: [textAt], text: t.slice(0, 40), color, size: TEXT_SIZE },
      ]);
    setTextAt(null);
    setTextValue("");
  };
  const removePicked = () => {
    if (picked === null) return;
    setMarks((p) => p.filter((_, i) => i !== picked));
    setPicked(null);
  };
  /**
   * The photo from the keyboard (owner, 2026-12-28): Enter puts the chosen shape or text in the
   * middle, the arrows move the picked mark, Shift and the arrows resize it, Delete removes it, and
   * Page Up and Page Down pick another.
   */
  const onKey = (e: ReactKeyboardEvent<HTMLCanvasElement>) => {
    const used = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === "Enter" || e.key === " ") {
      used();
      if (tool === "move") return;
      if (tool === "text") {
        setTextAt([0.4, 0.4]);
        setTextValue("");
        return;
      }
      const points: Pt[] =
        tool === "line" || tool === "pen"
          ? [[0.35, 0.45], [0.65, 0.45]]
          : [[0.35, 0.35], [0.65, 0.55]];
      setPicked(marks.length);
      setMarks((p) => [...p, { kind: tool, points, color }]);
      return;
    }
    if ((e.key === "PageUp" || e.key === "PageDown") && marks.length) {
      used();
      const step = e.key === "PageDown" ? 1 : -1;
      setPicked(picked === null ? 0 : (picked + step + marks.length) % marks.length);
      return;
    }
    const mark = picked === null ? undefined : marks[picked];
    if (!mark) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      used();
      removePicked();
      return;
    }
    const step = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] }[e.key];
    if (!step) return;
    used();
    const [dx, dy] = step as Pt;
    const b = markBounds(mark, size.w, size.h);
    let next: Mark;
    if (!e.shiftKey) {
      const x = Math.min(1 - b.x2, Math.max(-b.x1, dx));
      const y = Math.min(1 - b.y2, Math.max(-b.y1, dy));
      next = { ...mark, points: mark.points.map(([px, py]) => [px + x, py + y] as Pt) };
    } else if (mark.kind === "text") {
      next = { ...mark, size: Math.min(0.25, Math.max(0.02, (mark.size ?? TEXT_SIZE) + (dx || dy) / 4)) };
    } else {
      // The top-left corner stays still. A flat line has no height to stretch, so it is tilted.
      const w = b.x2 - b.x1;
      const h = b.y2 - b.y1;
      const last = mark.points.length - 1;
      const flat = (dx && w < 0.005) || (dy && h < 0.005);
      const sx = w < 0.005 ? 1 : Math.max(0.03, w + dx) / w;
      const sy = h < 0.005 ? 1 : Math.max(0.03, h + dy) / h;
      next = {
        ...mark,
        points: mark.points.map(([px, py], i) =>
          flat
            ? i === last ? [clamp(px + dx), clamp(py + dy)] : [px, py]
            : [clamp(b.x1 + (px - b.x1) * sx), clamp(b.y1 + (py - b.y1) * sy)],
        ) as Pt[],
      };
    }
    setMarks((ms) => ms.map((m, i) => (i === picked ? next : m)));
  };
  // Changing colour while a mark is picked recolours it.
  const pickColor = (c: string) => {
    setColor(c);
    if (picked !== null)
      setMarks((ms) => ms.map((m, i) => (i === picked ? { ...m, color: c } : m)));
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex flex-col bg-neutral-950 text-white"
      role="dialog"
      aria-modal="true"
      aria-label="Mark the board"
    >
      <div className="flex items-center justify-between gap-2 px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-10 text-white hover:bg-white/10 hover:text-white"
          onClick={onCancel}
        >
          <X className="mr-1 h-5 w-5" /> Cancel
        </Button>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-10 w-10 text-white hover:bg-white/10 hover:text-white"
            onClick={() => {
              setMarks((p) => p.slice(0, -1));
              setPicked(null);
            }}
            disabled={!marks.length}
            aria-label="Undo"
          >
            <Undo2 className="h-5 w-5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-10 w-10 text-white hover:bg-white/10 hover:text-white"
            onClick={() => {
              setMarks([]);
              setPicked(null);
            }}
            disabled={!marks.length}
            aria-label="Clear all"
          >
            <Eraser className="h-5 w-5" />
          </Button>
        </div>
        <Button type="button" size="sm" className="h-10" onClick={() => onDone(marks)}>
          <Check className="mr-1 h-5 w-5" /> {marks.length ? "Done" : "No marks"}
        </Button>
      </div>

      <div ref={wrap} className="relative flex min-h-0 flex-1 items-center justify-center px-2">
        <canvas
          ref={canvas}
          style={{ width: size.w, height: size.h }}
          className={cn(
            "touch-none rounded-sm",
            tool === "move" ? "cursor-move" : "cursor-crosshair",
          )}
          tabIndex={0}
          role="application"
          aria-label="Photo. Enter adds the chosen shape, arrows move it, Shift and arrows resize it, Delete removes it."
          data-own-keys=""
          onKeyDown={onKey}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        />
        {textAt && (
          <form
            className="absolute inset-x-3 top-3 flex gap-2 rounded-lg bg-neutral-900/95 p-2 shadow-lg"
            onSubmit={(e) => {
              e.preventDefault();
              addText();
            }}
          >
            <Input
              autoFocus
              value={textValue}
              maxLength={40}
              placeholder="e.g. Board here, 10 ft"
              onChange={(e) => setTextValue(e.target.value)}
              className="h-11 border-white/20 bg-neutral-800 text-white placeholder:text-white/50"
            />
            <Button type="submit" className="h-11">
              Add
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-11 text-white hover:bg-white/10 hover:text-white"
              onClick={() => setTextAt(null)}
            >
              <X className="h-5 w-5" />
            </Button>
          </form>
        )}
      </div>

      <div className="space-y-2 px-2 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-center gap-3">
          {MARK_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => pickColor(c)}
              className={cn(
                "h-9 w-9 rounded-full border-2",
                color === c ? "border-white ring-2 ring-white/60" : "border-white/30",
              )}
              style={{ backgroundColor: c }}
              aria-label={COLOR_NAMES[c]}
              aria-pressed={color === c}
            />
          ))}
          {picked !== null && marks[picked] && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 text-red-300 hover:bg-white/10 hover:text-red-200"
              onClick={removePicked}
            >
              <Trash2 className="mr-1 h-4 w-4" /> Delete
            </Button>
          )}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {TOOLS.map(({ tool: t, label, icon: Icon }) => (
            <button
              key={t}
              type="button"
              onClick={() => {
                setTool(t);
              }}
              className={cn(
                "flex flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-medium",
                tool === t ? "bg-white text-neutral-900" : "text-white/80 hover:bg-white/10",
              )}
              aria-pressed={tool === t}
            >
              <Icon className="h-5 w-5" />
              {label}
            </button>
          ))}
        </div>
        <p className="text-center text-[11px] text-white/60">
          {tool === "move"
            ? "Tap a mark to pick it, drag to move, pull a blue dot to resize."
            : tool === "text"
              ? "Tap where the text should go."
              : picked !== null && marks[picked]
                ? "Drag the shape to move it, pull a blue dot to resize, or draw a new one."
                : "Drag on the photo to draw."}
        </p>
        <p className="hidden text-center text-[11px] text-white/60 lg:block">
          Keyboard: Tab to the photo. Enter adds the shape, arrows move it, Shift + arrows resize it, Delete removes it.
        </p>
      </div>
    </div>,
    document.body,
  );
}
