import { createFileRoute } from "@tanstack/react-router";
import { NotificationsList } from "@/components/notifications/NotificationsList";

export const Route = createFileRoute("/_portal/designer/notifications")({
  head: () => ({ meta: [{ title: "Notifications — SBD CRM" }] }),
  component: () => <NotificationsList crumbs={[{ label: "Designer" }, { label: "Notifications" }]} />,
});
