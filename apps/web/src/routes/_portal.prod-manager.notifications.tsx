import { createFileRoute } from "@tanstack/react-router";
import { NotificationsList } from "@/components/notifications/NotificationsList";

export const Route = createFileRoute("/_portal/prod-manager/notifications")({
  head: () => ({ meta: [{ title: "Notifications — SBD OMS" }] }),
  component: () => <NotificationsList crumbs={[{ label: "Production Executive" }, { label: "Notifications" }]} />,
});
