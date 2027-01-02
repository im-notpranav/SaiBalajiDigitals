import { createFileRoute } from "@tanstack/react-router";
import { Maximize2, Minimize2, PictureInPicture2 } from "lucide-react";
import { ChatPage } from "@/components/chat/ChatPage";
import { BackRefresh } from "@/components/layout/BackRefresh";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth-store";
import { lastWork, openChatDock, useRoomForDock } from "@/lib/chat-dock";

const idIn = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : undefined);

export const Route = createFileRoute("/_portal/chat")({
  head: () => ({ meta: [{ title: "Chat — SBD BMS" }] }),
  validateSearch: (
    s: Record<string, unknown>,
  ): { room?: number; msg?: number; new?: "group" | "message"; full?: boolean } => ({
    room: idIn(s.room),
    // One message to scroll to: from a tag's alert.
    msg: idIn(s.msg),
    new: s.new === "group" || s.new === "message" ? s.new : undefined,
    // Over the whole window, without the menu and the bar on top (routes/_portal.tsx).
    full: s.full === true || undefined,
  }),
  component: function Chat() {
    const { room, msg, new: creating, full } = Route.useSearch();
    const navigate = Route.useNavigate();
    const user = useAuth().user;
    const wide = useRoomForDock();
    return (
      <ChatPage
        room={room}
        msg={msg}
        creating={creating}
        // From one chat to another replaces, so Back on a phone returns to the list.
        onOpen={(id) => navigate({ search: { room: id, full }, replace: !!room || !!creating })}
        onCreate={(what) => navigate({ search: { room, new: what, full }, replace: true })}
        tools={
          <>
            {/* Over the whole window the top bar, which has these two, is away. */}
            {full && wide && user && <BackRefresh role={user.role} tight={false} />}
            <Button
              variant="ghost"
              size="icon"
              className="rounded-full"
              aria-label="Small window: keep this chat open while you work"
              title="Small window: keep this chat open while you work"
              onClick={() => {
                if (!user) return;
                openChatDock(user.id, room);
                void navigate({ href: lastWork() });
              }}
            >
              <PictureInPicture2 className="h-4.5 w-4.5" aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="rounded-full"
              aria-label={full ? "Leave full screen" : "Full screen"}
              title={full ? "Leave full screen" : "Full screen"}
              onClick={() =>
                navigate({ search: { room, full: !full || undefined }, replace: true })
              }
            >
              {full ? (
                <Minimize2 className="h-4.5 w-4.5" aria-hidden />
              ) : (
                <Maximize2 className="h-4.5 w-4.5" aria-hidden />
              )}
            </Button>
          </>
        }
      />
    );
  },
});
