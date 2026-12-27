import { createFileRoute } from "@tanstack/react-router";
import { ChatPage } from "@/components/chat/ChatPage";
import { NotFoundPage } from "@/components/NotFoundPage";
import { useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/chat")({
  head: () => ({ meta: [{ title: "Chat — SBD CRM" }] }),
  validateSearch: (s: Record<string, unknown>): { room?: number; new?: "group" | "message" } => ({
    room: Number.isInteger(Number(s.room)) && Number(s.room) > 0 ? Number(s.room) : undefined,
    new: s.new === "group" || s.new === "message" ? s.new : undefined,
  }),
  component: function Chat() {
    const { room, new: creating } = Route.useSearch();
    const navigate = Route.useNavigate();
    if (useAuth().user?.role === "CLIENT") return <NotFoundPage />;
    return (
      <ChatPage
        room={room}
        creating={creating}
        // From one chat to another replaces, so Back on a phone returns to the list.
        onOpen={(id) => navigate({ search: { room: id }, replace: !!room || !!creating })}
        onCreate={(what) => navigate({ search: { room, new: what }, replace: true })}
      />
    );
  },
});
