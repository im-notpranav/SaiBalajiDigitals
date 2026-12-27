import { createFileRoute } from "@tanstack/react-router";
import { ChatPage } from "@/components/chat/ChatPage";
import { NotFoundPage } from "@/components/NotFoundPage";
import { useAuth } from "@/lib/auth-store";

const idIn = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : undefined);

export const Route = createFileRoute("/_portal/chat")({
  head: () => ({ meta: [{ title: "Chat — SBD CRM" }] }),
  validateSearch: (
    s: Record<string, unknown>,
  ): { room?: number; msg?: number; new?: "group" | "message" } => ({
    room: idIn(s.room),
    // One message to scroll to: from a tag's alert.
    msg: idIn(s.msg),
    new: s.new === "group" || s.new === "message" ? s.new : undefined,
  }),
  component: function Chat() {
    const { room, msg, new: creating } = Route.useSearch();
    const navigate = Route.useNavigate();
    if (useAuth().user?.role === "CLIENT") return <NotFoundPage />;
    return (
      <ChatPage
        room={room}
        msg={msg}
        creating={creating}
        // From one chat to another replaces, so Back on a phone returns to the list.
        onOpen={(id) => navigate({ search: { room: id }, replace: !!room || !!creating })}
        onCreate={(what) => navigate({ search: { room, new: what }, replace: true })}
      />
    );
  },
});
