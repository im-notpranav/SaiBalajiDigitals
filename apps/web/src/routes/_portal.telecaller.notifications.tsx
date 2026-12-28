import { createFileRoute } from "@tanstack/react-router";
import { NotificationsList } from "@/components/notifications/NotificationsList";

export const Route = createFileRoute("/_portal/telecaller/notifications")({
  head: () => ({ meta: [{ title: "Notifications — SBD BMS" }] }),
  component: () => <NotificationsList crumbs={[{ label: "Telecaller" }, { label: "Notifications" }]} />,
});
