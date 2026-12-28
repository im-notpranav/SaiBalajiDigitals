import { lazy, Suspense, useEffect, useRef, useState, type PointerEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { GripHorizontal, Maximize2, X } from "lucide-react";
import { LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { setChatDock, useChatDock, useRoomForDock } from "@/lib/chat-dock";

const ChatPage = lazy(() => import("./ChatPage").then((m) => ({ default: m.ChatPage })));

const EDGE = 8;

/**
 * Chat in a small window over the corner of any page (owner, 2026-12-28), so people keep working
 * while they talk. It stays through page changes, is dragged by its top bar, and opens full screen.
 */
export function ChatDock({ user, raised }: { user: number; raised: boolean }) {
  const { open, room, right, bottom } = useChatDock(user);
  const wide = useRoomForDock();
  const navigate = useNavigate();
  const [creating, setCreating] = useState<"group" | "message">();
  // Still open from before a reload: it must not take the cursor from the page.
  const [restored] = useState(open);
  const [touched, setTouched] = useState(false);
  const box = useRef<HTMLElement>(null);
  const grab = useRef<{ x: number; y: number; right: number; bottom: number } | null>(null);

  const shown = open && wide;
  useEffect(() => {
    if (!open) setTouched(true); // Opened by hand from here on.
  }, [open]);

  /** Kept whole on the screen, also after the browser window gets smaller. */
  const place = (r: number, b: number) => {
    const el = box.current;
    if (!el) return;
    const within = (v: number, room: number) =>
      Math.round(Math.max(EDGE, Math.min(v, room - EDGE)));
    setChatDock({
      right: within(r, window.innerWidth - el.offsetWidth),
      bottom: within(b, window.innerHeight - el.offsetHeight),
    });
  };
  useEffect(() => {
    if (!shown) return;
    const fit = () => place(right, bottom);
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, right, bottom]);

  if (!shown) return null;

  const start = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    grab.current = { x: e.clientX, y: e.clientY, right, bottom };
  };
  const drag = (e: PointerEvent<HTMLElement>) => {
    const from = grab.current;
    if (from) place(from.right - (e.clientX - from.x), from.bottom - (e.clientY - from.y));
  };
  const drop = () => {
    grab.current = null;
  };

  return (
    <section
      ref={box}
      aria-label="Chat window"
      data-chat-dock=""
      style={{ right, bottom: raised ? Math.max(bottom, 88) : bottom }}
      className="fixed z-40 flex h-[min(38rem,calc(100dvh-5.5rem))] w-96 flex-col overflow-hidden rounded-2xl border bg-popover shadow-elevated dark:bg-[var(--surface-solid)]"
    >
      <header
        onPointerDown={start}
        onPointerMove={drag}
        onPointerUp={drop}
        onPointerCancel={drop}
        className="flex h-10 shrink-0 cursor-grab touch-none select-none items-center gap-1 bg-primary-deep pl-3 pr-1 text-white active:cursor-grabbing"
      >
        <GripHorizontal className="h-4 w-4 opacity-70" aria-hidden />
        <span className="flex-1 text-sm font-semibold">Chat</span>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 rounded-full text-white hover:bg-white/15 hover:text-white"
          aria-label="Full screen"
          title="Full screen"
          onClick={() => navigate({ to: "/chat", search: { room, full: true } })}
        >
          <Maximize2 className="h-4 w-4" aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 rounded-full text-white hover:bg-white/15 hover:text-white"
          aria-label="Close the chat window"
          title="Close"
          onClick={() => setChatDock({ open: false })}
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">
        <Suspense fallback={<LoadingState bare label="Loading chats…" />}>
          <ChatPage
            small
            quiet={restored && !touched}
            room={room}
            creating={creating}
            onOpen={(id) => {
              setTouched(true);
              setCreating(undefined);
              setChatDock({ room: id });
            }}
            onCreate={setCreating}
          />
        </Suspense>
      </div>
    </section>
  );
}
